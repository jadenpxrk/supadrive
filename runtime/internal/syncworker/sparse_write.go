package syncworker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"

	"supadrive/internal/filemutation"
)

var errSparseSourceUploading = errors.New("source file is still uploading")
var errSparseWriteChanged = errors.New("staged edit changed while preparing chunks")

func (publisher StagedWritePublisher) materializeSparseWrite(
	ctx context.Context,
	request StagedWritePublishRequest,
	written WrittenFile,
	namespace Namespace,
) (WrittenFile, error) {
	if written.DirtyRanges == nil || written.SparseReady {
		if written.DirtyRanges != nil && written.SnapshotPath == "" {
			return written, errors.New("sparse upload snapshot is missing")
		}
		return written, nil
	}
	if written.Operation != WriteOperationReplace || request.ChunkSize <= 0 || written.LogicalSizeBytes < 0 {
		return written, errors.New("sparse edit requires a progressive replacement")
	}
	source, ok := NamespaceFileByPath(namespace, written.Path)
	if !ok || source.Version != written.BaseVersion {
		return written, filemutation.ConflictError{CurrentRevision: namespace.Revision, CurrentVersion: source.Version}
	}
	if source.UploadStatus != "complete" {
		return written, errSparseSourceUploading
	}
	if source.BackendType != "chunked-s3" || source.ChunkSizeBytes != request.ChunkSize {
		return written, errors.New("sparse edit source is not a compatible chunked file")
	}
	ranges := append([]DirtyRange(nil), (*written.DirtyRanges)...)
	sort.Slice(ranges, func(i, j int) bool { return ranges[i].Start < ranges[j].Start })
	for _, span := range ranges {
		if span.Start < 0 || span.End <= span.Start || span.End > written.LogicalSizeBytes {
			return written, errors.New("sparse edit range is invalid")
		}
	}
	oldChunks := make(map[int]Chunk, len(source.Chunks))
	for _, chunk := range source.Chunks {
		if chunk.Status == "" || chunk.Status == "available" {
			oldChunks[chunk.Index] = chunk
		}
	}
	staged, err := os.OpenFile(written.StagedPath, os.O_RDWR, 0)
	if err != nil {
		return written, err
	}
	defer staged.Close()
	// Closing the file releases the lock.
	if err := lockFileExclusive(staged); err != nil {
		return written, err
	}
	snapshot, err := os.CreateTemp(filepath.Dir(written.StagedPath), ".supadrive-sparse-*")
	if err != nil {
		return written, err
	}
	defer snapshot.Close()
	keepSnapshot := false
	defer func() {
		if !keepSnapshot {
			_ = os.Remove(snapshot.Name())
		}
	}()

	var reused []int
	var covered []DirtyRange
	count := written.LogicalSizeBytes / request.ChunkSize
	if written.LogicalSizeBytes%request.ChunkSize != 0 {
		count++
	}
	if count > 10000 {
		return written, errors.New("sparse edit exceeds the progressive chunk limit")
	}
	for index := int64(0); index < count; index++ {
		offset := index * request.ChunkSize
		length := min(request.ChunkSize, written.LogicalSizeBytes-offset)
		sourceLength := min(request.ChunkSize, max(0, source.LogicalSizeBytes-offset))
		old, hasOld := oldChunks[int(index)]
		if sourceLength > 0 && (!hasOld || old.Offset != offset || old.Length != sourceLength || old.Key == "") {
			return written, fmt.Errorf("source chunk %d is unavailable", index)
		}
		changed := false
		for _, span := range ranges {
			if span.Start < offset+length && span.End > offset {
				changed = true
				break
			}
		}
		if !changed && sourceLength == length && hasOld {
			reused = append(reused, int(index))
			continue
		}
		chunk := make([]byte, int(length))
		if sourceLength > 0 {
			base, err := publisher.Store.GetObject(ctx, FirstNonEmpty(old.Bucket, source.Bucket, request.Bucket), old.Key)
			if err != nil {
				return written, fmt.Errorf("read source chunk %d: %w", index, err)
			}
			if int64(len(base)) != sourceLength {
				return written, fmt.Errorf("source chunk %d has %d bytes, expected %d", index, len(base), sourceLength)
			}
			copy(chunk, base)
		}
		for _, span := range ranges {
			start := max(span.Start, offset)
			end := min(span.End, offset+length)
			if start >= end {
				continue
			}
			patch := chunk[int(start-offset):int(end-offset)]
			if n, err := staged.ReadAt(patch, start); n != len(patch) || err != nil {
				if err == nil {
					err = io.ErrUnexpectedEOF
				}
				return written, fmt.Errorf("read staged edit at %d: %w", start, err)
			}
		}
		if _, err := staged.WriteAt(chunk, offset); err != nil {
			return written, fmt.Errorf("materialize edited chunk %d: %w", index, err)
		}
		if _, err := snapshot.WriteAt(chunk, offset); err != nil {
			return written, fmt.Errorf("snapshot edited chunk %d: %w", index, err)
		}
		covered = append(covered, DirtyRange{Start: offset, End: offset + length})
	}
	if err := staged.Sync(); err != nil {
		return written, err
	}
	if err := snapshot.Sync(); err != nil {
		return written, err
	}
	prepared := written
	prepared.DirtyRanges = &covered
	prepared.ReuseChunkIndexes = reused
	prepared.SparseReady = true
	prepared.SnapshotPath = snapshot.Name()
	matched, err := reconcileWriteManifest(request.WriteManifestPath, []WrittenFile{written}, []WrittenFile{prepared})
	if err != nil {
		return written, err
	}
	if !matched {
		return written, errSparseWriteChanged
	}
	keepSnapshot = true
	return prepared, nil
}
