package accountdb

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const SchemaVersion = 1

var ErrInviteAuthenticationRequired = errors.New("sign in to the invited account before accepting")

type Store struct {
	backend databaseBackend
	mu      sync.Mutex
	now     func() time.Time
}

type databaseBackend interface {
	Load() (Database, error)
	Save(Database) error
}

type Database struct {
	SchemaVersion int                   `json:"schemaVersion"`
	Users         map[string]User       `json:"users"`
	Teams         map[string]Team       `json:"teams"`
	Memberships   map[string]Membership `json:"memberships"`
	Workspaces    map[string]Workspace  `json:"workspaces"`
	FileSpaces    map[string]FileSpace  `json:"fileSpaces"`
	Invites       map[string]TeamInvite `json:"invites"`
	Devices       map[string]Device     `json:"devices"`
	LoginCodes    map[string]LoginCode  `json:"loginCodes"`
	Sessions      map[string]Session    `json:"sessions"`
}

type User struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Name      string `json:"name,omitempty"`
	CreatedAt string `json:"createdAt"`
}

type Team struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Plan       string `json:"plan"`
	QuotaBytes int64  `json:"quotaBytes"`
	CreatedAt  string `json:"createdAt"`
}

type Membership struct {
	ID        string `json:"id"`
	TeamID    string `json:"teamID"`
	UserID    string `json:"userID"`
	Role      string `json:"role"`
	CreatedAt string `json:"createdAt"`
}

type Workspace struct {
	ID           string        `json:"id"`
	TeamID       string        `json:"teamID"`
	Name         string        `json:"name"`
	Storage      StorageConfig `json:"storage"`
	ControlKey   string        `json:"controlKey"`
	PriorityKey  string        `json:"priorityKey"`
	ObjectPrefix string        `json:"objectPrefix"`
	CreatedAt    string        `json:"createdAt"`
}

type FileSpace struct {
	ID           string     `json:"id"`
	TeamID       string     `json:"teamID"`
	WorkspaceID  string     `json:"workspaceID"`
	Name         string     `json:"name"`
	ControlKey   string     `json:"controlKey"`
	PriorityKey  string     `json:"priorityKey"`
	ObjectPrefix string     `json:"objectPrefix"`
	CreatedBy    string     `json:"createdBy,omitempty"`
	CreatedAt    string     `json:"createdAt"`
	AppConfig    *AppConfig `json:"appConfig,omitempty"`
}

type StorageConfig struct {
	Mode        string `json:"mode"`
	Provider    string `json:"provider"`
	Bucket      string `json:"bucket"`
	Region      string `json:"region"`
	EndpointURL string `json:"endpointURL,omitempty"`
	Prefix      string `json:"prefix,omitempty"`
}

type TeamInvite struct {
	ID          string `json:"id"`
	Token       string `json:"token,omitempty"`
	TeamID      string `json:"teamID"`
	WorkspaceID string `json:"workspaceID"`
	Email       string `json:"email,omitempty"`
	Role        string `json:"role"`
	CreatedBy   string `json:"createdBy"`
	CreatedAt   string `json:"createdAt"`
	ExpiresAt   string `json:"expiresAt"`
	AcceptedBy  string `json:"acceptedBy,omitempty"`
	AcceptedAt  string `json:"acceptedAt,omitempty"`
	RevokedAt   string `json:"revokedAt,omitempty"`
}

type Device struct {
	ID          string `json:"id"`
	DeviceID    string `json:"deviceID"`
	UserID      string `json:"userID"`
	TeamID      string `json:"teamID"`
	WorkspaceID string `json:"workspaceID"`
	CreatedAt   string `json:"createdAt"`
	LastSeenAt  string `json:"lastSeenAt"`
}

type LoginCode struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Code      string `json:"code"`
	CreatedAt string `json:"createdAt"`
	ExpiresAt string `json:"expiresAt"`
	UsedAt    string `json:"usedAt,omitempty"`
}

type Session struct {
	ID         string `json:"id"`
	Token      string `json:"-"`
	TokenHash  string `json:"tokenHash"`
	UserID     string `json:"userID"`
	DeviceID   string `json:"deviceID,omitempty"`
	CreatedAt  string `json:"createdAt"`
	ExpiresAt  string `json:"expiresAt"`
	LastSeenAt string `json:"lastSeenAt"`
}

type TeamMember struct {
	Membership Membership `json:"membership"`
	User       User       `json:"user"`
	Devices    []Device   `json:"devices"`
}

type TeamState struct {
	Team        Team         `json:"team"`
	Workspaces  []Workspace  `json:"workspaces"`
	FileSpaces  []FileSpace  `json:"fileSpaces"`
	Memberships []Membership `json:"memberships"`
	Members     []TeamMember `json:"members"`
	Devices     []Device     `json:"devices"`
}

type CreateUserRequest struct {
	Email string `json:"email"`
	Name  string `json:"name,omitempty"`
}

type CreateTeamRequest struct {
	OwnerUserID string        `json:"ownerUserID"`
	Name        string        `json:"name"`
	Plan        string        `json:"plan,omitempty"`
	QuotaBytes  int64         `json:"quotaBytes,omitempty"`
	Workspace   string        `json:"workspace,omitempty"`
	DeviceID    string        `json:"deviceID,omitempty"`
	Storage     StorageConfig `json:"storage"`
}

type CreateInviteRequest struct {
	TeamID      string `json:"teamID"`
	WorkspaceID string `json:"workspaceID,omitempty"`
	Email       string `json:"email,omitempty"`
	Role        string `json:"role,omitempty"`
	CreatedBy   string `json:"createdBy,omitempty"`
}

type UpdateWorkspaceStorageRequest struct {
	TeamID      string        `json:"teamID,omitempty"`
	WorkspaceID string        `json:"workspaceID,omitempty"`
	Storage     StorageConfig `json:"storage"`
}

type CreateFileSpaceRequest struct {
	TeamID      string `json:"teamID,omitempty"`
	WorkspaceID string `json:"workspaceID,omitempty"`
	Name        string `json:"name"`
	CreatedBy   string `json:"createdBy,omitempty"`
	DeviceID    string `json:"deviceID,omitempty"`
}

type AcceptInviteRequest struct {
	Token        string `json:"token"`
	Email        string `json:"email"`
	Name         string `json:"name,omitempty"`
	DeviceID     string `json:"deviceID,omitempty"`
	SessionToken string `json:"-"`
}

type LoginRequest struct {
	Email    string `json:"email"`
	DeviceID string `json:"deviceID,omitempty"`
}

type RequestLoginCodeRequest struct {
	Email string `json:"email"`
}

type RequestLoginCodeResponse struct {
	Email     string `json:"email"`
	ExpiresAt string `json:"expiresAt"`
	DevCode   string `json:"devCode,omitempty"`
}

type VerifyLoginCodeRequest struct {
	Email    string `json:"email"`
	Code     string `json:"code"`
	DeviceID string `json:"deviceID,omitempty"`
}

type RestoreSessionRequest struct {
	DeviceID string `json:"deviceID,omitempty"`
}

type AcceptInviteResponse struct {
	User             User       `json:"user"`
	Team             Team       `json:"team"`
	Membership       Membership `json:"membership"`
	Workspace        Workspace  `json:"workspace"`
	Device           *Device    `json:"device,omitempty"`
	AppConfig        AppConfig  `json:"appConfig"`
	SessionToken     string     `json:"sessionToken,omitempty"`
	SessionExpiresAt string     `json:"sessionExpiresAt,omitempty"`
}

type LoginResponse struct {
	User             User          `json:"user"`
	Teams            []TeamAccount `json:"teams"`
	AppConfigs       []AppConfig   `json:"appConfigs"`
	SessionToken     string        `json:"sessionToken,omitempty"`
	SessionExpiresAt string        `json:"sessionExpiresAt,omitempty"`
}

type TeamAccount struct {
	Team       Team       `json:"team"`
	Membership Membership `json:"membership"`
	Workspace  Workspace  `json:"workspace"`
	Device     *Device    `json:"device,omitempty"`
	AppConfig  AppConfig  `json:"appConfig"`
}

type CreateTeamResponse struct {
	Team             Team       `json:"team"`
	Workspace        Workspace  `json:"workspace"`
	Membership       Membership `json:"membership"`
	Device           *Device    `json:"device,omitempty"`
	AppConfig        AppConfig  `json:"appConfig"`
	SessionToken     string     `json:"sessionToken,omitempty"`
	SessionExpiresAt string     `json:"sessionExpiresAt,omitempty"`
}

type CreateFileSpaceResponse struct {
	FileSpace FileSpace `json:"fileSpace"`
	AppConfig AppConfig `json:"appConfig"`
}

type AppConfig struct {
	AccountEmail    string `json:"accountEmail"`
	StorageMode     string `json:"storageMode"`
	StorageProvider string `json:"storageProvider"`
	TenantID        string `json:"tenantID"`
	WorkspaceID     string `json:"workspaceID"`
	Workspace       string `json:"workspace"`
	FileSpaceID     string `json:"fileSpaceID,omitempty"`
	FileSpace       string `json:"fileSpace,omitempty"`
	PlanName        string `json:"planName"`
	QuotaBytes      int64  `json:"quotaBytes"`
	Bucket          string `json:"bucket"`
	Region          string `json:"region"`
	EndpointURL     string `json:"endpointURL,omitempty"`
	Prefix          string `json:"prefix,omitempty"`
	ObjectPrefix    string `json:"objectPrefix,omitempty"`
	ControlKey      string `json:"controlKey"`
	PriorityKey     string `json:"priorityKey"`
	DeviceID        string `json:"deviceID,omitempty"`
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

func (s *Store) CreateInvite(req CreateInviteRequest) (TeamInvite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return TeamInvite{}, err
	}
	teamID := strings.TrimSpace(req.TeamID)
	if _, ok := db.Teams[teamID]; !ok {
		return TeamInvite{}, errors.New("team does not exist")
	}
	createdBy := strings.TrimSpace(req.CreatedBy)
	if !userHasTeamRole(db, createdBy, teamID, "owner") {
		return TeamInvite{}, errors.New("only the team owner can create invites")
	}
	email := normalizeEmail(req.Email)
	if email == "" || !strings.Contains(email, "@") {
		return TeamInvite{}, errors.New("valid email is required")
	}
	role := nonEmpty(strings.TrimSpace(req.Role), "member")
	if role != "member" {
		return TeamInvite{}, errors.New("invites can only create members")
	}
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	if workspaceID == "" {
		for _, workspace := range db.Workspaces {
			if workspace.TeamID == teamID {
				workspaceID = workspace.ID
				break
			}
		}
	}
	workspace, ok := db.Workspaces[workspaceID]
	if !ok || workspace.TeamID != teamID {
		return TeamInvite{}, errors.New("workspace does not exist")
	}
	now := s.now().UTC()
	invite := TeamInvite{
		ID:          newID("inv"),
		Token:       newToken(),
		TeamID:      teamID,
		WorkspaceID: workspaceID,
		Email:       email,
		Role:        role,
		CreatedBy:   createdBy,
		CreatedAt:   now.Format(time.RFC3339Nano),
		ExpiresAt:   now.Add(14 * 24 * time.Hour).Format(time.RFC3339Nano),
	}
	db.Invites[invite.Token] = invite
	return invite, s.save(db)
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

func (s *Store) ListInvites(teamID string) ([]TeamInvite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return nil, err
	}
	if _, ok := db.Teams[strings.TrimSpace(teamID)]; !ok {
		return nil, errors.New("team does not exist")
	}
	var invites []TeamInvite
	for _, invite := range db.Invites {
		if invite.TeamID == teamID {
			invite.Token = ""
			invites = append(invites, invite)
		}
	}
	sort.Slice(invites, func(i, j int) bool {
		if invites[i].CreatedAt == invites[j].CreatedAt {
			return invites[i].Email < invites[j].Email
		}
		return invites[i].CreatedAt < invites[j].CreatedAt
	})
	return invites, nil
}

func (s *Store) RevokeInvite(token string) (TeamInvite, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return TeamInvite{}, err
	}
	token = strings.TrimSpace(token)
	invite, ok := inviteForManagement(db, token)
	if !ok {
		return TeamInvite{}, errors.New("invite not found")
	}
	if invite.AcceptedAt != "" {
		return TeamInvite{}, errors.New("accepted invite cannot be revoked")
	}
	if invite.RevokedAt == "" {
		invite.RevokedAt = s.timestamp()
		db.Invites[invite.Token] = invite
		if err := s.save(db); err != nil {
			return TeamInvite{}, err
		}
	}
	return invite, nil
}

func (s *Store) AcceptInvite(req AcceptInviteRequest) (AcceptInviteResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return AcceptInviteResponse{}, err
	}
	invite, ok := db.Invites[strings.TrimSpace(req.Token)]
	if !ok {
		return AcceptInviteResponse{}, errors.New("invite not found")
	}
	if invite.RevokedAt != "" {
		return AcceptInviteResponse{}, errors.New("invite was revoked")
	}
	if invite.AcceptedAt != "" {
		return AcceptInviteResponse{}, errors.New("invite was already accepted")
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, invite.ExpiresAt)
	if err != nil || !s.now().UTC().Before(expiresAt) {
		return AcceptInviteResponse{}, errors.New("invite expired")
	}
	email := normalizeEmail(req.Email)
	if email == "" || !strings.Contains(email, "@") {
		return AcceptInviteResponse{}, errors.New("valid email is required")
	}
	if invite.Email != email {
		return AcceptInviteResponse{}, errors.New("invite is for a different email")
	}
	user, ok := findUserByEmail(db, email)
	var session Session
	if ok {
		var found bool
		session, found = db.Sessions[sessionTokenHash(strings.TrimSpace(req.SessionToken))]
		expiry, parseErr := time.Parse(time.RFC3339Nano, session.ExpiresAt)
		if !found || session.UserID != user.ID || parseErr != nil || !s.now().UTC().Before(expiry) {
			return AcceptInviteResponse{}, ErrInviteAuthenticationRequired
		}
		session.Token = strings.TrimSpace(req.SessionToken)
		req.DeviceID = session.DeviceID
	}
	if !ok {
		user = User{ID: newID("usr"), Email: email, Name: strings.TrimSpace(req.Name), CreatedAt: s.timestamp()}
		db.Users[user.ID] = user
	}
	team, ok := db.Teams[invite.TeamID]
	if !ok {
		return AcceptInviteResponse{}, errors.New("team does not exist")
	}
	workspace, ok := db.Workspaces[invite.WorkspaceID]
	if !ok || workspace.TeamID != invite.TeamID {
		return AcceptInviteResponse{}, errors.New("workspace does not exist")
	}
	for _, existing := range db.Memberships {
		if existing.TeamID == invite.TeamID && existing.UserID == user.ID {
			return AcceptInviteResponse{}, errors.New("user is already a team member")
		}
	}
	membership := Membership{
		ID:        newID("mem"),
		TeamID:    invite.TeamID,
		UserID:    user.ID,
		Role:      "member",
		CreatedAt: s.timestamp(),
	}
	db.Memberships[membership.ID] = membership
	invite.AcceptedBy = user.ID
	invite.AcceptedAt = s.timestamp()
	db.Invites[invite.Token] = invite
	device := upsertDevice(db, s.timestamp, user.ID, team.ID, workspace.ID, req.DeviceID)
	if session.TokenHash == "" {
		session = newSession(s.timestamp, user.ID, req.DeviceID)
		db.Sessions[session.TokenHash] = session
	}
	response := AcceptInviteResponse{
		User:             user,
		Team:             team,
		Membership:       membership,
		Workspace:        workspace,
		Device:           device,
		AppConfig:        appConfigFor(user.Email, req.DeviceID, team, workspace),
		SessionToken:     session.Token,
		SessionExpiresAt: session.ExpiresAt,
	}
	return response, s.save(db)
}

func (s *Store) RequestLoginCode(req RequestLoginCodeRequest) (RequestLoginCodeResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return RequestLoginCodeResponse{}, err
	}
	email := normalizeEmail(req.Email)
	if email == "" || !strings.Contains(email, "@") {
		return RequestLoginCodeResponse{}, errors.New("valid email is required")
	}
	now := s.now().UTC()
	code := newNumericCode()
	loginCode := LoginCode{
		ID:        newID("code"),
		Email:     email,
		Code:      code,
		CreatedAt: now.Format(time.RFC3339Nano),
		ExpiresAt: now.Add(10 * time.Minute).Format(time.RFC3339Nano),
	}
	db.LoginCodes[loginCode.ID] = loginCode
	return RequestLoginCodeResponse{
		Email:     email,
		ExpiresAt: loginCode.ExpiresAt,
		DevCode:   code,
	}, s.save(db)
}

func (s *Store) VerifyLoginCode(req VerifyLoginCodeRequest) (LoginResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return LoginResponse{}, err
	}
	email := normalizeEmail(req.Email)
	if email == "" || !strings.Contains(email, "@") {
		return LoginResponse{}, errors.New("valid email is required")
	}
	user, ok := findUserByEmail(db, email)
	code := strings.TrimSpace(req.Code)
	if code == "" {
		return LoginResponse{}, errors.New("sign-in code is required")
	}
	now := s.now().UTC()
	var selected LoginCode
	selectedKey := ""
	for key, loginCode := range db.LoginCodes {
		if loginCode.Email != email || loginCode.UsedAt != "" || loginCode.Code != code {
			continue
		}
		expiresAt, err := time.Parse(time.RFC3339Nano, loginCode.ExpiresAt)
		if err != nil || now.After(expiresAt) {
			continue
		}
		if selectedKey == "" || loginCode.CreatedAt > selected.CreatedAt {
			selected = loginCode
			selectedKey = key
		}
	}
	if selectedKey == "" {
		return LoginResponse{}, errors.New("invalid or expired sign-in code")
	}
	selected.UsedAt = now.Format(time.RFC3339Nano)
	db.LoginCodes[selectedKey] = selected
	if !ok {
		user = User{
			ID:        newID("user"),
			Email:     email,
			CreatedAt: now.Format(time.RFC3339Nano),
		}
		db.Users[user.ID] = user
	}
	response, err := s.loginResponseForUser(db, user, req.DeviceID)
	if err != nil {
		return LoginResponse{}, err
	}
	session := newSession(s.timestamp, user.ID, req.DeviceID)
	db.Sessions[session.TokenHash] = session
	response.SessionToken = session.Token
	response.SessionExpiresAt = session.ExpiresAt
	return response, s.save(db)
}

func (s *Store) Login(req LoginRequest) (LoginResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return LoginResponse{}, err
	}
	email := normalizeEmail(req.Email)
	if email == "" || !strings.Contains(email, "@") {
		return LoginResponse{}, errors.New("valid email is required")
	}
	user, ok := findUserByEmail(db, email)
	if !ok {
		return LoginResponse{}, errors.New("account not found")
	}
	response, err := s.loginResponseForUser(db, user, req.DeviceID)
	if err != nil {
		return LoginResponse{}, err
	}
	return response, s.save(db)
}

func (s *Store) AuthenticateSession(token string) (Session, User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return Session{}, User{}, err
	}
	token = strings.TrimSpace(token)
	if token == "" {
		return Session{}, User{}, errors.New("session token is required")
	}
	session, ok := db.Sessions[sessionTokenHash(token)]
	if !ok {
		return Session{}, User{}, errors.New("session not found")
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, session.ExpiresAt)
	if err != nil || s.now().UTC().After(expiresAt) {
		return Session{}, User{}, errors.New("session expired")
	}
	user, ok := db.Users[session.UserID]
	if !ok {
		return Session{}, User{}, errors.New("session user not found")
	}
	session.LastSeenAt = s.timestamp()
	db.Sessions[session.TokenHash] = session
	return session, user, s.save(db)
}

func (s *Store) UserCanAccessTeam(userID, teamID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return false, err
	}
	for _, membership := range db.Memberships {
		if membership.UserID == userID && membership.TeamID == teamID {
			return true, nil
		}
	}
	return false, nil
}

func (s *Store) UserCanManageTeam(userID, teamID string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return false, err
	}
	return userHasTeamRole(db, userID, teamID, "owner"), nil
}

func (s *Store) UserCanManageInvite(userID, token string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return false, err
	}
	invite, ok := inviteForManagement(db, strings.TrimSpace(token))
	if !ok {
		return false, errors.New("invite not found")
	}
	return userHasTeamRole(db, userID, invite.TeamID, "owner"), nil
}

func inviteForManagement(db Database, identifier string) (TeamInvite, bool) {
	if invite, ok := db.Invites[identifier]; ok {
		return invite, true
	}
	for _, invite := range db.Invites {
		if invite.ID == identifier {
			return invite, true
		}
	}
	return TeamInvite{}, false
}

func userHasTeamRole(db Database, userID, teamID, role string) bool {
	for _, membership := range db.Memberships {
		if membership.UserID == userID && membership.TeamID == teamID && membership.Role == role {
			return true
		}
	}
	return false
}

func (s *Store) createSession(userID, deviceID string) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	db, err := s.load()
	if err != nil {
		return Session{}, err
	}
	if _, ok := db.Users[userID]; !ok {
		return Session{}, errors.New("session user not found")
	}
	session := newSession(s.timestamp, userID, deviceID)
	db.Sessions[session.TokenHash] = session
	return session, s.save(db)
}

func (s *Store) loginResponseForUser(db Database, user User, deviceID string) (LoginResponse, error) {
	var accounts []TeamAccount
	for _, membership := range db.Memberships {
		if membership.UserID != user.ID {
			continue
		}
		team, ok := db.Teams[membership.TeamID]
		if !ok {
			continue
		}
		var workspaces []Workspace
		for _, workspace := range db.Workspaces {
			if workspace.TeamID == team.ID {
				workspaces = append(workspaces, workspace)
			}
		}
		sort.Slice(workspaces, func(i, j int) bool { return workspaces[i].Name < workspaces[j].Name })
		for _, workspace := range workspaces {
			device := upsertDevice(db, s.timestamp, user.ID, team.ID, workspace.ID, deviceID)
			appConfig := appConfigFor(user.Email, deviceID, team, workspace)
			accounts = append(accounts, TeamAccount{
				Team:       team,
				Membership: membership,
				Workspace:  workspace,
				Device:     device,
				AppConfig:  appConfig,
			})
		}
	}
	sort.Slice(accounts, func(i, j int) bool {
		if accounts[i].Team.Name == accounts[j].Team.Name {
			return accounts[i].Workspace.Name < accounts[j].Workspace.Name
		}
		return accounts[i].Team.Name < accounts[j].Team.Name
	})
	appConfigs := make([]AppConfig, 0, len(accounts))
	for _, account := range accounts {
		appConfigs = append(appConfigs, account.AppConfig)
	}
	return LoginResponse{User: user, Teams: accounts, AppConfigs: appConfigs}, nil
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

func newToken() string {
	return "supadrive_" + strings.TrimRight(base64.RawURLEncoding.EncodeToString(randomBytes(24)), "=")
}

func newNumericCode() string {
	value, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		panic(err)
	}
	return fmt.Sprintf("%06d", value.Int64())
}

func newSession(timestamp func() string, userID, deviceID string) Session {
	now := timestamp()
	nowTime, err := time.Parse(time.RFC3339Nano, now)
	if err != nil {
		nowTime = time.Now().UTC()
	}
	token := "covesecret_" + strings.TrimRight(base64.RawURLEncoding.EncodeToString(randomBytes(32)), "=")
	expiresAt := nowTime.Add(30 * 24 * time.Hour).Format(time.RFC3339Nano)
	return Session{
		ID:         newID("ses"),
		Token:      token,
		TokenHash:  sessionTokenHash(token),
		UserID:     userID,
		DeviceID:   strings.TrimSpace(deviceID),
		CreatedAt:  now,
		ExpiresAt:  expiresAt,
		LastSeenAt: now,
	}
}

func sessionTokenHash(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return hex.EncodeToString(sum[:])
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
