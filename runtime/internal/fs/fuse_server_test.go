//go:build supadrive_cgofuse

package fs

import (
	"context"
	"log"
	"testing"
	"time"

	"supadrive/internal/meta"

	"github.com/winfsp/cgofuse/fuse"
)

type recordingRangeReader struct {
	calls []rangeReadCall
	data  []byte
	err   error
}

type rangeReadCall struct {
	key    string
	offset int64
	length int
}

func (r *recordingRangeReader) ReadRange(ctx context.Context, key string, offset int64, length int) ([]byte, error) {
	r.calls = append(r.calls, rangeReadCall{
		key:    key,
		offset: offset,
		length: length,
	})
	if r.err != nil {
		return nil, r.err
	}
	if len(r.data) > length {
		return r.data[:length], nil
	}
	return r.data, nil
}

func TestGetattrReportsLogicalSizeAndZeroVisibleBlocks(t *testing.T) {
	modTime := time.Date(2026, 5, 16, 12, 0, 0, 0, time.UTC)
	fileSystem := newTestFileSystem(t, nil, meta.Object{
		Key:     "prefix/video/fortnite.mp4",
		Size:    1253936665,
		ModTime: modTime,
	})

	var stat fuse.Stat_t
	status := fileSystem.Getattr("/video/fortnite.mp4", &stat, 0)
	if status != 0 {
		t.Fatalf("Getattr status = %d, want 0", status)
	}
	if stat.Mode&fuse.S_IFREG == 0 {
		t.Fatalf("mode = %#o, want regular file bit", stat.Mode)
	}
	if stat.Mode&0222 != 0 {
		t.Fatalf("mode = %#o, want read-only file", stat.Mode)
	}
	if stat.Size != 1253936665 {
		t.Fatalf("size = %d, want logical object size", stat.Size)
	}
	if stat.Blocks != 0 {
		t.Fatalf("blocks = %d, want zero visible allocation", stat.Blocks)
	}
	if stat.Mtim.Sec != modTime.Unix() {
		t.Fatalf("mtime sec = %d, want %d", stat.Mtim.Sec, modTime.Unix())
	}
}

func TestReadFetchesOnlyRequestedRange(t *testing.T) {
	reader := &recordingRangeReader{data: []byte("abcd")}
	fileSystem := newTestFileSystem(t, reader, meta.Object{
		Key:  "prefix/video/big.mov",
		Size: 1024,
	})

	buffer := make([]byte, 4)
	read := fileSystem.Read("/video/big.mov", buffer, 512, 0)
	if read != 4 {
		t.Fatalf("Read returned %d, want 4", read)
	}
	if string(buffer) != "abcd" {
		t.Fatalf("buffer = %q, want abcd", string(buffer))
	}
	if len(reader.calls) != 1 {
		t.Fatalf("range calls = %d, want 1", len(reader.calls))
	}
	call := reader.calls[0]
	if call.key != "prefix/video/big.mov" || call.offset != 512 || call.length != 4 {
		t.Fatalf("range call = %#v, want key prefix/video/big.mov offset 512 length 4", call)
	}
}

func TestReadClampsRangeAtEOF(t *testing.T) {
	reader := &recordingRangeReader{data: []byte("xy")}
	fileSystem := newTestFileSystem(t, reader, meta.Object{
		Key:  "prefix/video/tail.mov",
		Size: 10,
	})

	buffer := make([]byte, 4)
	read := fileSystem.Read("/video/tail.mov", buffer, 8, 0)
	if read != 2 {
		t.Fatalf("Read returned %d, want 2", read)
	}
	if len(reader.calls) != 1 {
		t.Fatalf("range calls = %d, want 1", len(reader.calls))
	}
	call := reader.calls[0]
	if call.offset != 8 || call.length != 2 {
		t.Fatalf("range call = %#v, want offset 8 length 2", call)
	}
}

func TestReadAtOrPastEOFDoesNotFetchBackendRange(t *testing.T) {
	reader := &recordingRangeReader{data: []byte("unused")}
	fileSystem := newTestFileSystem(t, reader, meta.Object{
		Key:  "prefix/video/big.mov",
		Size: 10,
	})

	buffer := make([]byte, 4)
	read := fileSystem.Read("/video/big.mov", buffer, 10, 0)
	if read != 0 {
		t.Fatalf("Read returned %d, want EOF", read)
	}
	if len(reader.calls) != 0 {
		t.Fatalf("range calls = %d, want 0", len(reader.calls))
	}
}

func TestWriteOperationsRemainReadOnly(t *testing.T) {
	fileSystem := newTestFileSystem(t, nil, meta.Object{
		Key:  "prefix/video/big.mov",
		Size: 10,
	})

	if status := fileSystem.Write("/video/big.mov", []byte("x"), 0, 0); status != -fuse.EROFS {
		t.Fatalf("Write status = %d, want EROFS", status)
	}
	if status, _ := fileSystem.Open("/video/big.mov", fuse.O_WRONLY); status != -fuse.EROFS {
		t.Fatalf("Open write status = %d, want EROFS", status)
	}
}

func newTestFileSystem(t *testing.T, reader RangeReader, objects ...meta.Object) *FileSystem {
	t.Helper()

	tree, err := meta.NewTree("bucket", "prefix", objects)
	if err != nil {
		t.Fatalf("NewTree returned error: %v", err)
	}
	if reader == nil {
		reader = &recordingRangeReader{}
	}
	return NewFileSystem(tree, reader, log.Default())
}
