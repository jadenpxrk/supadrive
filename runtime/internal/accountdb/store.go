package accountdb

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type Store struct {
	backend databaseBackend
	mu      sync.Mutex
	now     func() time.Time
}

type databaseBackend interface {
	Load() (Database, error)
	Save(Database) error
}

func New(path string) *Store {
	return NewWithBackend(fileBackend{path: path})
}

func NewWithBackend(backend databaseBackend) *Store {
	return &Store{backend: backend, now: time.Now}
}

func (s *Store) CreateUser(req CreateUserRequest) (User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return User{}, err
	}
	email := normalizeEmail(req.Email)
	if email == "" || !strings.Contains(email, "@") {
		return User{}, errors.New("valid email is required")
	}
	if user, ok := findUserByEmail(db, email); ok {
		return user, nil
	}
	user := User{ID: newID("usr"), Email: email, Name: strings.TrimSpace(req.Name), CreatedAt: s.timestamp()}
	db.Users[user.ID] = user
	return user, s.save(db)
}

func (s *Store) User(userID string) (User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return User{}, err
	}
	user, ok := db.Users[strings.TrimSpace(userID)]
	if !ok {
		return User{}, errors.New("user not found")
	}
	return user, nil
}

func (s *Store) CreateTeam(req CreateTeamRequest) (Team, Workspace, Membership, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return Team{}, Workspace{}, Membership{}, err
	}
	if _, ok := db.Users[req.OwnerUserID]; !ok {
		return Team{}, Workspace{}, Membership{}, errors.New("owner user does not exist")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return Team{}, Workspace{}, Membership{}, errors.New("team name is required")
	}
	if strings.TrimSpace(req.Storage.Bucket) == "" || strings.TrimSpace(req.Storage.Region) == "" {
		return Team{}, Workspace{}, Membership{}, errors.New("storage bucket and region are required")
	}
	team := Team{
		ID:         newID("team"),
		Name:       name,
		Plan:       nonEmpty(req.Plan, "Supadrive Starter"),
		QuotaBytes: positiveOr(req.QuotaBytes, 100*1_000_000_000),
		CreatedAt:  s.timestamp(),
	}
	workspaceName := nonEmpty(req.Workspace, name)
	workspaceID := newID("wsp")
	storage := req.Storage
	storage.Mode = nonEmpty(storage.Mode, "supadrive-hosted")
	storage.Provider = nonEmpty(storage.Provider, "s3")
	workspace := Workspace{
		ID:           workspaceID,
		TeamID:       team.ID,
		Name:         workspaceName,
		Storage:      storage,
		ControlKey:   supadriveStorageKey(storage.Prefix, "control", "teams", slug(team.ID), "workspaces", slug(workspaceID), "namespace.json"),
		PriorityKey:  supadriveStorageKey(storage.Prefix, "control", "teams", slug(team.ID), "workspaces", slug(workspaceID), "priority.json"),
		ObjectPrefix: supadriveStorageKey(storage.Prefix, "objects", "teams", slug(team.ID), "workspaces", slug(workspaceID)),
		CreatedAt:    s.timestamp(),
	}
	membership := Membership{
		ID:        newID("mem"),
		TeamID:    team.ID,
		UserID:    req.OwnerUserID,
		Role:      "owner",
		CreatedAt: s.timestamp(),
	}
	db.Teams[team.ID] = team
	db.Workspaces[workspace.ID] = workspace
	db.Memberships[membership.ID] = membership
	return team, workspace, membership, s.save(db)
}

func (s *Store) CreateTeamWithAppConfig(req CreateTeamRequest, accountEmail, deviceID string) (CreateTeamResponse, error) {
	team, workspace, membership, err := s.CreateTeam(req)
	if err != nil {
		return CreateTeamResponse{}, err
	}
	device, err := s.recordDevice(membership.UserID, team.ID, workspace.ID, deviceID)
	if err != nil {
		return CreateTeamResponse{}, err
	}
	session, err := s.createSession(membership.UserID, deviceID)
	if err != nil {
		return CreateTeamResponse{}, err
	}
	return CreateTeamResponse{
		Team:             team,
		Workspace:        workspace,
		Membership:       membership,
		Device:           device,
		AppConfig:        appConfigFor(accountEmail, deviceID, team, workspace),
		SessionToken:     session.Token,
		SessionExpiresAt: session.ExpiresAt,
	}, nil
}

func (s *Store) UpdateWorkspaceStorage(req UpdateWorkspaceStorageRequest) (Workspace, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return Workspace{}, err
	}
	teamID := strings.TrimSpace(req.TeamID)
	if _, ok := db.Teams[teamID]; !ok {
		return Workspace{}, errors.New("team does not exist")
	}
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	workspace, ok := db.Workspaces[workspaceID]
	if !ok || workspace.TeamID != teamID {
		return Workspace{}, errors.New("workspace does not exist")
	}
	if strings.TrimSpace(req.Storage.Bucket) == "" || strings.TrimSpace(req.Storage.Region) == "" {
		return Workspace{}, errors.New("storage bucket and region are required")
	}
	storage := req.Storage
	storage.Mode = nonEmpty(storage.Mode, "supadrive-hosted")
	storage.Provider = nonEmpty(storage.Provider, "s3")
	workspace.Storage = storage
	db.Workspaces[workspace.ID] = workspace
	return workspace, s.save(db)
}

func (s *Store) CreateFileSpace(req CreateFileSpaceRequest, accountEmail, deviceID string) (CreateFileSpaceResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return CreateFileSpaceResponse{}, err
	}
	teamID := strings.TrimSpace(req.TeamID)
	team, ok := db.Teams[teamID]
	if !ok {
		return CreateFileSpaceResponse{}, errors.New("team does not exist")
	}
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	workspace, ok := db.Workspaces[workspaceID]
	if !ok || workspace.TeamID != teamID {
		return CreateFileSpaceResponse{}, errors.New("workspace does not exist")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return CreateFileSpaceResponse{}, errors.New("file space name is required")
	}
	for _, existing := range db.FileSpaces {
		if existing.WorkspaceID == workspace.ID && strings.EqualFold(existing.Name, name) {
			return CreateFileSpaceResponse{}, errors.New("file space already exists")
		}
	}
	fileSpaceID := newID("fsp")
	fileSpace := FileSpace{
		ID:           fileSpaceID,
		TeamID:       team.ID,
		WorkspaceID:  workspace.ID,
		Name:         name,
		ControlKey:   supadriveStorageKey(workspace.Storage.Prefix, "control", "teams", slug(team.ID), "workspaces", slug(workspace.ID), "file-spaces", slug(fileSpaceID), "namespace.json"),
		PriorityKey:  supadriveStorageKey(workspace.Storage.Prefix, "control", "teams", slug(team.ID), "workspaces", slug(workspace.ID), "file-spaces", slug(fileSpaceID), "priority.json"),
		ObjectPrefix: supadriveStorageKey(workspace.Storage.Prefix, "objects", "teams", slug(team.ID), "workspaces", slug(workspace.ID), "file-spaces", slug(fileSpaceID)),
		CreatedBy:    strings.TrimSpace(req.CreatedBy),
		CreatedAt:    s.timestamp(),
	}
	db.FileSpaces[fileSpace.ID] = fileSpace
	return CreateFileSpaceResponse{
		FileSpace: fileSpace,
		AppConfig: appConfigForFileSpace(
			normalizeEmail(accountEmail),
			nonEmpty(strings.TrimSpace(deviceID), strings.TrimSpace(req.DeviceID)),
			team,
			workspace,
			fileSpace,
		),
	}, s.save(db)
}

func appConfigFor(accountEmail, deviceID string, team Team, workspace Workspace) AppConfig {
	return AppConfig{
		AccountEmail:    normalizeEmail(accountEmail),
		StorageMode:     workspace.Storage.Mode,
		StorageProvider: workspace.Storage.Provider,
		TenantID:        team.ID,
		WorkspaceID:     workspace.ID,
		Workspace:       workspace.Name,
		PlanName:        team.Plan,
		QuotaBytes:      team.QuotaBytes,
		Bucket:          workspace.Storage.Bucket,
		Region:          workspace.Storage.Region,
		EndpointURL:     workspace.Storage.EndpointURL,
		Prefix:          workspace.Storage.Prefix,
		ObjectPrefix:    workspace.ObjectPrefix,
		ControlKey:      workspace.ControlKey,
		PriorityKey:     workspace.PriorityKey,
		DeviceID:        strings.TrimSpace(deviceID),
	}
}

func appConfigForFileSpace(accountEmail, deviceID string, team Team, workspace Workspace, fileSpace FileSpace) AppConfig {
	config := appConfigFor(accountEmail, deviceID, team, workspace)
	config.FileSpaceID = fileSpace.ID
	config.FileSpace = fileSpace.Name
	config.Prefix = fileSpace.ObjectPrefix
	config.ObjectPrefix = fileSpace.ObjectPrefix
	config.ControlKey = fileSpace.ControlKey
	config.PriorityKey = fileSpace.PriorityKey
	return config
}

func (s *Store) Team(teamID string) (Team, []Workspace, []Membership, []Device, error) {
	state, err := s.TeamState(teamID)
	if err != nil {
		return Team{}, nil, nil, nil, err
	}
	return state.Team, state.Workspaces, state.Memberships, state.Devices, nil
}

func (s *Store) TeamState(teamID string) (TeamState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return TeamState{}, err
	}
	team, ok := db.Teams[teamID]
	if !ok {
		return TeamState{}, errors.New("team not found")
	}
	var workspaces []Workspace
	for _, workspace := range db.Workspaces {
		if workspace.TeamID == team.ID {
			workspaces = append(workspaces, workspace)
		}
	}
	var fileSpaces []FileSpace
	for _, fileSpace := range db.FileSpaces {
		if fileSpace.TeamID == team.ID {
			fileSpaces = append(fileSpaces, fileSpace)
		}
	}
	var memberships []Membership
	for _, membership := range db.Memberships {
		if membership.TeamID == team.ID {
			memberships = append(memberships, membership)
		}
	}
	var devices []Device
	for _, device := range db.Devices {
		if device.TeamID == team.ID {
			devices = append(devices, device)
		}
	}
	sort.Slice(workspaces, func(i, j int) bool { return workspaces[i].Name < workspaces[j].Name })
	sort.Slice(fileSpaces, func(i, j int) bool {
		if fileSpaces[i].WorkspaceID == fileSpaces[j].WorkspaceID {
			return fileSpaces[i].Name < fileSpaces[j].Name
		}
		return fileSpaces[i].WorkspaceID < fileSpaces[j].WorkspaceID
	})
	sort.Slice(memberships, func(i, j int) bool { return memberships[i].CreatedAt < memberships[j].CreatedAt })
	sort.Slice(devices, func(i, j int) bool {
		if devices[i].UserID == devices[j].UserID {
			return devices[i].DeviceID < devices[j].DeviceID
		}
		return devices[i].UserID < devices[j].UserID
	})
	devicesByUser := map[string][]Device{}
	for _, device := range devices {
		devicesByUser[device.UserID] = append(devicesByUser[device.UserID], device)
	}
	var members []TeamMember
	for _, membership := range memberships {
		user, ok := db.Users[membership.UserID]
		if !ok {
			continue
		}
		members = append(members, TeamMember{
			Membership: membership,
			User:       user,
			Devices:    devicesByUser[user.ID],
		})
	}
	sort.Slice(members, func(i, j int) bool {
		if members[i].Membership.Role == members[j].Membership.Role {
			return members[i].User.Email < members[j].User.Email
		}
		if members[i].Membership.Role == "owner" {
			return true
		}
		if members[j].Membership.Role == "owner" {
			return false
		}
		return members[i].Membership.Role < members[j].Membership.Role
	})
	return TeamState{
		Team:        team,
		Workspaces:  workspaces,
		FileSpaces:  fileSpaces,
		Memberships: memberships,
		Members:     members,
		Devices:     devices,
	}, nil
}

func (s *Store) TeamStateForAccount(teamID, accountEmail, deviceID string) (TeamState, error) {
	state, err := s.TeamState(teamID)
	if err != nil {
		return TeamState{}, err
	}
	workspacesByID := map[string]Workspace{}
	for _, workspace := range state.Workspaces {
		workspacesByID[workspace.ID] = workspace
	}
	for index := range state.FileSpaces {
		workspace, ok := workspacesByID[state.FileSpaces[index].WorkspaceID]
		if !ok {
			continue
		}
		config := appConfigForFileSpace(accountEmail, deviceID, state.Team, workspace, state.FileSpaces[index])
		state.FileSpaces[index].AppConfig = &config
	}
	return state, nil
}

func (s *Store) recordDevice(userID, teamID, workspaceID, deviceID string) (*Device, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return nil, err
	}
	device := upsertDevice(db, s.timestamp, userID, teamID, workspaceID, deviceID)
	return device, s.save(db)
}

func (s *Store) load() (Database, error) {
	db, err := s.backend.Load()
	if err != nil {
		return Database{}, err
	}
	return normalizeDatabase(db), nil
}

func (s *Store) save(db Database) error {
	return s.backend.Save(normalizeDatabase(db))
}

func normalizeDatabase(db Database) Database {
	db.SchemaVersion = SchemaVersion
	if db.Users == nil {
		db.Users = map[string]User{}
	}
	if db.Teams == nil {
		db.Teams = map[string]Team{}
	}
	if db.Memberships == nil {
		db.Memberships = map[string]Membership{}
	}
	if db.Workspaces == nil {
		db.Workspaces = map[string]Workspace{}
	}
	if db.FileSpaces == nil {
		db.FileSpaces = map[string]FileSpace{}
	}
	if db.Invites == nil {
		db.Invites = map[string]TeamInvite{}
	}
	if db.Devices == nil {
		db.Devices = map[string]Device{}
	}
	if db.LoginCodes == nil {
		db.LoginCodes = map[string]LoginCode{}
	}
	if db.Sessions == nil {
		db.Sessions = map[string]Session{}
	}
	return db
}

type fileBackend struct {
	path string
}

func (b fileBackend) Load() (Database, error) {
	db := Database{
		SchemaVersion: SchemaVersion,
		Users:         map[string]User{},
		Teams:         map[string]Team{},
		Memberships:   map[string]Membership{},
		Workspaces:    map[string]Workspace{},
		FileSpaces:    map[string]FileSpace{},
		Invites:       map[string]TeamInvite{},
		Devices:       map[string]Device{},
		LoginCodes:    map[string]LoginCode{},
		Sessions:      map[string]Session{},
	}
	data, err := os.ReadFile(b.path)
	if errors.Is(err, os.ErrNotExist) {
		return db, nil
	}
	if err != nil {
		return db, err
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return db, nil
	}
	if err := json.Unmarshal(data, &db); err != nil {
		return db, err
	}
	return normalizeDatabase(db), nil
}

func (b fileBackend) Save(db Database) error {
	db.SchemaVersion = SchemaVersion
	if err := os.MkdirAll(filepath.Dir(b.path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(db, "", "  ")
	if err != nil {
		return err
	}
	tmp := b.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, b.path)
}

func (s *Store) timestamp() string {
	return s.now().UTC().Format(time.RFC3339Nano)
}

func findUserByEmail(db Database, email string) (User, bool) {
	for _, user := range db.Users {
		if user.Email == email {
			return user, true
		}
	}
	return User{}, false
}

func normalizeEmail(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func upsertDevice(db Database, timestamp func() string, userID, teamID, workspaceID, deviceID string) *Device {
	deviceID = strings.TrimSpace(deviceID)
	if deviceID == "" {
		return nil
	}
	key := strings.Join([]string{userID, teamID, workspaceID, deviceID}, "\x00")
	now := timestamp()
	if existing, ok := db.Devices[key]; ok {
		existing.LastSeenAt = now
		db.Devices[key] = existing
		return &existing
	}
	device := Device{
		ID:          newID("dev"),
		DeviceID:    deviceID,
		UserID:      userID,
		TeamID:      teamID,
		WorkspaceID: workspaceID,
		CreatedAt:   now,
		LastSeenAt:  now,
	}
	db.Devices[key] = device
	return &device
}

func newID(prefix string) string {
	return prefix + "_" + strings.TrimRight(base64.RawURLEncoding.EncodeToString(randomBytes(12)), "=")
}

func randomBytes(n int) []byte {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return buf
}

func nonEmpty(value, fallback string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return fallback
	}
	return value
}

func positiveOr(value, fallback int64) int64 {
	if value > 0 {
		return value
	}
	return fallback
}

func supadriveStorageKey(rootPrefix string, parts ...string) string {
	cleaned := make([]string, 0, len(parts)+1)
	if prefix := strings.Trim(strings.TrimSpace(rootPrefix), "/"); prefix != "" {
		cleaned = append(cleaned, prefix)
	} else {
		cleaned = append(cleaned, "_supadrive")
	}
	for _, part := range parts {
		part = strings.Trim(strings.TrimSpace(part), "/")
		if part != "" {
			cleaned = append(cleaned, part)
		}
	}
	return strings.Join(cleaned, "/")
}

func slug(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var out strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			out.WriteRune(r)
		} else if r == '-' || r == '_' {
			out.WriteRune(r)
		} else {
			out.WriteByte('-')
		}
	}
	return strings.Trim(out.String(), "-")
}
