package hostproxy

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

type memEntry struct {
	id      string
	kind    string
	target  string
	data    []byte
	mode    uint32
	version int
}

type memBackend struct {
	spaceapi.Backend
	mu      sync.Mutex
	rev     int64
	next    int
	entries map[string]*memEntry
}

func newMemBackend() *memBackend {
	return &memBackend{entries: make(map[string]*memEntry)}
}

func memPath(p string) string {
	return path.Clean("/" + p)
}

func (m *memBackend) itemLocked(p string, e *memEntry) spaceapi.FileSpaceItem {
	size := uint64(len(e.data))
	if e.kind == "symlink" {
		size = uint64(len(e.target))
	}
	mode := e.mode
	it := spaceapi.FileSpaceItem{ID: e.id, FileSpaceID: "s-host", Kind: e.kind, Name: path.Base(p), Mode: &mode, LinkTarget: e.target,
		Version: e.version, SizeBytes: &size, ModifiedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	if e.kind == "file" {
		it.ObjectKey = "obj/" + e.id
		it.ObjectETag = fmt.Sprintf("v%d", e.version)
	}
	return it
}

func (m *memBackend) putLocked(p, kind string, data []byte, mode uint32, target string) *memEntry {
	m.rev++
	if e, ok := m.entries[p]; ok && e.kind == kind {
		e.data, e.target, e.mode = append([]byte(nil), data...), target, mode
		e.version++
		return e
	}
	m.next++
	e := &memEntry{id: fmt.Sprintf("m-%d", m.next), kind: kind, data: append([]byte(nil), data...), mode: mode, target: target, version: 1}
	m.entries[p] = e
	return e
}

func (m *memBackend) Tree(_ context.Context, p, _, _ string, _ int) (*spaceapi.TreeResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	dir := memPath(p)
	resp := &spaceapi.TreeResponse{Revision: m.rev, Path: dir}
	keys := make([]string, 0, len(m.entries))
	for k := range m.entries {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if path.Dir(k) == dir && k != "/" {
			resp.Items = append(resp.Items, m.itemLocked(k, m.entries[k]))
		}
	}
	return resp, nil
}

func (m *memBackend) Stat(_ context.Context, p, _ string) (*spaceapi.StatResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.entries[memPath(p)]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	return &spaceapi.StatResponse{Revision: m.rev, Path: p, Item: m.itemLocked(memPath(p), e)}, nil
}

func (m *memBackend) ContentURL(_ context.Context, p, _ string) (*spaceapi.ContentURLResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.entries[memPath(p)]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	return &spaceapi.ContentURLResponse{RawBytes: append([]byte(nil), e.data...), Item: m.itemLocked(memPath(p), e)}, nil
}

func perm(m *uint32, def uint32) uint32 {
	if m == nil {
		return def
	}
	return *m & 0o7777
}

func (m *memBackend) Batch(_ context.Context, _ string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	resp := &spaceapi.BatchResponse{}
	for _, op := range ops {
		var touched string
		switch op.Op {
		case "mkdir":
			touched = memPath(op.Path)
			if _, ok := m.entries[touched]; !ok {
				m.putLocked(touched, "folder", nil, perm(op.Mode, 0o755), "")
			}
		case "symlink":
			touched = memPath(op.Path)
			m.putLocked(touched, "symlink", nil, 0o777, op.Target)
		case "put_inline":
			touched = memPath(op.Path)
			data, _ := base64.StdEncoding.DecodeString(*op.ContentBase64)
			m.putLocked(touched, "file", data, perm(op.Mode, 0o644), "")
		case "chmod":
			touched = memPath(op.Path)
			if e, ok := m.entries[touched]; ok {
				e.mode = perm(op.Mode, e.mode)
				m.rev++
			}
		case "rename":
			from, to := memPath(op.FromPath), memPath(op.ToPath)
			for k, e := range m.entries {
				if k == from || strings.HasPrefix(k, from+"/") {
					delete(m.entries, k)
					m.entries[to+strings.TrimPrefix(k, from)] = e
				}
			}
			m.rev++
			touched = to
		case "delete":
			p := memPath(op.Path)
			for k := range m.entries {
				if k == p || strings.HasPrefix(k, p+"/") {
					delete(m.entries, k)
				}
			}
			m.rev++
		default:
			return nil, &spaceapi.APIError{StatusCode: 400}
		}
		res := spaceapi.BatchOpResult{Op: op.Op, Status: "committed", Revision: m.rev}
		if e, ok := m.entries[touched]; ok {
			it := m.itemLocked(touched, e)
			res.Item = &it
		}
		resp.Results = append(resp.Results, res)
	}
	resp.Revision = m.rev
	return resp, nil
}

func (m *memBackend) Changes(context.Context, string, string, string, int64, int) (*spaceapi.ChangesResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return &spaceapi.ChangesResponse{Revision: m.rev}, nil
}

type fixture struct {
	host   *posixfs.Engine
	mem    *memBackend
	tokens *TokenManager
	server *Server
	ts     *httptest.Server
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	mem := newMemBackend()
	host, err := posixfs.New(posixfs.Options{Backend: mem, CacheDir: t.TempDir(), CaseSensitive: true, FileSpaceID: "s-host",
		FlushInterval: -1, PollInterval: -1, InlineMaxBytes: 8 << 20})
	if err != nil {
		t.Fatalf("host engine: %v", err)
	}
	tokens := NewTokenManager()
	srv := New(Options{Engine: host, Tokens: tokens, FileSpaceID: "s-host", CaseSensitive: true})
	ts := httptest.NewServer(srv)
	t.Cleanup(func() {
		ts.Close()
		_ = srv.Close()
		_ = host.Close()
	})
	return &fixture{host: host, mem: mem, tokens: tokens, server: srv, ts: ts}
}

func (f *fixture) token(t *testing.T, name string, readOnly bool, ttl time.Duration) CreatedToken {
	t.Helper()
	tok, err := f.tokens.Create(name, readOnly, ttl)
	if err != nil {
		t.Fatalf("Create token: %v", err)
	}
	return tok
}

func (f *fixture) client(t *testing.T, secret string) *spaceapi.Client {
	t.Helper()
	c, err := spaceapi.New(spaceapi.Config{BaseURL: f.ts.URL, Token: secret})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func remoteEngine(t *testing.T, c *spaceapi.Client) (*posixfs.Engine, *spaceapi.AccessKeyMe) {
	t.Helper()
	me, err := c.KeyMe(context.Background())
	if err != nil {
		t.Fatalf("KeyMe: %v", err)
	}
	eng, err := posixfs.New(posixfs.Options{Backend: c, CacheDir: t.TempDir(), CaseSensitive: me.CaseSensitive, TeamID: me.TeamID,
		WorkspaceID: me.WorkspaceID, FileSpaceID: me.FileSpaceID, FlushInterval: -1, PollInterval: -1})
	if err != nil {
		t.Fatalf("remote engine: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	return eng, me
}

func writeVia(t *testing.T, eng *posixfs.Engine, dir uint64, name string, data []byte) {
	t.Helper()
	ctx := context.Background()
	_, fh, err := eng.Create(ctx, dir, name, uint32(syscall.O_RDWR|syscall.O_CREAT), 0o644)
	if err != nil {
		t.Fatalf("Create %s: %v", name, err)
	}
	if _, err := eng.Write(ctx, fh, data, 0); err != nil {
		t.Fatalf("Write %s: %v", name, err)
	}
	if err := eng.Release(ctx, fh); err != nil {
		t.Fatalf("Release %s: %v", name, err)
	}
}

func readVia(t *testing.T, eng *posixfs.Engine, p string) []byte {
	t.Helper()
	data, _, err := eng.ReadFileAt(context.Background(), p, 0, -1)
	if err != nil {
		t.Fatalf("read %s: %v", p, err)
	}
	return data
}

func authed(method, rawURL, secret string, body io.Reader) *http.Request {
	req, _ := http.NewRequest(method, rawURL, body)
	req.Header.Set("Authorization", "Bearer "+secret)
	return req
}

func TestRemoteEngineMountsThroughHost(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	rw := f.token(t, "laptop", false, time.Hour)
	client := f.client(t, rw.Secret)
	remote, me := remoteEngine(t, client)
	if me.Access != "write" || me.FileSpaceID != "s-host" || me.Storage != (spaceapi.AccessKeyStorage{}) {
		t.Fatalf("unexpected KeyMe: %+v", me)
	}

	small := []byte("hello from remote")
	big := bytes.Repeat([]byte("0123456789abcdef"), 300*1024/16)
	writeVia(t, remote, posixfs.RootIno, "notes.txt", small)
	dir, err := remote.Mkdir(ctx, posixfs.RootIno, "big", 0o755)
	if err != nil {
		t.Fatalf("remote Mkdir: %v", err)
	}
	writeVia(t, remote, dir.Ino, "blob.bin", big)
	if err := remote.FlushAll(ctx); err != nil {
		t.Fatalf("remote FlushAll: %v", err)
	}
	if got := readVia(t, f.host, "/notes.txt"); !bytes.Equal(got, small) {
		t.Fatalf("host notes = %q", got)
	}
	if got := readVia(t, f.host, "/big/blob.bin"); !bytes.Equal(got, big) {
		t.Fatalf("host blob mismatch: %d bytes", len(got))
	}
	if err := f.host.FlushAll(ctx); err != nil {
		t.Fatalf("host FlushAll: %v", err)
	}
	if e := f.mem.entries["/big/blob.bin"]; e == nil || !bytes.Equal(e.data, big) {
		t.Fatalf("upstream did not receive blob")
	}

	if _, _, err := f.host.WriteFile(ctx, "/from-host.txt", []byte("host data"), posixfs.WriteOptions{Overwrite: true}); err != nil {
		t.Fatalf("host WriteFile: %v", err)
	}
	if _, _, err := f.host.WriteFile(ctx, "/notes.txt", []byte("edited on host"), posixfs.WriteOptions{Overwrite: true}); err != nil {
		t.Fatalf("host overwrite: %v", err)
	}
	if err := f.host.FlushAll(ctx); err != nil {
		t.Fatalf("host FlushAll: %v", err)
	}
	if err := remote.PollChanges(ctx); err != nil {
		t.Fatalf("remote PollChanges: %v", err)
	}
	if got := readVia(t, remote, "/from-host.txt"); string(got) != "host data" {
		t.Fatalf("remote read host file = %q", got)
	}
	if got := readVia(t, remote, "/notes.txt"); string(got) != "edited on host" {
		t.Fatalf("remote read edited notes = %q", got)
	}

	resp, err := http.DefaultClient.Do(func() *http.Request {
		r := authed(http.MethodGet, f.ts.URL+"/v1/files/content?path=/from-host.txt", rw.Secret, nil)
		r.Header.Set("Range", "bytes=5-8")
		return r
	}())
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent || string(body) != "data" || resp.Header.Get("Content-Range") != "bytes 5-8/9" {
		t.Fatalf("range GET = %d %q %q", resp.StatusCode, body, resp.Header.Get("Content-Range"))
	}
	data, total, err := client.ReadRange(ctx, "/from-host.txt", "", 0, 3)
	if err != nil || string(data) != "host" || total != 9 {
		t.Fatalf("ReadRange = %q %d %v", data, total, err)
	}
	if _, _, err := client.ReadRange(ctx, "/from-host.txt", "", 50, 60); !isStatus(err, http.StatusRequestedRangeNotSatisfiable) {
		t.Fatalf("unsatisfiable range err = %v", err)
	}

	no := false
	if _, err := client.WriteContent(ctx, "/notes.txt", "", strings.NewReader("x"), spaceapi.WriteContentOptions{Overwrite: &no}); !isStatus(err, http.StatusConflict) {
		t.Fatalf("overwrite=false err = %v", err)
	}
	if res, err := client.WriteContent(ctx, "/deep/new.txt", "", strings.NewReader("abc"), spaceapi.WriteContentOptions{Mkdirs: true}); err != nil || res.Item.Name != "new.txt" {
		t.Fatalf("WriteContent mkdirs: %+v %v", res, err)
	}
	off := int64(3)
	if _, err := client.WriteContent(ctx, "/deep/new.txt", "", strings.NewReader("def"), spaceapi.WriteContentOptions{Offset: &off}); err != nil {
		t.Fatalf("WriteContent offset: %v", err)
	}
	if got := readVia(t, f.host, "/deep/new.txt"); string(got) != "abcdef" {
		t.Fatalf("offset write = %q", got)
	}
	stats, err := client.StatMany(ctx, []string{"/deep/new.txt", "/missing"}, "")
	if err != nil || stats.Results[0].Status != 200 || stats.Results[1].Status != 404 {
		t.Fatalf("StatMany: %+v %v", stats, err)
	}
	if res, err := client.Sync(ctx, ""); err != nil || !res.Synced {
		t.Fatalf("Sync: %+v %v", res, err)
	}
	if _, err := client.Delete(ctx, "/deep", "", true); err != nil {
		t.Fatalf("Delete recursive: %v", err)
	}
	if _, err := f.host.ResolvePath(ctx, "/deep"); !errors.Is(err, syscall.ENOENT) {
		t.Fatalf("deep should be removed, err = %v", err)
	}
}

func isStatus(err error, status int) bool {
	var apiErr *spaceapi.APIError
	return errors.As(err, &apiErr) && apiErr.StatusCode == status
}

func TestTokenScopesAndSignedURLs(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	rw := f.token(t, "writer", false, 0)
	ro := f.token(t, "viewer", true, 0)
	if _, _, err := f.host.WriteFile(ctx, "/a.txt", []byte("alpha"), posixfs.WriteOptions{Overwrite: true}); err != nil {
		t.Fatal(err)
	}

	roClient := f.client(t, ro.Secret)
	if _, err := roClient.WriteContent(ctx, "/b.txt", "", strings.NewReader("x"), spaceapi.WriteContentOptions{}); !isStatus(err, http.StatusForbidden) {
		t.Fatalf("read-only PUT err = %v", err)
	}
	roEngine, me := remoteEngine(t, roClient)
	if me.Access != "read" {
		t.Fatalf("read-only access = %q", me.Access)
	}
	if got := readVia(t, roEngine, "/a.txt"); string(got) != "alpha" {
		t.Fatalf("read-only read = %q", got)
	}
	writeVia(t, roEngine, posixfs.RootIno, "blocked.txt", []byte("nope"))
	if err := roEngine.FlushAll(ctx); err == nil {
		t.Fatalf("read-only flush should fail")
	}
	if _, err := f.host.ResolvePath(ctx, "/blocked.txt"); !errors.Is(err, syscall.ENOENT) {
		t.Fatalf("blocked write reached host: %v", err)
	}

	revoked := f.token(t, "gone", false, 0)
	if err := f.tokens.Revoke(revoked.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.client(t, revoked.Secret).KeyMe(ctx); !isStatus(err, http.StatusUnauthorized) {
		t.Fatalf("revoked token err = %v", err)
	}
	if err := f.tokens.Revoke("ht_missing"); !errors.Is(err, ErrTokenNotFound) {
		t.Fatalf("revoke missing err = %v", err)
	}
	expired := f.token(t, "short", false, time.Millisecond)
	time.Sleep(5 * time.Millisecond)
	if _, err := f.client(t, expired.Secret).KeyMe(ctx); !isStatus(err, http.StatusUnauthorized) {
		t.Fatalf("expired token err = %v", err)
	}
	if _, err := f.client(t, "").KeyMe(ctx); !isStatus(err, http.StatusUnauthorized) {
		t.Fatalf("missing token err = %v", err)
	}
	if _, err := f.client(t, tokenPrefix+"bogus").KeyMe(ctx); !isStatus(err, http.StatusUnauthorized) {
		t.Fatalf("bogus token err = %v", err)
	}

	listed, _ := json.Marshal(f.tokens.List())
	for _, secret := range []string{rw.Secret, ro.Secret, revoked.Secret, expired.Secret} {
		if bytes.Contains(listed, []byte(secret)) {
			t.Fatalf("List exposed a token secret")
		}
	}
	if list := f.tokens.List(); len(list) != 4 || list[0].ID != rw.ID || !list[2].Revoked {
		t.Fatalf("List = %+v", list)
	}

	rwClient := f.client(t, rw.Secret)
	res, err := rwClient.ContentURL(ctx, "/a.txt", "")
	if err != nil || res.URL == "" || res.Item.ObjectKey == "" {
		t.Fatalf("ContentURL = %+v %v", res, err)
	}
	if got, err := rwClient.FetchContent(ctx, res.URL, 1, 3); err != nil || string(got) != "lph" {
		t.Fatalf("signed ranged fetch = %q %v", got, err)
	}
	u, _ := url.Parse(res.URL)
	q := u.Query()
	q.Set("sig", strings.Repeat("0", 64))
	u.RawQuery = q.Encode()
	if _, err := rwClient.FetchContent(ctx, u.String(), 0, 0); !isStatus(err, http.StatusForbidden) {
		t.Fatalf("tampered signature err = %v", err)
	}
	q = u.Query()
	q.Set("path", "/other.txt")
	u.RawQuery = q.Encode()
	if _, err := rwClient.FetchContent(ctx, u.String(), 0, 0); !isStatus(err, http.StatusForbidden) {
		t.Fatalf("tampered path err = %v", err)
	}
	if err := f.tokens.Revoke(rw.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := rwClient.FetchContent(ctx, res.URL, 0, 0); !isStatus(err, http.StatusForbidden) {
		t.Fatalf("signed URL after revoke err = %v", err)
	}
}

func TestEventsLocksAndChanges(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	tok := f.token(t, "watcher", false, 0)
	client := f.client(t, tok.Secret)

	changes, err := client.Changes(ctx, "host", "host", "s-host", -1, 100)
	if err != nil || !changes.SnapshotRequired {
		t.Fatalf("Changes = %+v %v", changes, err)
	}
	if again, err := client.Changes(ctx, "host", "host", "s-host", changes.Revision, 100); err != nil || again.SnapshotRequired {
		t.Fatalf("Changes at head = %+v %v", again, err)
	}

	sseCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	revs := make(chan int64, 8)
	revokedCh := make(chan spaceapi.KeyRevokedEvent, 1)
	done := make(chan error, 1)
	go func() {
		done <- client.SubscribeEventsWithHandlers(sseCtx, 0, "", spaceapi.EventHandlers{
			OnRevision:   func(rev int64) { revs <- rev },
			OnKeyRevoked: func(ev spaceapi.KeyRevokedEvent) { revokedCh <- ev },
		})
	}()
	if _, err := client.WriteContent(ctx, "/e.txt", "", strings.NewReader("e"), spaceapi.WriteContentOptions{}); err != nil {
		t.Fatal(err)
	}
	select {
	case rev := <-revs:
		if rev <= 0 {
			t.Fatalf("revision event = %d", rev)
		}
	case <-sseCtx.Done():
		t.Fatal("no revision event")
	}
	if err := f.tokens.Revoke(tok.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case ev := <-revokedCh:
		if len(ev.KeyIDs) != 1 || ev.KeyIDs[0] != tok.ID || ev.FileSpaceID != "s-host" {
			t.Fatalf("key_revoked event = %+v", ev)
		}
	case <-sseCtx.Done():
		t.Fatal("no key_revoked event")
	}
	<-done

	lockTok := f.token(t, "locker", false, 0)
	lc := f.client(t, lockTok.Secret)
	req := spaceapi.AcquireFileLockRequest{Path: "/e.txt", OwnerID: "a", LockType: "write", RangeStart: 0, RangeEnd: -1, TTLSeconds: 30}
	if lock, _, err := lc.AcquireLock(ctx, req); err != nil || lock == nil || lock.OwnerID != "a" {
		t.Fatalf("AcquireLock a = %+v %v", lock, err)
	}
	req.OwnerID = "b"
	if _, conflict, err := lc.AcquireLock(ctx, req); !errors.Is(err, spaceapi.ErrFileLocked) || conflict == nil || conflict.OwnerID != "a" {
		t.Fatalf("conflicting lock = %+v %v", conflict, err)
	}
	if locks, err := lc.ListLocks(ctx, "/e.txt", ""); err != nil || len(locks) != 1 {
		t.Fatalf("ListLocks = %+v %v", locks, err)
	}
	if released, err := lc.ReleaseLock(ctx, spaceapi.ReleaseFileLockRequest{Path: "/e.txt", OwnerID: "a"}); err != nil || !released {
		t.Fatalf("ReleaseLock = %v %v", released, err)
	}
	if _, _, err := lc.AcquireLock(ctx, req); err != nil {
		t.Fatalf("AcquireLock b after release: %v", err)
	}
}

func TestTokenFileRoundTrip(t *testing.T) {
	m := NewTokenManager()
	created, err := m.Create("", true, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(created.Secret, tokenPrefix) || !strings.HasPrefix(created.ID, "ht_") || created.Name != created.ID {
		t.Fatalf("created = %+v", created.Token)
	}
	if tok, err := m.Authenticate(created.Secret); err != nil || tok.ID != created.ID {
		t.Fatalf("Authenticate = %+v %v", tok, err)
	}
	p := filepath.Join(t.TempDir(), "nested", "host.json")
	tf := TokenFile{URL: "http://127.0.0.1:7420", Token: created.Secret, ID: created.ID, ReadOnly: true, ExpiresAt: created.ExpiresAt}
	if err := WriteTokenFile(p, tf); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(p)
	if err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Fatalf("token file mode = %v %v", info.Mode(), err)
	}
	got, err := ReadTokenFile(p)
	if err != nil || got.Token != tf.Token || got.URL != tf.URL || !got.ReadOnly || got.ExpiresAt == nil {
		t.Fatalf("ReadTokenFile = %+v %v", got, err)
	}
	if err := os.WriteFile(p, []byte(`{"url":""}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadTokenFile(p); err == nil {
		t.Fatalf("expected incomplete token file error")
	}
}

func TestStartServesOnListener(t *testing.T) {
	mem := newMemBackend()
	host, err := posixfs.New(posixfs.Options{Backend: mem, CaseSensitive: true, FlushInterval: -1, PollInterval: -1})
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()
	tokens := NewTokenManager()
	tok, _ := tokens.Create("cli", false, 0)
	srv := New(Options{Engine: host, Tokens: tokens})
	base, err := srv.Start("127.0.0.1:0")
	if err != nil || base != srv.URL() || !strings.HasPrefix(base, "http://127.0.0.1:") {
		t.Fatalf("Start = %q %v", base, err)
	}
	defer srv.Close()
	resp, err := http.DefaultClient.Do(authed(http.MethodGet, base+"/v1/files/tree?path=/", tok.Secret, nil))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tree status = %d", resp.StatusCode)
	}
	resp, err = http.Get(base + "/v1/files/encryption/key")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("encryption key status = %d", resp.StatusCode)
	}
}
