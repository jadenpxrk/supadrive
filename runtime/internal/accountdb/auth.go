package accountdb

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"
	"time"
)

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
	token := "supadrive_ses_" + strings.TrimRight(base64.RawURLEncoding.EncodeToString(randomBytes(32)), "=")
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
