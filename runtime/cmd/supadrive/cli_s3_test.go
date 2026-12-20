//go:build !supadrive_cgofuse

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"supadrive/internal/crypto"
	"supadrive/internal/posixfs"
	"supadrive/internal/s3meta"
	"supadrive/internal/spaceapi"
)

type closableMount struct {
	done chan struct{}
	once sync.Once
}

func newClosableMount() *closableMount {
	return &closableMount{done: make(chan struct{})}
}

func (m *closableMount) Wait() {
	<-m.done
}

func (m *closableMount) Unmount() error {
	m.once.Do(func() { close(m.done) })
	return nil
}

func s3TestDeps(t *testing.T, store *s3meta.MemoryObjectStore, onMount func(*posixfs.Engine)) cliDeps {
	t.Helper()
	state := t.TempDir()
	return cliDeps{
		getenv: func(k string) string {
			if k == "SUPADRIVE_STATE_DIR" {
				return state
			}
			return ""
		},
		unmount: func(string) error { return nil },
		openS3: func(_ context.Context, _ s3meta.S3Config, opts s3meta.Options) (*s3meta.Backend, error) {
			opts.Store = store
			return s3meta.New(opts)
		},
		mount: func(_ context.Context, eng *posixfs.Engine, _ string, _ mountOptions) (mountedFS, error) {
			m := newClosableMount()
			if onMount != nil {
				onMount(eng)
			}
			_ = m.Unmount()
			return m, nil
		},
	}
}

func TestCLIS3MountFlagsAndValidation(t *testing.T) {
	store := s3meta.NewMemoryStore()
	deps := s3TestDeps(t, store, func(eng *posixfs.Engine) {
		_, fh, err := eng.Create(context.Background(), posixfs.RootIno, "hello.txt", uint32(os.O_RDWR|os.O_CREATE), 0o644)
		if err != nil {
			t.Fatalf("Create: %v", err)
		}
		if _, err := eng.Write(context.Background(), fh, []byte("from-mount"), 0); err != nil {
			t.Fatalf("Write: %v", err)
		}
		if err := eng.Fsync(context.Background(), fh); err != nil {
			t.Fatalf("Fsync: %v", err)
		}
		_ = eng.Release(context.Background(), fh)
	})

	if _, err := runCLI(t, deps, "mount", "--s3", "s3://test-bucket/demo", "--sync-mode", "bogus", "/mnt/demo"); err == nil || !strings.Contains(err.Error(), "sync-mode") {
		t.Fatalf("expected sync-mode error, got %v", err)
	}
	if _, err := runCLI(t, deps, "mount", "s3://test-bucket/demo", "--s3", "s3://other/p", "/mnt/demo"); err == nil {
		t.Fatalf("expected error when both positional s3 url and --s3 are set")
	}

	out := mustRun(t, deps, "mount", "s3://test-bucket/demo", "/mnt/demo", "--sync-mode", "memory", "--cache-dir", t.TempDir(), "--json")
	var mountResp map[string]any
	if err := json.Unmarshal([]byte(out), &mountResp); err != nil {
		t.Fatalf("decode mount json: %v (%s)", err, out)
	}
	if mountResp["mounted"] != true || mountResp["branch"] != "main" || mountResp["encryptionMode"] != "none" {
		t.Fatalf("unexpected mount json: %s", out)
	}

	got := mustRun(t, deps, "files", "get", "--s3", "s3://test-bucket/demo", "/hello.txt")
	if got != "from-mount" {
		t.Fatalf("files get after mount close = %q, want %q", got, "from-mount")
	}

	statusOut := mustRun(t, deps, "status", "--s3", "s3://test-bucket/demo", "--json")
	if !strings.Contains(statusOut, `"fileSpaceID": "s3:test-bucket/demo"`) {
		t.Fatalf("unexpected status json: %s", statusOut)
	}

	dek, err := crypto.GenerateDEK()
	if err != nil {
		t.Fatalf("GenerateDEK: %v", err)
	}
	e2eeOut := mustRun(t, deps, "mount", "--s3", "s3://test-bucket/e2ee", "--sync-mode", "durable", "--poll-interval", "150ms", "--checkpoint-interval", "16", "--e2ee-key", base64.StdEncoding.EncodeToString(dek), "--cache-dir", t.TempDir(), "--json", "/mnt/e2ee")
	if !strings.Contains(e2eeOut, `"encryptionMode": "client_e2ee"`) {
		t.Fatalf("expected client_e2ee mode, got %s", e2eeOut)
	}
}

func TestCLIS3FilesBranchVersionsRevert(t *testing.T) {
	store := s3meta.NewMemoryStore()
	deps := s3TestDeps(t, store, nil)
	s3Args := []string{"--s3", "s3://test-bucket/demo", "--s3-endpoint", "http://127.0.0.1:9000", "--s3-region", "us-east-1"}

	localDir := t.TempDir()
	localV1 := filepath.Join(localDir, "v1.txt")
	localV2 := filepath.Join(localDir, "v2.txt")
	localFeat := filepath.Join(localDir, "feat.txt")
	if err := os.WriteFile(localV1, []byte("hello world"), 0o600); err != nil {
		t.Fatalf("write v1: %v", err)
	}
	if err := os.WriteFile(localV2, []byte("main update"), 0o600); err != nil {
		t.Fatalf("write v2: %v", err)
	}
	if err := os.WriteFile(localFeat, []byte("feat update"), 0o600); err != nil {
		t.Fatalf("write feat: %v", err)
	}

	args := func(prefix ...string) []string {
		return append(append([]string{}, prefix...), s3Args...)
	}

	mustRun(t, deps, args("files", "mkdir", "--parents", "/docs/sub")...)
	mustRun(t, deps, args("files", "put", "--mkdirs", localV1, "/docs/note.txt")...)

	lsOut := mustRun(t, deps, args("files", "ls", "/docs")...)
	if !strings.Contains(lsOut, "note.txt") || !strings.Contains(lsOut, "sub/") {
		t.Fatalf("unexpected files ls: %s", lsOut)
	}

	statOut := mustRun(t, deps, args("files", "stat", "--json", "/docs/note.txt")...)
	var statResp spaceapi.StatResponse
	if err := json.Unmarshal([]byte(statOut), &statResp); err != nil {
		t.Fatalf("decode stat: %v (%s)", err, statOut)
	}
	if statResp.Item.SizeBytes == nil || *statResp.Item.SizeBytes != 11 {
		t.Fatalf("unexpected stat size: %+v", statResp.Item)
	}

	if got := mustRun(t, deps, args("files", "get", "/docs/note.txt")...); got != "hello world" {
		t.Fatalf("files get = %q", got)
	}
	if got := mustRun(t, deps, args("files", "get", "--range", "6-10", "/docs/note.txt")...); got != "world" {
		t.Fatalf("files get --range = %q", got)
	}
	outFile := filepath.Join(localDir, "out.txt")
	mustRun(t, deps, args("files", "get", "-o", outFile, "/docs/note.txt")...)
	if data, err := os.ReadFile(outFile); err != nil || string(data) != "hello world" {
		t.Fatalf("files get -o: %q err=%v", data, err)
	}

	mustRun(t, deps, args("files", "mv", "/docs/note.txt", "/docs/renamed.txt")...)
	mustRun(t, deps, args("files", "sync")...)

	mustRun(t, deps, args("branch", "create", "feat-s3")...)
	branchesOut := mustRun(t, deps, args("branch", "list")...)
	if !strings.Contains(branchesOut, "main") || !strings.Contains(branchesOut, "feat-s3") {
		t.Fatalf("unexpected branch list: %s", branchesOut)
	}

	mustRun(t, deps, args("files", "put", "--branch", "feat-s3", "--overwrite", localFeat, "/docs/renamed.txt")...)
	mustRun(t, deps, args("files", "put", "--overwrite", localV2, "/docs/renamed.txt")...)

	conflictsOut := mustRun(t, deps, args("branch", "conflicts", "feat-s3", "--json")...)
	var conflictsResp spaceapi.BranchConflictsResponse
	if err := json.Unmarshal([]byte(conflictsOut), &conflictsResp); err != nil {
		t.Fatalf("decode conflicts: %v (%s)", err, conflictsOut)
	}
	if len(conflictsResp.Conflicts) != 1 || conflictsResp.CanLand {
		t.Fatalf("expected 1 conflict, got %+v", conflictsResp)
	}

	if _, err := runCLI(t, deps, args("branch", "land", "feat-s3", "--strategy", "fail")...); err == nil {
		t.Fatalf("expected branch land --strategy fail to fail on conflict")
	}

	mustRun(t, deps, args("branch", "land", "feat-s3", "--strategy", "source_wins")...)
	if got := mustRun(t, deps, args("files", "get", "/docs/renamed.txt")...); got != "feat update" {
		t.Fatalf("files get after land = %q, want %q", got, "feat update")
	}

	mustRun(t, deps, args("branch", "delete", "feat-s3")...)

	versOut := mustRun(t, deps, args("versions", "--json", "/docs/renamed.txt")...)
	var versResp spaceapi.ListVersionsResponse
	if err := json.Unmarshal([]byte(versOut), &versResp); err != nil {
		t.Fatalf("decode versions: %v (%s)", err, versOut)
	}
	if len(versResp.Versions) < 2 {
		t.Fatalf("expected >= 2 versions, got %+v", versResp.Versions)
	}

	mustRun(t, deps, args("revert", "--version", "1", "/docs/renamed.txt")...)
	if got := mustRun(t, deps, args("files", "get", "/docs/renamed.txt")...); got != "hello world" {
		t.Fatalf("files get after revert = %q, want %q", got, "hello world")
	}

	mustRun(t, deps, args("files", "rm", "--recursive", "/docs")...)
	lsRoot := mustRun(t, deps, args("files", "ls", "--json", "/")...)
	var rootResp struct {
		Items []spaceapi.FileSpaceItem `json:"items"`
	}
	if err := json.Unmarshal([]byte(lsRoot), &rootResp); err != nil {
		t.Fatalf("decode root ls: %v (%s)", err, lsRoot)
	}
	if len(rootResp.Items) != 0 {
		t.Fatalf("expected empty root after rm -r, got %+v", rootResp.Items)
	}
}
