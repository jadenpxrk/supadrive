package posixfs

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"supadrive/internal/spaceapi"
)

type fakeItem struct {
	item spaceapi.FileSpaceItem
	data []byte
}

type fakeBackend struct {
	mu            sync.Mutex
	revision      int64
	nextID        int
	caseSensitive bool
	items         map[string]*fakeItem
	changes       []spaceapi.FileSpaceChange
	batchCalls    int
	prepareCalls  int
	presignCalls  int
	finalizeCalls int
	pending       map[string]fakeUpload
}

type fakeUpload struct {
	path        string
	sizeBytes   int64
	contentType string
	mode        *uint32
	data        []byte
}

func newFakeBackend(caseSensitive bool) *fakeBackend {
	return &fakeBackend{
		caseSensitive: caseSensitive,
		items:         make(map[string]*fakeItem),
		pending:       make(map[string]fakeUpload),
	}
}

func (f *fakeBackend) nameKey(name string) string {
	if f.caseSensitive {
		return name
	}
	return strings.ToLower(name)
}

func (f *fakeBackend) split(p string) []string {
	p = strings.TrimSpace(p)
	if p == "" || p == "/" {
		return nil
	}
	parts := strings.Split(p, "/")
	out := parts[:0]
	for _, s := range parts {
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func (f *fakeBackend) resolveLocked(p string) (*fakeItem, bool) {
	parts := f.split(p)
	if len(parts) == 0 {
		return nil, false
	}
	var parentID string
	var cur *fakeItem
	for _, seg := range parts {
		key := f.nameKey(seg)
		var found *fakeItem
		for _, it := range f.items {
			pid := ""
			if it.item.ParentItemID != nil {
				pid = *it.item.ParentItemID
			}
			if pid == parentID && f.nameKey(it.item.Name) == key {
				found = it
				break
			}
		}
		if found == nil {
			return nil, false
		}
		cur = found
		if cur.item.ID != "" {
			parentID = cur.item.ID
		}
	}
	return cur, true
}

func (f *fakeBackend) ensureParentsLocked(parts []string) *string {
	var parentID *string
	for _, seg := range parts {
		pid := ""
		if parentID != nil {
			pid = *parentID
		}
		key := f.nameKey(seg)
		var existing *fakeItem
		for _, it := range f.items {
			itPID := ""
			if it.item.ParentItemID != nil {
				itPID = *it.item.ParentItemID
			}
			if itPID == pid && f.nameKey(it.item.Name) == key {
				existing = it
				break
			}
		}
		if existing != nil {
			id := existing.item.ID
			parentID = &id
			continue
		}
		f.nextID++
		f.revision++
		id := fmt.Sprintf("srv-%d", f.nextID)
		var pCopy *string
		if parentID != nil {
			v := *parentID
			pCopy = &v
		}
		m := uint32(0o755)
		fi := &fakeItem{
			item: spaceapi.FileSpaceItem{
				ID:           id,
				FileSpaceID:  "s1",
				ParentItemID: pCopy,
				Kind:         "folder",
				Name:         seg,
				Mode:         &m,
				Version:      1,
				ModifiedAt:   time.Now().UTC().Format(time.RFC3339Nano),
			},
		}
		f.items[id] = fi
		itemCopy := fi.item
		f.changes = append(f.changes, spaceapi.FileSpaceChange{
			Revision:  f.revision,
			Operation: "upsert",
			ItemID:    id,
			Item:      &itemCopy,
		})
		parentID = &id
	}
	return parentID
}

func (f *fakeBackend) putLocked(p string, data []byte, contentType string, mode *uint32) spaceapi.FileSpaceItem {
	parts := f.split(p)
	parentID := f.ensureParentsLocked(parts[:len(parts)-1])
	name := parts[len(parts)-1]
	existing, ok := f.resolveLocked(p)
	f.revision++
	sz := uint64(len(data))
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if ok {
		existing.item.Version++
		existing.item.SizeBytes = &sz
		existing.item.ContentType = contentType
		if mode != nil {
			m := *mode
			existing.item.Mode = &m
		}
		existing.item.ModifiedAt = now
		existing.item.ObjectKey = "obj/" + existing.item.ID
		existing.data = append([]byte(nil), data...)
		cp := existing.item
		f.changes = append(f.changes, spaceapi.FileSpaceChange{Revision: f.revision, Operation: "upsert", ItemID: cp.ID, Item: &cp})
		return cp
	}
	f.nextID++
	id := fmt.Sprintf("srv-%d", f.nextID)
	var modeCopy *uint32
	if mode != nil {
		m := *mode
		modeCopy = &m
	}
	fi := &fakeItem{
		item: spaceapi.FileSpaceItem{
			ID:           id,
			FileSpaceID:  "s1",
			ParentItemID: parentID,
			Kind:         "file",
			Name:         name,
			Mode:         modeCopy,
			Version:      1,
			SizeBytes:    &sz,
			ContentType:  contentType,
			ObjectKey:    "obj/" + id,
			ModifiedAt:   now,
		},
		data: append([]byte(nil), data...),
	}
	f.items[id] = fi
	cp := fi.item
	f.changes = append(f.changes, spaceapi.FileSpaceChange{Revision: f.revision, Operation: "upsert", ItemID: id, Item: &cp})
	return cp
}

func (f *fakeBackend) KeyMe(context.Context) (*spaceapi.AccessKeyMe, error) {
	return &spaceapi.AccessKeyMe{
		ID:            "k1",
		TeamID:        "t1",
		WorkspaceID:   "w1",
		FileSpaceID:   "s1",
		Access:        "write",
		CaseSensitive: f.caseSensitive,
	}, nil
}

func (f *fakeBackend) Tree(_ context.Context, path, _ string, cursor string, limit int) (*spaceapi.TreeResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var parentID string
	if len(f.split(path)) > 0 {
		dir, ok := f.resolveLocked(path)
		if !ok {
			return nil, &spaceapi.APIError{StatusCode: 404, Code: "item_not_found", Message: "not found"}
		}
		parentID = dir.item.ID
	}
	var children []spaceapi.FileSpaceItem
	for _, it := range f.items {
		pid := ""
		if it.item.ParentItemID != nil {
			pid = *it.item.ParentItemID
		}
		if pid == parentID {
			children = append(children, it.item)
		}
	}
	start := 0
	if cursor != "" {
		_, _ = fmt.Sscanf(cursor, "%d", &start)
	}
	if limit <= 0 {
		limit = 1000
	}
	end := start + limit
	var next *string
	if end < len(children) {
		c := fmt.Sprintf("%d", end)
		next = &c
	} else {
		end = len(children)
	}
	if start > len(children) {
		start = len(children)
	}
	return &spaceapi.TreeResponse{
		Revision:   f.revision,
		BranchID:   "main",
		Path:       path,
		Items:      children[start:end],
		NextCursor: next,
	}, nil
}

func (f *fakeBackend) Stat(_ context.Context, path, _ string) (*spaceapi.StatResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	it, ok := f.resolveLocked(path)
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404, Code: "item_not_found"}
	}
	return &spaceapi.StatResponse{Revision: f.revision, BranchID: "main", Path: path, Item: it.item}, nil
}

func (f *fakeBackend) ContentURL(_ context.Context, path, _ string) (*spaceapi.ContentURLResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	it, ok := f.resolveLocked(path)
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404, Code: "item_not_found"}
	}
	return &spaceapi.ContentURLResponse{
		URL:  "fake://" + it.item.ID,
		Item: it.item,
	}, nil
}

func (f *fakeBackend) FetchContent(_ context.Context, targetURL string, offset, length int64) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id := strings.TrimPrefix(targetURL, "fake://")
	it, ok := f.items[id]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	if offset >= int64(len(it.data)) {
		return []byte{}, nil
	}
	end := int64(len(it.data))
	if length > 0 && offset+length < end {
		end = offset + length
	}
	return append([]byte(nil), it.data[offset:end]...), nil
}

func (f *fakeBackend) PutContent(_ context.Context, path, _ string, body io.Reader, contentType string, mode *uint32, _ bool) (*spaceapi.CommitResult, error) {
	data, _ := io.ReadAll(body)
	f.mu.Lock()
	defer f.mu.Unlock()
	item := f.putLocked(path, data, contentType, mode)
	return &spaceapi.CommitResult{Status: "committed", Revision: f.revision, Item: item}, nil
}

func (f *fakeBackend) PrepareUpload(_ context.Context, req spaceapi.PrepareUploadRequest) (*spaceapi.UploadGrant, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.prepareCalls++
	id := fmt.Sprintf("up-%d", f.prepareCalls)
	f.pending[id] = fakeUpload{path: req.Path, sizeBytes: req.SizeBytes, contentType: req.ContentType, mode: req.Mode}
	return &spaceapi.UploadGrant{UploadID: id, Method: "PUT", URL: "fake-upload://" + id}, nil
}

func (f *fakeBackend) PutPresigned(_ context.Context, grant *spaceapi.UploadGrant, reader io.Reader, _ int64) error {
	data, err := io.ReadAll(reader)
	if err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.presignCalls++
	up := f.pending[grant.UploadID]
	up.data = data
	f.pending[grant.UploadID] = up
	return nil
}

func (f *fakeBackend) FinalizeUpload(_ context.Context, uploadID string, _ spaceapi.FinalizeUploadRequest) (*spaceapi.CommitResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.finalizeCalls++
	up, ok := f.pending[uploadID]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	delete(f.pending, uploadID)
	item := f.putLocked(up.path, up.data, up.contentType, up.mode)
	return &spaceapi.CommitResult{Status: "committed", Revision: f.revision, Item: item}, nil
}

func (f *fakeBackend) Mkdir(_ context.Context, path, _ string, _ bool, _ *uint32) (*spaceapi.CommitResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	pid := f.ensureParentsLocked(f.split(path))
	return &spaceapi.CommitResult{Status: "committed", Revision: f.revision, Item: f.items[*pid].item}, nil
}

func (f *fakeBackend) Symlink(_ context.Context, path, target, _ string, _ bool, mode *uint32) (*spaceapi.CommitResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	item := f.symlinkLocked(path, target, mode)
	return &spaceapi.CommitResult{Status: "committed", Revision: f.revision, Item: item}, nil
}

func (f *fakeBackend) symlinkLocked(path, target string, mode *uint32) spaceapi.FileSpaceItem {
	parts := f.split(path)
	parentID := f.ensureParentsLocked(parts[:len(parts)-1])
	f.nextID++
	f.revision++
	id := fmt.Sprintf("srv-%d", f.nextID)
	fi := &fakeItem{
		item: spaceapi.FileSpaceItem{
			ID:           id,
			FileSpaceID:  "s1",
			ParentItemID: parentID,
			Kind:         "symlink",
			Name:         parts[len(parts)-1],
			Mode:         mode,
			LinkTarget:   target,
			Version:      1,
			ModifiedAt:   time.Now().UTC().Format(time.RFC3339Nano),
		},
	}
	f.items[id] = fi
	return fi.item
}

func (f *fakeBackend) Rename(_ context.Context, fromPath, toPath, _ string, replace bool) (*spaceapi.CommitResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	item, err := f.renameLocked(fromPath, toPath, replace)
	if err != nil {
		return nil, err
	}
	return &spaceapi.CommitResult{Status: "committed", Revision: f.revision, Item: item}, nil
}

func (f *fakeBackend) renameLocked(fromPath, toPath string, replace bool) (spaceapi.FileSpaceItem, error) {
	src, ok := f.resolveLocked(fromPath)
	if !ok {
		return spaceapi.FileSpaceItem{}, &spaceapi.APIError{StatusCode: 404, Code: "item_not_found"}
	}
	if existing, exists := f.resolveLocked(toPath); exists && existing.item.ID != src.item.ID {
		if !replace {
			return spaceapi.FileSpaceItem{}, &spaceapi.APIError{StatusCode: 409, Code: "filename_collision"}
		}
		delete(f.items, existing.item.ID)
	}
	parts := f.split(toPath)
	parentID := f.ensureParentsLocked(parts[:len(parts)-1])
	src.item.ParentItemID = parentID
	src.item.Name = parts[len(parts)-1]
	src.item.Version++
	f.revision++
	return src.item, nil
}

func (f *fakeBackend) Delete(_ context.Context, path, _ string, _ bool) (*spaceapi.DeleteResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleteLocked(path)
	return &spaceapi.DeleteResponse{Status: "committed", Revision: f.revision, DeletedCount: 1}, nil
}

func (f *fakeBackend) deleteLocked(path string) {
	it, ok := f.resolveLocked(path)
	if !ok {
		return
	}
	delete(f.items, it.item.ID)
	f.revision++
	f.changes = append(f.changes, spaceapi.FileSpaceChange{Revision: f.revision, Operation: "delete", ItemID: it.item.ID})
}

func (f *fakeBackend) Batch(_ context.Context, _ string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.batchCalls++
	results := make([]spaceapi.BatchOpResult, 0, len(ops))
	for _, op := range ops {
		switch op.Op {
		case "mkdir":
			pid := f.ensureParentsLocked(f.split(op.Path))
			it := f.items[*pid].item
			results = append(results, spaceapi.BatchOpResult{Op: "mkdir", Status: "committed", Revision: f.revision, Item: &it})
		case "symlink":
			it := f.symlinkLocked(op.Path, op.Target, op.Mode)
			results = append(results, spaceapi.BatchOpResult{Op: "symlink", Status: "committed", Revision: f.revision, Item: &it})
		case "rename":
			it, err := f.renameLocked(op.FromPath, op.ToPath, op.Replace)
			if err != nil {
				return nil, err
			}
			results = append(results, spaceapi.BatchOpResult{Op: "rename", Status: "committed", Revision: f.revision, Item: &it})
		case "delete":
			f.deleteLocked(op.Path)
			results = append(results, spaceapi.BatchOpResult{Op: "delete", Status: "committed", Revision: f.revision, DeletedCount: 1})
		case "chmod":
			it, ok := f.resolveLocked(op.Path)
			if ok && op.Mode != nil {
				m := *op.Mode
				it.item.Mode = &m
				it.item.Version++
				f.revision++
				cp := it.item
				results = append(results, spaceapi.BatchOpResult{Op: "chmod", Status: "committed", Revision: f.revision, Item: &cp})
			} else {
				results = append(results, spaceapi.BatchOpResult{Op: "chmod", Status: "committed", Revision: f.revision})
			}
		case "put_inline":
			var b64 string
			if op.ContentBase64 != nil {
				b64 = *op.ContentBase64
			}
			raw, err := base64.StdEncoding.DecodeString(b64)
			if err != nil {
				return nil, err
			}
			it := f.putLocked(op.Path, raw, op.ContentType, op.Mode)
			results = append(results, spaceapi.BatchOpResult{Op: "put_inline", Status: "committed", Revision: f.revision, Item: &it})
		}
	}
	return &spaceapi.BatchResponse{Revision: f.revision, Results: results}, nil
}

func (f *fakeBackend) Changes(_ context.Context, _, _, _ string, after int64, limit int) (*spaceapi.ChangesResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []spaceapi.FileSpaceChange
	for _, ch := range f.changes {
		if ch.Revision > after {
			out = append(out, ch)
		}
	}
	hasMore := false
	if limit > 0 && len(out) > limit {
		out = out[:limit]
		hasMore = true
	}
	return &spaceapi.ChangesResponse{Revision: f.revision, Changes: out, HasMore: hasMore}, nil
}

func newTestEngine(t *testing.T, backend spaceapi.Backend, mod func(*Options)) *Engine {
	t.Helper()
	opts := Options{
		Backend:       backend,
		CacheDir:      t.TempDir(),
		CaseSensitive: true,
		TeamID:        "t1",
		WorkspaceID:   "w1",
		FileSpaceID:   "s1",
		FlushInterval: -1,
		PollInterval:  -1,
	}
	if mod != nil {
		mod(&opts)
	}
	eng, err := New(opts)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	return eng
}

func TestPOSIXLifecycleAndBatchFlush(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	eng := newTestEngine(t, fb, nil)

	dirAttr, err := eng.Mkdir(ctx, RootIno, "src", 0o755)
	if err != nil || !dirAttr.IsDir {
		t.Fatalf("Mkdir: %+v err=%v", dirAttr, err)
	}

	fAttr, fh, err := eng.Create(ctx, dirAttr.Ino, "main.go", uint32(syscall.O_RDWR|syscall.O_CREAT), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	payload := []byte("package main\nfunc main() {}\n")
	if n, err := eng.Write(ctx, fh, payload, 0); err != nil || n != len(payload) {
		t.Fatalf("Write: n=%d err=%v", n, err)
	}
	if err := eng.Fsync(ctx, fh); err != nil {
		t.Fatalf("Fsync: %v", err)
	}
	if fb.batchCalls != 1 {
		t.Fatalf("expected 1 batch call packing mkdir+put, got %d", fb.batchCalls)
	}
	promoted, err := eng.Lookup(ctx, dirAttr.Ino, "main.go")
	if err != nil || promoted.Ino != fAttr.Ino || promoted.Size != uint64(len(payload)) {
		t.Fatalf("inode should be stable after flush: before=%d after=%d err=%v", fAttr.Ino, promoted.Ino, err)
	}
	if err := eng.Release(ctx, fh); err != nil {
		t.Fatalf("Release: %v", err)
	}

	lnAttr, err := eng.Symlink(ctx, RootIno, "latest.go", "/src/main.go")
	if err != nil || !lnAttr.IsSymlink {
		t.Fatalf("Symlink: %+v err=%v", lnAttr, err)
	}
	target, err := eng.Readlink(ctx, lnAttr.Ino)
	if err != nil || target != "/src/main.go" {
		t.Fatalf("Readlink: %q err=%v", target, err)
	}
	if _, err := eng.Link(ctx, fAttr.Ino, RootIno, "hardlink"); err != syscall.EPERM {
		t.Fatalf("expected EPERM for hard link, got %v", err)
	}

	modeAttr, err := eng.Setattr(ctx, fAttr.Ino, SetAttrRequest{HasMode: true, Mode: 0o755})
	if err != nil || modeAttr.Mode&0o777 != 0o755 {
		t.Fatalf("chmod: %o err=%v", modeAttr.Mode, err)
	}
	truncAttr, err := eng.Setattr(ctx, fAttr.Ino, SetAttrRequest{HasSize: true, Size: 7})
	if err != nil || truncAttr.Size != 7 {
		t.Fatalf("truncate: %d err=%v", truncAttr.Size, err)
	}
	entries, err := eng.Readdir(ctx, RootIno)
	if err != nil || len(entries) != 2 {
		t.Fatalf("Readdir: %+v err=%v", entries, err)
	}
	st := eng.Statfs(ctx, RootIno)
	if st.Bsize == 0 || st.Namemax != 255 {
		t.Fatalf("Statfs: %+v", st)
	}
}

func TestUnlinkWhileOpenAndRenameOverOpen(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	eng := newTestEngine(t, fb, nil)

	_, fhA, err := eng.Create(ctx, RootIno, "a.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create a: %v", err)
	}
	if _, err := eng.Write(ctx, fhA, []byte("old-a"), 0); err != nil {
		t.Fatalf("Write a: %v", err)
	}
	if err := eng.Fsync(ctx, fhA); err != nil {
		t.Fatalf("Fsync a: %v", err)
	}

	if err := eng.Unlink(ctx, RootIno, "a.txt"); err != nil {
		t.Fatalf("Unlink a: %v", err)
	}
	if _, err := eng.Lookup(ctx, RootIno, "a.txt"); err != syscall.ENOENT {
		t.Fatalf("expected ENOENT after unlink, got %v", err)
	}
	got, err := eng.Read(ctx, fhA, 0, 16)
	if err != nil || string(got) != "old-a" {
		t.Fatalf("read unlinked open handle: %q err=%v", got, err)
	}
	if _, err := eng.Write(ctx, fhA, []byte("!"), 5); err != nil {
		t.Fatalf("write unlinked open handle: %v", err)
	}
	got, err = eng.Read(ctx, fhA, 0, 16)
	if err != nil || string(got) != "old-a!" {
		t.Fatalf("read updated unlinked handle: %q err=%v", got, err)
	}
	_ = eng.Release(ctx, fhA)

	_, fhOld, _ := eng.Create(ctx, RootIno, "dest.txt", uint32(syscall.O_RDWR), 0o644)
	_, _ = eng.Write(ctx, fhOld, []byte("original-dest"), 0)
	_ = eng.Fsync(ctx, fhOld)

	srcAttr, fhSrc, _ := eng.Create(ctx, RootIno, "src.txt", uint32(syscall.O_RDWR), 0o644)
	_, _ = eng.Write(ctx, fhSrc, []byte("replacement"), 0)
	_ = eng.Fsync(ctx, fhSrc)

	if err := eng.Rename(ctx, RootIno, "src.txt", RootIno, "dest.txt"); err != nil {
		t.Fatalf("Rename over open: %v", err)
	}
	oldBytes, err := eng.Read(ctx, fhOld, 0, 64)
	if err != nil || string(oldBytes) != "original-dest" {
		t.Fatalf("old handle corrupted after rename-over: %q err=%v", oldBytes, err)
	}
	movedAttr, err := eng.Lookup(ctx, RootIno, "dest.txt")
	if err != nil || movedAttr.Ino != srcAttr.Ino {
		t.Fatalf("moved inode changed: want=%d got=%d err=%v", srcAttr.Ino, movedAttr.Ino, err)
	}
	newBytes, err := eng.Read(ctx, fhSrc, 0, 64)
	if err != nil || string(newBytes) != "replacement" {
		t.Fatalf("new file content mismatch: %q err=%v", newBytes, err)
	}
	_ = eng.Release(ctx, fhOld)
	_ = eng.Release(ctx, fhSrc)
}

func TestLargeFilePresignedUpload(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	eng := newTestEngine(t, fb, func(o *Options) {
		o.InlineMaxBytes = 1024
	})

	_, fh, err := eng.Create(ctx, RootIno, "big.bin", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	data := bytes.Repeat([]byte("Z"), 4096)
	if _, err := eng.Write(ctx, fh, data, 0); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := eng.Fsync(ctx, fh); err != nil {
		t.Fatalf("Fsync: %v", err)
	}
	if fb.prepareCalls != 1 || fb.presignCalls != 1 || fb.finalizeCalls != 1 {
		t.Fatalf("expected presigned upload flow, got prepare=%d presign=%d finalize=%d", fb.prepareCalls, fb.presignCalls, fb.finalizeCalls)
	}
}

func TestProvisionalUnlinkSkipsUpload(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	eng := newTestEngine(t, fb, nil)

	_, fh, err := eng.Create(ctx, RootIno, "tmp.o", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	_, _ = eng.Write(ctx, fh, []byte("scratch"), 0)
	_ = eng.Release(ctx, fh)
	if err := eng.Unlink(ctx, RootIno, "tmp.o"); err != nil {
		t.Fatalf("Unlink: %v", err)
	}
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	if fb.batchCalls != 0 {
		t.Fatalf("expected zero batch calls for ephemeral temp file, got %d", fb.batchCalls)
	}
}

func TestReadOnlyAndCaseSensitivity(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(false)
	mode := uint32(0o644)
	fb.putLocked("/Readme.MD", []byte("hello"), "text/markdown", &mode)

	ro := newTestEngine(t, fb, func(o *Options) {
		o.ReadOnly = true
		o.CaseSensitive = false
	})
	if _, err := ro.Mkdir(ctx, RootIno, "nope", 0o755); err != syscall.EROFS {
		t.Fatalf("expected EROFS on mkdir, got %v", err)
	}
	if _, _, err := ro.Create(ctx, RootIno, "nope.txt", uint32(syscall.O_RDWR), 0o644); err != syscall.EROFS {
		t.Fatalf("expected EROFS on create, got %v", err)
	}
	attr, err := ro.Lookup(ctx, RootIno, "readme.md")
	if err != nil || attr.Size != 5 {
		t.Fatalf("expected case-insensitive lookup hit, attr=%+v err=%v", attr, err)
	}
	fh, err := ro.Open(ctx, attr.Ino, uint32(syscall.O_RDONLY))
	if err != nil {
		t.Fatalf("Open ro: %v", err)
	}
	if _, err := ro.Write(ctx, fh, []byte("x"), 0); err != syscall.EROFS {
		t.Fatalf("expected EROFS on write, got %v", err)
	}
	data, err := ro.Read(ctx, fh, 0, 10)
	if err != nil || string(data) != "hello" {
		t.Fatalf("Read ro: %q err=%v", data, err)
	}

	fbCS := newFakeBackend(true)
	fbCS.putLocked("/Readme.MD", []byte("hello"), "text/markdown", &mode)
	cs := newTestEngine(t, fbCS, func(o *Options) { o.CaseSensitive = true })
	if _, err := cs.Lookup(ctx, RootIno, "readme.md"); err != syscall.ENOENT {
		t.Fatalf("expected case-sensitive miss, got %v", err)
	}
}

func TestChangePollingInvalidatesDirectories(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	eng := newTestEngine(t, fb, nil)

	if entries, err := eng.Readdir(ctx, RootIno); err != nil || len(entries) != 0 {
		t.Fatalf("initial Readdir: %+v err=%v", entries, err)
	}

	mode := uint32(0o644)
	fb.putLocked("/remote.txt", []byte("from-other-host"), "text/plain", &mode)
	if err := eng.PollChanges(ctx); err != nil {
		t.Fatalf("PollChanges: %v", err)
	}
	attr, err := eng.Lookup(ctx, RootIno, "remote.txt")
	if err != nil || attr.Size != uint64(len("from-other-host")) {
		t.Fatalf("expected remote file after poll, attr=%+v err=%v", attr, err)
	}

	fb.deleteLocked("/remote.txt")
	if err := eng.PollChanges(ctx); err != nil {
		t.Fatalf("PollChanges delete: %v", err)
	}
	if _, err := eng.Lookup(ctx, RootIno, "remote.txt"); err != syscall.ENOENT {
		t.Fatalf("expected ENOENT after remote delete, got %v", err)
	}
}
