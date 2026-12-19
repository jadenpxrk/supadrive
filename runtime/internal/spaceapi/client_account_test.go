package spaceapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestClientAccountEndpoints(t *testing.T) {
	const loginJSON = `{"user":{"id":"u1","email":"a@b.co","createdAt":"t"},"teams":[{"team":{"id":"t1","name":"Team","plan":"starter","quotaBytes":10,"createdAt":"t"},"workspace":{"id":"w1","teamID":"t1","name":"Main","createdAt":"t"},"appConfig":{"accountEmail":"a@b.co","tenantID":"t1","workspaceID":"w1","workspace":"Main"}}],"sessionToken":"sess","sessionExpiresAt":"later"}`
	var bodies = map[string]map[string]any{}
	var auth = map[string]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Method + " " + r.URL.Path
		auth[key] = r.Header.Get("Authorization")
		if r.Body != nil {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			bodies[key] = body
		}
		w.Header().Set("Content-Type", "application/json")
		switch key {
		case "POST /v1/login/code":
			_, _ = w.Write([]byte(`{"email":"a@b.co","expiresAt":"soon","devCode":"123456"}`))
		case "POST /v1/login/verify", "POST /v1/session/restore":
			_, _ = w.Write([]byte(loginJSON))
		case "GET /v1/teams/t1":
			_, _ = w.Write([]byte(`{"team":{"id":"t1","name":"Team","plan":"starter","quotaBytes":10,"createdAt":"t"},"workspaces":[{"id":"w1","teamID":"t1","name":"Main","createdAt":"t"}],"fileSpaces":[{"id":"s1","teamID":"t1","workspaceID":"w1","name":"docs","encryptionMode":"none","region":null,"kmsKeyArn":null,"createdAt":"t","appConfig":{"accountEmail":"a@b.co","tenantID":"t1","workspaceID":"w1","workspace":"Main","fileSpaceID":"s1","fileSpace":"docs"}}]}`))
		case "POST /v1/teams/t1/workspaces/w1/file-spaces":
			_, _ = w.Write([]byte(`{"fileSpace":{"id":"s2","teamID":"t1","workspaceID":"w1","name":"new","storageClass":"multi-zone","region":"us-east-1","createdAt":"t"},"appConfig":{"accountEmail":"a@b.co","tenantID":"t1","workspaceID":"w1","workspace":"Main","fileSpaceID":"s2"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	anon, err := New(Config{BaseURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	code, err := anon.LoginCode(ctx, "a@b.co")
	if err != nil || code.DevCode != "123456" || bodies["POST /v1/login/code"]["email"] != "a@b.co" {
		t.Fatalf("LoginCode: %+v err=%v body=%v", code, err, bodies["POST /v1/login/code"])
	}
	login, err := anon.LoginVerify(ctx, "a@b.co", "123456", "dev1")
	if err != nil || login.SessionToken != "sess" || len(login.Teams) != 1 || login.Teams[0].Workspace.ID != "w1" {
		t.Fatalf("LoginVerify: %+v err=%v", login, err)
	}
	if b := bodies["POST /v1/login/verify"]; b["code"] != "123456" || b["deviceID"] != "dev1" {
		t.Fatalf("LoginVerify body: %v", b)
	}
	session, err := New(Config{BaseURL: srv.URL, Token: "sess"})
	if err != nil {
		t.Fatal(err)
	}
	restored, err := session.RestoreSession(ctx, "dev1")
	if err != nil || restored.User.ID != "u1" || auth["POST /v1/session/restore"] != "Bearer sess" || bodies["POST /v1/session/restore"]["deviceID"] != "dev1" {
		t.Fatalf("RestoreSession: %+v err=%v auth=%q", restored, err, auth["POST /v1/session/restore"])
	}
	state, err := session.TeamState(ctx, "t1")
	if err != nil || len(state.FileSpaces) != 1 || state.FileSpaces[0].Name != "docs" || state.FileSpaces[0].AppConfig.FileSpaceID != "s1" || state.Workspaces[0].ID != "w1" {
		t.Fatalf("TeamState: %+v err=%v", state, err)
	}
	created, err := session.CreateFileSpace(ctx, "t1", "w1", CreateFileSpaceRequest{Name: "new", DeviceID: "dev1", StorageClass: "multi-zone", Region: "us-east-1", EncryptionMode: "none"})
	if err != nil || created.FileSpace.ID != "s2" || created.FileSpace.Region != "us-east-1" {
		t.Fatalf("CreateFileSpace: %+v err=%v", created, err)
	}
	if b := bodies["POST /v1/teams/t1/workspaces/w1/file-spaces"]; b["name"] != "new" || b["deviceID"] != "dev1" || b["storageClass"] != "multi-zone" {
		t.Fatalf("CreateFileSpace body: %v", b)
	}
	if _, err := session.TeamState(ctx, "missing"); err == nil {
		t.Fatal("expected error for unknown team")
	}
}
