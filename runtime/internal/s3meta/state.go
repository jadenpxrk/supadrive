package s3meta

import (
	"fmt"
	"strings"

	"supadrive/internal/spaceapi"
)

const (
	mainBranchID              = "main"
	rootItemID                = "root"
	s3KeyScheme               = "s3key://"
	defaultCheckpointInterval = int64(64)
	defaultMaxCASRetries      = 32

	evUpsertItem       = "upsert_item"
	evDeleteItem       = "delete_item"
	evAddVersion       = "add_version"
	evCreateBranch     = "create_branch"
	evDeleteBranch     = "delete_branch"
	evSetBranchHead    = "set_branch_head"
	evPutTombstone     = "put_tombstone"
	evDeleteTombstone  = "delete_tombstone"
	evSetCaseSensitive = "set_case_sensitive"
)

type layout struct {
	prefix string
}

func normalizePrefix(raw string) string {
	return strings.Trim(strings.TrimSpace(raw), "/")
}

func (l layout) join(rel string) string {
	if l.prefix == "" {
		return rel
	}
	return l.prefix + "/" + rel
}

func (l layout) headKey() string {
	return l.join("meta/head.json")
}

func (l layout) commitsPrefix() string {
	return l.join("meta/commits/")
}

func (l layout) commitKey(rev int64) string {
	return l.join(fmt.Sprintf("meta/commits/%020d.json", rev))
}

func (l layout) snapshotKey(rev int64) string {
	return l.join(fmt.Sprintf("meta/snapshots/%020d.json.gz", rev))
}

func (l layout) slabKey(id string) string {
	return l.join("slabs/" + id + ".slab")
}

func (l layout) objectKey(id string) string {
	return l.join("objects/" + id)
}

type headRecord struct {
	Version          int    `json:"version"`
	Revision         int64  `json:"revision"`
	SnapshotRevision int64  `json:"snapshotRevision"`
	SnapshotKey      string `json:"snapshotKey,omitempty"`
	CaseSensitive    bool   `json:"caseSensitive"`
}

type BranchRecord struct {
	ID             string  `json:"id"`
	ParentBranchID *string `json:"parentBranchID,omitempty"`
	BaseRevision   int64   `json:"baseRevision"`
	HeadRevision   int64   `json:"headRevision"`
	CreatedAt      string  `json:"createdAt"`
	DeletedAt      string  `json:"deletedAt,omitempty"`
}

type TombstoneRecord struct {
	DeletedAt string `json:"deletedAt"`
	Revision  int64  `json:"revision"`
}

type snapshotState struct {
	Revision         int64                                                 `json:"revision"`
	CaseSensitive    bool                                                  `json:"caseSensitive"`
	CaseSensitiveSet bool                                                  `json:"caseSensitiveSet"`
	Items            map[string]*spaceapi.FileSpaceItem                    `json:"items"`
	BranchItems      map[string]map[string]*spaceapi.FileSpaceItem         `json:"branchItems,omitempty"`
	Branches         map[string]*BranchRecord                              `json:"branches"`
	Tombstones       map[string]map[string]TombstoneRecord                 `json:"tombstones,omitempty"`
	Versions         map[string][]spaceapi.FileVersionEntry                `json:"versions,omitempty"`
	VersionItems     map[string]map[string]map[int]*spaceapi.FileSpaceItem `json:"versionItems,omitempty"`
}

type StateEvent struct {
	Type          string                     `json:"type"`
	BranchID      string                     `json:"branchID,omitempty"`
	ItemID        string                     `json:"itemID,omitempty"`
	Item          *spaceapi.FileSpaceItem    `json:"item,omitempty"`
	Version       *spaceapi.FileVersionEntry `json:"version,omitempty"`
	Branch        *BranchRecord              `json:"branch,omitempty"`
	Tombstone     *TombstoneRecord           `json:"tombstone,omitempty"`
	DeletedAt     string                     `json:"deletedAt,omitempty"`
	HeadRevision  int64                      `json:"headRevision,omitempty"`
	CaseSensitive bool                       `json:"caseSensitive,omitempty"`
}

type CommitRecord struct {
	Revision      int64                      `json:"revision"`
	BranchID      string                     `json:"branchID"`
	Timestamp     string                     `json:"timestamp"`
	CaseSensitive *bool                      `json:"caseSensitive,omitempty"`
	Changes       []spaceapi.FileSpaceChange `json:"changes,omitempty"`
	Events        []StateEvent               `json:"events"`
}

type stateIndex struct {
	childrenByParent map[string]map[string]string
	inodes           map[string]map[string]struct{}
	versionsByBranch map[string]map[string]struct{}
}

func newStateIndex() *stateIndex {
	return &stateIndex{
		childrenByParent: make(map[string]map[string]string),
		inodes:           make(map[string]map[string]struct{}),
		versionsByBranch: make(map[string]map[string]struct{}),
	}
}

func newSnapshotState(caseSensitive bool) *snapshotState {
	return &snapshotState{
		CaseSensitive: caseSensitive,
		Items:         make(map[string]*spaceapi.FileSpaceItem),
		BranchItems:   make(map[string]map[string]*spaceapi.FileSpaceItem),
		Branches:      make(map[string]*BranchRecord),
		Tombstones:    make(map[string]map[string]TombstoneRecord),
		Versions:      make(map[string][]spaceapi.FileVersionEntry),
		VersionItems:  make(map[string]map[string]map[int]*spaceapi.FileSpaceItem),
	}
}

func ensureStateMaps(st *snapshotState) {
	if st.Items == nil {
		st.Items = make(map[string]*spaceapi.FileSpaceItem)
	}
	if st.BranchItems == nil {
		st.BranchItems = make(map[string]map[string]*spaceapi.FileSpaceItem)
	}
	if st.Branches == nil {
		st.Branches = make(map[string]*BranchRecord)
	}
	if st.Tombstones == nil {
		st.Tombstones = make(map[string]map[string]TombstoneRecord)
	}
	if st.Versions == nil {
		st.Versions = make(map[string][]spaceapi.FileVersionEntry)
	}
	if st.VersionItems == nil {
		st.VersionItems = make(map[string]map[string]map[int]*spaceapi.FileSpaceItem)
	}
}

func normBranch(branch string) string {
	b := strings.TrimSpace(branch)
	if b == "" {
		return mainBranchID
	}
	return b
}

func parentKeyID(parent *string) string {
	if parent == nil || *parent == "" {
		return rootItemID
	}
	return *parent
}

func indexParentKey(branchID, parentID string) string {
	return branchID + "\x00" + parentID
}

func indexInodeKey(branchID, inodeID string) string {
	return branchID + "\x00" + inodeID
}

func nameKey(name string, caseSensitive bool) string {
	if caseSensitive {
		return name
	}
	return strings.ToLower(name)
}

func (idx *stateIndex) rebuild(st *snapshotState) {
	idx.childrenByParent = make(map[string]map[string]string)
	idx.inodes = make(map[string]map[string]struct{})
	idx.versionsByBranch = make(map[string]map[string]struct{})
	for _, it := range st.Items {
		if it != nil {
			idx.addItem(mainBranchID, it, st.CaseSensitive)
		}
	}
	for branchID, items := range st.BranchItems {
		for _, it := range items {
			if it != nil {
				idx.addItem(branchID, it, st.CaseSensitive)
			}
		}
	}
	for itemID, vers := range st.Versions {
		for _, v := range vers {
			b := normBranch(v.BranchID)
			set := idx.versionsByBranch[b]
			if set == nil {
				set = make(map[string]struct{})
				idx.versionsByBranch[b] = set
			}
			set[itemID] = struct{}{}
		}
	}
}

func (idx *stateIndex) addItem(branchID string, it *spaceapi.FileSpaceItem, caseSensitive bool) {
	pk := indexParentKey(branchID, parentKeyID(it.ParentItemID))
	children := idx.childrenByParent[pk]
	if children == nil {
		children = make(map[string]string)
		idx.childrenByParent[pk] = children
	}
	children[nameKey(it.Name, caseSensitive)] = it.ID
	if it.Kind == "file" && it.InodeID != "" {
		ik := indexInodeKey(branchID, it.InodeID)
		set := idx.inodes[ik]
		if set == nil {
			set = make(map[string]struct{})
			idx.inodes[ik] = set
		}
		set[it.ID] = struct{}{}
	}
}

func (idx *stateIndex) removeItem(branchID string, it *spaceapi.FileSpaceItem, caseSensitive bool) {
	pk := indexParentKey(branchID, parentKeyID(it.ParentItemID))
	if children, ok := idx.childrenByParent[pk]; ok {
		nk := nameKey(it.Name, caseSensitive)
		if children[nk] == it.ID {
			delete(children, nk)
		}
		if len(children) == 0 {
			delete(idx.childrenByParent, pk)
		}
	}
	if it.Kind == "file" && it.InodeID != "" {
		ik := indexInodeKey(branchID, it.InodeID)
		if set, ok := idx.inodes[ik]; ok {
			delete(set, it.ID)
			if len(set) == 0 {
				delete(idx.inodes, ik)
			}
		}
	}
}

func applyCommit(st *snapshotState, idx *stateIndex, c *CommitRecord) {
	ensureStateMaps(st)
	if c.CaseSensitive != nil && !st.CaseSensitiveSet {
		st.CaseSensitive = *c.CaseSensitive
		st.CaseSensitiveSet = true
		if idx != nil {
			idx.rebuild(st)
		}
	}
	for _, ev := range c.Events {
		applyEvent(st, idx, ev)
	}
	if c.Revision > st.Revision {
		st.Revision = c.Revision
	}
}

func applyEvent(st *snapshotState, idx *stateIndex, ev StateEvent) {
	branchID := normBranch(ev.BranchID)
	switch ev.Type {
	case evSetCaseSensitive:
		st.CaseSensitive = ev.CaseSensitive
		st.CaseSensitiveSet = true
		if idx != nil {
			idx.rebuild(st)
		}
	case evUpsertItem:
		if ev.Item == nil {
			return
		}
		cp := cloneItem(ev.Item)
		cp.BranchID = branchID
		if branchID == mainBranchID {
			if old, ok := st.Items[cp.ID]; ok && old != nil && idx != nil {
				idx.removeItem(mainBranchID, old, st.CaseSensitive)
			}
			st.Items[cp.ID] = cp
		} else {
			bm := st.BranchItems[branchID]
			if bm == nil {
				bm = make(map[string]*spaceapi.FileSpaceItem)
				st.BranchItems[branchID] = bm
			}
			if old, ok := bm[cp.ID]; ok && old != nil && idx != nil {
				idx.removeItem(branchID, old, st.CaseSensitive)
			}
			bm[cp.ID] = cp
		}
		if idx != nil {
			idx.addItem(branchID, cp, st.CaseSensitive)
		}
	case evDeleteItem:
		if ev.ItemID == "" {
			return
		}
		if branchID == mainBranchID {
			if old, ok := st.Items[ev.ItemID]; ok {
				if old != nil && idx != nil {
					idx.removeItem(mainBranchID, old, st.CaseSensitive)
				}
				delete(st.Items, ev.ItemID)
			}
		} else if bm, ok := st.BranchItems[branchID]; ok {
			if old, exists := bm[ev.ItemID]; exists {
				if old != nil && idx != nil {
					idx.removeItem(branchID, old, st.CaseSensitive)
				}
				delete(bm, ev.ItemID)
				if len(bm) == 0 {
					delete(st.BranchItems, branchID)
				}
			}
		}
	case evAddVersion:
		if ev.Version == nil {
			return
		}
		v := cloneVersion(*ev.Version)
		vb := normBranch(v.BranchID)
		v.BranchID = vb
		st.Versions[v.ItemID] = append(st.Versions[v.ItemID], v)
		if idx != nil {
			set := idx.versionsByBranch[vb]
			if set == nil {
				set = make(map[string]struct{})
				idx.versionsByBranch[vb] = set
			}
			set[v.ItemID] = struct{}{}
		}
		if ev.Item != nil {
			bm := st.VersionItems[vb]
			if bm == nil {
				bm = make(map[string]map[int]*spaceapi.FileSpaceItem)
				st.VersionItems[vb] = bm
			}
			im := bm[v.ItemID]
			if im == nil {
				im = make(map[int]*spaceapi.FileSpaceItem)
				bm[v.ItemID] = im
			}
			cp := cloneItem(ev.Item)
			cp.BranchID = vb
			im[v.Version] = cp
		}
	case evCreateBranch:
		if ev.Branch == nil || ev.Branch.ID == "" {
			return
		}
		id := ev.Branch.ID
		st.Branches[id] = cloneBranch(ev.Branch)
		if bm, ok := st.BranchItems[id]; ok {
			if idx != nil {
				for _, it := range bm {
					if it != nil {
						idx.removeItem(id, it, st.CaseSensitive)
					}
				}
			}
			delete(st.BranchItems, id)
		}
		delete(st.Tombstones, id)
	case evDeleteBranch:
		if ev.BranchID == "" {
			return
		}
		if br, ok := st.Branches[ev.BranchID]; ok && br != nil {
			br.DeletedAt = ev.DeletedAt
		}
	case evSetBranchHead:
		if ev.BranchID == "" {
			return
		}
		if br, ok := st.Branches[ev.BranchID]; ok && br != nil {
			if ev.HeadRevision > br.HeadRevision {
				br.HeadRevision = ev.HeadRevision
			}
		}
	case evPutTombstone:
		if ev.BranchID == "" || ev.ItemID == "" || ev.Tombstone == nil {
			return
		}
		tm := st.Tombstones[ev.BranchID]
		if tm == nil {
			tm = make(map[string]TombstoneRecord)
			st.Tombstones[ev.BranchID] = tm
		}
		tm[ev.ItemID] = *ev.Tombstone
	case evDeleteTombstone:
		if ev.BranchID == "" || ev.ItemID == "" {
			return
		}
		if tm, ok := st.Tombstones[ev.BranchID]; ok {
			delete(tm, ev.ItemID)
			if len(tm) == 0 {
				delete(st.Tombstones, ev.BranchID)
			}
		}
	}
}
