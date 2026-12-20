package s3meta

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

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

func (b *Backend) sync(ctx context.Context) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.syncLocked(ctx)
}

func (b *Backend) syncLocked(ctx context.Context) error {
	if !b.loaded {
		st := newSnapshotState(b.defaultCaseSens)
		var baseRev int64
		headData, _, err := b.store.Get(ctx, b.layout.headKey())
		if err == nil {
			var head headRecord
			if json.Unmarshal(headData, &head) == nil {
				st.CaseSensitive = head.CaseSensitive
				if head.SnapshotKey != "" {
					snap, snapErr := b.loadSnapshot(ctx, head.SnapshotKey)
					if snapErr == nil {
						st = snap
						ensureStateMaps(st)
						baseRev = head.SnapshotRevision
						if baseRev == 0 {
							baseRev = st.Revision
						}
					}
				}
			}
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		idx := newStateIndex()
		idx.rebuild(st)
		b.state = st
		b.idx = idx
		b.snapshotBaseRev = baseRev
		b.changeLog = nil
		b.loaded = true
	}
	return b.replayTailLocked(ctx)
}

func (b *Backend) appendChangesLocked(changes []spaceapi.FileSpaceChange) {
	if len(changes) == 0 {
		return
	}
	b.changeLog = append(b.changeLog, changes...)
	if b.maxChangeLog <= 0 || len(b.changeLog) <= b.maxChangeLog {
		return
	}
	cut := len(b.changeLog) - b.maxChangeLog
	cutRev := b.changeLog[cut-1].Revision
	for cut < len(b.changeLog) && b.changeLog[cut].Revision == cutRev {
		cut++
	}
	if cutRev > b.snapshotBaseRev {
		b.snapshotBaseRev = cutRev
	}
	remaining := make([]spaceapi.FileSpaceChange, len(b.changeLog)-cut)
	copy(remaining, b.changeLog[cut:])
	b.changeLog = remaining
}

func (b *Backend) replayTailLocked(ctx context.Context) error {
	commitsPrefix := b.layout.commitsPrefix()
	afterKey := b.layout.commitKey(b.state.Revision)
	for {
		keys, err := b.store.ListAfter(ctx, commitsPrefix, afterKey, 1000)
		if err != nil {
			return err
		}
		if len(keys) == 0 {
			return nil
		}
		afterKey = keys[len(keys)-1]
		for _, k := range keys {
			raw, _, err := b.store.Get(ctx, k)
			if err != nil {
				if errors.Is(err, ErrNotFound) {
					continue
				}
				return err
			}
			var rec CommitRecord
			if err := json.Unmarshal(raw, &rec); err != nil {
				return fmt.Errorf("s3meta: decode commit %s: %w", k, err)
			}
			if rec.Revision <= b.state.Revision {
				continue
			}
			applyCommit(b.state, b.idx, &rec)
			b.appendChangesLocked(rec.Changes)
		}
		if len(keys) < 1000 {
			return nil
		}
	}
}

func (b *Backend) loadSnapshot(ctx context.Context, key string) (*snapshotState, error) {
	raw, _, err := b.store.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	data, err := io.ReadAll(gz)
	if err != nil {
		return nil, err
	}
	var st snapshotState
	if err := json.Unmarshal(data, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func (b *Backend) writeCheckpoint(ctx context.Context, snap *snapshotState) {
	if snap == nil || snap.Revision <= 0 {
		return
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		return
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err := gz.Write(raw); err != nil {
		_ = gz.Close()
		return
	}
	if err := gz.Close(); err != nil {
		return
	}
	snapKey := b.layout.snapshotKey(snap.Revision)
	if _, err := b.store.PutIfNoneMatch(ctx, snapKey, "application/gzip", buf.Bytes()); err != nil && !errors.Is(err, ErrPreconditionFailed) {
		return
	}
	if existingData, _, err := b.store.Get(ctx, b.layout.headKey()); err == nil {
		var existing headRecord
		if json.Unmarshal(existingData, &existing) == nil && existing.Revision >= snap.Revision {
			return
		}
	}
	head := headRecord{
		Version:          1,
		Revision:         snap.Revision,
		SnapshotRevision: snap.Revision,
		SnapshotKey:      snapKey,
		CaseSensitive:    snap.CaseSensitive,
	}
	headJSON, err := json.Marshal(head)
	if err != nil {
		return
	}
	_, _ = b.store.Put(ctx, b.layout.headKey(), "application/json", bytes.NewReader(headJSON), int64(len(headJSON)))
}

func (b *Backend) commit(ctx context.Context, branch string, buildFn func(tx *stateTx) error) (int64, error) {
	b.commitMu.Lock()
	defer b.commitMu.Unlock()

	branchID := normBranch(branch)
	for attempt := 0; attempt < b.maxCASRetries; attempt++ {
		if attempt >= 2 {
			delay := time.Duration(10+rand.Intn(40)) * time.Millisecond
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(delay):
			}
		}

		b.mu.Lock()
		if !b.loaded {
			if err := b.syncLocked(ctx); err != nil {
				b.mu.Unlock()
				return 0, err
			}
		}
		nextRev := b.state.Revision + 1
		tx, err := newStateTx(b.state, b.idx, nextRev, branchID, b.nowRFC3339(), b.fileSpaceID)
		if err == nil {
			err = buildFn(tx)
		}
		if err != nil {
			b.mu.Unlock()
			return 0, err
		}
		rec := tx.finalize()
		curRev := b.state.Revision
		b.mu.Unlock()

		if rec == nil {
			return curRev, nil
		}

		payload, err := json.Marshal(rec)
		if err != nil {
			return 0, err
		}

		_, putErr := b.store.PutIfNoneMatch(ctx, b.layout.commitKey(rec.Revision), "application/json", payload)
		if putErr != nil {
			if errors.Is(putErr, ErrPreconditionFailed) {
				if err := b.sync(ctx); err != nil {
					return 0, err
				}
				continue
			}
			return 0, putErr
		}

		var snap *snapshotState
		b.mu.Lock()
		if b.state.Revision == rec.Revision-1 {
			applyCommit(b.state, b.idx, rec)
			b.appendChangesLocked(rec.Changes)
		} else if b.state.Revision < rec.Revision-1 {
			_ = b.replayTailLocked(ctx)
		}
		if b.checkpointInterval > 0 && rec.Revision%b.checkpointInterval == 0 && b.state.Revision == rec.Revision {
			snap = cloneState(b.state)
		}
		b.mu.Unlock()

		if snap != nil {
			b.writeCheckpoint(ctx, snap)
		}
		return rec.Revision, nil
	}
	return 0, apiErr(409, "cas_conflict", "metadata commit exceeded retry limit")
}

func (b *Backend) commitItem(ctx context.Context, branch string, withNlink bool, fn func(tx *stateTx) (*spaceapi.FileSpaceItem, error)) (*spaceapi.CommitResult, error) {
	var committed spaceapi.FileSpaceItem
	rev, err := b.commit(ctx, branch, func(tx *stateTx) error {
		it, err := fn(tx)
		if err != nil {
			return err
		}
		committed = *cloneItem(it)
		if withNlink {
			committed.Nlink = tx.nlinkOf(it)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &spaceapi.CommitResult{
		Status:   "ok",
		Revision: rev,
		Item:     committed,
		ItemID:   committed.ID,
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

func (b *Backend) ContentURL(ctx context.Context, path, branch string) (*spaceapi.ContentURLResponse, error) {
	stat, err := b.Stat(ctx, path, branch)
	if err != nil {
		return nil, err
	}
	if stat.Item.Kind != "file" {
		return nil, apiErr(400, "is_a_directory", fmt.Sprintf("%q is not a file", stat.Path))
	}
	url := ""
	if stat.Item.ObjectKey != "" {
		url = s3KeyScheme + stat.Item.ObjectKey
	}
	return &spaceapi.ContentURLResponse{
		URL:        url,
		ExpiresAt:  b.nowFn().UTC().Add(time.Hour).Format(time.RFC3339Nano),
		Item:       stat.Item,
		SlabOffset: clonePtr(stat.Item.SlabOffset),
		SlabLength: clonePtr(stat.Item.SlabLength),
	}, nil
}

func stripS3KeyURL(raw string) string {
	return strings.TrimPrefix(raw, s3KeyScheme)
}

func (b *Backend) FetchContent(ctx context.Context, targetURL string, offset, length int64) ([]byte, error) {
	key := stripS3KeyURL(targetURL)
	if key == "" {
		return []byte{}, nil
	}
	return b.store.GetRange(ctx, key, offset, length)
}

func (b *Backend) DownloadToWriter(ctx context.Context, targetURL string, dst io.Writer) (int64, error) {
	key := stripS3KeyURL(targetURL)
	if key == "" {
		return 0, nil
	}
	return b.store.GetToWriter(ctx, key, dst)
}

func (b *Backend) ReadRange(ctx context.Context, path, branch string, start, end int64) ([]byte, int64, error) {
	stat, err := b.Stat(ctx, path, branch)
	if err != nil {
		return nil, 0, err
	}
	it := stat.Item
	if it.Kind != "file" {
		return nil, 0, apiErr(400, "is_a_directory", fmt.Sprintf("%q is not a file", stat.Path))
	}
	var total int64
	if it.SizeBytes != nil {
		total = int64(*it.SizeBytes)
	}
	if it.ObjectKey == "" {
		return []byte{}, total, nil
	}
	if start < 0 {
		start = 0
	}
	if it.SlabOffset != nil && it.SlabLength != nil {
		slabLen := *it.SlabLength
		if start >= slabLen {
			return []byte{}, total, nil
		}
		reqEnd := slabLen - 1
		if end >= 0 && end < reqEnd {
			reqEnd = end
		}
		if reqEnd < start {
			return []byte{}, total, nil
		}
		data, err := b.store.GetRange(ctx, it.ObjectKey, *it.SlabOffset+start, reqEnd-start+1)
		if err != nil {
			return nil, 0, err
		}
		return data, total, nil
	}
	var length int64 = -1
	if end >= 0 {
		if end < start {
			return []byte{}, total, nil
		}
		length = end - start + 1
	}
	data, err := b.store.GetRange(ctx, it.ObjectKey, start, length)
	if err != nil {
		return nil, 0, err
	}
	return data, total, nil
}

func (b *Backend) Download(ctx context.Context, path, branch string, dst io.Writer) (int64, error) {
	return b.DownloadContent(ctx, path, branch, dst)
}

func (b *Backend) DownloadContent(ctx context.Context, path, branch string, dst io.Writer) (int64, error) {
	stat, err := b.Stat(ctx, path, branch)
	if err != nil {
		return 0, err
	}
	it := stat.Item
	if it.Kind != "file" {
		return 0, apiErr(400, "is_a_directory", fmt.Sprintf("%q is not a file", stat.Path))
	}
	if it.ObjectKey == "" {
		return 0, nil
	}
	if it.SlabOffset != nil && it.SlabLength != nil {
		data, err := b.store.GetRange(ctx, it.ObjectKey, *it.SlabOffset, *it.SlabLength)
		if err != nil {
			return 0, err
		}
		n, err := dst.Write(data)
		return int64(n), err
	}
	return b.store.GetToWriter(ctx, it.ObjectKey, dst)
}

func (b *Backend) PrepareSlab(_ context.Context, _ int64, _ string) (*spaceapi.SlabGrant, error) {
	id := uuid.NewString()
	key := b.layout.slabKey(id)
	return &spaceapi.SlabGrant{
		SlabID:    id,
		ObjectKey: key,
		Method:    "PUT",
		URL:       s3KeyScheme + key,
		Headers:   map[string]string{"Content-Type": "application/octet-stream"},
		ExpiresAt: b.nowFn().UTC().Add(time.Hour).Format(time.RFC3339Nano),
	}, nil
}

func (b *Backend) PrepareUpload(ctx context.Context, req spaceapi.PrepareUploadRequest) (*spaceapi.UploadGrant, error) {
	segs, err := parsePathSegments(req.Path)
	if err != nil {
		return nil, err
	}
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot upload to root")
	}
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	ct := req.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	uploadID := uuid.NewString()
	key := b.layout.objectKey(uuid.NewString())
	branchID := normBranch(req.Branch)
	now := b.nowFn().UTC()
	expiresAt := now.Add(time.Hour)
	b.uploadsMu.Lock()
	for id, u := range b.uploads {
		if now.After(u.expiresAt) {
			delete(b.uploads, id)
		}
	}
	b.uploads[uploadID] = &pendingUpload{
		uploadID:    uploadID,
		objectKey:   key,
		path:        formatPath(segs),
		branchID:    branchID,
		sizeBytes:   req.SizeBytes,
		contentType: ct,
		mode:        clonePtr(req.Mode),
		mkdirs:      req.Mkdirs,
		encrypted:   req.Encrypted,
		dekVersion:  clonePtr(req.DekVersion),
		sha256:      req.ContentSha256,
		expiresAt:   expiresAt,
	}
	b.uploadsMu.Unlock()
	sz := uint64(0)
	if req.SizeBytes > 0 {
		sz = uint64(req.SizeBytes)
	}
	return &spaceapi.UploadGrant{
		UploadID:  uploadID,
		Method:    "PUT",
		URL:       s3KeyScheme + key,
		Headers:   map[string]string{"Content-Type": ct},
		ObjectKey: key,
		ExpiresAt: expiresAt.Format(time.RFC3339Nano),
		Item: spaceapi.FileSpaceItem{
			FileSpaceID:   b.fileSpaceID,
			BranchID:      branchID,
			Kind:          "file",
			Name:          segs[len(segs)-1],
			SizeBytes:     &sz,
			ContentType:   ct,
			Mode:          clonePtr(req.Mode),
			ObjectKey:     key,
			ContentSha256: req.ContentSha256,
			Encrypted:     req.Encrypted,
			DekVersion:    clonePtr(req.DekVersion),
		},
	}, nil
}

func (b *Backend) PutPresigned(ctx context.Context, grant *spaceapi.UploadGrant, reader io.Reader, size int64) error {
	if grant == nil || grant.URL == "" {
		return apiErr(400, "invalid_grant", "upload grant url is required")
	}
	ct := ""
	if grant.Headers != nil {
		ct = grant.Headers["Content-Type"]
	}
	key := stripS3KeyURL(grant.URL)
	_, err := b.store.Put(ctx, key, ct, reader, size)
	return err
}

func (b *Backend) FinalizeUpload(ctx context.Context, uploadID string, req spaceapi.FinalizeUploadRequest) (*spaceapi.CommitResult, error) {
	b.uploadsMu.Lock()
	up, ok := b.uploads[uploadID]
	if ok {
		delete(b.uploads, uploadID)
	}
	b.uploadsMu.Unlock()
	if !ok {
		return nil, apiErr(404, "upload_not_found", fmt.Sprintf("upload %q not found", uploadID))
	}
	branchID := up.branchID
	if req.Branch != "" {
		branchID = normBranch(req.Branch)
	}
	dekVer := up.dekVersion
	if req.DekVersion != nil {
		dekVer = clonePtr(req.DekVersion)
	}
	segs, err := parsePathSegments(up.path)
	if err != nil {
		return nil, err
	}
	sz := uint64(0)
	if up.sizeBytes > 0 {
		sz = uint64(up.sizeBytes)
	}
	return b.commitItem(ctx, branchID, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.putFileOp(segs, fileSpec{
			objectKey:   up.objectKey,
			sizeBytes:   sz,
			contentType: up.contentType,
			mode:        up.mode,
			mkdirs:      up.mkdirs,
			sha256:      up.sha256,
			encrypted:   up.encrypted,
			dekVersion:  dekVer,
			overwrite:   true,
		})
	})
}

type fileSpec struct {
	objectKey    string
	sizeBytes    uint64
	contentType  string
	mode         *uint32
	mkdirs       bool
	sha256       string
	slabOffset   *int64
	slabLength   *int64
	encrypted    bool
	encryptionIV string
	dekVersion   *int
	overwrite    bool
}

func (tx *stateTx) putFileOp(segs []string, spec fileSpec) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot write to root")
	}
	parentID, err := tx.ensureParent(segs[:len(segs)-1], spec.mkdirs, nil)
	if err != nil {
		return nil, err
	}
	name := segs[len(segs)-1]
	existing := tx.getChild(parentID, name)
	ct := spec.contentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	sz := spec.sizeBytes
	if existing != nil {
		if existing.Kind == "folder" {
			return nil, apiErr(409, "resource_conflict", fmt.Sprintf("%q is a directory", formatPath(segs)))
		}
		if !spec.overwrite {
			return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(segs)))
		}
		updated := cloneItem(existing)
		updated.Name = name
		updated.Kind = "file"
		updated.LinkTarget = ""
		updated.ObjectKey = spec.objectKey
		updated.SizeBytes = &sz
		updated.ContentType = ct
		updated.ContentSha256 = spec.sha256
		updated.SlabOffset = clonePtr(spec.slabOffset)
		updated.SlabLength = clonePtr(spec.slabLength)
		updated.Encrypted = spec.encrypted
		updated.EncryptionIV = spec.encryptionIV
		updated.DekVersion = clonePtr(spec.dekVersion)
		if spec.mode != nil {
			updated.Mode = modeOrDefault(spec.mode, 0o644)
		}
		updated.Version = tx.nextItemVersion(updated.ID)
		updated.ModifiedAt = tx.now
		tx.putItem(updated)
		tx.propagateHardlinkContent(updated)
		return updated, nil
	}
	it := &spaceapi.FileSpaceItem{
		ID:            uuid.NewString(),
		FileSpaceID:   tx.fileSpaceID,
		BranchID:      tx.branchID,
		ParentItemID:  parentPtr(parentID),
		Kind:          "file",
		Name:          name,
		Mode:          modeOrDefault(spec.mode, 0o644),
		Version:       1,
		SizeBytes:     &sz,
		ContentType:   ct,
		ModifiedAt:    tx.now,
		ObjectKey:     spec.objectKey,
		ContentSha256: spec.sha256,
		SlabOffset:    clonePtr(spec.slabOffset),
		SlabLength:    clonePtr(spec.slabLength),
		Encrypted:     spec.encrypted,
		EncryptionIV:  spec.encryptionIV,
		DekVersion:    clonePtr(spec.dekVersion),
		InodeID:       uuid.NewString(),
	}
	tx.putItem(it)
	return it, nil
}

func (tx *stateTx) propagateHardlinkContent(src *spaceapi.FileSpaceItem) {
	if src.Kind != "file" || src.InodeID == "" {
		return
	}
	siblings := tx.siblingInodes(src.InodeID)
	for _, sib := range siblings {
		if sib == nil || sib.ID == src.ID {
			continue
		}
		cp := cloneItem(sib)
		cp.ObjectKey = src.ObjectKey
		cp.ObjectETag = src.ObjectETag
		cp.ObjectVersionID = src.ObjectVersionID
		cp.SizeBytes = clonePtr(src.SizeBytes)
		cp.ContentType = src.ContentType
		cp.ContentSha256 = src.ContentSha256
		cp.SlabOffset = clonePtr(src.SlabOffset)
		cp.SlabLength = clonePtr(src.SlabLength)
		cp.Encrypted = src.Encrypted
		cp.EncryptionIV = src.EncryptionIV
		cp.DekVersion = clonePtr(src.DekVersion)
		cp.Mode = clonePtr(src.Mode)
		cp.Version = tx.nextItemVersion(cp.ID)
		cp.ModifiedAt = tx.now
		tx.putItem(cp)
	}
}

func (b *Backend) uploadBytes(ctx context.Context, data []byte, contentType string) (string, string, error) {
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])
	if len(data) == 0 {
		return "", shaHex, nil
	}
	key := b.layout.objectKey(uuid.NewString())
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	if _, err := b.store.Put(ctx, key, contentType, bytes.NewReader(data), int64(len(data))); err != nil {
		return "", "", err
	}
	return key, shaHex, nil
}

func (b *Backend) PutContent(ctx context.Context, path, branch string, body io.Reader, contentType string, mode *uint32, mkdirs bool) (*spaceapi.CommitResult, error) {
	return b.WriteContent(ctx, path, branch, body, spaceapi.WriteContentOptions{
		ContentType: contentType,
		Mode:        mode,
		Mkdirs:      mkdirs,
	})
}

func (b *Backend) WriteContent(ctx context.Context, path, branch string, body io.Reader, opts spaceapi.WriteContentOptions) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot write to root")
	}
	var payload []byte
	if body != nil {
		payload, err = io.ReadAll(body)
		if err != nil {
			return nil, err
		}
	}
	branchID := normBranch(branch)
	overwrite := true
	if opts.Overwrite != nil {
		overwrite = *opts.Overwrite
	}
	ct := opts.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}

	if opts.Offset != nil {
		if *opts.Offset < 0 {
			return nil, apiErr(400, "invalid_offset", "offset must be non-negative")
		}
		var baseBytes []byte
		stat, statErr := b.Stat(ctx, formatPath(segs), branchID)
		if statErr == nil {
			if stat.Item.Kind == "folder" {
				return nil, apiErr(409, "resource_conflict", fmt.Sprintf("%q is a directory", formatPath(segs)))
			}
			if stat.Item.ObjectKey != "" {
				if stat.Item.SlabOffset != nil && stat.Item.SlabLength != nil {
					baseBytes, err = b.store.GetRange(ctx, stat.Item.ObjectKey, *stat.Item.SlabOffset, *stat.Item.SlabLength)
				} else {
					baseBytes, _, err = b.store.Get(ctx, stat.Item.ObjectKey)
				}
				if err != nil && !errors.Is(err, ErrNotFound) {
					return nil, err
				}
			}
		} else {
			var ae *spaceapi.APIError
			if !errors.As(statErr, &ae) || ae.StatusCode != 404 {
				return nil, statErr
			}
		}
		off := int(*opts.Offset)
		needed := off + len(payload)
		if needed > len(baseBytes) {
			grown := make([]byte, needed)
			copy(grown, baseBytes)
			baseBytes = grown
		}
		copy(baseBytes[off:], payload)
		payload = baseBytes
	}

	objKey, shaHex, err := b.uploadBytes(ctx, payload, ct)
	if err != nil {
		return nil, err
	}

	return b.commitItem(ctx, branchID, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.putFileOp(segs, fileSpec{
			objectKey:   objKey,
			sizeBytes:   uint64(len(payload)),
			contentType: ct,
			mode:        opts.Mode,
			mkdirs:      opts.Mkdirs,
			sha256:      shaHex,
			overwrite:   overwrite,
		})
	})
}

func (tx *stateTx) mkdirOp(segs []string, parents bool, mode *uint32) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		r := syntheticRoot(tx.fileSpaceID, tx.branchID, tx.rev)
		return &r, nil
	}
	parentID, err := tx.ensureParent(segs[:len(segs)-1], parents, nil)
	if err != nil {
		return nil, err
	}
	name := segs[len(segs)-1]
	existing := tx.getChild(parentID, name)
	if existing != nil {
		if existing.Kind == "folder" && parents {
			return existing, nil
		}
		return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(segs)))
	}
	folder := &spaceapi.FileSpaceItem{
		ID:           uuid.NewString(),
		FileSpaceID:  tx.fileSpaceID,
		BranchID:     tx.branchID,
		ParentItemID: parentPtr(parentID),
		Kind:         "folder",
		Name:         name,
		Mode:         modeOrDefault(mode, 0o755),
		Version:      1,
		ModifiedAt:   tx.now,
	}
	tx.putItem(folder)
	return folder, nil
}

func (b *Backend) Mkdir(ctx context.Context, path, branch string, parents bool, mode *uint32) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, false, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.mkdirOp(segs, parents, mode)
	})
}

func (tx *stateTx) symlinkOp(segs []string, target string, parents bool, mode *uint32) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot symlink root")
	}
	parentID, err := tx.ensureParent(segs[:len(segs)-1], parents, nil)
	if err != nil {
		return nil, err
	}
	name := segs[len(segs)-1]
	if existing := tx.getChild(parentID, name); existing != nil {
		return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(segs)))
	}
	sz := uint64(len(target))
	it := &spaceapi.FileSpaceItem{
		ID:           uuid.NewString(),
		FileSpaceID:  tx.fileSpaceID,
		BranchID:     tx.branchID,
		ParentItemID: parentPtr(parentID),
		Kind:         "symlink",
		Name:         name,
		Mode:         modeOrDefault(mode, 0o777),
		LinkTarget:   target,
		SizeBytes:    &sz,
		Version:      1,
		ModifiedAt:   tx.now,
	}
	tx.putItem(it)
	return it, nil
}

func (b *Backend) Symlink(ctx context.Context, path, target, branch string, parents bool, mode *uint32) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, false, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.symlinkOp(segs, target, parents, mode)
	})
}

func (tx *stateTx) linkOp(targetSegs, linkSegs []string) (*spaceapi.FileSpaceItem, error) {
	if len(linkSegs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot hardlink root")
	}
	target, err := tx.resolvePath(targetSegs)
	if err != nil {
		return nil, err
	}
	if target.Kind != "file" {
		return nil, apiErr(400, "is_a_directory", "hard links are only supported for files")
	}
	parentID, err := tx.ensureParent(linkSegs[:len(linkSegs)-1], false, nil)
	if err != nil {
		return nil, err
	}
	name := linkSegs[len(linkSegs)-1]
	if existing := tx.getChild(parentID, name); existing != nil {
		return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(linkSegs)))
	}
	inodeID := target.InodeID
	if inodeID == "" {
		inodeID = uuid.NewString()
		tCopy := cloneItem(target)
		tCopy.InodeID = inodeID
		tCopy.Version = tx.nextItemVersion(tCopy.ID)
		tCopy.ModifiedAt = tx.now
		tx.putItem(tCopy)
		target = tCopy
	}
	linkItem := cloneItem(target)
	linkItem.ID = uuid.NewString()
	linkItem.ParentItemID = parentPtr(parentID)
	linkItem.Name = name
	linkItem.Version = 1
	linkItem.ModifiedAt = tx.now
	linkItem.InodeID = inodeID
	tx.putItem(linkItem)
	return linkItem, nil
}

func (b *Backend) Link(ctx context.Context, targetPath, linkPath, branch string) (*spaceapi.CommitResult, error) {
	targetSegs, err := parsePathSegments(targetPath)
	if err != nil {
		return nil, err
	}
	linkSegs, err := parsePathSegments(linkPath)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.linkOp(targetSegs, linkSegs)
	})
}

func (tx *stateTx) renameOp(fromSegs, toSegs []string, replace bool) (*spaceapi.FileSpaceItem, error) {
	if len(fromSegs) == 0 || len(toSegs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot rename root")
	}
	src, err := tx.resolvePath(fromSegs)
	if err != nil {
		return nil, err
	}
	dstParentID, err := tx.ensureParent(toSegs[:len(toSegs)-1], false, nil)
	if err != nil {
		return nil, err
	}
	if src.Kind == "folder" && tx.isDescendant(dstParentID, src.ID) {
		return nil, apiErr(400, "invalid_path", "cannot move directory into itself")
	}
	dstName := toSegs[len(toSegs)-1]
	existing := tx.getChild(dstParentID, dstName)
	if existing != nil && existing.ID != src.ID {
		if !replace {
			return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(toSegs)))
		}
		if (src.Kind == "folder") != (existing.Kind == "folder") {
			return nil, apiErr(409, "resource_conflict", "cannot replace directory with non-directory or vice versa")
		}
		if existing.Kind == "folder" && len(tx.listChildren(existing.ID)) > 0 {
			return nil, apiErr(409, "directory_not_empty", fmt.Sprintf("%q is not empty", formatPath(toSegs)))
		}
		tx.deleteItem(existing.ID)
	}
	moved := cloneItem(src)
	moved.ParentItemID = parentPtr(dstParentID)
	moved.Name = dstName
	moved.Version = tx.nextItemVersion(moved.ID)
	moved.ModifiedAt = tx.now
	tx.putItem(moved)
	return moved, nil
}

func (b *Backend) Rename(ctx context.Context, fromPath, toPath, branch string, replace bool) (*spaceapi.CommitResult, error) {
	fromSegs, err := parsePathSegments(fromPath)
	if err != nil {
		return nil, err
	}
	toSegs, err := parsePathSegments(toPath)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.renameOp(fromSegs, toSegs, replace)
	})
}

func (tx *stateTx) deleteOp(segs []string, recursive bool) (string, int, error) {
	if len(segs) == 0 {
		return "", 0, apiErr(400, "invalid_path", "cannot delete root")
	}
	target, err := tx.resolvePath(segs)
	if err != nil {
		return "", 0, err
	}
	count := 0
	if target.Kind == "folder" {
		children := tx.listChildren(target.ID)
		if len(children) > 0 && !recursive {
			return "", 0, apiErr(409, "directory_not_empty", fmt.Sprintf("%q is not empty", formatPath(segs)))
		}
		if recursive {
			desc := tx.collectDescendants(target.ID)
			for _, id := range desc {
				tx.deleteItem(id)
				count++
			}
		}
	}
	tx.deleteItem(target.ID)
	count++
	return target.ID, count, nil
}

func (b *Backend) Delete(ctx context.Context, path, branch string, recursive bool) (*spaceapi.DeleteResponse, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	var itemID string
	var count int
	rev, err := b.commit(ctx, branch, func(tx *stateTx) error {
		var err error
		itemID, count, err = tx.deleteOp(segs, recursive)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &spaceapi.DeleteResponse{
		Status:       "ok",
		Revision:     rev,
		DeletedCount: count,
		ItemID:       itemID,
	}, nil
}

func (tx *stateTx) chmodOp(segs []string, mode *uint32) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		r := syntheticRoot(tx.fileSpaceID, tx.branchID, tx.rev)
		return &r, nil
	}
	target, err := tx.resolvePath(segs)
	if err != nil {
		return nil, err
	}
	updated := cloneItem(target)
	if mode != nil {
		updated.Mode = modeOrDefault(mode, 0)
	}
	updated.Version = tx.nextItemVersion(updated.ID)
	updated.ModifiedAt = tx.now
	tx.putItem(updated)
	tx.propagateHardlinkContent(updated)
	return updated, nil
}

type preparedInline struct {
	objectKey string
	sizeBytes uint64
	sha256    string
}

func (b *Backend) Batch(ctx context.Context, branch string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	if len(ops) == 0 {
		if err := b.sync(ctx); err != nil {
			return nil, err
		}
		b.mu.RLock()
		rev := b.state.Revision
		b.mu.RUnlock()
		return &spaceapi.BatchResponse{Revision: rev, Results: []spaceapi.BatchOpResult{}}, nil
	}

	inlines := make(map[int]preparedInline)
	for i, op := range ops {
		if op.Op != "put_inline" {
			continue
		}
		var data []byte
		if op.ContentBase64 != nil && *op.ContentBase64 != "" {
			var err error
			data, err = base64.StdEncoding.DecodeString(*op.ContentBase64)
			if err != nil {
				return nil, apiErr(400, "invalid_content", "invalid base64 content")
			}
		}
		objKey, shaHex, err := b.uploadBytes(ctx, data, op.ContentType)
		if err != nil {
			return nil, err
		}
		inlines[i] = preparedInline{
			objectKey: objKey,
			sizeBytes: uint64(len(data)),
			sha256:    shaHex,
		}
	}

	var results []spaceapi.BatchOpResult
	rev, err := b.commit(ctx, branch, func(tx *stateTx) error {
		results = make([]spaceapi.BatchOpResult, 0, len(ops))
		for i, op := range ops {
			res := spaceapi.BatchOpResult{Op: op.Op, Status: "ok", Revision: tx.rev}
			var segs []string
			if op.Op != "rename" {
				var err error
				segs, err = parsePathSegments(op.Path)
				if err != nil {
					return err
				}
			}
			var it *spaceapi.FileSpaceItem
			withNlink := true
			var err error
			switch op.Op {
			case "mkdir":
				it, err = tx.mkdirOp(segs, op.Parents, op.Mode)
				withNlink = false
			case "symlink":
				it, err = tx.symlinkOp(segs, op.Target, op.Parents, op.Mode)
				withNlink = false
			case "rename":
				fromSegs, ferr := parsePathSegments(op.FromPath)
				if ferr != nil {
					return ferr
				}
				toSegs, terr := parsePathSegments(op.ToPath)
				if terr != nil {
					return terr
				}
				it, err = tx.renameOp(fromSegs, toSegs, op.Replace)
			case "delete":
				res.ItemID, res.DeletedCount, err = tx.deleteOp(segs, op.Recursive)
			case "chmod":
				it, err = tx.chmodOp(segs, op.Mode)
			case "put_inline":
				prep := inlines[i]
				it, err = tx.putFileOp(segs, fileSpec{
					objectKey:   prep.objectKey,
					sizeBytes:   prep.sizeBytes,
					contentType: op.ContentType,
					mode:        op.Mode,
					mkdirs:      op.Mkdirs,
					sha256:      prep.sha256,
					overwrite:   true,
				})
			case "put_slab_ref":
				if op.SlabObjectKey == "" {
					return apiErr(400, "invalid_slab", "slabObjectKey is required")
				}
				var sz uint64
				if op.SizeBytes != nil && *op.SizeBytes > 0 {
					sz = uint64(*op.SizeBytes)
				} else if op.Length != nil && *op.Length > 0 {
					sz = uint64(*op.Length)
				}
				it, err = tx.putFileOp(segs, fileSpec{
					objectKey:    op.SlabObjectKey,
					sizeBytes:    sz,
					contentType:  op.ContentType,
					mode:         op.Mode,
					mkdirs:       op.Mkdirs,
					sha256:       op.ContentSha256,
					slabOffset:   op.Offset,
					slabLength:   op.Length,
					encrypted:    op.Encrypted,
					encryptionIV: op.EncryptionIV,
					dekVersion:   op.DekVersion,
					overwrite:    true,
				})
			default:
				return apiErr(400, "unsupported_op", fmt.Sprintf("unsupported batch op %q", op.Op))
			}
			if err != nil {
				return err
			}
			if it != nil {
				cp := *cloneItem(it)
				if withNlink {
					cp.Nlink = tx.nlinkOf(it)
				}
				res.Item = &cp
				res.ItemID = cp.ID
			}
			results = append(results, res)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for i := range results {
		results[i].Revision = rev
	}
	return &spaceapi.BatchResponse{
		Revision: rev,
		Results:  results,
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
