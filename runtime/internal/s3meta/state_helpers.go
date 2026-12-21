package s3meta

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"

	"supadrive/internal/spaceapi"
)

func cloneChunks(chunks []map[string]any) []map[string]any {
	if len(chunks) == 0 {
		return nil
	}
	out := make([]map[string]any, len(chunks))
	for i, ch := range chunks {
		m := make(map[string]any, len(ch))
		for k, v := range ch {
			m[k] = v
		}
		out[i] = m
	}
	return out
}

func cloneItem(it *spaceapi.FileSpaceItem) *spaceapi.FileSpaceItem {
	if it == nil {
		return nil
	}
	cp := *it
	cp.ParentItemID = clonePtr(it.ParentItemID)
	cp.Mode = clonePtr(it.Mode)
	cp.SizeBytes = clonePtr(it.SizeBytes)
	cp.OriginItemID = clonePtr(it.OriginItemID)
	cp.ChunkSizeBytes = clonePtr(it.ChunkSizeBytes)
	cp.SlabOffset = clonePtr(it.SlabOffset)
	cp.SlabLength = clonePtr(it.SlabLength)
	cp.DekVersion = clonePtr(it.DekVersion)
	cp.Chunks = cloneChunks(it.Chunks)
	return &cp
}

func cloneVersion(v spaceapi.FileVersionEntry) spaceapi.FileVersionEntry {
	cp := v
	cp.ParentItemID = clonePtr(v.ParentItemID)
	cp.SizeBytes = clonePtr(v.SizeBytes)
	cp.Mode = clonePtr(v.Mode)
	cp.ChunkSizeBytes = clonePtr(v.ChunkSizeBytes)
	cp.Chunks = cloneChunks(v.Chunks)
	return cp
}

func cloneBranch(b *BranchRecord) *BranchRecord {
	if b == nil {
		return nil
	}
	cp := *b
	cp.ParentBranchID = clonePtr(b.ParentBranchID)
	return &cp
}

func cloneState(st *snapshotState) *snapshotState {
	out := &snapshotState{
		Revision:         st.Revision,
		CaseSensitive:    st.CaseSensitive,
		CaseSensitiveSet: st.CaseSensitiveSet,
		Items:            make(map[string]*spaceapi.FileSpaceItem, len(st.Items)),
		BranchItems:      make(map[string]map[string]*spaceapi.FileSpaceItem, len(st.BranchItems)),
		Branches:         make(map[string]*BranchRecord, len(st.Branches)),
		Tombstones:       make(map[string]map[string]TombstoneRecord, len(st.Tombstones)),
		Versions:         make(map[string][]spaceapi.FileVersionEntry, len(st.Versions)),
		VersionItems:     make(map[string]map[string]map[int]*spaceapi.FileSpaceItem, len(st.VersionItems)),
	}
	for k, v := range st.Items {
		out.Items[k] = cloneItem(v)
	}
	for bk, bm := range st.BranchItems {
		nm := make(map[string]*spaceapi.FileSpaceItem, len(bm))
		for k, v := range bm {
			nm[k] = cloneItem(v)
		}
		out.BranchItems[bk] = nm
	}
	for k, v := range st.Branches {
		out.Branches[k] = cloneBranch(v)
	}
	for bk, tm := range st.Tombstones {
		nm := make(map[string]TombstoneRecord, len(tm))
		for k, v := range tm {
			nm[k] = v
		}
		out.Tombstones[bk] = nm
	}
	for k, list := range st.Versions {
		nl := make([]spaceapi.FileVersionEntry, len(list))
		for i, v := range list {
			nl[i] = cloneVersion(v)
		}
		out.Versions[k] = nl
	}
	for bk, bm := range st.VersionItems {
		nb := make(map[string]map[int]*spaceapi.FileSpaceItem, len(bm))
		for ik, im := range bm {
			ni := make(map[int]*spaceapi.FileSpaceItem, len(im))
			for ver, it := range im {
				ni[ver] = cloneItem(it)
			}
			nb[ik] = ni
		}
		out.VersionItems[bk] = nb
	}
	return out
}

func clonePtr[T any](p *T) *T {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func parentPtr(parentID string) *string {
	if parentID == rootItemID {
		return nil
	}
	p := parentID
	return &p
}

func modeOrDefault(mode *uint32, def uint32) *uint32 {
	m := def
	if mode != nil {
		m = *mode & 0o7777
	}
	return &m
}

func resolveVersionItem(st *snapshotState, v spaceapi.FileVersionEntry) *spaceapi.FileSpaceItem {
	vb := normBranch(v.BranchID)
	if bm, ok := st.VersionItems[vb]; ok {
		if im, ok := bm[v.ItemID]; ok {
			if saved, ok := im[v.Version]; ok {
				return cloneItem(saved)
			}
		}
	}
	return itemFromVersion(v)
}

func itemFromVersion(v spaceapi.FileVersionEntry) *spaceapi.FileSpaceItem {
	return &spaceapi.FileSpaceItem{
		ID:              v.ItemID,
		FileSpaceID:     v.FileSpaceID,
		BranchID:        normBranch(v.BranchID),
		ParentItemID:    clonePtr(v.ParentItemID),
		Kind:            v.Kind,
		Name:            v.Name,
		Mode:            clonePtr(v.Mode),
		LinkTarget:      v.LinkTarget,
		Version:         v.Version,
		SizeBytes:       clonePtr(v.SizeBytes),
		ContentType:     v.ContentType,
		ModifiedAt:      v.CreatedAt,
		ObjectKey:       v.ObjectKey,
		ObjectETag:      v.ObjectETag,
		ObjectVersionID: v.ObjectVersionID,
		ContentSha256:   v.ContentSha256,
		ChunkSizeBytes:  clonePtr(v.ChunkSizeBytes),
		Chunks:          cloneChunks(v.Chunks),
	}
}

func versionFromItem(it *spaceapi.FileSpaceItem, branchID string, rev int64, createdAt string) spaceapi.FileVersionEntry {
	return spaceapi.FileVersionEntry{
		ID:              uuid.NewString(),
		FileSpaceID:     it.FileSpaceID,
		BranchID:        normBranch(branchID),
		ItemID:          it.ID,
		Version:         it.Version,
		Revision:        rev,
		Name:            it.Name,
		ParentItemID:    clonePtr(it.ParentItemID),
		Kind:            it.Kind,
		SizeBytes:       clonePtr(it.SizeBytes),
		ContentType:     it.ContentType,
		Mode:            clonePtr(it.Mode),
		LinkTarget:      it.LinkTarget,
		ObjectKey:       it.ObjectKey,
		ObjectETag:      it.ObjectETag,
		ObjectVersionID: it.ObjectVersionID,
		ContentSha256:   it.ContentSha256,
		ChunkSizeBytes:  clonePtr(it.ChunkSizeBytes),
		Chunks:          cloneChunks(it.Chunks),
		CreatedAt:       createdAt,
	}
}

type chainStep struct {
	branchID string
	minRev   int64
	cutoff   int64
}

func branchChain(st *snapshotState, branchID string) ([]chainStep, error) {
	b := normBranch(branchID)
	if b == mainBranchID {
		return []chainStep{{branchID: mainBranchID, minRev: 0, cutoff: math.MaxInt64}}, nil
	}
	var revChain []*BranchRecord
	seen := make(map[string]bool)
	cur := b
	for cur != mainBranchID {
		if seen[cur] {
			return nil, apiErr(400, "invalid_branch", "branch parent cycle detected")
		}
		seen[cur] = true
		br, ok := st.Branches[cur]
		if !ok || br == nil || br.DeletedAt != "" {
			return nil, apiErr(404, "branch_not_found", fmt.Sprintf("branch %q not found", cur))
		}
		revChain = append(revChain, br)
		if br.ParentBranchID == nil || *br.ParentBranchID == "" {
			cur = mainBranchID
		} else {
			cur = *br.ParentBranchID
		}
	}
	steps := make([]chainStep, 0, len(revChain)+1)
	firstChild := revChain[len(revChain)-1]
	steps = append(steps, chainStep{branchID: mainBranchID, minRev: 0, cutoff: firstChild.BaseRevision})
	for i := len(revChain) - 1; i >= 0; i-- {
		cutoff := int64(math.MaxInt64)
		if i > 0 {
			cutoff = revChain[i-1].BaseRevision
		}
		steps = append(steps, chainStep{branchID: revChain[i].ID, minRev: revChain[i].BaseRevision, cutoff: cutoff})
	}
	return steps, nil
}

func latestVersionOnBranch(st *snapshotState, branchID, itemID string, minRev, cutoff int64) *spaceapi.FileVersionEntry {
	vers := st.Versions[itemID]
	var best *spaceapi.FileVersionEntry
	for i := range vers {
		v := &vers[i]
		if normBranch(v.BranchID) != branchID || v.Revision <= minRev || v.Revision > cutoff {
			continue
		}
		if best == nil || v.Revision > best.Revision || (v.Revision == best.Revision && v.Version > best.Version) {
			best = v
		}
	}
	return best
}

func snapshotAtStep(st *snapshotState, idx *stateIndex, step chainStep, eff map[string]*spaceapi.FileSpaceItem) {
	candidates := make(map[string]struct{})
	if step.branchID == mainBranchID {
		for id := range st.Items {
			candidates[id] = struct{}{}
		}
	} else {
		for id := range st.BranchItems[step.branchID] {
			candidates[id] = struct{}{}
		}
	}
	if idx != nil {
		for id := range idx.versionsByBranch[step.branchID] {
			candidates[id] = struct{}{}
		}
	} else {
		for id, vers := range st.Versions {
			for _, v := range vers {
				if normBranch(v.BranchID) == step.branchID {
					candidates[id] = struct{}{}
					break
				}
			}
		}
	}
	tombs := st.Tombstones[step.branchID]
	for id := range tombs {
		candidates[id] = struct{}{}
	}

	isUnbounded := step.cutoff == math.MaxInt64
	for id := range candidates {
		bestVer := latestVersionOnBranch(st, step.branchID, id, step.minRev, step.cutoff)
		tomb, hasTomb := tombs[id]
		if hasTomb && (tomb.Revision <= step.minRev || tomb.Revision > step.cutoff) {
			hasTomb = false
		}
		if hasTomb && (bestVer == nil || tomb.Revision >= bestVer.Revision) {
			delete(eff, id)
			continue
		}
		if bestVer != nil {
			eff[id] = resolveVersionItem(st, *bestVer)
			continue
		}
		if isUnbounded {
			if step.branchID == mainBranchID {
				if live, ok := st.Items[id]; ok && live != nil {
					eff[id] = cloneItem(live)
				}
			} else if bm, ok := st.BranchItems[step.branchID]; ok {
				if live, ok := bm[id]; ok && live != nil {
					eff[id] = cloneItem(live)
				}
			}
		}
	}
}

func effectiveItemsForBranch(st *snapshotState, idx *stateIndex, branchID string) (map[string]*spaceapi.FileSpaceItem, error) {
	return effectiveItemsAtCutoff(st, idx, branchID, math.MaxInt64)
}

func effectiveItemsAtCutoff(st *snapshotState, idx *stateIndex, branchID string, cutoff int64) (map[string]*spaceapi.FileSpaceItem, error) {
	steps, err := branchChain(st, branchID)
	if err != nil {
		return nil, err
	}
	eff := make(map[string]*spaceapi.FileSpaceItem)
	for _, step := range steps {
		if step.cutoff > cutoff {
			step.cutoff = cutoff
		}
		snapshotAtStep(st, idx, step, eff)
	}
	return eff, nil
}

func parsePathSegments(raw string) ([]string, error) {
	if strings.ContainsRune(raw, 0) || strings.ContainsRune(raw, '\\') {
		return nil, apiErr(400, "invalid_path", "path contains invalid characters")
	}
	if raw == "" || raw == "/" {
		return nil, nil
	}
	trimmed := strings.Trim(raw, "/")
	if trimmed == "" {
		return nil, nil
	}
	parts := strings.Split(trimmed, "/")
	segs := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" {
			continue
		}
		if p == "." || p == ".." || len(p) > 255 {
			return nil, apiErr(400, "invalid_path", fmt.Sprintf("invalid path segment %q", p))
		}
		segs = append(segs, p)
	}
	return segs, nil
}

func formatPath(segs []string) string {
	if len(segs) == 0 {
		return "/"
	}
	return "/" + strings.Join(segs, "/")
}

func validateBranchName(name string) (string, error) {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "", apiErr(400, "invalid_branch", "branch name is required")
	}
	if trimmed == mainBranchID {
		return "", apiErr(409, "branch_exists", "branch main already exists")
	}
	if strings.ContainsAny(trimmed, "/\\\x00 \t\n\r") {
		return "", apiErr(400, "invalid_branch", fmt.Sprintf("invalid branch name %q", trimmed))
	}
	return trimmed, nil
}

func apiErr(status int, code, msg string) *spaceapi.APIError {
	return &spaceapi.APIError{
		StatusCode: status,
		Code:       code,
		Message:    msg,
	}
}

func syntheticRoot(fileSpaceID, branchID string, rev int64) spaceapi.FileSpaceItem {
	mode := uint32(0o755)
	return spaceapi.FileSpaceItem{
		ID:          rootItemID,
		FileSpaceID: fileSpaceID,
		BranchID:    normBranch(branchID),
		Kind:        "folder",
		Name:        "/",
		Mode:        &mode,
		Version:     1,
		ModifiedAt:  time.Unix(0, 0).UTC().Format(time.RFC3339Nano),
	}
}

func mainNlink(idx *stateIndex, it *spaceapi.FileSpaceItem) int {
	if it.Kind != "file" || it.InodeID == "" {
		return 1
	}
	n := len(idx.inodes[indexInodeKey(mainBranchID, it.InodeID)])
	if n < 1 {
		return 1
	}
	return n
}

func effNlink(items map[string]*spaceapi.FileSpaceItem, it *spaceapi.FileSpaceItem) int {
	if it.Kind != "file" || it.InodeID == "" {
		return 1
	}
	n := 0
	for _, cand := range items {
		if cand != nil && cand.Kind == "file" && cand.InodeID == it.InodeID {
			n++
		}
	}
	if n < 1 {
		return 1
	}
	return n
}

func buildChildrenMap(items map[string]*spaceapi.FileSpaceItem, caseSensitive bool) map[string]map[string]string {
	out := make(map[string]map[string]string)
	for _, it := range items {
		if it == nil {
			continue
		}
		pk := parentKeyID(it.ParentItemID)
		m := out[pk]
		if m == nil {
			m = make(map[string]string)
			out[pk] = m
		}
		m[nameKey(it.Name, caseSensitive)] = it.ID
	}
	return out
}

func itemPathFromMap(items map[string]*spaceapi.FileSpaceItem, id string) string {
	var parts []string
	cur := id
	seen := 0
	for cur != "" && cur != rootItemID && seen < 512 {
		it, ok := items[cur]
		if !ok || it == nil {
			break
		}
		parts = append(parts, it.Name)
		cur = parentKeyID(it.ParentItemID)
		seen++
	}
	for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
		parts[i], parts[j] = parts[j], parts[i]
	}
	return formatPath(parts)
}

func itemsEqual(a, b *spaceapi.FileSpaceItem) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return a.Kind == b.Kind &&
		a.Name == b.Name &&
		parentKeyID(a.ParentItemID) == parentKeyID(b.ParentItemID) &&
		a.LinkTarget == b.LinkTarget &&
		a.ObjectKey == b.ObjectKey &&
		a.ObjectETag == b.ObjectETag &&
		a.ContentSha256 == b.ContentSha256 &&
		a.ContentType == b.ContentType &&
		a.Encrypted == b.Encrypted &&
		a.EncryptionIV == b.EncryptionIV &&
		a.InodeID == b.InodeID &&
		ptrEqual(a.Mode, b.Mode) &&
		ptrEqual(a.SizeBytes, b.SizeBytes) &&
		ptrEqual(a.SlabOffset, b.SlabOffset) &&
		ptrEqual(a.SlabLength, b.SlabLength) &&
		ptrEqual(a.DekVersion, b.DekVersion)
}

func ptrEqual[T comparable](a, b *T) bool {
	if a == nil && b == nil {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	return *a == *b
}
