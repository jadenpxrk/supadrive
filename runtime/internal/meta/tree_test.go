package meta

import (
	"testing"
	"time"
)

func TestKeyToPath(t *testing.T) {
	tests := []struct {
		name    string
		prefix  string
		key     string
		want    string
		wantErr bool
	}{
		{name: "empty prefix", key: "dir/file.txt", want: "/dir/file.txt"},
		{name: "strips prefix", prefix: "some/prefix", key: "some/prefix/big.mov", want: "/big.mov"},
		{name: "normalizes prefix slashes", prefix: "/some/prefix/", key: "some/prefix/a/b.txt", want: "/a/b.txt"},
		{name: "outside prefix", prefix: "some/prefix", key: "other/file.txt", wantErr: true},
		{name: "rejects unsafe segment", key: "a/../b.txt", wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := KeyToPath(tt.prefix, tt.key)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("expected error")
				}
				return
			}
			if err != nil {
				t.Fatalf("KeyToPath returned error: %v", err)
			}
			if got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestNewTreeSynthesizesDirectories(t *testing.T) {
	base := time.Date(2026, 5, 15, 10, 0, 0, 0, time.UTC)
	tree, err := NewTree("bucket", "prefix", []Object{
		{Key: "prefix/video/big.mov", Size: 123, ModTime: base},
		{Key: "prefix/video/proxies/small.mov", Size: 45, ModTime: base.Add(time.Hour)},
		{Key: "prefix/readme.txt", Size: 10, ModTime: base.Add(2 * time.Hour)},
	})
	if err != nil {
		t.Fatalf("NewTree returned error: %v", err)
	}

	rootChildren, err := tree.ReadDir("/")
	if err != nil {
		t.Fatalf("ReadDir root: %v", err)
	}
	if len(rootChildren) != 2 || rootChildren[0].Name != "readme.txt" || rootChildren[1].Name != "video" {
		t.Fatalf("unexpected root children: %#v", rootChildren)
	}

	video, ok := tree.Lookup("/video")
	if !ok {
		t.Fatalf("missing synthesized /video directory")
	}
	if !video.IsDir {
		t.Fatalf("/video should be a directory")
	}

	proxies, ok := tree.Lookup("/video/proxies")
	if !ok || !proxies.IsDir {
		t.Fatalf("missing synthesized /video/proxies directory")
	}

	file, ok := tree.Lookup("/video/big.mov")
	if !ok {
		t.Fatalf("missing file")
	}
	if file.IsDir || file.Key != "prefix/video/big.mov" || file.Size != 123 || !file.ModTime.Equal(base) {
		t.Fatalf("unexpected file entry: %#v", file)
	}
}

func TestDirectoryMarker(t *testing.T) {
	tree, err := NewTree("bucket", "", []Object{
		{Key: "folder/", ModTime: time.Unix(1, 0)},
		{Key: "folder/file.txt", Size: 5, ModTime: time.Unix(2, 0)},
	})
	if err != nil {
		t.Fatalf("NewTree returned error: %v", err)
	}

	entry, ok := tree.Lookup("/folder")
	if !ok || !entry.IsDir {
		t.Fatalf("folder marker should create a directory")
	}
}

func TestNewTreeFromEntriesUsesSupadrivePaths(t *testing.T) {
	modTime := time.Date(2026, 7, 7, 12, 0, 0, 0, time.UTC)
	tree, err := NewTreeFromEntries("bucket", []TreeEntry{
		{Path: "/projects/cut.mov", Key: "objects/abc.chunked", Size: 500, ModTime: modTime},
	})
	if err != nil {
		t.Fatalf("NewTreeFromEntries returned error: %v", err)
	}

	entry, ok := tree.Lookup("/projects/cut.mov")
	if !ok {
		t.Fatalf("missing manifest-backed file")
	}
	if entry.IsDir || entry.Key != "objects/abc.chunked" || entry.Size != 500 || !entry.ModTime.Equal(modTime) {
		t.Fatalf("unexpected entry: %#v", entry)
	}

	parent, ok := tree.Lookup("/projects")
	if !ok || !parent.IsDir {
		t.Fatalf("missing synthesized parent directory")
	}
}

func TestCleanSupadrivePathRejectsDotSegmentsBeforeCleaning(t *testing.T) {
	for _, candidate := range []string{
		"/projects/../secret.txt",
		"/projects/./clip.mov",
		"../../outside.txt",
	} {
		t.Run(candidate, func(t *testing.T) {
			if _, err := CleanSupadrivePath(candidate); err == nil {
				t.Fatalf("CleanSupadrivePath(%q) accepted a dot segment", candidate)
			}
		})
	}
}

func TestCleanSupadrivePathNormalizesSafePaths(t *testing.T) {
	got, err := CleanSupadrivePath(" projects//clips/video.mov/ ")
	if err != nil {
		t.Fatalf("CleanSupadrivePath returned error: %v", err)
	}
	if got != "/projects/clips/video.mov" {
		t.Fatalf("got %q, want %q", got, "/projects/clips/video.mov")
	}
}
