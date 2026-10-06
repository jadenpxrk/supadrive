package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"supadrive/internal/s3client"
	"supadrive/internal/syncworker"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func namespaceListingFromManifest(manifest remoteManifest, deviceID, cacheRoot string) (fsNamespace, int) {
	namespace := fsNamespace{
		SchemaVersion: 1,
		Workspace:     manifest.Workspace,
		DeviceID:      deviceID,
		CacheRoot:     cacheRoot,
		Revision:      manifest.Revision,
		Directories:   append([]syncworker.ManifestDirectory(nil), manifest.Directories...),
		Files:         make([]fsFile, 0, len(manifest.Files)),
	}
	var skippedAppleDouble int
	for _, file := range manifest.Files {
		if syncworker.IsLocalVolumeMetaPath(file.Path) {
			skippedAppleDouble++
			continue
		}
		chunks := append([]fsChunk(nil), file.Chunks...)
		backendType := "presigned-url"
		if len(chunks) > 0 || (file.UploadStatus != "" && file.UploadStatus != "complete") {
			backendType = "chunked-s3"
			for i := range chunks {
				if chunks[i].Status == "" {
					chunks[i].Status = "available"
				}
			}
		}
		namespace.Files = append(namespace.Files, fsFile{
			FileID:           file.FileID,
			Version:          file.Version,
			Path:             file.Path,
			LogicalSizeBytes: file.LogicalSizeBytes,
			ModifiedTime:     file.ModifiedTime,
			Workspace:        firstNonEmpty(file.Workspace, manifest.Workspace),
			Source:           file.Source,
			Type:             file.Type,
			BackendType:      backendType,
			Bucket:           file.Bucket,
			Region:           file.Region,
			Key:              file.Key,
			Endpoint:         file.Endpoint,
			Tags:             file.Tags,
			UploadStatus:     file.UploadStatus,
			ChunkSizeBytes:   file.ChunkSizeBytes,
			Chunks:           chunks,
		})
	}
	return namespace, skippedAppleDouble
}

func namespaceFromManifest(
	ctx context.Context,
	readURLSigner objectReadURLSigner,
	manifest remoteManifest,
	previousNamespace *fsNamespace,
	defaultBucket string,
	defaultRegion string,
	defaultEndpoint string,
	cacheRoot string,
	presignExpires time.Duration,
	now time.Time,
) (fsNamespace, int, error) {
	namespace := fsNamespace{
		SchemaVersion: 1,
		Workspace:     manifest.Workspace,
		CacheRoot:     cacheRoot,
		Revision:      manifest.Revision,
		Directories:   append([]syncworker.ManifestDirectory(nil), manifest.Directories...),
		Files:         make([]fsFile, 0, len(manifest.Files)),
	}
	previousFiles := make(map[string]fsFile)
	if previousNamespace != nil {
		for _, file := range previousNamespace.Files {
			previousFiles[namespaceFileIdentity(file.FileID, file.Path)] = file
		}
	}
	var skippedAppleDouble int
	for _, file := range manifest.Files {
		if syncworker.IsLocalVolumeMetaPath(file.Path) {
			skippedAppleDouble++
			continue
		}
		fileBucket := firstNonEmpty(file.Bucket, defaultBucket)
		fileRegion := firstNonEmpty(file.Region, defaultRegion)
		fileEndpoint := firstNonEmpty(file.Endpoint, defaultEndpoint)
		backendType := "presigned-url"
		presignedURL := ""
		urlExpiresAt := ""
		previousFile, hasPreviousFile := previousFiles[namespaceFileIdentity(file.FileID, file.Path)]
		unchangedFile := hasPreviousFile && previousFile.Version == file.Version && previousFile.Key == file.Key
		chunks := append([]fsChunk(nil), file.Chunks...)
		if len(chunks) > 0 || (file.UploadStatus != "" && file.UploadStatus != "complete") {
			backendType = "chunked-s3"
			for i := range chunks {
				chunkBucket := firstNonEmpty(chunks[i].Bucket, fileBucket)
				chunkRegion := firstNonEmpty(chunks[i].Region, fileRegion)
				chunkEndpoint := firstNonEmpty(chunks[i].Endpoint, fileEndpoint)
				chunks[i].Bucket = chunkBucket
				chunks[i].Region = chunkRegion
				chunks[i].Endpoint = chunkEndpoint
				if chunks[i].Status == "" {
					chunks[i].Status = "available"
				}
				if unchangedFile {
					if previousChunk, ok := reusableChunk(previousFile.Chunks, chunks[i], now, presignExpires); ok {
						chunks[i].URL = previousChunk.URL
						chunks[i].URLExpiresAt = previousChunk.URLExpiresAt
						continue
					}
				}
				signedURL, err := readURLSigner.PresignGetObject(ctx, chunkBucket, chunks[i].Key, presignExpires)
				if err != nil {
					return fsNamespace{}, skippedAppleDouble, fmt.Errorf("presign chunk object %q: %w", chunks[i].Key, err)
				}
				chunks[i].URL = signedURL
				chunks[i].URLExpiresAt = now.Add(presignExpires).UTC().Format(time.RFC3339Nano)
			}
		} else {
			if unchangedFile && reusableReadURL(previousFile.URL, previousFile.URLExpiresAt, now, presignExpires) {
				presignedURL = previousFile.URL
				urlExpiresAt = previousFile.URLExpiresAt
			} else {
				signedURL, err := readURLSigner.PresignGetObject(ctx, fileBucket, file.Key, presignExpires)
				if err != nil {
					return fsNamespace{}, skippedAppleDouble, fmt.Errorf("presign object %q: %w", file.Key, err)
				}
				presignedURL = signedURL
				urlExpiresAt = now.Add(presignExpires).UTC().Format(time.RFC3339Nano)
			}
		}
		namespace.Files = append(namespace.Files, fsFile{
			FileID:           file.FileID,
			Version:          file.Version,
			Path:             file.Path,
			LogicalSizeBytes: file.LogicalSizeBytes,
			ModifiedTime:     file.ModifiedTime,
			Workspace:        firstNonEmpty(file.Workspace, manifest.Workspace),
			Source:           file.Source,
			Type:             file.Type,
			BackendType:      backendType,
			URL:              presignedURL,
			URLExpiresAt:     urlExpiresAt,
			Bucket:           fileBucket,
			Region:           fileRegion,
			Key:              file.Key,
			Endpoint:         fileEndpoint,
			Tags:             file.Tags,
			UploadStatus:     file.UploadStatus,
			ChunkSizeBytes:   file.ChunkSizeBytes,
			Chunks:           chunks,
		})
	}
	return namespace, skippedAppleDouble, nil
}

func namespaceFileIdentity(fileID, path string) string {
	if fileID != "" {
		return "id:" + fileID
	}
	return "path:" + path
}

func reusableReadURL(url, expiresAt string, now time.Time, presignExpires time.Duration) bool {
	if url == "" || expiresAt == "" {
		return false
	}
	expiry, err := time.Parse(time.RFC3339Nano, expiresAt)
	if err != nil {
		return false
	}
	safetyWindow := presignExpires / 10
	if safetyWindow > 5*time.Minute {
		safetyWindow = 5 * time.Minute
	}
	return expiry.After(now.Add(safetyWindow))
}

func reusableChunk(previous []fsChunk, next fsChunk, now time.Time, presignExpires time.Duration) (fsChunk, bool) {
	for _, chunk := range previous {
		if chunk.Index == next.Index && chunk.Offset == next.Offset && chunk.Length == next.Length && chunk.Key == next.Key &&
			reusableReadURL(chunk.URL, chunk.URLExpiresAt, now, presignExpires) {
			return chunk, true
		}
	}
	return fsChunk{}, false
}

func manifestFromNamespace(namespace fsNamespace, deviceID string) remoteManifest {
	manifest := remoteManifest{
		SchemaVersion: 1,
		Workspace:     namespace.Workspace,
		Publisher:     deviceID,
		PublishedAt:   time.Now().UTC().Format(time.RFC3339Nano),
		Files:         make([]manifestFile, 0, len(namespace.Files)),
	}
	for _, file := range namespace.Files {
		if syncworker.IsLocalVolumeMetaPath(file.Path) {
			continue
		}
		chunks := append([]fsChunk(nil), file.Chunks...)
		for i := range chunks {
			chunks[i].URL = ""
		}
		manifest.Files = append(manifest.Files, manifestFile{
			FileID:           stableFileID(file.Path),
			Path:             file.Path,
			LogicalSizeBytes: file.LogicalSizeBytes,
			ModifiedTime:     file.ModifiedTime,
			Workspace:        firstNonEmpty(file.Workspace, namespace.Workspace),
			Source:           file.Source,
			Type:             file.Type,
			Bucket:           file.Bucket,
			Region:           file.Region,
			Key:              file.Key,
			Endpoint:         file.Endpoint,
			Tags:             file.Tags,
			UploadStatus:     file.UploadStatus,
			ChunkSizeBytes:   file.ChunkSizeBytes,
			Chunks:           chunks,
		})
	}
	return manifest
}

func putControlManifest(ctx context.Context, client *s3.Client, bucket, controlKey string, namespace fsNamespace, deviceID string) error {
	manifest := manifestFromNamespace(namespace, deviceID)
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode remote manifest: %w", err)
	}
	data = append(data, '\n')
	_, err = client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(controlKey),
		Body:        bytes.NewReader(data),
		ContentType: aws.String("application/vnd.supadrive.namespace+json"),
	})
	if err != nil {
		return fmt.Errorf("put control manifest: %w", err)
	}
	return nil
}

func upsertNamespaceFile(namespace *fsNamespace, file fsFile) {
	for i := range namespace.Files {
		if namespace.Files[i].Path == file.Path {
			namespace.Files[i] = file
			return
		}
	}
	namespace.Files = append(namespace.Files, file)
}

func tagsForWrittenFile(path, contentType string) []string {
	tags := []string{"supadrive-upload"}
	if strings.HasPrefix(contentType, "video/") {
		tags = append(tags, "media")
	}
	if ext := strings.TrimPrefix(filepath.Ext(path), "."); ext != "" {
		tags = append(tags, ext)
	}
	return tags
}

func pathJoinS3(parts ...string) string {
	joined := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.Trim(part, "/")
		if part == "" {
			continue
		}
		joined = append(joined, part)
	}
	return strings.Join(joined, "/")
}

func defaultWriteObjectPrefix(controlKey string) string {
	parent := filepath.ToSlash(filepath.Dir(strings.Trim(controlKey, "/")))
	if parent == "." || parent == "/" || parent == "" {
		parent = "_supadrive/control/workspaces/supadrive-runtime"
	}
	return pathJoinS3(parent, "objects")
}

func newS3Client(ctx context.Context, region, endpointURL, profile string) (*s3.Client, error) {
	loadOptions := []func(*config.LoadOptions) error{config.WithRegion(region)}
	if profile != "" {
		loadOptions = append(loadOptions, config.WithSharedConfigProfile(profile))
	}
	cfg, err := config.LoadDefaultConfig(ctx, loadOptions...)
	if err != nil {
		return nil, fmt.Errorf("load AWS config: %w", err)
	}
	return s3.NewFromConfig(cfg, func(options *s3.Options) {
		s3client.Configure(options, endpointURL)
	}), nil
}

func readNamespace(path string) (fsNamespace, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return fsNamespace{}, fmt.Errorf("read namespace: %w", err)
	}
	var namespace fsNamespace
	if err := json.Unmarshal(data, &namespace); err != nil {
		return fsNamespace{}, fmt.Errorf("decode namespace: %w", err)
	}
	return namespace, nil
}

func writeNamespace(outPath string, namespace fsNamespace) error {
	data, err := json.MarshalIndent(namespace, "", "  ")
	if err != nil {
		return fmt.Errorf("encode namespace: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(outPath), 0o700); err != nil {
		return fmt.Errorf("create namespace directory: %w", err)
	}
	tempPath := outPath + ".tmp"
	if err := os.WriteFile(tempPath, data, 0o600); err != nil {
		return fmt.Errorf("write namespace: %w", err)
	}
	if err := os.Rename(tempPath, outPath); err != nil {
		return fmt.Errorf("replace namespace: %w", err)
	}
	return nil
}
