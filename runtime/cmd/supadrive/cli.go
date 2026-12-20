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
	"strings"
	"text/tabwriter"

	"supadrive/internal/crypto"
	"supadrive/internal/mountctl"
	"supadrive/internal/posixfs"
	"supadrive/internal/s3meta"
	"supadrive/internal/spaceapi"
	"supadrive/internal/tui"
)

type cliDeps struct {
	httpClient *http.Client
	getenv     func(string) string
	unmount    func(string) error
	mount      func(context.Context, *posixfs.Engine, string, mountOptions) (mountedFS, error)
	openS3     func(ctx context.Context, cfg s3meta.S3Config, opts s3meta.Options) (*s3meta.Backend, error)
	isTTY      func() bool
}

func defaultDeps() cliDeps {
	return cliDeps{
		httpClient: http.DefaultClient,
		getenv:     os.Getenv,
		unmount:    platformUnmount,
		mount:      platformMount,
		isTTY:      func() bool { return tui.IsTerminal(os.Stdin.Fd()) && tui.IsTerminal(os.Stdout.Fd()) },
	}
}

func run(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	noTUI := deps.getenv("SUPADRIVE_CLI_NO_TUI") == "1"
	filtered := make([]string, 0, len(args))
	for _, arg := range args {
		if arg == "--no-tui" {
			noTUI = true
			continue
		}
		filtered = append(filtered, arg)
	}
	args = filtered
	if len(args) == 0 {
		if !noTUI && deps.isTTY != nil && deps.isTTY() {
			return runTUI(stdout, deps)
		}
		return fmt.Errorf("%s", usageText())
	}

	cmd := args[0]
	rest := args[1:]
	switch cmd {
	case "login":
		return cmdLogin(rest, stdout, stderr, deps)
	case "mount":
		return cmdMount(rest, stdout, stderr, deps)
	case "mounts":
		return cmdMounts(rest, stdout, stderr, deps)
	case "unmount":
		return cmdUnmount(rest, stdout, stderr, deps)
	case "trim":
		return cmdTrim(rest, stdout, stderr, deps)
	case "prefetch":
		return cmdPrefetch(rest, stdout, stderr, deps)
	case "status":
		return cmdStatus(rest, stdout, stderr, deps)
	case "files":
		return cmdFiles(rest, stdout, stderr, deps)
	case "upload":
		return cmdUpload(rest, stdout, stderr, deps)
	case "branch":
		return cmdBranch(rest, stdout, stderr, deps)
	case "key", "keys":
		return cmdKey(rest, stdout, stderr, deps)
	case "drive":
		return cmdDrive(rest, stdout, stderr, deps)
	case "host":
		return cmdHost(rest, stdout, stderr, deps)
	case "remote":
		return cmdRemote(rest, stdout, stderr, deps)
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
usage: supadrive [--no-tui] <command> [flags] [args]

Run supadrive with no command in a terminal to open the interactive UI.
Pass --no-tui or set SUPADRIVE_CLI_NO_TUI=1 to print this help instead.

Client commands accept --api URL, --key KEY, --team ID, --workspace ID, and --space ID.
They fall back to SUPADRIVE_API_URL, SUPADRIVE_KEY, and then to the credentials saved by login.
For direct S3/R2 mode without the API server or PostgreSQL, pass --s3 s3://BUCKET/PREFIX
(or SUPADRIVE_S3_URL) with optional --s3-endpoint and --s3-region.

commands:
  login --access-key [--api URL] [--key KEY] [--json]
  status [--json]
  mount [--branch NAME] [--cache-dir DIR] [--cache-max-mb N] [--pack-size 1M..64M] [--e2ee-key BASE64]
        [--sync-mode memory|durable] [--poll-interval DUR] [--case-sensitive] [--checkpoint-interval N]
        [--read-only] [--wait] [--observe] [--observe-addr ADDR] [--host] [--host-addr ADDR] [--json]
        [s3://BUCKET/PREFIX] <mountpoint>
  mounts [--json]
  unmount [--json] <mountpoint-or-space>
  trim [--json] [mountpoint]
  prefetch [--blobs] [--json] <mountpoint> [path]
  files ls [--branch B] [--json] <path>
  files stat [--branch B] [--json] <path>
  files get [--branch B] [--range START-END] [-o FILE] <path>
  files put [--branch B] [--overwrite] [--offset N] [--mkdirs] [--json] <local-file> <remote-path>
  files mkdir [--branch B] [--parents] [--json] <path>
  files mv [--branch B] [--overwrite] [--json] <from> <to>
  files rm [--branch B] [--recursive] [--json] <path>
  files sync [--branch B] [--json]
  upload [--into DIR] [--branch B] [--overwrite] [--json] <local-path...>
  upload --list [--json] | --resume <uploadID> [--json] | --cancel <uploadID> [--json]
  branch list|create|land|delete [flags]
  branch conflicts [--target BRANCH] [--json] <branch>
  key|keys list [--for-workspace] [--json]
  key|keys create --name NAME [--access read|write|admin] [--for-workspace] [--branch NAME] [--expires-in 2h|30d|3600] [--json]
  key|keys revoke [--for-workspace] [--json] <keyID>
  drive regions [--json]
  drive keys init --recovery-file PATH [--e2ee-key BASE64] [--json]
  drive keys import [--json] <recovery-file>
  drive keys owner|requests|log [--json]
  drive keys request [--access read|write] [--json]
  drive keys grant --device FINGERPRINT [--access read|write] [--recovery-file PATH] [--json]
  drive keys revoke --device FINGERPRINT [--json]
  drive keys rotate-signing --recovery-file PATH [--json]
  host token create [--name N] [--read-only] [--ttl 12h] [--json] <mountpoint>
  host token list [--json] <mountpoint>
  host token revoke [--json] <mountpoint> <tokenID>
  remote mount --token-file PATH [--cache-dir DIR] [--json] <mountpoint>
  remote list [--json]
  remote unmount [--json] <mountpoint>
  keygen [--json]
  versions [--branch NAME] [--limit N] [--json] <path>
  revert --version N [--branch NAME] [--json] <path>
`)
}

type commonFlags struct {
	api                string
	key                string
	teamID             string
	workspaceID        string
	fileSpaceID        string
	s3URL              string
	s3Region           string
	s3Endpoint         string
	caseSensitive      bool
	checkpointInterval int64
	jsonOut            bool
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
	fs.StringVar(&cf.s3URL, "s3", deps.getenv("SUPADRIVE_S3_URL"), "direct S3/R2 drive URL (s3://BUCKET/PREFIX)")
	fs.StringVar(&cf.s3Region, "s3-region", firstNonEmpty(deps.getenv("SUPADRIVE_S3_REGION"), deps.getenv("AWS_REGION"), deps.getenv("AWS_DEFAULT_REGION"), "us-east-1"), "S3/R2 region")
	fs.StringVar(&cf.s3Endpoint, "s3-endpoint", firstNonEmpty(deps.getenv("SUPADRIVE_S3_ENDPOINT_URL"), deps.getenv("AWS_ENDPOINT_URL")), "custom S3/R2 endpoint URL")
	fs.BoolVar(&cf.caseSensitive, "case-sensitive", true, "case-sensitive filenames for new direct S3 drives")
	fs.Int64Var(&cf.checkpointInterval, "checkpoint-interval", 64, "metadata snapshot checkpoint interval for direct S3 drives")
	fs.BoolVar(&cf.jsonOut, "json", false, "output JSON")
	return fs, cf
}

func newClient(cf *commonFlags, deps cliDeps) (*spaceapi.Client, error) {
	if strings.TrimSpace(cf.api) == "" || strings.TrimSpace(cf.key) == "" {
		if saved, err := loadCredentials(deps); err == nil {
			if strings.TrimSpace(cf.api) == "" {
				cf.api = saved.API
			}
			if strings.TrimSpace(cf.key) == "" {
				cf.key = saved.Key
			}
		}
	}
	if strings.TrimSpace(cf.api) == "" {
		return nil, fmt.Errorf("--api or SUPADRIVE_API_URL is required (or run supadrive login --access-key)")
	}
	if strings.TrimSpace(cf.key) == "" {
		return nil, fmt.Errorf("--key or SUPADRIVE_KEY is required (or run supadrive login --access-key)")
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

func stateDir(deps cliDeps) (string, error) {
	return mountctl.StateDir(deps.getenv)
}

func isAccessKey(key string) bool {
	return strings.HasPrefix(strings.TrimSpace(key), "sd_k_")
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

func cmdStatus(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("status", stderr, deps)
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	ctx := context.Background()
	client, err := newDriveClient(ctx, cf, deps)
	if err != nil {
		return err
	}
	me, err := client.KeyMe(ctx)
	if err != nil {
		return err
	}
	if cf.jsonOut {
		return writeJSON(stdout, me)
	}
	branch := optionalString(me.BranchID, "*")
	_, _ = fmt.Fprintf(stdout, "key: %s (%s)\n", me.Name, me.ID)
	_, _ = fmt.Fprintf(stdout, "scope: team=%s workspace=%s space=%s branch=%s access=%s\n", me.TeamID, me.WorkspaceID, me.FileSpaceID, branch, me.Access)
	_, _ = fmt.Fprintf(stdout, "caseSensitive: %t\n", me.CaseSensitive)
	return nil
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
	client, err := newDriveClient(context.Background(), cf, deps)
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
	client, err := newDriveClient(context.Background(), cf, deps)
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
