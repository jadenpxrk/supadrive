package main

import "testing"

func TestMapIngestedPathPreservesKeyFolders(t *testing.T) {
	got := mapIngestedPath("/projects/video/fortnite.mp4", "video/mp4", true)
	if got != "/projects/video/fortnite.mp4" {
		t.Fatalf("path = %q, want key-derived folder path", got)
	}
}

func TestMapIngestedPathCanGroupRootObjectsByType(t *testing.T) {
	tests := []struct {
		name        string
		path        string
		contentType string
		want        string
	}{
		{name: "video", path: "/fortnite.mp4", contentType: "video/mp4", want: "/media/fortnite.mp4"},
		{name: "zip", path: "/clubs.zip", contentType: "application/zip", want: "/archives/clubs.zip"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := mapIngestedPath(tt.path, tt.contentType, true)
			if got != tt.want {
				t.Fatalf("path = %q, want %q", got, tt.want)
			}
		})
	}
}
