package fsmodel

import (
	"testing"
	"time"

	"supadrive/internal/meta"
)

func TestEntryAttributesReportLogicalSizeAndZeroVisibleBlocks(t *testing.T) {
	modTime := time.Date(2026, 5, 16, 12, 0, 0, 0, time.UTC)
	attrs := EntryAttributes(&meta.Entry{
		Name:    "fortnite.mp4",
		Path:    "/video/fortnite.mp4",
		Key:     "prefix/video/fortnite.mp4",
		Size:    1253936665,
		ModTime: modTime,
	}, time.Unix(99, 0))

	if attrs.IsDir {
		t.Fatalf("expected file attributes")
	}
	if attrs.ModePerm != FilePermissions {
		t.Fatalf("mode permissions = %#o, want %#o", attrs.ModePerm, FilePermissions)
	}
	if attrs.Nlink != 1 {
		t.Fatalf("nlink = %d, want 1", attrs.Nlink)
	}
	if attrs.Size != 1253936665 {
		t.Fatalf("size = %d, want logical object size", attrs.Size)
	}
	if attrs.Blocks != 0 {
		t.Fatalf("blocks = %d, want zero visible allocation", attrs.Blocks)
	}
	if attrs.BlockSize != DefaultBlockSize {
		t.Fatalf("block size = %d, want %d", attrs.BlockSize, DefaultBlockSize)
	}
	if !attrs.ModTime.Equal(modTime) {
		t.Fatalf("mtime = %s, want %s", attrs.ModTime, modTime)
	}
}

func TestEntryAttributesReportDirectoryMetadata(t *testing.T) {
	fallbackTime := time.Unix(100, 0)
	attrs := EntryAttributes(&meta.Entry{
		Name:  "video",
		Path:  "/video",
		IsDir: true,
	}, fallbackTime)

	if !attrs.IsDir {
		t.Fatalf("expected directory attributes")
	}
	if attrs.ModePerm != DirPermissions {
		t.Fatalf("mode permissions = %#o, want %#o", attrs.ModePerm, DirPermissions)
	}
	if attrs.Nlink != 2 {
		t.Fatalf("nlink = %d, want 2", attrs.Nlink)
	}
	if attrs.Size != 0 {
		t.Fatalf("size = %d, want 0 for directory", attrs.Size)
	}
	if attrs.Blocks != 0 {
		t.Fatalf("blocks = %d, want zero visible allocation", attrs.Blocks)
	}
	if !attrs.ModTime.Equal(fallbackTime) {
		t.Fatalf("mtime = %s, want fallback %s", attrs.ModTime, fallbackTime)
	}
}

func TestPlanReadFetchesOnlyRequestedRange(t *testing.T) {
	plan, err := PlanRead(1024, 512, 4)
	if err != nil {
		t.Fatalf("PlanRead returned error: %v", err)
	}
	if !plan.Fetch || plan.Offset != 512 || plan.Length != 4 {
		t.Fatalf("plan = %#v, want fetch offset 512 length 4", plan)
	}
}

func TestPlanReadClampsAtEOF(t *testing.T) {
	plan, err := PlanRead(10, 8, 4)
	if err != nil {
		t.Fatalf("PlanRead returned error: %v", err)
	}
	if !plan.Fetch || plan.Offset != 8 || plan.Length != 2 {
		t.Fatalf("plan = %#v, want fetch offset 8 length 2", plan)
	}
}

func TestPlanReadAtOrPastEOFDoesNotFetch(t *testing.T) {
	for _, offset := range []int64{10, 11} {
		plan, err := PlanRead(10, offset, 4)
		if err != nil {
			t.Fatalf("PlanRead returned error: %v", err)
		}
		if plan.Fetch {
			t.Fatalf("plan = %#v, want no backend fetch", plan)
		}
	}
}

func TestPlanReadRejectsInvalidInputs(t *testing.T) {
	tests := []struct {
		name         string
		fileSize     int64
		offset       int64
		bufferLength int
	}{
		{name: "negative size", fileSize: -1, offset: 0, bufferLength: 1},
		{name: "negative offset", fileSize: 10, offset: -1, bufferLength: 1},
		{name: "negative buffer length", fileSize: 10, offset: 0, bufferLength: -1},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := PlanRead(tt.fileSize, tt.offset, tt.bufferLength); err == nil {
				t.Fatalf("expected error")
			}
		})
	}
}
