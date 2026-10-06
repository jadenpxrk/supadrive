package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadIndexRejectsTraversalPaths(t *testing.T) {
	path := writeSearchIndex(t, `{
  "schemaVersion": 1,
  "workspace": "test",
  "files": [{"path":"/clips/../../secret.txt"}]
}`)

	_, err := loadIndex(path)
	if err == nil || !strings.Contains(err.Error(), "unsupported path segment") {
		t.Fatalf("loadIndex returned %v, want unsupported path segment error", err)
	}
}

func TestLoadIndexNormalizesLegacyEntryPaths(t *testing.T) {
	path := writeSearchIndex(t, `[{"path":"clips//video.mov","type":"video/quicktime"}]`)

	entries, err := loadIndex(path)
	if err != nil {
		t.Fatalf("loadIndex returned error: %v", err)
	}
	if len(entries) != 1 || entries[0].Path != "/clips/video.mov" || entries[0].Name != "video.mov" {
		t.Fatalf("unexpected entries: %#v", entries)
	}
}

func writeSearchIndex(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "index.json")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write search index: %v", err)
	}
	return path
}
