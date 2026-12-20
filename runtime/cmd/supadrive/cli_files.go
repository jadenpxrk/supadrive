//go:build !supadrive_cgofuse

package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"text/tabwriter"

	"supadrive/internal/spaceapi"
)

func filesFlags(name string, stderr io.Writer, deps cliDeps) (*flag.FlagSet, *commonFlags, *string) {
	fs, cf := newClientFlags(name, stderr, deps)
	return fs, cf, fs.String("branch", "", "branch name")
}

func parseRange(raw string) (int64, int64, error) {
	startRaw, endRaw, ok := strings.Cut(strings.TrimPrefix(strings.TrimSpace(raw), "bytes="), "-")
	if !ok {
		return 0, 0, fmt.Errorf("--range must look like START-END or START-")
	}
	start, err := strconv.ParseInt(startRaw, 10, 64)
	if err != nil || start < 0 {
		return 0, 0, fmt.Errorf("invalid range start %q", startRaw)
	}
	if endRaw == "" {
		return start, -1, nil
	}
	end, err := strconv.ParseInt(endRaw, 10, 64)
	if err != nil || end < start {
		return 0, 0, fmt.Errorf("invalid range end %q", endRaw)
	}
	return start, end, nil
}

func itemSize(item spaceapi.FileSpaceItem) uint64 {
	if item.SizeBytes != nil {
		return *item.SizeBytes
	}
	return 0
}

func cmdFiles(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("files requires subcommand: ls, stat, get, put, mkdir, mv, rm, sync")
	}
	sub, rest := args[0], args[1:]
	ctx := context.Background()
	switch sub {
	case "ls":
		fs, cf, branch := filesFlags("files ls", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		path := "/"
		if fs.NArg() > 0 {
			path = fs.Arg(0)
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		var items []spaceapi.FileSpaceItem
		var revision int64
		cursor := ""
		for {
			resp, err := client.Tree(ctx, path, *branch, cursor, 1000)
			if err != nil {
				return err
			}
			revision = resp.Revision
			items = append(items, resp.Items...)
			if resp.NextCursor == nil || *resp.NextCursor == "" {
				break
			}
			cursor = *resp.NextCursor
		}
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"path": path, "revision": revision, "items": items})
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "KIND\tSIZE\tMODIFIED\tNAME")
		for _, it := range items {
			name := it.Name
			if it.Kind == "folder" {
				name += "/"
			}
			if it.Kind == "symlink" {
				name += " -> " + it.LinkTarget
			}
			_, _ = fmt.Fprintf(tw, "%s\t%d\t%s\t%s\n", it.Kind, itemSize(it), it.ModifiedAt, name)
		}
		return tw.Flush()

	case "stat":
		fs, cf, branch := filesFlags("files stat", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("files stat requires <path>")
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		resp, err := client.Stat(ctx, fs.Arg(0), *branch)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, resp)
		}
		it := resp.Item
		_, _ = fmt.Fprintf(stdout, "path: %s\nkind: %s\nsize: %d\nversion: %d\nmodified: %s\n", resp.Path, it.Kind, itemSize(it), it.Version, it.ModifiedAt)
		if it.Nlink > 1 {
			_, _ = fmt.Fprintf(stdout, "links: %d\n", it.Nlink)
		}
		return nil

	case "get":
		fs, cf, branch := filesFlags("files get", stderr, deps)
		rangeRaw := fs.String("range", "", "byte range START-END")
		outPath := fs.String("o", "", "write to FILE instead of stdout")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("files get requires <path>")
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		dst := stdout
		if *outPath != "" {
			f, err := os.Create(*outPath)
			if err != nil {
				return err
			}
			defer f.Close()
			dst = f
		}
		var written int64
		if *rangeRaw != "" {
			start, end, err := parseRange(*rangeRaw)
			if err != nil {
				return err
			}
			data, _, err := client.ReadRange(ctx, fs.Arg(0), *branch, start, end)
			if err != nil {
				return err
			}
			n, err := dst.Write(data)
			if err != nil {
				return err
			}
			written = int64(n)
		} else {
			written, err = client.Download(ctx, fs.Arg(0), *branch, dst)
			if err != nil {
				return err
			}
		}
		if *outPath != "" {
			_, _ = fmt.Fprintf(stdout, "wrote %d bytes to %s\n", written, *outPath)
		}
		return nil

	case "put":
		fs, cf, branch := filesFlags("files put", stderr, deps)
		overwrite := fs.Bool("overwrite", false, "replace an existing file")
		offset := fs.Int64("offset", -1, "write at byte offset in the existing file")
		mkdirs := fs.Bool("mkdirs", false, "create missing parent folders")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 2 {
			return fmt.Errorf("files put requires <local-file> <remote-path>")
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		var off *int64
		if *offset >= 0 {
			off = offset
		}
		res, _, err := uploadLocalFile(ctx, client, fs.Arg(0), fs.Arg(1), *branch, *overwrite, off, *mkdirs)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "uploaded %s (%d bytes, revision=%d)\n", fs.Arg(1), itemSize(res.Item), res.Revision)
		return nil

	case "mkdir":
		fs, cf, branch := filesFlags("files mkdir", stderr, deps)
		parents := fs.Bool("parents", false, "create missing parent folders")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("files mkdir requires <path>")
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		res, err := client.Mkdir(ctx, fs.Arg(0), *branch, *parents, nil)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "created %s (revision=%d)\n", fs.Arg(0), res.Revision)
		return nil

	case "mv":
		fs, cf, branch := filesFlags("files mv", stderr, deps)
		overwrite := fs.Bool("overwrite", false, "replace an existing destination")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 2 {
			return fmt.Errorf("files mv requires <from> <to>")
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		res, err := client.Rename(ctx, fs.Arg(0), fs.Arg(1), *branch, *overwrite)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "moved %s to %s (revision=%d)\n", fs.Arg(0), fs.Arg(1), res.Revision)
		return nil

	case "rm":
		fs, cf, branch := filesFlags("files rm", stderr, deps)
		recursive := fs.Bool("recursive", false, "remove folders and their contents")
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		if fs.NArg() != 1 {
			return fmt.Errorf("files rm requires <path>")
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		res, err := client.Delete(ctx, fs.Arg(0), *branch, *recursive)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "removed %s (%d items, revision=%d)\n", fs.Arg(0), res.DeletedCount, res.Revision)
		return nil

	case "sync":
		fs, cf, branch := filesFlags("files sync", stderr, deps)
		if err := parseInterspersed(fs, rest); err != nil {
			return err
		}
		client, err := newDriveClient(ctx, cf, deps)
		if err != nil {
			return err
		}
		res, err := client.Sync(ctx, *branch)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		_, _ = fmt.Fprintf(stdout, "synced branch %s at revision %d\n", res.BranchID, res.Revision)
		return nil

	default:
		return fmt.Errorf("unknown files subcommand %q", sub)
	}
}
