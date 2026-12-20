//go:build !supadrive_cgofuse

package main

import (
	"context"
	"io"
	"strings"

	"supadrive/internal/s3meta"
	"supadrive/internal/spaceapi"
)

type driveClient interface {
	spaceapi.Backend
	ReadRange(ctx context.Context, path, branch string, start, end int64) ([]byte, int64, error)
	Download(ctx context.Context, path, branch string, dst io.Writer) (int64, error)
	WriteContent(ctx context.Context, path, branch string, body io.Reader, opts spaceapi.WriteContentOptions) (*spaceapi.CommitResult, error)
	Sync(ctx context.Context, branch string) (*spaceapi.SyncResponse, error)
	ListBranches(ctx context.Context) (*spaceapi.ListBranchesResponse, error)
	CreateBranch(ctx context.Context, req spaceapi.CreateBranchRequest) (*spaceapi.BranchSummary, error)
	BranchConflicts(ctx context.Context, branchID, targetBranch string) (*spaceapi.BranchConflictsResponse, error)
	LandBranch(ctx context.Context, branchID string, req spaceapi.LandBranchRequest) (*spaceapi.LandBranchResult, error)
	DeleteBranch(ctx context.Context, branchID string) (*spaceapi.DeleteBranchResponse, error)
	ListVersions(ctx context.Context, path, branch string, limit int) (*spaceapi.ListVersionsResponse, error)
	RevertVersion(ctx context.Context, path, branch string, version int) (*spaceapi.CommitResult, error)
}

type s3DriveClient struct {
	*s3meta.Backend
}

func (c s3DriveClient) RevertVersion(ctx context.Context, path, branch string, version int) (*spaceapi.CommitResult, error) {
	return c.Backend.RevertVersion(ctx, spaceapi.RevertVersionRequest{
		Path:    path,
		Branch:  branch,
		Version: version,
	})
}

var (
	_ driveClient = (*spaceapi.Client)(nil)
	_ driveClient = s3DriveClient{}
)

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func openS3Backend(ctx context.Context, cf *commonFlags, deps cliDeps) (*s3meta.Backend, error) {
	bucket, prefix, err := s3meta.ParseS3URL(cf.s3URL)
	if err != nil {
		return nil, err
	}
	region := firstNonEmpty(cf.s3Region, "us-east-1")
	endpoint := strings.TrimSpace(cf.s3Endpoint)
	cfg := s3meta.S3Config{
		Bucket:          bucket,
		Prefix:          prefix,
		Region:          region,
		EndpointURL:     endpoint,
		AccessKeyID:     deps.getenv("AWS_ACCESS_KEY_ID"),
		SecretAccessKey: deps.getenv("AWS_SECRET_ACCESS_KEY"),
		SessionToken:    deps.getenv("AWS_SESSION_TOKEN"),
	}
	spaceID := "s3:" + bucket
	if prefix != "" {
		spaceID += "/" + prefix
	}
	cs := cf.caseSensitive
	opts := s3meta.Options{
		Bucket:             bucket,
		Prefix:             prefix,
		Region:             region,
		EndpointURL:        endpoint,
		FileSpaceID:        spaceID,
		CaseSensitive:      &cs,
		CheckpointInterval: cf.checkpointInterval,
	}
	if deps.openS3 != nil {
		return deps.openS3(ctx, cfg, opts)
	}
	store, err := s3meta.NewS3Store(ctx, cfg)
	if err != nil {
		return nil, err
	}
	opts.Store = store
	return s3meta.New(opts)
}

func newDriveClient(ctx context.Context, cf *commonFlags, deps cliDeps) (driveClient, error) {
	if strings.TrimSpace(cf.s3URL) != "" {
		b, err := openS3Backend(ctx, cf, deps)
		if err != nil {
			return nil, err
		}
		return s3DriveClient{Backend: b}, nil
	}
	return newClient(cf, deps)
}
