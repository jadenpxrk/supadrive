//go:build !supadrive_cgofuse

package main

import (
	"context"
	"fmt"
	"io"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"supadrive/internal/spaceapi"
)

type keyScope struct {
	teamID      string
	workspaceID string
	spaceID     string
	callerAdmin bool
}

func resolveKeyScope(ctx context.Context, cf *commonFlags, client *spaceapi.Client) (keyScope, error) {
	scope := keyScope{teamID: cf.teamID, workspaceID: cf.workspaceID, spaceID: cf.fileSpaceID}
	if isAccessKey(cf.key) {
		me, err := client.KeyMe(ctx)
		if err != nil {
			return scope, err
		}
		scope.callerAdmin = me.Access == "admin"
		if scope.teamID == "" {
			scope.teamID = me.TeamID
		}
		if scope.workspaceID == "" {
			scope.workspaceID = me.WorkspaceID
		}
		if scope.spaceID == "" {
			scope.spaceID = me.FileSpaceID
		}
	}
	return scope, nil
}

func (s keyScope) requireSpace() error {
	if s.teamID == "" || s.workspaceID == "" || s.spaceID == "" {
		return fmt.Errorf("--team, --workspace, and --space are required")
	}
	return nil
}

func parseExpiresIn(raw string) (int, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, nil
	}
	if n, err := strconv.Atoi(s); err == nil {
		if n <= 0 {
			return 0, fmt.Errorf("--expires-in must be positive")
		}
		return n, nil
	}
	for suffix, unit := range map[string]time.Duration{"d": 24 * time.Hour, "w": 7 * 24 * time.Hour} {
		if strings.HasSuffix(s, suffix) {
			n, err := strconv.ParseFloat(strings.TrimSuffix(s, suffix), 64)
			if err != nil || n <= 0 {
				return 0, fmt.Errorf("invalid --expires-in %q", raw)
			}
			return int(time.Duration(n * float64(unit)).Seconds()), nil
		}
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("invalid --expires-in %q (use 3600, 2h, or 30d)", raw)
	}
	return int(d.Seconds()), nil
}

func optionalString(v *string, empty string) string {
	if v == nil || *v == "" {
		return empty
	}
	return *v
}

func cmdKey(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("key requires subcommand: list, create, revoke")
	}
	sub := args[0]
	rest := args[1:]
	ctx := context.Background()
	switch sub {
	case "list":
		fs, cf := newClientFlags("key list", stderr, deps)
		forWorkspace := fs.Bool("for-workspace", false, "list workspace keys through /v1/keys")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		scope, err := resolveKeyScope(ctx, cf, client)
		if err != nil {
			return err
		}
		if *forWorkspace || scope.callerAdmin || scope.spaceID == "" {
			resp, err := client.ListScopedKeys(ctx, scope.teamID, scope.workspaceID)
			if err != nil {
				return err
			}
			if cf.jsonOut {
				return writeJSON(stdout, resp)
			}
			tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
			_, _ = fmt.Fprintln(tw, "ID\tNAME\tACCESS\tSPACE\tBRANCH\tPREFIX\tEXPIRES")
			for _, k := range resp.Keys {
				_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", k.ID, k.Name, k.Access, optionalString(k.FileSpaceID, "*"), optionalString(k.BranchID, "*"), k.KeyPrefix, optionalString(k.ExpiresAt, "-"))
			}
			return tw.Flush()
		}
		if err := scope.requireSpace(); err != nil {
			return err
		}
		resp, err := client.ListKeys(ctx, scope.teamID, scope.workspaceID, scope.spaceID)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, resp)
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "ID\tNAME\tACCESS\tBRANCH\tPREFIX\tREVOKED")
		for _, k := range resp.Keys {
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", k.ID, k.Name, k.Access, optionalString(k.BranchID, "*"), k.KeyPrefix, optionalString(k.RevokedAt, "-"))
		}
		return tw.Flush()

	case "create":
		fs, cf := newClientFlags("key create", stderr, deps)
		name := fs.String("name", "", "access key name")
		access := fs.String("access", "write", "access level: read, write, or admin")
		branch := fs.String("branch", "", "optional branch restriction")
		expiresIn := fs.String("expires-in", "", "optional expiry such as 3600, 2h, or 30d")
		forWorkspace := fs.Bool("for-workspace", false, "create a workspace-wide key (requires admin access)")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if strings.TrimSpace(*name) == "" {
			return fmt.Errorf("--name is required")
		}
		switch *access {
		case "read", "write", "admin":
		default:
			return fmt.Errorf("--access must be read, write, or admin")
		}
		if *forWorkspace && *access != "admin" {
			return fmt.Errorf("--for-workspace keys require --access admin")
		}
		seconds, err := parseExpiresIn(*expiresIn)
		if err != nil {
			return err
		}
		var expires *int
		if seconds > 0 {
			expires = &seconds
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		scope, err := resolveKeyScope(ctx, cf, client)
		if err != nil {
			return err
		}
		if *forWorkspace || *access == "admin" || scope.callerAdmin || scope.spaceID == "" {
			req := spaceapi.CreateScopedKeyRequest{
				TeamID:           scope.teamID,
				WorkspaceID:      scope.workspaceID,
				Name:             *name,
				Access:           *access,
				BranchID:         *branch,
				ExpiresInSeconds: expires,
			}
			if *forWorkspace {
				req.OwnerType = "workspace"
			} else {
				req.FileSpaceID = scope.spaceID
			}
			created, err := client.CreateScopedKey(ctx, req)
			if err != nil {
				return err
			}
			if cf.jsonOut {
				return writeJSON(stdout, created)
			}
			_, _ = fmt.Fprintf(stdout, "created %s key %s (%s)\nsecret: %s\n", created.Access, created.ID, created.Name, created.Secret)
			return nil
		}
		if err := scope.requireSpace(); err != nil {
			return err
		}
		created, err := client.CreateKey(ctx, scope.teamID, scope.workspaceID, scope.spaceID, spaceapi.CreateKeyRequest{
			Name:             *name,
			Access:           *access,
			BranchID:         *branch,
			ExpiresInSeconds: expires,
		})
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
		forWorkspace := fs.Bool("for-workspace", false, "revoke through /v1/keys, including child keys")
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
		scope, err := resolveKeyScope(ctx, cf, client)
		if err != nil {
			return err
		}
		if *forWorkspace || scope.callerAdmin || scope.spaceID == "" {
			res, err := client.RevokeScopedKey(ctx, fs.Arg(0))
			if err != nil {
				return err
			}
			if cf.jsonOut {
				return writeJSON(stdout, res)
			}
			_, _ = fmt.Fprintf(stdout, "revoked key %s (%d keys revoked)\n", res.ID, len(res.RevokedIDs))
			return nil
		}
		if err := scope.requireSpace(); err != nil {
			return err
		}
		res, err := client.RevokeKey(ctx, scope.teamID, scope.workspaceID, scope.spaceID, fs.Arg(0))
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
