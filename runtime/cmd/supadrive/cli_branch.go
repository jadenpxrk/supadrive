//go:build !supadrive_cgofuse

package main

import (
	"context"
	"fmt"
	"io"
	"text/tabwriter"

	"supadrive/internal/spaceapi"
)

func cmdBranch(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("branch requires subcommand: list, create, land, delete, conflicts")
	}
	sub := args[0]
	rest := args[1:]
	switch sub {
	case "list":
		fs, cf := newClientFlags("branch list", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		client, err := newDriveClient(context.Background(), cf, deps)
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
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%d\t%d\t%s\n", b.ID, optionalString(b.ParentBranchID, "-"), b.BaseRevision, b.HeadRevision, b.CreatedAt)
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
		client, err := newDriveClient(context.Background(), cf, deps)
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
		client, err := newDriveClient(context.Background(), cf, deps)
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
		client, err := newDriveClient(context.Background(), cf, deps)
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

	case "conflicts":
		fs, cf := newClientFlags("branch conflicts", stderr, deps)
		target := fs.String("target", "", "target branch")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("branch conflicts requires <branch>")
		}
		client, err := newDriveClient(context.Background(), cf, deps)
		if err != nil {
			return err
		}
		res, err := client.BranchConflicts(context.Background(), fs.Arg(0), *target)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "%s into %s: %d creates, %d updates, %d deletes, %d conflicts\n", res.SourceBranchID, res.TargetBranchID, res.CreateCount, res.UpdateCount, res.DeleteCount, len(res.Conflicts))
		if len(res.Conflicts) == 0 {
			return nil
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "PATH\tREASON\tITEM")
		for _, c := range res.Conflicts {
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\n", c.Path, c.Reason, c.ItemID)
		}
		return tw.Flush()

	default:
		return fmt.Errorf("unknown branch subcommand %q", sub)
	}
}
