package posixfs

import (
	"bytes"
	"context"
	"errors"
	"syscall"
	"testing"
	"time"

	"supadrive/internal/spaceapi"
)

type linkFakeBackend struct {
	*fakeBackend
	linkCalls int
}

func (l *linkFakeBackend) Link(_ context.Context, targetPath, linkPath, _ string) (*spaceapi.CommitResult, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.linkCalls++
	target, ok := l.resolveLocked(targetPath)
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404, Message: "item not found"}
	}
	if _, exists := l.resolveLocked(linkPath); exists {
		return nil, &spaceapi.APIError{StatusCode: 409, Code: "filename_collision"}
	}
	if target.item.InodeID == "" {
		target.item.InodeID = "inode-" + target.item.ID
	}
	item := l.putLocked(linkPath, target.data, target.item.ContentType, target.item.Mode)
	linked, _ := l.resolveLocked(linkPath)
	linked.item.InodeID = target.item.InodeID
	item.InodeID = target.item.InodeID
	item.Nlink = 2
	return &spaceapi.CommitResult{Status: "committed", Revision: l.revision, Item: item}, nil
}

func (l *linkFakeBackend) paths() map[string]string {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make(map[string]string)
	for _, it := range l.items {
		if it.item.Kind == "file" {
			out[it.item.Name] = string(it.data)
		}
	}
	return out
}

func TestHardLinksShareInodeAndSurviveUnlink(t *testing.T) {
	ctx := context.Background()
	lb := &linkFakeBackend{fakeBackend: newFakeBackend(true)}
	eng := newTestEngine(t, lb, nil)

	if err := createWriteFsync(ctx, eng, "a.txt", []byte("shared")); err != nil {
		t.Fatalf("create: %v", err)
	}
	dir, err := eng.Mkdir(ctx, RootIno, "sub", 0o755)
	if err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	src, err := eng.Lookup(ctx, RootIno, "a.txt")
	if err != nil {
		t.Fatalf("Lookup: %v", err)
	}
	linked, err := eng.Link(ctx, src.Ino, dir.Ino, "b.txt")
	if err != nil {
		t.Fatalf("Link: %v", err)
	}
	if linked.Ino != src.Ino || linked.Nlink != 2 {
		t.Fatalf("link attr = %+v", linked)
	}
	if _, err := eng.Link(ctx, src.Ino, dir.Ino, "b.txt"); !errors.Is(err, syscall.EEXIST) {
		t.Fatalf("duplicate link err = %v", err)
	}
	if _, err := eng.Link(ctx, dir.Ino, RootIno, "dirlink"); !errors.Is(err, syscall.EPERM) {
		t.Fatalf("directory link err = %v", err)
	}
	if _, err := eng.Link(ctx, 9999, RootIno, "missing"); !errors.Is(err, syscall.ENOENT) {
		t.Fatalf("missing target err = %v", err)
	}
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	if lb.linkCalls != 1 {
		t.Fatalf("link calls = %d", lb.linkCalls)
	}
	if got := lb.paths(); got["a.txt"] != "shared" || got["b.txt"] != "shared" {
		t.Fatalf("backend files after link = %v", got)
	}

	if err := eng.Unlink(ctx, RootIno, "a.txt"); err != nil {
		t.Fatalf("Unlink: %v", err)
	}
	if _, err := eng.Lookup(ctx, RootIno, "a.txt"); !errors.Is(err, syscall.ENOENT) {
		t.Fatalf("a.txt should be gone, err = %v", err)
	}
	remaining, err := eng.Lookup(ctx, dir.Ino, "b.txt")
	if err != nil || remaining.Ino != src.Ino || remaining.Nlink != 1 {
		t.Fatalf("remaining link = %+v err=%v", remaining, err)
	}
	fh, err := eng.Open(ctx, remaining.Ino, uint32(syscall.O_RDWR))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if _, err := eng.Write(ctx, fh, []byte("SHARED"), 0); err != nil {
		t.Fatalf("Write via link: %v", err)
	}
	if err := eng.Release(ctx, fh); err != nil {
		t.Fatalf("Release: %v", err)
	}
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	got := lb.paths()
	if _, ok := got["a.txt"]; ok || got["b.txt"] != "SHARED" {
		t.Fatalf("backend files after unlink = %v", got)
	}

	ro := newTestEngine(t, lb, func(o *Options) { o.ReadOnly = true })
	if _, err := ro.Link(ctx, RootIno, RootIno, "x"); !errors.Is(err, syscall.EROFS) {
		t.Fatalf("read-only link err = %v", err)
	}
}

func TestHydratedItemsWithSharedInodeIDMapToOneInode(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	fb.mu.Lock()
	for _, name := range []string{"/one.txt", "/two.txt"} {
		fb.putLocked(name, []byte("same"), "text/plain", nil)
		it, _ := fb.resolveLocked(name)
		it.item.InodeID = "inode-shared"
		it.item.Nlink = 2
	}
	fb.mu.Unlock()
	eng := newTestEngine(t, fb, nil)
	one, err := eng.Lookup(ctx, RootIno, "one.txt")
	if err != nil {
		t.Fatalf("Lookup one: %v", err)
	}
	two, err := eng.Lookup(ctx, RootIno, "two.txt")
	if err != nil {
		t.Fatalf("Lookup two: %v", err)
	}
	if one.Ino != two.Ino || one.Nlink != 2 {
		t.Fatalf("shared inode mismatch: one=%+v two=%+v", one, two)
	}
	if got := readAll(t, eng, "two.txt"); string(got) != "same" {
		t.Fatalf("read via second link = %q", got)
	}
}

func TestPackBytesBounds(t *testing.T) {
	fb := newFakeBackend(true)
	for _, size := range []int64{MinPackBytes - 1, MaxPackBytes + 1} {
		if _, err := New(Options{Backend: fb, PackBytes: size, FlushInterval: -1, PollInterval: -1}); err == nil {
			t.Fatalf("expected PackBytes %d to be rejected", size)
		}
	}
	eng := newTestEngine(t, fb, func(o *Options) { o.PackBytes = 2 * 1024 * 1024 })
	if eng.opts.PackBytes != 2*1024*1024 {
		t.Fatalf("PackBytes = %d", eng.opts.PackBytes)
	}
	def := newTestEngine(t, fb, nil)
	if def.opts.PackBytes != DefaultPackBytes {
		t.Fatalf("default PackBytes = %d", def.opts.PackBytes)
	}
}

type revokeBackend struct {
	*fakeBackend
	events     chan spaceapi.KeyRevokedEvent
	changesErr error
}

func (r *revokeBackend) SubscribeEventsWithHandlers(ctx context.Context, _ int64, _ string, h spaceapi.EventHandlers) error {
	for {
		select {
		case <-ctx.Done():
			return nil
		case ev := <-r.events:
			h.OnKeyRevoked(ev)
		}
	}
}

func (r *revokeBackend) Changes(ctx context.Context, t, w, s string, after int64, limit int) (*spaceapi.ChangesResponse, error) {
	if r.changesErr != nil {
		return nil, r.changesErr
	}
	return r.fakeBackend.Changes(ctx, t, w, s, after, limit)
}

func waitCutoff(t *testing.T, ch chan string) string {
	t.Helper()
	select {
	case reason := <-ch:
		return reason
	case <-time.After(3 * time.Second):
		t.Fatal("cutoff was not triggered")
	}
	return ""
}

func TestKeyRevocationTriggersCutoffOnce(t *testing.T) {
	rb := &revokeBackend{fakeBackend: newFakeBackend(true), events: make(chan spaceapi.KeyRevokedEvent, 4)}
	cutoffs := make(chan string, 4)
	eng := newTestEngine(t, rb, func(o *Options) {
		o.KeyID = "k1"
		o.PollInterval = time.Hour
		o.OnCutoff = func(reason string) { cutoffs <- reason }
	})
	rb.events <- spaceapi.KeyRevokedEvent{Type: "key_revoked", FileSpaceID: "s1", KeyIDs: []string{"other"}}
	rb.events <- spaceapi.KeyRevokedEvent{Type: "key_revoked", FileSpaceID: "s1", KeyIDs: []string{"parent", "k1"}}
	if reason := waitCutoff(t, cutoffs); reason != "MountGrantRevoked" {
		t.Fatalf("reason = %q", reason)
	}
	if eng.AccessCutoff() != "MountGrantRevoked" || eng.Stats().AccessCutoff != "MountGrantRevoked" {
		t.Fatalf("AccessCutoff = %q", eng.AccessCutoff())
	}
	eng.triggerCutoff("MountAuthorizationExpired")
	select {
	case extra := <-cutoffs:
		t.Fatalf("cutoff fired twice: %q", extra)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestAuthFailureDuringPollTriggersCutoff(t *testing.T) {
	cases := map[int]string{401: "MountAuthorizationExpired", 403: "MountGrantRevoked"}
	for status, want := range cases {
		fb := newFakeBackend(true)
		cutoffs := make(chan string, 2)
		failing := &revokeBackend{fakeBackend: fb, events: make(chan spaceapi.KeyRevokedEvent), changesErr: &spaceapi.APIError{StatusCode: status}}
		newTestEngine(t, failing, func(o *Options) {
			o.PollInterval = 20 * time.Millisecond
			o.OnCutoff = func(reason string) { cutoffs <- reason }
		})
		if got := waitCutoff(t, cutoffs); got != want {
			t.Fatalf("status %d reason = %q, want %q", status, got, want)
		}
	}
}

func TestPrefetchTrimAndStats(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	fb.mu.Lock()
	fb.putLocked("/docs/a.txt", bytes.Repeat([]byte("a"), 100), "text/plain", nil)
	fb.putLocked("/docs/deep/b.txt", bytes.Repeat([]byte("b"), 50), "text/plain", nil)
	fb.putLocked("/top.txt", []byte("top"), "text/plain", nil)
	fb.mu.Unlock()
	eng := newTestEngine(t, fb, nil)

	st, err := eng.Prefetch(ctx, "/docs", false)
	if err != nil || st.Directories != 2 || st.Files != 2 || st.Bytes != 0 {
		t.Fatalf("metadata prefetch = %+v err=%v", st, err)
	}
	if eng.Stats().CacheBytes != 0 {
		t.Fatalf("metadata prefetch should not load blobs")
	}
	st, err = eng.Prefetch(ctx, "/", true)
	if err != nil || st.Files != 3 || st.Bytes != 153 || st.Failed != 0 {
		t.Fatalf("blob prefetch = %+v err=%v", st, err)
	}
	stats := eng.Stats()
	if stats.CacheBytes != 153 || stats.MaxCacheBytes != DefaultMaxCacheBytes {
		t.Fatalf("stats after prefetch = %+v", stats)
	}

	attr, err := eng.ResolvePath(ctx, "/top.txt")
	if err != nil {
		t.Fatalf("ResolvePath: %v", err)
	}
	fh, err := eng.Open(ctx, attr.Ino, uint32(syscall.O_RDONLY))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if _, err := eng.Read(ctx, fh, 0, 10); err != nil {
		t.Fatalf("Read: %v", err)
	}
	evicted, freed := eng.Trim()
	if evicted != 2 || freed != 150 {
		t.Fatalf("Trim with open handle = %d files %d bytes", evicted, freed)
	}
	_ = eng.Release(ctx, fh)
	if evicted, freed = eng.Trim(); evicted != 1 || freed != 3 {
		t.Fatalf("second Trim = %d files %d bytes", evicted, freed)
	}
	if eng.Stats().CacheBytes != 0 {
		t.Fatalf("cache bytes after trim = %d", eng.Stats().CacheBytes)
	}

	_, wfh, err := eng.Create(ctx, RootIno, "new.bin", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := eng.Write(ctx, wfh, []byte("12345"), 0); err != nil {
		t.Fatalf("Write: %v", err)
	}
	stats = eng.Stats()
	if stats.PendingOps != 1 || stats.PendingBytes != 5 || stats.OpenHandles != 1 || stats.TotalWrites != 1 || stats.TotalReads != 1 {
		t.Fatalf("pending stats = %+v", stats)
	}
	_ = eng.Release(ctx, wfh)
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	stats = eng.Stats()
	if stats.PendingOps != 0 || stats.PendingBytes != 0 || stats.LastRevision == 0 {
		t.Fatalf("stats after flush = %+v", stats)
	}
	var ops []string
	for _, a := range stats.RecentActivity {
		ops = append(ops, a.Op)
	}
	want := []string{"read", "create", "write", "flush"}
	if len(ops) != len(want) {
		t.Fatalf("activity ops = %v", ops)
	}
	for i := range want {
		if ops[i] != want[i] {
			t.Fatalf("activity ops = %v", ops)
		}
	}
	for i := 0; i < activityRingSize+10; i++ {
		eng.mu.Lock()
		eng.recordActivityLocked("read", "/x", 1)
		eng.mu.Unlock()
	}
	if got := len(eng.Stats().RecentActivity); got != activityRingSize {
		t.Fatalf("activity ring size = %d", got)
	}
}

func TestHardLinkSurvivesRemoteDeleteOfPrimary(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	fb.mu.Lock()
	for _, p := range []string{"/one.txt", "/sub/two.txt", "/sub/three.txt"} {
		fb.putLocked(p, []byte("same"), "text/plain", nil)
		it, _ := fb.resolveLocked(p)
		it.item.InodeID = "inode-shared"
		it.item.Nlink = 3
	}
	fb.mu.Unlock()
	eng := newTestEngine(t, fb, nil)
	one, err := eng.Lookup(ctx, RootIno, "one.txt")
	if err != nil {
		t.Fatalf("Lookup one: %v", err)
	}
	sub, err := eng.Lookup(ctx, RootIno, "sub")
	if err != nil {
		t.Fatalf("Lookup sub: %v", err)
	}
	two, err := eng.Lookup(ctx, sub.Ino, "two.txt")
	if err != nil || two.Ino != one.Ino || two.Nlink != 3 {
		t.Fatalf("Lookup two: %+v err=%v", two, err)
	}

	fb.mu.Lock()
	threeItem, _ := fb.resolveLocked("/sub/three.txt")
	threeID := threeItem.item.ID
	fb.deleteLocked("/sub/three.txt")
	fb.mu.Unlock()
	if err := eng.PollChanges(ctx); err != nil {
		t.Fatalf("PollChanges: %v", err)
	}
	eng.mu.Lock()
	_, stillListed := eng.nodes[sub.Ino].children["three.txt"]
	_, stillMapped := eng.itemIDToIno[threeID]
	eng.mu.Unlock()
	if stillListed || stillMapped {
		t.Fatalf("remote delete left stale link listed=%t mapped=%t", stillListed, stillMapped)
	}

	fb.mu.Lock()
	fb.deleteLocked("/one.txt")
	twoItem, _ := fb.resolveLocked("/sub/two.txt")
	twoItem.item.Nlink = 1
	fb.mu.Unlock()
	eng.mu.Lock()
	eng.nodes[RootIno].hydrated = false
	eng.mu.Unlock()

	if _, err := eng.Lookup(ctx, RootIno, "one.txt"); !errors.Is(err, syscall.ENOENT) {
		t.Fatalf("deleted primary still resolves: %v", err)
	}
	survivor, err := eng.ResolvePath(ctx, "/sub/two.txt")
	if err != nil || survivor.Ino != one.Ino || survivor.Nlink != 1 {
		t.Fatalf("surviving link = %+v err=%v", survivor, err)
	}
	fh, err := eng.Open(ctx, survivor.Ino, uint32(syscall.O_RDWR|syscall.O_TRUNC))
	if err != nil {
		t.Fatalf("Open survivor: %v", err)
	}
	if _, err := eng.Write(ctx, fh, []byte("updated"), 0); err != nil {
		t.Fatalf("Write survivor: %v", err)
	}
	_ = eng.Release(ctx, fh)
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	fb.mu.Lock()
	got, ok := fb.resolveLocked("/sub/two.txt")
	_, primaryBack := fb.resolveLocked("/one.txt")
	fb.mu.Unlock()
	if !ok || string(got.data) != "updated" || primaryBack {
		t.Fatalf("flush went to wrong path: two=%q one recreated=%t", got.data, primaryBack)
	}
}

func TestFlushResultRecordsInodeID(t *testing.T) {
	ctx := context.Background()
	eng := newTestEngine(t, newFakeBackend(true), nil)
	attr, fh, err := eng.Create(ctx, RootIno, "n.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatal(err)
	}
	_ = eng.Release(ctx, fh)
	eng.mu.Lock()
	defer eng.mu.Unlock()
	eng.applyFlushResultLocked(dirtyOp{op: opPut, ino: attr.Ino}, &spaceapi.FileSpaceItem{ID: "srv-x", Kind: "file", InodeID: "inode-x"})
	if eng.nodes[attr.Ino].inodeID != "inode-x" || eng.inodeIDToIno["inode-x"] != attr.Ino {
		t.Fatalf("inode ID not recorded: %q", eng.nodes[attr.Ino].inodeID)
	}
}
