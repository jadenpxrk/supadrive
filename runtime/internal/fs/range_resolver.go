package fs

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"supadrive/internal/syncworker"
)

var ErrRangeUnavailable = errors.New("range unavailable")

type RangeReader interface {
	ReadRange(ctx context.Context, key string, offset int64, length int) ([]byte, error)
}

func ReadManifestRange(ctx context.Context, reader RangeReader, file syncworker.ManifestFile, offset int64, length int) ([]byte, error) {
	if length == 0 {
		return nil, nil
	}
	if len(file.Chunks) == 0 {
		if file.Key == "" {
			return nil, fmt.Errorf("file %q has no object key", file.Path)
		}
		return reader.ReadRange(ctx, file.Key, offset, length)
	}

	chunks := append([]syncworker.Chunk(nil), file.Chunks...)
	sort.Slice(chunks, func(i, j int) bool {
		return chunks[i].Offset < chunks[j].Offset
	})

	var out []byte
	cursor := offset
	end := offset + int64(length)

	for cursor < end {
		chunk, ok := findChunk(chunks, cursor)
		if !ok || chunk.Status != "available" {
			return nil, fmt.Errorf("%w: path=%q offset=%d", ErrRangeUnavailable, file.Path, cursor)
		}
		chunkEnd := chunk.Offset + chunk.Length
		readEnd := minInt64(end, chunkEnd)
		readLength := int(readEnd - cursor)
		data, err := reader.ReadRange(ctx, chunk.Key, cursor-chunk.Offset, readLength)
		if err != nil {
			return nil, err
		}
		out = append(out, data...)
		cursor += int64(len(data))
		if len(data) < readLength {
			break
		}
	}

	return out, nil
}

func findChunk(chunks []syncworker.Chunk, offset int64) (syncworker.Chunk, bool) {
	for _, chunk := range chunks {
		if offset >= chunk.Offset && offset < chunk.Offset+chunk.Length {
			return chunk, true
		}
	}
	return syncworker.Chunk{}, false
}

func minInt64(a, b int64) int64 {
	if a < b {
		return a
	}
	return b
}
