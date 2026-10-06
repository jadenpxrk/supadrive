package main

import (
	"os"
	"path/filepath"
	"testing"

	"supadrive/internal/pincache"
	"supadrive/internal/syncworker"
)

func TestUnpinAllEmptiesThePinList(t *testing.T) {
	dir := t.TempDir()
	pinListPath := filepath.Join(dir, "Pinned.json")
	if err := pincache.WritePinList(pinListPath, pincache.PinList{SchemaVersion: 1, Paths: []string{"/Shoots", "/clip.mov"}}); err != nil {
		t.Fatal(err)
	}
	if err := unpinAll(pinListPath); err != nil {
		t.Fatal(err)
	}
	list, err := pincache.ReadPinList(pinListPath)
	if err != nil {
		t.Fatal(err)
	}
	if list.SchemaVersion != 1 || len(list.Paths) != 0 {
		t.Fatalf("pin list = %+v, want empty schemaVersion 1", list)
	}
}

func TestDropUnpinnedCacheKeepsPinnedRanges(t *testing.T) {
	cacheRoot := t.TempDir()
	pinned := syncworker.File{Path: "/keep.mov", LogicalSizeBytes: 4, Bucket: "bucket", Key: "objects/keep"}
	namespace := syncworker.Namespace{Files: []syncworker.File{pinned}}
	pinnedDirs := pincache.PinnedCacheDirs(namespace, []string{"/keep.mov"})
	var pinnedDir string
	for dir := range pinnedDirs {
		pinnedDir = dir
	}
	if pinnedDir == "" {
		t.Fatal("expected a pinned cache dir")
	}
	writeRange := func(dir, name string) string {
		path := filepath.Join(cacheRoot, dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("data"), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	pinnedRange := writeRange(pinnedDir, "range-0-4.bin")
	unpinnedRange := writeRange("deadbeef", "range-0-4.bin")

	removed, freedBytes, err := dropUnpinnedCache(cacheRoot, namespace, []string{"/keep.mov"})
	if err != nil {
		t.Fatal(err)
	}
	if removed != 1 || freedBytes != 4 {
		t.Fatalf("removed=%d freedBytes=%d, want 1 and 4", removed, freedBytes)
	}
	if _, err := os.Stat(pinnedRange); err != nil {
		t.Fatalf("pinned range must survive drop-cache: %v", err)
	}
	if _, err := os.Stat(unpinnedRange); !os.IsNotExist(err) {
		t.Fatalf("unpinned range must be deleted, stat err = %v", err)
	}
}
