package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"supadrive/internal/filemutation"
	"supadrive/internal/pincache"
	"supadrive/internal/storagegrant"
	"supadrive/internal/syncworker"
)

const supadriveAccountSessionService = "com.supadrive.account-session"

type storageGrantConfig struct {
	BaseURL       string
	TeamID        string
	WorkspaceID   string
	FileSpaceID   string
	DeviceID      string
	ControlKey    string
	PriorityKey   string
	ObjectPrefix  string
	UploadLimiter *pincache.RateLimiter
}

type storageGrantRequest = storagegrant.Request
type storageGrantResponse = storagegrant.Response

type grantObjectStore struct {
	grants *storagegrant.Client
}

type grantReadURLSigner struct {
	grants *storagegrant.Client
}

func newStorageGrantClient(config storageGrantConfig) (*storagegrant.Client, error) {
	missing := missingStorageGrantConfig(config)
	if len(missing) > 0 {
		return nil, fmt.Errorf("storage grants require %s", strings.Join(missing, ", "))
	}
	token, err := supadriveSessionToken(config.DeviceID)
	if err != nil {
		return nil, err
	}
	return storagegrant.New(storagegrant.Config{
		BaseURL:       config.BaseURL,
		SessionToken:  token,
		TeamID:        config.TeamID,
		WorkspaceID:   config.WorkspaceID,
		FileSpaceID:   config.FileSpaceID,
		DeviceID:      config.DeviceID,
		ControlKey:    config.ControlKey,
		PriorityKey:   config.PriorityKey,
		ObjectPrefix:  config.ObjectPrefix,
		UploadLimiter: config.UploadLimiter,
	})
}

func newFileMutationClient(config storageGrantConfig) (*filemutation.Client, error) {
	missing := missingStorageGrantConfig(config)
	if len(missing) > 0 {
		return nil, fmt.Errorf("filespace mutations require %s", strings.Join(missing, ", "))
	}
	token, err := supadriveSessionToken(config.DeviceID)
	if err != nil {
		return nil, err
	}
	return filemutation.NewClient(filemutation.Config{
		BaseURL:       config.BaseURL,
		SessionToken:  token,
		TeamID:        config.TeamID,
		WorkspaceID:   config.WorkspaceID,
		FileSpaceID:   config.FileSpaceID,
		UploadLimiter: config.UploadLimiter,
	})
}

func missingStorageGrantConfig(config storageGrantConfig) []string {
	values := []struct {
		name  string
		value string
	}{
		{"--api-base-url", config.BaseURL},
		{"--team-id", config.TeamID},
		{"--workspace-id", config.WorkspaceID},
		{"--file-space-id", config.FileSpaceID},
		{"--device-id", config.DeviceID},
		{"--control-key", config.ControlKey},
		{"--priority-key", config.PriorityKey},
		{"--write-object-prefix", config.ObjectPrefix},
	}
	var missing []string
	for _, value := range values {
		if strings.TrimSpace(value.value) == "" {
			missing = append(missing, value.name)
		}
	}
	return missing
}

func supadriveSessionToken(deviceID string) (string, error) {
	if token := strings.TrimSpace(os.Getenv("SUPADRIVE_SYNC_SESSION_TOKEN")); token != "" {
		return token, nil
	}
	account := fmt.Sprintf("%s.sessionToken", strings.TrimSpace(deviceID))
	if account == ".sessionToken" {
		return "", errors.New("storage grants require a device ID")
	}
	out, err := exec.Command("/usr/bin/security", "find-generic-password", "-s", supadriveAccountSessionService, "-a", account, "-w").Output()
	if err != nil {
		return "", errors.New("Supadrive session token is unavailable; sign in to Supadrive again")
	}
	token := strings.TrimSpace(string(out))
	if token == "" {
		return "", errors.New("Supadrive session token is unavailable; sign in to Supadrive again")
	}
	return token, nil
}

func (store grantObjectStore) HeadObject(ctx context.Context, bucket, key string) (syncworker.ObjectHead, error) {
	return store.grants.HeadObject(ctx, bucket, key)
}

func (store grantObjectStore) GetObject(ctx context.Context, bucket, key string) ([]byte, error) {
	return store.grants.GetObject(ctx, bucket, key)
}

func (store grantObjectStore) PutObject(ctx context.Context, bucket, key, contentType string, data []byte) error {
	return store.grants.PutObject(ctx, bucket, key, contentType, data)
}

func (signer grantReadURLSigner) PresignGetObject(ctx context.Context, bucket, key string, expires time.Duration) (string, error) {
	return signer.grants.PresignGetObject(ctx, bucket, key, expires)
}
