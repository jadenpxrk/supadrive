package s3meta

import (
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"

	"supadrive/internal/spaceapi"
)

type stateTx struct {
	base        *snapshotState
	baseIdx     *stateIndex
	rev         int64
	branchID    string
	now         string
	fileSpaceID string

	caseSensitive bool
	isMain        bool

	items        map[string]*spaceapi.FileSpaceItem
	childOverlay map[string]string
	branchView   map[string]*spaceapi.FileSpaceItem
	branchKids   map[string]map[string]string
	nextVer      map[string]int
	tombstones   map[string]*TombstoneRecord
	events       []StateEvent
	changes      []spaceapi.FileSpaceChange
}

func newStateTx(st *snapshotState, idx *stateIndex, rev int64, branchID, now, fileSpaceID string) (*stateTx, error) {
	b := normBranch(branchID)
	tx := &stateTx{
		base:          st,
		baseIdx:       idx,
		rev:           rev,
		branchID:      b,
		now:           now,
		fileSpaceID:   fileSpaceID,
		caseSensitive: st.CaseSensitive,
		isMain:        b == mainBranchID,
		items:         make(map[string]*spaceapi.FileSpaceItem),
		childOverlay:  make(map[string]string),
		nextVer:       make(map[string]int),
		tombstones:    make(map[string]*TombstoneRecord),
	}
	if !tx.isMain {
		eff, err := effectiveItemsForBranch(st, idx, b)
		if err != nil {
			return nil, err
		}
		tx.branchView = eff
		tx.branchKids = buildChildrenMap(eff, tx.caseSensitive)
	}
	return tx, nil
}

func (tx *stateTx) getItem(id string) *spaceapi.FileSpaceItem {
	if tx.isMain {
		if it, ok := tx.items[id]; ok {
			return it
		}
		return tx.base.Items[id]
	}
	return tx.branchView[id]
}

func (tx *stateTx) getChild(parentID, name string) *spaceapi.FileSpaceItem {
	nk := nameKey(name, tx.caseSensitive)
	if tx.isMain {
		ovKey := parentID + "\x00" + nk
		if id, ok := tx.childOverlay[ovKey]; ok {
			if id == "" {
				return nil
			}
			return tx.getItem(id)
		}
		children := tx.baseIdx.childrenByParent[indexParentKey(mainBranchID, parentID)]
		if children == nil {
			return nil
		}
		id := children[nk]
		if id == "" {
			return nil
		}
		return tx.getItem(id)
	}
	kids := tx.branchKids[parentID]
	if kids == nil {
		return nil
	}
	id := kids[nk]
	if id == "" {
		return nil
	}
	return tx.branchView[id]
}

func (tx *stateTx) listChildren(parentID string) []*spaceapi.FileSpaceItem {
	seen := make(map[string]struct{})
	var out []*spaceapi.FileSpaceItem
	if tx.isMain {
		if children := tx.baseIdx.childrenByParent[indexParentKey(mainBranchID, parentID)]; children != nil {
			for nk, id := range children {
				ovKey := parentID + "\x00" + nk
				if ovID, ok := tx.childOverlay[ovKey]; ok {
					id = ovID
				}
				if id == "" {
					continue
				}
				if _, dup := seen[id]; dup {
					continue
				}
				if it := tx.getItem(id); it != nil {
					seen[id] = struct{}{}
					out = append(out, it)
				}
			}
		}
		prefix := parentID + "\x00"
		for ovKey, id := range tx.childOverlay {
			if id == "" || !strings.HasPrefix(ovKey, prefix) {
				continue
			}
			if _, dup := seen[id]; dup {
				continue
			}
			if it := tx.getItem(id); it != nil {
				seen[id] = struct{}{}
				out = append(out, it)
			}
		}
		return out
	}
	for _, id := range tx.branchKids[parentID] {
		if it := tx.branchView[id]; it != nil {
			out = append(out, it)
		}
	}
	return out
}

func (tx *stateTx) siblingInodes(inodeID string) []*spaceapi.FileSpaceItem {
	if inodeID == "" {
		return nil
	}
	var out []*spaceapi.FileSpaceItem
	if tx.isMain {
		seen := make(map[string]struct{})
		if set := tx.baseIdx.inodes[indexInodeKey(mainBranchID, inodeID)]; set != nil {
			for id := range set {
				if it := tx.getItem(id); it != nil && it.Kind == "file" && it.InodeID == inodeID {
					seen[id] = struct{}{}
					out = append(out, it)
				}
			}
		}
		for id, it := range tx.items {
			if it == nil || it.Kind != "file" || it.InodeID != inodeID {
				continue
			}
			if _, ok := seen[id]; !ok {
				out = append(out, it)
			}
		}
		return out
	}
	for _, it := range tx.branchView {
		if it != nil && it.Kind == "file" && it.InodeID == inodeID {
			out = append(out, it)
		}
	}
	return out
}

func (tx *stateTx) nlinkOf(it *spaceapi.FileSpaceItem) int {
	if it.Kind != "file" || it.InodeID == "" {
		return 1
	}
	n := len(tx.siblingInodes(it.InodeID))
	if n < 1 {
		return 1
	}
	return n
}

func (tx *stateTx) nextItemVersion(id string) int {
	if v, ok := tx.nextVer[id]; ok {
		tx.nextVer[id] = v + 1
		return v + 1
	}
	maxVer := 0
	if cur := tx.getItem(id); cur != nil && cur.Version > maxVer {
		maxVer = cur.Version
	}
	for _, v := range tx.base.Versions[id] {
		if v.Version > maxVer {
			maxVer = v.Version
		}
	}
	next := maxVer + 1
	tx.nextVer[id] = next
	return next
}

func (tx *stateTx) resolvePath(segs []string) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		r := syntheticRoot(tx.fileSpaceID, tx.branchID, tx.rev)
		return &r, nil
	}
	parentID := rootItemID
	var cur *spaceapi.FileSpaceItem
	for i, seg := range segs {
		it := tx.getChild(parentID, seg)
		if it == nil {
			return nil, apiErr(404, "not_found", fmt.Sprintf("path %q not found", formatPath(segs)))
		}
		if i < len(segs)-1 && it.Kind != "folder" {
			return nil, apiErr(400, "not_a_directory", fmt.Sprintf("%q is not a directory", formatPath(segs[:i+1])))
		}
		cur = it
		parentID = it.ID
	}
	return cur, nil
}

func (tx *stateTx) ensureParent(dirSegs []string, mkdirs bool, mode *uint32) (string, error) {
	parentID := rootItemID
	for i, seg := range dirSegs {
		existing := tx.getChild(parentID, seg)
		if existing != nil {
			if existing.Kind != "folder" {
				return "", apiErr(400, "not_a_directory", fmt.Sprintf("%q is not a directory", formatPath(dirSegs[:i+1])))
			}
			parentID = existing.ID
			continue
		}
		if !mkdirs {
			return "", apiErr(404, "parent_not_found", fmt.Sprintf("parent directory %q not found", formatPath(dirSegs[:i+1])))
		}
		var m *uint32
		if i == len(dirSegs)-1 {
			m = modeOrDefault(mode, 0o755)
		} else {
			m = modeOrDefault(nil, 0o755)
		}
		folder := &spaceapi.FileSpaceItem{
			ID:           uuid.NewString(),
			FileSpaceID:  tx.fileSpaceID,
			BranchID:     tx.branchID,
			ParentItemID: parentPtr(parentID),
			Kind:         "folder",
			Name:         seg,
			Mode:         m,
			Version:      1,
			ModifiedAt:   tx.now,
		}
		tx.putItem(folder)
		parentID = folder.ID
	}
	return parentID, nil
}

func (tx *stateTx) putItem(it *spaceapi.FileSpaceItem) {
	cp := cloneItem(it)
	cp.BranchID = tx.branchID
	cp.FileSpaceID = tx.fileSpaceID
	old := tx.getItem(cp.ID)
	if old != nil {
		oldPK := parentKeyID(old.ParentItemID)
		oldNK := nameKey(old.Name, tx.caseSensitive)
		if tx.isMain {
			ovKey := oldPK + "\x00" + oldNK
			tx.childOverlay[ovKey] = ""
		} else {
			if kids := tx.branchKids[oldPK]; kids != nil && kids[oldNK] == cp.ID {
				delete(kids, oldNK)
			}
		}
	}
	newPK := parentKeyID(cp.ParentItemID)
	newNK := nameKey(cp.Name, tx.caseSensitive)
	if tx.isMain {
		tx.items[cp.ID] = cp
		tx.childOverlay[newPK+"\x00"+newNK] = cp.ID
	} else {
		tx.branchView[cp.ID] = cp
		kids := tx.branchKids[newPK]
		if kids == nil {
			kids = make(map[string]string)
			tx.branchKids[newPK] = kids
		}
		kids[newNK] = cp.ID
	}
	if !tx.isMain {
		if _, hadTomb := tx.base.Tombstones[tx.branchID][cp.ID]; hadTomb || tx.tombstones[cp.ID] != nil {
			tx.tombstones[cp.ID] = nil
			tx.events = append(tx.events, StateEvent{
				Type:     evDeleteTombstone,
				BranchID: tx.branchID,
				ItemID:   cp.ID,
			})
		}
	}
	ver := versionFromItem(cp, tx.branchID, tx.rev, tx.now)
	tx.events = append(tx.events,
		StateEvent{
			Type:     evUpsertItem,
			BranchID: tx.branchID,
			ItemID:   cp.ID,
			Item:     cloneItem(cp),
		},
		StateEvent{
			Type:     evAddVersion,
			BranchID: tx.branchID,
			ItemID:   cp.ID,
			Version:  &ver,
			Item:     cloneItem(cp),
		},
	)
	if tx.isMain {
		chItem := cloneItem(cp)
		chItem.Nlink = tx.nlinkOf(chItem)
		tx.changes = append(tx.changes, spaceapi.FileSpaceChange{
			Revision:  tx.rev,
			Operation: "upsert",
			ItemID:    cp.ID,
			Item:      chItem,
		})
	}
}

func (tx *stateTx) deleteItem(id string) {
	old := tx.getItem(id)
	if old != nil {
		pk := parentKeyID(old.ParentItemID)
		nk := nameKey(old.Name, tx.caseSensitive)
		if tx.isMain {
			tx.childOverlay[pk+"\x00"+nk] = ""
			tx.items[id] = nil
		} else {
			if kids := tx.branchKids[pk]; kids != nil && kids[nk] == id {
				delete(kids, nk)
			}
			delete(tx.branchView, id)
		}
	}
	tx.events = append(tx.events, StateEvent{
		Type:     evDeleteItem,
		BranchID: tx.branchID,
		ItemID:   id,
	})
	if !tx.isMain {
		tomb := TombstoneRecord{DeletedAt: tx.now, Revision: tx.rev}
		tx.tombstones[id] = &tomb
		tx.events = append(tx.events, StateEvent{
			Type:      evPutTombstone,
			BranchID:  tx.branchID,
			ItemID:    id,
			Tombstone: &tomb,
		})
	} else {
		tx.changes = append(tx.changes, spaceapi.FileSpaceChange{
			Revision:  tx.rev,
			Operation: "delete",
			ItemID:    id,
		})
	}
}

func (tx *stateTx) collectDescendants(rootID string) []string {
	var order []string
	var visit func(pid string)
	visit = func(pid string) {
		children := tx.listChildren(pid)
		sort.Slice(children, func(i, j int) bool { return children[i].ID < children[j].ID })
		for _, ch := range children {
			if ch.Kind == "folder" {
				visit(ch.ID)
			}
			order = append(order, ch.ID)
		}
	}
	visit(rootID)
	return order
}

func (tx *stateTx) isDescendant(candidateID, ancestorID string) bool {
	cur := candidateID
	seen := 0
	for cur != "" && cur != rootItemID && seen < 512 {
		if cur == ancestorID {
			return true
		}
		it := tx.getItem(cur)
		if it == nil {
			return false
		}
		cur = parentKeyID(it.ParentItemID)
		seen++
	}
	return false
}

func (tx *stateTx) finalize() *CommitRecord {
	if len(tx.events) == 0 {
		return nil
	}
	if !tx.isMain {
		tx.events = append(tx.events, StateEvent{
			Type:         evSetBranchHead,
			BranchID:     tx.branchID,
			HeadRevision: tx.rev,
		})
	}
	c := &CommitRecord{
		Revision:  tx.rev,
		BranchID:  tx.branchID,
		Timestamp: tx.now,
		Changes:   tx.changes,
		Events:    tx.events,
	}
	if !tx.base.CaseSensitiveSet {
		cs := tx.caseSensitive
		c.CaseSensitive = &cs
	}
	return c
}
