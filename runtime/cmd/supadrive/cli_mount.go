//go:build !supadrive_cgofuse

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"supadrive/internal/crypto"
	"supadrive/internal/hostproxy"
	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

const unmountWaitLimit = 10 * time.Second

type mountOptions struct {
	ReadOnly   bool
	AllowOther bool
	Debug      bool
}

type mountedFS interface {
	Wait()
	Unmount() error
}

func parseSize(raw string) (int64, error) {
	s := strings.ToUpper(strings.TrimSpace(raw))
	s = strings.TrimSuffix(strings.TrimSuffix(s, "B"), "I")
	mult := int64(1)
	switch {
	case strings.HasSuffix(s, "K"):
		mult, s = 1024, strings.TrimSuffix(s, "K")
	case strings.HasSuffix(s, "M"):
		mult, s = 1024*1024, strings.TrimSuffix(s, "M")
	case strings.HasSuffix(s, "G"):
		mult, s = 1024*1024*1024, strings.TrimSuffix(s, "G")
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid size %q", raw)
	}
	return n * mult, nil
}

type mountSession struct {
	engine      *posixfs.Engine
	info        mountctl.MountInfo
	allowOther  bool
	debug       bool
	wait        bool
	observe     bool
	observeAddr string
	host        bool
	hostAddr    string
	caseSens    bool
	jsonOut     bool
	summary     map[string]any
}

type hostTokenAdapter struct {
	tokens *hostproxy.TokenManager
	url    string
}

func (h hostTokenAdapter) CreateToken(name string, readOnly bool, ttl time.Duration) (any, error) {
	tok, err := h.tokens.Create(name, readOnly, ttl)
	if err != nil {
		return nil, err
	}
	return hostproxy.TokenFile{URL: h.url, Token: tok.Secret, ID: tok.ID, Name: tok.Name, ReadOnly: tok.ReadOnly, ExpiresAt: tok.ExpiresAt}, nil
}

func (h hostTokenAdapter) ListTokens() any {
	return h.tokens.List()
}

func (h hostTokenAdapter) RevokeToken(id string) error {
	return h.tokens.Revoke(id)
}

func runMountSession(ctx context.Context, cancel context.CancelFunc, stdout, stderr io.Writer, deps cliDeps, s mountSession) error {
	engine := s.engine
	defer func() { _ = engine.Close() }()
	if s.wait {
		if _, err := engine.Readdir(ctx, posixfs.RootIno); err != nil {
			return fmt.Errorf("load root folder: %w", err)
		}
	}
	mounted, err := deps.mount(ctx, engine, s.info.Mountpoint, mountOptions{
		ReadOnly:   s.info.ReadOnly,
		AllowOther: s.allowOther,
		Debug:      s.debug,
	})
	if err != nil {
		return err
	}
	if s.observe {
		obs, err := mountctl.StartObserve(s.observeAddr, func() any {
			st := engine.Stats()
			return struct {
				posixfs.EngineStats
				Mountpoint string `json:"mountpoint"`
			}{st, s.info.Mountpoint}
		})
		if err != nil {
			_ = mounted.Unmount()
			return fmt.Errorf("start observe server: %w", err)
		}
		defer obs.Close()
		s.info.ObserveURL = obs.URL()
	}
	var hostTokens mountctl.HostTokens
	if s.host {
		tokens := hostproxy.NewTokenManager()
		srv := hostproxy.New(hostproxy.Options{
			Engine:        engine,
			Tokens:        tokens,
			FileSpaceID:   s.info.SpaceID,
			Branch:        s.info.Branch,
			CaseSensitive: s.caseSens,
			ReadOnly:      s.info.ReadOnly,
		})
		url, err := srv.Start(s.hostAddr)
		if err != nil {
			_ = mounted.Unmount()
			return fmt.Errorf("start host server: %w", err)
		}
		defer srv.Close()
		s.info.HostURL = url
		hostTokens = hostTokenAdapter{tokens: tokens, url: url}
	}
	dir, err := stateDir(deps)
	if err != nil {
		_ = mounted.Unmount()
		return err
	}
	unmountedDone := make(chan struct{})
	onUnmount := func() {
		cancel()
		select {
		case <-unmountedDone:
		case <-time.After(unmountWaitLimit):
		}
	}
	ctl, err := mountctl.Register(dir, s.info, engine, mountctl.ServeOptions{OnUnmount: onUnmount, Host: hostTokens})
	if err != nil {
		_ = mounted.Unmount()
		return err
	}
	defer ctl.Close()
	info := ctl.Info()

	if s.jsonOut {
		out := map[string]any{
			"mounted":    true,
			"id":         info.ID,
			"mountpoint": info.Mountpoint,
			"branch":     info.Branch,
			"readOnly":   info.ReadOnly,
		}
		if info.ObserveURL != "" {
			out["observeURL"] = info.ObserveURL
		}
		if info.HostURL != "" {
			out["hostURL"] = info.HostURL
		}
		for k, v := range s.summary {
			out[k] = v
		}
		_ = writeJSON(stdout, out)
	} else {
		_, _ = fmt.Fprintf(stdout, "mounted %s (branch=%s read-only=%t)\n", info.Mountpoint, info.Branch, info.ReadOnly)
		if info.Remote {
			_, _ = fmt.Fprintf(stdout, "remote host: %s\n", info.HostURL)
		}
		if info.ObserveURL != "" {
			_, _ = fmt.Fprintf(stdout, "activity: %s\n", info.ObserveURL)
		}
		if s.host {
			_, _ = fmt.Fprintf(stdout, "hosting at %s (create tokens with supadrive host token create %s)\n", info.HostURL, info.Mountpoint)
		}
	}

	go func() {
		<-ctx.Done()
		_ = mounted.Unmount()
	}()
	mounted.Wait()
	close(unmountedDone)
	cancel()
	if err := engine.Close(); err != nil {
		return fmt.Errorf("upload pending changes: %w", err)
	}
	if reason := engine.AccessCutoff(); reason != "" {
		_, _ = fmt.Fprintf(stderr, "supadrive: %s was disconnected (%s)\n", info.Mountpoint, reason)
	}
	return nil
}

func cmdMount(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("mount", stderr, deps)
	branch := fs.String("branch", "", "branch name")
	cacheDir := fs.String("cache-dir", "", "local cache directory")
	cacheMaxMB := fs.Int("cache-max-mb", 512, "maximum clean disk cache size in MiB (0 or less disables eviction)")
	packSize := fs.String("pack-size", "4M", "small-file pack size from 1M to 64M")
	e2eeKeyRaw := fs.String("e2ee-key", deps.getenv("SUPADRIVE_E2EE_KEY"), "base64 32-byte key for client_e2ee drives")
	readOnly := fs.Bool("read-only", false, "mount read-only")
	allowOther := fs.Bool("allow-other", false, "allow other users to access mount")
	debug := fs.Bool("debug", false, "enable FUSE debug logging")
	wait := fs.Bool("wait", false, "wait until the root folder is loaded before reporting the mount")
	observe := fs.Bool("observe", false, "serve a local activity page")
	observeAddr := fs.String("observe-addr", "127.0.0.1:0", "listen address for --observe")
	host := fs.Bool("host", false, "share this mount with host tokens")
	hostAddr := fs.String("host-addr", "127.0.0.1:0", "listen address for --host")
	syncMode := fs.String("sync-mode", "", "fsync durability mode: memory (default for --s3) or durable (default for API)")
	pollInterval := fs.Duration("poll-interval", 0, "metadata poll interval when SSE is unavailable")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	var mountpoint string
	switch {
	case fs.NArg() == 2 && strings.HasPrefix(strings.TrimSpace(fs.Arg(0)), "s3://") && strings.TrimSpace(cf.s3URL) == "":
		cf.s3URL = fs.Arg(0)
		mountpoint = fs.Arg(1)
	case fs.NArg() == 1:
		mountpoint = fs.Arg(0)
	default:
		return fmt.Errorf("mount requires <mountpoint> (or s3://BUCKET/PREFIX <mountpoint>)")
	}
	switch *syncMode {
	case "", "memory", "durable":
	default:
		return fmt.Errorf("invalid --sync-mode %q (expected memory or durable)", *syncMode)
	}
	packBytes, err := parseSize(*packSize)
	if err != nil {
		return err
	}
	if packBytes < posixfs.MinPackBytes || packBytes > posixfs.MaxPackBytes {
		return fmt.Errorf("--pack-size must be between 1M and 64M")
	}

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	isS3 := strings.TrimSpace(cf.s3URL) != ""
	relaxedFsync := *syncMode == "memory"
	effectivePoll := *pollInterval
	if isS3 {
		relaxedFsync = *syncMode != "durable"
		if effectivePoll == 0 {
			effectivePoll = 250 * time.Millisecond
		}
	}

	effectiveBranch := *branch
	caseSensitive := true
	teamID, workspaceID, spaceID := cf.teamID, cf.workspaceID, cf.fileSpaceID
	effectiveRO := *readOnly
	keyID := ""
	encMode := "none"
	var encKey []byte
	var encKeyVersion int
	var backend spaceapi.Backend
	var apiClient *spaceapi.Client
	var me *spaceapi.AccessKeyMe

	if isS3 {
		s3Backend, err := openS3Backend(ctx, cf, deps)
		if err != nil {
			return err
		}
		me, err = s3Backend.KeyMe(ctx)
		if err != nil {
			return err
		}
		backend = s3Backend
		teamID, workspaceID, spaceID = "", "", ""
		if effectiveBranch == "" {
			effectiveBranch = "main"
		}
		if strings.TrimSpace(*e2eeKeyRaw) != "" {
			encKey, err = clientE2EEKey(deps, "", *e2eeKeyRaw)
			if err != nil {
				return err
			}
			encMode = "client_e2ee"
			encKeyVersion = 1
		}
	} else {
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		backend = client
		apiClient = client
		if isAccessKey(cf.key) {
			me, err = client.KeyMe(ctx)
			if err != nil {
				return err
			}
		}
	}
	if me != nil {
		keyID = me.ID
		caseSensitive = me.CaseSensitive
		if teamID == "" {
			teamID = me.TeamID
		}
		if workspaceID == "" {
			workspaceID = me.WorkspaceID
		}
		if spaceID == "" {
			spaceID = me.FileSpaceID
		}
		if effectiveBranch == "" && me.BranchID != nil {
			effectiveBranch = *me.BranchID
		}
		if me.Access == "read" {
			effectiveRO = true
		}
	}
	if apiClient != nil {
		keyInfo, err := apiClient.EncryptionKey(ctx)
		if err != nil {
			if !isEndpointUnsupported(err) {
				return err
			}
		} else if keyInfo != nil && keyInfo.EncryptionMode != "" {
			encMode = keyInfo.EncryptionMode
			switch encMode {
			case "managed_kms":
				if keyInfo.DekBase64 != "" {
					encKey, err = decodeEncryptionKey(keyInfo.DekBase64)
					if err != nil {
						return fmt.Errorf("invalid managed_kms key from server: %w", err)
					}
					encKeyVersion = keyInfo.DekVersion
				}
			case "client_e2ee":
				encKey, err = clientE2EEKey(deps, spaceID, *e2eeKeyRaw)
				if err != nil {
					return err
				}
			}
		}
	}

	effectiveCache := *cacheDir
	if effectiveCache == "" {
		effectiveCache = filepath.Join(os.TempDir(), "supadrive-cache")
	}

	maxCacheBytes := int64(-1)
	if *cacheMaxMB > 0 {
		maxCacheBytes = int64(*cacheMaxMB) * 1024 * 1024
	}
	engine, err := posixfs.New(posixfs.Options{
		Backend:              backend,
		Branch:               effectiveBranch,
		CacheDir:             effectiveCache,
		PollInterval:         effectivePoll,
		ReadOnly:             effectiveRO,
		CaseSensitive:        caseSensitive,
		RelaxedFsync:         relaxedFsync,
		TeamID:               teamID,
		WorkspaceID:          workspaceID,
		FileSpaceID:          spaceID,
		EncryptionMode:       encMode,
		EncryptionKey:        encKey,
		EncryptionKeyVersion: encKeyVersion,
		MaxCacheBytes:        maxCacheBytes,
		PackBytes:            packBytes,
		KeyID:                keyID,
		OnCutoff: func(reason string) {
			_, _ = fmt.Fprintf(stderr, "supadrive: access to %s ended (%s), unmounting\n", mountpoint, reason)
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
			SpaceID:    spaceID,
			Branch:     effectiveBranch,
			ReadOnly:   effectiveRO,
		},
		allowOther:  *allowOther,
		debug:       *debug,
		wait:        *wait,
		observe:     *observe,
		observeAddr: *observeAddr,
		host:        *host,
		hostAddr:    *hostAddr,
		caseSens:    caseSensitive,
		jsonOut:     cf.jsonOut,
		summary: map[string]any{
			"cacheDir":       effectiveCache,
			"encryptionMode": encMode,
			"packBytes":      packBytes,
		},
	})
}

func clientE2EEKey(deps cliDeps, spaceID, raw string) ([]byte, error) {
	if strings.TrimSpace(raw) != "" {
		key, err := decodeEncryptionKey(raw)
		if err != nil {
			return nil, fmt.Errorf("invalid --e2ee-key / SUPADRIVE_E2EE_KEY: %w", err)
		}
		return key, nil
	}
	if spaceID != "" {
		if dir, err := stateDir(deps); err == nil {
			if ks, err := crypto.LoadKeystore(dir, spaceID); err == nil {
				if key, err := ks.DriveKey(); err == nil {
					return key, nil
				}
			}
		}
	}
	return nil, fmt.Errorf("client_e2ee drive requires --e2ee-key, SUPADRIVE_E2EE_KEY, or a key imported with supadrive drive keys import")
}

func simpleFlags(name string, stderr io.Writer) (*flag.FlagSet, *bool) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	return fs, fs.Bool("json", false, "output JSON")
}

func formatBytes(n int64) string {
	switch {
	case n >= 1<<30:
		return fmt.Sprintf("%.1fG", float64(n)/(1<<30))
	case n >= 1<<20:
		return fmt.Sprintf("%.1fM", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1fK", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%dB", n)
}

func printMounts(stdout io.Writer, mounts []mountctl.MountInfo) error {
	tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "ID\tMOUNTPOINT\tSPACE\tBRANCH\tSTATUS\tPENDING\tCACHE\tURL")
	for _, m := range mounts {
		url := m.ObserveURL
		if m.HostURL != "" {
			url = m.HostURL
		}
		if url == "" {
			url = "-"
		}
		status := m.Status
		if len(m.AccessCutoffs) > 0 {
			status += " (" + strings.Join(m.AccessCutoffs, ",") + ")"
		}
		_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", m.ID, m.Mountpoint, m.SpaceID, m.Branch, status, formatBytes(m.PendingBytes), formatBytes(m.CacheBytes), url)
	}
	return tw.Flush()
}

func cmdMounts(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, jsonOut := simpleFlags("mounts", stderr)
	if err := parseInterspersed(fs, args); err != nil {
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
	if *jsonOut {
		return writeJSON(stdout, map[string]any{"mounts": mounts})
	}
	if len(mounts) == 0 {
		_, _ = fmt.Fprintln(stdout, "no mounts")
		return nil
	}
	return printMounts(stdout, mounts)
}

func unmountTarget(target string, jsonOut bool, stdout io.Writer, deps cliDeps) error {
	dir, err := stateDir(deps)
	if err != nil {
		return err
	}
	res, err := mountctl.RequestUnmount(context.Background(), dir, target)
	if errors.Is(err, mountctl.ErrMountNotFound) {
		if err := deps.unmount(target); err != nil {
			return err
		}
		if jsonOut {
			return writeJSON(stdout, map[string]any{"unmounted": true, "mountpoint": target})
		}
		_, _ = fmt.Fprintf(stdout, "unmounted %s\n", target)
		return nil
	}
	if err != nil {
		return err
	}
	if res.Status == "cleaned" {
		_ = deps.unmount(res.Mountpoint)
	}
	if jsonOut {
		return writeJSON(stdout, res)
	}
	if res.Status == "cleaned" {
		_, _ = fmt.Fprintf(stdout, "cleaned up stopped mount %s\n", res.Mountpoint)
		return nil
	}
	_, _ = fmt.Fprintf(stdout, "Everything was uploaded. Unmounted %s\n", res.Mountpoint)
	return nil
}

func cmdUnmount(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, jsonOut := simpleFlags("unmount", stderr)
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("unmount requires exactly one <mountpoint-or-space>")
	}
	return unmountTarget(fs.Arg(0), *jsonOut, stdout, deps)
}

func cmdTrim(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, jsonOut := simpleFlags("trim", stderr)
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() > 1 {
		return fmt.Errorf("trim accepts at most one [mountpoint]")
	}
	dir, err := stateDir(deps)
	if err != nil {
		return err
	}
	ctx := context.Background()
	var targets []string
	if fs.NArg() == 1 {
		targets = []string{fs.Arg(0)}
	} else {
		mounts, err := mountctl.ListMounts(ctx, dir)
		if err != nil {
			return err
		}
		for _, m := range mounts {
			if m.Status == mountctl.StatusMounted {
				targets = append(targets, m.Mountpoint)
			}
		}
	}
	type trimmed struct {
		Mountpoint string `json:"mountpoint"`
		mountctl.TrimResult
	}
	results := make([]trimmed, 0, len(targets))
	for _, target := range targets {
		res, err := mountctl.RequestTrim(ctx, dir, target)
		if err != nil {
			return err
		}
		results = append(results, trimmed{Mountpoint: target, TrimResult: res})
	}
	if *jsonOut {
		if fs.NArg() == 1 && len(results) == 1 {
			return writeJSON(stdout, results[0].TrimResult)
		}
		return writeJSON(stdout, map[string]any{"mounts": results})
	}
	if len(results) == 0 {
		_, _ = fmt.Fprintln(stdout, "no mounts to trim")
	}
	for _, r := range results {
		_, _ = fmt.Fprintf(stdout, "%s: evicted %d files (%s)\n", r.Mountpoint, r.EvictedFiles, formatBytes(r.FreedBytes))
	}
	return nil
}

func cmdPrefetch(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, jsonOut := simpleFlags("prefetch", stderr)
	blobs := fs.Bool("blobs", false, "also download file contents")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 || fs.NArg() > 2 {
		return fmt.Errorf("prefetch requires <mountpoint> [path]")
	}
	path := "/"
	if fs.NArg() == 2 {
		path = fs.Arg(1)
	}
	dir, err := stateDir(deps)
	if err != nil {
		return err
	}
	res, err := mountctl.RequestPrefetch(context.Background(), dir, fs.Arg(0), path, *blobs)
	if err != nil {
		return err
	}
	if *jsonOut {
		return writeJSON(stdout, res)
	}
	_, _ = fmt.Fprintf(stdout, "prefetched %d folders and %d files", res.Directories, res.Files)
	if *blobs {
		_, _ = fmt.Fprintf(stdout, " (%s downloaded", formatBytes(res.Bytes))
		if res.Failed > 0 {
			_, _ = fmt.Fprintf(stdout, ", %d failed", res.Failed)
		}
		_, _ = fmt.Fprint(stdout, ")")
	}
	_, _ = fmt.Fprintln(stdout)
	return nil
}
