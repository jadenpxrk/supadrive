//go:build !supadrive_cgofuse

package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
	"supadrive/internal/tui"
)

func runTUI(stdout io.Writer, deps cliDeps) error {
	dir, err := stateDir(deps)
	if err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	creds := tui.Credentials{API: deps.getenv("SUPADRIVE_API_URL")}
	if saved, err := loadCredentials(deps); err == nil {
		creds = tui.Credentials{API: saved.API, Token: saved.Key, KeyID: saved.KeyID, DeviceID: saved.DeviceID}
	}
	if creds.DeviceID == "" {
		buf := make([]byte, 8)
		_, _ = rand.Read(buf)
		creds.DeviceID = "cli-" + hex.EncodeToString(buf)
	}
	credsPath, err := credentialsPath(deps)
	if err != nil {
		return err
	}
	model := tui.New(tui.Deps{
		NewClient: func(apiURL, token, teamID, workspaceID, fileSpaceID string) (tui.API, error) {
			return spaceapi.New(spaceapi.Config{BaseURL: apiURL, Token: token, TeamID: teamID, WorkspaceID: workspaceID, FileSpaceID: fileSpaceID, HTTPClient: deps.httpClient})
		},
		SaveCredentials: func(c tui.Credentials) error {
			return writePrivateJSON(credsPath, savedCredentials{API: c.API, Key: c.Token, KeyID: c.KeyID, DeviceID: c.DeviceID, SavedAt: time.Now().UTC().Format(time.RFC3339)})
		},
		ListMounts: func(ctx context.Context) ([]mountctl.MountInfo, error) { return mountctl.ListMounts(ctx, dir) },
		Unmount: func(ctx context.Context, target string) (mountctl.UnmountResult, error) {
			return mountctl.RequestUnmount(ctx, dir, target)
		},
		Trim: func(ctx context.Context, target string) (mountctl.TrimResult, error) {
			return mountctl.RequestTrim(ctx, dir, target)
		},
		Prefetch: func(ctx context.Context, target string) (posixfs.PrefetchStats, error) {
			return mountctl.RequestPrefetch(ctx, dir, target, "/", false)
		},
		LaunchMount: func(args, env []string) error {
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return err
			}
			return tui.LaunchDetached(filepath.Join(dir, "tui-mounts.log"), args, env)
		},
		ParseExpires: parseExpiresIn,
		MountRoot:    filepath.Join(home, "Supadrive"),
	}, creds)
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGHUP)
	defer cancel()
	return tui.Run(ctx, os.Stdin, stdout, model)
}
