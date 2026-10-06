package syncworker

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"supadrive/internal/filemutation"
)

func TestMaterializeSparseWriteDownloadsOnlyEditedChunk(t *testing.T) {
	dir := t.TempDir()
	stagedPath := filepath.Join(dir, "video.mov")
	staged, err := os.Create(stagedPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := staged.WriteAt([]byte("Z"), 4); err != nil {
		t.Fatal(err)
	}
	if err := staged.Close(); err != nil {
		t.Fatal(err)
	}
	spans := []DirtyRange{{Start: 4, End: 5}}
	written := WrittenFile{
		Operation: WriteOperationReplace, ItemID: "file-1", BaseVersion: 1,
		Path: "/video.mov", StagedPath: stagedPath, LogicalSizeBytes: 6, DirtyRanges: &spans,
	}
	manifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := RewriteWriteManifest(manifestPath, []WrittenFile{written}); err != nil {
		t.Fatal(err)
	}
	namespace := Namespace{SchemaVersion: 1, Revision: 4, Files: []File{{
		FileID: "file-1", Version: 1, Path: "/video.mov", LogicalSizeBytes: 6,
		BackendType: "chunked-s3", UploadStatus: "complete", ChunkSizeBytes: 4,
		Chunks: []Chunk{
			{Index: 0, Offset: 0, Length: 4, Bucket: "bucket", Key: "first", Status: "available"},
			{Index: 1, Offset: 4, Length: 2, Bucket: "bucket", Key: "second", Status: "available"},
		},
	}}}
	store := newFakeObjectStore()
	store.objects[store.objectKey("bucket", "first")] = fakeObject{body: []byte("abcd")}
	store.objects[store.objectKey("bucket", "second")] = fakeObject{body: []byte("ef")}
	request := StagedWritePublishRequest{Bucket: "bucket", ChunkSize: 4, WriteManifestPath: manifestPath}
	prepared, err := (StagedWritePublisher{Store: store}).materializeSparseWrite(context.Background(), request, written, namespace)
	if err != nil {
		t.Fatal(err)
	}
	if store.getCount != 1 || !reflect.DeepEqual(prepared.ReuseChunkIndexes, []int{0}) {
		t.Fatalf("source downloads = %d reused = %v", store.getCount, prepared.ReuseChunkIndexes)
	}
	if !prepared.SparseReady || prepared.SnapshotPath == "" || !reflect.DeepEqual(*prepared.DirtyRanges, []DirtyRange{{Start: 4, End: 6}}) {
		t.Fatalf("prepared sparse write = %#v", prepared)
	}
	snapshot, err := os.ReadFile(prepared.SnapshotPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(snapshot[4:]) != "Zf" {
		t.Fatalf("edited chunk = %q", snapshot[4:])
	}
	manifest, err := ReadWriteManifest(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 1 || !reflect.DeepEqual(manifest.Files[0], prepared) {
		t.Fatalf("persisted sparse write = %#v", manifest.Files)
	}
}

func TestMaterializeSparseWriteWaitsForSourceUpload(t *testing.T) {
	spans := []DirtyRange{{Start: 0, End: 1}}
	written := WrittenFile{Operation: WriteOperationReplace, Path: "/video.mov", BaseVersion: 1, LogicalSizeBytes: 4, DirtyRanges: &spans}
	namespace := Namespace{Files: []File{{Path: "/video.mov", Version: 1, UploadStatus: "uploading"}}}
	_, err := (StagedWritePublisher{}).materializeSparseWrite(context.Background(), StagedWritePublishRequest{ChunkSize: 4}, written, namespace)
	if !errors.Is(err, errSparseSourceUploading) {
		t.Fatalf("error = %v", err)
	}
}

func TestMaterializeSparseWriteExtendsWithoutDownloadingUntouchedChunks(t *testing.T) {
	dir := t.TempDir()
	stagedPath := filepath.Join(dir, "video.mov")
	staged, err := os.Create(stagedPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := staged.WriteAt([]byte("Z"), 8); err != nil {
		t.Fatal(err)
	}
	if err := staged.Close(); err != nil {
		t.Fatal(err)
	}
	spans := []DirtyRange{{Start: 8, End: 9}}
	written := WrittenFile{Operation: WriteOperationReplace, ItemID: "file-1", BaseVersion: 1,
		Path: "/video.mov", StagedPath: stagedPath, LogicalSizeBytes: 10, DirtyRanges: &spans}
	manifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := RewriteWriteManifest(manifestPath, []WrittenFile{written}); err != nil {
		t.Fatal(err)
	}
	namespace := Namespace{Files: []File{{
		Path: "/video.mov", Version: 1, LogicalSizeBytes: 6, BackendType: "chunked-s3",
		UploadStatus: "complete", ChunkSizeBytes: 4,
		Chunks: []Chunk{
			{Index: 0, Offset: 0, Length: 4, Bucket: "bucket", Key: "first"},
			{Index: 1, Offset: 4, Length: 2, Bucket: "bucket", Key: "second"},
		},
	}}}
	store := newFakeObjectStore()
	store.objects[store.objectKey("bucket", "first")] = fakeObject{body: []byte("abcd")}
	store.objects[store.objectKey("bucket", "second")] = fakeObject{body: []byte("ef")}
	prepared, err := (StagedWritePublisher{Store: store}).materializeSparseWrite(context.Background(),
		StagedWritePublishRequest{Bucket: "bucket", ChunkSize: 4, WriteManifestPath: manifestPath}, written, namespace)
	if err != nil {
		t.Fatal(err)
	}
	if store.getCount != 1 || !reflect.DeepEqual(prepared.ReuseChunkIndexes, []int{0}) {
		t.Fatalf("downloads=%d reused=%v", store.getCount, prepared.ReuseChunkIndexes)
	}
	snapshot, err := os.ReadFile(prepared.SnapshotPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(snapshot[4:8]) != "ef\x00\x00" || string(snapshot[8:10]) != "Z\x00" {
		t.Fatalf("extended chunks = %q %q", snapshot[4:8], snapshot[8:10])
	}
}

func TestReconcileWriteManifestPreservesLaterEditAtSamePath(t *testing.T) {
	path := filepath.Join(t.TempDir(), "WriteManifest.local.json")
	first := WrittenFile{Path: "/video.mov", StagedPath: "/stage", IdempotencyKey: "first", SparseReady: true}
	later := WrittenFile{Path: "/video.mov", StagedPath: "/stage", IdempotencyKey: "later"}
	if err := RewriteWriteManifest(path, []WrittenFile{first, later}); err != nil {
		t.Fatal(err)
	}
	matched, err := reconcileWriteManifest(path, []WrittenFile{first}, nil)
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := ReadWriteManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	if !matched || len(manifest.Files) != 1 || !reflect.DeepEqual(manifest.Files[0], later) {
		t.Fatalf("later edit was lost: matched=%t files=%#v", matched, manifest.Files)
	}
}

func TestPublishSparseWriteKeepsEditMadeDuringUpload(t *testing.T) {
	dir := t.TempDir()
	stagedPath := filepath.Join(dir, "video.mov")
	staged, err := os.Create(stagedPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := staged.WriteAt([]byte("Z"), 4); err != nil {
		t.Fatal(err)
	}
	if err := staged.Close(); err != nil {
		t.Fatal(err)
	}
	spans := []DirtyRange{{Start: 4, End: 5}}
	first := WrittenFile{Operation: WriteOperationReplace, ItemID: "file-1", BaseRevision: 4, BaseVersion: 1,
		IdempotencyKey: "first", Path: "/video.mov", StagedPath: stagedPath, LogicalSizeBytes: 6, DirtyRanges: &spans}
	manifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := RewriteWriteManifest(manifestPath, []WrittenFile{first}); err != nil {
		t.Fatal(err)
	}
	namespace := Namespace{SchemaVersion: 1, Revision: 4, Files: []File{{
		FileID: "file-1", Version: 1, Path: "/video.mov", LogicalSizeBytes: 6,
		BackendType: "chunked-s3", UploadStatus: "complete", ChunkSizeBytes: 4,
		Chunks: []Chunk{
			{Index: 0, Offset: 0, Length: 4, Bucket: "bucket", Key: "first-chunk"},
			{Index: 1, Offset: 4, Length: 2, Bucket: "bucket", Key: "second-chunk"},
		},
	}}}
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	if err := WriteNamespace(namespacePath, namespace); err != nil {
		t.Fatal(err)
	}
	store := newFakeObjectStore()
	store.objects[store.objectKey("bucket", "first-chunk")] = fakeObject{body: []byte("abcd")}
	store.objects[store.objectKey("bucket", "second-chunk")] = fakeObject{body: []byte("ef")}
	request := StagedWritePublishRequest{Bucket: "bucket", DeviceID: "device-b", ChunkSize: 4,
		NamespacePath: namespacePath, WriteManifestPath: manifestPath}
	publisher := StagedWritePublisher{Store: store, Mutations: &fakeFileMutationClient{},
		Progressive: &fakeProgressiveClient{initialChunks: []filemutation.ItemChunk{{
			Index: 0, Offset: 0, Length: 4, Key: "first-chunk", Status: "available",
		}}}}
	prepared, err := publisher.materializeSparseWrite(context.Background(), request, first, namespace)
	if err != nil {
		t.Fatal(err)
	}
	staged, err = os.OpenFile(stagedPath, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := staged.WriteAt([]byte("Q"), 0); err != nil {
		t.Fatal(err)
	}
	if err := staged.Close(); err != nil {
		t.Fatal(err)
	}
	laterSpans := []DirtyRange{{Start: 0, End: 1}, {Start: 4, End: 6}}
	later := WrittenFile{Operation: WriteOperationReplace, ItemID: "file-1", BaseRevision: 4, BaseVersion: 1,
		IdempotencyKey: "later", Path: "/video.mov", StagedPath: stagedPath, LogicalSizeBytes: 6, DirtyRanges: &laterSpans}
	if err := RewriteWriteManifest(manifestPath, []WrittenFile{prepared, later}); err != nil {
		t.Fatal(err)
	}
	summary, err := publisher.PublishPending(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 {
		t.Fatalf("published files = %d", summary.FilesPublished)
	}
	manifest, err := ReadWriteManifest(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 1 || manifest.Files[0].IdempotencyKey != "later" ||
		manifest.Files[0].BaseVersion != 2 || manifest.Files[0].BaseRevision != 7 {
		t.Fatalf("later edit was not rebased: %#v", manifest.Files)
	}
	if _, err := os.Stat(prepared.SnapshotPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("published snapshot was not removed: %v", err)
	}
}

func TestPublishSparseWriteReusesUntouchedChunk(t *testing.T) {
	dir := t.TempDir()
	stagedPath := filepath.Join(dir, "video.mov")
	staged, err := os.Create(stagedPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := staged.WriteAt([]byte("Z"), 4); err != nil {
		t.Fatal(err)
	}
	if err := staged.Close(); err != nil {
		t.Fatal(err)
	}
	spans := []DirtyRange{{Start: 4, End: 5}}
	written := WrittenFile{
		Operation: WriteOperationReplace, ItemID: "file-1", BaseRevision: 4, BaseVersion: 1,
		IdempotencyKey: "edit-1", Path: "/video.mov", StagedPath: stagedPath,
		LogicalSizeBytes: 6, DirtyRanges: &spans,
	}
	manifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := RewriteWriteManifest(manifestPath, []WrittenFile{written}); err != nil {
		t.Fatal(err)
	}
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Revision: 4, Files: []File{{
		FileID: "file-1", Version: 1, Path: "/video.mov", LogicalSizeBytes: 6,
		BackendType: "chunked-s3", UploadStatus: "complete", ChunkSizeBytes: 4,
		Chunks: []Chunk{
			{Index: 0, Offset: 0, Length: 4, Bucket: "bucket", Key: "first", Status: "available"},
			{Index: 1, Offset: 4, Length: 2, Bucket: "bucket", Key: "second", Status: "available"},
		},
	}}}); err != nil {
		t.Fatal(err)
	}
	store := newFakeObjectStore()
	store.objects[store.objectKey("bucket", "first")] = fakeObject{body: []byte("abcd")}
	store.objects[store.objectKey("bucket", "second")] = fakeObject{body: []byte("ef")}
	progressive := &fakeProgressiveClient{initialChunks: []filemutation.ItemChunk{{
		Index: 0, Offset: 0, Length: 4, Key: "first", Status: "available",
	}}}
	publisher := StagedWritePublisher{Store: store, Mutations: &fakeFileMutationClient{}, Progressive: progressive}
	summary, err := publisher.PublishPending(context.Background(), StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-b", NamespacePath: namespacePath,
		WriteManifestPath: manifestPath, ChunkSize: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if store.getCount != 1 || summary.UploadedBytes != 2 || !reflect.DeepEqual(progressive.prepareCalls[0].ReuseChunkIndexes, []int{0}) ||
		!reflect.DeepEqual(progressive.grantIndexes, []int{1}) || string(progressive.uploadedChunks[1]) != "Zf" {
		t.Fatalf("downloads=%d summary=%#v prepare=%#v grants=%v uploaded=%#v", store.getCount, summary, progressive.prepareCalls, progressive.grantIndexes, progressive.uploadedChunks)
	}
	manifest, err := ReadWriteManifest(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 0 {
		t.Fatalf("published edit remains queued: %#v", manifest.Files)
	}
}
