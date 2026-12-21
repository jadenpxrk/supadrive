package s3meta

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"supadrive/internal/spaceapi"
)

func (b *Backend) ListBranches(ctx context.Context) (*spaceapi.ListBranchesResponse, error) {
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	b.mu.RLock()
	branches := []spaceapi.BranchSummary{
		{
			ID:           mainBranchID,
			BaseRevision: 0,
			HeadRevision: b.state.Revision,
		},
	}
	for _, br := range b.state.Branches {
		if br == nil || br.DeletedAt != "" {
			continue
		}
		branches = append(branches, spaceapi.BranchSummary{
			ID:             br.ID,
			ParentBranchID: clonePtr(br.ParentBranchID),
			BaseRevision:   br.BaseRevision,
			HeadRevision:   br.HeadRevision,
			CreatedAt:      br.CreatedAt,
		})
	}
	b.mu.RUnlock()
	sort.Slice(branches, func(i, j int) bool { return branches[i].ID < branches[j].ID })
	return &spaceapi.ListBranchesResponse{Branches: branches}, nil
}

func (b *Backend) CreateBranch(ctx context.Context, req spaceapi.CreateBranchRequest) (*spaceapi.BranchSummary, error) {
	name, err := validateBranchName(req.Name)
	if err != nil {
		return nil, err
	}
	parent := normBranch(req.FromBranch)
	var created *BranchRecord
	_, err = b.commit(ctx, mainBranchID, func(tx *stateTx) error {
		if br, ok := tx.base.Branches[name]; ok && br != nil && br.DeletedAt == "" {
			return apiErr(409, "branch_exists", fmt.Sprintf("branch %q already exists", name))
		}
		if parent != mainBranchID {
			pbr, ok := tx.base.Branches[parent]
			if !ok || pbr == nil || pbr.DeletedAt != "" {
				return apiErr(404, "branch_not_found", fmt.Sprintf("parent branch %q not found", parent))
			}
		}
		p := parent
		created = &BranchRecord{
			ID:             name,
			ParentBranchID: &p,
			BaseRevision:   tx.base.Revision,
			HeadRevision:   tx.rev,
			CreatedAt:      tx.now,
		}
		tx.events = append(tx.events, StateEvent{
			Type:     evCreateBranch,
			BranchID: name,
			Branch:   cloneBranch(created),
		})
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &spaceapi.BranchSummary{
		ID:             created.ID,
		ParentBranchID: clonePtr(created.ParentBranchID),
		BaseRevision:   created.BaseRevision,
		HeadRevision:   created.HeadRevision,
		CreatedAt:      created.CreatedAt,
	}, nil
}

type branchDiff struct {
	sourceID   string
	targetID   string
	conflicts  []spaceapi.BranchConflict
	creates    []*spaceapi.FileSpaceItem
	updates    []*spaceapi.FileSpaceItem
	deletes    []string
	collisions []string
	baseView   map[string]*spaceapi.FileSpaceItem
	sourceView map[string]*spaceapi.FileSpaceItem
	targetView map[string]*spaceapi.FileSpaceItem
}

func computeBranchDiff(st *snapshotState, idx *stateIndex, sourceID, targetBranch string) (*branchDiff, error) {
	sID := normBranch(sourceID)
	if sID == mainBranchID {
		return nil, apiErr(400, "invalid_branch", "cannot land main branch")
	}
	sbr, ok := st.Branches[sID]
	if !ok || sbr == nil || sbr.DeletedAt != "" {
		return nil, apiErr(404, "branch_not_found", fmt.Sprintf("branch %q not found", sID))
	}
	tID := normBranch(targetBranch)
	if targetBranch == "" && sbr.ParentBranchID != nil && *sbr.ParentBranchID != "" {
		tID = *sbr.ParentBranchID
	}
	if tID != mainBranchID {
		tbr, ok := st.Branches[tID]
		if !ok || tbr == nil || tbr.DeletedAt != "" {
			return nil, apiErr(404, "branch_not_found", fmt.Sprintf("target branch %q not found", tID))
		}
	}
	if sID == tID {
		return nil, apiErr(400, "invalid_branch", "source and target branches must differ")
	}
	baseView, err := effectiveItemsAtCutoff(st, idx, tID, sbr.BaseRevision)
	if err != nil {
		return nil, err
	}
	sourceView, err := effectiveItemsForBranch(st, idx, sID)
	if err != nil {
		return nil, err
	}
	targetView, err := effectiveItemsForBranch(st, idx, tID)
	if err != nil {
		return nil, err
	}
	targetKids := buildChildrenMap(targetView, st.CaseSensitive)

	allIDs := make(map[string]struct{}, len(baseView)+len(sourceView)+len(targetView))
	for id := range baseView {
		allIDs[id] = struct{}{}
	}
	for id := range sourceView {
		allIDs[id] = struct{}{}
	}
	for id := range targetView {
		allIDs[id] = struct{}{}
	}
	sortedIDs := make([]string, 0, len(allIDs))
	for id := range allIDs {
		sortedIDs = append(sortedIDs, id)
	}
	sort.Strings(sortedIDs)

	diff := &branchDiff{
		sourceID:   sID,
		targetID:   tID,
		baseView:   baseView,
		sourceView: sourceView,
		targetView: targetView,
	}
	willDelete := make(map[string]bool)
	for _, id := range sortedIDs {
		bItem := baseView[id]
		sItem := sourceView[id]
		if itemsEqual(bItem, sItem) {
			continue
		}
		if sItem == nil {
			willDelete[id] = true
		}
	}

	collisionSet := make(map[string]bool)
	for _, id := range sortedIDs {
		bItem := baseView[id]
		sItem := sourceView[id]
		tItem := targetView[id]
		if itemsEqual(bItem, sItem) {
			continue
		}
		if !itemsEqual(bItem, tItem) && !itemsEqual(sItem, tItem) {
			reason := "both_modified"
			path := itemPathFromMap(sourceView, id)
			if sItem == nil {
				reason = "delete_modify"
				path = itemPathFromMap(targetView, id)
			} else if tItem == nil {
				reason = "modify_delete"
			}
			diff.conflicts = append(diff.conflicts, spaceapi.BranchConflict{
				Path:   path,
				ItemID: id,
				Reason: reason,
			})
		}
		if sItem != nil {
			pk := parentKeyID(sItem.ParentItemID)
			nk := nameKey(sItem.Name, st.CaseSensitive)
			if otherID := targetKids[pk][nk]; otherID != "" && otherID != sItem.ID && !willDelete[otherID] {
				diff.conflicts = append(diff.conflicts, spaceapi.BranchConflict{
					Path:   itemPathFromMap(sourceView, sItem.ID),
					ItemID: sItem.ID,
					Reason: "path_collision",
				})
				if !collisionSet[otherID] {
					collisionSet[otherID] = true
					diff.collisions = append(diff.collisions, otherID)
				}
			}
		}
		if bItem == nil && sItem != nil {
			diff.creates = append(diff.creates, sItem)
		} else if bItem != nil && sItem != nil {
			diff.updates = append(diff.updates, sItem)
		} else if bItem != nil && sItem == nil {
			diff.deletes = append(diff.deletes, id)
		}
	}
	if diff.conflicts == nil {
		diff.conflicts = []spaceapi.BranchConflict{}
	}
	return diff, nil
}

func (b *Backend) BranchConflicts(ctx context.Context, branchID, targetBranch string) (*spaceapi.BranchConflictsResponse, error) {
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	b.mu.RLock()
	diff, err := computeBranchDiff(b.state, b.idx, branchID, targetBranch)
	b.mu.RUnlock()
	if err != nil {
		return nil, err
	}
	return &spaceapi.BranchConflictsResponse{
		SourceBranchID: diff.sourceID,
		TargetBranchID: diff.targetID,
		CanLand:        len(diff.conflicts) == 0,
		Conflicts:      diff.conflicts,
		CreateCount:    len(diff.creates),
		UpdateCount:    len(diff.updates),
		DeleteCount:    len(diff.deletes),
	}, nil
}

func (b *Backend) LandBranch(ctx context.Context, branchID string, req spaceapi.LandBranchRequest) (*spaceapi.LandBranchResult, error) {
	strategy := strings.TrimSpace(req.Strategy)
	if strategy == "" {
		strategy = "fail"
	}
	if strategy != "fail" && strategy != "source_wins" {
		return nil, apiErr(400, "invalid_strategy", fmt.Sprintf("unsupported land strategy %q", strategy))
	}

	var result *spaceapi.LandBranchResult
	sID := normBranch(branchID)
	tID := normBranch(req.TargetBranch)
	if req.TargetBranch == "" {
		if err := b.sync(ctx); err != nil {
			return nil, err
		}
		b.mu.RLock()
		if br, ok := b.state.Branches[sID]; ok && br != nil && br.DeletedAt == "" && br.ParentBranchID != nil {
			tID = *br.ParentBranchID
		}
		b.mu.RUnlock()
	}

	rev, err := b.commit(ctx, tID, func(tx *stateTx) error {
		diff, err := computeBranchDiff(tx.base, tx.baseIdx, sID, tID)
		if err != nil {
			return err
		}
		if len(diff.conflicts) > 0 && strategy != "source_wins" {
			return apiErr(409, "branch_conflict", fmt.Sprintf("branch %q has %d conflict(s)", diff.sourceID, len(diff.conflicts)))
		}
		applied := 0
		delSet := make(map[string]bool)
		for _, id := range diff.deletes {
			if tx.getItem(id) != nil {
				tx.deleteItem(id)
				delSet[id] = true
				applied++
			}
		}
		if strategy == "source_wins" {
			for _, id := range diff.collisions {
				if !delSet[id] && tx.getItem(id) != nil {
					tx.deleteItem(id)
					delSet[id] = true
				}
			}
		}
		upserts := make([]*spaceapi.FileSpaceItem, 0, len(diff.creates)+len(diff.updates))
		upserts = append(upserts, diff.creates...)
		upserts = append(upserts, diff.updates...)
		sort.Slice(upserts, func(i, j int) bool {
			if (upserts[i].Kind == "folder") != (upserts[j].Kind == "folder") {
				return upserts[i].Kind == "folder"
			}
			return upserts[i].ID < upserts[j].ID
		})
		for _, it := range upserts {
			cp := cloneItem(it)
			cp.BranchID = tx.branchID
			cp.Version = tx.nextItemVersion(cp.ID)
			cp.ModifiedAt = tx.now
			tx.putItem(cp)
			applied++
		}
		result = &spaceapi.LandBranchResult{
			Landed:         true,
			Revision:       tx.rev,
			AppliedCount:   applied,
			TargetBranchID: diff.targetID,
			SourceBranchID: diff.sourceID,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if result != nil {
		result.Revision = rev
	}
	return result, nil
}

func (b *Backend) DeleteBranch(ctx context.Context, branchID string) (*spaceapi.DeleteBranchResponse, error) {
	bID := normBranch(branchID)
	if bID == mainBranchID {
		return nil, apiErr(400, "invalid_branch", "cannot delete main branch")
	}
	_, err := b.commit(ctx, mainBranchID, func(tx *stateTx) error {
		br, ok := tx.base.Branches[bID]
		if !ok || br == nil || br.DeletedAt != "" {
			return apiErr(404, "branch_not_found", fmt.Sprintf("branch %q not found", bID))
		}
		tx.events = append(tx.events, StateEvent{
			Type:      evDeleteBranch,
			BranchID:  bID,
			DeletedAt: tx.now,
		})
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &spaceapi.DeleteBranchResponse{Deleted: true, ID: bID}, nil
}

func visibleVersions(st *snapshotState, branchID, itemID string) ([]spaceapi.FileVersionEntry, error) {
	steps, err := branchChain(st, branchID)
	if err != nil {
		return nil, err
	}
	stepByBranch := make(map[string]chainStep, len(steps))
	for _, s := range steps {
		stepByBranch[s.branchID] = s
	}
	var vers []spaceapi.FileVersionEntry
	for _, v := range st.Versions[itemID] {
		s, ok := stepByBranch[normBranch(v.BranchID)]
		if !ok || v.Revision <= s.minRev || v.Revision > s.cutoff {
			continue
		}
		vers = append(vers, cloneVersion(v))
	}
	return vers, nil
}

func (b *Backend) ListVersions(ctx context.Context, path, branch string, limit int) (*spaceapi.ListVersionsResponse, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	branchID := normBranch(branch)
	b.mu.RLock()
	it, _, _, err := b.lookupLocked(segs, branchID)
	var vers []spaceapi.FileVersionEntry
	if err == nil {
		vers, err = visibleVersions(b.state, branchID, it.ID)
	}
	b.mu.RUnlock()
	if err != nil {
		return nil, err
	}
	itemID := it.ID

	sort.Slice(vers, func(i, j int) bool {
		if vers[i].Version != vers[j].Version {
			return vers[i].Version > vers[j].Version
		}
		return vers[i].Revision > vers[j].Revision
	})
	if limit > 0 && len(vers) > limit {
		vers = vers[:limit]
	}
	if vers == nil {
		vers = []spaceapi.FileVersionEntry{}
	}
	return &spaceapi.ListVersionsResponse{
		ItemID:   itemID,
		BranchID: branchID,
		Versions: vers,
	}, nil
}

func (b *Backend) RevertVersion(ctx context.Context, req spaceapi.RevertVersionRequest) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(req.Path)
	if err != nil {
		return nil, err
	}
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot revert root")
	}
	return b.commitItem(ctx, req.Branch, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		cur, err := tx.resolvePath(segs)
		if err != nil {
			return nil, err
		}
		vers, err := visibleVersions(tx.base, tx.branchID, cur.ID)
		if err != nil {
			return nil, err
		}
		var targetVer *spaceapi.FileVersionEntry
		for i := range vers {
			if vers[i].Version == req.Version {
				targetVer = &vers[i]
				break
			}
		}
		if targetVer == nil {
			return nil, apiErr(404, "version_not_found", fmt.Sprintf("version %d not found for %q", req.Version, formatPath(segs)))
		}
		restored := resolveVersionItem(tx.base, *targetVer)
		restored.ID = cur.ID
		restored.ParentItemID = clonePtr(cur.ParentItemID)
		restored.Name = cur.Name
		restored.InodeID = cur.InodeID
		restored.BranchID = tx.branchID
		restored.Version = tx.nextItemVersion(cur.ID)
		restored.ModifiedAt = tx.now
		tx.putItem(restored)
		tx.propagateHardlinkContent(restored)
		return restored, nil
	})
}
