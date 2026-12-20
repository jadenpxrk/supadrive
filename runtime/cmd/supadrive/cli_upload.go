//go:build !supadrive_cgofuse

package main

import (
	"context"
	crand "crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"
	"time"

	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

type uploadJob struct {
	ID        string          `json:"id"`
	Sources   []string        `json:"sources"`
	Into      string          `json:"into"`
	Branch    string          `json:"branch,omitempty"`
	Overwrite bool            `json:"overwrite"`
	Completed map[string]bool `json:"completed"`
	Status    string          `json:"status"`
	Error     string          `json:"error,omitempty"`
	CreatedAt time.Time       `json:"createdAt"`
	UpdatedAt time.Time       `json:"updatedAt"`
}

type uploadFile struct {
	local  string
	remote string
}

type uploadSummary struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	Total    int    `json:"total"`
	Uploaded int    `json:"uploaded"`
	Skipped  int    `json:"skipped"`
	Bytes    int64  `json:"bytes"`
}

func uploadsDir(deps cliDeps) (string, error) {
	dir, err := stateDir(deps)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "uploads"), nil
}

func uploadJobPath(deps cliDeps, id string) (string, error) {
	if id == "" || strings.ContainsAny(id, `/\`) || strings.Contains(id, "..") {
		return "", fmt.Errorf("invalid upload ID %q", id)
	}
	dir, err := uploadsDir(deps)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, id+".json"), nil
}

func saveUploadJob(deps cliDeps, job *uploadJob) error {
	p, err := uploadJobPath(deps, job.ID)
	if err != nil {
		return err
	}
	job.UpdatedAt = time.Now().UTC()
	return writePrivateJSON(p, job)
}

func loadUploadJob(deps cliDeps, id string) (*uploadJob, error) {
	p, err := uploadJobPath(deps, id)
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("upload %s not found", id)
	}
	if err != nil {
		return nil, err
	}
	var job uploadJob
	if err := json.Unmarshal(data, &job); err != nil {
		return nil, err
	}
	if job.Completed == nil {
		job.Completed = map[string]bool{}
	}
	return &job, nil
}

func listUploadJobs(deps cliDeps) ([]uploadJob, error) {
	dir, err := uploadsDir(deps)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []uploadJob{}, nil
	}
	if err != nil {
		return nil, err
	}
	jobs := []uploadJob{}
	for _, ent := range entries {
		if !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		job, err := loadUploadJob(deps, strings.TrimSuffix(ent.Name(), ".json"))
		if err == nil {
			jobs = append(jobs, *job)
		}
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].CreatedAt.Before(jobs[j].CreatedAt) })
	return jobs, nil
}

func collectUploadFiles(job *uploadJob) ([]uploadFile, error) {
	var files []uploadFile
	for _, src := range job.Sources {
		info, err := os.Stat(src)
		if err != nil {
			return nil, err
		}
		base := path.Join(job.Into, filepath.Base(src))
		if !info.IsDir() {
			files = append(files, uploadFile{local: src, remote: base})
			continue
		}
		err = filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if !d.Type().IsRegular() {
				return nil
			}
			rel, err := filepath.Rel(src, p)
			if err != nil {
				return err
			}
			files = append(files, uploadFile{local: p, remote: path.Join(base, filepath.ToSlash(rel))})
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	return files, nil
}

func runUploadJob(ctx context.Context, client *spaceapi.Client, deps cliDeps, job *uploadJob) (uploadSummary, error) {
	sum := uploadSummary{ID: job.ID}
	files, err := collectUploadFiles(job)
	if err != nil {
		return sum, err
	}
	sum.Total = len(files)
	job.Status = "running"
	job.Error = ""
	if err := saveUploadJob(deps, job); err != nil {
		return sum, err
	}
	for _, f := range files {
		if job.Completed[f.local] {
			sum.Skipped++
			continue
		}
		_, n, err := uploadLocalFile(ctx, client, f.local, f.remote, job.Branch, job.Overwrite, nil, true)
		if err != nil {
			job.Status = "failed"
			job.Error = err.Error()
			_ = saveUploadJob(deps, job)
			sum.Status = job.Status
			return sum, fmt.Errorf("upload %s: %w (resume with supadrive upload --resume %s)", f.local, err, job.ID)
		}
		job.Completed[f.local] = true
		sum.Uploaded++
		sum.Bytes += n
		if err := saveUploadJob(deps, job); err != nil {
			return sum, err
		}
	}
	job.Status = "completed"
	sum.Status = job.Status
	return sum, saveUploadJob(deps, job)
}

func uploadLocalFile(ctx context.Context, client driveClient, localPath, remotePath, branch string, overwrite bool, offset *int64, mkdirs bool) (*spaceapi.CommitResult, int64, error) {
	file, err := os.Open(localPath)
	if err != nil {
		return nil, 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, 0, err
	}
	size := info.Size()
	writeInline := func() (*spaceapi.CommitResult, int64, error) {
		res, err := client.WriteContent(ctx, remotePath, branch, file, spaceapi.WriteContentOptions{Overwrite: &overwrite, Offset: offset, Mkdirs: mkdirs})
		return res, size, err
	}
	if offset != nil || size <= posixfs.DefaultInlineMaxBytes {
		return writeInline()
	}
	mode := "none"
	if ec, ok := client.(interface {
		EncryptionKey(context.Context) (*spaceapi.EncryptionKeyInfo, error)
	}); ok {
		keyInfo, err := ec.EncryptionKey(ctx)
		if err != nil && !isEndpointUnsupported(err) {
			return nil, 0, err
		}
		if err == nil && keyInfo.EncryptionMode != "" {
			mode = keyInfo.EncryptionMode
		}
	}
	if mode != "none" {
		return writeInline()
	}
	if !overwrite {
		_, err := client.Stat(ctx, remotePath, branch)
		if err == nil {
			return nil, 0, fmt.Errorf("%s already exists (pass --overwrite to replace it)", remotePath)
		}
		var apiErr *spaceapi.APIError
		if !errors.As(err, &apiErr) || apiErr.StatusCode != 404 {
			return nil, 0, err
		}
	}
	grant, err := client.PrepareUpload(ctx, spaceapi.PrepareUploadRequest{
		Path:        remotePath,
		SizeBytes:   size,
		ContentType: "application/octet-stream",
		Mkdirs:      mkdirs,
		Branch:      branch,
	})
	if isEndpointUnsupported(err) {
		return writeInline()
	}
	if err != nil {
		return nil, 0, err
	}
	if err := client.PutPresigned(ctx, grant, file, size); err != nil {
		return nil, 0, err
	}
	res, err := client.FinalizeUpload(ctx, grant.UploadID, spaceapi.FinalizeUploadRequest{Branch: branch})
	return res, size, err
}

func cmdUpload(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	fs, cf := newClientFlags("upload", stderr, deps)
	into := fs.String("into", "/", "remote folder to upload into")
	branch := fs.String("branch", "", "branch name")
	overwrite := fs.Bool("overwrite", false, "replace existing remote files")
	list := fs.Bool("list", false, "list upload jobs")
	resume := fs.String("resume", "", "resume an upload job by ID")
	cancelID := fs.String("cancel", "", "cancel an upload job by ID")
	if err := parseInterspersed(fs, args); err != nil {
		return err
	}
	switch {
	case *list:
		jobs, err := listUploadJobs(deps)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"uploads": jobs})
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "ID\tSTATUS\tDONE\tINTO\tUPDATED")
		for _, j := range jobs {
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%d\t%s\t%s\n", j.ID, j.Status, len(j.Completed), j.Into, j.UpdatedAt.Format(time.RFC3339))
		}
		return tw.Flush()
	case *cancelID != "":
		p, err := uploadJobPath(deps, *cancelID)
		if err != nil {
			return err
		}
		if err := os.Remove(p); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return fmt.Errorf("upload %s not found", *cancelID)
			}
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"id": *cancelID, "status": "cancelled"})
		}
		_, _ = fmt.Fprintf(stdout, "cancelled upload %s\n", *cancelID)
		return nil
	}

	var job *uploadJob
	if *resume != "" {
		var err error
		job, err = loadUploadJob(deps, *resume)
		if err != nil {
			return err
		}
	} else {
		if fs.NArg() == 0 {
			return fmt.Errorf("upload requires <local-path...>, --list, --resume, or --cancel")
		}
		buf := make([]byte, 6)
		if _, err := crand.Read(buf); err != nil {
			return err
		}
		id := "up_" + hex.EncodeToString(buf)
		sources := make([]string, 0, fs.NArg())
		for _, src := range fs.Args() {
			abs, err := filepath.Abs(src)
			if err != nil {
				return err
			}
			if _, err := os.Stat(abs); err != nil {
				return err
			}
			sources = append(sources, abs)
		}
		target := *into
		if !strings.HasPrefix(target, "/") {
			target = "/" + target
		}
		now := time.Now().UTC()
		job = &uploadJob{ID: id, Sources: sources, Into: path.Clean(target), Branch: *branch, Overwrite: *overwrite, Completed: map[string]bool{}, Status: "pending", CreatedAt: now}
	}
	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	sum, err := runUploadJob(context.Background(), client, deps, job)
	if err != nil {
		if cf.jsonOut {
			_ = writeJSON(stdout, sum)
		}
		return err
	}
	if cf.jsonOut {
		return writeJSON(stdout, sum)
	}
	_, _ = fmt.Fprintf(stdout, "upload %s completed: %d uploaded, %d already done, %s\n", sum.ID, sum.Uploaded, sum.Skipped, formatBytes(sum.Bytes))
	return nil
}
