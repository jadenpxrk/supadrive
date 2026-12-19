//go:build !supadrive_cgofuse

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"text/tabwriter"

	"supadrive/internal/crypto"
	"supadrive/internal/linuxfuse"
	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

type cliDeps struct {
	httpClient *http.Client
	getenv     func(string) string
	unmount    func(string) error
	mount      func(context.Context, *posixfs.Engine, string, linuxfuse.MountOptions) (*linuxfuse.MountedFS, error)
}

func defaultDeps() cliDeps {
	return cliDeps{
		httpClient: http.DefaultClient,
		getenv:     os.Getenv,
		unmount:    linuxfuse.Unmount,
		mount:      linuxfuse.Mount,
	}
}

func run(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("%s", usageText())
	}

	cmd := args[0]
	rest := args[1:]
	switch cmd {
	case "mount":
		return cmdMount(rest, stdout, stderr, deps)
	case "unmount":
		return cmdUnmount(rest, stdout, stderr, deps)
	case "status":
		return cmdStatus(rest, stdout, stderr, deps)
	case "branch":
		return cmdBranch(rest, stdout, stderr, deps)
	case "key":
		return cmdKey(rest, stdout, stderr, deps)
	case "keygen":
		return cmdKeygen(rest, stdout, stderr)
	case "versions":
		return cmdVersions(rest, stdout, stderr, deps)
	case "revert":
		return cmdRevert(rest, stdout, stderr, deps)
	case "-h", "--help", "help":
		_, _ = fmt.Fprintln(stdout, usageText())
		return nil
	default:
		return fmt.Errorf("unknown command %q\n%s", cmd, usageText())
	}
}

func usageText() string {
	return strings.TrimSpace(`
usage: supadrive <command> [flags] [args]

commands:
  mount [--api URL] [--key KEY] [--branch NAME] [--cache-dir DIR] [--cache-max-mb N] [--e2ee-key BASE64] [--read-only] [--json] <mountpoint>
  unmount [--json] <mountpoint>
  status [--api URL] [--key KEY] [--json]
  branch list [--api URL] [--key KEY] [--json]
  branch create [--api URL] [--key KEY] [--from BRANCH] [--json] <name>
  branch land [--api URL] [--key KEY] [--target BRANCH] [--strategy fail|source_wins] [--json] <branch>
  branch delete [--api URL] [--key KEY] [--json] <branch>
  key list [--api URL] [--key KEY] [--team ID] [--workspace ID] [--space ID] [--json]
  key create [--api URL] [--key KEY] [--team ID] [--workspace ID] [--space ID] --name NAME [--access read|write] [--branch NAME] [--expires-in SECONDS] [--json]
  key revoke [--api URL] [--key KEY] [--team ID] [--workspace ID] [--space ID] [--json] <keyID>
  keygen [--json]
  versions [--api URL] [--key KEY] [--branch NAME] [--limit N] [--json] <path>
  revert [--api URL] [--key KEY] --version N [--branch NAME] [--json] <path>
`)
}

type commonFlags struct {
	api         string
	key         string
	teamID      string
	workspaceID string
	fileSpaceID string
	jsonOut     bool
}

func newClientFlags(name string, stderr io.Writer, deps cliDeps) (*flag.FlagSet, *commonFlags) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	cf := &commonFlags{}
	fs.StringVar(&cf.api, "api", deps.getenv("SUPADRIVE_API_URL"), "Supadrive API base URL")
	fs.StringVar(&cf.key, "key", deps.getenv("SUPADRIVE_KEY"), "Supadrive access key or session token")
	fs.StringVar(&cf.teamID, "team", deps.getenv("SUPADRIVE_TEAM_ID"), "team ID")
	fs.StringVar(&cf.workspaceID, "workspace", deps.getenv("SUPADRIVE_WORKSPACE_ID"), "workspace ID")
	fs.StringVar(&cf.fileSpaceID, "space", deps.getenv("SUPADRIVE_FILE_SPACE_ID"), "file space ID")
	fs.BoolVar(&cf.jsonOut, "json", false, "output JSON")
	return fs, cf
}

func newClient(cf *commonFlags, deps cliDeps) (*spaceapi.Client, error) {
	if strings.TrimSpace(cf.api) == "" {
		return nil, fmt.Errorf("--api or SUPADRIVE_API_URL is required")
	}
	if strings.TrimSpace(cf.key) == "" {
		return nil, fmt.Errorf("--key or SUPADRIVE_KEY is required")
	}
	return spaceapi.New(spaceapi.Config{
		BaseURL:     cf.api,
		Token:       cf.key,
		TeamID:      cf.teamID,
		WorkspaceID: cf.workspaceID,
		FileSpaceID: cf.fileSpaceID,
		HTTPClient:  deps.httpClient,
	})
}

func parseInterspersed(fs *flag.FlagSet, args []string) error {
	var flags []string
	var positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			positional = append(positional, arg)
			continue
		}
		flags = append(flags, arg)
		if !strings.Contains(arg, "=") {
			name := strings.TrimLeft(arg, "-")
			if f := fs.Lookup(name); f != nil {
				if bf, ok := f.Value.(interface{ IsBoolFlag() bool }); !ok || !bf.IsBoolFlag() {
					if i+1 < len(args) {
						i++
						flags = append(flags, args[i])
					}
				}
			}
		}
	}
	return fs.Parse(append(flags, positional...))
}

func writeJSON(w io.Writer, v any) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func cmdMount(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("mount", stderr, deps)
	branch := fs.String("branch", "", "branch name")
	cacheDir := fs.String("cache-dir", "", "local cache directory")
	cacheMaxMB := fs.Int("cache-max-mb", 512, "maximum clean disk cache size in MiB (0 or less disables eviction)")
	e2eeKeyRaw := fs.String("e2ee-key", deps.getenv("SUPADRIVE_E2EE_KEY"), "base64 32-byte key for client_e2ee drives")
	readOnly := fs.Bool("read-only", false, "mount read-only")
	allowOther := fs.Bool("allow-other", false, "allow other users to access mount")
	debug := fs.Bool("debug", false, "enable FUSE debug logging")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("mount requires exactly one <mountpoint>")
	}
	mountpoint := fs.Arg(0)

	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	var me *spaceapi.AccessKeyMe
	if strings.HasPrefix(strings.TrimSpace(cf.key), "sd_k_") {
		me, err = client.KeyMe(ctx)
		if err != nil {
			return err
		}
	}

	effectiveBranch := *branch
	caseSensitive := true
	teamID, workspaceID, spaceID := cf.teamID, cf.workspaceID, cf.fileSpaceID
	effectiveRO := *readOnly
	if me != nil {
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
		if me.Access != "write" {
			effectiveRO = true
		}
	}

	effectiveCache := *cacheDir
	if effectiveCache == "" {
		effectiveCache = filepath.Join(os.TempDir(), "supadrive-cache")
	}

	encMode := "none"
	var encKey []byte
	var encKeyVersion int
	keyInfo, err := client.EncryptionKey(ctx)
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
			if strings.TrimSpace(*e2eeKeyRaw) == "" {
				return fmt.Errorf("client_e2ee drive requires --e2ee-key or SUPADRIVE_E2EE_KEY")
			}
			encKey, err = decodeEncryptionKey(*e2eeKeyRaw)
			if err != nil {
				return fmt.Errorf("invalid --e2ee-key / SUPADRIVE_E2EE_KEY: %w", err)
			}
		}
	}

	maxCacheBytes := int64(-1)
	if *cacheMaxMB > 0 {
		maxCacheBytes = int64(*cacheMaxMB) * 1024 * 1024
	}
	engine, err := posixfs.New(posixfs.Options{
		Backend:        client,
		Branch:         effectiveBranch,
		CacheDir:       effectiveCache,
		ReadOnly:       effectiveRO,
		CaseSensitive:  caseSensitive,
		TeamID:         teamID,
		WorkspaceID:    workspaceID,
		FileSpaceID:    spaceID,
		EncryptionMode:       encMode,
		EncryptionKey:        encKey,
		EncryptionKeyVersion: encKeyVersion,
		MaxCacheBytes:        maxCacheBytes,
	})
	if err != nil {
		return err
	}
	defer engine.Close()

	mounted, err := deps.mount(ctx, engine, mountpoint, linuxfuse.MountOptions{
		ReadOnly:   effectiveRO,
		AllowOther: *allowOther,
		Debug:      *debug,
	})
	if err != nil {
		return err
	}

	if cf.jsonOut {
		_ = writeJSON(stdout, map[string]any{
			"mounted":        true,
			"mountpoint":     mountpoint,
			"branch":         effectiveBranch,
			"readOnly":       effectiveRO,
			"cacheDir":       effectiveCache,
			"encryptionMode": encMode,
		})
	} else {
		_, _ = fmt.Fprintf(stdout, "mounted %s (branch=%s read-only=%t encryption=%s)\n", mountpoint, effectiveBranch, effectiveRO, encMode)
	}

	go func() {
		<-ctx.Done()
		_ = mounted.Unmount()
	}()
	mounted.Wait()
	return nil
}

func cmdUnmount(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs := flag.NewFlagSet("unmount", flag.ContinueOnError)
	fs.SetOutput(stderr)
	jsonOut := fs.Bool("json", false, "output JSON")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("unmount requires exactly one <mountpoint>")
	}
	mountpoint := fs.Arg(0)
	if err := deps.unmount(mountpoint); err != nil {
		return err
	}
	if *jsonOut {
		return writeJSON(stdout, map[string]any{"unmounted": true, "mountpoint": mountpoint})
	}
	_, _ = fmt.Fprintf(stdout, "unmounted %s\n", mountpoint)
	return nil
}

func cmdStatus(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("status", stderr, deps)
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	me, err := client.KeyMe(context.Background())
	if err != nil {
		return err
	}
	if cf.jsonOut {
		return writeJSON(stdout, me)
	}
	branch := "*"
	if me.BranchID != nil && *me.BranchID != "" {
		branch = *me.BranchID
	}
	_, _ = fmt.Fprintf(stdout, "key: %s (%s)\n", me.Name, me.ID)
	_, _ = fmt.Fprintf(stdout, "scope: team=%s workspace=%s space=%s branch=%s access=%s\n", me.TeamID, me.WorkspaceID, me.FileSpaceID, branch, me.Access)
	_, _ = fmt.Fprintf(stdout, "caseSensitive: %t\n", me.CaseSensitive)
	return nil
}

func cmdBranch(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("branch requires subcommand: list, create, land, delete")
	}
	sub := args[0]
	rest := args[1:]
	switch sub {
	case "list":
		fs, cf := newClientFlags("branch list", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		resp, err := client.ListBranches(context.Background())
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, resp)
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "ID\tPARENT\tBASE\tHEAD\tCREATED")
		for _, b := range resp.Branches {
			parent := "-"
			if b.ParentBranchID != nil && *b.ParentBranchID != "" {
				parent = *b.ParentBranchID
			}
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%d\t%d\t%s\n", b.ID, parent, b.BaseRevision, b.HeadRevision, b.CreatedAt)
		}
		return tw.Flush()

	case "create":
		fs, cf := newClientFlags("branch create", stderr, deps)
		from := fs.String("from", "", "source branch")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("branch create requires <name>")
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		branch, err := client.CreateBranch(context.Background(), spaceapi.CreateBranchRequest{
			Name:       fs.Arg(0),
			FromBranch: *from,
		})
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, branch)
		}
		_, _ = fmt.Fprintf(stdout, "created branch %s (base=%d head=%d)\n", branch.ID, branch.BaseRevision, branch.HeadRevision)
		return nil

	case "land":
		fs, cf := newClientFlags("branch land", stderr, deps)
		target := fs.String("target", "", "target branch")
		strategy := fs.String("strategy", "fail", "conflict strategy: fail or source_wins")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("branch land requires <branch>")
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		res, err := client.LandBranch(context.Background(), fs.Arg(0), spaceapi.LandBranchRequest{
			TargetBranch: *target,
			Strategy:     *strategy,
		})
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "landed %s into %s (revision=%d applied=%d)\n", res.SourceBranchID, res.TargetBranchID, res.Revision, res.AppliedCount)
		return nil

	case "delete":
		fs, cf := newClientFlags("branch delete", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("branch delete requires <branch>")
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		res, err := client.DeleteBranch(context.Background(), fs.Arg(0))
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "deleted branch %s\n", res.ID)
		return nil

	default:
		return fmt.Errorf("unknown branch subcommand %q", sub)
	}
}

func resolveSpaceIDs(ctx context.Context, cf *commonFlags, client *spaceapi.Client) (string, string, string, error) {
	teamID, workspaceID, spaceID := cf.teamID, cf.workspaceID, cf.fileSpaceID
	if (teamID == "" || workspaceID == "" || spaceID == "") && strings.HasPrefix(strings.TrimSpace(cf.key), "sd_k_") {
		me, err := client.KeyMe(ctx)
		if err != nil {
			return "", "", "", err
		}
		if teamID == "" {
			teamID = me.TeamID
		}
		if workspaceID == "" {
			workspaceID = me.WorkspaceID
		}
		if spaceID == "" {
			spaceID = me.FileSpaceID
		}
	}
	if teamID == "" || workspaceID == "" || spaceID == "" {
		return "", "", "", fmt.Errorf("--team, --workspace, and --space are required")
	}
	return teamID, workspaceID, spaceID, nil
}

func cmdKey(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("key requires subcommand: list, create, revoke")
	}
	sub := args[0]
	rest := args[1:]
	switch sub {
	case "list":
		fs, cf := newClientFlags("key list", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		teamID, workspaceID, spaceID, err := resolveSpaceIDs(context.Background(), cf, client)
		if err != nil {
			return err
		}
		resp, err := client.ListKeys(context.Background(), teamID, workspaceID, spaceID)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, resp)
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "ID\tNAME\tACCESS\tBRANCH\tPREFIX\tREVOKED")
		for _, k := range resp.Keys {
			branch := "*"
			if k.BranchID != nil && *k.BranchID != "" {
				branch = *k.BranchID
			}
			revoked := "-"
			if k.RevokedAt != nil && *k.RevokedAt != "" {
				revoked = *k.RevokedAt
			}
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", k.ID, k.Name, k.Access, branch, k.KeyPrefix, revoked)
		}
		return tw.Flush()

	case "create":
		fs, cf := newClientFlags("key create", stderr, deps)
		name := fs.String("name", "", "access key name")
		access := fs.String("access", "write", "access level: read or write")
		branch := fs.String("branch", "", "optional branch restriction")
		expiresIn := fs.Int("expires-in", 0, "optional expiry in seconds")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if strings.TrimSpace(*name) == "" {
			return fmt.Errorf("--name is required")
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		teamID, workspaceID, spaceID, err := resolveSpaceIDs(context.Background(), cf, client)
		if err != nil {
			return err
		}
		req := spaceapi.CreateKeyRequest{
			Name:     *name,
			Access:   *access,
			BranchID: *branch,
		}
		if *expiresIn > 0 {
			v := *expiresIn
			req.ExpiresInSeconds = &v
		}
		created, err := client.CreateKey(context.Background(), teamID, workspaceID, spaceID, req)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, created)
		}
		_, _ = fmt.Fprintf(stdout, "created key %s (%s)\nsecret: %s\n", created.ID, created.Name, created.Secret)
		return nil

	case "revoke":
		fs, cf := newClientFlags("key revoke", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("key revoke requires <keyID>")
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		teamID, workspaceID, spaceID, err := resolveSpaceIDs(context.Background(), cf, client)
		if err != nil {
			return err
		}
		res, err := client.RevokeKey(context.Background(), teamID, workspaceID, spaceID, fs.Arg(0))
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "revoked key %s\n", res.ID)
		return nil

	default:
		return fmt.Errorf("unknown key subcommand %q", sub)
	}
}

func cmdKeygen(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("keygen", flag.ContinueOnError)
	fs.SetOutput(stderr)
	jsonOut := fs.Bool("json", false, "output JSON")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	key, err := crypto.GenerateDEK()
	if err != nil {
		return err
	}
	encoded := base64.StdEncoding.EncodeToString(key)
	if *jsonOut {
		return writeJSON(stdout, map[string]string{"keyBase64": encoded})
	}
	_, _ = fmt.Fprintln(stdout, encoded)
	return nil
}

func decodeEncryptionKey(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	key, err := base64.StdEncoding.DecodeString(trimmed)
	if err != nil {
		key, err = base64.RawStdEncoding.DecodeString(trimmed)
	}
	if err != nil {
		return nil, fmt.Errorf("invalid base64 key: %w", err)
	}
	if len(key) != crypto.DEKLength {
		return nil, crypto.ErrInvalidKeyLength
	}
	return key, nil
}

func isEndpointUnsupported(err error) bool {
	var apiErr *spaceapi.APIError
	if errors.As(err, &apiErr) {
		return apiErr.StatusCode == 404 || apiErr.StatusCode == 405 || apiErr.StatusCode == 501
	}
	return false
}

func cmdVersions(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("versions", stderr, deps)
	branch := fs.String("branch", "", "branch name")
	limit := fs.Int("limit", 100, "maximum versions to list")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("versions requires <path>")
	}
	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	resp, err := client.ListVersions(context.Background(), fs.Arg(0), *branch, *limit)
	if err != nil {
		return err
	}
	if cf.jsonOut {
		return writeJSON(stdout, resp)
	}
	tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
	_, _ = fmt.Fprintln(tw, "VERSION\tREVISION\tSIZE\tCREATED")
	for _, v := range resp.Versions {
		sz := uint64(0)
		if v.SizeBytes != nil {
			sz = *v.SizeBytes
		}
		_, _ = fmt.Fprintf(tw, "%d\t%d\t%d\t%s\n", v.Version, v.Revision, sz, v.CreatedAt)
	}
	return tw.Flush()
}

func cmdRevert(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("revert", stderr, deps)
	branch := fs.String("branch", "", "branch name")
	version := fs.Int("version", 0, "version number to revert to")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	if fs.NArg() != 1 {
		return fmt.Errorf("revert requires <path>")
	}
	if *version <= 0 {
		return fmt.Errorf("--version must be a positive integer")
	}
	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	res, err := client.RevertVersion(context.Background(), fs.Arg(0), *branch, *version)
	if err != nil {
		return err
	}
	if cf.jsonOut {
		return writeJSON(stdout, res)
	}
	_, _ = fmt.Fprintf(stdout, "reverted %s to version %d (revision=%d)\n", fs.Arg(0), *version, res.Revision)
	return nil
}
