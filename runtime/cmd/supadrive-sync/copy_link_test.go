package main

import (
	"testing"

	"supadrive/internal/pincache"
	"supadrive/internal/syncworker"
)

func TestParseCopyLinkEvent(t *testing.T) {
	event, err := pincache.ParseCopyLinkEvent(`{"mountPath":"/Volumes/Supadrive/Space","path":"/Shoots/a.mov"}`)
	if err != nil {
		t.Fatalf("parse copy-link event: %v", err)
	}
	if event.MountPath != "/Volumes/Supadrive/Space" || event.Path != "/Shoots/a.mov" {
		t.Fatalf("unexpected event: %+v", event)
	}
	if _, err := pincache.ParseCopyLinkEvent(`{"mountPath":"/Volumes/Supadrive/Space","path":"/"}`); err == nil {
		t.Fatal("expected root path to be rejected")
	}
	if _, err := pincache.ParseCopyLinkEvent("not-json"); err == nil {
		t.Fatal("expected invalid JSON to be rejected")
	}
}

func TestResolveNamespaceItemID(t *testing.T) {
	namespace := fsNamespace{
		Files: []syncworker.File{
			{FileID: "item_file", Path: "Shoots/a.mov"},
		},
		Directories: []syncworker.ManifestDirectory{
			{ItemID: "item_folder", Path: "Shoots"},
		},
	}
	if id, ok := resolveNamespaceItemID(namespace, "/Shoots/a.mov"); !ok || id != "item_file" {
		t.Fatalf("file resolution failed: %q %t", id, ok)
	}
	if id, ok := resolveNamespaceItemID(namespace, "Shoots"); !ok || id != "item_folder" {
		t.Fatalf("directory resolution failed: %q %t", id, ok)
	}
	if _, ok := resolveNamespaceItemID(namespace, "/Missing"); ok {
		t.Fatal("expected missing path to fail")
	}
}

func TestCopyLinkRequestURL(t *testing.T) {
	got := copyLinkRequestURL("https://api.example/", "team", "workspace", "space", "item")
	want := "https://api.example/v1/teams/team/workspaces/workspace/file-spaces/space/items/item/links"
	if got != want {
		t.Fatalf("copyLinkRequestURL = %q, want %q", got, want)
	}
}
