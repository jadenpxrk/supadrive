package fs

import (
	"context"
	"errors"
	"testing"

	"supadrive/internal/syncworker"
)

type testRangeReader struct {
	calls []testRangeCall
}

type testRangeCall struct {
	key    string
	offset int64
	length int
}

func (r *testRangeReader) ReadRange(ctx context.Context, key string, offset int64, length int) ([]byte, error) {
	r.calls = append(r.calls, testRangeCall{key: key, offset: offset, length: length})
	return make([]byte, length), nil
}

func TestReadManifestRangeUsesWholeObjectKey(t *testing.T) {
	reader := &testRangeReader{}
	_, err := ReadManifestRange(context.Background(), reader, syncworker.ManifestFile{
		Path: "/media/big.mov",
		Key:  "objects/big.mov",
	}, 64, 16)
	if err != nil {
		t.Fatalf("ReadManifestRange returned error: %v", err)
	}
	if len(reader.calls) != 1 || reader.calls[0] != (testRangeCall{key: "objects/big.mov", offset: 64, length: 16}) {
		t.Fatalf("calls = %#v, want one whole-object range", reader.calls)
	}
}

func TestReadManifestRangeMapsChunkOffsets(t *testing.T) {
	reader := &testRangeReader{}
	_, err := ReadManifestRange(context.Background(), reader, syncworker.ManifestFile{
		Path: "/media/big.mov",
		Chunks: []syncworker.Chunk{
			{Index: 0, Offset: 0, Length: 10, Key: "chunks/0", Status: "available"},
			{Index: 1, Offset: 10, Length: 10, Key: "chunks/1", Status: "available"},
		},
	}, 8, 6)
	if err != nil {
		t.Fatalf("ReadManifestRange returned error: %v", err)
	}
	want := []testRangeCall{
		{key: "chunks/0", offset: 8, length: 2},
		{key: "chunks/1", offset: 0, length: 4},
	}
	if len(reader.calls) != len(want) {
		t.Fatalf("calls = %#v, want %#v", reader.calls, want)
	}
	for i := range want {
		if reader.calls[i] != want[i] {
			t.Fatalf("call %d = %#v, want %#v", i, reader.calls[i], want[i])
		}
	}
}

func TestReadManifestRangeReturnsUnavailableForMissingChunk(t *testing.T) {
	_, err := ReadManifestRange(context.Background(), &testRangeReader{}, syncworker.ManifestFile{
		Path: "/media/big.mov",
		Chunks: []syncworker.Chunk{
			{Index: 0, Offset: 0, Length: 10, Key: "chunks/0", Status: "available"},
			{Index: 1, Offset: 10, Length: 10, Key: "chunks/1", Status: "uploading"},
		},
	}, 8, 6)
	if !errors.Is(err, ErrRangeUnavailable) {
		t.Fatalf("err = %v, want ErrRangeUnavailable", err)
	}
}
