package mountctl

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"supadrive/internal/posixfs"
)

type fakeEngine struct {
	flushErr  error
	flushes   atomic.Int32
	trims     atomic.Int32
	lastPath  string
	lastBlobs bool
}

func (f *fakeEngine) Stats() posixfs.EngineStats {
	return posixfs.EngineStats{PendingBytes: 0, PendingOps: 0, CacheBytes: 42, AccessCutoff: "MountGrantRevoked",
		RecentActivity: []posixfs.ActivityEntry{{Op: "write", Path: "/a", Bytes: 3}}}
}

func (f *fakeEngine) FlushAll(context.Context) error {
	f.flushes.Add(1)
	return f.flushErr
}

func (f *fakeEngine) Trim() (int, int64) {
	f.trims.Add(1)
	return 3, 300
}

func (f *fakeEngine) Prefetch(_ context.Context, root string, blobs bool) (posixfs.PrefetchStats, error) {
	f.lastPath, f.lastBlobs = root, blobs
	return posixfs.PrefetchStats{Directories: 2, Files: 5, Bytes: 10}, nil
}

type fakeHost struct{ revoked string }

func (h *fakeHost) CreateToken(name string, readOnly bool, ttl time.Duration) (any, error) {
	return map[string]any{"id": "ht_1", "name": name, "readOnly": readOnly, "ttl": ttl.String()}, nil
}

func (h *fakeHost) ListTokens() any {
	return []map[string]string{{"id": "ht_1"}}
}

func (h *fakeHost) RevokeToken(id string) error {
	if id != "ht_1" {
		return errors.New("token not found")
	}
	h.revoked = id
	return nil
}

func TestControlSocketLifecycle(t *testing.T) {
	ctx := context.Background()
	stateDir := t.TempDir()
	eng := &fakeEngine{}
	host := &fakeHost{}
	unmounted := make(chan struct{}, 1)
	mp := filepath.Join(t.TempDir(), "mnt")
	ctl, err := Register(stateDir, MountInfo{Mountpoint: mp, SpaceID: "s1", Branch: "main", ObserveURL: "http://127.0.0.1:1/"}, eng, ServeOptions{
		OnUnmount: func() { unmounted <- struct{}{} },
		Host:      host,
	})
	if err != nil {
		t.Fatalf("Register: %v", err)
	}
	defer ctl.Close()
	if len(ctl.Info().Socket) > maxSocketPath {
		t.Fatalf("socket path too long: %s", ctl.Info().Socket)
	}

	mounts, err := ListMounts(ctx, stateDir)
	if err != nil || len(mounts) != 1 {
		t.Fatalf("ListMounts: %+v err=%v", mounts, err)
	}
	m := mounts[0]
	if m.Status != StatusMounted || m.CacheBytes != 42 || m.SpaceID != "s1" || m.PID != os.Getpid() ||
		len(m.AccessCutoffs) != 1 || m.AccessCutoffs[0] != "MountGrantRevoked" || len(m.RecentActivity) != 1 || m.ObserveURL == "" {
		t.Fatalf("status = %+v", m)
	}
	for _, target := range []string{mp, "s1", m.ID} {
		if found, err := FindMount(ctx, stateDir, target); err != nil || found.ID != m.ID {
			t.Fatalf("FindMount(%s) = %+v err=%v", target, found, err)
		}
	}
	if _, err := FindMount(ctx, stateDir, "/nope"); !errors.Is(err, ErrMountNotFound) {
		t.Fatalf("FindMount missing err = %v", err)
	}

	if res, err := RequestTrim(ctx, stateDir, mp); err != nil || res.EvictedFiles != 3 || res.FreedBytes != 300 {
		t.Fatalf("RequestTrim: %+v err=%v", res, err)
	}
	if res, err := RequestPrefetch(ctx, stateDir, mp, "/docs", true); err != nil || res.Files != 5 || eng.lastPath != "/docs" || !eng.lastBlobs {
		t.Fatalf("RequestPrefetch: %+v err=%v", res, err)
	}

	_, raw, err := CreateHostToken(ctx, stateDir, mp, HostTokenRequest{Name: "laptop", ReadOnly: true, TTL: "2h"})
	if err != nil || !strings.Contains(string(raw), `"readOnly":true`) || !strings.Contains(string(raw), "2h0m0s") {
		t.Fatalf("CreateHostToken: %s err=%v", raw, err)
	}
	if list, err := ListHostTokens(ctx, stateDir, mp); err != nil || !strings.Contains(string(list), "ht_1") {
		t.Fatalf("ListHostTokens: %s err=%v", list, err)
	}
	if err := RevokeHostToken(ctx, stateDir, mp, "ht_1"); err != nil || host.revoked != "ht_1" {
		t.Fatalf("RevokeHostToken: err=%v", err)
	}
	if err := RevokeHostToken(ctx, stateDir, mp, "ht_x"); err == nil {
		t.Fatalf("expected error revoking unknown token")
	}

	eng.flushErr = errors.New("upload failed")
	if _, err := RequestUnmount(ctx, stateDir, mp); err == nil || !strings.Contains(err.Error(), "upload failed") {
		t.Fatalf("expected flush failure, got %v", err)
	}
	select {
	case <-unmounted:
		t.Fatal("unmount callback ran despite flush failure")
	default:
	}
	eng.flushErr = nil
	res, err := RequestUnmount(ctx, stateDir, mp)
	if err != nil || res.Status != "unmounted" || res.PendingBytes != 0 {
		t.Fatalf("RequestUnmount: %+v err=%v", res, err)
	}
	select {
	case <-unmounted:
	case <-time.After(2 * time.Second):
		t.Fatal("unmount callback not called")
	}

	if err := ctl.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if mounts, _ := ListMounts(ctx, stateDir); len(mounts) != 0 {
		t.Fatalf("mount still registered after Close: %+v", mounts)
	}
}

func TestStaleMountIsReportedAndCleaned(t *testing.T) {
	ctx := context.Background()
	stateDir := t.TempDir()
	mp := NormalizeMountpoint(filepath.Join(stateDir, "old"))
	info := MountInfo{ID: "m-deadbeef", PID: 999999, Mountpoint: mp, Socket: filepath.Join(stateDir, "mounts", "m-deadbeef.sock")}
	if err := os.MkdirAll(filepath.Join(stateDir, "mounts"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeInfo(stateDir, info); err != nil {
		t.Fatal(err)
	}
	mounts, err := ListMounts(ctx, stateDir)
	if err != nil || len(mounts) != 1 || mounts[0].Status != StatusStopped {
		t.Fatalf("ListMounts stale: %+v err=%v", mounts, err)
	}
	if _, err := RequestTrim(ctx, stateDir, mp); err == nil {
		t.Fatalf("trim on stopped mount should fail")
	}
	res, err := RequestUnmount(ctx, stateDir, mp)
	if err != nil || res.Status != "cleaned" {
		t.Fatalf("RequestUnmount stale: %+v err=%v", res, err)
	}
	if mounts, _ := ListMounts(ctx, stateDir); len(mounts) != 0 {
		t.Fatalf("stale mount not removed: %+v", mounts)
	}
}

func TestStateDirAndSocketFallback(t *testing.T) {
	dir, err := StateDir(func(k string) string {
		if k == "SUPADRIVE_STATE_DIR" {
			return "/custom/state"
		}
		return ""
	})
	if err != nil || dir != "/custom/state" {
		t.Fatalf("StateDir = %q err=%v", dir, err)
	}
	long := "/" + strings.Repeat("x", 120)
	if want := filepath.Join(socketFallbackDir(), "sd-0123abcd.sock"); socketPath(long, "m-0123abcd") != want {
		t.Fatalf("long socket path fallback = %q, want %q", socketPath(long, "m-0123abcd"), want)
	}
	if want := filepath.Join("/s", "mounts", "m-0123abcd.sock"); socketPath("/s", "m-0123abcd") != want {
		t.Fatalf("short socket path = %q, want %q", socketPath("/s", "m-0123abcd"), want)
	}
}

func TestObserveServesDashboardAndStats(t *testing.T) {
	srv, err := StartObserve("127.0.0.1:0", func() any { return map[string]any{"pending_bytes": 7, "mountpoint": "/mnt/x"} })
	if err != nil {
		t.Fatalf("StartObserve: %v", err)
	}
	defer srv.Close()
	resp, err := http.Get(srv.URL())
	if err != nil {
		t.Fatal(err)
	}
	page, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(page), "Recent activity") {
		t.Fatalf("dashboard status=%d", resp.StatusCode)
	}
	resp, err = http.Get(srv.URL() + "api/stats")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var stats map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&stats); err != nil || stats["pending_bytes"].(float64) != 7 {
		t.Fatalf("stats = %+v err=%v", stats, err)
	}
}
