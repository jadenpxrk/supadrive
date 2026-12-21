package s3meta

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/google/uuid"

	"supadrive/internal/spaceapi"
)

func (b *Backend) ContentURL(ctx context.Context, path, branch string) (*spaceapi.ContentURLResponse, error) {
	stat, err := b.Stat(ctx, path, branch)
	if err != nil {
		return nil, err
	}
	if stat.Item.Kind != "file" {
		return nil, apiErr(400, "is_a_directory", fmt.Sprintf("%q is not a file", stat.Path))
	}
	url := ""
	if stat.Item.ObjectKey != "" {
		url = s3KeyScheme + stat.Item.ObjectKey
	}
	return &spaceapi.ContentURLResponse{
		URL:        url,
		ExpiresAt:  b.nowFn().UTC().Add(time.Hour).Format(time.RFC3339Nano),
		Item:       stat.Item,
		SlabOffset: clonePtr(stat.Item.SlabOffset),
		SlabLength: clonePtr(stat.Item.SlabLength),
	}, nil
}

func stripS3KeyURL(raw string) string {
	return strings.TrimPrefix(raw, s3KeyScheme)
}

func (b *Backend) FetchContent(ctx context.Context, targetURL string, offset, length int64) ([]byte, error) {
	key := stripS3KeyURL(targetURL)
	if key == "" {
		return []byte{}, nil
	}
	return b.store.GetRange(ctx, key, offset, length)
}

func (b *Backend) DownloadToWriter(ctx context.Context, targetURL string, dst io.Writer) (int64, error) {
	key := stripS3KeyURL(targetURL)
	if key == "" {
		return 0, nil
	}
	return b.store.GetToWriter(ctx, key, dst)
}

func (b *Backend) ReadRange(ctx context.Context, path, branch string, start, end int64) ([]byte, int64, error) {
	stat, err := b.Stat(ctx, path, branch)
	if err != nil {
		return nil, 0, err
	}
	it := stat.Item
	if it.Kind != "file" {
		return nil, 0, apiErr(400, "is_a_directory", fmt.Sprintf("%q is not a file", stat.Path))
	}
	var total int64
	if it.SizeBytes != nil {
		total = int64(*it.SizeBytes)
	}
	if it.ObjectKey == "" {
		return []byte{}, total, nil
	}
	if start < 0 {
		start = 0
	}
	if it.SlabOffset != nil && it.SlabLength != nil {
		slabLen := *it.SlabLength
		if start >= slabLen {
			return []byte{}, total, nil
		}
		reqEnd := slabLen - 1
		if end >= 0 && end < reqEnd {
			reqEnd = end
		}
		if reqEnd < start {
			return []byte{}, total, nil
		}
		data, err := b.store.GetRange(ctx, it.ObjectKey, *it.SlabOffset+start, reqEnd-start+1)
		if err != nil {
			return nil, 0, err
		}
		return data, total, nil
	}
	var length int64 = -1
	if end >= 0 {
		if end < start {
			return []byte{}, total, nil
		}
		length = end - start + 1
	}
	data, err := b.store.GetRange(ctx, it.ObjectKey, start, length)
	if err != nil {
		return nil, 0, err
	}
	return data, total, nil
}

func (b *Backend) Download(ctx context.Context, path, branch string, dst io.Writer) (int64, error) {
	return b.DownloadContent(ctx, path, branch, dst)
}

func (b *Backend) DownloadContent(ctx context.Context, path, branch string, dst io.Writer) (int64, error) {
	stat, err := b.Stat(ctx, path, branch)
	if err != nil {
		return 0, err
	}
	it := stat.Item
	if it.Kind != "file" {
		return 0, apiErr(400, "is_a_directory", fmt.Sprintf("%q is not a file", stat.Path))
	}
	if it.ObjectKey == "" {
		return 0, nil
	}
	if it.SlabOffset != nil && it.SlabLength != nil {
		data, err := b.store.GetRange(ctx, it.ObjectKey, *it.SlabOffset, *it.SlabLength)
		if err != nil {
			return 0, err
		}
		n, err := dst.Write(data)
		return int64(n), err
	}
	return b.store.GetToWriter(ctx, it.ObjectKey, dst)
}

func (b *Backend) PrepareSlab(_ context.Context, _ int64, _ string) (*spaceapi.SlabGrant, error) {
	id := uuid.NewString()
	key := b.layout.slabKey(id)
	return &spaceapi.SlabGrant{
		SlabID:    id,
		ObjectKey: key,
		Method:    "PUT",
		URL:       s3KeyScheme + key,
		Headers:   map[string]string{"Content-Type": "application/octet-stream"},
		ExpiresAt: b.nowFn().UTC().Add(time.Hour).Format(time.RFC3339Nano),
	}, nil
}

func (b *Backend) PrepareUpload(ctx context.Context, req spaceapi.PrepareUploadRequest) (*spaceapi.UploadGrant, error) {
	segs, err := parsePathSegments(req.Path)
	if err != nil {
		return nil, err
	}
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot upload to root")
	}
	if err := b.sync(ctx); err != nil {
		return nil, err
	}
	ct := req.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	uploadID := uuid.NewString()
	key := b.layout.objectKey(uuid.NewString())
	branchID := normBranch(req.Branch)
	now := b.nowFn().UTC()
	expiresAt := now.Add(time.Hour)
	b.uploadsMu.Lock()
	for id, u := range b.uploads {
		if now.After(u.expiresAt) {
			delete(b.uploads, id)
		}
	}
	b.uploads[uploadID] = &pendingUpload{
		uploadID:    uploadID,
		objectKey:   key,
		path:        formatPath(segs),
		branchID:    branchID,
		sizeBytes:   req.SizeBytes,
		contentType: ct,
		mode:        clonePtr(req.Mode),
		mkdirs:      req.Mkdirs,
		encrypted:   req.Encrypted,
		dekVersion:  clonePtr(req.DekVersion),
		sha256:      req.ContentSha256,
		expiresAt:   expiresAt,
	}
	b.uploadsMu.Unlock()
	sz := uint64(0)
	if req.SizeBytes > 0 {
		sz = uint64(req.SizeBytes)
	}
	return &spaceapi.UploadGrant{
		UploadID:  uploadID,
		Method:    "PUT",
		URL:       s3KeyScheme + key,
		Headers:   map[string]string{"Content-Type": ct},
		ObjectKey: key,
		ExpiresAt: expiresAt.Format(time.RFC3339Nano),
		Item: spaceapi.FileSpaceItem{
			FileSpaceID:   b.fileSpaceID,
			BranchID:      branchID,
			Kind:          "file",
			Name:          segs[len(segs)-1],
			SizeBytes:     &sz,
			ContentType:   ct,
			Mode:          clonePtr(req.Mode),
			ObjectKey:     key,
			ContentSha256: req.ContentSha256,
			Encrypted:     req.Encrypted,
			DekVersion:    clonePtr(req.DekVersion),
		},
	}, nil
}

func (b *Backend) PutPresigned(ctx context.Context, grant *spaceapi.UploadGrant, reader io.Reader, size int64) error {
	if grant == nil || grant.URL == "" {
		return apiErr(400, "invalid_grant", "upload grant url is required")
	}
	ct := ""
	if grant.Headers != nil {
		ct = grant.Headers["Content-Type"]
	}
	key := stripS3KeyURL(grant.URL)
	_, err := b.store.Put(ctx, key, ct, reader, size)
	return err
}

func (b *Backend) FinalizeUpload(ctx context.Context, uploadID string, req spaceapi.FinalizeUploadRequest) (*spaceapi.CommitResult, error) {
	b.uploadsMu.Lock()
	up, ok := b.uploads[uploadID]
	if ok {
		delete(b.uploads, uploadID)
	}
	b.uploadsMu.Unlock()
	if !ok {
		return nil, apiErr(404, "upload_not_found", fmt.Sprintf("upload %q not found", uploadID))
	}
	branchID := up.branchID
	if req.Branch != "" {
		branchID = normBranch(req.Branch)
	}
	dekVer := up.dekVersion
	if req.DekVersion != nil {
		dekVer = clonePtr(req.DekVersion)
	}
	segs, err := parsePathSegments(up.path)
	if err != nil {
		return nil, err
	}
	sz := uint64(0)
	if up.sizeBytes > 0 {
		sz = uint64(up.sizeBytes)
	}
	return b.commitItem(ctx, branchID, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.putFileOp(segs, fileSpec{
			objectKey:   up.objectKey,
			sizeBytes:   sz,
			contentType: up.contentType,
			mode:        up.mode,
			mkdirs:      up.mkdirs,
			sha256:      up.sha256,
			encrypted:   up.encrypted,
			dekVersion:  dekVer,
			overwrite:   true,
		})
	})
}

func (b *Backend) uploadBytes(ctx context.Context, data []byte, contentType string) (string, string, error) {
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])
	if len(data) == 0 {
		return "", shaHex, nil
	}
	key := b.layout.objectKey(uuid.NewString())
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	if _, err := b.store.Put(ctx, key, contentType, bytes.NewReader(data), int64(len(data))); err != nil {
		return "", "", err
	}
	return key, shaHex, nil
}
