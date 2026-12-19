//go:build !supadrive_cgofuse

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"supadrive/internal/crypto"
	"supadrive/internal/hostproxy"
	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

func runCLI(t *testing.T, deps cliDeps, args ...string) (string, error) {
	t.Helper()
	var out, errBuf bytes.Buffer
	err := run(args, &out, &errBuf, deps)
	return out.String(), err
}

func mustRun(t *testing.T, deps cliDeps, args ...string) string {
	t.Helper()
	out, err := runCLI(t, deps, args...)
	if err != nil {
		t.Fatalf("run(%v): %v", args, err)
	}
	return out
}

func keyMeResp(access string) *http.Response {
	return mockJSONResp(200, spaceapi.AccessKeyMe{ID: "k1", Name: "ci", TeamID: "t1", WorkspaceID: "w1", FileSpaceID: "s1", Access: access, CaseSensitive: true})
}

func TestCLILoginSavesCredentialsAndNoTUI(t *testing.T) {
	var lastAuth string
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		lastAuth = r.Header.Get("Authorization")
		if r.URL.Path == "/v1/keys/me" {
			return keyMeResp("write"), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	state := t.TempDir()
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_STATE_DIR": state, "SPACE_SECRET_ACCESS_KEY": "sd_k_fromenv", "SPACE_ACCESS_KEY_ID": "k-env"})
	if _, err := runCLI(t, deps, "login"); err == nil {
		t.Fatalf("login without --access-key should fail")
	}
	out := mustRun(t, deps, "login", "--access-key", "--api", "https://api.example", "--json")
	if !strings.Contains(out, `"keyID": "k-env"`) || lastAuth != "Bearer sd_k_fromenv" {
		t.Fatalf("login output %s auth=%q", out, lastAuth)
	}
	info, err := os.Stat(filepath.Join(state, "credentials.json"))
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Fatalf("credentials file: %v err=%v", info, err)
	}

	bare := testDeps(t, rt, map[string]string{"SUPADRIVE_STATE_DIR": state})
	out = mustRun(t, bare, "--no-tui", "status", "--json")
	if !strings.Contains(out, `"fileSpaceID": "s1"`) || lastAuth != "Bearer sd_k_fromenv" {
		t.Fatalf("status with saved credentials: %s auth=%q", out, lastAuth)
	}
	mustRun(t, bare, "login", "--access-key", "--key", "sd_k_second")
	mustRun(t, bare, "status")
	if lastAuth != "Bearer sd_k_second" {
		t.Fatalf("relogin did not replace key, auth=%q", lastAuth)
	}
}

func TestCLIFilesCommands(t *testing.T) {
	type call struct {
		method, path, query, rng string
		body                     string
	}
	var calls []call
	size := uint64(5)
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var body []byte
		if r.Body != nil {
			body, _ = io.ReadAll(r.Body)
		}
		calls = append(calls, call{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Range"), string(body)})
		q := r.URL.Query()
		switch {
		case r.URL.Path == "/v1/files/tree":
			if q.Get("cursor") == "" {
				next := "c2"
				return mockJSONResp(200, spaceapi.TreeResponse{Revision: 9, Items: []spaceapi.FileSpaceItem{{Name: "docs", Kind: "folder"}}, NextCursor: &next}), nil
			}
			return mockJSONResp(200, spaceapi.TreeResponse{Revision: 9, Items: []spaceapi.FileSpaceItem{{Name: "a.txt", Kind: "file", SizeBytes: &size}}}), nil
		case r.URL.Path == "/v1/files/stat":
			return mockJSONResp(200, spaceapi.StatResponse{Path: "/a.txt", Item: spaceapi.FileSpaceItem{Name: "a.txt", Kind: "file", SizeBytes: &size, Nlink: 2}}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/files/content":
			if rng := r.Header.Get("Range"); rng != "" {
				return &http.Response{StatusCode: 206, Header: http.Header{"Content-Range": []string{"bytes 1-3/5"}}, Body: io.NopCloser(strings.NewReader("ell"))}, nil
			}
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("hello"))}, nil
		case r.Method == http.MethodPut && r.URL.Path == "/v1/files/content":
			return mockJSONResp(201, spaceapi.CommitResult{Status: "committed", Revision: 10, Item: spaceapi.FileSpaceItem{SizeBytes: &size}}), nil
		case r.URL.Path == "/v1/files/mkdir" || r.URL.Path == "/v1/files/rename":
			return mockJSONResp(200, spaceapi.CommitResult{Status: "committed", Revision: 11}), nil
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/files":
			return mockJSONResp(200, spaceapi.DeleteResponse{Status: "committed", Revision: 12, DeletedCount: 3}), nil
		case r.URL.Path == "/v1/files/sync":
			return mockJSONResp(200, spaceapi.SyncResponse{Synced: true, Revision: 12, BranchID: "dev"}), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok"})
	last := func() call { return calls[len(calls)-1] }

	out := mustRun(t, deps, "files", "ls", "/", "--branch", "dev")
	if !strings.Contains(out, "docs/") || !strings.Contains(out, "a.txt") || len(calls) != 2 || !strings.Contains(last().query, "cursor=c2") {
		t.Fatalf("files ls: %s calls=%+v", out, calls)
	}
	if out := mustRun(t, deps, "files", "stat", "/a.txt"); !strings.Contains(out, "links: 2") {
		t.Fatalf("files stat: %s", out)
	}
	if out := mustRun(t, deps, "files", "get", "--range", "1-3", "/a.txt"); out != "ell" || last().rng != "bytes=1-3" {
		t.Fatalf("files get range: %q range=%q", out, last().rng)
	}
	dst := filepath.Join(t.TempDir(), "out.txt")
	mustRun(t, deps, "files", "get", "-o", dst, "/a.txt")
	if data, _ := os.ReadFile(dst); string(data) != "hello" {
		t.Fatalf("files get -o wrote %q", data)
	}
	if _, err := runCLI(t, deps, "files", "get", "--range", "5-1", "/a.txt"); err == nil {
		t.Fatalf("invalid range should fail")
	}

	src := filepath.Join(t.TempDir(), "in.txt")
	if err := os.WriteFile(src, []byte("patch"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustRun(t, deps, "files", "put", "--offset", "4", "--mkdirs", src, "/dir/a.txt")
	c := last()
	if c.method != http.MethodPut || c.body != "patch" || !strings.Contains(c.query, "offset=4") || !strings.Contains(c.query, "mkdirs=true") || !strings.Contains(c.query, "overwrite=false") {
		t.Fatalf("files put call: %+v", c)
	}
	mustRun(t, deps, "files", "put", "--overwrite", src, "/a.txt")
	if !strings.Contains(last().query, "overwrite=true") || strings.Contains(last().query, "offset") {
		t.Fatalf("files put --overwrite query: %s", last().query)
	}
	mustRun(t, deps, "files", "mkdir", "--parents", "/x/y")
	if !strings.Contains(last().body, `"parents":true`) {
		t.Fatalf("mkdir body: %s", last().body)
	}
	mustRun(t, deps, "files", "mv", "--overwrite", "/a", "/b")
	if !strings.Contains(last().body, `"replace":true`) {
		t.Fatalf("mv body: %s", last().body)
	}
	if out := mustRun(t, deps, "files", "rm", "--recursive", "/x"); !strings.Contains(out, "3 items") || !strings.Contains(last().query, "recursive=true") {
		t.Fatalf("rm: %s", out)
	}
	if out := mustRun(t, deps, "files", "sync", "--branch", "dev", "--json"); !strings.Contains(out, `"synced": true`) || !strings.Contains(last().body, `"branch":"dev"`) {
		t.Fatalf("sync: %s body=%s", out, last().body)
	}
}

func TestCLIUploadResumeListCancel(t *testing.T) {
	var mu sync.Mutex
	uploads := map[string]int{}
	failB := true
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != http.MethodPut || r.URL.Path != "/v1/files/content" {
			return mockJSONResp(404, map[string]string{"error": "not found"}), nil
		}
		mu.Lock()
		defer mu.Unlock()
		p := r.URL.Query().Get("path")
		if strings.HasSuffix(p, "b.txt") && failB {
			failB = false
			return mockJSONResp(500, map[string]string{"error": "storage unavailable"}), nil
		}
		uploads[p]++
		return mockJSONResp(201, spaceapi.CommitResult{Status: "committed", Revision: 1}), nil
	})
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok"})
	src := filepath.Join(t.TempDir(), "project")
	if err := os.MkdirAll(filepath.Join(src, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(src, "a.txt"), []byte("aaa"), 0o644)
	_ = os.WriteFile(filepath.Join(src, "sub", "b.txt"), []byte("bb"), 0o644)

	if _, err := runCLI(t, deps, "upload", "--into", "/dest", src); err == nil || !strings.Contains(err.Error(), "--resume") {
		t.Fatalf("expected resumable failure, got %v", err)
	}
	var listed struct {
		Uploads []uploadJob `json:"uploads"`
	}
	if err := json.Unmarshal([]byte(mustRun(t, deps, "upload", "--list", "--json")), &listed); err != nil || len(listed.Uploads) != 1 {
		t.Fatalf("upload --list: %+v err=%v", listed, err)
	}
	job := listed.Uploads[0]
	if job.Status != "failed" || len(job.Completed) != 1 {
		t.Fatalf("failed job state: %+v", job)
	}
	out := mustRun(t, deps, "upload", "--resume", job.ID, "--json")
	var sum uploadSummary
	if err := json.Unmarshal([]byte(out), &sum); err != nil || sum.Status != "completed" || sum.Uploaded != 1 || sum.Skipped != 1 || sum.Total != 2 {
		t.Fatalf("resume summary: %s err=%v", out, err)
	}
	if uploads["/dest/project/a.txt"] != 1 || uploads["/dest/project/sub/b.txt"] != 1 {
		t.Fatalf("uploads = %v", uploads)
	}
	if out := mustRun(t, deps, "upload", "--cancel", job.ID, "--json"); !strings.Contains(out, `"cancelled"`) {
		t.Fatalf("cancel: %s", out)
	}
	if _, err := runCLI(t, deps, "upload", "--resume", job.ID); err == nil {
		t.Fatalf("resume after cancel should fail")
	}
	if _, err := runCLI(t, deps, "upload", "--cancel", "../etc"); err == nil {
		t.Fatalf("invalid upload ID should fail")
	}
}

type cliFakeEngine struct {
	flushes int
}

func (f *cliFakeEngine) Stats() posixfs.EngineStats {
	return posixfs.EngineStats{CacheBytes: 2048}
}

func (f *cliFakeEngine) FlushAll(context.Context) error {
	f.flushes++
	return nil
}

func (f *cliFakeEngine) Trim() (int, int64) { return 2, 2048 }

func (f *cliFakeEngine) Prefetch(_ context.Context, root string, blobs bool) (posixfs.PrefetchStats, error) {
	st := posixfs.PrefetchStats{Directories: 1, Files: 4}
	if blobs {
		st.Bytes = 99
	}
	return st, nil
}

func TestCLIMountsUnmountTrimPrefetch(t *testing.T) {
	state := t.TempDir()
	deps := testDeps(t, nil, map[string]string{"SUPADRIVE_STATE_DIR": state})
	mp := filepath.Join(t.TempDir(), "mnt")
	unmounted := make(chan struct{}, 1)
	eng := &cliFakeEngine{}
	ctl, err := mountctl.Register(state, mountctl.MountInfo{Mountpoint: mp, SpaceID: "s1", Branch: "main"}, eng, mountctl.ServeOptions{OnUnmount: func() { unmounted <- struct{}{} }})
	if err != nil {
		t.Fatal(err)
	}
	defer ctl.Close()

	if out := mustRun(t, deps, "mounts"); !strings.Contains(out, mp) || !strings.Contains(out, "Mounted") || !strings.Contains(out, "2.0K") {
		t.Fatalf("mounts: %s", out)
	}
	if out := mustRun(t, deps, "trim", "--json", mp); !strings.Contains(out, `"evicted_files": 2`) {
		t.Fatalf("trim: %s", out)
	}
	if out := mustRun(t, deps, "trim"); !strings.Contains(out, "evicted 2 files") {
		t.Fatalf("trim all: %s", out)
	}
	if out := mustRun(t, deps, "prefetch", "--blobs", "--json", mp, "/docs"); !strings.Contains(out, `"bytes": 99`) {
		t.Fatalf("prefetch: %s", out)
	}
	if out := mustRun(t, deps, "unmount", "s1"); !strings.Contains(out, "Everything was uploaded") {
		t.Fatalf("unmount text: %s", out)
	}
	<-unmounted
	if out := mustRun(t, deps, "unmount", "--json", mp); !strings.Contains(out, `"status": "unmounted"`) || !strings.Contains(out, `"pending_bytes": 0`) {
		t.Fatalf("unmount json: %s", out)
	}
	if eng.flushes != 2 {
		t.Fatalf("flushes = %d", eng.flushes)
	}
	if _, err := runCLI(t, deps, "prefetch"); err == nil {
		t.Fatalf("prefetch without mountpoint should fail")
	}
}

func TestCLIMountOptionsRegisterAndClean(t *testing.T) {
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/v1/keys/me":
			return keyMeResp("admin"), nil
		case "/v1/files/tree":
			return mockJSONResp(200, spaceapi.TreeResponse{Revision: 1}), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	state := t.TempDir()
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok", "SUPADRIVE_STATE_DIR": state})
	if _, err := runCLI(t, deps, "mount", "--pack-size", "128M", "/mnt/x"); err == nil || !strings.Contains(err.Error(), "pack-size") {
		t.Fatalf("expected pack-size error, got %v", err)
	}
	if _, err := runCLI(t, deps, "mount", "--pack-size", "lots", "/mnt/x"); err == nil {
		t.Fatalf("expected invalid size error")
	}
	out := mustRun(t, deps, "mount", "--pack-size", "8M", "--observe", "--host", "--wait", "--cache-dir", t.TempDir(), "--json", "/mnt/x")
	var res map[string]any
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatalf("mount output %s: %v", out, err)
	}
	if res["packBytes"].(float64) != 8*1024*1024 || res["readOnly"] != false || !strings.HasPrefix(res["observeURL"].(string), "http://127.0.0.1:") || !strings.HasPrefix(res["hostURL"].(string), "http://127.0.0.1:") {
		t.Fatalf("mount output = %v", res)
	}
	if out := mustRun(t, deps, "mounts", "--json"); !strings.Contains(out, `"mounts": []`) {
		t.Fatalf("mount registration not cleaned: %s", out)
	}
}

func TestCLIHostTokensAndRemote(t *testing.T) {
	state := t.TempDir()
	deps := testDeps(t, nil, map[string]string{"SUPADRIVE_STATE_DIR": state})
	mp := filepath.Join(t.TempDir(), "hosted")
	tokens := hostproxy.NewTokenManager()
	ctl, err := mountctl.Register(state, mountctl.MountInfo{Mountpoint: mp, SpaceID: "s1", HostURL: "http://127.0.0.1:7420"}, &cliFakeEngine{},
		mountctl.ServeOptions{Host: hostTokenAdapter{tokens: tokens, url: "http://127.0.0.1:7420"}})
	if err != nil {
		t.Fatal(err)
	}
	defer ctl.Close()

	out := mustRun(t, deps, "host", "token", "create", "--name", "laptop", "--read-only", "--ttl", "1h", "--json", mp)
	var tf hostproxy.TokenFile
	if err := json.Unmarshal([]byte(out), &tf); err != nil || tf.URL != "http://127.0.0.1:7420" || !tf.ReadOnly || tf.ExpiresAt == nil || !strings.HasPrefix(tf.Token, "sd_h_") {
		t.Fatalf("host token create: %s err=%v", out, err)
	}
	if _, err := tokens.Authenticate(tf.Token); err != nil {
		t.Fatalf("created token does not authenticate: %v", err)
	}
	list := mustRun(t, deps, "host", "token", "list", "--json", mp)
	if !strings.Contains(list, tf.ID) || strings.Contains(list, tf.Token) {
		t.Fatalf("host token list leaked or missed token: %s", list)
	}
	mustRun(t, deps, "host", "token", "revoke", mp, tf.ID)
	if _, err := tokens.Authenticate(tf.Token); err == nil {
		t.Fatalf("revoked token still authenticates")
	}

	tokenPath := filepath.Join(t.TempDir(), "host-token.json")
	if err := hostproxy.WriteTokenFile(tokenPath, hostproxy.TokenFile{URL: "https://host.example", Token: "sd_h_remote", ID: "ht_1", ReadOnly: true}); err != nil {
		t.Fatal(err)
	}
	var sawAuth string
	remoteRT := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "host.example" {
			t.Errorf("remote mount contacted %s", r.URL.Host)
		}
		sawAuth = r.Header.Get("Authorization")
		if r.URL.Path == "/v1/keys/me" {
			return mockJSONResp(200, spaceapi.AccessKeyMe{ID: "ht_1", TeamID: "host", WorkspaceID: "host", FileSpaceID: "s1", Access: "read", CaseSensitive: true}), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	remoteDeps := testDeps(t, remoteRT, map[string]string{"SUPADRIVE_STATE_DIR": state})
	out = mustRun(t, remoteDeps, "remote", "mount", "--token-file", tokenPath, "--cache-dir", t.TempDir(), "--json", "/mnt/remote")
	if !strings.Contains(out, `"remote": true`) || !strings.Contains(out, `"readOnly": true`) || sawAuth != "Bearer sd_h_remote" {
		t.Fatalf("remote mount: %s auth=%q", out, sawAuth)
	}
	if _, err := runCLI(t, remoteDeps, "remote", "mount", "/mnt/remote"); err == nil {
		t.Fatalf("remote mount without --token-file should fail")
	}

	remoteMP := filepath.Join(t.TempDir(), "remote")
	rctl, err := mountctl.Register(state, mountctl.MountInfo{Mountpoint: remoteMP, Remote: true, HostURL: "https://host.example"}, &cliFakeEngine{}, mountctl.ServeOptions{OnUnmount: func() {}})
	if err != nil {
		t.Fatal(err)
	}
	defer rctl.Close()
	out = mustRun(t, deps, "remote", "list", "--json")
	var listed struct {
		Mounts []mountctl.MountInfo `json:"mounts"`
	}
	if err := json.Unmarshal([]byte(out), &listed); err != nil || len(listed.Mounts) != 1 || listed.Mounts[0].Mountpoint != remoteMP {
		t.Fatalf("remote list: %s err=%v", out, err)
	}
	if out := mustRun(t, deps, "remote", "unmount", "--json", remoteMP); !strings.Contains(out, `"unmounted"`) {
		t.Fatalf("remote unmount: %s", out)
	}
}

func TestCLIBranchConflictsKeysAndRegions(t *testing.T) {
	var lastBody, lastPath, lastMethod string
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Body != nil {
			b, _ := io.ReadAll(r.Body)
			lastBody = string(b)
		}
		if r.URL.Path != "/v1/keys/me" {
			lastPath, lastMethod = r.URL.Path, r.Method
		}
		switch {
		case r.URL.Path == "/v1/keys/me":
			return keyMeResp("admin"), nil
		case r.URL.Path == "/v1/branches/feat/conflicts":
			return mockJSONResp(200, spaceapi.BranchConflictsResponse{SourceBranchID: "feat", TargetBranchID: r.URL.Query().Get("targetBranch"), Conflicts: []spaceapi.BranchConflict{{Path: "/a.txt", Reason: "modified_in_both", ItemID: "i1"}}, UpdateCount: 1}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/keys":
			return mockJSONResp(201, spaceapi.ScopedAccessKey{ID: "k9", Name: "ws", Access: "admin", Secret: "sd_k_child"}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/keys":
			return mockJSONResp(200, spaceapi.ListScopedKeysResponse{Keys: []spaceapi.ScopedAccessKey{{ID: "k9", Name: "ws", Access: "admin", KeyPrefix: "sd_k_chi"}}}), nil
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/keys/k9":
			return mockJSONResp(200, spaceapi.RevokeScopedKeyResponse{Revoked: true, ID: "k9", RevokedIDs: []string{"k9", "k10"}}), nil
		case r.URL.Path == "/v1/regions":
			return mockJSONResp(200, spaceapi.RegionsResponse{Regions: []string{"us-east-1", "us-west-2"}, MultiZoneRegions: []string{"us-east-1"}, HighPerformanceRegions: []string{"us-west-2"}}), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok"})

	if out := mustRun(t, deps, "branch", "conflicts", "--target", "main", "feat"); !strings.Contains(out, "modified_in_both") || !strings.Contains(out, "1 conflicts") {
		t.Fatalf("branch conflicts: %s", out)
	}
	out := mustRun(t, deps, "keys", "create", "--name", "ws", "--access", "admin", "--for-workspace", "--expires-in", "30d", "--json")
	if !strings.Contains(out, `"secret": "sd_k_child"`) || !strings.Contains(lastBody, `"expiresInSeconds":2592000`) || strings.Contains(lastBody, "fileSpaceID") || !strings.Contains(lastBody, `"teamID":"t1"`) || !strings.Contains(lastBody, `"ownerType":"workspace"`) {
		t.Fatalf("keys create: %s body=%s", out, lastBody)
	}
	mustRun(t, deps, "key", "create", "--name", "child", "--access", "read", "--expires-in", "2h")
	if lastPath != "/v1/keys" || !strings.Contains(lastBody, `"fileSpaceID":"s1"`) || !strings.Contains(lastBody, `"expiresInSeconds":7200`) || strings.Contains(lastBody, "ownerType") {
		t.Fatalf("admin caller child key: %s %s", lastPath, lastBody)
	}
	if _, err := runCLI(t, deps, "keys", "create", "--name", "x", "--for-workspace"); err == nil {
		t.Fatalf("--for-workspace without admin should fail")
	}
	if out := mustRun(t, deps, "keys", "list"); !strings.Contains(out, "sd_k_chi") || lastPath != "/v1/keys" {
		t.Fatalf("keys list: %s", out)
	}
	if out := mustRun(t, deps, "keys", "revoke", "k9"); !strings.Contains(out, "2 keys revoked") || lastMethod != http.MethodDelete {
		t.Fatalf("keys revoke: %s", out)
	}
	if out := mustRun(t, deps, "drive", "regions"); !strings.Contains(out, "us-west-2  false       true") {
		t.Fatalf("drive regions: %q", out)
	}

	for raw, want := range map[string]int{"3600": 3600, "2h": 7200, "30d": 2592000, "1w": 604800, "90m": 5400} {
		if got, err := parseExpiresIn(raw); err != nil || got != want {
			t.Fatalf("parseExpiresIn(%q) = %d, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"soon", "-5", "0d"} {
		if _, err := parseExpiresIn(raw); err == nil {
			t.Fatalf("parseExpiresIn(%q) should fail", raw)
		}
	}
}

type e2eeServer struct {
	mu         sync.Mutex
	owner      *string
	signingPub *string
	generation int
	devices    map[string]*spaceapi.E2eeDeviceRecord
}

func (s *e2eeServer) roundTrip(r *http.Request) (*http.Response, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := r.URL.Path
	switch {
	case p == "/v1/keys/me":
		return keyMeResp("write"), nil
	case p == "/v1/files/encryption/key":
		return mockJSONResp(200, spaceapi.EncryptionKeyInfo{EncryptionMode: "client_e2ee", DekVersion: 1}), nil
	case p == "/v1/files/e2ee/init":
		var in spaceapi.E2eeInitRequest
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.owner, s.signingPub, s.generation = &in.OwnerFingerprint, &in.SigningPublicKey, 1
		return mockJSONResp(200, s.state()), nil
	case p == "/v1/files/e2ee/owner":
		return mockJSONResp(200, s.state()), nil
	case p == "/v1/files/e2ee/requests" && r.Method == http.MethodPost:
		var in spaceapi.E2eeDeviceRequestInput
		_ = json.NewDecoder(r.Body).Decode(&in)
		d := &spaceapi.E2eeDeviceRecord{FileSpaceID: "s1", DeviceFingerprint: in.DeviceFingerprint, PublicKeyBase64: in.PublicKeyBase64, Status: "pending", Access: in.Access}
		s.devices[in.DeviceFingerprint] = d
		return mockJSONResp(201, spaceapi.E2eeDeviceResponse{Request: d}), nil
	case p == "/v1/files/e2ee/requests" || p == "/v1/files/e2ee/log":
		status := r.URL.Query().Get("status")
		out := []spaceapi.E2eeDeviceRecord{}
		for _, d := range s.devices {
			if status == "" || d.Status == status {
				out = append(out, *d)
			}
		}
		return mockJSONResp(200, spaceapi.E2eeDevicesResponse{Devices: out}), nil
	case p == "/v1/files/e2ee/grants":
		var in spaceapi.E2eeGrantInput
		_ = json.NewDecoder(r.Body).Decode(&in)
		d := s.devices[in.DeviceFingerprint]
		d.Status, d.Access, d.WrappedDriveKey, d.SigningGeneration = "granted", in.Access, &in.WrappedDriveKey, s.generation
		return mockJSONResp(200, spaceapi.E2eeDeviceResponse{Device: d}), nil
	case strings.HasPrefix(p, "/v1/files/e2ee/grants/"):
		d, ok := s.devices[strings.TrimPrefix(p, "/v1/files/e2ee/grants/")]
		if !ok || d.Status == "revoked" {
			return mockJSONResp(404, map[string]string{"error": "device grant not found"}), nil
		}
		if r.Method == http.MethodDelete {
			d.Status, d.WrappedDriveKey = "revoked", nil
		}
		return mockJSONResp(200, spaceapi.E2eeDeviceResponse{Device: d}), nil
	case p == "/v1/files/e2ee/rotate-signing":
		var in spaceapi.E2eeRotateSigningInput
		_ = json.NewDecoder(r.Body).Decode(&in)
		s.signingPub = &in.SigningPublicKey
		s.generation++
		for _, g := range in.RewrappedGrants {
			w := g.WrappedDriveKey
			s.devices[g.DeviceFingerprint].WrappedDriveKey = &w
		}
		return mockJSONResp(200, s.state()), nil
	}
	return mockJSONResp(404, map[string]string{"error": "not found"}), nil
}

func (s *e2eeServer) state() spaceapi.E2eeOwnerState {
	return spaceapi.E2eeOwnerState{FileSpaceID: "s1", OwnerFingerprint: s.owner, SigningPublicKey: s.signingPub, SigningGeneration: s.generation}
}

func TestCLIDriveKeysMultiDeviceFlow(t *testing.T) {
	srv := &e2eeServer{devices: map[string]*spaceapi.E2eeDeviceRecord{}}
	env := func(state string) map[string]string {
		return map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok", "SUPADRIVE_STATE_DIR": state}
	}
	ownerState, deviceState := t.TempDir(), t.TempDir()
	owner := testDeps(t, srv.roundTrip, env(ownerState))
	device := testDeps(t, srv.roundTrip, env(deviceState))
	recoveryPath := filepath.Join(t.TempDir(), "recovery.json")

	out := mustRun(t, owner, "drive", "keys", "init", "--recovery-file", recoveryPath, "--json")
	if !strings.Contains(out, `"initialized": true`) {
		t.Fatalf("init: %s", out)
	}
	if _, err := runCLI(t, owner, "drive", "keys", "init", "--recovery-file", recoveryPath); err == nil {
		t.Fatalf("init must not overwrite an existing recovery file")
	}
	rec, err := crypto.LoadRecoveryFile(recoveryPath)
	if err != nil {
		t.Fatal(err)
	}
	if out := mustRun(t, owner, "drive", "keys", "owner"); !strings.Contains(out, rec.OwnerFingerprint) {
		t.Fatalf("owner: %s", out)
	}

	var req struct {
		DeviceFingerprint string `json:"deviceFingerprint"`
		Status            string `json:"status"`
		Imported          bool   `json:"imported"`
	}
	if err := json.Unmarshal([]byte(mustRun(t, device, "drive", "keys", "request", "--access", "write", "--json")), &req); err != nil || req.Status != "pending" || req.Imported {
		t.Fatalf("request: %+v err=%v", req, err)
	}
	fp := req.DeviceFingerprint
	if out := mustRun(t, owner, "drive", "keys", "requests"); !strings.Contains(out, fp) || !strings.Contains(out, "pending") {
		t.Fatalf("requests: %s", out)
	}
	out = mustRun(t, owner, "drive", "keys", "grant", "--device", fp, "--json")
	if !strings.Contains(out, `"status": "granted"`) || !strings.Contains(out, `"access": "write"`) || strings.Contains(out, "wrappedDriveKey") {
		t.Fatalf("grant: %s", out)
	}
	if err := json.Unmarshal([]byte(mustRun(t, device, "drive", "keys", "request", "--json")), &req); err != nil || !req.Imported {
		t.Fatalf("second request did not import: %+v err=%v", req, err)
	}
	ks, err := crypto.LoadKeystore(deviceState, "s1")
	if err != nil || ks.DriveKeyBase64 != rec.DriveKeyBase64 {
		t.Fatalf("device drive key mismatch err=%v", err)
	}

	out = mustRun(t, owner, "drive", "keys", "rotate-signing", "--recovery-file", recoveryPath, "--json")
	if !strings.Contains(out, `"signingGeneration": 2`) || !strings.Contains(out, `"resignedGrants": 1`) {
		t.Fatalf("rotate-signing: %s", out)
	}
	rotated, _ := crypto.LoadRecoveryFile(recoveryPath)
	if rotated.SigningGeneration != 2 || rotated.SigningPublicKeyBase64 == rec.SigningPublicKeyBase64 {
		t.Fatalf("recovery file not rotated: %+v", rotated.SigningGeneration)
	}
	ks.DriveKeyBase64 = ""
	if err := crypto.SaveKeystore(deviceState, ks); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(mustRun(t, device, "drive", "keys", "request", "--json")), &req); err != nil || !req.Imported {
		t.Fatalf("grant did not verify after rotation: %+v err=%v", req, err)
	}

	mount := mustRun(t, device, "mount", "--cache-dir", t.TempDir(), "--json", filepath.Join(t.TempDir(), "e2ee"))
	if !strings.Contains(mount, `"encryptionMode": "client_e2ee"`) {
		t.Fatalf("mount with imported key: %s", mount)
	}

	mustRun(t, owner, "drive", "keys", "revoke", "--device", fp)
	logOut := mustRun(t, owner, "drive", "keys", "log", "--json")
	if !strings.Contains(logOut, `"status": "revoked"`) || strings.Contains(logOut, "wrappedDriveKey") {
		t.Fatalf("log: %s", logOut)
	}

	other := testDeps(t, srv.roundTrip, env(t.TempDir()))
	mustRun(t, other, "drive", "keys", "import", recoveryPath)
	otherKS, err := crypto.LoadKeystore(other.getenv("SUPADRIVE_STATE_DIR"), "s1")
	if err != nil || otherKS.DriveKeyBase64 != rec.DriveKeyBase64 {
		t.Fatalf("import did not store drive key err=%v", err)
	}
	if _, err := runCLI(t, testDeps(t, srv.roundTrip, env(t.TempDir())), "drive", "keys", "grant", "--device", fp); err == nil || !strings.Contains(err.Error(), "--recovery-file") {
		t.Fatalf("grant without owner keys should ask for --recovery-file, got %v", err)
	}
}

type blockingMount struct {
	once     sync.Once
	released chan struct{}
	waited   chan struct{}
}

func (m *blockingMount) Wait() {
	<-m.released
	time.Sleep(150 * time.Millisecond)
	close(m.waited)
}

func (m *blockingMount) Unmount() error {
	m.once.Do(func() { close(m.released) })
	return nil
}

func TestCLIUnmountReturnsAfterMountStops(t *testing.T) {
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/v1/keys/me" {
			return keyMeResp("write"), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	state := t.TempDir()
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok", "SUPADRIVE_STATE_DIR": state})
	fake := &blockingMount{released: make(chan struct{}), waited: make(chan struct{})}
	deps.mount = func(context.Context, *posixfs.Engine, string, mountOptions) (mountedFS, error) {
		return fake, nil
	}
	mp := filepath.Join(t.TempDir(), "live")
	mountErr := make(chan error, 1)
	go func() {
		_, err := runCLI(t, deps, "mount", "--cache-dir", t.TempDir(), mp)
		mountErr <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := mountctl.FindMount(context.Background(), state, mp); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("mount never registered")
		}
		time.Sleep(10 * time.Millisecond)
	}
	out := mustRun(t, deps, "unmount", "--json", mp)
	if !strings.Contains(out, `"status": "unmounted"`) {
		t.Fatalf("unmount: %s", out)
	}
	select {
	case <-fake.waited:
	default:
		t.Fatal("unmount returned before the mount stopped")
	}
	select {
	case err := <-mountErr:
		if err != nil {
			t.Fatalf("mount returned error: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("mount command did not exit")
	}
}

func TestCLILargeFilesUsePresignedUpload(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	var uploaded int
	encMode := "none"
	exists := false
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		mu.Lock()
		defer mu.Unlock()
		calls = append(calls, r.Method+" "+r.URL.Host+r.URL.Path)
		switch {
		case r.URL.Path == "/v1/files/encryption/key":
			if encMode == "none" {
				return mockJSONResp(404, map[string]string{"error": "not found"}), nil
			}
			return mockJSONResp(200, spaceapi.EncryptionKeyInfo{EncryptionMode: encMode, DekVersion: 1}), nil
		case r.URL.Path == "/v1/files/stat":
			if exists {
				return mockJSONResp(200, spaceapi.StatResponse{Path: "/big.bin"}), nil
			}
			return mockJSONResp(404, map[string]string{"error": "item not found"}), nil
		case r.URL.Path == "/v1/files/uploads/prepare":
			var req spaceapi.PrepareUploadRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			if req.SizeBytes != 300*1024 {
				t.Errorf("prepare request = %+v", req)
			}
			return mockJSONResp(201, spaceapi.UploadGrant{UploadID: "u1", Method: "PUT", URL: "https://upload.example/u1"}), nil
		case r.URL.Host == "upload.example":
			b, _ := io.ReadAll(r.Body)
			uploaded = len(b)
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
		case r.URL.Path == "/v1/files/uploads/u1/finalize":
			return mockJSONResp(200, spaceapi.CommitResult{Status: "committed", Revision: 3}), nil
		case r.URL.Path == "/v1/files/content":
			return mockJSONResp(201, spaceapi.CommitResult{Status: "committed", Revision: 4}), nil
		}
		return mockJSONResp(404, map[string]string{"error": "not found"}), nil
	})
	deps := testDeps(t, rt, map[string]string{"SUPADRIVE_API_URL": "https://api.example", "SUPADRIVE_KEY": "sd_k_tok"})
	src := filepath.Join(t.TempDir(), "big.bin")
	if err := os.WriteFile(src, bytes.Repeat([]byte("x"), 300*1024), 0o644); err != nil {
		t.Fatal(err)
	}
	reset := func() {
		mu.Lock()
		calls, uploaded = nil, 0
		mu.Unlock()
	}
	usedContentPut := func() bool {
		for _, c := range calls {
			if c == "PUT api.example/v1/files/content" {
				return true
			}
		}
		return false
	}

	mustRun(t, deps, "files", "put", "--mkdirs", src, "/big.bin")
	if uploaded != 300*1024 || usedContentPut() || calls[len(calls)-1] != "POST api.example/v1/files/uploads/u1/finalize" {
		t.Fatalf("files put calls = %v uploaded=%d", calls, uploaded)
	}

	reset()
	mustRun(t, deps, "upload", "--into", "/dest", src)
	if uploaded != 300*1024 || usedContentPut() {
		t.Fatalf("upload calls = %v uploaded=%d", calls, uploaded)
	}

	reset()
	exists = true
	if _, err := runCLI(t, deps, "files", "put", src, "/big.bin"); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("expected already-exists error, got %v", err)
	}
	mustRun(t, deps, "files", "put", "--overwrite", src, "/big.bin")
	if uploaded != 300*1024 {
		t.Fatalf("overwrite upload calls = %v", calls)
	}

	reset()
	encMode = "managed_kms"
	mustRun(t, deps, "files", "put", "--overwrite", src, "/big.bin")
	if !usedContentPut() || uploaded != 0 {
		t.Fatalf("managed_kms should write through the API, calls = %v", calls)
	}
}
