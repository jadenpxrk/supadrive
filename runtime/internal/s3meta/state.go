package s3meta

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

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
