package tui

import (
	"context"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

type View int

const (
	ViewLogin View = iota
	ViewDrives
	ViewWorkspaces
	ViewBranches
	ViewMounts
	ViewFiles
	ViewKeys
)

type KeyCode int

const (
	KeyRune KeyCode = iota
	KeyEnter
	KeyBackspace
	KeyEsc
	KeyUp
	KeyDown
	KeyTab
	KeyCtrlC
)

type Key struct {
	Code KeyCode
	Rune rune
}

type Credentials struct {
	API      string
	Token    string
	KeyID    string
	DeviceID string
}

type API interface {
	LoginCode(ctx context.Context, email string) (*spaceapi.LoginCodeResponse, error)
	LoginVerify(ctx context.Context, email, code, deviceID string) (*spaceapi.LoginResponse, error)
	RestoreSession(ctx context.Context, deviceID string) (*spaceapi.LoginResponse, error)
	KeyMe(ctx context.Context) (*spaceapi.AccessKeyMe, error)
	TeamState(ctx context.Context, teamID string) (*spaceapi.TeamState, error)
	CreateFileSpace(ctx context.Context, teamID, workspaceID string, req spaceapi.CreateFileSpaceRequest) (*spaceapi.CreateFileSpaceResponse, error)
	Tree(ctx context.Context, path, branch, cursor string, limit int) (*spaceapi.TreeResponse, error)
	ReadRange(ctx context.Context, path, branch string, start, end int64) ([]byte, int64, error)
	ListBranches(ctx context.Context) (*spaceapi.ListBranchesResponse, error)
	CreateBranch(ctx context.Context, req spaceapi.CreateBranchRequest) (*spaceapi.BranchSummary, error)
	BranchConflicts(ctx context.Context, branchID, targetBranch string) (*spaceapi.BranchConflictsResponse, error)
	LandBranch(ctx context.Context, branchID string, req spaceapi.LandBranchRequest) (*spaceapi.LandBranchResult, error)
	ListScopedKeys(ctx context.Context, teamID, workspaceID string) (*spaceapi.ListScopedKeysResponse, error)
	CreateScopedKey(ctx context.Context, req spaceapi.CreateScopedKeyRequest) (*spaceapi.ScopedAccessKey, error)
	RevokeScopedKey(ctx context.Context, keyID string) (*spaceapi.RevokeScopedKeyResponse, error)
}

type Deps struct {
	NewClient       func(apiURL, token, teamID, workspaceID, fileSpaceID string) (API, error)
	SaveCredentials func(Credentials) error
	ListMounts      func(context.Context) ([]mountctl.MountInfo, error)
	Unmount         func(ctx context.Context, target string) (mountctl.UnmountResult, error)
	Trim            func(ctx context.Context, target string) (mountctl.TrimResult, error)
	Prefetch        func(ctx context.Context, target string) (posixfs.PrefetchStats, error)
	LaunchMount     func(args, env []string) error
	ParseExpires    func(string) (int, error)
	MountRoot       string
}

const previewLimit = 64 << 10

var sixDigits = regexp.MustCompile(`^\d{6}$`)

type field struct {
	label  string
	value  string
	secret bool
}

type form struct {
	title  string
	fields []field
	focus  int
	submit func(ctx context.Context, values []string) error
}

type workspaceEntry struct {
	teamID, teamName, workspaceID, workspaceName string
}

type Model struct {
	deps      Deps
	creds     Credentials
	view      View
	form      *form
	help      bool
	quit      bool
	status    string
	err       string
	cursor    int
	filter    string
	filtering bool

	accessKey   bool
	teams       []spaceapi.LoginTeam
	teamID      string
	workspaceID string
	workspaces  []workspaceEntry
	drives      []spaceapi.FileSpace
	drive       *spaceapi.FileSpace
	mounts      []mountctl.MountInfo
	filesPath   string
	files       []spaceapi.FileSpaceItem
	preview     string
	previewName string
	keys        []spaceapi.ScopedAccessKey
	branches    []spaceapi.BranchSummary
}

func New(deps Deps, creds Credentials) *Model {
	return &Model{deps: deps, creds: creds}
}

func (m *Model) Quit() bool { return m.quit }

func (m *Model) CurrentView() View { return m.view }

func (m *Model) Start(ctx context.Context) {
	if m.creds.API == "" || m.creds.Token == "" {
		return
	}
	if err := m.signIn(ctx, m.creds); err != nil {
		m.err = "saved sign-in failed: " + err.Error()
	}
}

func (m *Model) Update(ctx context.Context, k Key) {
	if k.Code == KeyCtrlC {
		m.quit = true
		return
	}
	m.err = ""
	var err error
	switch {
	case m.form != nil:
		err = m.updateForm(ctx, k)
	case m.filtering:
		m.updateFilter(k)
	case m.help:
		m.help = false
	default:
		err = m.updateView(ctx, k)
	}
	if err != nil {
		m.err = err.Error()
	}
}

func (m *Model) setView(v View) {
	m.view = v
	m.cursor = 0
	m.status = ""
}

func (m *Model) client(fileSpaceID string) (API, error) {
	return m.deps.NewClient(m.creds.API, m.creds.Token, m.teamID, m.workspaceID, fileSpaceID)
}

func (m *Model) updateForm(ctx context.Context, k Key) error {
	f := m.form
	switch k.Code {
	case KeyEsc:
		m.form = nil
	case KeyBackspace:
		v := f.fields[f.focus].value
		if v != "" {
			_, size := utf8.DecodeLastRuneInString(v)
			f.fields[f.focus].value = v[:len(v)-size]
		}
	case KeyTab, KeyDown:
		f.focus = (f.focus + 1) % len(f.fields)
	case KeyUp:
		f.focus = (f.focus + len(f.fields) - 1) % len(f.fields)
	case KeyRune:
		f.fields[f.focus].value += string(k.Rune)
	case KeyEnter:
		if f.focus < len(f.fields)-1 {
			f.focus++
			return nil
		}
		values := make([]string, len(f.fields))
		for i, fl := range f.fields {
			values[i] = strings.TrimSpace(fl.value)
		}
		m.form = nil
		if err := f.submit(ctx, values); err != nil {
			if m.form == nil {
				m.form = f
			}
			return err
		}
	}
	return nil
}

func (m *Model) updateFilter(k Key) {
	switch k.Code {
	case KeyEnter:
		m.filtering = false
	case KeyEsc:
		m.filtering = false
		m.filter = ""
	case KeyBackspace:
		if m.filter != "" {
			_, size := utf8.DecodeLastRuneInString(m.filter)
			m.filter = m.filter[:len(m.filter)-size]
		}
	case KeyRune:
		m.filter += string(k.Rune)
	}
	m.cursor = 0
}

func (m *Model) updateView(ctx context.Context, k Key) error {
	if k.Code == KeyRune {
		switch k.Rune {
		case 'q':
			m.quit = true
			return nil
		case '?':
			m.help = true
			return nil
		}
	}
	if m.view == ViewLogin {
		return m.updateLogin(k)
	}
	if k.Code == KeyRune {
		switch k.Rune {
		case 'd':
			m.setView(ViewDrives)
			return nil
		case 'm':
			return m.openMounts(ctx)
		case 'F':
			return m.openFiles(ctx)
		case 'K':
			return m.openKeys(ctx)
		case 'w':
			m.setView(ViewWorkspaces)
			return nil
		case 'j':
			m.move(1)
			return nil
		case 'k':
			m.move(-1)
			return nil
		}
	}
	switch k.Code {
	case KeyUp:
		m.move(-1)
		return nil
	case KeyDown:
		m.move(1)
		return nil
	}
	switch m.view {
	case ViewDrives:
		return m.updateDrives(ctx, k)
	case ViewWorkspaces:
		return m.updateWorkspaces(ctx, k)
	case ViewBranches:
		return m.updateBranches(ctx, k)
	case ViewMounts:
		return m.updateMounts(ctx, k)
	case ViewFiles:
		return m.updateFiles(ctx, k)
	case ViewKeys:
		return m.updateKeys(ctx, k)
	}
	return nil
}

func (m *Model) listLen() int {
	switch m.view {
	case ViewDrives:
		return len(m.visibleDrives())
	case ViewWorkspaces:
		return len(m.workspaces)
	case ViewBranches:
		return len(m.branches)
	case ViewMounts:
		return len(m.mounts)
	case ViewFiles:
		return len(m.files)
	case ViewKeys:
		return len(m.keys)
	}
	return 0
}

func (m *Model) move(delta int) {
	n := m.listLen()
	if n == 0 {
		m.cursor = 0
		return
	}
	m.cursor = min(max(m.cursor+delta, 0), n-1)
}

func (m *Model) updateLogin(k Key) error {
	switch {
	case k.Code == KeyEnter:
		m.form = &form{
			title:  "Sign in with email",
			fields: []field{{label: "API URL", value: m.creds.API}, {label: "Email"}},
			submit: m.submitEmail,
		}
	case k.Code == KeyRune && k.Rune == 'k':
		m.form = &form{
			title:  "Sign in with an access key",
			fields: []field{{label: "API URL", value: m.creds.API}, {label: "Access key", secret: true}},
			submit: m.submitAccessKey,
		}
	}
	return nil
}

func (m *Model) submitEmail(ctx context.Context, v []string) error {
	apiURL, email := v[0], v[1]
	if apiURL == "" || email == "" {
		return errors.New("API URL and email are required")
	}
	c, err := m.deps.NewClient(apiURL, "", "", "", "")
	if err != nil {
		return err
	}
	sent, err := c.LoginCode(ctx, email)
	if err != nil {
		return err
	}
	m.creds.API = apiURL
	m.status = "Sent a sign-in code to " + sent.Email
	if sent.DevCode != "" {
		m.status += " (dev code " + sent.DevCode + ")"
	}
	m.form = &form{
		title:  "Enter the 6-digit code sent to " + sent.Email,
		fields: []field{{label: "Code"}},
		submit: func(ctx context.Context, v []string) error { return m.submitCode(ctx, c, email, v[0]) },
	}
	return nil
}

func (m *Model) submitCode(ctx context.Context, c API, email, code string) error {
	if !sixDigits.MatchString(code) {
		return errors.New("the code must be 6 digits")
	}
	resp, err := c.LoginVerify(ctx, email, code, m.creds.DeviceID)
	if err != nil {
		return err
	}
	if resp.SessionToken == "" {
		return errors.New("the API did not return a session token")
	}
	creds := Credentials{API: m.creds.API, Token: resp.SessionToken, DeviceID: m.creds.DeviceID}
	if err := m.deps.SaveCredentials(creds); err != nil {
		return fmt.Errorf("save credentials: %w", err)
	}
	m.creds = creds
	if err := m.applyLogin(ctx, resp); err != nil {
		return err
	}
	m.status = "Signed in as " + resp.User.Email
	return nil
}

func (m *Model) submitAccessKey(ctx context.Context, v []string) error {
	if v[0] == "" || v[1] == "" {
		return errors.New("API URL and access key are required")
	}
	creds := Credentials{API: v[0], Token: v[1], DeviceID: m.creds.DeviceID}
	if err := m.signIn(ctx, creds); err != nil {
		return err
	}
	if err := m.deps.SaveCredentials(m.creds); err != nil {
		return fmt.Errorf("save credentials: %w", err)
	}
	m.status = "Signed in with access key " + m.creds.KeyID
	return nil
}

func (m *Model) signIn(ctx context.Context, creds Credentials) error {
	c, err := m.deps.NewClient(creds.API, creds.Token, "", "", "")
	if err != nil {
		return err
	}
	if !strings.HasPrefix(creds.Token, "sd_k_") {
		resp, err := c.RestoreSession(ctx, creds.DeviceID)
		if err != nil {
			return err
		}
		m.creds = creds
		return m.applyLogin(ctx, resp)
	}
	me, err := c.KeyMe(ctx)
	if err != nil {
		return err
	}
	creds.KeyID = me.ID
	m.creds = creds
	m.accessKey = true
	m.teamID, m.workspaceID = me.TeamID, me.WorkspaceID
	m.workspaces = []workspaceEntry{{teamID: me.TeamID, teamName: me.TeamID, workspaceID: me.WorkspaceID, workspaceName: me.WorkspaceID}}
	m.drives = nil
	if me.FileSpaceID != "" {
		m.drives = []spaceapi.FileSpace{{ID: me.FileSpaceID, TeamID: me.TeamID, WorkspaceID: me.WorkspaceID, Name: me.FileSpaceID}}
	}
	m.setView(ViewDrives)
	return nil
}

func (m *Model) applyLogin(ctx context.Context, resp *spaceapi.LoginResponse) error {
	if len(resp.Teams) == 0 {
		return errors.New("this account has no teams")
	}
	m.accessKey = false
	m.teams = resp.Teams
	m.teamID, m.workspaceID = resp.Teams[0].Team.ID, resp.Teams[0].Workspace.ID
	if err := m.refreshDrives(ctx); err != nil {
		return err
	}
	m.setView(ViewDrives)
	return nil
}

func (m *Model) refreshDrives(ctx context.Context) error {
	if m.accessKey {
		return nil
	}
	c, err := m.client("")
	if err != nil {
		return err
	}
	state, err := c.TeamState(ctx, m.teamID)
	if err != nil {
		return err
	}
	m.workspaces = m.workspaces[:0]
	for _, t := range m.teams {
		if t.Team.ID != m.teamID {
			m.workspaces = append(m.workspaces, workspaceEntry{t.Team.ID, t.Team.Name, t.Workspace.ID, t.Workspace.Name})
			continue
		}
		for _, w := range state.Workspaces {
			m.workspaces = append(m.workspaces, workspaceEntry{t.Team.ID, t.Team.Name, w.ID, w.Name})
		}
	}
	m.drives = m.drives[:0]
	for _, fs := range state.FileSpaces {
		if fs.WorkspaceID == m.workspaceID {
			m.drives = append(m.drives, fs.FileSpace)
		}
	}
	return nil
}

func (m *Model) visibleDrives() []spaceapi.FileSpace {
	if m.filter == "" {
		return m.drives
	}
	needle := strings.ToLower(m.filter)
	var out []spaceapi.FileSpace
	for _, d := range m.drives {
		if strings.Contains(strings.ToLower(d.Name), needle) {
			out = append(out, d)
		}
	}
	return out
}

func (m *Model) selectedDrive() (*spaceapi.FileSpace, error) {
	if m.view == ViewDrives {
		if visible := m.visibleDrives(); m.cursor < len(visible) {
			d := visible[m.cursor]
			m.drive = &d
		}
	}
	if m.drive == nil {
		return nil, errors.New("select a drive first (d)")
	}
	return m.drive, nil
}

func (m *Model) updateDrives(ctx context.Context, k Key) error {
	if k.Code == KeyEnter {
		return m.mountForm(false)
	}
	if k.Code != KeyRune {
		return nil
	}
	switch k.Rune {
	case 'M':
		return m.mountForm(true)
	case '/':
		m.filtering = true
	case 'r':
		if err := m.refreshDrives(ctx); err != nil {
			return err
		}
		m.status = "Refreshed"
	case 'b':
		return m.openBranches(ctx)
	case 'n':
		m.form = &form{
			title: "Create a drive",
			fields: []field{
				{label: "Name"},
				{label: "Storage class (multi-zone|high-performance)", value: "multi-zone"},
				{label: "Region (blank for default)"},
				{label: "Encryption (none|managed_kms|client_e2ee)", value: "none"},
			},
			submit: m.submitCreateDrive,
		}
	}
	return nil
}

func (m *Model) mountForm(readOnly bool) error {
	d, err := m.selectedDrive()
	if err != nil {
		return err
	}
	mode := "read-write"
	if readOnly {
		mode = "read-only"
	}
	m.form = &form{
		title:  fmt.Sprintf("Mount %s %s", d.Name, mode),
		fields: []field{{label: "Mountpoint", value: filepath.Join(m.deps.MountRoot, d.Name)}},
		submit: func(_ context.Context, v []string) error {
			if v[0] == "" {
				return errors.New("a mountpoint is required")
			}
			args := []string{"--no-tui", "mount", "--team", d.TeamID, "--workspace", d.WorkspaceID, "--space", d.ID}
			if readOnly {
				args = append(args, "--read-only")
			}
			args = append(args, v[0])
			env := []string{"SUPADRIVE_API_URL=" + m.creds.API, "SUPADRIVE_KEY=" + m.creds.Token}
			if err := m.deps.LaunchMount(args, env); err != nil {
				return err
			}
			m.status = fmt.Sprintf("Mounting %s %s at %s (m shows mounts)", d.Name, mode, v[0])
			return nil
		},
	}
	return nil
}

func (m *Model) submitCreateDrive(ctx context.Context, v []string) error {
	if v[0] == "" {
		return errors.New("a drive name is required")
	}
	c, err := m.client("")
	if err != nil {
		return err
	}
	created, err := c.CreateFileSpace(ctx, m.teamID, m.workspaceID, spaceapi.CreateFileSpaceRequest{
		Name: v[0], DeviceID: m.creds.DeviceID, StorageClass: v[1], Region: v[2], EncryptionMode: v[3],
	})
	if err != nil {
		return err
	}
	if err := m.refreshDrives(ctx); err != nil {
		return err
	}
	m.status = "Created drive " + created.FileSpace.Name
	return nil
}

func (m *Model) updateWorkspaces(ctx context.Context, k Key) error {
	switch k.Code {
	case KeyEsc:
		m.setView(ViewDrives)
	case KeyEnter:
		if m.cursor >= len(m.workspaces) {
			return nil
		}
		w := m.workspaces[m.cursor]
		m.teamID, m.workspaceID = w.teamID, w.workspaceID
		m.drive = nil
		m.filter = ""
		if err := m.refreshDrives(ctx); err != nil {
			return err
		}
		m.setView(ViewDrives)
		m.status = "Switched to " + w.workspaceName
	}
	return nil
}

func (m *Model) openBranches(ctx context.Context) error {
	d, err := m.selectedDrive()
	if err != nil {
		return err
	}
	if err := m.loadBranches(ctx, d); err != nil {
		return err
	}
	m.setView(ViewBranches)
	return nil
}

func (m *Model) loadBranches(ctx context.Context, d *spaceapi.FileSpace) error {
	c, err := m.client(d.ID)
	if err != nil {
		return err
	}
	resp, err := c.ListBranches(ctx)
	if err != nil {
		return err
	}
	m.branches = resp.Branches
	m.move(0)
	return nil
}

func (m *Model) updateBranches(ctx context.Context, k Key) error {
	if k.Code == KeyEsc {
		m.setView(ViewDrives)
		return nil
	}
	if k.Code != KeyRune || m.drive == nil {
		return nil
	}
	d := m.drive
	c, err := m.client(d.ID)
	if err != nil {
		return err
	}
	switch k.Rune {
	case 'r':
		return m.loadBranches(ctx, d)
	case 'c':
		m.form = &form{
			title:  "Create a branch in " + d.Name,
			fields: []field{{label: "Name"}, {label: "From branch (blank for main)"}},
			submit: func(ctx context.Context, v []string) error {
				if v[0] == "" {
					return errors.New("a branch name is required")
				}
				b, err := c.CreateBranch(ctx, spaceapi.CreateBranchRequest{Name: v[0], FromBranch: v[1]})
				if err != nil {
					return err
				}
				m.status = "Created branch " + b.ID
				return m.loadBranches(ctx, d)
			},
		}
	case 'f', 'l':
		if m.cursor >= len(m.branches) {
			return nil
		}
		b := m.branches[m.cursor]
		if k.Rune == 'f' {
			res, err := c.BranchConflicts(ctx, b.ID, "")
			if err != nil {
				return err
			}
			if len(res.Conflicts) == 0 {
				m.status = fmt.Sprintf("%s has no conflicts with %s (%d create, %d update, %d delete)", b.ID, res.TargetBranchID, res.CreateCount, res.UpdateCount, res.DeleteCount)
				return nil
			}
			paths := make([]string, len(res.Conflicts))
			for i, cf := range res.Conflicts {
				paths[i] = cf.Path + " (" + cf.Reason + ")"
			}
			m.status = fmt.Sprintf("%d conflicts: %s", len(paths), strings.Join(paths, ", "))
			return nil
		}
		res, err := c.LandBranch(ctx, b.ID, spaceapi.LandBranchRequest{})
		if err != nil {
			return err
		}
		m.status = fmt.Sprintf("Landed %s into %s: %d changes at revision %d", b.ID, res.TargetBranchID, res.AppliedCount, res.Revision)
		return m.loadBranches(ctx, d)
	}
	return nil
}

func (m *Model) openMounts(ctx context.Context) error {
	if err := m.loadMounts(ctx); err != nil {
		return err
	}
	m.setView(ViewMounts)
	return nil
}

func (m *Model) loadMounts(ctx context.Context) error {
	mounts, err := m.deps.ListMounts(ctx)
	if err != nil {
		return err
	}
	m.mounts = mounts
	m.move(0)
	return nil
}

func (m *Model) updateMounts(ctx context.Context, k Key) error {
	if k.Code != KeyRune {
		return nil
	}
	if k.Rune == 'r' {
		return m.loadMounts(ctx)
	}
	if m.cursor >= len(m.mounts) {
		return nil
	}
	target := m.mounts[m.cursor].Mountpoint
	switch k.Rune {
	case 'u':
		res, err := m.deps.Unmount(ctx, target)
		if err != nil {
			return err
		}
		m.status = fmt.Sprintf("Unmount %s: %s (%d bytes pending)", target, res.Status, res.PendingBytes)
		return m.loadMounts(ctx)
	case 't':
		res, err := m.deps.Trim(ctx, target)
		if err != nil {
			return err
		}
		m.status = fmt.Sprintf("Trimmed %s: %d files, %d bytes freed", target, res.EvictedFiles, res.FreedBytes)
		return m.loadMounts(ctx)
	case 'p':
		res, err := m.deps.Prefetch(ctx, target)
		if err != nil {
			return err
		}
		m.status = fmt.Sprintf("Prefetched %s: %d folders, %d files, %d bytes, %d failed", target, res.Directories, res.Files, res.Bytes, res.Failed)
	}
	return nil
}

func (m *Model) openFiles(ctx context.Context) error {
	d, err := m.selectedDrive()
	if err != nil {
		return err
	}
	if err := m.loadFiles(ctx, d, "/"); err != nil {
		return err
	}
	m.setView(ViewFiles)
	return nil
}

func (m *Model) loadFiles(ctx context.Context, d *spaceapi.FileSpace, dir string) error {
	c, err := m.client(d.ID)
	if err != nil {
		return err
	}
	var items []spaceapi.FileSpaceItem
	cursor := ""
	for {
		resp, err := c.Tree(ctx, dir, "", cursor, 1000)
		if err != nil {
			return err
		}
		items = append(items, resp.Items...)
		if resp.NextCursor == nil || *resp.NextCursor == "" {
			break
		}
		cursor = *resp.NextCursor
	}
	m.filesPath = dir
	m.files = items
	m.preview, m.previewName = "", ""
	m.cursor = 0
	return nil
}

func (m *Model) updateFiles(ctx context.Context, k Key) error {
	d := m.drive
	switch k.Code {
	case KeyEsc, KeyBackspace:
		if m.preview != "" || m.previewName != "" {
			m.preview, m.previewName = "", ""
			return nil
		}
		if k.Code == KeyEsc {
			m.setView(ViewDrives)
			return nil
		}
		if m.filesPath == "/" {
			return nil
		}
		return m.loadFiles(ctx, d, path.Dir(m.filesPath))
	case KeyEnter:
		if m.cursor >= len(m.files) {
			return nil
		}
		item := m.files[m.cursor]
		child := path.Join(m.filesPath, item.Name)
		switch item.Kind {
		case "folder":
			return m.loadFiles(ctx, d, child)
		case "file":
			var size int64
			if item.SizeBytes != nil {
				size = int64(*item.SizeBytes)
			}
			if size > previewLimit {
				m.status = fmt.Sprintf("%s is too large to preview (%d bytes)", item.Name, size)
				return nil
			}
			if size == 0 {
				m.preview, m.previewName = "", child
				return nil
			}
			c, err := m.client(d.ID)
			if err != nil {
				return err
			}
			data, _, err := c.ReadRange(ctx, child, "", 0, size-1)
			if err != nil {
				return err
			}
			if !utf8.Valid(data) {
				m.status = item.Name + " is not a text file"
				return nil
			}
			m.preview, m.previewName = string(data), child
		}
	}
	return nil
}

func (m *Model) openKeys(ctx context.Context) error {
	if m.view == ViewDrives {
		_, _ = m.selectedDrive()
	}
	if err := m.loadKeys(ctx); err != nil {
		return err
	}
	m.setView(ViewKeys)
	return nil
}

func (m *Model) loadKeys(ctx context.Context) error {
	c, err := m.client("")
	if err != nil {
		return err
	}
	resp, err := c.ListScopedKeys(ctx, m.teamID, m.workspaceID)
	if err != nil {
		return err
	}
	m.keys = resp.Keys
	m.move(0)
	return nil
}

func (m *Model) updateKeys(ctx context.Context, k Key) error {
	if k.Code != KeyRune {
		return nil
	}
	switch k.Rune {
	case 'r':
		return m.loadKeys(ctx)
	case 'c':
		m.form = &form{
			title:  "Create an access key",
			fields: []field{{label: "Name"}, {label: "Access (read|write|admin)", value: "read"}, {label: "Expires (blank, 3600, 2h, or 30d)"}},
			submit: m.submitCreateKey,
		}
	case 'x':
		if m.cursor >= len(m.keys) {
			return nil
		}
		c, err := m.client("")
		if err != nil {
			return err
		}
		res, err := c.RevokeScopedKey(ctx, m.keys[m.cursor].ID)
		if err != nil {
			return err
		}
		m.status = fmt.Sprintf("Revoked %d key(s): %s", len(res.RevokedIDs), strings.Join(res.RevokedIDs, ", "))
		return m.loadKeys(ctx)
	}
	return nil
}

func (m *Model) submitCreateKey(ctx context.Context, v []string) error {
	name, access := v[0], v[1]
	if name == "" {
		return errors.New("a key name is required")
	}
	req := spaceapi.CreateScopedKeyRequest{TeamID: m.teamID, WorkspaceID: m.workspaceID, Name: name, Access: access}
	switch access {
	case "admin":
		req.OwnerType = "workspace"
	case "read", "write":
		if m.drive == nil {
			return errors.New("select a drive first (d), then press K")
		}
		req.FileSpaceID = m.drive.ID
	default:
		return errors.New("access must be read, write, or admin")
	}
	seconds, err := m.deps.ParseExpires(v[2])
	if err != nil {
		return err
	}
	if seconds > 0 {
		req.ExpiresInSeconds = &seconds
	}
	c, err := m.client("")
	if err != nil {
		return err
	}
	created, err := c.CreateScopedKey(ctx, req)
	if err != nil {
		return err
	}
	if err := m.loadKeys(ctx); err != nil {
		return err
	}
	m.status = fmt.Sprintf("Created %s key %s. Secret (shown once): %s", created.Access, created.Name, created.Secret)
	return nil
}
