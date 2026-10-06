package pincache

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"supadrive/internal/syncworker"
)

func prefetchTestServer(t *testing.T, payload []byte, requests *atomic.Int64) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		_, _ = w.Write(payload)
	}))
	t.Cleanup(server.Close)
	return server
}

func discardLogf(string, ...any) {}

func TestPrefetchFetchesPinnedFile(t *testing.T) {
	var requests atomic.Int64
	payload := bytes.Repeat([]byte("a"), 100)
	server := prefetchTestServer(t, payload, &requests)
	cacheRoot := t.TempDir()
	file := syncworker.File{
		Path:             "/clip.mov",
		LogicalSizeBytes: 100,
		BackendType:      "url",
		URL:              server.URL,
		Bucket:           "bucket",
		Key:              "objects/clip.mov",
	}
	namespace := syncworker.Namespace{Files: []syncworker.File{file}}

	summary := Prefetch(context.Background(), namespace, []string{"/clip.mov"}, cacheRoot, 1000, nil, discardLogf)
	if summary.PiecesFetched != 1 || summary.FetchedBytes != 100 || summary.Failures != 0 {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	target := filepath.Join(cacheRoot, CacheDirName(wholeFileCacheIdentity(file)), "range-0-100.bin")
	data, err := os.ReadFile(target)
	if err != nil || len(data) != 100 {
		t.Fatalf("cached range missing: err=%v len=%d", err, len(data))
	}

	summary = Prefetch(context.Background(), namespace, []string{"/clip.mov"}, cacheRoot, 1000, nil, discardLogf)
	if summary.PiecesFetched != 0 || requests.Load() != 1 {
		t.Fatalf("prefetch should be idempotent: %+v requests=%d", summary, requests.Load())
	}
}

func TestPrefetchStopsAtPinBudget(t *testing.T) {
	var requests atomic.Int64
	server := prefetchTestServer(t, bytes.Repeat([]byte("a"), 100), &requests)
	cacheRoot := t.TempDir()
	namespace := syncworker.Namespace{Files: []syncworker.File{{
		Path:             "/clip.mov",
		LogicalSizeBytes: 100,
		BackendType:      "url",
		URL:              server.URL,
	}}}

	// Cap 100 -> pin budget 80 < the 100-byte piece; nothing may be fetched.
	summary := Prefetch(context.Background(), namespace, []string{"/clip.mov"}, cacheRoot, 100, nil, discardLogf)
	if !summary.BudgetExceeded || summary.PiecesFetched != 0 || requests.Load() != 0 {
		t.Fatalf("expected budget stop before any fetch: %+v requests=%d", summary, requests.Load())
	}
	if len(summary.FailedPaths) != 1 || summary.FailedPaths[0] != "/clip.mov" {
		t.Fatalf("budget stop should mark the path failed: %v", summary.FailedPaths)
	}
}

func TestPrefetchRecordsFailedFetchPaths(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(server.Close)
	cacheRoot := t.TempDir()
	namespace := syncworker.Namespace{Files: []syncworker.File{{
		Path:             "/clip.mov",
		LogicalSizeBytes: 100,
		BackendType:      "url",
		URL:              server.URL,
	}}}

	summary := Prefetch(context.Background(), namespace, []string{"/clip.mov"}, cacheRoot, 1000, nil, discardLogf)
	if summary.Failures != 1 || len(summary.FailedPaths) != 1 || summary.FailedPaths[0] != "/clip.mov" {
		t.Fatalf("fetch failure should record the path once: %+v", summary)
	}
}

func TestPrefetchEvictsUnpinnedForRoom(t *testing.T) {
	var requests atomic.Int64
	server := prefetchTestServer(t, bytes.Repeat([]byte("a"), 100), &requests)
	cacheRoot := t.TempDir()
	unpinnedDir := filepath.Join(cacheRoot, "aaaa")
	if err := os.MkdirAll(unpinnedDir, 0o700); err != nil {
		t.Fatal(err)
	}
	unpinnedRange := filepath.Join(unpinnedDir, "range-0-200.bin")
	if err := os.WriteFile(unpinnedRange, bytes.Repeat([]byte("b"), 200), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(unpinnedRange, old, old); err != nil {
		t.Fatal(err)
	}
	namespace := syncworker.Namespace{Files: []syncworker.File{{
		Path:             "/clip.mov",
		LogicalSizeBytes: 100,
		BackendType:      "url",
		URL:              server.URL,
	}}}

	summary := Prefetch(context.Background(), namespace, []string{"/clip.mov"}, cacheRoot, 250, nil, discardLogf)
	if summary.PiecesFetched != 1 || summary.EvictedFiles != 1 {
		t.Fatalf("expected one fetch after one eviction: %+v", summary)
	}
	if _, err := os.Stat(unpinnedRange); !os.IsNotExist(err) {
		t.Fatalf("unpinned range should have been evicted: %v", err)
	}
}
