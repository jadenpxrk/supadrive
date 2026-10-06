package pincache

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"supadrive/internal/syncworker"
)

func TestIsPinnedUsesTrailingSlashBoundary(t *testing.T) {
	pinned := []string{"/Shoots", "/clip.mov"}
	cases := []struct {
		path string
		want bool
	}{
		{"/clip.mov", true},
		{"/Shoots", true},
		{"/Shoots/day1/a.mov", true},
		{"/Shoots2/a.mov", false},
		{"/other.mov", false},
		{"Shoots/day1/a.mov", true},
	}
	for _, tc := range cases {
		if got := IsPinned(pinned, tc.path); got != tc.want {
			t.Errorf("IsPinned(%q) = %t, want %t", tc.path, got, tc.want)
		}
	}
}

func TestPinUnpinIdempotent(t *testing.T) {
	list := PinList{SchemaVersion: 1}
	if !list.Pin("/Shoots") || list.Pin("Shoots/") {
		t.Fatal("pin should apply once")
	}
	if !list.Pin("/Shoots/day1/a.mov") {
		t.Fatal("child pinned separately should apply")
	}
	if !list.Unpin("/Shoots") || list.Unpin("/Shoots") {
		t.Fatal("unpin should apply once")
	}
	if len(list.Paths) != 1 || list.Paths[0] != "/Shoots/day1/a.mov" {
		t.Fatalf("unpin removed the wrong paths: %v", list.Paths)
	}
}

func TestEvictionPlanNeverSelectsPinnedDirs(t *testing.T) {
	now := time.Now()
	files := []CacheFile{
		{Dir: "pinned", Name: "range-0-100.bin", SizeBytes: 100, ModTime: now.Add(-3 * time.Hour)},
		{Dir: "old", Name: "range-0-100.bin", SizeBytes: 100, ModTime: now.Add(-2 * time.Hour)},
		{Dir: "new", Name: "range-0-100.bin", SizeBytes: 100, ModTime: now.Add(-1 * time.Hour)},
	}
	pinnedDirs := map[string]bool{"pinned": true}
	victims, fits := EvictionPlan(files, pinnedDirs, 250, 50)
	if !fits {
		t.Fatal("expected plan to fit after evicting one unpinned file")
	}
	if len(victims) != 1 || victims[0].Dir != "old" {
		t.Fatalf("expected oldest unpinned victim, got %v", victims)
	}

	victims, fits = EvictionPlan(files, pinnedDirs, 100, 50)
	if fits {
		t.Fatal("plan cannot fit while pinned bytes exceed the cap")
	}
	for _, victim := range victims {
		if victim.Dir == "pinned" {
			t.Fatalf("pinned dir selected for eviction: %v", victim)
		}
	}
}

func TestEvictionPlanNoopUnderCap(t *testing.T) {
	files := []CacheFile{{Dir: "a", Name: "range-0-10.bin", SizeBytes: 10, ModTime: time.Now()}}
	victims, fits := EvictionPlan(files, nil, 100, 10)
	if !fits || len(victims) != 0 {
		t.Fatalf("expected no evictions under cap, got %v fits=%t", victims, fits)
	}
}

func TestPinBudgetBytes(t *testing.T) {
	if got := PinBudgetBytes(100); got != 80 {
		t.Fatalf("PinBudgetBytes(100) = %d, want 80", got)
	}
	if got := PinBudgetBytes(DefaultCacheSizeBytes); got != DefaultCacheSizeBytes/5*4 {
		t.Fatalf("PinBudgetBytes default = %d", got)
	}
}

func TestPinnedCacheDirsCoverWholeFileAndChunks(t *testing.T) {
	namespace := syncworker.Namespace{Files: []syncworker.File{
		{
			Path:   "/Shoots/a.mov",
			Bucket: "bucket",
			Key:    "objects/a.mov",
			Chunks: []syncworker.Chunk{{Index: 0, Bucket: "bucket", Key: "objects/a.mov.chunk-000000", Length: 10}},
		},
		{Path: "/other.mov", Bucket: "bucket", Key: "objects/other.mov"},
	}}
	dirs := PinnedCacheDirs(namespace, []string{"/Shoots"})
	wantWhole := CacheDirName("bucket|objects/a.mov|/Shoots/a.mov")
	wantChunk := CacheDirName("bucket|objects/a.mov.chunk-000000|chunk|0")
	if !dirs[wantWhole] || !dirs[wantChunk] {
		t.Fatalf("missing pinned dirs, got %v", dirs)
	}
	if dirs[CacheDirName("bucket|objects/other.mov|/other.mov")] {
		t.Fatal("unpinned file must not be protected")
	}
}

func TestStableIDMatchesFSKitHash(t *testing.T) {
	if got := StableID(""); got != 14_695_981_039_346_656_037&0x7fff_ffff_ffff_ffff {
		t.Fatalf("StableID(\"\") = %#x", got)
	}
	// syncworker.StableFileID is the same FNV-1a hash without the >=2 clamp;
	// agreeing here means the Swift supadriveStableID twin also agrees.
	const identity = "bucket|objects/a.mov|/Shoots/a.mov"
	if got, want := fmt.Sprintf("%016x", StableID(identity)), syncworker.StableFileID(identity); got != want {
		t.Fatalf("StableID = %s, want %s", got, want)
	}
}

func TestApplyPinEventAndReadBack(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Pinned.json")
	event, err := ParsePinEvent(`{"action":"pin","mountPath":"/Volumes/Supadrive/X","path":"/clip.mov"}`)
	if err != nil {
		t.Fatal(err)
	}
	changed, err := ApplyPinEvent(path, event)
	if err != nil || !changed {
		t.Fatalf("apply pin: changed=%t err=%v", changed, err)
	}
	changed, err = ApplyPinEvent(path, event)
	if err != nil || changed {
		t.Fatalf("second pin should be a no-op: changed=%t err=%v", changed, err)
	}
	list, err := ReadPinList(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Paths) != 1 || list.Paths[0] != "/clip.mov" {
		t.Fatalf("unexpected pin list: %v", list.Paths)
	}
	if _, err := ParsePinEvent(`{"action":"evict","path":"/x"}`); err == nil {
		t.Fatal("unknown action should fail")
	}
	if changed, _ := ApplyPinEvent(path, PinEvent{Action: "pin", Path: "/._sidecar"}); changed {
		t.Fatal("AppleDouble paths must be ignored")
	}
}

func TestReadCacheSizeBytesDefaults(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "CachePolicy.json")
	if got := ReadCacheSizeBytes(path); got != DefaultCacheSizeBytes {
		t.Fatalf("missing policy should default, got %d", got)
	}
	if err := WriteCachePolicy(path, CachePolicy{CacheSizeBytes: 10 << 30, DownloadBytesPerSecond: 125_000}); err != nil {
		t.Fatal(err)
	}
	if got := ReadCacheSizeBytes(path); got != 10<<30 {
		t.Fatalf("ReadCacheSizeBytes = %d", got)
	}
	if policy := ReadCachePolicy(path); policy.DownloadBytesPerSecond != 125_000 || policy.UploadBytesPerSecond != 0 {
		t.Fatalf("ReadCachePolicy = %+v", policy)
	}
	// Cache-size-only files (older releases) still parse; missing keys mean unlimited.
	if err := os.WriteFile(path, []byte(`{"cacheSizeBytes":1024}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if policy := ReadCachePolicy(path); policy.CacheSizeBytes != 1024 || policy.DownloadBytesPerSecond != 0 || policy.UploadBytesPerSecond != 0 {
		t.Fatalf("legacy policy = %+v", policy)
	}
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := ReadCacheSizeBytes(path); got != DefaultCacheSizeBytes {
		t.Fatalf("invalid policy should default, got %d", got)
	}
}

func TestPinStatePayloadIncludesBadgeArrays(t *testing.T) {
	payload := PinStatePayload("/Volumes/Supadrive/R2", []string{"/clip.mov"}, []string{"/clip.mov"}, nil)
	want := `{"mountPath":"/Volumes/Supadrive/R2","paths":["/clip.mov"],"pinning":["/clip.mov"],"failed":[]}`
	if payload != want {
		t.Fatalf("payload = %s, want %s", payload, want)
	}
	if empty := PinStatePayload("", nil, nil, nil); empty != `{"mountPath":"","paths":[],"pinning":[],"failed":[]}` {
		t.Fatalf("empty payload = %s", empty)
	}
}

func TestPinStateArraysClassifiesEntries(t *testing.T) {
	cacheRoot := t.TempDir()
	cached := syncworker.File{Path: "/done.mov", LogicalSizeBytes: 4, BackendType: "url", Bucket: "bucket", Key: "objects/done.mov"}
	missing := syncworker.File{Path: "/Shoots/raw.mov", LogicalSizeBytes: 4, BackendType: "url", Bucket: "bucket", Key: "objects/raw.mov"}
	broken := syncworker.File{Path: "/broken.mov", LogicalSizeBytes: 4, BackendType: "url", Bucket: "bucket", Key: "objects/broken.mov"}
	dir := filepath.Join(cacheRoot, CacheDirName(wholeFileCacheIdentity(cached)))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "range-0-4.bin"), []byte("abcd"), 0o600); err != nil {
		t.Fatal(err)
	}
	namespace := syncworker.Namespace{Files: []syncworker.File{cached, missing, broken}}

	pinning, failed := PinStateArrays(namespace, []string{"/done.mov", "/Shoots", "/broken.mov"}, cacheRoot, []string{"/broken.mov"})
	if len(pinning) != 1 || pinning[0] != "/Shoots" {
		t.Fatalf("pinning = %v", pinning)
	}
	if len(failed) != 1 || failed[0] != "/broken.mov" {
		t.Fatalf("failed = %v", failed)
	}
}
