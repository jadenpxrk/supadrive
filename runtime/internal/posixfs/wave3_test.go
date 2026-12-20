package posixfs

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

func createWriteFsync(ctx context.Context, eng *Engine, name string, data []byte) error {
	_, fh, err := eng.Create(ctx, RootIno, name, uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		return err
	}
	defer eng.Release(ctx, fh)
	if _, err := eng.Write(ctx, fh, data, 0); err != nil {
		return err
	}
	return eng.Fsync(ctx, fh)
}

func readAll(t *testing.T, eng *Engine, name string) []byte {
	t.Helper()
	ctx := context.Background()
	attr, err := eng.Lookup(ctx, RootIno, name)
	if err != nil {
		t.Fatalf("Lookup %s: %v", name, err)
	}
	fh, err := eng.Open(ctx, attr.Ino, uint32(syscall.O_RDONLY))
	if err != nil {
		t.Fatalf("Open %s: %v", name, err)
	}
	defer eng.Release(ctx, fh)
	var out []byte
	for {
		chunk, err := eng.Read(ctx, fh, int64(len(out)), 128*1024)
		if err != nil {
			t.Fatalf("Read %s: %v", name, err)
		}
		if len(chunk) == 0 {
			return out
		}
		out = append(out, chunk...)
	}
}

func TestFsyncGroupCommitCoalesces(t *testing.T) {
	ctx := context.Background()
	fb := newSlabFakeBackend(true)
	eng := newTestEngine(t, fb, func(o *Options) { o.FsyncGroupWindow = 20 * time.Millisecond })
	if _, err := eng.Readdir(ctx, RootIno); err != nil {
		t.Fatalf("Readdir: %v", err)
	}

	start := make(chan struct{})
	errs := make(chan error, 8)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			errs <- createWriteFsync(ctx, eng, fmt.Sprintf("g-%d.txt", i), []byte(fmt.Sprintf("payload-%d", i)))
		}(i)
	}
	close(start)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("Fsync: %v", err)
		}
	}

	fb.mu.Lock()
	batches, slabs := fb.batchCalls, fb.slabPrepareCalls
	for i := 0; i < 8; i++ {
		it, ok := fb.resolveLocked(fmt.Sprintf("/g-%d.txt", i))
		if !ok || it.item.SlabLength == nil {
			fb.mu.Unlock()
			t.Fatalf("g-%d.txt not committed before Fsync returned", i)
		}
	}
	fb.mu.Unlock()
	if batches > 3 || slabs > 3 {
		t.Fatalf("expected <= 3 coalesced flushes for 8 fsyncs, got batch=%d slab=%d", batches, slabs)
	}
}

type failingBatchBackend struct {
	*fakeBackend
}

func (f *failingBatchBackend) Batch(context.Context, string, []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	return nil, &spaceapi.APIError{StatusCode: 500, Message: "backend down"}
}

func TestFsyncGroupCommitPropagatesErrors(t *testing.T) {
	ctx := context.Background()
	eng := newTestEngine(t, &failingBatchBackend{newFakeBackend(true)}, func(o *Options) { o.FsyncGroupWindow = 10 * time.Millisecond })

	errs := make(chan error, 4)
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- createWriteFsync(ctx, eng, fmt.Sprintf("f-%d.txt", i), []byte("data"))
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		var apiErr *spaceapi.APIError
		if !errors.As(err, &apiErr) || apiErr.StatusCode != 500 {
			t.Fatalf("expected backend error from every Fsync, got %v", err)
		}
	}
}

type blockingBatchBackend struct {
	*fakeBackend
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func (b *blockingBatchBackend) Batch(ctx context.Context, branch string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	b.once.Do(func() { close(b.entered) })
	<-b.release
	return b.fakeBackend.Batch(ctx, branch, ops)
}

func TestFsyncWaiterHonorsContextCancel(t *testing.T) {
	ctx := context.Background()
	bb := &blockingBatchBackend{fakeBackend: newFakeBackend(true), entered: make(chan struct{}), release: make(chan struct{})}
	eng := newTestEngine(t, bb, func(o *Options) { o.FsyncGroupWindow = -1 })

	leaderErr := make(chan error, 1)
	go func() { leaderErr <- createWriteFsync(ctx, eng, "leader.txt", []byte("one")) }()
	<-bb.entered

	waitCtx, cancel := context.WithCancel(ctx)
	followerErr := make(chan error, 1)
	go func() { followerErr <- createWriteFsync(waitCtx, eng, "follower.txt", []byte("two")) }()
	time.Sleep(20 * time.Millisecond)
	cancel()
	select {
	case err := <-followerErr:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("waiting Fsync did not return after cancel")
	}
	close(bb.release)
	if err := <-leaderErr; err != nil {
		t.Fatalf("leader Fsync: %v", err)
	}
}

func TestRelaxedFsyncReturnsImmediatelyAndCloseFlushes(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	bb := &blockingBatchBackend{fakeBackend: fb, entered: make(chan struct{}), release: make(chan struct{})}
	eng := newTestEngine(t, bb, func(o *Options) {
		o.RelaxedFsync = true
		o.FlushInterval = 5 * time.Millisecond
	})

	if err := createWriteFsync(ctx, eng, "first.txt", []byte("one")); err != nil {
		t.Fatalf("first Fsync: %v", err)
	}
	select {
	case <-bb.entered:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for background flush to enter Batch")
	}

	secondErr := make(chan error, 1)
	go func() { secondErr <- createWriteFsync(ctx, eng, "second.txt", []byte("two")) }()
	select {
	case err := <-secondErr:
		if err != nil {
			t.Fatalf("second relaxed Fsync: %v", err)
		}
	case <-time.After(time.Second):
		close(bb.release)
		t.Fatalf("relaxed Fsync blocked on in-flight Batch")
	}

	closeDone := make(chan error, 1)
	go func() { closeDone <- eng.Close() }()
	time.Sleep(20 * time.Millisecond)
	close(bb.release)
	select {
	case err := <-closeDone:
		if err != nil {
			t.Fatalf("Close: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for Close to flush")
	}

	fb.mu.Lock()
	defer fb.mu.Unlock()
	for name, want := range map[string]string{"/first.txt": "one", "/second.txt": "two"} {
		it, ok := fb.resolveLocked(name)
		if !ok {
			t.Fatalf("expected %s flushed to backend on Close", name)
		}
		if got := string(it.data); got != want {
			t.Fatalf("%s content mismatch: got %q, want %q", name, got, want)
		}
	}
}

type gapAndPageBackend struct {
	*fakeBackend
	beforeBatch func()
	changesPage *spaceapi.ChangesResponse
	lastAfter   int64
}

func (g *gapAndPageBackend) Batch(ctx context.Context, branch string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	if g.beforeBatch != nil {
		fn := g.beforeBatch
		g.beforeBatch = nil
		fn()
	}
	return g.fakeBackend.Batch(ctx, branch, ops)
}

func (g *gapAndPageBackend) Changes(ctx context.Context, teamID, workspaceID, spaceID string, after int64, limit int) (*spaceapi.ChangesResponse, error) {
	g.mu.Lock()
	g.lastAfter = after
	page := g.changesPage
	g.changesPage = nil
	g.mu.Unlock()
	if page != nil {
		return page, nil
	}
	return g.fakeBackend.Changes(ctx, teamID, workspaceID, spaceID, after, limit)
}

func TestPollChangesSameRevisionAndRevisionGap(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	gb := &gapAndPageBackend{fakeBackend: fb}
	eng := newTestEngine(t, gb, nil)

	fb.mu.Lock()
	fb.putLocked("/a.txt", []byte("a-v1"), "text/plain", nil)
	fb.putLocked("/b.txt", []byte("b-v1"), "text/plain", nil)
	fb.mu.Unlock()

	if _, err := eng.Readdir(ctx, RootIno); err != nil {
		t.Fatalf("Readdir: %v", err)
	}

	var invalidated []string
	eng.SetInvalidator(func(inv Invalidation) {
		invalidated = append(invalidated, inv.Name)
	})

	fb.mu.Lock()
	a2 := fb.putLocked("/a.txt", []byte("a-v2"), "text/plain", nil)
	b2 := fb.putLocked("/b.txt", []byte("b-v2"), "text/plain", nil)
	sharedRev := fb.revision + 1
	fb.revision = sharedRev
	gb.changesPage = &spaceapi.ChangesResponse{
		Revision: sharedRev + 5,
		HasMore:  true,
		Changes: []spaceapi.FileSpaceChange{
			{Revision: sharedRev, Operation: "upsert", ItemID: a2.ID, Item: &a2},
			{Revision: sharedRev, Operation: "upsert", ItemID: b2.ID, Item: &b2},
		},
	}
	fb.mu.Unlock()

	if err := eng.PollChanges(ctx); err != nil {
		t.Fatalf("PollChanges shared rev + HasMore: %v", err)
	}
	eng.mu.Lock()
	gotRev := eng.lastRevision
	eng.mu.Unlock()
	if gotRev != sharedRev {
		t.Fatalf("HasMore jumped lastRevision to %d, want %d", gotRev, sharedRev)
	}
	if len(invalidated) != 2 {
		t.Fatalf("expected both same-revision changes applied, got invalidations=%v", invalidated)
	}
	if got := string(readAll(t, eng, "a.txt")); got != "a-v2" {
		t.Fatalf("a.txt = %q, want a-v2", got)
	}
	if got := string(readAll(t, eng, "b.txt")); got != "b-v2" {
		t.Fatalf("b.txt = %q, want b-v2", got)
	}

	gb.beforeBatch = func() {
		fb.mu.Lock()
		fb.putLocked("/remote-gap.txt", []byte("from-remote"), "text/plain", nil)
		fb.mu.Unlock()
	}
	if err := createWriteFsync(ctx, eng, "local.txt", []byte("from-local")); err != nil {
		t.Fatalf("createWriteFsync local.txt: %v", err)
	}
	if err := eng.PollChanges(ctx); err != nil {
		t.Fatalf("PollChanges after gap: %v", err)
	}
	fb.mu.Lock()
	afterUsed := gb.lastAfter
	fb.mu.Unlock()
	if afterUsed != sharedRev {
		t.Fatalf("PollChanges queried after=%d, want %d (must not skip gap)", afterUsed, sharedRev)
	}
	if got := string(readAll(t, eng, "remote-gap.txt")); got != "from-remote" {
		t.Fatalf("remote-gap.txt = %q, want from-remote", got)
	}
}

func cacheState(eng *Engine, name string) (loaded bool) {
	eng.mu.Lock()
	defer eng.mu.Unlock()
	n := eng.nodes[eng.nodes[RootIno].children[name]]
	return n.cache.loaded
}

func TestLRUCacheEvictsOnlyCleanClosedFiles(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	contents := map[string][]byte{
		"a.bin": bytes.Repeat([]byte("a"), 1000),
		"b.bin": bytes.Repeat([]byte("b"), 1000),
		"c.bin": bytes.Repeat([]byte("c"), 1000),
	}
	fb.mu.Lock()
	for name, data := range contents {
		fb.putLocked("/"+name, data, "application/octet-stream", nil)
	}
	fb.mu.Unlock()
	eng := newTestEngine(t, fb, func(o *Options) { o.MaxCacheBytes = 2500 })

	for _, name := range []string{"a.bin", "b.bin", "c.bin"} {
		if got := readAll(t, eng, name); !bytes.Equal(got, contents[name]) {
			t.Fatalf("%s content mismatch", name)
		}
	}
	if cacheState(eng, "a.bin") || !cacheState(eng, "b.bin") || !cacheState(eng, "c.bin") {
		t.Fatalf("expected only the least recently used a.bin to be evicted")
	}

	attrB, _ := eng.Lookup(ctx, RootIno, "b.bin")
	fhB, err := eng.Open(ctx, attrB.Ino, uint32(syscall.O_RDONLY))
	if err != nil {
		t.Fatalf("Open b: %v", err)
	}
	_, fhD, err := eng.Create(ctx, RootIno, "d.bin", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create d: %v", err)
	}
	if _, err := eng.Write(ctx, fhD, bytes.Repeat([]byte("d"), 1000), 0); err != nil {
		t.Fatalf("Write d: %v", err)
	}
	_ = eng.Release(ctx, fhD)
	if !cacheState(eng, "b.bin") || !cacheState(eng, "d.bin") {
		t.Fatalf("open or dirty files must never be evicted")
	}
	if cacheState(eng, "c.bin") {
		t.Fatalf("expected clean closed c.bin to be evicted")
	}
	_ = eng.Release(ctx, fhB)

	if got := readAll(t, eng, "a.bin"); !bytes.Equal(got, contents["a.bin"]) {
		t.Fatalf("evicted a.bin was not re-downloaded correctly")
	}
}

type streamingBackend struct {
	*fakeBackend
	downloads    int
	fileUploads  int
	uploadedSize int64
}

func (s *streamingBackend) DownloadToWriter(_ context.Context, rawURL string, dst io.Writer) (int64, error) {
	s.mu.Lock()
	s.downloads++
	it, ok := s.items[strings.TrimPrefix(rawURL, "fake://")]
	var data []byte
	if ok {
		data = append([]byte(nil), it.data...)
	}
	s.mu.Unlock()
	if !ok {
		return 0, &spaceapi.APIError{StatusCode: 404}
	}
	n, err := io.Copy(dst, bytes.NewReader(data))
	return n, err
}

func (s *streamingBackend) PutPresigned(ctx context.Context, grant *spaceapi.UploadGrant, reader io.Reader, size int64) error {
	if _, ok := reader.(*os.File); ok {
		s.mu.Lock()
		s.fileUploads++
		s.uploadedSize = size
		s.mu.Unlock()
	}
	return s.fakeBackend.PutPresigned(ctx, grant, reader, size)
}

func TestStreamingLargeUploadAndDownload(t *testing.T) {
	ctx := context.Background()
	sb := &streamingBackend{fakeBackend: newFakeBackend(true)}
	writerCache := t.TempDir()
	writer := newTestEngine(t, sb, func(o *Options) {
		o.CacheDir = writerCache
		o.InlineMaxBytes = 1024
	})

	payload := make([]byte, 3*1024*1024+17)
	if _, err := rand.Read(payload); err != nil {
		t.Fatalf("rand: %v", err)
	}
	want := sha256.Sum256(payload)
	_, fh, err := writer.Create(ctx, RootIno, "big.bin", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	for off := 0; off < len(payload); off += 128 * 1024 {
		end := min(off+128*1024, len(payload))
		if _, err := writer.Write(ctx, fh, payload[off:end], int64(off)); err != nil {
			t.Fatalf("Write: %v", err)
		}
	}
	_ = writer.Release(ctx, fh)
	if err := writer.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	if sb.fileUploads != 1 || sb.uploadedSize != int64(len(payload)) {
		t.Fatalf("expected one streamed file upload of %d bytes, got uploads=%d size=%d", len(payload), sb.fileUploads, sb.uploadedSize)
	}
	leftovers, _ := filepath.Glob(filepath.Join(writerCache, "upload-*"))
	if len(leftovers) != 0 {
		t.Fatalf("upload snapshots not cleaned up: %v", leftovers)
	}
	srv, _ := sb.resolveLocked("/big.bin")
	if sha256.Sum256(srv.data) != want {
		t.Fatalf("server bytes do not match upload")
	}

	reader := newTestEngine(t, sb, nil)
	got := readAll(t, reader, "big.bin")
	if sha256.Sum256(got) != want {
		t.Fatalf("streamed download sha256 mismatch: len=%d", len(got))
	}
	if sb.downloads != 1 {
		t.Fatalf("expected one streamed download, got %d", sb.downloads)
	}
}

type kmsBackend struct {
	*slabFakeBackend
	keys    map[int][]byte
	fetched []int
}

func (k *kmsBackend) EncryptionKeyVersion(_ context.Context, version int) (*spaceapi.EncryptionKeyInfo, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	key, ok := k.keys[version]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	k.fetched = append(k.fetched, version)
	return &spaceapi.EncryptionKeyInfo{EncryptionMode: "managed_kms", DekVersion: version, DekBase64: base64.StdEncoding.EncodeToString(key)}, nil
}

func kmsEngine(t *testing.T, kb *kmsBackend, version int) *Engine {
	return newTestEngine(t, kb, func(o *Options) {
		o.EncryptionMode = "managed_kms"
		o.EncryptionKey = kb.keys[version]
		o.EncryptionKeyVersion = version
		o.InlineMaxBytes = 1024
	})
}

func writeFile(t *testing.T, eng *Engine, name string, data []byte) {
	t.Helper()
	if err := createWriteFsync(context.Background(), eng, name, data); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
}

func TestManagedKMSKeyRotationAcrossMounts(t *testing.T) {
	dek1, _ := crypto.GenerateDEK()
	dek2, _ := crypto.GenerateDEK()
	kb := &kmsBackend{slabFakeBackend: newSlabFakeBackend(true), keys: map[int][]byte{1: dek1, 2: dek2}}

	v1 := kmsEngine(t, kb, 1)
	small1 := []byte("pre-rotation-small")
	large1 := bytes.Repeat([]byte("PRE-ROTATION-"), 200)
	writeFile(t, v1, "small1.txt", small1)
	writeFile(t, v1, "large1.bin", large1)
	if dv := kb.lastPrepareReq.DekVersion; dv == nil || *dv != 1 {
		t.Fatalf("large upload must be stamped dekVersion 1, got %v", dv)
	}

	legacy := []byte("legacy-nil-dek-version")
	legacyEnv, err := crypto.EncryptEnvelope(dek1, legacy, "s1:obj/legacy")
	if err != nil {
		t.Fatalf("EncryptEnvelope legacy: %v", err)
	}
	kb.mu.Lock()
	lit := kb.putLocked("/legacy.txt", legacyEnv, "text/plain", nil)
	lfi := kb.items[lit.ID]
	lfi.item.ObjectKey = "obj/legacy"
	lfi.item.Encrypted = true
	lfi.item.DekVersion = nil
	kb.mu.Unlock()

	v2 := kmsEngine(t, kb, 2)
	if got := readAll(t, v2, "legacy.txt"); !bytes.Equal(got, legacy) {
		t.Fatalf("v2 mount failed to decrypt legacy item with nil dekVersion: %q", got)
	}
	if got := readAll(t, v2, "small1.txt"); !bytes.Equal(got, small1) {
		t.Fatalf("v2 mount failed to read pre-rotation slab file: %q", got)
	}
	if got := readAll(t, v2, "large1.bin"); !bytes.Equal(got, large1) {
		t.Fatalf("v2 mount failed to read pre-rotation large file")
	}
	small2 := []byte("post-rotation-small")
	writeFile(t, v2, "small2.txt", small2)
	if len(kb.lastBatchOps) != 1 || kb.lastBatchOps[0].DekVersion == nil || *kb.lastBatchOps[0].DekVersion != 2 {
		t.Fatalf("post-rotation write must be stamped dekVersion 2: %+v", kb.lastBatchOps)
	}

	v1Again := kmsEngine(t, kb, 1)
	if got := readAll(t, v1Again, "small2.txt"); !bytes.Equal(got, small2) {
		t.Fatalf("v1 mount failed to read post-rotation file: %q", got)
	}
	if _, ver := v1Again.currentDek(); ver != 2 {
		t.Fatalf("v1 mount should adopt newer dek version 2 for writes, got %d", ver)
	}
	if fmt.Sprint(kb.fetched) != "[1 2]" {
		t.Fatalf("expected exactly one fetch per missing version, got %v", kb.fetched)
	}
}

func TestExtendedAttributes(t *testing.T) {
	ctx := context.Background()
	eng := newTestEngine(t, newFakeBackend(true), nil)
	attr, fh, err := eng.Create(ctx, RootIno, "x.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	_ = eng.Release(ctx, fh)
	ino := attr.Ino

	if _, err := eng.Getxattr(ctx, ino, "user.missing", nil); !errors.Is(err, errNoAttr) {
		t.Fatalf("expected missing-attr errno, got %v", err)
	}
	val := []byte("hello")
	if err := eng.Setxattr(ctx, ino, "user.b", val, xattrCreate); err != nil {
		t.Fatalf("Setxattr: %v", err)
	}
	val[0] = 'J'
	if err := eng.Setxattr(ctx, ino, "user.b", []byte("x"), xattrCreate); !errors.Is(err, syscall.EEXIST) {
		t.Fatalf("expected EEXIST, got %v", err)
	}
	if err := eng.Setxattr(ctx, ino, "user.a", []byte("x"), xattrReplace); !errors.Is(err, errNoAttr) {
		t.Fatalf("expected missing-attr errno on replace, got %v", err)
	}
	if err := eng.Setxattr(ctx, ino, "user.a", []byte("1"), 0); err != nil {
		t.Fatalf("Setxattr a: %v", err)
	}
	if size, err := eng.Getxattr(ctx, ino, "user.b", nil); err != nil || size != 5 {
		t.Fatalf("size probe: size=%d err=%v", size, err)
	}
	if _, err := eng.Getxattr(ctx, ino, "user.b", make([]byte, 2)); !errors.Is(err, syscall.ERANGE) {
		t.Fatalf("expected ERANGE, got %v", err)
	}
	buf := make([]byte, 16)
	if size, err := eng.Getxattr(ctx, ino, "user.b", buf); err != nil || string(buf[:size]) != "hello" {
		t.Fatalf("Getxattr: %q err=%v", buf[:size], err)
	}
	if size, err := eng.Listxattr(ctx, ino, nil); err != nil || size != 14 {
		t.Fatalf("Listxattr size probe: %d err=%v", size, err)
	}
	if _, err := eng.Listxattr(ctx, ino, make([]byte, 3)); !errors.Is(err, syscall.ERANGE) {
		t.Fatalf("expected ERANGE on list, got %v", err)
	}
	if size, err := eng.Listxattr(ctx, ino, buf); err != nil || string(buf[:size]) != "user.a\x00user.b\x00" {
		t.Fatalf("Listxattr: %q err=%v", buf[:size], err)
	}
	if err := eng.Removexattr(ctx, ino, "user.a"); err != nil {
		t.Fatalf("Removexattr: %v", err)
	}
	if err := eng.Removexattr(ctx, ino, "user.a"); !errors.Is(err, errNoAttr) {
		t.Fatalf("expected missing-attr errno on second remove, got %v", err)
	}

	ro := newTestEngine(t, newFakeBackend(true), func(o *Options) { o.ReadOnly = true })
	if err := ro.Setxattr(ctx, RootIno, "user.a", nil, 0); !errors.Is(err, syscall.EROFS) {
		t.Fatalf("expected EROFS on read-only setxattr, got %v", err)
	}
	if err := ro.Removexattr(ctx, RootIno, "user.a"); !errors.Is(err, syscall.EROFS) {
		t.Fatalf("expected EROFS on read-only removexattr, got %v", err)
	}
}

func wholeFile(typ uint32) FileLock {
	return FileLock{Start: 0, End: lockEOF, Type: typ}
}

func TestAdvisoryLocksWithinMount(t *testing.T) {
	ctx := context.Background()
	eng := newTestEngine(t, newFakeBackend(true), nil)
	attr, fh1, err := eng.Create(ctx, RootIno, "l.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	fh2, err := eng.Open(ctx, attr.Ino, uint32(syscall.O_RDWR))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	if err := eng.Setlk(ctx, fh1, 1, wholeFile(lockRead), false); err != nil {
		t.Fatalf("read lock 1: %v", err)
	}
	if err := eng.Setlk(ctx, fh2, 2, wholeFile(lockRead), false); err != nil {
		t.Fatalf("shared read lock 2: %v", err)
	}
	if err := eng.Setlk(ctx, fh2, 2, wholeFile(lockWrite), false); !errors.Is(err, syscall.EAGAIN) {
		t.Fatalf("write over foreign read lock: expected EAGAIN, got %v", err)
	}
	if err := eng.Setlk(ctx, fh1, 1, wholeFile(lockUnlock), false); err != nil {
		t.Fatalf("unlock 1: %v", err)
	}
	if err := eng.Setlk(ctx, fh2, 2, wholeFile(lockWrite), false); err != nil {
		t.Fatalf("upgrade after unlock: %v", err)
	}
	if err := eng.Setlk(ctx, fh1, 1, FileLock{Start: 10, End: 20, Type: lockWrite}, false); !errors.Is(err, syscall.EAGAIN) {
		t.Fatalf("write over foreign write lock: expected EAGAIN, got %v", err)
	}
	got, err := eng.Getlk(ctx, fh1, 1, wholeFile(lockRead))
	if err != nil || got.Type != lockWrite {
		t.Fatalf("Getlk should report write conflict, got %+v err=%v", got, err)
	}

	acquired := make(chan error, 1)
	go func() { acquired <- eng.Setlk(ctx, fh1, 1, wholeFile(lockWrite), true) }()
	select {
	case err := <-acquired:
		t.Fatalf("Setlkw returned while lock held: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	if err := eng.Release(ctx, fh2); err != nil {
		t.Fatalf("Release fh2: %v", err)
	}
	select {
	case err := <-acquired:
		if err != nil {
			t.Fatalf("Setlkw after release: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("Setlkw did not acquire after the holder closed its handle")
	}

	fh3, _ := eng.Open(ctx, attr.Ino, uint32(syscall.O_RDWR))
	cancelCtx, cancel := context.WithCancel(ctx)
	waitErr := make(chan error, 1)
	go func() { waitErr <- eng.Setlk(cancelCtx, fh3, 3, wholeFile(lockRead), true) }()
	time.Sleep(60 * time.Millisecond)
	cancel()
	select {
	case err := <-waitErr:
		if !errors.Is(err, syscall.EINTR) {
			t.Fatalf("expected EINTR on cancel, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("Setlkw did not honor cancel")
	}
	if got, _ := eng.Getlk(ctx, fh1, 1, wholeFile(lockWrite)); got.Type != lockUnlock {
		t.Fatalf("owner should not conflict with itself, got %+v", got)
	}
}

type fakeLockServer struct {
	mu    sync.Mutex
	locks map[string]map[string]spaceapi.FileLockRecord
}

type lockingBackend struct {
	*fakeBackend
	srv *fakeLockServer
}

func (l *lockingBackend) AcquireLock(_ context.Context, req spaceapi.AcquireFileLockRequest) (*spaceapi.FileLockRecord, *spaceapi.FileLockConflict, error) {
	l.srv.mu.Lock()
	defer l.srv.mu.Unlock()
	for owner, rec := range l.srv.locks[req.Path] {
		overlap := (rec.RangeEnd < 0 || req.RangeStart <= rec.RangeEnd) && (req.RangeEnd < 0 || rec.RangeStart <= req.RangeEnd)
		if owner != req.OwnerID && overlap && (req.LockType == "write" || rec.LockType == "write") {
			return nil, &spaceapi.FileLockConflict{OwnerID: owner, LockType: rec.LockType}, spaceapi.ErrFileLocked
		}
	}
	if l.srv.locks[req.Path] == nil {
		l.srv.locks[req.Path] = make(map[string]spaceapi.FileLockRecord)
	}
	rec := spaceapi.FileLockRecord{OwnerID: req.OwnerID, LockType: req.LockType, RangeStart: req.RangeStart, RangeEnd: req.RangeEnd}
	l.srv.locks[req.Path][req.OwnerID] = rec
	return &rec, nil, nil
}

func (l *lockingBackend) ReleaseLock(_ context.Context, req spaceapi.ReleaseFileLockRequest) (bool, error) {
	l.srv.mu.Lock()
	defer l.srv.mu.Unlock()
	_, ok := l.srv.locks[req.Path][req.OwnerID]
	delete(l.srv.locks[req.Path], req.OwnerID)
	return ok, nil
}

func (l *lockingBackend) ListLocks(_ context.Context, path, _ string) ([]spaceapi.FileLockRecord, error) {
	l.srv.mu.Lock()
	defer l.srv.mu.Unlock()
	var out []spaceapi.FileLockRecord
	for _, rec := range l.srv.locks[path] {
		out = append(out, rec)
	}
	return out, nil
}

func (s *fakeLockServer) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	total := 0
	for _, owners := range s.locks {
		total += len(owners)
	}
	return total
}

func TestAdvisoryLocksAcrossMounts(t *testing.T) {
	ctx := context.Background()
	fb := newFakeBackend(true)
	srv := &fakeLockServer{locks: make(map[string]map[string]spaceapi.FileLockRecord)}
	a := newTestEngine(t, &lockingBackend{fb, srv}, nil)
	b := newTestEngine(t, &lockingBackend{fb, srv}, nil)

	_, fhA, err := a.Create(ctx, RootIno, "shared.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := a.Setlk(ctx, fhA, 7, wholeFile(lockWrite), false); err != nil {
		t.Fatalf("mount A write lock on provisional file: %v", err)
	}
	if srv.count() != 1 {
		t.Fatalf("expected remote lock registered, got %d", srv.count())
	}

	attr, err := b.Lookup(ctx, RootIno, "shared.txt")
	if err != nil {
		t.Fatalf("Lookup on B: %v", err)
	}
	fhB, err := b.Open(ctx, attr.Ino, uint32(syscall.O_RDWR))
	if err != nil {
		t.Fatalf("Open on B: %v", err)
	}
	if err := b.Setlk(ctx, fhB, 7, wholeFile(lockWrite), false); !errors.Is(err, syscall.EAGAIN) {
		t.Fatalf("mount B must not acquire while A holds the lock, got %v", err)
	}
	if got, err := b.Getlk(ctx, fhB, 7, wholeFile(lockRead)); err != nil || got.Type != lockWrite {
		t.Fatalf("Getlk on B should report A's write lock, got %+v err=%v", got, err)
	}

	acquired := make(chan error, 1)
	go func() { acquired <- b.Setlk(ctx, fhB, 7, wholeFile(lockWrite), true) }()
	time.Sleep(100 * time.Millisecond)
	if err := a.Setlk(ctx, fhA, 7, wholeFile(lockUnlock), false); err != nil {
		t.Fatalf("unlock on A: %v", err)
	}
	select {
	case err := <-acquired:
		if err != nil {
			t.Fatalf("blocking lock on B: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatalf("mount B did not acquire after A unlocked")
	}

	if err := b.Close(); err != nil {
		t.Fatalf("Close B: %v", err)
	}
	if srv.count() != 0 {
		t.Fatalf("Close must release remote locks, %d remain", srv.count())
	}
	if err := a.Setlk(ctx, fhA, 7, wholeFile(lockWrite), false); err != nil {
		t.Fatalf("A should reacquire after B closed: %v", err)
	}
}
