package accountdb

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTeamInviteAcceptanceReturnsAppConfig(t *testing.T) {
	store := New(filepath.Join(t.TempDir(), "accounts.json"))
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com", Name: "Owner"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	team, workspace, membership, err := store.CreateTeam(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Design Team",
		Plan:        "Supadrive Pro",
		QuotaBytes:  100_000_000_000,
		Workspace:   "Design Files",
		Storage: StorageConfig{
			Mode:     "supadrive-hosted",
			Provider: "s3",
			Bucket:   "supadrive-dev-bucket",
			Region:   "us-east-1",
			Prefix:   "teams/design",
		},
	})
	if err != nil {
		t.Fatalf("CreateTeam: %v", err)
	}
	if membership.Role != "owner" {
		t.Fatalf("owner membership role = %q", membership.Role)
	}
	invite, err := store.CreateInvite(CreateInviteRequest{
		TeamID:      team.ID,
		WorkspaceID: workspace.ID,
		Email:       "friend@example.com",
		Role:        "member",
		CreatedBy:   owner.ID,
	})
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}
	accepted, err := store.AcceptInvite(AcceptInviteRequest{
		Token:    invite.Token,
		Email:    "friend@example.com",
		DeviceID: "mac-mini",
	})
	if err != nil {
		t.Fatalf("AcceptInvite: %v", err)
	}
	if accepted.User.Email != "friend@example.com" {
		t.Fatalf("accepted email = %q", accepted.User.Email)
	}
	if accepted.Team.ID != team.ID {
		t.Fatalf("accepted team = %q, want %q", accepted.Team.ID, team.ID)
	}
	if accepted.AppConfig.TenantID != team.ID {
		t.Fatalf("tenant id = %q, want team id %q", accepted.AppConfig.TenantID, team.ID)
	}
	if accepted.AppConfig.WorkspaceID != workspace.ID {
		t.Fatalf("workspace id = %q, want %q", accepted.AppConfig.WorkspaceID, workspace.ID)
	}
	if accepted.AppConfig.Bucket != "supadrive-dev-bucket" || accepted.AppConfig.Region != "us-east-1" {
		t.Fatalf("storage did not propagate: %+v", accepted.AppConfig)
	}
	if accepted.AppConfig.ControlKey == "" || accepted.AppConfig.PriorityKey == "" {
		t.Fatalf("control keys missing: %+v", accepted.AppConfig)
	}
	if accepted.AppConfig.DeviceID != "mac-mini" {
		t.Fatalf("device id = %q", accepted.AppConfig.DeviceID)
	}
	if accepted.Device == nil || accepted.Device.DeviceID != "mac-mini" {
		t.Fatalf("accepted device missing: %+v", accepted.Device)
	}
	if accepted.SessionToken == "" || accepted.SessionExpiresAt == "" {
		t.Fatalf("accepted invite missing session: %+v", accepted)
	}
	session, sessionUser, err := store.AuthenticateSession(accepted.SessionToken)
	if err != nil {
		t.Fatalf("AuthenticateSession accepted token: %v", err)
	}
	if session.UserID != accepted.User.ID || sessionUser.Email != accepted.User.Email {
		t.Fatalf("accepted session user mismatch session=%+v user=%+v", session, sessionUser)
	}
	_, _, _, devices, err := store.Team(team.ID)
	if err != nil {
		t.Fatalf("Team after accept: %v", err)
	}
	if len(devices) != 1 || devices[0].DeviceID != "mac-mini" || devices[0].UserID != accepted.User.ID {
		t.Fatalf("team devices = %+v", devices)
	}
	state, err := store.TeamState(team.ID)
	if err != nil {
		t.Fatalf("TeamState after accept: %v", err)
	}
	if len(state.Members) != 2 {
		t.Fatalf("team members = %+v", state.Members)
	}
	if state.Members[0].User.Email != "owner@example.com" || state.Members[0].Membership.Role != "owner" {
		t.Fatalf("owner member not first/resolved: %+v", state.Members)
	}
	if state.Members[1].User.Email != "friend@example.com" || len(state.Members[1].Devices) != 1 {
		t.Fatalf("accepted member/device not resolved: %+v", state.Members[1])
	}
}

func TestCreateTeamWithAppConfigPersistsWorkspaceStorage(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "accounts.json")
	store := New(dbPath)
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	created, err := store.CreateTeamWithAppConfig(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Editors",
		Workspace:   "Editorial",
		Storage: StorageConfig{
			Mode:        "supadrive-hosted",
			Provider:    "s3",
			Bucket:      "supadrive-team-bucket",
			Region:      "us-east-2",
			EndpointURL: "https://s3.example.test",
			Prefix:      "editorial/root",
		},
	}, owner.Email, "macbook-pro")
	if err != nil {
		t.Fatalf("CreateTeamWithAppConfig: %v", err)
	}
	if created.AppConfig.AccountEmail != "owner@example.com" {
		t.Fatalf("account email = %q", created.AppConfig.AccountEmail)
	}
	if created.AppConfig.TenantID != created.Team.ID {
		t.Fatalf("tenant id = %q, want %q", created.AppConfig.TenantID, created.Team.ID)
	}
	if created.AppConfig.WorkspaceID != created.Workspace.ID {
		t.Fatalf("workspace id = %q, want %q", created.AppConfig.WorkspaceID, created.Workspace.ID)
	}
	if created.AppConfig.Bucket != "supadrive-team-bucket" || created.AppConfig.Region != "us-east-2" {
		t.Fatalf("storage did not propagate: %+v", created.AppConfig)
	}
	if created.AppConfig.EndpointURL != "https://s3.example.test" || created.AppConfig.Prefix != "editorial/root" {
		t.Fatalf("endpoint/prefix did not propagate: %+v", created.AppConfig)
	}
	if created.AppConfig.ControlKey == "" || created.AppConfig.PriorityKey == "" {
		t.Fatalf("control keys missing: %+v", created.AppConfig)
	}
	if !strings.HasPrefix(created.AppConfig.ControlKey, "editorial/root/control/") ||
		!strings.HasPrefix(created.AppConfig.PriorityKey, "editorial/root/control/") ||
		!strings.HasPrefix(created.AppConfig.ObjectPrefix, "editorial/root/objects/") {
		t.Fatalf("workspace keys were not scoped under storage root: %+v", created.AppConfig)
	}
	fileSpace, err := store.CreateFileSpace(CreateFileSpaceRequest{
		TeamID:      created.Team.ID,
		WorkspaceID: created.Workspace.ID,
		Name:        "Editorial Cuts",
		CreatedBy:   owner.ID,
	}, owner.Email, "macbook-pro")
	if err != nil {
		t.Fatalf("CreateFileSpace: %v", err)
	}
	if fileSpace.FileSpace.Name != "Editorial Cuts" || fileSpace.FileSpace.WorkspaceID != created.Workspace.ID {
		t.Fatalf("created file space mismatch: %+v", fileSpace.FileSpace)
	}
	if fileSpace.AppConfig.FileSpaceID != fileSpace.FileSpace.ID || fileSpace.AppConfig.FileSpace != "Editorial Cuts" {
		t.Fatalf("file-space app config missing selection: %+v", fileSpace.AppConfig)
	}
	if fileSpace.AppConfig.ControlKey == created.AppConfig.ControlKey || !strings.Contains(fileSpace.AppConfig.ControlKey, "/file-spaces/") {
		t.Fatalf("file-space control key not scoped: %+v", fileSpace.AppConfig)
	}
	if !strings.HasPrefix(fileSpace.AppConfig.ControlKey, "editorial/root/control/") ||
		!strings.HasPrefix(fileSpace.AppConfig.PriorityKey, "editorial/root/control/") ||
		!strings.HasPrefix(fileSpace.AppConfig.ObjectPrefix, "editorial/root/objects/") {
		t.Fatalf("file-space keys were not scoped under storage root: %+v", fileSpace.AppConfig)
	}
	if fileSpace.AppConfig.Prefix != fileSpace.FileSpace.ObjectPrefix || fileSpace.AppConfig.ObjectPrefix != fileSpace.FileSpace.ObjectPrefix {
		t.Fatalf("file-space object prefix did not propagate: %+v / %+v", fileSpace.AppConfig, fileSpace.FileSpace)
	}
	if created.AppConfig.DeviceID != "macbook-pro" {
		t.Fatalf("device id = %q", created.AppConfig.DeviceID)
	}
	if created.Device == nil || created.Device.DeviceID != "macbook-pro" {
		t.Fatalf("created device missing: %+v", created.Device)
	}
	if created.SessionToken == "" || created.SessionExpiresAt == "" {
		t.Fatalf("created team missing session: %+v", created)
	}
	session, sessionUser, err := store.AuthenticateSession(created.SessionToken)
	if err != nil {
		t.Fatalf("AuthenticateSession created token: %v", err)
	}
	if session.UserID != owner.ID || sessionUser.ID != owner.ID {
		t.Fatalf("created session user mismatch session=%+v user=%+v", session, sessionUser)
	}
	canAccess, err := store.UserCanAccessTeam(owner.ID, created.Team.ID)
	if err != nil {
		t.Fatalf("UserCanAccessTeam owner: %v", err)
	}
	if !canAccess {
		t.Fatalf("owner cannot access created team")
	}
	team, workspaces, memberships, devices, err := store.Team(created.Team.ID)
	if err != nil {
		t.Fatalf("Team lookup: %v", err)
	}
	if team.Name != "Editors" || len(workspaces) != 1 || len(memberships) != 1 {
		t.Fatalf("persisted team mismatch team=%+v workspaces=%+v memberships=%+v", team, workspaces, memberships)
	}
	if len(devices) != 1 || devices[0].DeviceID != "macbook-pro" {
		t.Fatalf("persisted devices = %+v", devices)
	}
	if workspaces[0].Storage.Bucket != "supadrive-team-bucket" {
		t.Fatalf("persisted workspace storage = %+v", workspaces[0].Storage)
	}
	state, err := store.TeamState(created.Team.ID)
	if err != nil {
		t.Fatalf("TeamState after file-space create: %v", err)
	}
	if len(state.FileSpaces) != 1 || state.FileSpaces[0].Name != "Editorial Cuts" {
		t.Fatalf("team state file spaces = %+v", state.FileSpaces)
	}
	accountState, err := store.TeamStateForAccount(created.Team.ID, owner.Email, "second-mac")
	if err != nil {
		t.Fatalf("TeamStateForAccount after file-space create: %v", err)
	}
	if accountState.FileSpaces[0].AppConfig == nil || accountState.FileSpaces[0].AppConfig.FileSpaceID != fileSpace.FileSpace.ID {
		t.Fatalf("team state file-space app config missing: %+v", accountState.FileSpaces[0])
	}

	login, err := store.Login(LoginRequest{Email: "OWNER@example.com", DeviceID: "second-mac"})
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	if login.User.ID != owner.ID {
		t.Fatalf("login user = %q, want %q", login.User.ID, owner.ID)
	}
	if len(login.Teams) != 1 || len(login.AppConfigs) != 1 {
		t.Fatalf("login teams/app configs = %+v / %+v", login.Teams, login.AppConfigs)
	}
	if login.AppConfigs[0].WorkspaceID != created.Workspace.ID {
		t.Fatalf("login workspace id = %q, want %q", login.AppConfigs[0].WorkspaceID, created.Workspace.ID)
	}
	if login.AppConfigs[0].DeviceID != "second-mac" {
		t.Fatalf("login device id = %q", login.AppConfigs[0].DeviceID)
	}
	if login.Teams[0].Device == nil || login.Teams[0].Device.DeviceID != "second-mac" {
		t.Fatalf("login device missing: %+v", login.Teams[0].Device)
	}
	_, _, _, devices, err = store.Team(created.Team.ID)
	if err != nil {
		t.Fatalf("Team after login: %v", err)
	}
	if len(devices) != 2 {
		t.Fatalf("device count after second device login = %d devices=%+v", len(devices), devices)
	}
	if _, err := store.Login(LoginRequest{Email: "owner@example.com", DeviceID: "second-mac"}); err != nil {
		t.Fatalf("second Login: %v", err)
	}
	_, _, _, devices, err = store.Team(created.Team.ID)
	if err != nil {
		t.Fatalf("Team after duplicate login: %v", err)
	}
	if len(devices) != 2 {
		t.Fatalf("duplicate login created device, devices=%+v", devices)
	}

	code, err := store.RequestLoginCode(RequestLoginCodeRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("RequestLoginCode: %v", err)
	}
	if code.DevCode == "" || code.ExpiresAt == "" {
		t.Fatalf("login code response missing dev code/expires: %+v", code)
	}
	verified, err := store.VerifyLoginCode(VerifyLoginCodeRequest{
		Email:    "owner@example.com",
		Code:     code.DevCode,
		DeviceID: "verified-mac",
	})
	if err != nil {
		t.Fatalf("VerifyLoginCode: %v", err)
	}
	if verified.SessionToken == "" || verified.SessionExpiresAt == "" {
		t.Fatalf("verified login missing session: %+v", verified)
	}
	if len(verified.AppConfigs) != 1 || verified.AppConfigs[0].DeviceID != "verified-mac" {
		t.Fatalf("verified app config mismatch: %+v", verified.AppConfigs)
	}
	if _, _, err := store.AuthenticateSession(verified.SessionToken); err != nil {
		t.Fatalf("AuthenticateSession verified token: %v", err)
	}
	data, err := os.ReadFile(dbPath)
	if err != nil {
		t.Fatalf("read db: %v", err)
	}
	if strings.Contains(string(data), "supadrive_ses_") || strings.Contains(string(data), verified.SessionToken) {
		t.Fatalf("persisted database contains raw session token: %s", data)
	}
	if !strings.Contains(string(data), `"tokenHash"`) {
		t.Fatalf("persisted database missing session token hash: %s", data)
	}
	if _, err := store.VerifyLoginCode(VerifyLoginCodeRequest{Email: "owner@example.com", Code: code.DevCode}); err == nil {
		t.Fatalf("VerifyLoginCode reused an already-used code")
	}
}

func TestStoreVerifyLoginCodeCreatesAccountAfterEmailVerification(t *testing.T) {
	store := New(filepath.Join(t.TempDir(), "accounts.json"))
	code, err := store.RequestLoginCode(RequestLoginCodeRequest{Email: "NewPerson@Example.com"})
	if err != nil {
		t.Fatalf("RequestLoginCode: %v", err)
	}
	verified, err := store.VerifyLoginCode(VerifyLoginCodeRequest{
		Email:    "newperson@example.com",
		Code:     code.DevCode,
		DeviceID: "new-mac",
	})
	if err != nil {
		t.Fatalf("VerifyLoginCode: %v", err)
	}
	if verified.User.Email != "newperson@example.com" || verified.SessionToken == "" {
		t.Fatalf("verified account mismatch: %+v", verified)
	}
	if len(verified.Teams) != 0 {
		t.Fatalf("new verified account should not have teams: %+v", verified.Teams)
	}
}

func TestSQLiteStorePersistsAccountsTeamsInvitesAndHashedSessions(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "accounts.sqlite")
	store := NewSQLite(dbPath)
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	created, err := store.CreateTeamWithAppConfig(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "SQLite Team",
		Workspace:   "SQLite Space",
		Storage: StorageConfig{
			Mode:     "supadrive-hosted",
			Provider: "s3",
			Bucket:   "supadrive-sqlite-bucket",
			Region:   "us-east-1",
			Prefix:   "teams/sqlite",
		},
	}, owner.Email, "macbook")
	if err != nil {
		t.Fatalf("CreateTeamWithAppConfig: %v", err)
	}
	space, err := store.CreateFileSpace(CreateFileSpaceRequest{
		TeamID:      created.Team.ID,
		WorkspaceID: created.Workspace.ID,
		Name:        "SQLite Dailies",
		CreatedBy:   owner.ID,
	}, owner.Email, "macbook")
	if err != nil {
		t.Fatalf("CreateFileSpace: %v", err)
	}
	if space.AppConfig.FileSpace != "SQLite Dailies" || !strings.Contains(space.AppConfig.ControlKey, "/file-spaces/") {
		t.Fatalf("file-space app config mismatch: %+v", space.AppConfig)
	}
	invite, err := store.CreateInvite(CreateInviteRequest{
		TeamID:      created.Team.ID,
		WorkspaceID: created.Workspace.ID,
		Email:       "friend@example.com",
		Role:        "member",
		CreatedBy:   owner.ID,
	})
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}

	reopened := NewSQLite(dbPath)
	accepted, err := reopened.AcceptInvite(AcceptInviteRequest{
		Token:    invite.Token,
		Email:    "friend@example.com",
		DeviceID: "mac-mini",
	})
	if err != nil {
		t.Fatalf("AcceptInvite after reopen: %v", err)
	}
	if accepted.AppConfig.Bucket != "supadrive-sqlite-bucket" || accepted.AppConfig.DeviceID != "mac-mini" {
		t.Fatalf("accepted app config mismatch: %+v", accepted.AppConfig)
	}
	state, err := reopened.TeamState(created.Team.ID)
	if err != nil {
		t.Fatalf("TeamState after reopen: %v", err)
	}
	if len(state.Members) != 2 || len(state.Devices) != 2 {
		t.Fatalf("persisted team state members=%+v devices=%+v", state.Members, state.Devices)
	}
	if len(state.FileSpaces) != 1 || state.FileSpaces[0].Name != "SQLite Dailies" {
		t.Fatalf("persisted file spaces = %+v", state.FileSpaces)
	}
	if _, _, err := reopened.AuthenticateSession(accepted.SessionToken); err != nil {
		t.Fatalf("AuthenticateSession accepted sqlite token: %v", err)
	}
	assertSQLiteRowCount(t, dbPath, "account_users", 2)
	assertSQLiteRowCount(t, dbPath, "account_teams", 1)
	assertSQLiteRowCount(t, dbPath, "account_workspaces", 1)
	assertSQLiteRowCount(t, dbPath, "account_file_spaces", 1)
	assertSQLiteRowCount(t, dbPath, "account_memberships", 2)
	assertSQLiteRowCount(t, dbPath, "account_invites", 1)
	assertSQLiteRowCount(t, dbPath, "account_devices", 2)
	assertSQLiteRowCount(t, dbPath, "account_sessions", 2)
	data, err := os.ReadFile(dbPath)
	if err != nil {
		t.Fatalf("read sqlite db: %v", err)
	}
	if strings.Contains(string(data), accepted.SessionToken) || strings.Contains(string(data), "supadrive_ses_") {
		t.Fatalf("sqlite database contains raw session token")
	}
	if !strings.Contains(string(data), "tokenHash") {
		t.Fatalf("sqlite database missing token hash marker")
	}
}

func TestUpdateWorkspaceStoragePersistsAcrossSQLiteReopen(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "accounts.sqlite")
	store := NewSQLite(dbPath)
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	created, err := store.CreateTeamWithAppConfig(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Storage Team",
		Workspace:   "Storage Space",
		Storage: StorageConfig{
			Mode:     "supadrive-hosted",
			Provider: "s3",
			Bucket:   "initial-bucket",
			Region:   "us-east-1",
			Prefix:   "initial",
		},
	}, owner.Email, "macbook")
	if err != nil {
		t.Fatalf("CreateTeamWithAppConfig: %v", err)
	}
	controlKey := created.Workspace.ControlKey
	priorityKey := created.Workspace.PriorityKey

	updated, err := store.UpdateWorkspaceStorage(UpdateWorkspaceStorageRequest{
		TeamID:      created.Team.ID,
		WorkspaceID: created.Workspace.ID,
		Storage: StorageConfig{
			Mode:        "bring-your-own",
			Provider:    "s3",
			Bucket:      "updated-bucket",
			Region:      "us-west-2",
			EndpointURL: "https://s3-compatible.example.test",
			Prefix:      "updated/root",
		},
	})
	if err != nil {
		t.Fatalf("UpdateWorkspaceStorage: %v", err)
	}
	if updated.Storage.Bucket != "updated-bucket" || updated.Storage.Region != "us-west-2" {
		t.Fatalf("updated storage mismatch: %+v", updated.Storage)
	}
	if updated.ControlKey != controlKey || updated.PriorityKey != priorityKey {
		t.Fatalf("workspace control keys changed updated=%+v original control=%q priority=%q", updated, controlKey, priorityKey)
	}

	reopened := NewSQLite(dbPath)
	state, err := reopened.TeamState(created.Team.ID)
	if err != nil {
		t.Fatalf("TeamState after reopen: %v", err)
	}
	if len(state.Workspaces) != 1 {
		t.Fatalf("workspaces after reopen = %+v", state.Workspaces)
	}
	workspace := state.Workspaces[0]
	if workspace.Storage.Mode != "bring-your-own" ||
		workspace.Storage.Bucket != "updated-bucket" ||
		workspace.Storage.EndpointURL != "https://s3-compatible.example.test" ||
		workspace.Storage.Prefix != "updated/root" {
		t.Fatalf("workspace storage did not persist: %+v", workspace.Storage)
	}
	if workspace.ControlKey != controlKey || workspace.PriorityKey != priorityKey {
		t.Fatalf("workspace keys changed after reopen: %+v", workspace)
	}
}

func assertSQLiteRowCount(t *testing.T, dbPath, table string, want int) {
	t.Helper()
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open sqlite for %s: %v", table, err)
	}
	defer db.Close()
	var got int
	if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&got); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	if got != want {
		t.Fatalf("%s row count = %d, want %d", table, got, want)
	}
}

func TestInviteCannotBeAcceptedByDifferentEmail(t *testing.T) {
	store := New(filepath.Join(t.TempDir(), "accounts.json"))
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	team, workspace, _, err := store.CreateTeam(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Team",
		Storage: StorageConfig{
			Bucket: "bucket",
			Region: "us-west-2",
		},
	})
	if err != nil {
		t.Fatalf("CreateTeam: %v", err)
	}
	invite, err := store.CreateInvite(CreateInviteRequest{
		TeamID:      team.ID,
		WorkspaceID: workspace.ID,
		Email:       "allowed@example.com",
		CreatedBy:   owner.ID,
	})
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}
	if _, err := store.AcceptInvite(AcceptInviteRequest{Token: invite.Token, Email: "other@example.com"}); err == nil {
		t.Fatalf("AcceptInvite succeeded for wrong email")
	}
}

func TestInviteAuthorizationScopeAndExpiry(t *testing.T) {
	store := New(filepath.Join(t.TempDir(), "accounts.json"))
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	team, workspace, _, err := store.CreateTeam(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Team",
		Storage:     StorageConfig{Bucket: "bucket", Region: "us-west-2"},
	})
	if err != nil {
		t.Fatalf("CreateTeam: %v", err)
	}
	otherOwner, err := store.CreateUser(CreateUserRequest{Email: "other-owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser other owner: %v", err)
	}
	_, otherWorkspace, _, err := store.CreateTeam(CreateTeamRequest{
		OwnerUserID: otherOwner.ID,
		Name:        "Other Team",
		Storage:     StorageConfig{Bucket: "other-bucket", Region: "us-west-2"},
	})
	if err != nil {
		t.Fatalf("CreateTeam other: %v", err)
	}
	if _, err := store.CreateInvite(CreateInviteRequest{
		TeamID: team.ID, WorkspaceID: otherWorkspace.ID, Email: "cross@example.com", CreatedBy: owner.ID,
	}); err == nil {
		t.Fatal("CreateInvite accepted a workspace from another team")
	}
	if _, err := store.CreateInvite(CreateInviteRequest{
		TeamID: team.ID, WorkspaceID: workspace.ID, Email: "owner-invite@example.com", Role: "owner", CreatedBy: owner.ID,
	}); err == nil {
		t.Fatal("CreateInvite accepted an owner role")
	}
	if _, err := store.CreateInvite(CreateInviteRequest{
		TeamID: team.ID, WorkspaceID: workspace.ID, CreatedBy: owner.ID,
	}); err == nil {
		t.Fatal("CreateInvite accepted an empty email")
	}
	memberInvite, err := store.CreateInvite(CreateInviteRequest{
		TeamID: team.ID, WorkspaceID: workspace.ID, Email: "member@example.com", CreatedBy: owner.ID,
	})
	if err != nil {
		t.Fatalf("CreateInvite member: %v", err)
	}
	member, err := store.AcceptInvite(AcceptInviteRequest{Token: memberInvite.Token, Email: memberInvite.Email})
	if err != nil {
		t.Fatalf("AcceptInvite member: %v", err)
	}
	if _, err := store.CreateInvite(CreateInviteRequest{
		TeamID: team.ID, WorkspaceID: workspace.ID, Email: "forbidden@example.com", CreatedBy: member.User.ID,
	}); err == nil {
		t.Fatal("CreateInvite allowed a non-owner member")
	}
	expiring, err := store.CreateInvite(CreateInviteRequest{
		TeamID: team.ID, WorkspaceID: workspace.ID, Email: "expires@example.com", CreatedBy: owner.ID,
	})
	if err != nil {
		t.Fatalf("CreateInvite expiring: %v", err)
	}
	if expiring.ExpiresAt != now.Add(14*24*time.Hour).Format(time.RFC3339Nano) {
		t.Fatalf("invite expiry = %q", expiring.ExpiresAt)
	}
	now = now.Add(14 * 24 * time.Hour)
	if _, err := store.AcceptInvite(AcceptInviteRequest{Token: expiring.Token, Email: expiring.Email}); err == nil {
		t.Fatal("AcceptInvite accepted an expired invite")
	}
}

func TestInviteListingAndRevocation(t *testing.T) {
	store := New(filepath.Join(t.TempDir(), "accounts.json"))
	owner, err := store.CreateUser(CreateUserRequest{Email: "owner@example.com"})
	if err != nil {
		t.Fatalf("CreateUser owner: %v", err)
	}
	team, workspace, _, err := store.CreateTeam(CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Team",
		Storage: StorageConfig{
			Bucket: "bucket",
			Region: "us-west-2",
		},
	})
	if err != nil {
		t.Fatalf("CreateTeam: %v", err)
	}
	invite, err := store.CreateInvite(CreateInviteRequest{
		TeamID:      team.ID,
		WorkspaceID: workspace.ID,
		Email:       "friend@example.com",
		CreatedBy:   owner.ID,
	})
	if err != nil {
		t.Fatalf("CreateInvite: %v", err)
	}
	invites, err := store.ListInvites(team.ID)
	if err != nil {
		t.Fatalf("ListInvites: %v", err)
	}
	if len(invites) != 1 || invites[0].Token != "" || invites[0].ID != invite.ID || invites[0].RevokedAt != "" {
		t.Fatalf("invites before revoke = %+v", invites)
	}
	allowed, err := store.UserCanManageInvite(owner.ID, invite.ID)
	if err != nil || !allowed {
		t.Fatalf("owner cannot manage invite by ID: %v", err)
	}
	revoked, err := store.RevokeInvite(invite.ID)
	if err != nil {
		t.Fatalf("RevokeInvite: %v", err)
	}
	if revoked.RevokedAt == "" {
		t.Fatalf("revoked invite missing RevokedAt: %+v", revoked)
	}
	if _, err := store.AcceptInvite(AcceptInviteRequest{Token: invite.Token, Email: "friend@example.com"}); err == nil {
		t.Fatalf("AcceptInvite succeeded for revoked invite")
	}
	invites, err = store.ListInvites(team.ID)
	if err != nil {
		t.Fatalf("ListInvites after revoke: %v", err)
	}
	if len(invites) != 1 || invites[0].RevokedAt == "" {
		t.Fatalf("invites after revoke = %+v", invites)
	}
}
