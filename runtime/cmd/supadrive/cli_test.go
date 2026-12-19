//go:build !supadrive_cgofuse

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"supadrive/internal/crypto"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func mockJSONResp(status int, body any) *http.Response {
	data, _ := json.Marshal(body)
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(bytes.NewReader(data)),
	}
}

func testDeps(t *testing.T, rt roundTripFunc, env map[string]string) cliDeps {
	t.Helper()
	state := env["SUPADRIVE_STATE_DIR"]
	if state == "" {
		state = t.TempDir()
	}
	return cliDeps{
		httpClient: &http.Client{Transport: rt},
		getenv: func(k string) string {
			if k == "SUPADRIVE_STATE_DIR" {
				return state
			}
			return env[k]
		},
		unmount: func(string) error { return nil },
		mount: func(context.Context, *posixfs.Engine, string, mountOptions) (mountedFS, error) {
			return idleMount{}, nil
		},
	}
}

type idleMount struct{}

func (idleMount) Wait() {}

func (idleMount) Unmount() error { return nil }

func TestCLISubcommands(t *testing.T) {
	branch := "dev"
	size := uint64(42)
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/keys/me":
			return mockJSONResp(200, spaceapi.AccessKeyMe{
				ID:            "k1",
				Name:          "sandbox",
				TeamID:        "t1",
				WorkspaceID:   "w1",
				FileSpaceID:   "s1",
				BranchID:      &branch,
				Access:        "write",
				CaseSensitive: true,
			}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/branches":
			return mockJSONResp(200, spaceapi.ListBranchesResponse{
				Branches: []spaceapi.BranchSummary{{ID: "main", BaseRevision: 0, HeadRevision: 3}},
			}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/branches":
			return mockJSONResp(201, spaceapi.BranchSummary{ID: "feat", BaseRevision: 3, HeadRevision: 3}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/branches/feat/land":
			return mockJSONResp(200, spaceapi.LandBranchResult{Landed: true, Revision: 4, AppliedCount: 2, SourceBranchID: "feat", TargetBranchID: "main"}), nil
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/branches/feat":
			return mockJSONResp(200, spaceapi.DeleteBranchResponse{Deleted: true, ID: "feat"}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/keys":
			return mockJSONResp(200, spaceapi.ListKeysResponse{Keys: []spaceapi.AccessKeySummary{{ID: "k1", Name: "sandbox", Access: "write", KeyPrefix: "sd_k_abc"}}}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/keys":
			return mockJSONResp(201, spaceapi.CreatedAccessKey{AccessKeySummary: spaceapi.AccessKeySummary{ID: "k2", Name: "ci"}, Secret: "sd_k_new"}), nil
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/keys/k2":
			return mockJSONResp(200, spaceapi.RevokeKeyResponse{Revoked: true, ID: "k2"}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/files/versions":
			return mockJSONResp(200, spaceapi.ListVersionsResponse{ItemID: "i1", BranchID: "main", Versions: []spaceapi.FileVersionEntry{{Version: 2, Revision: 5, SizeBytes: &size}}}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files/revert":
			return mockJSONResp(200, spaceapi.CommitResult{Status: "committed", Revision: 6}), nil
		default:
			return mockJSONResp(404, map[string]string{"error": "not found"}), nil
		}
	})

	env := map[string]string{
		"SUPADRIVE_API_URL": "https://api.example",
		"SUPADRIVE_KEY":     "sd_k_tok",
	}

	cases := []struct {
		name     string
		args     []string
		contains string
	}{
		{"status json", []string{"status", "--json"}, `"fileSpaceID": "s1"`},
		{"branch list", []string{"branch", "list"}, "main"},
		{"branch create", []string{"branch", "create", "feat", "--from", "main"}, "created branch feat"},
		{"branch land json", []string{"branch", "land", "feat", "--strategy", "source_wins", "--json"}, `"landed": true`},
		{"branch delete", []string{"branch", "delete", "feat"}, "deleted branch feat"},
		{"key list", []string{"key", "list"}, "sd_k_abc"},
		{"key create", []string{"key", "create", "--name", "ci", "--access", "read"}, "sd_k_new"},
		{"key revoke", []string{"key", "revoke", "k2"}, "revoked key k2"},
		{"versions interspersed", []string{"versions", "/a.txt", "--branch", "main", "--json"}, `"version": 2`},
		{"revert", []string{"revert", "/a.txt", "--version", "2"}, "reverted /a.txt to version 2"},
		{"unmount json", []string{"unmount", "/mnt/space", "--json"}, `"unmounted": true`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var out, errBuf bytes.Buffer
			if err := run(tc.args, &out, &errBuf, testDeps(t, rt, env)); err != nil {
				t.Fatalf("run(%v) failed: %v (stderr=%s)", tc.args, err, errBuf.String())
			}
			if !strings.Contains(out.String(), tc.contains) {
				t.Fatalf("output %q does not contain %q", out.String(), tc.contains)
			}
		})
	}

	var out, errBuf bytes.Buffer
	if err := run([]string{"mount", "/mnt/space", "--read-only", "--json"}, &out, &errBuf, testDeps(t, rt, env)); err != nil {
		t.Fatalf("mount failed: %v", err)
	}
	if !strings.Contains(out.String(), `"readOnly": true`) {
		t.Fatalf("mount output unexpected: %s", out.String())
	}

	if err := run([]string{"status"}, &out, &errBuf, testDeps(t, rt, map[string]string{})); err == nil {
		t.Fatalf("expected error when API URL and key are missing")
	}
	if err := run([]string{"revert", "/a.txt"}, &out, &errBuf, testDeps(t, rt, env)); err == nil {
		t.Fatalf("expected error when --version is missing")
	}
}

func TestCLIKeygenAndMountEncryption(t *testing.T) {
	var out, errBuf bytes.Buffer
	if err := run([]string{"keygen"}, &out, &errBuf, testDeps(t, nil, map[string]string{})); err != nil {
		t.Fatalf("keygen failed: %v", err)
	}
	rawKey, err := base64.StdEncoding.DecodeString(strings.TrimSpace(out.String()))
	if err != nil || len(rawKey) != crypto.DEKLength {
		t.Fatalf("keygen produced invalid 32-byte key: %q err=%v", out.String(), err)
	}

	out.Reset()
	if err := run([]string{"keygen", "--json"}, &out, &errBuf, testDeps(t, nil, map[string]string{})); err != nil {
		t.Fatalf("keygen --json failed: %v", err)
	}
	var keyObj struct {
		KeyBase64 string `json:"keyBase64"`
	}
	if err := json.Unmarshal(out.Bytes(), &keyObj); err != nil || keyObj.KeyBase64 == "" {
		t.Fatalf("keygen --json invalid output: %q err=%v", out.String(), err)
	}

	e2eeKey := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x42}, 32))
	branch := "main"
	makeRT := func(info spaceapi.EncryptionKeyInfo) roundTripFunc {
		return func(r *http.Request) (*http.Response, error) {
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/v1/keys/me":
				return mockJSONResp(200, spaceapi.AccessKeyMe{
					ID:            "k1",
					TeamID:        "t1",
					WorkspaceID:   "w1",
					FileSpaceID:   "s1",
					BranchID:      &branch,
					Access:        "write",
					CaseSensitive: true,
				}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/files/encryption/key":
				return mockJSONResp(200, info), nil
			default:
				return mockJSONResp(404, map[string]string{"error": "not found"}), nil
			}
		}
	}
	env := map[string]string{
		"SUPADRIVE_API_URL": "https://api.example",
		"SUPADRIVE_KEY":     "sd_k_tok",
	}

	out.Reset()
	if err := run([]string{"mount", "/mnt/e2ee", "--json"}, &out, &errBuf, testDeps(t, makeRT(spaceapi.EncryptionKeyInfo{
		EncryptionMode: "client_e2ee",
		DekVersion:     1,
	}), env)); err == nil || !strings.Contains(err.Error(), "e2ee-key") {
		t.Fatalf("expected missing e2ee-key error, got %v", err)
	}

	out.Reset()
	if err := run([]string{"mount", "/mnt/e2ee", "--e2ee-key", e2eeKey, "--json"}, &out, &errBuf, testDeps(t, makeRT(spaceapi.EncryptionKeyInfo{
		EncryptionMode: "client_e2ee",
		DekVersion:     1,
	}), env)); err != nil {
		t.Fatalf("mount client_e2ee with key failed: %v", err)
	}
	if !strings.Contains(out.String(), `"encryptionMode": "client_e2ee"`) {
		t.Fatalf("expected client_e2ee in mount output: %s", out.String())
	}

	out.Reset()
	if err := run([]string{"mount", "/mnt/kms", "--json"}, &out, &errBuf, testDeps(t, makeRT(spaceapi.EncryptionKeyInfo{
		EncryptionMode: "managed_kms",
		DekVersion:     1,
		DekBase64:      e2eeKey,
	}), env)); err != nil {
		t.Fatalf("mount managed_kms failed: %v", err)
	}
	if !strings.Contains(out.String(), `"encryptionMode": "managed_kms"`) {
		t.Fatalf("expected managed_kms in mount output: %s", out.String())
	}
}
