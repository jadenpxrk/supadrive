package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"supadrive/internal/accountdb"
)

func TestDefaultAccountStoreIsSQLite(t *testing.T) {
	t.Setenv("SUPADRIVE_ACCOUNT_STORE", "")
	t.Setenv("SUPADRIVE_ACCOUNT_DB", "")

	if got := defaultStoreKind(); got != "sqlite" {
		t.Fatalf("defaultStoreKind = %q, want sqlite", got)
	}
	if got := filepath.Base(defaultStorePath(defaultStoreKind())); got != "Account.sqlite" && got != "supadrive-account.sqlite" {
		t.Fatalf("defaultStorePath = %q, want sqlite database path", got)
	}
}

func TestDefaultAccountStoreCanBeOverriddenToJSON(t *testing.T) {
	t.Setenv("SUPADRIVE_ACCOUNT_STORE", "json")
	t.Setenv("SUPADRIVE_ACCOUNT_DB", "")

	if got := defaultStoreKind(); got != "json" {
		t.Fatalf("defaultStoreKind override = %q, want json", got)
	}
	if got := filepath.Base(defaultStorePath(defaultStoreKind())); got != "Account.local.json" && got != "supadrive-account-db.json" {
		t.Fatalf("defaultStorePath override = %q, want json database path", got)
	}
}

func TestExplicitAccountDBPathOverridesSQLiteDefault(t *testing.T) {
	t.Setenv("SUPADRIVE_ACCOUNT_STORE", "")
	dbPath := filepath.Join(t.TempDir(), "custom.sqlite")
	t.Setenv("SUPADRIVE_ACCOUNT_DB", dbPath)

	if got := defaultStorePath(defaultStoreKind()); got != dbPath {
		t.Fatalf("defaultStorePath env override = %q, want %q", got, dbPath)
	}
}

func TestSelectedDBPathUsesStoreDefaultUnlessFlagWasVisited(t *testing.T) {
	t.Setenv("SUPADRIVE_ACCOUNT_STORE", "")
	t.Setenv("SUPADRIVE_ACCOUNT_DB", "")

	flags := flagSetForSelectedDBPath(t)
	if got := selectedDBPath(flags, "sqlite", "ignored.sqlite"); filepath.Base(got) != "Account.sqlite" && filepath.Base(got) != "supadrive-account.sqlite" {
		t.Fatalf("selectedDBPath default = %q, want sqlite default", got)
	}

	explicitPath := filepath.Join(t.TempDir(), "explicit.sqlite")
	flags = flagSetForSelectedDBPath(t)
	if err := flags.Set("db", explicitPath); err != nil {
		t.Fatal(err)
	}
	if got := selectedDBPath(flags, "sqlite", explicitPath); got != explicitPath {
		t.Fatalf("selectedDBPath explicit = %q, want %q", got, explicitPath)
	}
}

func flagSetForSelectedDBPath(t *testing.T) *flag.FlagSet {
	t.Helper()
	flags := flag.NewFlagSet("test", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.String("db", "", "")
	return flags
}

func TestAccountServerTeamInviteFlow(t *testing.T) {
	handler := newServerWithConfig(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")), serverConfig{
		returnLoginCodes: true,
	})

	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{
		Email: "owner@example.com",
		Name:  "Owner",
	})
	created := postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Video Team",
		Workspace:   "Video Library",
		DeviceID:    "owner-mac",
		Storage: accountdb.StorageConfig{
			Bucket: "bucket",
			Region: "us-east-1",
		},
	})
	if created.AppConfig.AccountEmail != "owner@example.com" {
		t.Fatalf("created app config account email = %q", created.AppConfig.AccountEmail)
	}
	if created.AppConfig.Workspace != "Video Library" || created.AppConfig.Bucket != "bucket" {
		t.Fatalf("created app config missing workspace/storage: %+v", created.AppConfig)
	}
	if created.Device == nil || created.Device.DeviceID != "owner-mac" {
		t.Fatalf("created device missing: %+v", created.Device)
	}
	if created.SessionToken == "" || created.SessionExpiresAt == "" {
		t.Fatalf("created team missing session: %+v", created)
	}
	assertStatus(t, handler, http.MethodPost, "/v1/login", accountdb.LoginRequest{
		Email:    "owner@example.com",
		DeviceID: "owner-mac",
	}, "", http.StatusForbidden)
	code := postJSON[accountdb.RequestLoginCodeResponse](t, handler, "/v1/login/code", accountdb.RequestLoginCodeRequest{
		Email: "owner@example.com",
	})
	if code.DevCode == "" {
		t.Fatalf("login code missing dev code: %+v", code)
	}
	verified := postJSON[accountdb.LoginResponse](t, handler, "/v1/login/verify", accountdb.VerifyLoginCodeRequest{
		Email:    "owner@example.com",
		Code:     code.DevCode,
		DeviceID: "owner-mac",
	})
	if verified.SessionToken == "" || verified.SessionExpiresAt == "" || len(verified.AppConfigs) != 1 {
		t.Fatalf("verified login missing session/app config: %+v", verified)
	}
	assertStatus(t, handler, http.MethodPost, "/v1/session/restore", accountdb.RestoreSessionRequest{DeviceID: "owner-mac"}, "", http.StatusUnauthorized)
	restored := postJSONAuth[accountdb.LoginResponse](t, handler, "/v1/session/restore", verified.SessionToken, accountdb.RestoreSessionRequest{
		DeviceID: "restored-mac",
	})
	if restored.SessionToken != "" || restored.SessionExpiresAt == "" {
		t.Fatalf("restore should return session expiry but not a fresh token: %+v", restored)
	}
	if len(restored.AppConfigs) != 1 || restored.AppConfigs[0].TenantID != created.Team.ID || restored.AppConfigs[0].DeviceID != "restored-mac" {
		t.Fatalf("restored app config mismatch: %+v", restored.AppConfigs)
	}
	assertStatus(t, handler, http.MethodGet, "/v1/teams/"+created.Team.ID, nil, "", http.StatusUnauthorized)
	fileSpacePath := "/v1/teams/" + created.Team.ID + "/workspaces/" + created.Workspace.ID + "/file-spaces"
	assertStatus(t, handler, http.MethodPost, fileSpacePath, accountdb.CreateFileSpaceRequest{Name: "Client Reviews"}, "", http.StatusUnauthorized)
	fileSpace := postJSONAuth[accountdb.CreateFileSpaceResponse](t, handler, fileSpacePath, verified.SessionToken, accountdb.CreateFileSpaceRequest{
		Name: "Client Reviews",
	})
	if fileSpace.FileSpace.Name != "Client Reviews" || fileSpace.FileSpace.TeamID != created.Team.ID {
		t.Fatalf("created file space mismatch: %+v", fileSpace.FileSpace)
	}
	if fileSpace.AppConfig.FileSpaceID != fileSpace.FileSpace.ID ||
		fileSpace.AppConfig.FileSpace != "Client Reviews" ||
		fileSpace.AppConfig.ControlKey == created.AppConfig.ControlKey ||
		fileSpace.AppConfig.DeviceID != "owner-mac" {
		t.Fatalf("created file-space app config mismatch: %+v", fileSpace.AppConfig)
	}
	invite := postJSONAuth[accountdb.TeamInvite](t, handler, "/v1/teams/"+created.Team.ID+"/invites", verified.SessionToken, accountdb.CreateInviteRequest{
		Email: "friend@example.com",
	})
	invites := getJSONAuth[invitesResponse](t, handler, "/v1/teams/"+created.Team.ID+"/invites", verified.SessionToken)
	if len(invites.Invites) != 1 || invites.Invites[0].Token != "" || invites.Invites[0].ID != invite.ID {
		t.Fatalf("listed invites = %+v", invites.Invites)
	}
	accepted := postJSON[accountdb.AcceptInviteResponse](t, handler, "/v1/invites/"+invite.Token+"/accept", accountdb.AcceptInviteRequest{
		Email:    "friend@example.com",
		DeviceID: "macbook",
	})
	if accepted.AppConfig.Workspace != "Video Library" {
		t.Fatalf("workspace = %q", accepted.AppConfig.Workspace)
	}
	if accepted.AppConfig.ControlKey == "" {
		t.Fatalf("control key missing")
	}
	if accepted.SessionToken == "" || accepted.SessionExpiresAt == "" {
		t.Fatalf("accepted invite missing session: %+v", accepted)
	}
	details := getJSONAuth[teamDetailsResponse](t, handler, "/v1/teams/"+created.Team.ID, verified.SessionToken)
	if len(details.Devices) != 3 {
		t.Fatalf("team devices = %+v", details.Devices)
	}
	if len(details.FileSpaces) != 1 || details.FileSpaces[0].Name != "Client Reviews" {
		t.Fatalf("team file spaces = %+v", details.FileSpaces)
	}
	if details.FileSpaces[0].AppConfig == nil || details.FileSpaces[0].AppConfig.FileSpaceID != details.FileSpaces[0].ID {
		t.Fatalf("team file-space app config missing: %+v", details.FileSpaces[0])
	}
	if len(details.Members) != 2 {
		t.Fatalf("team members = %+v", details.Members)
	}
	if details.Members[0].User.Email != "owner@example.com" || details.Members[1].User.Email != "friend@example.com" {
		t.Fatalf("resolved members = %+v", details.Members)
	}

	revocable := postJSONAuth[accountdb.TeamInvite](t, handler, "/v1/teams/"+created.Team.ID+"/invites", verified.SessionToken, accountdb.CreateInviteRequest{
		Email: "other@example.com",
	})
	revoked := deleteJSONAuth[accountdb.TeamInvite](t, handler, "/v1/invites/"+revocable.Token, verified.SessionToken)
	if revoked.RevokedAt == "" {
		t.Fatalf("revoked invite missing RevokedAt: %+v", revoked)
	}
}

func TestAccountServerCreateTeamUsesManagedStorageDefault(t *testing.T) {
	handler := newServerWithConfig(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")), serverConfig{
		defaultStorage: accountdb.StorageConfig{
			Mode:        "supadrive-hosted",
			Provider:    "s3",
			Bucket:      "supadrive-managed-private-beta",
			Region:      "us-east-1",
			EndpointURL: "https://s3.example.test",
			Prefix:      "private-beta",
		},
	})
	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{
		Email: "owner@example.com",
	})
	created := postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Managed Storage Team",
		Workspace:   "Managed Storage Space",
		DeviceID:    "owner-mac",
	})
	if created.AppConfig.Bucket != "supadrive-managed-private-beta" ||
		created.AppConfig.Region != "us-east-1" ||
		created.AppConfig.EndpointURL != "https://s3.example.test" ||
		created.AppConfig.Prefix != "private-beta" {
		t.Fatalf("managed storage defaults did not apply: %+v", created.AppConfig)
	}
	if created.Workspace.Storage.Mode != "supadrive-hosted" || created.Workspace.Storage.Provider != "s3" {
		t.Fatalf("managed storage mode/provider mismatch: %+v", created.Workspace.Storage)
	}
	if created.SessionToken == "" {
		t.Fatalf("managed storage create team missing session")
	}
}

func TestInviteCannotBeUsedToTakeOverExistingAccount(t *testing.T) {
	store := accountdb.New(filepath.Join(t.TempDir(), "accounts.json"))
	handler := newServerWithConfig(store, serverConfig{returnLoginCodes: true})
	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{Email: "owner@example.com"})
	team := postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID, Name: "Inviting team", DeviceID: "owner-device",
		Storage: accountdb.StorageConfig{Bucket: "bucket", Region: "us-east-1"},
	})
	invitePath := "/v1/teams/" + team.Team.ID + "/invites"
	memberInvite := postJSONAuth[accountdb.TeamInvite](t, handler, invitePath, team.SessionToken, accountdb.CreateInviteRequest{Email: "member@example.com"})
	member := postJSON[accountdb.AcceptInviteResponse](t, handler, "/v1/invites/"+memberInvite.Token+"/accept", accountdb.AcceptInviteRequest{
		Email: memberInvite.Email, DeviceID: "member-device",
	})
	code := postJSON[accountdb.RequestLoginCodeResponse](t, handler, "/v1/login/code", accountdb.RequestLoginCodeRequest{Email: "victim@example.com"})
	victim := postJSON[accountdb.LoginResponse](t, handler, "/v1/login/verify", accountdb.VerifyLoginCodeRequest{
		Email: code.Email, Code: code.DevCode, DeviceID: "victim-device",
	})
	invite := postJSONAuth[accountdb.TeamInvite](t, handler, invitePath, team.SessionToken, accountdb.CreateInviteRequest{Email: code.Email})
	assertStatus(t, handler, http.MethodGet, invitePath, nil, member.SessionToken, http.StatusForbidden)
	acceptPath := "/v1/invites/" + invite.Token + "/accept"
	request := accountdb.AcceptInviteRequest{Email: invite.Email, DeviceID: "victim-device"}
	assertStatus(t, handler, http.MethodPost, acceptPath, request, "", http.StatusUnauthorized)
	assertStatus(t, handler, http.MethodPost, acceptPath, request, member.SessionToken, http.StatusUnauthorized)
	assertStatus(t, handler, http.MethodPost, acceptPath, map[string]string{
		"email": invite.Email, "sessionToken": victim.SessionToken,
	}, "", http.StatusUnauthorized)
	accepted := postJSONAuth[accountdb.AcceptInviteResponse](t, handler, acceptPath, victim.SessionToken, request)
	if accepted.User.ID != victim.User.ID || accepted.Team.ID != team.Team.ID {
		t.Fatal("authenticated invite acceptance joined the wrong account or team")
	}
	if accepted.SessionToken != victim.SessionToken || accepted.SessionExpiresAt != victim.SessionExpiresAt {
		t.Fatal("accepting an invite should reuse the authenticated session")
	}
}

func TestAccountServerProductDefaultsDisableDevLoginShortcuts(t *testing.T) {
	handler := newServer(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")))
	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{
		Email: "owner@example.com",
	})
	_ = postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Private Team",
		DeviceID:    "owner-mac",
		Storage: accountdb.StorageConfig{
			Bucket: "bucket",
			Region: "us-east-1",
		},
	})
	assertStatus(t, handler, http.MethodPost, "/v1/login", accountdb.LoginRequest{
		Email:    "owner@example.com",
		DeviceID: "owner-mac",
	}, "", http.StatusForbidden)
	assertStatus(t, handler, http.MethodPost, "/v1/login/code", accountdb.RequestLoginCodeRequest{
		Email: "owner@example.com",
	}, "", http.StatusServiceUnavailable)
}

func TestAccountServerRejectsOversizedAndTrailingJSON(t *testing.T) {
	handler := newServerWithConfig(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")), serverConfig{
		returnLoginCodes: true,
	})

	oversized := `{"email":"` + strings.Repeat("a", maximumJSONBodyBytes) + `@example.com"}`
	request := httptest.NewRequest(http.MethodPost, "/v1/login/code", strings.NewReader(oversized))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized response status = %d, want %d", response.Code, http.StatusRequestEntityTooLarge)
	}

	request = httptest.NewRequest(http.MethodPost, "/v1/login/code", strings.NewReader(`{"email":"owner@example.com"}{}`))
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("trailing JSON response status = %d, want %d", response.Code, http.StatusBadRequest)
	}
}

func TestAccountServerWebhookDeliversLoginCodeWithoutEcho(t *testing.T) {
	var delivered struct {
		Email     string `json:"email"`
		Code      string `json:"code"`
		ExpiresAt string `json:"expiresAt"`
	}
	webhook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Fatalf("webhook method = %s", r.Method)
		}
		if err := json.NewDecoder(r.Body).Decode(&delivered); err != nil {
			t.Fatalf("decode webhook: %v", err)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer webhook.Close()

	handler := newServerWithConfig(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")), serverConfig{
		codeDelivery: webhookLoginCodeDelivery{url: webhook.URL, client: webhook.Client()},
	})
	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{
		Email: "owner@example.com",
	})
	_ = postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Private Team",
		DeviceID:    "owner-mac",
		Storage: accountdb.StorageConfig{
			Bucket: "bucket",
			Region: "us-east-1",
		},
	})
	code := postJSON[accountdb.RequestLoginCodeResponse](t, handler, "/v1/login/code", accountdb.RequestLoginCodeRequest{
		Email: "owner@example.com",
	})
	if code.DevCode != "" {
		t.Fatalf("product-default login code response exposed dev code: %+v", code)
	}
	if delivered.Email != "owner@example.com" || delivered.Code == "" || delivered.ExpiresAt == "" {
		t.Fatalf("webhook delivery missing fields: %+v", delivered)
	}
	verified := postJSON[accountdb.LoginResponse](t, handler, "/v1/login/verify", accountdb.VerifyLoginCodeRequest{
		Email:    "owner@example.com",
		Code:     delivered.Code,
		DeviceID: "owner-mac",
	})
	if verified.SessionToken == "" || len(verified.AppConfigs) != 1 {
		t.Fatalf("webhook-delivered code did not verify: %+v", verified)
	}
}

func TestAccountServerWebhookDeliversTeamInvite(t *testing.T) {
	var delivered struct {
		Email         string `json:"email"`
		Token         string `json:"token"`
		Role          string `json:"role"`
		TeamID        string `json:"teamID"`
		TeamName      string `json:"teamName"`
		WorkspaceID   string `json:"workspaceID"`
		WorkspaceName string `json:"workspaceName"`
		CreatedBy     string `json:"createdBy"`
		CreatedAt     string `json:"createdAt"`
	}
	webhook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Fatalf("webhook method = %s", r.Method)
		}
		if err := json.NewDecoder(r.Body).Decode(&delivered); err != nil {
			t.Fatalf("decode webhook: %v", err)
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer webhook.Close()

	handler := newServerWithConfig(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")), serverConfig{
		returnLoginCodes: true,
		inviteDelivery:   webhookTeamInviteDelivery{url: webhook.URL, client: webhook.Client()},
	})
	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{
		Email: "owner@example.com",
	})
	created := postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Invite Team",
		Workspace:   "Invite Space",
		DeviceID:    "owner-mac",
		Storage: accountdb.StorageConfig{
			Bucket: "bucket",
			Region: "us-east-1",
		},
	})
	code := postJSON[accountdb.RequestLoginCodeResponse](t, handler, "/v1/login/code", accountdb.RequestLoginCodeRequest{
		Email: "owner@example.com",
	})
	verified := postJSON[accountdb.LoginResponse](t, handler, "/v1/login/verify", accountdb.VerifyLoginCodeRequest{
		Email:    "owner@example.com",
		Code:     code.DevCode,
		DeviceID: "owner-mac",
	})
	invite := postJSONAuth[accountdb.TeamInvite](t, handler, "/v1/teams/"+created.Team.ID+"/invites", verified.SessionToken, accountdb.CreateInviteRequest{
		Email: "friend@example.com",
	})
	if delivered.Email != "friend@example.com" || delivered.Token != invite.Token || delivered.Role != "member" {
		t.Fatalf("delivered invite mismatch invite=%+v delivered=%+v", invite, delivered)
	}
	if delivered.TeamID != created.Team.ID || delivered.TeamName != "Invite Team" {
		t.Fatalf("delivered team mismatch: %+v", delivered)
	}
	if delivered.WorkspaceID != created.Workspace.ID || delivered.WorkspaceName != "Invite Space" {
		t.Fatalf("delivered workspace mismatch: %+v", delivered)
	}
	if delivered.CreatedAt == "" || delivered.CreatedBy == "" {
		t.Fatalf("delivered invite missing audit fields: %+v", delivered)
	}
}

func TestAccountServerUpdatesWorkspaceStorageWithTeamSession(t *testing.T) {
	handler := newServerWithConfig(accountdb.New(filepath.Join(t.TempDir(), "accounts.json")), serverConfig{
		returnLoginCodes: true,
		defaultStorage: accountdb.StorageConfig{
			Mode:     "supadrive-hosted",
			Provider: "s3",
			Bucket:   "default-bucket",
			Region:   "us-east-1",
		},
	})
	owner := postJSON[accountdb.User](t, handler, "/v1/users", accountdb.CreateUserRequest{
		Email: "owner@example.com",
	})
	created := postJSON[accountdb.CreateTeamResponse](t, handler, "/v1/teams", accountdb.CreateTeamRequest{
		OwnerUserID: owner.ID,
		Name:        "Storage Team",
		Workspace:   "Storage Space",
		DeviceID:    "owner-mac",
	})
	code := postJSON[accountdb.RequestLoginCodeResponse](t, handler, "/v1/login/code", accountdb.RequestLoginCodeRequest{
		Email: "owner@example.com",
	})
	verified := postJSON[accountdb.LoginResponse](t, handler, "/v1/login/verify", accountdb.VerifyLoginCodeRequest{
		Email:    "owner@example.com",
		Code:     code.DevCode,
		DeviceID: "owner-mac",
	})

	path := "/v1/teams/" + created.Team.ID + "/workspaces/" + created.Workspace.ID + "/storage"
	assertStatus(t, handler, http.MethodPatch, path, accountdb.UpdateWorkspaceStorageRequest{
		Storage: accountdb.StorageConfig{Bucket: "updated-bucket", Region: "us-west-2"},
	}, "", http.StatusUnauthorized)

	updated := patchJSONAuth[accountdb.Workspace](t, handler, path, verified.SessionToken, accountdb.UpdateWorkspaceStorageRequest{
		Storage: accountdb.StorageConfig{
			Mode:        "bring-your-own",
			Provider:    "s3",
			Bucket:      "updated-bucket",
			Region:      "us-west-2",
			EndpointURL: "https://storage.example.test",
			Prefix:      "teams/storage",
		},
	})
	if updated.Storage.Mode != "bring-your-own" ||
		updated.Storage.Bucket != "updated-bucket" ||
		updated.Storage.EndpointURL != "https://storage.example.test" ||
		updated.Storage.Prefix != "teams/storage" {
		t.Fatalf("updated workspace storage mismatch: %+v", updated.Storage)
	}
	if updated.ControlKey != created.Workspace.ControlKey || updated.PriorityKey != created.Workspace.PriorityKey {
		t.Fatalf("workspace control keys changed updated=%+v created=%+v", updated, created.Workspace)
	}

	details := getJSONAuth[teamDetailsResponse](t, handler, "/v1/teams/"+created.Team.ID, verified.SessionToken)
	if len(details.Workspaces) != 1 {
		t.Fatalf("team details workspaces = %+v", details.Workspaces)
	}
	if details.Workspaces[0].Storage.Bucket != "updated-bucket" || details.Workspaces[0].Storage.Region != "us-west-2" {
		t.Fatalf("team state did not reflect updated storage: %+v", details.Workspaces[0].Storage)
	}
	restored := postJSONAuth[accountdb.LoginResponse](t, handler, "/v1/session/restore", verified.SessionToken, accountdb.RestoreSessionRequest{
		DeviceID: "restored-mac",
	})
	if len(restored.AppConfigs) != 1 ||
		restored.AppConfigs[0].Bucket != "updated-bucket" ||
		restored.AppConfigs[0].EndpointURL != "https://storage.example.test" ||
		restored.AppConfigs[0].DeviceID != "restored-mac" {
		t.Fatalf("restored app config did not reflect updated storage: %+v", restored.AppConfigs)
	}
}

type teamDetailsResponse struct {
	Team        accountdb.Team         `json:"team"`
	Workspaces  []accountdb.Workspace  `json:"workspaces"`
	FileSpaces  []accountdb.FileSpace  `json:"fileSpaces"`
	Memberships []accountdb.Membership `json:"memberships"`
	Members     []accountdb.TeamMember `json:"members"`
	Devices     []accountdb.Device     `json:"devices"`
}

type invitesResponse struct {
	Invites []accountdb.TeamInvite `json:"invites"`
}

func postJSON[T any](t *testing.T, handler http.Handler, path string, body any) T {
	return postJSONAuth[T](t, handler, path, "", body)
}

func postJSONAuth[T any](t *testing.T, handler http.Handler, path, token string, body any) T {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST %s status=%d body=%s", path, rec.Code, rec.Body.String())
	}
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v body=%s", path, err, rec.Body.String())
	}
	return out
}

func getJSON[T any](t *testing.T, handler http.Handler, path string) T {
	return getJSONAuth[T](t, handler, path, "")
}

func getJSONAuth[T any](t *testing.T, handler http.Handler, path, token string) T {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s status=%d body=%s", path, rec.Code, rec.Body.String())
	}
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v body=%s", path, err, rec.Body.String())
	}
	return out
}

func patchJSONAuth[T any](t *testing.T, handler http.Handler, path, token string, body any) T {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	req := httptest.NewRequest(http.MethodPatch, path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH %s status=%d body=%s", path, rec.Code, rec.Body.String())
	}
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v body=%s", path, err, rec.Body.String())
	}
	return out
}

func deleteJSON[T any](t *testing.T, handler http.Handler, path string) T {
	return deleteJSONAuth[T](t, handler, path, "")
}

func deleteJSONAuth[T any](t *testing.T, handler http.Handler, path, token string) T {
	t.Helper()
	req := httptest.NewRequest(http.MethodDelete, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("DELETE %s status=%d body=%s", path, rec.Code, rec.Body.String())
	}
	var out T
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v body=%s", path, err, rec.Body.String())
	}
	return out
}

func assertStatus(t *testing.T, handler http.Handler, method, path string, body any, token string, want int) {
	t.Helper()
	var reader *bytes.Reader
	if body == nil {
		reader = bytes.NewReader(nil)
	} else {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		reader = bytes.NewReader(data)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != want {
		t.Fatalf("%s %s status=%d want=%d body=%s", method, path, rec.Code, want, rec.Body.String())
	}
}
