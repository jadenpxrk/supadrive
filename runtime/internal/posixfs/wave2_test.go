package posixfs

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

type slabFakeBackend struct {
	*fakeBackend

	slabPrepareCalls int
	slabPutCalls     int
	slabUnsupported  bool
	slabs            map[string][]byte
	slabUploads      map[string]string
	lastBatchOps     []spaceapi.BatchOperation
	lastPrepareReq   spaceapi.PrepareUploadRequest
	lastRangeReq     struct {
		off int64
		len int64
	}
	sseMu       sync.Mutex
	sseSubCh    chan int64
	sseReady    chan struct{}
	sseReadySet bool
}

func newSlabFakeBackend(caseSensitive bool) *slabFakeBackend {
	return &slabFakeBackend{
		fakeBackend: newFakeBackend(caseSensitive),
		slabs:       make(map[string][]byte),
		slabUploads: make(map[string]string),
		sseSubCh:    make(chan int64, 8),
		sseReady:    make(chan struct{}),
	}
}

func (s *slabFakeBackend) PrepareSlab(_ context.Context, sizeBytes int64, _ string) (*spaceapi.SlabGrant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.slabUnsupported {
		return nil, &spaceapi.APIError{StatusCode: 404, Code: "not_found"}
	}
	s.slabPrepareCalls++
	id := fmt.Sprintf("slab-%d", s.slabPrepareCalls)
	objKey := "slabs/s1/" + id
	s.slabUploads[id] = objKey
	return &spaceapi.SlabGrant{
		SlabID:    id,
		ObjectKey: objKey,
		Method:    "PUT",
		URL:       "fake-slab://" + id,
		Headers:   map[string]string{"Content-Type": "application/octet-stream"},
	}, nil
}

func (s *slabFakeBackend) PrepareUpload(_ context.Context, req spaceapi.PrepareUploadRequest) (*spaceapi.UploadGrant, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.prepareCalls++
	s.lastPrepareReq = req
	id := fmt.Sprintf("up-%d", s.prepareCalls)
	objKey := "obj/s1/" + id
	s.pending[id] = fakeUpload{
		path:        req.Path,
		sizeBytes:   req.SizeBytes,
		contentType: req.ContentType,
		mode:        req.Mode,
	}
	s.slabUploads[id] = objKey
	return &spaceapi.UploadGrant{
		UploadID:  id,
		Method:    "PUT",
		URL:       "fake-upload://" + id,
		ObjectKey: objKey,
	}, nil
}

func (s *slabFakeBackend) PutPresigned(_ context.Context, grant *spaceapi.UploadGrant, reader io.Reader, _ int64) error {
	data, err := io.ReadAll(reader)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.HasPrefix(grant.URL, "fake-slab://") {
		s.slabPutCalls++
		id := strings.TrimPrefix(grant.URL, "fake-slab://")
		objKey := s.slabUploads[id]
		s.slabs[objKey] = data
		return nil
	}
	s.presignCalls++
	id := strings.TrimPrefix(grant.URL, "fake-upload://")
	up := s.pending[id]
	up.data = data
	s.pending[id] = up
	return nil
}

func (s *slabFakeBackend) FinalizeUpload(_ context.Context, uploadID string, _ spaceapi.FinalizeUploadRequest) (*spaceapi.CommitResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.finalizeCalls++
	up, ok := s.pending[uploadID]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	objKey := s.slabUploads[uploadID]
	delete(s.pending, uploadID)
	item := s.putLocked(up.path, up.data, up.contentType, up.mode)
	sz := uint64(up.sizeBytes)
	fi := s.items[item.ID]
	fi.item.ObjectKey = objKey
	fi.item.SizeBytes = &sz
	fi.item.Encrypted = s.lastPrepareReq.Encrypted
	fi.item.DekVersion = s.lastPrepareReq.DekVersion
	fi.data = up.data
	s.changes[len(s.changes)-1].Item = &fi.item
	cp := fi.item
	return &spaceapi.CommitResult{Status: "committed", Revision: s.revision, Item: cp}, nil
}

func (s *slabFakeBackend) Batch(_ context.Context, _ string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.batchCalls++
	s.lastBatchOps = append([]spaceapi.BatchOperation(nil), ops...)
	results := make([]spaceapi.BatchOpResult, 0, len(ops))
	for _, op := range ops {
		if op.Op != "put_slab_ref" {
			s.mu.Unlock()
			subResp, err := s.fakeBackend.Batch(context.Background(), "", []spaceapi.BatchOperation{op})
			s.mu.Lock()
			if err != nil {
				return nil, err
			}
			results = append(results, subResp.Results...)
			continue
		}
		var plainSize uint64
		if op.SizeBytes != nil {
			plainSize = uint64(*op.SizeBytes)
		}
		it := s.putLocked(op.Path, nil, op.ContentType, op.Mode)
		fi := s.items[it.ID]
		fi.item.ObjectKey = op.SlabObjectKey
		fi.item.SizeBytes = &plainSize
		fi.item.SlabOffset = cloneInt64Ptr(op.Offset)
		fi.item.SlabLength = cloneInt64Ptr(op.Length)
		fi.item.Encrypted = op.Encrypted
		fi.item.EncryptionIV = op.EncryptionIV
		fi.item.DekVersion = op.DekVersion
		s.changes[len(s.changes)-1].Item = &fi.item
		cp := fi.item
		results = append(results, spaceapi.BatchOpResult{
			Op:       "put_slab_ref",
			Status:   "committed",
			Revision: s.revision,
			Item:     &cp,
		})
	}
	return &spaceapi.BatchResponse{Revision: s.revision, Results: results}, nil
}

func (s *slabFakeBackend) ContentURL(_ context.Context, path, _ string) (*spaceapi.ContentURLResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	it, ok := s.resolveLocked(path)
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404, Code: "item_not_found"}
	}
	if it.item.SlabOffset != nil && it.item.SlabLength != nil {
		return &spaceapi.ContentURLResponse{
			URL:        "fake-slab-obj://" + it.item.ObjectKey,
			Item:       it.item,
			SlabOffset: cloneInt64Ptr(it.item.SlabOffset),
			SlabLength: cloneInt64Ptr(it.item.SlabLength),
		}, nil
	}
	return &spaceapi.ContentURLResponse{
		URL:  "fake://" + it.item.ID,
		Item: it.item,
	}, nil
}

func (s *slabFakeBackend) FetchContent(ctx context.Context, targetURL string, offset, length int64) ([]byte, error) {
	s.mu.Lock()
	s.lastRangeReq.off = offset
	s.lastRangeReq.len = length
	if !strings.HasPrefix(targetURL, "fake-slab-obj://") {
		s.mu.Unlock()
		return s.fakeBackend.FetchContent(ctx, targetURL, offset, length)
	}
	defer s.mu.Unlock()
	objKey := strings.TrimPrefix(targetURL, "fake-slab-obj://")
	raw, ok := s.slabs[objKey]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	if offset >= int64(len(raw)) {
		return []byte{}, nil
	}
	end := int64(len(raw))
	if length > 0 && offset+length < end {
		end = offset + length
	}
	return append([]byte(nil), raw[offset:end]...), nil
}

func (s *slabFakeBackend) SubscribeEvents(ctx context.Context, _ int64, _ string, onRevision func(int64)) error {
	s.sseMu.Lock()
	if !s.sseReadySet {
		s.sseReadySet = true
		close(s.sseReady)
	}
	s.sseMu.Unlock()

	for {
		select {
		case <-ctx.Done():
			return nil
		case rev := <-s.sseSubCh:
			onRevision(rev)
		}
	}
}

func TestDirectToS3SlabPacking(t *testing.T) {
	ctx := context.Background()
	fb := newSlabFakeBackend(true)
	eng := newTestEngine(t, fb, nil)

	files := map[string]string{
		"a.txt": "alpha-payload",
		"b.txt": "bravo-data-12345",
		"c.txt": "charlie!",
	}
	for name, content := range files {
		_, fh, err := eng.Create(ctx, RootIno, name, uint32(syscall.O_RDWR), 0o644)
		if err != nil {
			t.Fatalf("Create %s: %v", name, err)
		}
		if _, err := eng.Write(ctx, fh, []byte(content), 0); err != nil {
			t.Fatalf("Write %s: %v", name, err)
		}
		_ = eng.Release(ctx, fh)
	}
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	if fb.slabPrepareCalls != 1 || fb.slabPutCalls != 1 || fb.batchCalls != 1 {
		t.Fatalf("expected 1 PrepareSlab, 1 slab PUT, 1 Batch; got prepare=%d put=%d batch=%d",
			fb.slabPrepareCalls, fb.slabPutCalls, fb.batchCalls)
	}
	for _, op := range fb.lastBatchOps {
		if op.Op != "put_slab_ref" {
			t.Fatalf("expected put_slab_ref op, got %q", op.Op)
		}
	}

	reader := newTestEngine(t, fb, nil)
	for name, want := range files {
		attr, err := reader.Lookup(ctx, RootIno, name)
		if err != nil {
			t.Fatalf("Lookup %s: %v", name, err)
		}
		fh, err := reader.Open(ctx, attr.Ino, uint32(syscall.O_RDONLY))
		if err != nil {
			t.Fatalf("Open %s: %v", name, err)
		}
		got, err := reader.Read(ctx, fh, 0, 128)
		if err != nil || string(got) != want {
			t.Fatalf("Read %s: got %q want %q err=%v", name, got, want, err)
		}
		_ = reader.Release(ctx, fh)
	}
}

func TestManagedKMSEncryptionSlabsAndLargeFiles(t *testing.T) {
	ctx := context.Background()
	dek, err := crypto.GenerateDEK()
	if err != nil {
		t.Fatalf("GenerateDEK: %v", err)
	}
	fb := newSlabFakeBackend(true)
	eng := newTestEngine(t, fb, func(o *Options) {
		o.EncryptionMode = "managed_kms"
		o.EncryptionKey = dek
		o.InlineMaxBytes = 1024
	})

	smallPlain := []byte("top-secret-small-note")
	_, fhS, err := eng.Create(ctx, RootIno, "small.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create small: %v", err)
	}
	_, _ = eng.Write(ctx, fhS, smallPlain, 0)
	_ = eng.Release(ctx, fhS)

	largePlain := bytes.Repeat([]byte("SECRET-BLOCK-"), 200)
	_, fhL, err := eng.Create(ctx, RootIno, "large.bin", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create large: %v", err)
	}
	_, _ = eng.Write(ctx, fhL, largePlain, 0)
	_ = eng.Release(ctx, fhL)

	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}

	if !fb.lastPrepareReq.Encrypted || fb.lastPrepareReq.EncryptedSizeBytes == nil || *fb.lastPrepareReq.EncryptedSizeBytes != int64(len(largePlain)+crypto.EncryptedOverhead) {
		t.Fatalf("unexpected PrepareUpload encryption metadata: %+v", fb.lastPrepareReq)
	}
	for _, slab := range fb.slabs {
		if bytes.Contains(slab, smallPlain) || !crypto.IsEncryptedEnvelope(slab) {
			t.Fatalf("slab must contain SDE1 ciphertext without plaintext")
		}
	}
	largeSrv, ok := fb.resolveLocked("/large.bin")
	if !ok || bytes.Contains(largeSrv.data, []byte("SECRET-BLOCK-")) || !crypto.IsEncryptedEnvelope(largeSrv.data) {
		t.Fatalf("large object must be stored as SDE1 ciphertext")
	}

	reader := newTestEngine(t, fb, func(o *Options) {
		o.EncryptionMode = "managed_kms"
		o.EncryptionKey = dek
		o.InlineMaxBytes = 1024
	})
	for name, want := range map[string][]byte{"small.txt": smallPlain, "large.bin": largePlain} {
		attr, err := reader.Lookup(ctx, RootIno, name)
		if err != nil {
			t.Fatalf("Lookup %s: %v", name, err)
		}
		if attr.Size != uint64(len(want)) {
			t.Fatalf("size mismatch for %s: got %d want %d", name, attr.Size, len(want))
		}
		fh, err := reader.Open(ctx, attr.Ino, uint32(syscall.O_RDONLY))
		if err != nil {
			t.Fatalf("Open %s: %v", name, err)
		}
		got, err := reader.Read(ctx, fh, 0, len(want)+64)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("Read %s mismatch: len=%d want=%d err=%v", name, len(got), len(want), err)
		}
		_ = reader.Release(ctx, fh)
	}
}

func TestStrictClientE2EEEncryptsNamesAndContent(t *testing.T) {
	ctx := context.Background()
	fb := newSlabFakeBackend(true)

	if _, err := New(Options{Backend: fb, EncryptionMode: "client_e2ee"}); err == nil {
		t.Fatalf("expected error mounting client_e2ee without key")
	}

	dek, _ := crypto.GenerateDEK()
	writer := newTestEngine(t, fb, func(o *Options) {
		o.EncryptionMode = "client_e2ee"
		o.EncryptionKey = dek
	})

	dirAttr, err := writer.Mkdir(ctx, RootIno, "private-dir", 0o755)
	if err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	secret := []byte("zero-knowledge-content")
	_, fh, err := writer.Create(ctx, dirAttr.Ino, "passwords.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	_, _ = writer.Write(ctx, fh, secret, 0)
	_ = writer.Release(ctx, fh)
	if err := writer.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}

	for _, it := range fb.items {
		if strings.Contains(it.item.Name, "private") || strings.Contains(it.item.Name, "passwords") {
			t.Fatalf("server saw plaintext filename: %q", it.item.Name)
		}
	}
	for _, slab := range fb.slabs {
		if bytes.Contains(slab, secret) || !crypto.IsEncryptedEnvelope(slab) {
			t.Fatalf("server saw plaintext slab bytes")
		}
	}

	reader := newTestEngine(t, fb, func(o *Options) {
		o.EncryptionMode = "client_e2ee"
		o.EncryptionKey = dek
	})
	entries, err := reader.Readdir(ctx, RootIno)
	if err != nil || len(entries) != 1 || entries[0].Name != "private-dir" {
		t.Fatalf("expected decrypted dir name, got %+v err=%v", entries, err)
	}
	fAttr, err := reader.Lookup(ctx, entries[0].Ino, "passwords.txt")
	if err != nil {
		t.Fatalf("Lookup passwords.txt: %v", err)
	}
	rfh, err := reader.Open(ctx, fAttr.Ino, uint32(syscall.O_RDONLY))
	if err != nil {
		t.Fatalf("Open passwords.txt: %v", err)
	}
	got, err := reader.Read(ctx, rfh, 0, 128)
	if err != nil || !bytes.Equal(got, secret) {
		t.Fatalf("Read passwords.txt: got %q want %q err=%v", got, secret, err)
	}
	_ = reader.Release(ctx, rfh)
}

func TestSlabUnsupportedFallbackAndEncryptionSafety(t *testing.T) {
	ctx := context.Background()
	fb := newSlabFakeBackend(true)
	fb.slabUnsupported = true

	dek, _ := crypto.GenerateDEK()
	eng := newTestEngine(t, fb, func(o *Options) {
		o.EncryptionMode = "client_e2ee"
		o.EncryptionKey = dek
	})
	secret := []byte("fallback-encrypted-payload")
	_, fh, err := eng.Create(ctx, RootIno, "fallback.txt", uint32(syscall.O_RDWR), 0o644)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	_, _ = eng.Write(ctx, fh, secret, 0)
	_ = eng.Release(ctx, fh)
	if err := eng.FlushAll(ctx); err != nil {
		t.Fatalf("FlushAll: %v", err)
	}
	if fb.prepareCalls != 1 || fb.presignCalls != 1 || fb.finalizeCalls != 1 {
		t.Fatalf("expected encrypted fallback to use PrepareUpload, got prepare=%d presign=%d finalize=%d",
			fb.prepareCalls, fb.presignCalls, fb.finalizeCalls)
	}
	for _, it := range fb.items {
		if it.item.Kind == "file" && (bytes.Contains(it.data, secret) || !crypto.IsEncryptedEnvelope(it.data)) {
			t.Fatalf("fallback leaked plaintext or skipped envelope encryption")
		}
	}
}

func TestSSETriggersImmediateInvalidation(t *testing.T) {
	ctx := context.Background()
	fb := newSlabFakeBackend(true)
	eng := newTestEngine(t, fb, func(o *Options) {
		o.PollInterval = 10 * time.Minute
	})

	if entries, err := eng.Readdir(ctx, RootIno); err != nil || len(entries) != 0 {
		t.Fatalf("initial Readdir: %+v err=%v", entries, err)
	}

	select {
	case <-fb.sseReady:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for SSE subscriber")
	}

	mode := uint32(0o644)
	fb.mu.Lock()
	fb.putLocked("/live.txt", []byte("pushed-via-sse"), "text/plain", &mode)
	rev := fb.revision
	fb.mu.Unlock()

	fb.sseSubCh <- rev

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if attr, err := eng.Lookup(ctx, RootIno, "live.txt"); err == nil && attr.Size == uint64(len("pushed-via-sse")) {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("expected live.txt to appear immediately after SSE revision %d", rev)
}

func TestRenameNoReplace(t *testing.T) {
	ctx := context.Background()
	fb := newSlabFakeBackend(true)
	eng := newTestEngine(t, fb, nil)

	_, fhA, _ := eng.Create(ctx, RootIno, "a.txt", uint32(syscall.O_RDWR), 0o644)
	_, _ = eng.Write(ctx, fhA, []byte("a"), 0)
	_ = eng.Release(ctx, fhA)
	_, fhB, _ := eng.Create(ctx, RootIno, "b.txt", uint32(syscall.O_RDWR), 0o644)
	_, _ = eng.Write(ctx, fhB, []byte("b"), 0)
	_ = eng.Release(ctx, fhB)

	if err := eng.RenameWithFlags(ctx, RootIno, "a.txt", RootIno, "b.txt", true); err != syscall.EEXIST {
		t.Fatalf("expected EEXIST with noReplace, got %v", err)
	}
	if err := eng.RenameWithFlags(ctx, RootIno, "a.txt", RootIno, "b.txt", false); err != nil {
		t.Fatalf("expected replace rename to succeed, got %v", err)
	}
}
