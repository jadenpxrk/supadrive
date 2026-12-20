package s3meta

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"supadrive/internal/spaceapi"
)

func boolPtr(v bool) *bool       { return &v }
func int64Ptr(v int64) *int64    { return &v }
func uint32Ptr(v uint32) *uint32 { return &v }

func newTestBackend(t *testing.T, store ObjectStore, caseSensitive bool, ckpt int64) *Backend {
	t.Helper()
	b, err := New(Options{
		Store:              store,
		Bucket:             "test-bucket",
		Prefix:             "drive/test",
		Region:             "us-east-1",
		CaseSensitive:      &caseSensitive,
		CheckpointInterval: ckpt,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return b
}

func assertAPIStatus(t *testing.T, err error, wantStatus int) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected APIError status %d, got nil", wantStatus)
	}
	var ae *spaceapi.APIError
	if !errors.As(err, &ae) {
		t.Fatalf("expected APIError status %d, got %T: %v", wantStatus, err, err)
	}
	if ae.StatusCode != wantStatus {
		t.Fatalf("expected APIError status %d, got %d (%s)", wantStatus, ae.StatusCode, ae.Error())
	}
}

func readAllContent(t *testing.T, ctx context.Context, b *Backend, path, branch string) []byte {
	t.Helper()
	var buf bytes.Buffer
	if _, err := b.DownloadContent(ctx, path, branch, &buf); err != nil {
		t.Fatalf("DownloadContent(%s, %s): %v", path, branch, err)
	}
	return buf.Bytes()
}

func TestParseS3URL(t *testing.T) {
	bucket, prefix, err := ParseS3URL("s3://my-bucket")
	if err != nil || bucket != "my-bucket" || prefix != "" {
		t.Fatalf("unexpected result: %q %q %v", bucket, prefix, err)
	}
	bucket, prefix, err = ParseS3URL("s3://my-bucket/a/b/c/")
	if err != nil || bucket != "my-bucket" || prefix != "a/b/c" {
		t.Fatalf("unexpected result: %q %q %v", bucket, prefix, err)
	}
	if _, _, err := ParseS3URL("https://my-bucket/a"); err == nil {
		t.Fatal("expected error for non-s3 scheme")
	}
	if _, _, err := ParseS3URL("s3:///no-bucket"); err == nil {
		t.Fatal("expected error for missing bucket")
	}
}

func TestCRUDLinksRenameDeleteAndCaseSensitivity(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	b := newTestBackend(t, store, true, 64)

	me, err := b.KeyMe(ctx)
	if err != nil {
		t.Fatalf("KeyMe: %v", err)
	}
	if !me.CaseSensitive || me.Storage.Bucket != "test-bucket" || me.Storage.ObjectPrefix != "drive/test" {
		t.Fatalf("unexpected KeyMe: %+v", me)
	}

	rootStat, err := b.Stat(ctx, "/", "")
	if err != nil || rootStat.Item.Kind != "folder" {
		t.Fatalf("Stat(/): %+v %v", rootStat, err)
	}

	if _, err := b.Stat(ctx, "/bad/../path", ""); err == nil {
		t.Fatal("expected invalid path error")
	} else {
		assertAPIStatus(t, err, 400)
	}
	if _, err := b.Stat(ctx, "/bad\\path", ""); err == nil {
		t.Fatal("expected invalid path error")
	} else {
		assertAPIStatus(t, err, 400)
	}

	mk1, err := b.Mkdir(ctx, "/docs/specs", "", true, uint32Ptr(0o750))
	if err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	mk2, err := b.Mkdir(ctx, "/docs/specs", "", true, nil)
	if err != nil {
		t.Fatalf("idempotent Mkdir: %v", err)
	}
	if mk2.Revision != mk1.Revision || mk2.Item.ID != mk1.Item.ID {
		t.Fatalf("expected idempotent mkdir with no new revision: %+v vs %+v", mk1, mk2)
	}
	_, err = b.Mkdir(ctx, "/docs/specs", "", false, nil)
	assertAPIStatus(t, err, 409)

	if _, err := b.PutContent(ctx, "/docs/specs/readme.txt", "", strings.NewReader("hello"), "text/plain", uint32Ptr(0o644), false); err != nil {
		t.Fatalf("PutContent: %v", err)
	}
	if _, err := b.Symlink(ctx, "/docs/latest", "/docs/specs/readme.txt", "", false, nil); err != nil {
		t.Fatalf("Symlink: %v", err)
	}
	sym, err := b.Stat(ctx, "/docs/latest", "")
	if err != nil || sym.Item.Kind != "symlink" || sym.Item.LinkTarget != "/docs/specs/readme.txt" {
		t.Fatalf("unexpected symlink stat: %+v %v", sym, err)
	}

	if _, err := b.Link(ctx, "/docs/specs/readme.txt", "/docs/hardlink.txt", ""); err != nil {
		t.Fatalf("Link: %v", err)
	}
	s1, err := b.Stat(ctx, "/docs/specs/readme.txt", "")
	if err != nil || s1.Item.Nlink != 2 {
		t.Fatalf("expected nlink=2, got %+v err=%v", s1, err)
	}

	if _, err := b.PutContent(ctx, "/docs/hardlink.txt", "", strings.NewReader("updated-through-link"), "text/plain", uint32Ptr(0o600), false); err != nil {
		t.Fatalf("overwrite hardlink: %v", err)
	}
	if got := string(readAllContent(t, ctx, b, "/docs/specs/readme.txt", "")); got != "updated-through-link" {
		t.Fatalf("expected write-through content, got %q", got)
	}
	s1After, err := b.Stat(ctx, "/docs/specs/readme.txt", "")
	if err != nil || s1After.Item.Mode == nil || *s1After.Item.Mode != 0o600 {
		t.Fatalf("expected mode propagation 0600, got %+v err=%v", s1After, err)
	}

	if _, err := b.Delete(ctx, "/docs/hardlink.txt", "", false); err != nil {
		t.Fatalf("Delete hardlink: %v", err)
	}
	s1AfterDel, err := b.Stat(ctx, "/docs/specs/readme.txt", "")
	if err != nil || s1AfterDel.Item.Nlink != 1 {
		t.Fatalf("expected nlink=1 after unlink, got %+v err=%v", s1AfterDel, err)
	}

	if _, err := b.PutContent(ctx, "/docs/specs/README.TXT", "", strings.NewReader("upper"), "text/plain", nil, false); err != nil {
		t.Fatalf("case-sensitive distinct file: %v", err)
	}
	if _, err := b.Rename(ctx, "/docs/specs/readme.txt", "/docs/specs/README.TXT", "", false); err == nil {
		t.Fatal("expected rename collision without replace")
	} else {
		assertAPIStatus(t, err, 409)
	}
	if _, err := b.Rename(ctx, "/docs/specs/readme.txt", "/docs/specs/README.TXT", "", true); err != nil {
		t.Fatalf("rename with replace: %v", err)
	}
	if got := string(readAllContent(t, ctx, b, "/docs/specs/README.TXT", "")); got != "updated-through-link" {
		t.Fatalf("unexpected replaced content: %q", got)
	}

	if _, err := b.Delete(ctx, "/docs", "", false); err == nil {
		t.Fatal("expected non-empty delete error")
	} else {
		assertAPIStatus(t, err, 409)
	}
	delRes, err := b.Delete(ctx, "/docs", "", true)
	if err != nil || delRes.DeletedCount < 3 {
		t.Fatalf("recursive Delete: %+v %v", delRes, err)
	}
	_, err = b.Stat(ctx, "/docs", "")
	assertAPIStatus(t, err, 404)

	ciStore := NewMemoryStore()
	ci := newTestBackend(t, ciStore, false, 64)
	if _, err := ci.PutContent(ctx, "/Notes.txt", "", strings.NewReader("v1"), "text/plain", nil, false); err != nil {
		t.Fatalf("ci PutContent: %v", err)
	}
	st, err := ci.Stat(ctx, "/notes.txt", "")
	if err != nil || st.Item.Name != "Notes.txt" {
		t.Fatalf("expected case-insensitive lookup, got %+v %v", st, err)
	}
	if _, err := ci.WriteContent(ctx, "/NOTES.txt", "", strings.NewReader("v2"), spaceapi.WriteContentOptions{Overwrite: boolPtr(false)}); err == nil {
		t.Fatal("expected case-insensitive collision")
	} else {
		assertAPIStatus(t, err, 409)
	}
	if _, err := ci.Rename(ctx, "/notes.txt", "/NOTES.TXT", "", false); err != nil {
		t.Fatalf("case-only rename: %v", err)
	}
	st2, err := ci.Stat(ctx, "/notes.txt", "")
	if err != nil || st2.Item.Name != "NOTES.TXT" {
		t.Fatalf("expected renamed casing NOTES.TXT, got %+v %v", st2, err)
	}
}

func TestTreePaginationWriteContentOffsetAndInlineBatch(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	b := newTestBackend(t, store, true, 64)

	ops := make([]spaceapi.BatchOperation, 0, 5)
	for i := 0; i < 5; i++ {
		enc := base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("item-%d", i)))
		ops = append(ops, spaceapi.BatchOperation{
			Op:            "put_inline",
			Path:          fmt.Sprintf("/dir/f%d.txt", i),
			ContentBase64: &enc,
			ContentType:   "text/plain",
			Mkdirs:        true,
		})
	}
	if _, err := b.Batch(ctx, "", ops); err != nil {
		t.Fatalf("Batch put_inline: %v", err)
	}

	var seen []string
	cursor := ""
	for {
		page, err := b.Tree(ctx, "/dir", "", cursor, 2)
		if err != nil {
			t.Fatalf("Tree: %v", err)
		}
		for _, it := range page.Items {
			seen = append(seen, it.Name)
		}
		if page.NextCursor == nil {
			break
		}
		cursor = *page.NextCursor
	}
	if len(seen) != 5 {
		t.Fatalf("expected 5 paginated items, got %v", seen)
	}

	if _, err := b.WriteContent(ctx, "/patch.bin", "", strings.NewReader("hello world"), spaceapi.WriteContentOptions{Overwrite: boolPtr(false)}); err != nil {
		t.Fatalf("WriteContent create: %v", err)
	}
	if _, err := b.WriteContent(ctx, "/patch.bin", "", strings.NewReader("s3meta!"), spaceapi.WriteContentOptions{Offset: int64Ptr(6)}); err != nil {
		t.Fatalf("WriteContent offset patch: %v", err)
	}
	if got := string(readAllContent(t, ctx, b, "/patch.bin", "")); got != "hello s3meta!" {
		t.Fatalf("unexpected patched content: %q", got)
	}
	rng, total, err := b.ReadRange(ctx, "/patch.bin", "", 6, 11)
	if err != nil || total != 13 || string(rng) != "s3meta" {
		t.Fatalf("ReadRange: %q total=%d err=%v", rng, total, err)
	}
}

func TestSlabsAndLargeUploads(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	b := newTestBackend(t, store, true, 64)

	aBytes := []byte("alpha-slab-payload")
	bBytes := []byte("beta-second-entry-012345")
	slabData := append(append([]byte{}, aBytes...), bBytes...)

	slabGrant, err := b.PrepareSlab(ctx, int64(len(slabData)), "")
	if err != nil {
		t.Fatalf("PrepareSlab: %v", err)
	}
	if err := b.PutPresigned(ctx, &spaceapi.UploadGrant{
		Method:  slabGrant.Method,
		URL:     slabGrant.URL,
		Headers: slabGrant.Headers,
	}, bytes.NewReader(slabData), int64(len(slabData))); err != nil {
		t.Fatalf("PutPresigned slab: %v", err)
	}

	offA, lenA := int64(0), int64(len(aBytes))
	offB, lenB := int64(len(aBytes)), int64(len(bBytes))
	if _, err := b.Batch(ctx, "", []spaceapi.BatchOperation{
		{
			Op:            "put_slab_ref",
			Path:          "/slabs/a.bin",
			SlabObjectKey: slabGrant.ObjectKey,
			Offset:        &offA,
			Length:        &lenA,
			SizeBytes:     &lenA,
			ContentType:   "application/octet-stream",
			Mkdirs:        true,
		},
		{
			Op:            "put_slab_ref",
			Path:          "/slabs/b.bin",
			SlabObjectKey: slabGrant.ObjectKey,
			Offset:        &offB,
			Length:        &lenB,
			SizeBytes:     &lenB,
			ContentType:   "application/octet-stream",
			Mkdirs:        true,
		},
	}); err != nil {
		t.Fatalf("Batch put_slab_ref: %v", err)
	}

	cu, err := b.ContentURL(ctx, "/slabs/b.bin", "")
	if err != nil {
		t.Fatalf("ContentURL: %v", err)
	}
	fetched, err := b.FetchContent(ctx, cu.URL, *cu.SlabOffset, *cu.SlabLength)
	if err != nil || !bytes.Equal(fetched, bBytes) {
		t.Fatalf("FetchContent slab mismatch: %q err=%v", fetched, err)
	}
	sub, total, err := b.ReadRange(ctx, "/slabs/b.bin", "", 5, 10)
	if err != nil || total != lenB || string(sub) != "second" {
		t.Fatalf("ReadRange slab: %q total=%d err=%v", sub, total, err)
	}
	if got := readAllContent(t, ctx, b, "/slabs/a.bin", ""); !bytes.Equal(got, aBytes) {
		t.Fatalf("DownloadContent slab a mismatch: %q", got)
	}

	big := bytes.Repeat([]byte("supadrive-direct-s3-"), 4096)
	upGrant, err := b.PrepareUpload(ctx, spaceapi.PrepareUploadRequest{
		Path:        "/large/blob.bin",
		SizeBytes:   int64(len(big)),
		ContentType: "application/octet-stream",
		Mkdirs:      true,
	})
	if err != nil {
		t.Fatalf("PrepareUpload: %v", err)
	}
	if err := b.PutPresigned(ctx, upGrant, bytes.NewReader(big), int64(len(big))); err != nil {
		t.Fatalf("PutPresigned upload: %v", err)
	}
	if _, err := b.FinalizeUpload(ctx, upGrant.UploadID, spaceapi.FinalizeUploadRequest{}); err != nil {
		t.Fatalf("FinalizeUpload: %v", err)
	}
	largeURL, err := b.ContentURL(ctx, "/large/blob.bin", "")
	if err != nil {
		t.Fatalf("ContentURL large: %v", err)
	}
	var dst bytes.Buffer
	written, err := b.DownloadToWriter(ctx, largeURL.URL, &dst)
	if err != nil || written != int64(len(big)) || !bytes.Equal(dst.Bytes(), big) {
		t.Fatalf("DownloadToWriter mismatch: written=%d len=%d err=%v", written, dst.Len(), err)
	}
}

func TestConcurrentCASMultiClient(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	const clients = 8
	const filesPerClient = 10

	backends := make([]*Backend, clients)
	for i := 0; i < clients; i++ {
		backends[i] = newTestBackend(t, store, true, 16)
	}

	var wg sync.WaitGroup
	errs := make(chan error, clients*filesPerClient)
	for c := 0; c < clients; c++ {
		wg.Add(1)
		go func(cid int) {
			defer wg.Done()
			b := backends[cid]
			for f := 0; f < filesPerClient; f++ {
				path := fmt.Sprintf("/shared/c%d/file%d.txt", cid, f)
				body := fmt.Sprintf("client-%d-file-%d", cid, f)
				if _, err := b.Mkdir(ctx, "/shared", "", true, nil); err != nil {
					errs <- fmt.Errorf("client %d mkdir: %w", cid, err)
					return
				}
				if _, err := b.PutContent(ctx, path, "", strings.NewReader(body), "text/plain", nil, true); err != nil {
					errs <- fmt.Errorf("client %d put %s: %w", cid, path, err)
					return
				}
			}
		}(c)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	for _, b := range backends {
		for c := 0; c < clients; c++ {
			for f := 0; f < filesPerClient; f++ {
				path := fmt.Sprintf("/shared/c%d/file%d.txt", c, f)
				want := fmt.Sprintf("client-%d-file-%d", c, f)
				if got := string(readAllContent(t, ctx, b, path, "")); got != want {
					t.Fatalf("path %s: got %q want %q", path, got, want)
				}
			}
		}
	}
}

func TestCheckpointHydrationStaleAndMissingHead(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	writer := newTestBackend(t, store, true, 4)

	for i := 1; i <= 10; i++ {
		path := fmt.Sprintf("/files/f%02d.txt", i)
		if _, err := writer.PutContent(ctx, path, "", strings.NewReader(fmt.Sprintf("v-%d", i)), "text/plain", nil, true); err != nil {
			t.Fatalf("PutContent %d: %v", i, err)
		}
	}

	snapKeys, err := store.ListAfter(ctx, "drive/test/meta/snapshots/", "", 100)
	if err != nil {
		t.Fatalf("ListAfter snapshots: %v", err)
	}
	if len(snapKeys) != 2 {
		t.Fatalf("expected 2 snapshots (rev 4 and 8), got %v", snapKeys)
	}

	cold := newTestBackend(t, store, true, 4)
	if got := string(readAllContent(t, ctx, cold, "/files/f10.txt", "")); got != "v-10" {
		t.Fatalf("cold replay f10: got %q", got)
	}
	chReqSnap, err := cold.Changes(ctx, "", "", "", 0, 100)
	if err != nil || !chReqSnap.SnapshotRequired {
		t.Fatalf("expected SnapshotRequired=true for after=0 on snapshot-hydrated backend, got %+v err=%v", chReqSnap, err)
	}
	chTail, err := cold.Changes(ctx, "", "", "", 8, 100)
	if err != nil || chTail.SnapshotRequired || len(chTail.Changes) != 2 {
		t.Fatalf("expected 2 tail changes after rev 8, got %+v err=%v", chTail, err)
	}

	staleHead, _ := json.Marshal(headRecord{
		Version:          1,
		Revision:         4,
		SnapshotRevision: 4,
		SnapshotKey:      snapKeys[0],
		CaseSensitive:    true,
	})
	if _, err := store.Put(ctx, "drive/test/meta/head.json", "application/json", bytes.NewReader(staleHead), int64(len(staleHead))); err != nil {
		t.Fatalf("write stale head: %v", err)
	}
	staleReader := newTestBackend(t, store, true, 4)
	for i := 1; i <= 10; i++ {
		if got := string(readAllContent(t, ctx, staleReader, fmt.Sprintf("/files/f%02d.txt", i), "")); got != fmt.Sprintf("v-%d", i) {
			t.Fatalf("stale head replay f%02d: got %q", i, got)
		}
	}

	noHeadStore := NewMemoryStore()
	commitKeys, err := store.ListAfter(ctx, "drive/test/meta/commits/", "", 100)
	if err != nil {
		t.Fatalf("list commits: %v", err)
	}
	for _, k := range commitKeys {
		data, _, err := store.Get(ctx, k)
		if err != nil {
			t.Fatalf("get commit %s: %v", k, err)
		}
		if _, err := noHeadStore.Put(ctx, k, "application/json", bytes.NewReader(data), int64(len(data))); err != nil {
			t.Fatalf("copy commit %s: %v", k, err)
		}
	}
	objKeys, err := store.ListAfter(ctx, "drive/test/objects/", "", 100)
	if err != nil {
		t.Fatalf("list objects: %v", err)
	}
	for _, k := range objKeys {
		data, _, err := store.Get(ctx, k)
		if err != nil {
			t.Fatalf("get object %s: %v", k, err)
		}
		if _, err := noHeadStore.Put(ctx, k, "application/octet-stream", bytes.NewReader(data), int64(len(data))); err != nil {
			t.Fatalf("copy object %s: %v", k, err)
		}
	}
	missingHeadReader := newTestBackend(t, noHeadStore, true, 4)
	if got := string(readAllContent(t, ctx, missingHeadReader, "/files/f10.txt", "")); got != "v-10" {
		t.Fatalf("missing head replay f10: got %q", got)
	}
}

func TestBranchingConflictsLandingAndVersions(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	b := newTestBackend(t, store, true, 64)

	if _, err := b.PutContent(ctx, "/doc.txt", "", strings.NewReader("v1"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent v1: %v", err)
	}
	if _, err := b.PutContent(ctx, "/keep.txt", "", strings.NewReader("keep"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent keep: %v", err)
	}
	if _, err := b.PutContent(ctx, "/del-on-main.txt", "", strings.NewReader("alive-at-branch"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent del-on-main: %v", err)
	}

	br, err := b.CreateBranch(ctx, spaceapi.CreateBranchRequest{Name: "feat"})
	if err != nil || br.ID != "feat" {
		t.Fatalf("CreateBranch: %+v %v", br, err)
	}

	if _, err := b.Delete(ctx, "/del-on-main.txt", "", false); err != nil {
		t.Fatalf("delete on main: %v", err)
	}
	if got := string(readAllContent(t, ctx, b, "/del-on-main.txt", "feat")); got != "alive-at-branch" {
		t.Fatalf("expected branch to retain deleted ancestor file, got %q", got)
	}

	if _, err := b.PutContent(ctx, "/doc.txt", "feat", strings.NewReader("feat-v2"), "text/plain", nil, false); err != nil {
		t.Fatalf("update doc on feat: %v", err)
	}
	if _, err := b.PutContent(ctx, "/new-on-feat.txt", "feat", strings.NewReader("hello-feat"), "text/plain", nil, false); err != nil {
		t.Fatalf("create on feat: %v", err)
	}
	if _, err := b.Delete(ctx, "/keep.txt", "feat", false); err != nil {
		t.Fatalf("delete keep on feat: %v", err)
	}

	if got := string(readAllContent(t, ctx, b, "/doc.txt", "")); got != "v1" {
		t.Fatalf("main doc mutated: %q", got)
	}
	if got := string(readAllContent(t, ctx, b, "/keep.txt", "")); got != "keep" {
		t.Fatalf("main keep deleted: %q", got)
	}
	_, err = b.Stat(ctx, "/keep.txt", "feat")
	assertAPIStatus(t, err, 404)

	if _, err := b.PutContent(ctx, "/doc.txt", "", strings.NewReader("main-v2"), "text/plain", nil, false); err != nil {
		t.Fatalf("conflicting edit on main: %v", err)
	}

	conflicts, err := b.BranchConflicts(ctx, "feat", "main")
	if err != nil {
		t.Fatalf("BranchConflicts: %v", err)
	}
	if conflicts.CanLand || len(conflicts.Conflicts) != 1 || conflicts.Conflicts[0].Reason != "both_modified" {
		t.Fatalf("unexpected conflicts: %+v", conflicts)
	}

	_, err = b.LandBranch(ctx, "feat", spaceapi.LandBranchRequest{TargetBranch: "main", Strategy: "fail"})
	assertAPIStatus(t, err, 409)

	landed, err := b.LandBranch(ctx, "feat", spaceapi.LandBranchRequest{TargetBranch: "main", Strategy: "source_wins"})
	if err != nil || !landed.Landed {
		t.Fatalf("LandBranch source_wins: %+v %v", landed, err)
	}
	if got := string(readAllContent(t, ctx, b, "/doc.txt", "")); got != "feat-v2" {
		t.Fatalf("expected feat-v2 on main, got %q", got)
	}
	if got := string(readAllContent(t, ctx, b, "/new-on-feat.txt", "")); got != "hello-feat" {
		t.Fatalf("expected new-on-feat on main, got %q", got)
	}
	_, err = b.Stat(ctx, "/keep.txt", "")
	assertAPIStatus(t, err, 404)

	if _, err := b.DeleteBranch(ctx, "feat"); err != nil {
		t.Fatalf("DeleteBranch: %v", err)
	}
	listBr, err := b.ListBranches(ctx)
	if err != nil || len(listBr.Branches) != 1 || listBr.Branches[0].ID != "main" {
		t.Fatalf("unexpected branches after delete: %+v %v", listBr, err)
	}

	vers, err := b.ListVersions(ctx, "/doc.txt", "", 10)
	if err != nil || len(vers.Versions) < 3 {
		t.Fatalf("ListVersions: %+v %v", vers, err)
	}
	if vers.Versions[0].Version <= vers.Versions[len(vers.Versions)-1].Version {
		t.Fatalf("expected newest-first versions: %+v", vers.Versions)
	}

	if _, err := b.RevertVersion(ctx, spaceapi.RevertVersionRequest{Path: "/doc.txt", Version: 1}); err != nil {
		t.Fatalf("RevertVersion: %v", err)
	}
	if got := string(readAllContent(t, ctx, b, "/doc.txt", "")); got != "v1" {
		t.Fatalf("expected reverted v1, got %q", got)
	}
}

func TestChangesIncrementalSync(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	a := newTestBackend(t, store, true, 64)
	b := newTestBackend(t, store, true, 64)

	if _, err := a.PutContent(ctx, "/one.txt", "", strings.NewReader("1"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent 1: %v", err)
	}
	if _, err := a.PutContent(ctx, "/two.txt", "", strings.NewReader("2"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent 2: %v", err)
	}
	if _, err := a.Delete(ctx, "/one.txt", "", false); err != nil {
		t.Fatalf("Delete 1: %v", err)
	}

	p1, err := b.Changes(ctx, "", "", "", 0, 2)
	if err != nil {
		t.Fatalf("Changes page 1: %v", err)
	}
	if !p1.HasMore || len(p1.Changes) != 2 || p1.SnapshotRequired {
		t.Fatalf("unexpected page 1: %+v", p1)
	}
	p2, err := b.Changes(ctx, "", "", "", p1.Revision, 10)
	if err != nil {
		t.Fatalf("Changes page 2: %v", err)
	}
	if p2.HasMore || len(p2.Changes) != 1 || p2.Changes[0].Operation != "delete" {
		t.Fatalf("unexpected page 2: %+v", p2)
	}

	syncResp, err := b.Sync(ctx, "")
	if err != nil || !syncResp.Synced || syncResp.Revision != 3 {
		t.Fatalf("Sync: %+v %v", syncResp, err)
	}
	_, err = b.Stat(ctx, "/one.txt", "")
	assertAPIStatus(t, err, 404)
	if got := string(readAllContent(t, ctx, b, "/two.txt", "")); got != "2" {
		t.Fatalf("unexpected /two.txt on b: %q", got)
	}
}

func TestChangeLogBoundedAtRevisionBoundary(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	b := newTestBackend(t, store, true, 64)
	b.maxChangeLog = 3

	enc := base64.StdEncoding.EncodeToString([]byte("x"))
	batchOps := func(paths ...string) []spaceapi.BatchOperation {
		ops := make([]spaceapi.BatchOperation, 0, len(paths))
		for _, p := range paths {
			ops = append(ops, spaceapi.BatchOperation{
				Op:            "put_inline",
				Path:          p,
				ContentBase64: &enc,
				Mkdirs:        true,
			})
		}
		return ops
	}
	if _, err := b.Batch(ctx, "", batchOps("/a.txt", "/b.txt")); err != nil {
		t.Fatalf("batch 1: %v", err)
	}
	if _, err := b.Batch(ctx, "", batchOps("/c.txt", "/d.txt")); err != nil {
		t.Fatalf("batch 2: %v", err)
	}
	if _, err := b.Batch(ctx, "", batchOps("/e.txt")); err != nil {
		t.Fatalf("batch 3: %v", err)
	}

	b.mu.RLock()
	baseRev := b.snapshotBaseRev
	logLen := len(b.changeLog)
	b.mu.RUnlock()
	if baseRev != 1 || logLen != 3 {
		t.Fatalf("expected baseRev=1 and 3 retained changes, got baseRev=%d len=%d", baseRev, logLen)
	}
	stale, err := b.Changes(ctx, "", "", "", 0, 10)
	if err != nil || !stale.SnapshotRequired {
		t.Fatalf("expected SnapshotRequired=true for after=0, got %+v err=%v", stale, err)
	}
	tail, err := b.Changes(ctx, "", "", "", 1, 10)
	if err != nil || tail.SnapshotRequired || len(tail.Changes) != 3 {
		t.Fatalf("expected 3 tail changes after rev 1, got %+v err=%v", tail, err)
	}
}

func TestRecreateBranchDoesNotLeakOldState(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	b := newTestBackend(t, store, true, 64)

	if _, err := b.PutContent(ctx, "/keep.txt", "", strings.NewReader("base"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent keep: %v", err)
	}
	if _, err := b.CreateBranch(ctx, spaceapi.CreateBranchRequest{Name: "feat"}); err != nil {
		t.Fatalf("CreateBranch 1: %v", err)
	}
	if _, err := b.PutContent(ctx, "/ghost.txt", "feat", strings.NewReader("old"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent ghost: %v", err)
	}
	if _, err := b.PutContent(ctx, "/keep.txt", "feat", strings.NewReader("old-feat"), "text/plain", nil, false); err != nil {
		t.Fatalf("PutContent keep on feat: %v", err)
	}
	if _, err := b.DeleteBranch(ctx, "feat"); err != nil {
		t.Fatalf("DeleteBranch: %v", err)
	}
	if _, err := b.CreateBranch(ctx, spaceapi.CreateBranchRequest{Name: "feat"}); err != nil {
		t.Fatalf("CreateBranch 2: %v", err)
	}
	_, err := b.Stat(ctx, "/ghost.txt", "feat")
	assertAPIStatus(t, err, 404)
	if got := string(readAllContent(t, ctx, b, "/keep.txt", "feat")); got != "base" {
		t.Fatalf("expected recreated branch to see base content, got %q", got)
	}
	vers, err := b.ListVersions(ctx, "/keep.txt", "feat", 10)
	if err != nil || len(vers.Versions) != 1 || vers.Versions[0].BranchID != "main" {
		t.Fatalf("expected only main version on recreated branch, got %+v err=%v", vers, err)
	}
}

func TestPrepareUploadPrunesExpiredEntries(t *testing.T) {
	ctx := context.Background()
	store := NewMemoryStore()
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	cs := true
	b, err := New(Options{
		Store:         store,
		Bucket:        "test-bucket",
		Prefix:        "drive/test",
		Region:        "us-east-1",
		CaseSensitive: &cs,
		Now:           func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	first, err := b.PrepareUpload(ctx, spaceapi.PrepareUploadRequest{Path: "/a.bin", SizeBytes: 1})
	if err != nil {
		t.Fatalf("PrepareUpload 1: %v", err)
	}
	now = now.Add(2 * time.Hour)
	second, err := b.PrepareUpload(ctx, spaceapi.PrepareUploadRequest{Path: "/b.bin", SizeBytes: 1})
	if err != nil {
		t.Fatalf("PrepareUpload 2: %v", err)
	}
	b.uploadsMu.Lock()
	_, hasFirst := b.uploads[first.UploadID]
	_, hasSecond := b.uploads[second.UploadID]
	b.uploadsMu.Unlock()
	if hasFirst || !hasSecond {
		t.Fatalf("expected expired upload pruned and fresh retained: hasFirst=%v hasSecond=%v", hasFirst, hasSecond)
	}
}
