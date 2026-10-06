package syncworker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

type ControlManifestReadStatus string

const (
	ControlManifestMissing  ControlManifestReadStatus = "missing"
	ControlManifestNoChange ControlManifestReadStatus = "no-change"
	ControlManifestUpdated  ControlManifestReadStatus = "updated"
)

type ControlManifestReadRequest struct {
	Bucket   string
	Key      string
	LastETag string
}

type ControlManifestReadResult struct {
	Status       ControlManifestReadStatus
	ETag         string
	ContentBytes int
	Manifest     RemoteManifest
}

type ControlManifestReader struct {
	Store ObjectStore
}

func (reader ControlManifestReader) Read(ctx context.Context, request ControlManifestReadRequest) (ControlManifestReadResult, error) {
	head, err := reader.Store.HeadObject(ctx, request.Bucket, request.Key)
	if err != nil {
		if errors.Is(err, ErrObjectNotFound) {
			return ControlManifestReadResult{Status: ControlManifestMissing}, nil
		}
		return ControlManifestReadResult{}, fmt.Errorf("head control manifest: %w", err)
	}
	if head.ETag != "" && head.ETag == request.LastETag {
		return ControlManifestReadResult{Status: ControlManifestNoChange, ETag: head.ETag}, nil
	}
	data, err := reader.Store.GetObject(ctx, request.Bucket, request.Key)
	if err != nil {
		return ControlManifestReadResult{}, fmt.Errorf("get control manifest: %w", err)
	}
	var manifest RemoteManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return ControlManifestReadResult{}, fmt.Errorf("decode control manifest: %w", err)
	}
	return ControlManifestReadResult{
		Status:       ControlManifestUpdated,
		ETag:         head.ETag,
		ContentBytes: len(data),
		Manifest:     manifest,
	}, nil
}
