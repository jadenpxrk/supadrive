package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"supadrive/internal/syncworker"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
)

func readPriorityRequests(requestsDir string) ([]priorityRequest, error) {
	entries, err := os.ReadDir(requestsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read priority request directory: %w", err)
	}
	var requests []priorityRequest
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(requestsDir, entry.Name()))
		if err != nil {
			return nil, fmt.Errorf("read priority request %q: %w", entry.Name(), err)
		}
		var request priorityRequest
		if err := json.Unmarshal(data, &request); err != nil {
			return nil, fmt.Errorf("decode priority request %q: %w", entry.Name(), err)
		}
		requests = append(requests, request)
	}
	return requests, nil
}

func readPriorityRequestsWithSignature(requestsDir string) ([]priorityRequest, string, error) {
	requests, err := readPriorityRequests(requestsDir)
	if err != nil {
		return nil, "", err
	}
	data, err := json.Marshal(requests)
	if err != nil {
		return nil, "", fmt.Errorf("encode priority request signature: %w", err)
	}
	return requests, fmt.Sprintf("%x", stableFileID(string(data))), nil
}

func putPriorityManifest(ctx context.Context, client *s3.Client, bucket, priorityKey, deviceID string, requests []priorityRequest) error {
	manifest := priorityManifest{
		SchemaVersion: 1,
		Publisher:     deviceID,
		PublishedAt:   time.Now().UTC().Format(time.RFC3339Nano),
		Requests:      requests,
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode priority manifest: %w", err)
	}
	data = append(data, '\n')
	_, err = client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(priorityKey),
		Body:        bytes.NewReader(data),
		ContentType: aws.String("application/vnd.supadrive.priority+json"),
	})
	if err != nil {
		return fmt.Errorf("put priority manifest: %w", err)
	}
	return nil
}

func archivePriorityRequests(requestsDir string, requests []priorityRequest) (int, error) {
	if len(requests) == 0 {
		return 0, nil
	}
	publishedDir := filepath.Join(requestsDir, "Published")
	if err := os.MkdirAll(publishedDir, 0o700); err != nil {
		return 0, fmt.Errorf("create priority archive directory: %w", err)
	}
	var archived int
	for _, request := range requests {
		requestID := request.RequestID
		if requestID == "" {
			continue
		}
		source := filepath.Join(requestsDir, requestID+".json")
		if _, err := os.Stat(source); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return archived, fmt.Errorf("stat priority request %q: %w", source, err)
		}
		target := filepath.Join(publishedDir, requestID+"-"+time.Now().UTC().Format("20060102T150405.000000000Z")+".json")
		if err := os.Rename(source, target); err != nil {
			return archived, fmt.Errorf("archive priority request %q: %w", source, err)
		}
		archived++
	}
	return archived, nil
}

func getPriorityManifest(ctx context.Context, client *s3.Client, bucket, priorityKey string) (priorityManifest, bool, error) {
	if priorityKey == "" {
		return priorityManifest{}, false, nil
	}
	out, err := client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(priorityKey),
	})
	if err != nil {
		var apiErr smithy.APIError
		if errors.As(err, &apiErr) && (apiErr.ErrorCode() == "NoSuchKey" || apiErr.ErrorCode() == "NotFound") {
			return priorityManifest{}, false, nil
		}
		return priorityManifest{}, false, fmt.Errorf("get priority manifest: %w", err)
	}
	defer out.Body.Close()
	data, err := io.ReadAll(out.Body)
	if err != nil {
		return priorityManifest{}, false, fmt.Errorf("read priority manifest: %w", err)
	}
	var manifest priorityManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return priorityManifest{}, false, fmt.Errorf("decode priority manifest: %w", err)
	}
	return manifest, true, nil
}

func nextUploadIndex(
	ctx context.Context,
	client *s3.Client,
	bucket string,
	priorityKey string,
	path string,
	chunkCount int,
	uploaded map[int]bool,
	handled map[string]bool,
) (int, string, error) {
	manifest, ok, err := getPriorityManifest(ctx, client, bucket, priorityKey)
	if err != nil {
		return -1, "", err
	}
	if !ok {
		return -1, "", nil
	}
	for _, request := range manifest.Requests {
		if syncworker.SupadriveManifestPathKey(request.Path) != syncworker.SupadriveManifestPathKey(path) {
			continue
		}
		for _, chunk := range request.Chunks {
			if chunk.Index < 0 || chunk.Index >= chunkCount || uploaded[chunk.Index] {
				continue
			}
			chunkKey := syncworker.PriorityChunkKey(request.RequestID, chunk.Index)
			if handled[chunkKey] {
				continue
			}
			handled[chunkKey] = true
			fmt.Printf("priorityObserved requestID=%s path=%q requestedOffset=%d requestedLength=%d selectedChunk=%d requestingDeviceID=%s publishedAt=%s\n",
				request.RequestID, request.Path, request.RequestedOffset, request.RequestedLength, chunk.Index, request.RequestingDeviceID, manifest.PublishedAt)
			return chunk.Index, request.RequestID, nil
		}
	}
	return -1, "", nil
}

func nextSequentialUploadIndex(chunkCount int, uploaded map[int]bool) int {
	for index := 0; index < chunkCount; index++ {
		if !uploaded[index] {
			return index
		}
	}
	return -1
}

func stableFileID(path string) string {
	var hash uint64 = 14_695_981_039_346_656_037
	for _, b := range []byte(strings.TrimSpace(path)) {
		hash ^= uint64(b)
		hash *= 1_099_511_628_211
	}
	return fmt.Sprintf("%016x", hash&0x7fff_ffff_ffff_ffff)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}
