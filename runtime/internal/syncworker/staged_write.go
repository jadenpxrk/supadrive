package syncworker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"time"

	"supadrive/internal/filemutation"
)

type StagedWritePublishRequest struct {
	Bucket            string
	Region            string
	EndpointURL       string
	ControlKey        string
	PriorityKey       string
	DeviceID          string
	NamespacePath     string
	WriteManifestPath string
	ObjectPrefix      string
	ChunkSize         int64
}

type StagedWritePublisher struct {
	Store       ObjectStore
	Mutations   FileMutationClient
	Progressive ProgressiveFileMutationClient
	Logf        func(format string, args ...any)
	Now         func() time.Time
	// Zero disables the wait (tests).
	Settle time.Duration
}

// StagedWriteSettleWindow keeps Finder copies from being published as a
// complete object while the Mac is still writing the rest of the file.
const StagedWriteSettleWindow = 2 * time.Second

func (publisher StagedWritePublisher) now() time.Time {
	if publisher.Now != nil {
		return publisher.Now()
	}
	return time.Now()
}

func (publisher StagedWritePublisher) settleWindow() time.Duration {
	return publisher.Settle
}

func StagedWriteSettled(modTime, now time.Time, window time.Duration) bool {
	if window <= 0 {
		return true
	}
	return !modTime.After(now.Add(-window))
}

type FileMutationClient interface {
	CommitFile(context.Context, filemutation.FileUploadRequest) (filemutation.CommittedMutation, error)
	DeleteItem(context.Context, filemutation.DeleteItemRequest) (filemutation.DeletedMutation, error)
}

// ProgressiveFileMutationClient publishes a staged write through the
// authoritative progressive contract: the item becomes visible while chunks
// are still uploading, and every chunk is granted, verified, and committed by
// the server.
type ProgressiveFileMutationClient interface {
	PrepareProgressiveUpload(context.Context, filemutation.ProgressiveUploadRequest) (filemutation.ProgressiveUpload, error)
	RequestChunkUploadGrant(ctx context.Context, deviceID, uploadID string, index int) (filemutation.ChunkUploadGrant, error)
	UploadChunk(context.Context, filemutation.ChunkUploadGrant, []byte) error
	CompleteChunkUpload(ctx context.Context, deviceID, uploadID string, index int, idempotencyKey string) (filemutation.CommittedChunk, error)
	FinalizeUpload(ctx context.Context, deviceID, uploadID, idempotencyKey string, baseRevision int64) (filemutation.CommittedMutation, error)
}

type PriorityManifestPublisher interface {
	PublishPriorityRequest(context.Context, string, string, filemutation.PriorityRequest) (filemutation.PriorityRequestResponse, error)
}

func (publisher StagedWritePublisher) PublishPending(ctx context.Context, request StagedWritePublishRequest) (AutoWritePublishSummary, error) {
	var summary AutoWritePublishSummary
	writes, err := ReadWriteManifest(request.WriteManifestPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return summary, nil
		}
		return summary, err
	}

	var pending []WrittenFile
	for _, written := range writes.Files {
		if IsLocalVolumeMetaPath(written.Path) {
			summary.SidecarsSkipped++
			continue
		}
		pending = append(pending, written)
	}
	if len(pending) == 0 {
		if summary.SidecarsSkipped > 0 {
			if _, err := reconcileWriteManifest(request.WriteManifestPath, writes.Files, nil); err != nil {
				return summary, err
			}
		}
		return summary, nil
	}

	namespace, err := ReadNamespace(request.NamespacePath)
	if err != nil {
		return summary, err
	}
	if publisher.Mutations != nil {
		return publisher.publishPendingAuthoritative(ctx, request, pending, namespace, summary)
	}
	for _, written := range pending {
		if written.DirtyRanges != nil {
			return summary, errors.New("sparse edits require the file mutation API")
		}
	}
	for _, written := range pending {
		stat, err := os.Stat(written.StagedPath)
		if err != nil {
			return summary, fmt.Errorf("stat staged write %q: %w", written.StagedPath, err)
		}
		UpsertNamespaceFile(&namespace, stagedWriteProgressFile(request, written, namespace, stat.Size()))
	}
	if err := WriteNamespace(request.NamespacePath, namespace); err != nil {
		return summary, err
	}
	if err := PutControlManifest(ctx, publisher.Store, request.Bucket, request.ControlKey, namespace, request.DeviceID); err != nil {
		return summary, err
	}
	summary.ControlPut++

	completedPaths := make(map[string]bool)
	var completedFiles []WrittenFile
	for _, written := range pending {
		fileSummary, err := publisher.publishStaged(ctx, request, written, &namespace, false)
		if err != nil {
			return summary, err
		}
		summary.FilesPublished++
		summary.ObjectPut += fileSummary.ObjectPut
		summary.ControlPut += fileSummary.ControlPut
		summary.UploadedBytes += fileSummary.UploadedBytes
		summary.PublishedPaths = append(summary.PublishedPaths, written.Path)
		if fileSummary.Complete {
			completedPaths[SupadriveManifestPathKey(written.Path)] = true
			completedFiles = append(completedFiles, written)
		}
	}

	if err := ArchivePublishedWrites(request.WriteManifestPath, completedFiles); err != nil {
		return summary, err
	}
	var remaining []WrittenFile
	for _, written := range writes.Files {
		if IsLocalVolumeMetaPath(written.Path) {
			continue
		}
		if !completedPaths[SupadriveManifestPathKey(written.Path)] {
			remaining = append(remaining, written)
		}
	}
	if _, err := reconcileWriteManifest(request.WriteManifestPath, writes.Files, remaining); err != nil {
		return summary, err
	}
	return summary, nil
}

func (publisher StagedWritePublisher) publishPendingAuthoritative(
	ctx context.Context,
	request StagedWritePublishRequest,
	pending []WrittenFile,
	namespace Namespace,
	summary AutoWritePublishSummary,
) (AutoWritePublishSummary, error) {
	for index := range pending {
		written := pending[index]
		original := written
		if written.Operation != WriteOperationDelete && written.StagedPath != "" {
			stat, err := os.Stat(written.StagedPath)
			if err != nil {
				return summary, fmt.Errorf("stat staged write %q: %w", written.StagedPath, err)
			}
			if !StagedWriteSettled(stat.ModTime(), publisher.now(), publisher.settleWindow()) {
				if publisher.Logf != nil {
					publisher.Logf("writeSettleWait path=%q stagedBytes=%d ageMs=%d\n", written.Path, stat.Size(), publisher.now().Sub(stat.ModTime()).Milliseconds())
				}
				continue
			}
			if written.DirtyRanges == nil && written.LogicalSizeBytes != stat.Size() {
				written.LogicalSizeBytes = stat.Size()
				written.IdempotencyKey = ""
			}
			if existing, ok := NamespaceFileByPath(namespace, written.Path); ok && existing.LogicalSizeBytes != stat.Size() {
				written.IdempotencyKey = ""
				if written.Operation == WriteOperationCreate {
					written.Operation = WriteOperationReplace
				}
			}
		}
		if !written.SparseReady && written.BaseRevision < namespace.Revision {
			written.BaseRevision = namespace.Revision
		}
		var err error
		written, err = NormalizeWrittenFileMutation(namespace, request.DeviceID, written)
		if err != nil {
			return summary, err
		}
		pending[index] = written
		matched, err := reconcileWriteManifest(request.WriteManifestPath, []WrittenFile{original}, []WrittenFile{written})
		if err != nil {
			return summary, err
		}
		if !matched {
			continue
		}
		if written.DirtyRanges != nil {
			written, err = publisher.materializeSparseWrite(ctx, request, written, namespace)
			if err != nil {
				return summary, err
			}
			pending[index] = written
		}
		fileSummary, err := publisher.PublishStaged(ctx, request, written, &namespace)
		if err != nil {
			var conflict filemutation.ConflictError
			if errors.As(err, &conflict) {
				retry := written
				retry.BaseRevision = max(retry.BaseRevision, conflict.CurrentRevision)
				if written.Operation == WriteOperationReplace && written.DirtyRanges == nil && conflict.CurrentVersion > written.BaseVersion {
					name := filepath.Base(written.Path)
					ext := filepath.Ext(name)
					stem := strings.TrimSuffix(name, ext)
					retry.Path = filepath.ToSlash(filepath.Join(filepath.Dir(written.Path),
						fmt.Sprintf("%s (conflicted copy %s)%s", stem, StableFileID(request.DeviceID + written.IdempotencyKey)[:12], ext)))
					retry.Operation = WriteOperationCreate
					retry.ItemID = ""
					retry.BaseVersion = 0
					retry.IdempotencyKey = ""
					if err := updateWriteManifest(request.WriteManifestPath, func(manifest *WriteManifest) {
						for i := range manifest.Files {
							if reflect.DeepEqual(manifest.Files[i], written) {
								manifest.Files[i] = retry
								break
							}
						}
					}); err != nil {
						return summary, err
					}
				} else {
					_, _ = reconcileWriteManifest(request.WriteManifestPath, []WrittenFile{written}, []WrittenFile{retry})
				}
			}
			return summary, err
		}
		summary.FilesPublished++
		summary.ObjectPut += fileSummary.ObjectPut
		summary.ControlPut += fileSummary.ControlPut
		summary.UploadedBytes += fileSummary.UploadedBytes
		summary.PublishedPaths = append(summary.PublishedPaths, written.Path)
		if !fileSummary.Complete {
			continue
		}
		if err := ArchivePublishedWrites(request.WriteManifestPath, []WrittenFile{written}); err != nil {
			return summary, err
		}
		matched, err = reconcileWriteManifest(request.WriteManifestPath, []WrittenFile{written}, nil)
		if err != nil {
			return summary, err
		}
		if committed, exists := NamespaceFileByPath(namespace, written.Path); exists && written.Operation != WriteOperationDelete {
			// A newer local edit now replaces the version this upload committed.
			// Preserve its generation and bytes, but advance our own server base.
			if err := updateWriteManifest(request.WriteManifestPath, func(manifest *WriteManifest) {
				for i := range manifest.Files {
					next := &manifest.Files[i]
					if SupadriveManifestPathKey(next.Path) == SupadriveManifestPathKey(written.Path) &&
						next.StagedPath == written.StagedPath && next.IdempotencyKey != written.IdempotencyKey &&
						next.Operation != WriteOperationDelete {
						next.Operation = WriteOperationReplace
						next.ItemID = committed.FileID
						next.BaseVersion = committed.Version
						next.BaseRevision = namespace.Revision
					}
				}
			}); err != nil {
				return summary, err
			}
		}
		if written.SnapshotPath != "" {
			if err := os.Remove(written.SnapshotPath); err != nil && !errors.Is(err, os.ErrNotExist) {
				publisher.logf("writeSnapshotCleanupFailed path=%q error=%q\n", written.SnapshotPath, err.Error())
			}
		}
	}
	return summary, nil
}

func NormalizeWrittenFileMutation(namespace Namespace, deviceID string, written WrittenFile) (WrittenFile, error) {
	if written.BaseRevision == 0 && namespace.Revision > 0 {
		written.BaseRevision = namespace.Revision
	}
	existing, exists := NamespaceFileByPath(namespace, written.Path)
	directory, directoryExists := NamespaceDirectoryByPath(namespace, written.Path)
	if written.Operation == "" {
		if exists {
			written.Operation = WriteOperationReplace
		} else {
			written.Operation = WriteOperationCreate
		}
	}
	if written.IdempotencyKey == "" {
		if written.Operation == WriteOperationDelete {
			identity := strings.Join([]string{
				deviceID, "delete", written.Path, written.ItemID, fmt.Sprint(written.BaseVersion),
			}, "\x1f")
			written.IdempotencyKey = "delete-" + StableFileID(identity)
		} else {
			identity := strings.Join([]string{
				deviceID, written.StagedPath, written.Path, written.ModifiedTime, fmt.Sprint(written.LogicalSizeBytes),
			}, "\x1f")
			written.IdempotencyKey = "write-" + StableFileID(identity)
		}
	}
	switch written.Operation {
	case WriteOperationCreate:
		if written.ParentItemID == nil {
			parentPath := filepath.ToSlash(filepath.Dir(SupadriveManifestPathKey(written.Path)))
			if parentPath != "." && parentPath != "/" {
				for _, directory := range namespace.Directories {
					if SupadriveManifestPathKey(directory.Path) == SupadriveManifestPathKey(parentPath) {
						parentID := directory.ItemID
						written.ParentItemID = &parentID
						break
					}
				}
				if written.ParentItemID == nil {
					return WrittenFile{}, fmt.Errorf("resolve server parent for staged write %q: directory metadata is unavailable", written.Path)
				}
			}
		}
	case WriteOperationReplace:
		if written.ItemID == "" && exists {
			written.ItemID = existing.FileID
		}
		if written.BaseVersion == 0 && exists {
			written.BaseVersion = existing.Version
		}
		if written.ItemID == "" || written.BaseVersion <= 0 {
			return WrittenFile{}, fmt.Errorf("resolve server version for staged replacement %q: item metadata is unavailable", written.Path)
		}
	case WriteOperationDelete:
		if written.ItemID == "" && exists {
			written.ItemID = existing.FileID
		}
		if written.BaseVersion == 0 && exists {
			written.BaseVersion = existing.Version
		}
		if written.ItemID == "" && directoryExists {
			written.ItemID = directory.ItemID
		}
		if written.BaseVersion == 0 && directoryExists {
			written.BaseVersion = directory.Version
		}
		if written.ItemID == "" || written.BaseVersion <= 0 {
			return WrittenFile{}, fmt.Errorf("resolve server version for staged delete %q: item metadata is unavailable", written.Path)
		}
	default:
		return WrittenFile{}, fmt.Errorf("unsupported staged write operation %q", written.Operation)
	}
	return written, nil
}

func (publisher StagedWritePublisher) PublishStaged(ctx context.Context, request StagedWritePublishRequest, written WrittenFile, namespace *Namespace) (AutoWritePublishSummary, error) {
	if written.Operation == WriteOperationDelete {
		return publisher.publishAuthoritativeDelete(ctx, request, written, namespace)
	}
	if written.DirtyRanges != nil && publisher.Mutations == nil {
		return AutoWritePublishSummary{}, errors.New("sparse edits require the file mutation API")
	}
	if publisher.Mutations != nil {
		return publisher.publishAuthoritative(ctx, request, written, namespace)
	}
	return publisher.publishStaged(ctx, request, written, namespace, true)
}

func (publisher StagedWritePublisher) publishStaged(ctx context.Context, request StagedWritePublishRequest, written WrittenFile, namespace *Namespace, publishInitialMetadata bool) (AutoWritePublishSummary, error) {
	var summary AutoWritePublishSummary
	staged, err := os.Open(written.StagedPath)
	if err != nil {
		return summary, fmt.Errorf("open staged write %q: %w", written.StagedPath, err)
	}
	defer staged.Close()
	stat, err := staged.Stat()
	if err != nil {
		return summary, fmt.Errorf("stat staged write %q: %w", written.StagedPath, err)
	}
	stagedSize := stat.Size()
	progressFile := stagedWriteProgressFile(request, written, *namespace, stagedSize)
	UpsertNamespaceFile(namespace, progressFile)
	if publishInitialMetadata {
		if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
			return summary, err
		}
		if err := PutControlManifest(ctx, publisher.Store, request.Bucket, request.ControlKey, *namespace, request.DeviceID); err != nil {
			return summary, err
		}
		summary.ControlPut++
	}

	logicalSize := progressFile.LogicalSizeBytes
	objectBase := progressFile.Key
	logicalChunkCount := int((logicalSize + request.ChunkSize - 1) / request.ChunkSize)
	uploadableChunkCount := int((stagedSize + request.ChunkSize - 1) / request.ChunkSize)
	buffer := make([]byte, int(request.ChunkSize))
	uploadedChunks := make(map[int]bool, logicalChunkCount)
	for _, chunk := range progressFile.Chunks {
		if chunk.Status == "" || chunk.Status == "available" {
			uploadedChunks[chunk.Index] = true
		}
	}
	priorityHandled := make(map[string]bool)
	for CountUploadedBelow(uploadedChunks, uploadableChunkCount) < uploadableChunkCount {
		index, priorityRequestID, err := publisher.NextUploadIndex(ctx, request.Bucket, request.PriorityKey, written.Path, uploadableChunkCount, uploadedChunks, priorityHandled)
		if err != nil {
			return summary, err
		}
		if index < 0 {
			index = NextSequentialUploadIndex(uploadableChunkCount, uploadedChunks)
		}
		if index < 0 {
			break
		}
		offset := int64(index) * request.ChunkSize
		want := request.ChunkSize
		if remaining := logicalSize - offset; remaining < want {
			want = remaining
		}
		chunk := buffer[:int(want)]
		n, readErr := staged.ReadAt(chunk, offset)
		if readErr != nil && readErr != io.EOF {
			return summary, fmt.Errorf("read staged write chunk path=%q index=%d offset=%d: %w", written.Path, index, offset, readErr)
		}
		if n <= 0 {
			break
		}
		chunk = chunk[:n]
		want = int64(n)
		chunkKey := fmt.Sprintf("%s.chunk-%06d", objectBase, index)
		if err := publisher.Store.PutObject(ctx, request.Bucket, chunkKey, FirstNonEmpty(written.Type, "application/octet-stream"), chunk); err != nil {
			return summary, fmt.Errorf("put staged write chunk %q: %w", chunkKey, err)
		}
		summary.ObjectPut++
		summary.UploadedBytes += want
		uploadedChunks[index] = true
		progressFile.Chunks = append(progressFile.Chunks, Chunk{
			Index:      index,
			Offset:     offset,
			Length:     want,
			Bucket:     request.Bucket,
			Region:     request.Region,
			Key:        chunkKey,
			Endpoint:   request.EndpointURL,
			Status:     "available",
			UploadedAt: time.Now().UTC().Format(time.RFC3339Nano),
		})
		sort.Slice(progressFile.Chunks, func(i, j int) bool {
			return progressFile.Chunks[i].Index < progressFile.Chunks[j].Index
		})
		progressFile.UploadStatus = "uploading"
		UpsertNamespaceFile(namespace, progressFile)
		if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
			return summary, err
		}
		if err := PutControlManifest(ctx, publisher.Store, request.Bucket, request.ControlKey, *namespace, request.DeviceID); err != nil {
			return summary, err
		}
		summary.ControlPut++
		if priorityRequestID != "" {
			publisher.logf("writeAutoPriorityUpload requestID=%s path=%q index=%d offset=%d length=%d\n", priorityRequestID, written.Path, index, offset, want)
		}
	}

	if stagedSize < logicalSize || CountUploadedBelow(uploadedChunks, logicalChunkCount) < logicalChunkCount {
		progressFile.UploadStatus = "uploading"
		UpsertNamespaceFile(namespace, progressFile)
		if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
			return summary, err
		}
		if err := PutControlManifest(ctx, publisher.Store, request.Bucket, request.ControlKey, *namespace, request.DeviceID); err != nil {
			return summary, err
		}
		summary.ControlPut++
		return summary, nil
	}

	progressFile.UploadStatus = "complete"
	UpsertNamespaceFile(namespace, progressFile)
	if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
		return summary, err
	}
	if err := PutControlManifest(ctx, publisher.Store, request.Bucket, request.ControlKey, *namespace, request.DeviceID); err != nil {
		return summary, err
	}
	summary.ControlPut++
	summary.Complete = true
	return summary, nil
}

func (publisher StagedWritePublisher) publishAuthoritativeDelete(
	ctx context.Context,
	request StagedWritePublishRequest,
	written WrittenFile,
	namespace *Namespace,
) (AutoWritePublishSummary, error) {
	var summary AutoWritePublishSummary
	if publisher.Mutations == nil {
		return summary, errors.New("filespace delete requires the mutation API")
	}
	deleted, err := publisher.Mutations.DeleteItem(ctx, filemutation.DeleteItemRequest{
		DeviceID:       request.DeviceID,
		IdempotencyKey: written.IdempotencyKey,
		BaseRevision:   written.BaseRevision,
		ItemID:         written.ItemID,
		BaseVersion:    written.BaseVersion,
	})
	if err != nil {
		return summary, err
	}
	if deleted.Revision > 0 {
		namespace.Revision = deleted.Revision
	}
	RemoveNamespacePath(namespace, written.Path)
	if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
		return summary, err
	}
	summary.FilesPublished = 1
	summary.PublishedPaths = []string{written.Path}
	summary.Complete = true
	return summary, nil
}

func (publisher StagedWritePublisher) publishAuthoritative(
	ctx context.Context,
	request StagedWritePublishRequest,
	written WrittenFile,
	namespace *Namespace,
) (AutoWritePublishSummary, error) {
	if written.Operation == WriteOperationDelete {
		return publisher.publishAuthoritativeDelete(ctx, request, written, namespace)
	}
	var summary AutoWritePublishSummary
	stagedPath := written.StagedPath
	if written.DirtyRanges != nil {
		if publisher.Progressive == nil || !written.SparseReady || written.SnapshotPath == "" {
			return summary, errors.New("sparse edit is not ready for progressive upload")
		}
		stagedPath = written.SnapshotPath
	}
	staged, err := os.Open(stagedPath)
	if err != nil {
		return summary, fmt.Errorf("open staged write %q: %w", written.StagedPath, err)
	}
	defer staged.Close()
	stat, err := staged.Stat()
	if err != nil {
		return summary, fmt.Errorf("stat staged write %q: %w", written.StagedPath, err)
	}
	stagedSize := stat.Size()
	if written.DirtyRanges != nil {
		stagedSize = written.LogicalSizeBytes
	} else {
		written.LogicalSizeBytes = stagedSize
	}
	if publisher.progressiveEligible(request, written, stagedSize) {
		return publisher.publishAuthoritativeProgressive(ctx, request, written, namespace, staged, stagedSize)
	}
	operation := filemutation.WriteOperation(written.Operation)
	if operation == "" {
		operation = filemutation.WriteOperationCreate
	}
	uploadedBytes := stat.Size()
	committed, err := publisher.Mutations.CommitFile(ctx, filemutation.FileUploadRequest{
		Operation:      operation,
		DeviceID:       request.DeviceID,
		IdempotencyKey: written.IdempotencyKey,
		BaseRevision:   written.BaseRevision,
		ItemID:         written.ItemID,
		ParentItemID:   written.ParentItemID,
		BaseVersion:    written.BaseVersion,
		Name:           filepath.Base(written.Path),
		ContentType:    FirstNonEmpty(written.Type, "application/octet-stream"),
		SizeBytes:      stat.Size(),
		ModifiedAt:     written.ModifiedTime,
		Contents:       staged,
	})
	if err != nil {
		return summary, err
	}
	if committed.Status != "committed" || committed.Item.ID == "" || committed.Revision <= written.BaseRevision {
		return summary, errors.New("filespace mutation returned an invalid committed item")
	}
	namespace.Revision = committed.Revision
	UpsertNamespaceFile(namespace, File{
		FileID:           committed.Item.ID,
		Version:          committed.Item.Version,
		Path:             written.Path,
		LogicalSizeBytes: committed.Item.SizeBytes,
		ModifiedTime:     FirstNonEmpty(committed.Item.ModifiedAt, written.ModifiedTime),
		Workspace:        FirstNonEmpty(written.Workspace, namespace.Workspace),
		Source:           "supadrive-api",
		Type:             FirstNonEmpty(committed.Item.ContentType, written.Type, "application/octet-stream"),
		BackendType:      "presigned-url",
		Bucket:           request.Bucket,
		Region:           request.Region,
		Key:              committed.Item.ObjectKey,
		Endpoint:         request.EndpointURL,
		UploadStatus:     "complete",
	})
	if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
		return summary, err
	}
	summary.FilesPublished = 1
	summary.ObjectPut = 1
	summary.UploadedBytes = uploadedBytes
	summary.PublishedPaths = []string{written.Path}
	if restat, err := os.Stat(written.StagedPath); err == nil && restat.Size() != uploadedBytes {
		publisher.logf("writeGrewDuringUpload path=%q uploadedBytes=%d stagedBytes=%d\n", written.Path, uploadedBytes, restat.Size())
		summary.Complete = false
		return summary, nil
	}
	summary.Complete = true
	return summary, nil
}

// OverlayPendingStagedSizes keeps a pulled control manifest from shrinking a
// file that is still sitting larger on this Mac's staging disk.
func OverlayPendingStagedSizes(namespace *Namespace, writes []WrittenFile) {
	for _, written := range writes {
		if written.Operation == WriteOperationDelete || written.StagedPath == "" {
			continue
		}
		stat, err := os.Stat(written.StagedPath)
		if err != nil || stat.Size() <= 0 {
			continue
		}
		existing, ok := NamespaceFileByPath(*namespace, written.Path)
		if !ok {
			continue
		}
		stagedSize := stat.Size()
		if written.DirtyRanges != nil {
			stagedSize = written.LogicalSizeBytes
		}
		if stagedSize > existing.LogicalSizeBytes {
			existing.LogicalSizeBytes = stagedSize
			existing.UploadStatus = "uploading"
			UpsertNamespaceFile(namespace, existing)
		}
	}
}

func (publisher StagedWritePublisher) progressiveEligible(request StagedWritePublishRequest, written WrittenFile, stagedSize int64) bool {
	return publisher.Progressive != nil &&
		request.ChunkSize > 0 &&
		(stagedSize > request.ChunkSize || written.DirtyRanges != nil)
}

// progressiveUploadConcurrency bounds chunks in flight per file so the link
// stays busy while grants and completions round-trip to the API.
const progressiveUploadConcurrency = 4

type progressiveChunkResult struct {
	index             int
	offset            int64
	length            int64
	priorityRequestID string
	completed         filemutation.CommittedChunk
	err               error
}

func (publisher StagedWritePublisher) uploadProgressiveChunk(
	ctx context.Context,
	deviceID string,
	uploadID string,
	written WrittenFile,
	index int,
	offset int64,
	length int64,
	chunk []byte,
) (filemutation.CommittedChunk, error) {
	grant, err := publisher.Progressive.RequestChunkUploadGrant(ctx, deviceID, uploadID, index)
	if err != nil {
		return filemutation.CommittedChunk{}, err
	}
	if grant.Chunk.Offset != offset || grant.Chunk.Length != length {
		return filemutation.CommittedChunk{}, fmt.Errorf("chunk grant geometry mismatch path=%q index=%d offset=%d length=%d", written.Path, index, grant.Chunk.Offset, grant.Chunk.Length)
	}
	if err := publisher.Progressive.UploadChunk(ctx, grant, chunk); err != nil {
		return filemutation.CommittedChunk{}, fmt.Errorf("upload staged write chunk path=%q index=%d: %w", written.Path, index, err)
	}
	return publisher.Progressive.CompleteChunkUpload(ctx, deviceID, uploadID, index, fmt.Sprintf("%s-chunk-%06d", written.IdempotencyKey, index))
}

func (publisher StagedWritePublisher) publishAuthoritativeProgressive(
	ctx context.Context,
	request StagedWritePublishRequest,
	written WrittenFile,
	namespace *Namespace,
	staged *os.File,
	stagedSize int64,
) (AutoWritePublishSummary, error) {
	var summary AutoWritePublishSummary
	start := time.Now()
	operation := filemutation.WriteOperation(written.Operation)
	if operation == "" {
		operation = filemutation.WriteOperationCreate
	}
	prepared, err := publisher.Progressive.PrepareProgressiveUpload(ctx, filemutation.ProgressiveUploadRequest{
		Operation:         operation,
		DeviceID:          request.DeviceID,
		IdempotencyKey:    written.IdempotencyKey,
		BaseRevision:      written.BaseRevision,
		ItemID:            written.ItemID,
		ParentItemID:      written.ParentItemID,
		BaseVersion:       written.BaseVersion,
		Name:              filepath.Base(written.Path),
		ContentType:       FirstNonEmpty(written.Type, "application/octet-stream"),
		SizeBytes:         stagedSize,
		ChunkSizeBytes:    request.ChunkSize,
		ReuseChunkIndexes: written.ReuseChunkIndexes,
		ModifiedAt:        written.ModifiedTime,
	})
	if err != nil {
		return summary, err
	}
	if prepared.Status == "committed" {
		// A previous run already finalized this write; adopt the committed state.
		namespace.Revision = prepared.Revision
		UpsertNamespaceFile(namespace, progressiveNamespaceFile(request, written, *namespace, prepared.Item))
		if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
			return summary, err
		}
		summary.FilesPublished = 1
		summary.PublishedPaths = []string{written.Path}
		summary.Complete = true
		return summary, nil
	}
	namespace.Revision = prepared.Revision
	UpsertNamespaceFile(namespace, progressiveNamespaceFile(request, written, *namespace, prepared.Item))
	if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
		return summary, err
	}
	chunkSize := prepared.Upload.ChunkSizeBytes
	chunkCount := prepared.Upload.ChunkCount
	if chunkCount <= 0 {
		chunkCount = int((stagedSize + chunkSize - 1) / chunkSize)
	}
	uploadedChunks := make(map[int]bool, chunkCount)
	for _, chunk := range prepared.Item.Chunks {
		if chunk.Status == "" || chunk.Status == "available" {
			uploadedChunks[chunk.Index] = true
		}
	}
	publisher.logf("progressivePrepare path=%q itemID=%s version=%d sizeBytes=%d chunkSizeBytes=%d chunkCount=%d availableChunks=%d revision=%d uploadStatus=uploading\n",
		written.Path, prepared.Item.ID, prepared.Item.Version, stagedSize, chunkSize, chunkCount, CountUploadedBelow(uploadedChunks, chunkCount), prepared.Revision)
	uploadCtx, cancelUploads := context.WithCancel(ctx)
	defer cancelUploads()
	results := make(chan progressiveChunkResult, progressiveUploadConcurrency)
	claimed := make(map[int]bool, chunkCount)
	for index := range uploadedChunks {
		claimed[index] = true
	}
	priorityHandled := make(map[string]bool)
	inFlight := 0
	var uploadErr error
	for {
		for uploadErr == nil && inFlight < progressiveUploadConcurrency && CountUploadedBelow(claimed, chunkCount) < chunkCount {
			index, priorityRequestID, err := publisher.NextUploadIndex(ctx, request.Bucket, request.PriorityKey, written.Path, chunkCount, claimed, priorityHandled)
			if err != nil {
				uploadErr = err
				break
			}
			if index < 0 {
				index = NextSequentialUploadIndex(chunkCount, claimed)
			}
			if index < 0 {
				break
			}
			offset := int64(index) * chunkSize
			want := chunkSize
			if remaining := stagedSize - offset; remaining < want {
				want = remaining
			}
			chunk := make([]byte, int(want))
			n, readErr := staged.ReadAt(chunk, offset)
			if int64(n) != want {
				if readErr == nil {
					readErr = io.ErrUnexpectedEOF
				}
				uploadErr = fmt.Errorf("read staged write chunk path=%q index=%d offset=%d: %w", written.Path, index, offset, readErr)
				break
			}
			claimed[index] = true
			inFlight++
			publisher.logf("progressiveChunkDispatched path=%q index=%d offset=%d length=%d inFlight=%d\n", written.Path, index, offset, want, inFlight)
			go func() {
				completed, err := publisher.uploadProgressiveChunk(uploadCtx, request.DeviceID, prepared.Upload.ID, written, index, offset, want, chunk)
				results <- progressiveChunkResult{index: index, offset: offset, length: want, priorityRequestID: priorityRequestID, completed: completed, err: err}
			}()
		}
		if uploadErr != nil {
			cancelUploads()
		}
		if inFlight == 0 {
			break
		}
		result := <-results
		inFlight--
		if result.err != nil {
			if uploadErr == nil {
				uploadErr = result.err
			}
			continue
		}
		if uploadErr != nil {
			continue
		}
		summary.ObjectPut++
		summary.UploadedBytes += result.length
		uploadedChunks[result.index] = true
		// Completions land out of order; only a newer server revision may
		// replace the mirrored item, or an early finish would drop chunks.
		if result.completed.Revision > namespace.Revision {
			namespace.Revision = result.completed.Revision
			UpsertNamespaceFile(namespace, progressiveNamespaceFile(request, written, *namespace, result.completed.Item))
			if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
				uploadErr = err
				continue
			}
		}
		publisher.logf("progressiveChunkUploaded path=%q index=%d offset=%d length=%d availableChunks=%d/%d availableBytes=%d uploadedBytes=%d revision=%d elapsedMs=%d\n",
			written.Path, result.index, result.offset, result.length, result.completed.Progress.AvailableChunkCount, chunkCount, result.completed.Progress.AvailableBytes, summary.UploadedBytes, result.completed.Revision, time.Since(start).Milliseconds())
		if result.priorityRequestID != "" {
			publisher.logf("writeAutoPriorityUpload requestID=%s path=%q index=%d offset=%d length=%d\n", result.priorityRequestID, written.Path, result.index, result.offset, result.length)
		}
	}
	if uploadErr != nil {
		return summary, uploadErr
	}
	finalized, err := publisher.Progressive.FinalizeUpload(ctx, request.DeviceID, prepared.Upload.ID, written.IdempotencyKey+"-finalize", written.BaseRevision)
	if err != nil {
		return summary, err
	}
	namespace.Revision = finalized.Revision
	UpsertNamespaceFile(namespace, progressiveNamespaceFile(request, written, *namespace, finalized.Item))
	if err := WriteNamespace(request.NamespacePath, *namespace); err != nil {
		return summary, err
	}
	publisher.logf("progressiveFinalize path=%q itemID=%s version=%d revision=%d chunkCount=%d uploadedBytes=%d elapsedMs=%d\n",
		written.Path, finalized.Item.ID, finalized.Item.Version, finalized.Revision, chunkCount, summary.UploadedBytes, time.Since(start).Milliseconds())
	summary.FilesPublished = 1
	summary.PublishedPaths = []string{written.Path}
	if restat, err := os.Stat(written.StagedPath); written.DirtyRanges == nil && err == nil && restat.Size() != stagedSize {
		publisher.logf("writeGrewDuringUpload path=%q uploadedBytes=%d stagedBytes=%d\n", written.Path, stagedSize, restat.Size())
		summary.Complete = false
		return summary, nil
	}
	summary.Complete = true
	return summary, nil
}

func progressiveNamespaceFile(request StagedWritePublishRequest, written WrittenFile, namespace Namespace, item filemutation.Item) File {
	chunks := make([]Chunk, 0, len(item.Chunks))
	for _, chunk := range item.Chunks {
		status := chunk.Status
		if status == "" {
			status = "available"
		}
		chunks = append(chunks, Chunk{
			Index:      chunk.Index,
			Offset:     chunk.Offset,
			Length:     chunk.Length,
			Bucket:     request.Bucket,
			Region:     request.Region,
			Key:        chunk.Key,
			Endpoint:   request.EndpointURL,
			Status:     status,
			UploadedAt: chunk.UploadedAt,
		})
	}
	sort.Slice(chunks, func(i, j int) bool {
		return chunks[i].Index < chunks[j].Index
	})
	return File{
		FileID:           item.ID,
		Version:          item.Version,
		Path:             written.Path,
		LogicalSizeBytes: item.SizeBytes,
		ModifiedTime:     FirstNonEmpty(item.ModifiedAt, written.ModifiedTime),
		Workspace:        FirstNonEmpty(written.Workspace, namespace.Workspace),
		Source:           "supadrive-api",
		Type:             FirstNonEmpty(item.ContentType, written.Type, "application/octet-stream"),
		BackendType:      "chunked-s3",
		Bucket:           request.Bucket,
		Region:           request.Region,
		Key:              item.ObjectKey,
		Endpoint:         request.EndpointURL,
		Tags:             append(TagsForWrittenFile(written.Path, written.Type), "auto-upload"),
		UploadStatus:     FirstNonEmpty(item.UploadStatus, "uploading"),
		ChunkSizeBytes:   item.ChunkSizeBytes,
		Chunks:           chunks,
	}
}

func stagedWriteProgressFile(request StagedWritePublishRequest, written WrittenFile, namespace Namespace, stagedSize int64) File {
	logicalSize := stagedSize
	if written.LogicalSizeBytes > logicalSize {
		logicalSize = written.LogicalSizeBytes
	}
	objectBase := StagedWriteObjectBase(request.ObjectPrefix, request.DeviceID, written)
	now := time.Now().UTC()
	progressFile := File{
		Path:             written.Path,
		LogicalSizeBytes: logicalSize,
		ModifiedTime:     FirstNonEmpty(written.ModifiedTime, now.Format(time.RFC3339)),
		Workspace:        FirstNonEmpty(written.Workspace, namespace.Workspace),
		Source:           "s3://" + request.Bucket,
		Type:             FirstNonEmpty(written.Type, "application/octet-stream"),
		BackendType:      "chunked-s3",
		Bucket:           request.Bucket,
		Region:           request.Region,
		Key:              objectBase,
		Endpoint:         request.EndpointURL,
		Tags:             append(TagsForWrittenFile(written.Path, written.Type), "auto-upload"),
		UploadStatus:     "uploading",
		ChunkSizeBytes:   request.ChunkSize,
		Chunks:           nil,
	}
	if existing, ok := NamespaceFileByPath(namespace, written.Path); ok {
		progressFile.Chunks = append([]Chunk(nil), existing.Chunks...)
	}
	sort.Slice(progressFile.Chunks, func(i, j int) bool {
		return progressFile.Chunks[i].Index < progressFile.Chunks[j].Index
	})
	return progressFile
}

func (publisher StagedWritePublisher) GetPriorityManifest(ctx context.Context, bucket, priorityKey string) (PriorityManifest, bool, error) {
	if priorityKey == "" {
		return PriorityManifest{}, false, nil
	}
	data, err := publisher.Store.GetObject(ctx, bucket, priorityKey)
	if err != nil {
		if errors.Is(err, ErrObjectNotFound) {
			return PriorityManifest{}, false, nil
		}
		return PriorityManifest{}, false, fmt.Errorf("get priority manifest: %w", err)
	}
	var manifest PriorityManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return PriorityManifest{}, false, fmt.Errorf("decode priority manifest: %w", err)
	}
	return manifest, true, nil
}

func (publisher StagedWritePublisher) NextUploadIndex(
	ctx context.Context,
	bucket string,
	priorityKey string,
	path string,
	chunkCount int,
	uploaded map[int]bool,
	handled map[string]bool,
) (int, string, error) {
	manifest, ok, err := publisher.GetPriorityManifest(ctx, bucket, priorityKey)
	if err != nil {
		return -1, "", err
	}
	if !ok {
		return -1, "", nil
	}
	for _, request := range manifest.Requests {
		if SupadriveManifestPathKey(request.Path) != SupadriveManifestPathKey(path) {
			continue
		}
		for _, chunk := range request.Chunks {
			if chunk.Index < 0 || chunk.Index >= chunkCount || uploaded[chunk.Index] {
				continue
			}
			// Track handling per requested chunk so a request spanning several
			// chunks can still prioritize the rest on later selections.
			chunkKey := PriorityChunkKey(request.RequestID, chunk.Index)
			if handled[chunkKey] {
				continue
			}
			handled[chunkKey] = true
			publisher.logf("priorityObserved requestID=%s path=%q requestedOffset=%d requestedLength=%d selectedChunk=%d requestingDeviceID=%s publishedAt=%s\n",
				request.RequestID, request.Path, request.RequestedOffset, request.RequestedLength, chunk.Index, request.RequestingDeviceID, manifest.PublishedAt)
			return chunk.Index, request.RequestID, nil
		}
	}
	return -1, "", nil
}

func PriorityChunkKey(requestID string, chunkIndex int) string {
	return fmt.Sprintf("%s|%d", requestID, chunkIndex)
}

func (publisher StagedWritePublisher) logf(format string, args ...any) {
	if publisher.Logf != nil {
		publisher.Logf(format, args...)
	}
}

func PutPriorityManifest(ctx context.Context, store ObjectStore, bucket, priorityKey, deviceID string, requests []PriorityRequest) error {
	manifest := PriorityManifest{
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
	if err := store.PutObject(ctx, bucket, priorityKey, "application/vnd.supadrive.priority+json", data); err != nil {
		return fmt.Errorf("put priority manifest: %w", err)
	}
	return nil
}

func PublishPriorityRequest(
	ctx context.Context,
	publisher PriorityManifestPublisher,
	deviceID string,
	idempotencyKey string,
	request PriorityRequest,
) error {
	chunks := make([]filemutation.PriorityRequestedChunk, 0, len(request.Chunks))
	for _, chunk := range request.Chunks {
		chunks = append(chunks, filemutation.PriorityRequestedChunk{
			Index: chunk.Index, Offset: chunk.Offset, Length: chunk.Length, Key: chunk.Key,
		})
	}
	response, err := publisher.PublishPriorityRequest(ctx, deviceID, idempotencyKey, filemutation.PriorityRequest{
		SchemaVersion: request.SchemaVersion, RequestID: request.RequestID, FileID: request.FileID, Path: request.Path,
		RequestedOffset: request.RequestedOffset, RequestedLength: request.RequestedLength, Chunks: chunks,
		RequestingDeviceID: request.RequestingDeviceID, CreatedAt: request.CreatedAt,
	})
	if err != nil {
		return fmt.Errorf("publish priority manifest: %w", err)
	}
	if response.Status != "accepted" || response.IdempotencyKey != idempotencyKey || response.RequestID != request.RequestID {
		return errors.New("priority publication returned an invalid response")
	}
	return nil
}
