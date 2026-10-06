package pincache

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"supadrive/internal/syncworker"
)

// prefetchPieceBytes bounds each whole-file range fetch so a failed request
// only re-downloads one piece on the next tick.
const prefetchPieceBytes int64 = 8 * 1024 * 1024

type Logf func(format string, args ...any)

type PrefetchSummary struct {
	FilesChecked   int
	PiecesFetched  int
	FetchedBytes   int64
	EvictedFiles   int
	Failures       int
	BudgetExceeded bool
	// FailedPaths lists normalized file paths whose pieces could not be
	// cached this tick (fetch/write error, budget, or cache full), so pin
	// state can badge them as failed instead of still-downloading.
	FailedPaths []string
}

func (summary *PrefetchSummary) recordFailedPath(path string) {
	for _, existing := range summary.FailedPaths {
		if existing == path {
			return
		}
	}
	summary.FailedPaths = append(summary.FailedPaths, path)
}

type prefetchPiece struct {
	dir      string
	name     string
	url      string
	rangeHdr string
	length   int64
	path     string
}

// Prefetch ensures the range cache fully covers every pinned file in the
// namespace, evicting unpinned ranges when the cap requires it and stopping
// when pinned bytes would exceed the 80% pin budget. Failures are logged and
// retried on the next tick.
func Prefetch(ctx context.Context, namespace syncworker.Namespace, pinnedPaths []string, cacheRoot string, cacheSizeBytes int64, downloadLimiter *RateLimiter, logf Logf) PrefetchSummary {
	var summary PrefetchSummary
	if len(pinnedPaths) == 0 || cacheRoot == "" {
		return summary
	}
	files, err := ListCacheFiles(cacheRoot)
	if err != nil {
		logf("pinPrefetchInventoryFailed cacheRoot=%s error=%q\n", cacheRoot, err.Error())
		summary.Failures++
		return summary
	}
	pinnedDirs := PinnedCacheDirs(namespace, pinnedPaths)
	var totalBytes, pinnedBytes int64
	existing := map[string]int64{}
	for _, file := range files {
		totalBytes += file.SizeBytes
		if pinnedDirs[file.Dir] {
			pinnedBytes += file.SizeBytes
		}
		existing[file.Dir+"/"+file.Name] = file.SizeBytes
	}
	budget := PinBudgetBytes(cacheSizeBytes)
	client := &http.Client{Timeout: 2 * time.Minute}

	for _, file := range namespace.Files {
		if syncworker.IsLocalVolumeMetaPath(file.Path) || !IsPinned(pinnedPaths, file.Path) {
			continue
		}
		summary.FilesChecked++
		for _, piece := range prefetchPieces(file) {
			if ctx.Err() != nil {
				return summary
			}
			if existing[piece.dir+"/"+piece.name] == piece.length {
				continue
			}
			if pinnedBytes+piece.length > budget {
				logf("pinPrefetchBudgetExceeded path=%q pinnedBytes=%d budgetBytes=%d cacheSizeBytes=%d\n", piece.path, pinnedBytes, budget, cacheSizeBytes)
				summary.BudgetExceeded = true
				summary.recordFailedPath(piece.path)
				return summary
			}
			if piece.url == "" {
				logf("pinPrefetchMissingURL path=%q piece=%s retry=yes\n", piece.path, piece.name)
				summary.Failures++
				summary.recordFailedPath(piece.path)
				continue
			}
			victims, fits := EvictionPlan(files, pinnedDirs, cacheSizeBytes, piece.length)
			for _, victim := range victims {
				if err := os.Remove(filepath.Join(cacheRoot, victim.Dir, victim.Name)); err == nil {
					totalBytes -= victim.SizeBytes
					summary.EvictedFiles++
					delete(existing, victim.Dir+"/"+victim.Name)
				}
			}
			files = removeCacheFiles(files, victims)
			if !fits {
				logf("pinPrefetchCacheFull path=%q pieceBytes=%d totalBytes=%d cacheSizeBytes=%d\n", piece.path, piece.length, totalBytes, cacheSizeBytes)
				summary.recordFailedPath(piece.path)
				return summary
			}
			data, err := fetchRange(ctx, client, piece.url, piece.rangeHdr, piece.length, downloadLimiter)
			if err != nil {
				logf("pinPrefetchFetchFailed path=%q piece=%s error=%q retry=yes\n", piece.path, piece.name, err.Error())
				summary.Failures++
				summary.recordFailedPath(piece.path)
				continue
			}
			target := filepath.Join(cacheRoot, piece.dir, piece.name)
			if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
				logf("pinPrefetchWriteFailed path=%q piece=%s error=%q retry=yes\n", piece.path, piece.name, err.Error())
				summary.Failures++
				summary.recordFailedPath(piece.path)
				continue
			}
			tempPath := target + ".tmp"
			if err := os.WriteFile(tempPath, data, 0o600); err == nil {
				err = os.Rename(tempPath, target)
			}
			if err != nil {
				logf("pinPrefetchWriteFailed path=%q piece=%s error=%q retry=yes\n", piece.path, piece.name, err.Error())
				summary.Failures++
				summary.recordFailedPath(piece.path)
				continue
			}
			if prev, ok := existing[piece.dir+"/"+piece.name]; ok {
				totalBytes -= prev
				pinnedBytes -= prev
				files = removeCacheFiles(files, []CacheFile{{Dir: piece.dir, Name: piece.name}})
			}
			written := CacheFile{Dir: piece.dir, Name: piece.name, SizeBytes: int64(len(data)), ModTime: time.Now()}
			files = append(files, written)
			existing[piece.dir+"/"+piece.name] = written.SizeBytes
			totalBytes += written.SizeBytes
			pinnedBytes += written.SizeBytes
			summary.PiecesFetched++
			summary.FetchedBytes += written.SizeBytes
		}
	}
	return summary
}

// prefetchPieces mirrors the FSKit cache layout: chunked files cache each
// chunk as range-0-<len>.bin in the chunk's identity directory; url-backed
// files cache fixed pieces in the whole-file identity directory.
func prefetchPieces(file syncworker.File) []prefetchPiece {
	path := NormalizePath(file.Path)
	if file.BackendType == "chunked-s3" {
		var pieces []prefetchPiece
		for _, chunk := range file.Chunks {
			if chunk.Status != "" && chunk.Status != "available" {
				continue
			}
			if chunk.Length <= 0 {
				continue
			}
			pieces = append(pieces, prefetchPiece{
				dir:      CacheDirName(chunkCacheIdentity(chunk)),
				name:     fmt.Sprintf("range-0-%d.bin", chunk.Length),
				url:      chunk.URL,
				rangeHdr: fmt.Sprintf("bytes=0-%d", chunk.Length-1),
				length:   chunk.Length,
				path:     path,
			})
		}
		return pieces
	}
	size := file.LogicalSizeBytes
	if size <= 0 {
		return nil
	}
	dir := CacheDirName(wholeFileCacheIdentity(file))
	var pieces []prefetchPiece
	for offset := int64(0); offset < size; offset += prefetchPieceBytes {
		length := min(prefetchPieceBytes, size-offset)
		pieces = append(pieces, prefetchPiece{
			dir:      dir,
			name:     fmt.Sprintf("range-%d-%d.bin", offset, length),
			url:      file.URL,
			rangeHdr: fmt.Sprintf("bytes=%d-%d", offset, offset+length-1),
			length:   length,
			path:     path,
		})
	}
	return pieces
}

func removeCacheFiles(files, victims []CacheFile) []CacheFile {
	if len(victims) == 0 {
		return files
	}
	removed := map[string]bool{}
	for _, victim := range victims {
		removed[victim.Dir+"/"+victim.Name] = true
	}
	kept := files[:0]
	for _, file := range files {
		if !removed[file.Dir+"/"+file.Name] {
			kept = append(kept, file)
		}
	}
	return kept
}

func fetchRange(ctx context.Context, client *http.Client, url, rangeHeader string, expected int64, limiter *RateLimiter) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Range", rangeHeader)
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return nil, fmt.Errorf("http status %d", response.StatusCode)
	}
	data, err := io.ReadAll(limiter.Reader(io.LimitReader(response.Body, expected+1)))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) != expected {
		return nil, fmt.Errorf("expected %d bytes, got %d", expected, len(data))
	}
	return data, nil
}
