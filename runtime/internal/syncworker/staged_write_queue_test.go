package syncworker

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"supadrive/internal/filemutation"
)

func TestStagedWritePublisherRetainsUnsettledFileBeforeCompletedFile(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	var writes []WrittenFile
	for _, name := range []string{"copying.mov", "ready.txt"} {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("content"), 0o600); err != nil {
			t.Fatal(err)
		}
		modified := now
		if name == "ready.txt" {
			modified = now.Add(-time.Minute)
		}
		if err := os.Chtimes(path, modified, modified); err != nil {
			t.Fatal(err)
		}
		writes = append(writes, WrittenFile{Path: "/" + name, StagedPath: path, LogicalSizeBytes: 7})
	}
	request := StagedWritePublishRequest{
		DeviceID: "device-a", NamespacePath: filepath.Join(dir, "namespace.json"),
		WriteManifestPath: filepath.Join(dir, "writes.json"),
	}
	if err := WriteNamespace(request.NamespacePath, Namespace{SchemaVersion: 1}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(request.WriteManifestPath, writes); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{result: filemutation.CommittedMutation{
		Status: "committed", Revision: 1, Item: filemutation.Item{ID: "ready", Version: 1, SizeBytes: 7},
	}}
	publisher := StagedWritePublisher{Mutations: mutations, Settle: time.Second, Now: func() time.Time { return now }}
	if _, err := publisher.PublishPending(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	remaining, err := ReadWriteManifest(request.WriteManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 1 || remaining.Files[0].Path != "/copying.mov" {
		t.Fatalf("unfinished copy lost from upload queue: %#v", remaining.Files)
	}
}

type queueEditingMutationClient struct {
	fakeFileMutationClient
	duringUpload func()
}

func (client *queueEditingMutationClient) CommitFile(ctx context.Context, request filemutation.FileUploadRequest) (filemutation.CommittedMutation, error) {
	client.duringUpload()
	return client.fakeFileMutationClient.CommitFile(ctx, request)
}

func TestStagedWritePublisherRetainsWorkAddedDuringUpload(t *testing.T) {
	for _, samePath := range []bool{false, true} {
		t.Run(map[bool]string{false: "another-file", true: "newer-edit"}[samePath], func(t *testing.T) {
			dir := t.TempDir()
			staged := filepath.Join(dir, "file.txt")
			if err := os.WriteFile(staged, []byte("original"), 0o600); err != nil {
				t.Fatal(err)
			}
			request := StagedWritePublishRequest{
				DeviceID: "device-a", NamespacePath: filepath.Join(dir, "namespace.json"),
				WriteManifestPath: filepath.Join(dir, "writes.json"),
			}
			if err := WriteNamespace(request.NamespacePath, Namespace{SchemaVersion: 1}); err != nil {
				t.Fatal(err)
			}
			original := WrittenFile{Path: "/file.txt", StagedPath: staged, LogicalSizeBytes: 8, IdempotencyKey: "original"}
			if err := RewriteWriteManifest(request.WriteManifestPath, []WrittenFile{original}); err != nil {
				t.Fatal(err)
			}
			added := WrittenFile{Path: "/another.txt", StagedPath: staged, LogicalSizeBytes: 8, IdempotencyKey: "new-work"}
			if samePath {
				added.Path = original.Path
				added.Operation = WriteOperationCreate
			}
			mutations := &queueEditingMutationClient{
				fakeFileMutationClient: fakeFileMutationClient{result: filemutation.CommittedMutation{
					Status: "committed", Revision: 1, Item: filemutation.Item{ID: "file-1", Version: 1, SizeBytes: 8},
				}},
				duringUpload: func() {
					latest, err := ReadWriteManifest(request.WriteManifestPath)
					if err != nil {
						t.Fatal(err)
					}
					if samePath {
						latest.Files = []WrittenFile{added}
					} else {
						latest.Files = append(latest.Files, added)
					}
					if err := RewriteWriteManifest(request.WriteManifestPath, latest.Files); err != nil {
						t.Fatal(err)
					}
				},
			}
			if _, err := (StagedWritePublisher{Mutations: mutations}).PublishPending(context.Background(), request); err != nil {
				t.Fatal(err)
			}
			remaining, err := ReadWriteManifest(request.WriteManifestPath)
			if err != nil {
				t.Fatal(err)
			}
			if len(remaining.Files) != 1 || remaining.Files[0].IdempotencyKey != added.IdempotencyKey {
				t.Fatalf("new work lost from upload queue: %#v", remaining.Files)
			}
			if samePath {
				mutations.duringUpload = func() {}
				mutations.result.Revision = 2
				mutations.result.Item.Version = 2
				if _, err := (StagedWritePublisher{Mutations: mutations}).PublishPending(context.Background(), request); err != nil {
					t.Fatal(err)
				}
				upload := mutations.requests[1]
				if upload.Operation != filemutation.WriteOperationReplace || upload.BaseVersion != 1 || upload.IdempotencyKey != added.IdempotencyKey {
					t.Fatalf("new edit did not replace our completed upload: %#v", upload)
				}
			}
		})
	}
}
