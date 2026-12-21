package s3meta

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"supadrive/internal/spaceapi"
)

type Options struct {
	Store              ObjectStore
	Bucket             string
	Prefix             string
	Region             string
	EndpointURL        string
	FileSpaceID        string
	CaseSensitive      *bool
	CheckpointInterval int64
	MaxCASRetries      int
	Now                func() time.Time
}

type pendingUpload struct {
	uploadID    string
	objectKey   string
	path        string
	branchID    string
	sizeBytes   int64
	contentType string
	mode        *uint32
	mkdirs      bool
	encrypted   bool
	dekVersion  *int
	sha256      string
	expiresAt   time.Time
}

const defaultMaxChangeLogEntries = 4096

type Backend struct {
	store              ObjectStore
	layout             layout
	bucket             string
	prefix             string
	region             string
	endpointURL        string
	fileSpaceID        string
	defaultCaseSens    bool
	checkpointInterval int64
	maxCASRetries      int
	maxChangeLog       int
	nowFn              func() time.Time

	commitMu sync.Mutex
	mu       sync.RWMutex

	loaded          bool
	state           *snapshotState
	idx             *stateIndex
	snapshotBaseRev int64
	changeLog       []spaceapi.FileSpaceChange

	uploadsMu sync.Mutex
	uploads   map[string]*pendingUpload
}

var _ spaceapi.Backend = (*Backend)(nil)

func New(opts Options) (*Backend, error) {
	if opts.Store == nil {
		return nil, fmt.Errorf("s3meta: store is required")
	}
	prefix := normalizePrefix(opts.Prefix)
	fileSpaceID := strings.TrimSpace(opts.FileSpaceID)
	if fileSpaceID == "" {
		if prefix != "" {
			fileSpaceID = "s3:" + opts.Bucket + "/" + prefix
		} else {
			fileSpaceID = "s3:" + opts.Bucket
		}
	}
	cs := true
	if opts.CaseSensitive != nil {
		cs = *opts.CaseSensitive
	}
	ckpt := opts.CheckpointInterval
	if ckpt <= 0 {
		ckpt = defaultCheckpointInterval
	}
	retries := opts.MaxCASRetries
	if retries <= 0 {
		retries = defaultMaxCASRetries
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Backend{
		store:              opts.Store,
		layout:             layout{prefix: prefix},
		bucket:             opts.Bucket,
		prefix:             prefix,
		region:             opts.Region,
		endpointURL:        opts.EndpointURL,
		fileSpaceID:        fileSpaceID,
		defaultCaseSens:    cs,
		checkpointInterval: ckpt,
		maxCASRetries:      retries,
		maxChangeLog:       defaultMaxChangeLogEntries,
		nowFn:              nowFn,
		state:              newSnapshotState(cs),
		idx:                newStateIndex(),
		uploads:            make(map[string]*pendingUpload),
	}, nil
}

func (b *Backend) nowRFC3339() string {
	return b.nowFn().UTC().Format(time.RFC3339Nano)
}

func (b *Backend) CaseSensitive(ctx context.Context) (bool, error) {
	if err := b.sync(ctx); err != nil {
		return false, err
	}
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.state.CaseSensitive, nil
}

func (b *Backend) KeyMe(ctx context.Context) (*spaceapi.AccessKeyMe, error) {
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	b.mu.RLock()
	cs := b.state.CaseSensitive
	b.mu.RUnlock()
	return &spaceapi.AccessKeyMe{
		ID:            "s3meta",
		Name:          "s3meta",
		TeamID:        "s3",
		WorkspaceID:   "s3",
		FileSpaceID:   b.fileSpaceID,
		Access:        "read_write",
		CaseSensitive: cs,
		Storage: spaceapi.AccessKeyStorage{
			Bucket:       b.bucket,
			Region:       b.region,
			EndpointURL:  b.endpointURL,
			ObjectPrefix: b.prefix,
		},
	}, nil
}

func (b *Backend) lookupLocked(segs []string, branchID string) (*spaceapi.FileSpaceItem, int, map[string]*spaceapi.FileSpaceItem, error) {
	var eff map[string]*spaceapi.FileSpaceItem
	var childrenOf func(parentID string) map[string]string
	var getItem func(id string) *spaceapi.FileSpaceItem
	var nlinkOf func(it *spaceapi.FileSpaceItem) int
	if branchID == mainBranchID {
		childrenOf = func(pid string) map[string]string {
			return b.idx.childrenByParent[indexParentKey(mainBranchID, pid)]
		}
		getItem = func(id string) *spaceapi.FileSpaceItem { return b.state.Items[id] }
		nlinkOf = func(it *spaceapi.FileSpaceItem) int { return mainNlink(b.idx, it) }
	} else {
		var err error
		eff, err = effectiveItemsForBranch(b.state, b.idx, branchID)
		if err != nil {
			return nil, 0, nil, err
		}
		kids := buildChildrenMap(eff, b.state.CaseSensitive)
		childrenOf = func(pid string) map[string]string { return kids[pid] }
		getItem = func(id string) *spaceapi.FileSpaceItem { return eff[id] }
		nlinkOf = func(it *spaceapi.FileSpaceItem) int { return effNlink(eff, it) }
	}
	if len(segs) == 0 {
		r := syntheticRoot(b.fileSpaceID, branchID, b.state.Revision)
		return &r, 1, eff, nil
	}
	parentID := rootItemID
	var cur *spaceapi.FileSpaceItem
	for i, seg := range segs {
		it := getItem(childrenOf(parentID)[nameKey(seg, b.state.CaseSensitive)])
		if it == nil {
			return nil, 0, nil, apiErr(404, "not_found", fmt.Sprintf("path %q not found", formatPath(segs)))
		}
		if i < len(segs)-1 && it.Kind != "folder" {
			return nil, 0, nil, apiErr(400, "not_a_directory", fmt.Sprintf("%q is not a directory", formatPath(segs[:i+1])))
		}
		cur = it
		parentID = it.ID
	}
	return cur, nlinkOf(cur), eff, nil
}

func (b *Backend) Stat(ctx context.Context, path, branch string) (*spaceapi.StatResponse, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	branchID := normBranch(branch)
	b.mu.RLock()
	it, nlink, _, err := b.lookupLocked(segs, branchID)
	rev := b.state.Revision
	b.mu.RUnlock()
	if err != nil {
		return nil, err
	}
	out := *cloneItem(it)
	out.Nlink = nlink
	out.BranchID = branchID
	return &spaceapi.StatResponse{
		Revision: rev,
		BranchID: branchID,
		Path:     formatPath(segs),
		Item:     out,
	}, nil
}

func (b *Backend) Tree(ctx context.Context, path, branch, cursor string, limit int) (*spaceapi.TreeResponse, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 1000
	}
	branchID := normBranch(branch)
	b.mu.RLock()
	dir, _, eff, err := b.lookupLocked(segs, branchID)
	if err != nil {
		b.mu.RUnlock()
		return nil, err
	}
	if dir.Kind != "folder" {
		b.mu.RUnlock()
		return nil, apiErr(400, "not_a_directory", fmt.Sprintf("%q is not a directory", formatPath(segs)))
	}
	rev := b.state.Revision
	var items []spaceapi.FileSpaceItem
	if branchID == mainBranchID {
		children := b.idx.childrenByParent[indexParentKey(mainBranchID, dir.ID)]
		for _, id := range children {
			if it := b.state.Items[id]; it != nil {
				cp := *cloneItem(it)
				cp.Nlink = mainNlink(b.idx, it)
				cp.BranchID = mainBranchID
				items = append(items, cp)
			}
		}
	} else {
		for _, it := range eff {
			if it != nil && parentKeyID(it.ParentItemID) == dir.ID {
				cp := *cloneItem(it)
				cp.Nlink = effNlink(eff, it)
				cp.BranchID = branchID
				items = append(items, cp)
			}
		}
	}
	b.mu.RUnlock()

	sort.Slice(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	if cursor != "" {
		start := sort.Search(len(items), func(i int) bool { return items[i].ID > cursor })
		items = items[start:]
	}
	var nextCursor *string
	if len(items) > limit {
		c := items[limit-1].ID
		nextCursor = &c
		items = items[:limit]
	}
	if items == nil {
		items = []spaceapi.FileSpaceItem{}
	}
	return &spaceapi.TreeResponse{
		Revision:   rev,
		BranchID:   branchID,
		Path:       formatPath(segs),
		Items:      items,
		NextCursor: nextCursor,
	}, nil
}

func (b *Backend) Changes(ctx context.Context, _, _, _ string, after int64, limit int) (*spaceapi.ChangesResponse, error) {
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 1000
	}
	b.mu.RLock()
	currentRev := b.state.Revision
	baseRev := b.snapshotBaseRev
	if after < baseRev {
		b.mu.RUnlock()
		return &spaceapi.ChangesResponse{
			Revision:         currentRev,
			Changes:          []spaceapi.FileSpaceChange{},
			SnapshotRequired: true,
		}, nil
	}
	var out []spaceapi.FileSpaceChange
	for _, ch := range b.changeLog {
		if ch.Revision > after {
			cp := ch
			if ch.Item != nil {
				cp.Item = cloneItem(ch.Item)
			}
			out = append(out, cp)
		}
	}
	b.mu.RUnlock()

	hasMore := false
	respRev := currentRev
	if len(out) > limit {
		cut := limit
		lastRev := out[cut-1].Revision
		for cut < len(out) && out[cut].Revision == lastRev {
			cut++
		}
		if cut < len(out) {
			hasMore = true
			out = out[:cut]
			respRev = lastRev
		}
	}
	if out == nil {
		out = []spaceapi.FileSpaceChange{}
	}
	return &spaceapi.ChangesResponse{
		Revision: respRev,
		Changes:  out,
		HasMore:  hasMore,
	}, nil
}

func (b *Backend) Sync(ctx context.Context, branch string) (*spaceapi.SyncResponse, error) {
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	b.mu.RLock()
	rev := b.state.Revision
	b.mu.RUnlock()
	return &spaceapi.SyncResponse{
		Synced:   true,
		Revision: rev,
		BranchID: normBranch(branch),
		SyncedAt: b.nowRFC3339(),
	}, nil
}
