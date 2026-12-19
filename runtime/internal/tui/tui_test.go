package tui

import (
	"bytes"
	"context"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"testing"

	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

type fakeAPI struct {
	token, spaceID string
	srv            *fakeServer
}

type fakeServer struct {
	drives       []spaceapi.FileSpaceWithAppConfig
	tree         map[string][]spaceapi.FileSpaceItem
	content      map[string]string
	keys         []spaceapi.ScopedAccessKey
	verified     []string
	createdSpace spaceapi.CreateFileSpaceRequest
	createdKey   spaceapi.CreateScopedKeyRequest
	revoked      []string
	treeSpaces   []string
	readRanges   []string
}

func (s *fakeServer) login() *spaceapi.LoginResponse {
	return &spaceapi.LoginResponse{
		User:         spaceapi.User{ID: "u1", Email: "a@b.co"},
		Teams:        []spaceapi.LoginTeam{{Team: spaceapi.Team{ID: "t1", Name: "Team"}, Workspace: spaceapi.Workspace{ID: "w1", Name: "Main"}}},
		SessionToken: "sess-1",
	}
}

func (f *fakeAPI) LoginCode(_ context.Context, email string) (*spaceapi.LoginCodeResponse, error) {
	return &spaceapi.LoginCodeResponse{Email: email, DevCode: "123456"}, nil
}

func (f *fakeAPI) LoginVerify(_ context.Context, email, code, deviceID string) (*spaceapi.LoginResponse, error) {
	if code != "123456" {
		return nil, errors.New("invalid code")
	}
	f.srv.verified = append(f.srv.verified, email+"|"+deviceID)
	return f.srv.login(), nil
}

func (f *fakeAPI) RestoreSession(context.Context, string) (*spaceapi.LoginResponse, error) {
	if f.token != "sess-1" {
		return nil, errors.New("unauthorized")
	}
	return f.srv.login(), nil
}

func (f *fakeAPI) KeyMe(context.Context) (*spaceapi.AccessKeyMe, error) {
	return &spaceapi.AccessKeyMe{ID: "k1", TeamID: "t1", WorkspaceID: "w1", FileSpaceID: "s1", Access: "write"}, nil
}

func (f *fakeAPI) TeamState(_ context.Context, teamID string) (*spaceapi.TeamState, error) {
	if f.token != "sess-1" || teamID != "t1" {
		return nil, errors.New("forbidden")
	}
	return &spaceapi.TeamState{Workspaces: []spaceapi.Workspace{{ID: "w1", TeamID: "t1", Name: "Main"}}, FileSpaces: f.srv.drives}, nil
}

func (f *fakeAPI) CreateFileSpace(_ context.Context, teamID, workspaceID string, req spaceapi.CreateFileSpaceRequest) (*spaceapi.CreateFileSpaceResponse, error) {
	f.srv.createdSpace = req
	fs := spaceapi.FileSpace{ID: "s-" + req.Name, TeamID: teamID, WorkspaceID: workspaceID, Name: req.Name, StorageClass: req.StorageClass}
	f.srv.drives = append(f.srv.drives, spaceapi.FileSpaceWithAppConfig{FileSpace: fs})
	return &spaceapi.CreateFileSpaceResponse{FileSpace: fs}, nil
}

func (f *fakeAPI) Tree(_ context.Context, path, _, _ string, _ int) (*spaceapi.TreeResponse, error) {
	f.srv.treeSpaces = append(f.srv.treeSpaces, f.spaceID)
	return &spaceapi.TreeResponse{Path: path, Items: f.srv.tree[path]}, nil
}

func (f *fakeAPI) ReadRange(_ context.Context, path, _ string, _, _ int64) ([]byte, int64, error) {
	f.srv.readRanges = append(f.srv.readRanges, path)
	data := f.srv.content[path]
	return []byte(data), int64(len(data)), nil
}

func (f *fakeAPI) ListBranches(context.Context) (*spaceapi.ListBranchesResponse, error) {
	return &spaceapi.ListBranchesResponse{Branches: []spaceapi.BranchSummary{{ID: "main"}}}, nil
}

func (f *fakeAPI) CreateBranch(_ context.Context, req spaceapi.CreateBranchRequest) (*spaceapi.BranchSummary, error) {
	return &spaceapi.BranchSummary{ID: req.Name}, nil
}

func (f *fakeAPI) BranchConflicts(context.Context, string, string) (*spaceapi.BranchConflictsResponse, error) {
	return &spaceapi.BranchConflictsResponse{}, nil
}

func (f *fakeAPI) LandBranch(context.Context, string, spaceapi.LandBranchRequest) (*spaceapi.LandBranchResult, error) {
	return &spaceapi.LandBranchResult{Landed: true}, nil
}

func (f *fakeAPI) ListScopedKeys(context.Context, string, string) (*spaceapi.ListScopedKeysResponse, error) {
	return &spaceapi.ListScopedKeysResponse{Keys: append([]spaceapi.ScopedAccessKey(nil), f.srv.keys...)}, nil
}

func (f *fakeAPI) CreateScopedKey(_ context.Context, req spaceapi.CreateScopedKeyRequest) (*spaceapi.ScopedAccessKey, error) {
	f.srv.createdKey = req
	key := spaceapi.ScopedAccessKey{ID: "key-" + req.Name, Name: req.Name, Access: req.Access, Secret: "sd_k_secret"}
	f.srv.keys = append(f.srv.keys, key)
	return &key, nil
}

func (f *fakeAPI) RevokeScopedKey(_ context.Context, keyID string) (*spaceapi.RevokeScopedKeyResponse, error) {
	f.srv.revoked = append(f.srv.revoked, keyID)
	var kept []spaceapi.ScopedAccessKey
	for _, k := range f.srv.keys {
		if k.ID != keyID {
			kept = append(kept, k)
		}
	}
	f.srv.keys = kept
	return &spaceapi.RevokeScopedKeyResponse{Revoked: true, ID: keyID, RevokedIDs: []string{keyID, keyID + "-child"}}, nil
}

type harness struct {
	t         *testing.T
	m         *Model
	srv       *fakeServer
	saved     []Credentials
	launched  [][]string
	launchEnv [][]string
	mounts    []mountctl.MountInfo
	unmounts  []string
	trims     []string
}

func newHarness(t *testing.T, creds Credentials) *harness {
	h := &harness{t: t, srv: &fakeServer{
		drives: []spaceapi.FileSpaceWithAppConfig{
			{FileSpace: spaceapi.FileSpace{ID: "s1", TeamID: "t1", WorkspaceID: "w1", Name: "design"}},
			{FileSpace: spaceapi.FileSpace{ID: "s2", TeamID: "t1", WorkspaceID: "w1", Name: "photos"}},
			{FileSpace: spaceapi.FileSpace{ID: "s3", TeamID: "t1", WorkspaceID: "w2", Name: "other-workspace"}},
		},
		tree: map[string][]spaceapi.FileSpaceItem{
			"/":     {{Name: "docs", Kind: "folder"}, {Name: "readme.txt", Kind: "file", SizeBytes: ptr(uint64(5))}, {Name: "empty.txt", Kind: "file", SizeBytes: ptr(uint64(0))}},
			"/docs": {{Name: "plan.md", Kind: "file", SizeBytes: ptr(uint64(4))}},
		},
		content: map[string]string{"/readme.txt": "hello", "/docs/plan.md": "plan"},
		keys:    []spaceapi.ScopedAccessKey{{ID: "k-old", Name: "old", Access: "read"}},
	}}
	h.mounts = []mountctl.MountInfo{{Mountpoint: "/mnt/design", Status: mountctl.StatusMounted, PendingBytes: 12}, {Mountpoint: "/mnt/photos", Status: mountctl.StatusMounted}}
	deps := Deps{
		NewClient: func(apiURL, token, teamID, workspaceID, spaceID string) (API, error) {
			if apiURL != "https://api.test" {
				return nil, errors.New("unexpected API URL " + apiURL)
			}
			return &fakeAPI{token: token, spaceID: spaceID, srv: h.srv}, nil
		},
		SaveCredentials: func(c Credentials) error { h.saved = append(h.saved, c); return nil },
		ListMounts: func(context.Context) ([]mountctl.MountInfo, error) {
			return append([]mountctl.MountInfo(nil), h.mounts...), nil
		},
		Unmount: func(_ context.Context, target string) (mountctl.UnmountResult, error) {
			h.unmounts = append(h.unmounts, target)
			var kept []mountctl.MountInfo
			for _, mt := range h.mounts {
				if mt.Mountpoint != target {
					kept = append(kept, mt)
				}
			}
			h.mounts = kept
			return mountctl.UnmountResult{Status: "unmounted", Mountpoint: target}, nil
		},
		Trim: func(_ context.Context, target string) (mountctl.TrimResult, error) {
			h.trims = append(h.trims, target)
			return mountctl.TrimResult{EvictedFiles: 3, FreedBytes: 300}, nil
		},
		Prefetch: func(context.Context, string) (posixfs.PrefetchStats, error) {
			return posixfs.PrefetchStats{Files: 2}, nil
		},
		LaunchMount: func(args, env []string) error {
			h.launched = append(h.launched, args)
			h.launchEnv = append(h.launchEnv, env)
			return nil
		},
		ParseExpires: func(s string) (int, error) {
			if s == "2h" {
				return 7200, nil
			}
			return 0, nil
		},
		MountRoot: "/mnt",
	}
	h.m = New(deps, creds)
	h.m.Start(context.Background())
	return h
}

func ptr[T any](v T) *T { return &v }

func (h *harness) keys(ks ...Key) {
	for _, k := range ks {
		h.m.Update(context.Background(), k)
	}
}

func (h *harness) typeText(s string) {
	for _, r := range s {
		h.keys(Key{Code: KeyRune, Rune: r})
	}
}

func (h *harness) press(r rune) { h.keys(Key{Code: KeyRune, Rune: r}) }

func (h *harness) enter() { h.keys(Key{Code: KeyEnter}) }

func (h *harness) expectView(v View) {
	h.t.Helper()
	if h.m.CurrentView() != v {
		h.t.Fatalf("view = %v, want %v\n%s", h.m.CurrentView(), v, h.m.View())
	}
}

func (h *harness) expectScreen(parts ...string) {
	h.t.Helper()
	screen := h.m.View()
	for _, p := range parts {
		if !strings.Contains(screen, p) {
			h.t.Fatalf("screen missing %q:\n%s", p, screen)
		}
	}
}

func signedIn(t *testing.T) *harness {
	h := newHarness(t, Credentials{API: "https://api.test", Token: "sess-1", DeviceID: "dev-1"})
	h.expectView(ViewDrives)
	return h
}

func TestLoginWithEmailCodeSavesCredentials(t *testing.T) {
	h := newHarness(t, Credentials{API: "https://api.test", DeviceID: "dev-1"})
	h.expectView(ViewLogin)
	h.expectScreen("sign in with email", "access key")
	h.enter()
	h.expectScreen("API URL: https://api.test", "Email:")
	h.enter()
	h.typeText("a@b.co")
	h.enter()
	h.expectScreen("Enter the 6-digit code sent to a@b.co", "dev code 123456")
	h.typeText("12345")
	h.enter()
	h.expectScreen("Error: the code must be 6 digits")
	h.typeText("6")
	h.enter()
	h.expectView(ViewDrives)
	if len(h.saved) != 1 || h.saved[0] != (Credentials{API: "https://api.test", Token: "sess-1", DeviceID: "dev-1"}) {
		t.Fatalf("saved credentials = %+v", h.saved)
	}
	if len(h.srv.verified) != 1 || h.srv.verified[0] != "a@b.co|dev-1" {
		t.Fatalf("verify calls = %v", h.srv.verified)
	}
	h.expectScreen("Signed in as a@b.co", "design", "photos", "workspace Main")
	if strings.Contains(h.m.View(), "other-workspace") {
		t.Fatal("drives from another workspace are listed")
	}
}

func TestAccessKeyLogin(t *testing.T) {
	h := newHarness(t, Credentials{DeviceID: "dev-1"})
	h.press('k')
	h.typeText("https://api.test")
	h.enter()
	h.typeText("sd_k_abc")
	h.expectScreen("Access key: ********")
	h.enter()
	h.expectView(ViewDrives)
	if len(h.saved) != 1 || h.saved[0].Token != "sd_k_abc" || h.saved[0].KeyID != "k1" {
		t.Fatalf("saved credentials = %+v", h.saved)
	}
	h.expectScreen("s1")
}

func TestDrivesFilterMountAndCreate(t *testing.T) {
	h := signedIn(t)
	h.press('/')
	h.typeText("pho")
	h.enter()
	h.expectScreen("Filter: pho", "photos")
	if strings.Contains(h.m.View(), "design") {
		t.Fatal("filter did not hide design")
	}
	photosMP := filepath.Join("/mnt", "photos")
	photroMP := filepath.Join("/mnt", "photro")
	h.enter()
	h.expectScreen("Mount photos read-write", "Mountpoint: "+photosMP)
	h.enter()
	if len(h.launched) != 1 || strings.Join(h.launched[0], " ") != "--no-tui mount --team t1 --workspace w1 --space s2 "+photosMP {
		t.Fatalf("launched = %v", h.launched)
	}
	if strings.Join(h.launchEnv[0], " ") != "SUPADRIVE_API_URL=https://api.test SUPADRIVE_KEY=sess-1" {
		t.Fatalf("launch env = %v", h.launchEnv[0])
	}
	h.press('M')
	h.keys(Key{Code: KeyBackspace}, Key{Code: KeyBackspace})
	h.typeText("ro")
	h.enter()
	if got := strings.Join(h.launched[1], " "); got != "--no-tui mount --team t1 --workspace w1 --space s2 --read-only "+photroMP {
		t.Fatalf("read-only launch = %v", got)
	}
	h.press('/')
	h.keys(Key{Code: KeyEsc})
	h.expectScreen("design", "photos")

	h.press('n')
	h.typeText("archive")
	h.enter()
	h.enter()
	h.typeText("us-east-1")
	h.enter()
	h.enter()
	if h.srv.createdSpace != (spaceapi.CreateFileSpaceRequest{Name: "archive", DeviceID: "dev-1", StorageClass: "multi-zone", Region: "us-east-1", EncryptionMode: "none"}) {
		t.Fatalf("create request = %+v", h.srv.createdSpace)
	}
	h.expectScreen("Created drive archive", "archive")
}

func TestMountsUnmountAndTrim(t *testing.T) {
	h := signedIn(t)
	h.press('m')
	h.expectView(ViewMounts)
	h.expectScreen("/mnt/design", "/mnt/photos", "pending 12 B")
	h.press('j')
	h.press('t')
	if len(h.trims) != 1 || h.trims[0] != "/mnt/photos" {
		t.Fatalf("trims = %v", h.trims)
	}
	h.expectScreen("Trimmed /mnt/photos: 3 files, 300 bytes freed")
	h.press('u')
	if len(h.unmounts) != 1 || h.unmounts[0] != "/mnt/photos" {
		t.Fatalf("unmounts = %v", h.unmounts)
	}
	h.expectScreen("Unmount /mnt/photos: unmounted")
	if strings.Contains(h.m.View(), "> /mnt/photos") || !strings.Contains(h.m.View(), "> /mnt/design") {
		t.Fatalf("mount list not refreshed:\n%s", h.m.View())
	}
}

func TestFileBrowserNavigation(t *testing.T) {
	h := signedIn(t)
	h.press('F')
	h.expectView(ViewFiles)
	h.expectScreen("design:/", "docs/", "readme.txt")
	h.enter()
	h.expectScreen("design:/docs", "plan.md")
	h.enter()
	h.expectScreen("/docs/plan.md", "plan")
	h.keys(Key{Code: KeyBackspace})
	h.expectScreen("design:/docs")
	h.keys(Key{Code: KeyBackspace})
	h.expectScreen("design:/", "readme.txt")
	h.keys(Key{Code: KeyDown}, Key{Code: KeyEnter})
	h.expectScreen("/readme.txt", "hello")
	h.keys(Key{Code: KeyBackspace}, Key{Code: KeyDown}, Key{Code: KeyEnter})
	h.expectScreen("/empty.txt", "Backspace close preview")
	for _, p := range h.srv.readRanges {
		if p == "/empty.txt" {
			t.Fatal("ReadRange called for 0-byte file")
		}
	}
	for _, s := range h.srv.treeSpaces {
		if s != "s1" {
			t.Fatalf("tree used space %q", s)
		}
	}
}

func TestKeysCreateAndRevoke(t *testing.T) {
	h := signedIn(t)
	h.press('K')
	h.expectView(ViewKeys)
	h.expectScreen("old")
	h.press('c')
	h.typeText("ci")
	h.enter()
	h.keys(Key{Code: KeyBackspace}, Key{Code: KeyBackspace}, Key{Code: KeyBackspace}, Key{Code: KeyBackspace})
	h.typeText("write")
	h.enter()
	h.typeText("2h")
	h.enter()
	req := h.srv.createdKey
	if req.Name != "ci" || req.Access != "write" || req.FileSpaceID != "s1" || req.TeamID != "t1" || req.WorkspaceID != "w1" || req.ExpiresInSeconds == nil || *req.ExpiresInSeconds != 7200 {
		t.Fatalf("create key request = %+v", req)
	}
	h.expectScreen("Created write key ci", "sd_k_secret", "ci")
	h.press('x')
	if len(h.srv.revoked) != 1 || h.srv.revoked[0] != "k-old" {
		t.Fatalf("revoked = %v", h.srv.revoked)
	}
	h.expectScreen("Revoked 2 key(s): k-old, k-old-child")
	if strings.Contains(h.m.View(), "old ") {
		t.Fatalf("revoked key still listed:\n%s", h.m.View())
	}
}

func TestHelpOverlayAndQuit(t *testing.T) {
	h := signedIn(t)
	h.press('?')
	h.expectScreen("Press any key to close help", "quit (mounts keep running)")
	h.press('q')
	if h.m.Quit() {
		t.Fatal("q while help is open should close help")
	}
	if strings.Contains(h.m.View(), "Press any key to close help") {
		t.Fatal("help did not close")
	}
	h.press('q')
	if !h.m.Quit() {
		t.Fatal("q did not quit")
	}
	h2 := signedIn(t)
	h2.press('n')
	h2.keys(Key{Code: KeyCtrlC})
	if !h2.m.Quit() {
		t.Fatal("Ctrl+C did not quit from a form")
	}
	if len(h2.unmounts) != 0 {
		t.Fatal("quit must leave mounts running")
	}
}

func TestRunRendersAndQuits(t *testing.T) {
	h := signedIn(t)
	var out bytes.Buffer
	if err := Run(context.Background(), strings.NewReader("?xq"), &out, h.m); err != nil {
		t.Fatal(err)
	}
	if !h.m.Quit() {
		t.Fatal("Run did not process q")
	}
	if !strings.Contains(out.String(), "workspace Main\r\n") || !strings.HasSuffix(out.String(), "\x1b[?25h\x1b[?1049l") {
		t.Fatalf("unexpected output %q", out.String())
	}
	if err := Run(context.Background(), strings.NewReader(""), io.Discard, signedIn(t).m); err != nil {
		t.Fatalf("EOF should end Run cleanly: %v", err)
	}
}

func TestParseKeys(t *testing.T) {
	got := ParseKeys([]byte("a\x1b[A\x1b[B\r\x7f\t\x03\x1bé"))
	want := []Key{{KeyRune, 'a'}, {Code: KeyUp}, {Code: KeyDown}, {Code: KeyEnter}, {Code: KeyBackspace}, {Code: KeyTab}, {Code: KeyCtrlC}, {Code: KeyEsc}, {KeyRune, 'é'}}
	if len(got) != len(want) {
		t.Fatalf("ParseKeys = %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("key %d = %v, want %v", i, got[i], want[i])
		}
	}
}
