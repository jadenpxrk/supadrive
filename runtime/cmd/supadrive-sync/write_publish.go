package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"supadrive/internal/syncworker"
)

func readWriteManifest(path string) (writeManifest, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return writeManifest{}, fmt.Errorf("read write manifest: %w", err)
	}
	var manifest writeManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return writeManifest{}, fmt.Errorf("decode write manifest: %w", err)
	}
	return manifest, nil
}

func firstProgressiveWrittenFile(files []writtenFile) (writtenFile, int, bool) {
	var skipped int
	for _, file := range files {
		if syncworker.IsLocalVolumeMetaPath(file.Path) {
			skipped++
			continue
		}
		return file, skipped, true
	}
	return writtenFile{}, skipped, false
}

func publishPendingWrites(
	ctx context.Context,
	store syncworker.ObjectStore,
	mutations syncworker.FileMutationClient,
	progressive syncworker.ProgressiveFileMutationClient,
	bucket string,
	region string,
	endpointURL string,
	controlKey string,
	priorityKey string,
	deviceID string,
	namespacePath string,
	writeManifestPath string,
	objectPrefix string,
	chunkSize int64,
) (autoWritePublishSummary, error) {
	publisher := syncworker.StagedWritePublisher{Store: store, Mutations: mutations, Progressive: progressive, Logf: stdoutLogf, Settle: syncworker.StagedWriteSettleWindow}
	return publisher.PublishPending(ctx, syncworker.StagedWritePublishRequest{
		Bucket:            bucket,
		Region:            region,
		EndpointURL:       endpointURL,
		ControlKey:        controlKey,
		PriorityKey:       priorityKey,
		DeviceID:          deviceID,
		NamespacePath:     namespacePath,
		WriteManifestPath: writeManifestPath,
		ObjectPrefix:      objectPrefix,
		ChunkSize:         chunkSize,
	})
}

func publishStagedWrite(
	ctx context.Context,
	store syncworker.ObjectStore,
	bucket string,
	region string,
	endpointURL string,
	controlKey string,
	priorityKey string,
	deviceID string,
	namespacePath string,
	objectPrefix string,
	chunkSize int64,
	written writtenFile,
	namespace *fsNamespace,
) (autoWritePublishSummary, error) {
	publisher := syncworker.StagedWritePublisher{Store: store, Logf: stdoutLogf, Settle: syncworker.StagedWriteSettleWindow}
	return publisher.PublishStaged(ctx, syncworker.StagedWritePublishRequest{
		Bucket:        bucket,
		Region:        region,
		EndpointURL:   endpointURL,
		ControlKey:    controlKey,
		PriorityKey:   priorityKey,
		DeviceID:      deviceID,
		NamespacePath: namespacePath,
		ObjectPrefix:  objectPrefix,
		ChunkSize:     chunkSize,
	}, written, namespace)
}

func namespaceFileByPath(namespace fsNamespace, path string) (fsFile, bool) {
	key := supadriveManifestPathKey(path)
	for _, file := range namespace.Files {
		if supadriveManifestPathKey(file.Path) == key {
			return file, true
		}
	}
	return fsFile{}, false
}

func countUploadedBelow(uploaded map[int]bool, limit int) int {
	count := 0
	for index := range uploaded {
		if index >= 0 && index < limit {
			count++
		}
	}
	return count
}

func stagedWriteObjectBase(prefix, deviceID string, written writtenFile) string {
	name := filepath.Base(written.Path)
	if name == "." || name == string(filepath.Separator) || strings.TrimSpace(name) == "" {
		name = stableFileID(written.Path)
	}
	return pathJoinS3(prefix, deviceID, stableFileID(written.Path), name)
}

func supadriveManifestPathKey(path string) string {
	return "/" + strings.Trim(strings.TrimSpace(path), "/")
}

func archivePublishedWrites(writeManifestPath string, files []writtenFile) error {
	if len(files) == 0 {
		return nil
	}
	archive := writeManifest{
		SchemaVersion: 1,
		Files:         files,
	}
	data, err := json.MarshalIndent(archive, "", "  ")
	if err != nil {
		return fmt.Errorf("encode published write archive: %w", err)
	}
	data = append(data, '\n')
	archiveDir := filepath.Join(filepath.Dir(writeManifestPath), "PublishedWrites")
	if err := os.MkdirAll(archiveDir, 0o700); err != nil {
		return fmt.Errorf("create published write archive directory: %w", err)
	}
	archivePath := filepath.Join(archiveDir, time.Now().UTC().Format("20060102T150405.000000000Z")+".json")
	if err := os.WriteFile(archivePath, data, 0o600); err != nil {
		return fmt.Errorf("write published write archive: %w", err)
	}
	return nil
}

func rewriteWriteManifest(path string, files []writtenFile) error {
	manifest := writeManifest{
		SchemaVersion: 1,
		Files:         files,
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode write manifest: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create write manifest directory: %w", err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return fmt.Errorf("write write manifest: %w", err)
	}
	return nil
}


