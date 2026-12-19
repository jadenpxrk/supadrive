//go:build !supadrive_cgofuse

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"text/tabwriter"
	"time"

	"supadrive/internal/hostproxy"
	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

func cmdHost(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) < 2 || args[0] != "token" {
		return fmt.Errorf("host requires subcommand: token create, token list, token revoke")
	}
	sub, rest := args[1], args[2:]
	dir, err := stateDir(deps)
	if err != nil {
		return err
	}
	ctx := context.Background()
	switch sub {
	case "create":
		fs, jsonOut := simpleFlags("host token create", stderr)
		name := fs.String("name", "", "token name")
		readOnly := fs.Bool("read-only", false, "allow reads only")
		ttl := fs.Duration("ttl", 12*time.Hour, "token lifetime (0 for no expiry)")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("host token create requires <mountpoint>")
		}
		ttlRaw := ""
		if *ttl > 0 {
			ttlRaw = ttl.String()
		}
		_, raw, err := mountctl.CreateHostToken(ctx, dir, fs.Arg(0), mountctl.HostTokenRequest{Name: *name, ReadOnly: *readOnly, TTL: ttlRaw})
		if err != nil {
			return err
		}
		var tf hostproxy.TokenFile
		if err := json.Unmarshal(raw, &tf); err != nil {
			return err
		}
		if *jsonOut {
			return writeJSON(stdout, tf)
		}
		access := "read-write"
		if tf.ReadOnly {
			access = "read-only"
		}
		_, _ = fmt.Fprintf(stdout, "created %s host token %s\nurl: %s\ntoken: %s\n", access, tf.ID, tf.URL, tf.Token)
		if tf.ExpiresAt != nil {
			_, _ = fmt.Fprintf(stdout, "expires: %s\n", tf.ExpiresAt.Format(time.RFC3339))
		}
		_, _ = fmt.Fprintln(stdout, "save the --json output as a token file for supadrive remote mount --token-file")
		return nil

	case "list":
		fs, jsonOut := simpleFlags("host token list", stderr)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("host token list requires <mountpoint>")
		}
		raw, err := mountctl.ListHostTokens(ctx, dir, fs.Arg(0))
		if err != nil {
			return err
		}
		var tokens []hostproxy.Token
		if err := json.Unmarshal(raw, &tokens); err != nil {
			return err
		}
		if *jsonOut {
			return writeJSON(stdout, map[string]any{"tokens": tokens})
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "ID\tNAME\tACCESS\tEXPIRES\tREVOKED")
		for _, t := range tokens {
			access := "read-write"
			if t.ReadOnly {
				access = "read-only"
			}
			expires := "-"
			if t.ExpiresAt != nil {
				expires = t.ExpiresAt.Format(time.RFC3339)
			}
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%t\n", t.ID, t.Name, access, expires, t.Revoked)
		}
		return tw.Flush()

	case "revoke":
		fs, jsonOut := simpleFlags("host token revoke", stderr)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 2 {
			return fmt.Errorf("host token revoke requires <mountpoint> <tokenID>")
		}
		if err := mountctl.RevokeHostToken(ctx, dir, fs.Arg(0), fs.Arg(1)); err != nil {
			return err
		}
		if *jsonOut {
			return writeJSON(stdout, map[string]any{"revoked": true, "id": fs.Arg(1)})
		}
		_, _ = fmt.Fprintf(stdout, "revoked host token %s\n", fs.Arg(1))
		return nil

	default:
		return fmt.Errorf("unknown host token subcommand %q", sub)
	}
}

func cmdRemote(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("remote requires subcommand: mount, list, unmount")
	}
	sub, rest := args[0], args[1:]
	switch sub {
	case "mount":
		return cmdRemoteMount(rest, stdout, stderr, deps)
	case "list":
		fs, jsonOut := simpleFlags("remote list", stderr)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		dir, err := stateDir(deps)
		if err != nil {
			return err
		}
		mounts, err := mountctl.ListMounts(context.Background(), dir)
		if err != nil {
			return err
		}
		remote := []mountctl.MountInfo{}
		for _, m := range mounts {
			if m.Remote {
				remote = append(remote, m)
			}
		}
		if *jsonOut {
			return writeJSON(stdout, map[string]any{"mounts": remote})
		}
		if len(remote) == 0 {
			_, _ = fmt.Fprintln(stdout, "no remote mounts")
			return nil
		}
		return printMounts(stdout, remote)
	case "unmount":
		fs, jsonOut := simpleFlags("remote unmount", stderr)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("remote unmount requires <mountpoint>")
		}
		return unmountTarget(fs.Arg(0), *jsonOut, stdout, deps)
	default:
		return fmt.Errorf("unknown remote subcommand %q", sub)
	}
}

func cmdRemoteMount(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, jsonOut := simpleFlags("remote mount", stderr)
	tokenFile := fs.String("token-file", "", "host token file")
	cacheDir := fs.String("cache-dir", "", "local cache directory")
	readOnly := fs.Bool("read-only", false, "mount read-only")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("remote mount requires exactly one <mountpoint>")
	}
	if *tokenFile == "" {
		return fmt.Errorf("remote mount requires --token-file PATH")
	}
	tf, err := hostproxy.ReadTokenFile(*tokenFile)
	if err != nil {
		return err
	}
	client, err := spaceapi.New(spaceapi.Config{BaseURL: tf.URL, Token: tf.Token, HTTPClient: deps.httpClient})
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	me, err := client.KeyMe(ctx)
	if err != nil {
		return fmt.Errorf("connect to host %s: %w", tf.URL, err)
	}
	effectiveRO := *readOnly || tf.ReadOnly || me.Access == "read"
	effectiveCache := *cacheDir
	if effectiveCache == "" {
		effectiveCache = filepath.Join(os.TempDir(), "supadrive-remote-cache", me.ID)
	}
	mountpoint := fs.Arg(0)
	engine, err := posixfs.New(posixfs.Options{
		Backend:       client,
		CacheDir:      effectiveCache,
		ReadOnly:      effectiveRO,
		CaseSensitive: me.CaseSensitive,
		TeamID:        me.TeamID,
		WorkspaceID:   me.WorkspaceID,
		FileSpaceID:   me.FileSpaceID,
		KeyID:         me.ID,
		OnCutoff: func(reason string) {
			_, _ = fmt.Fprintf(stderr, "supadrive: host access to %s ended (%s), unmounting\n", mountpoint, reason)
			cancel()
		},
	})
	if err != nil {
		return err
	}
	return runMountSession(ctx, cancel, stdout, stderr, deps, mountSession{
		engine: engine,
		info: mountctl.MountInfo{
			Mountpoint: mountpoint,
			SpaceID:    me.FileSpaceID,
			ReadOnly:   effectiveRO,
			Remote:     true,
			HostURL:    tf.URL,
		},
		caseSens: me.CaseSensitive,
		jsonOut:  *jsonOut,
		summary:  map[string]any{"remote": true, "cacheDir": effectiveCache},
	})
}
