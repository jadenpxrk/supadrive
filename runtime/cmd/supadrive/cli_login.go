//go:build !supadrive_cgofuse

package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type savedCredentials struct {
	API      string `json:"api"`
	Key      string `json:"key"`
	KeyID    string `json:"keyID,omitempty"`
	DeviceID string `json:"deviceID,omitempty"`
	SavedAt  string `json:"savedAt"`
}

func credentialsPath(deps cliDeps) (string, error) {
	dir, err := stateDir(deps)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "credentials.json"), nil
}

func loadCredentials(deps cliDeps) (*savedCredentials, error) {
	path, err := credentialsPath(deps)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var creds savedCredentials
	if err := json.Unmarshal(data, &creds); err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	return &creds, nil
}

func writePrivateJSON(path string, v any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func cmdLogin(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs := flag.NewFlagSet("login", flag.ContinueOnError)
	fs.SetOutput(stderr)
	accessKey := fs.Bool("access-key", false, "sign in with an access key")
	api := fs.String("api", deps.getenv("SUPADRIVE_API_URL"), "Supadrive API base URL")
	key := fs.String("key", "", "access key secret")
	jsonOut := fs.Bool("json", false, "output JSON")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if !*accessKey {
		return fmt.Errorf("login requires --access-key")
	}
	secret := strings.TrimSpace(*key)
	if secret == "" {
		secret = strings.TrimSpace(deps.getenv("SUPADRIVE_KEY"))
	}
	if secret == "" {
		secret = strings.TrimSpace(deps.getenv("SPACE_SECRET_ACCESS_KEY"))
	}
	if secret == "" {
		return fmt.Errorf("pass --key or set SUPADRIVE_KEY or SPACE_SECRET_ACCESS_KEY")
	}
	apiURL := strings.TrimSpace(*api)
	if apiURL == "" {
		if saved, err := loadCredentials(deps); err == nil {
			apiURL = saved.API
		}
	}
	if apiURL == "" {
		return fmt.Errorf("pass --api or set SUPADRIVE_API_URL")
	}
	cf := &commonFlags{api: apiURL, key: secret}
	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	me, err := client.KeyMe(context.Background())
	if err != nil {
		return fmt.Errorf("verify access key: %w", err)
	}
	keyID := strings.TrimSpace(deps.getenv("SPACE_ACCESS_KEY_ID"))
	if keyID == "" {
		keyID = me.ID
	}
	path, err := credentialsPath(deps)
	if err != nil {
		return err
	}
	if err := writePrivateJSON(path, savedCredentials{API: apiURL, Key: secret, KeyID: keyID, SavedAt: time.Now().UTC().Format(time.RFC3339)}); err != nil {
		return fmt.Errorf("save credentials: %w", err)
	}
	if *jsonOut {
		return writeJSON(stdout, map[string]any{"loggedIn": true, "keyID": keyID, "name": me.Name, "teamID": me.TeamID, "workspaceID": me.WorkspaceID, "fileSpaceID": me.FileSpaceID, "access": me.Access, "credentialsPath": path})
	}
	_, _ = fmt.Fprintf(stdout, "logged in with access key %s (%s, access=%s)\ncredentials saved to %s\n", me.Name, keyID, me.Access, path)
	return nil
}
