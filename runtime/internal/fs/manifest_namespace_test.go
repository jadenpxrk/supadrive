package fs

import (
	"testing"
	"time"

	"supadrive/internal/syncworker"
)

func TestTreeFromManifestUsesSupadrivePaths(t *testing.T) {
	modTime := time.Date(2026, 7, 7, 12, 0, 0, 0, time.UTC)
	tree, files, err := TreeFromManifest(syncworker.RemoteManifest{
		SchemaVersion: 1,
		Workspace:     "workspace",
		Files: []syncworker.ManifestFile{
			{
				FileID:           "file-1",
				Path:             "/media/big.mov",
				LogicalSizeBytes: 125,
				ModifiedTime:     modTime.Format(time.RFC3339Nano),
				Key:              "objects/file-1",
			},
		},
	})
	if err != nil {
		t.Fatalf("TreeFromManifest returned error: %v", err)
	}

	entry, ok := tree.Lookup("/media/big.mov")
	if !ok {
		t.Fatalf("missing manifest file")
	}
	if entry.Size != 125 || entry.Key != "objects/file-1" {
		t.Fatalf("entry = %#v, want size 125 key objects/file-1", entry)
	}
	if files["/media/big.mov"].FileID != "file-1" {
		t.Fatalf("file map = %#v, want file-1", files["/media/big.mov"])
	}
}
