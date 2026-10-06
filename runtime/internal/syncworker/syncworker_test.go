package syncworker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"supadrive/internal/filemutation"
)

type fakeObject struct {
	body        []byte
	etag        string
	contentType string
}

type fakePut struct {
	bucket      string
	key         string
	contentType string
	body        []byte
}

type fakeObjectStore struct {
	objects   map[string]fakeObject
	puts      []fakePut
	headCount int
	getCount  int
}

type fakeFileMutationClient struct {
	requests []filemutation.FileUploadRequest
	deletes  []filemutation.DeleteItemRequest
	result   filemutation.CommittedMutation
	results  []filemutation.CommittedMutation
	deleted  filemutation.DeletedMutation
	errors   []error
	priority *filemutation.PriorityRequestPublication
}

func (client *fakeFileMutationClient) CommitFile(_ context.Context, request filemutation.FileUploadRequest) (filemutation.CommittedMutation, error) {
	client.requests = append(client.requests, request)
	_, _ = io.ReadAll(request.Contents)
	if len(client.errors) > 0 {
		err := client.errors[0]
		client.errors = client.errors[1:]
		if err != nil {
			return filemutation.CommittedMutation{}, err
		}
	}
	if len(client.results) > 0 {
		result := client.results[0]
		client.results = client.results[1:]
		return result, nil
	}
	return client.result, nil
}

func (client *fakeFileMutationClient) DeleteItem(_ context.Context, request filemutation.DeleteItemRequest) (filemutation.DeletedMutation, error) {
	client.deletes = append(client.deletes, request)
	if len(client.errors) > 0 {
		err := client.errors[0]
		client.errors = client.errors[1:]
		if err != nil {
			return filemutation.DeletedMutation{}, err
		}
	}
	if client.deleted.Status != "" {
		return client.deleted, nil
	}
	return filemutation.DeletedMutation{Status: "committed", ItemID: request.ItemID, Revision: request.BaseRevision + 1}, nil
}

func (client *fakeFileMutationClient) PublishPriorityRequest(_ context.Context, deviceID, idempotencyKey string, request filemutation.PriorityRequest) (filemutation.PriorityRequestResponse, error) {
	client.priority = &filemutation.PriorityRequestPublication{DeviceID: deviceID, IdempotencyKey: idempotencyKey, Request: request}
	return filemutation.PriorityRequestResponse{Status: "accepted", IdempotencyKey: idempotencyKey, RequestID: request.RequestID}, nil
}

type fakeProgressiveClient struct {
	mu               sync.Mutex
	prepareCalls     []filemutation.ProgressiveUploadRequest
	grantIndexes     []int
	uploadedChunks   map[int][]byte
	completeKeys     []string
	finalizeKey      string
	revision         int64
	item             filemutation.Item
	upload           filemutation.ProgressiveUploadSession
	initialChunks    []filemutation.ItemChunk
	alreadyCommitted bool
}

func (client *fakeProgressiveClient) PrepareProgressiveUpload(_ context.Context, request filemutation.ProgressiveUploadRequest) (filemutation.ProgressiveUpload, error) {
	client.prepareCalls = append(client.prepareCalls, request)
	if client.uploadedChunks == nil {
		client.uploadedChunks = make(map[int][]byte)
	}
	if client.item.ID == "" {
		objectBase := "objects/uploads/upload-1/" + request.Name
		version := int64(1)
		if request.Operation == filemutation.WriteOperationReplace {
			version = request.BaseVersion + 1
		}
		client.item = filemutation.Item{
			ID: "file-1", Kind: "file", Name: request.Name, Version: version,
			SizeBytes: request.SizeBytes, ContentType: request.ContentType, ModifiedAt: request.ModifiedAt,
			ObjectKey: objectBase, UploadStatus: "uploading", ChunkSizeBytes: request.ChunkSizeBytes,
			Chunks: append([]filemutation.ItemChunk(nil), client.initialChunks...),
		}
		client.upload = filemutation.ProgressiveUploadSession{
			ID: "upload-1", ObjectKey: objectBase, ExpectedSizeBytes: request.SizeBytes,
			ChunkSizeBytes: request.ChunkSizeBytes,
			ChunkCount:     int((request.SizeBytes + request.ChunkSizeBytes - 1) / request.ChunkSizeBytes),
			ExpiresAt:      "2026-08-15T12:15:00Z",
		}
		client.revision = request.BaseRevision + 1
	}
	if client.alreadyCommitted {
		return filemutation.ProgressiveUpload{Status: "committed", Revision: client.revision, Item: client.item}, nil
	}
	return filemutation.ProgressiveUpload{Status: "uploading", Revision: client.revision, Item: client.item, Upload: client.upload}, nil
}

func (client *fakeProgressiveClient) RequestChunkUploadGrant(_ context.Context, _, uploadID string, index int) (filemutation.ChunkUploadGrant, error) {
	client.mu.Lock()
	defer client.mu.Unlock()
	if uploadID != client.upload.ID {
		return filemutation.ChunkUploadGrant{}, errors.New("unknown upload")
	}
	client.grantIndexes = append(client.grantIndexes, index)
	offset := int64(index) * client.upload.ChunkSizeBytes
	length := client.upload.ChunkSizeBytes
	if remaining := client.upload.ExpectedSizeBytes - offset; remaining < length {
		length = remaining
	}
	return filemutation.ChunkUploadGrant{
		UploadID: uploadID,
		Chunk:    filemutation.ChunkRange{Index: index, Offset: offset, Length: length},
		Method:   "PUT", URL: "https://signed.supadrive.test/chunk",
		ObjectKey: fmt.Sprintf("%s.chunk-%06d", client.upload.ObjectKey, index),
		ExpiresAt: "2026-08-15T12:15:00Z",
	}, nil
}

func (client *fakeProgressiveClient) UploadChunk(_ context.Context, grant filemutation.ChunkUploadGrant, contents []byte) error {
	client.mu.Lock()
	defer client.mu.Unlock()
	client.uploadedChunks[grant.Chunk.Index] = append([]byte(nil), contents...)
	return nil
}

func (client *fakeProgressiveClient) CompleteChunkUpload(_ context.Context, _, uploadID string, index int, idempotencyKey string) (filemutation.CommittedChunk, error) {
	client.mu.Lock()
	defer client.mu.Unlock()
	if uploadID != client.upload.ID {
		return filemutation.CommittedChunk{}, errors.New("unknown upload")
	}
	if _, ok := client.uploadedChunks[index]; !ok {
		return filemutation.CommittedChunk{}, fmt.Errorf("chunk %d was not uploaded before completion", index)
	}
	client.completeKeys = append(client.completeKeys, idempotencyKey)
	offset := int64(index) * client.upload.ChunkSizeBytes
	chunk := filemutation.ItemChunk{
		Index: index, Offset: offset, Length: int64(len(client.uploadedChunks[index])),
		Key: fmt.Sprintf("%s.chunk-%06d", client.upload.ObjectKey, index), Status: "available",
		UploadedAt: "2026-08-15T12:05:00Z",
	}
	client.item.Chunks = append(append([]filemutation.ItemChunk(nil), client.item.Chunks...), chunk)
	client.revision++
	var availableBytes int64
	for _, available := range client.item.Chunks {
		availableBytes += available.Length
	}
	return filemutation.CommittedChunk{
		Status: "committed", Revision: client.revision, Item: client.item, Chunk: chunk,
		Progress: filemutation.ChunkProgress{
			ChunkCount: client.upload.ChunkCount, AvailableChunkCount: len(client.item.Chunks), AvailableBytes: availableBytes,
		},
	}, nil
}

func (client *fakeProgressiveClient) FinalizeUpload(_ context.Context, _, uploadID, idempotencyKey string, _ int64) (filemutation.CommittedMutation, error) {
	if uploadID != client.upload.ID {
		return filemutation.CommittedMutation{}, errors.New("unknown upload")
	}
	if len(client.item.Chunks) != client.upload.ChunkCount {
		return filemutation.CommittedMutation{}, fmt.Errorf("finalize before all chunks: %d/%d", len(client.item.Chunks), client.upload.ChunkCount)
	}
	client.finalizeKey = idempotencyKey
	client.item.UploadStatus = "complete"
	client.revision++
	return filemutation.CommittedMutation{Status: "committed", Revision: client.revision, Item: client.item}, nil
}

func newFakeObjectStore() *fakeObjectStore {
	return &fakeObjectStore{objects: make(map[string]fakeObject)}
}

func (store *fakeObjectStore) HeadObject(_ context.Context, bucket, key string) (ObjectHead, error) {
	store.headCount++
	object, ok := store.objects[store.objectKey(bucket, key)]
	if !ok {
		return ObjectHead{}, ErrObjectNotFound
	}
	return ObjectHead{ETag: object.etag}, nil
}

func (store *fakeObjectStore) GetObject(_ context.Context, bucket, key string) ([]byte, error) {
	store.getCount++
	object, ok := store.objects[store.objectKey(bucket, key)]
	if !ok {
		return nil, ErrObjectNotFound
	}
	return append([]byte(nil), object.body...), nil
}

func (store *fakeObjectStore) PutObject(_ context.Context, bucket, key, contentType string, data []byte) error {
	if store.objects == nil {
		store.objects = make(map[string]fakeObject)
	}
	body := append([]byte(nil), data...)
	store.puts = append(store.puts, fakePut{
		bucket:      bucket,
		key:         key,
		contentType: contentType,
		body:        body,
	})
	store.objects[store.objectKey(bucket, key)] = fakeObject{
		body:        body,
		etag:        "put-etag",
		contentType: contentType,
	}
	return nil
}

func (store *fakeObjectStore) putJSON(t *testing.T, bucket, key, etag string, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	store.objects[store.objectKey(bucket, key)] = fakeObject{body: data, etag: etag, contentType: "application/json"}
}

func (store *fakeObjectStore) objectKey(bucket, key string) string {
	return bucket + "/" + key
}

func TestControlManifestReaderStatuses(t *testing.T) {
	ctx := context.Background()
	store := newFakeObjectStore()
	reader := ControlManifestReader{Store: store}

	missing, err := reader.Read(ctx, ControlManifestReadRequest{Bucket: "bucket", Key: "missing.json"})
	if err != nil {
		t.Fatal(err)
	}
	if missing.Status != ControlManifestMissing {
		t.Fatalf("missing status = %s, want %s", missing.Status, ControlManifestMissing)
	}

	manifest := RemoteManifest{
		SchemaVersion: 1,
		Workspace:     "supadrive-dev",
		Publisher:     "device-a",
		PublishedAt:   "2026-06-08T00:00:00Z",
		Files: []ManifestFile{{
			Path:             "/clip.mov",
			LogicalSizeBytes: 12,
			Type:             "video/quicktime",
			Bucket:           "bucket",
			Region:           "us-east-2",
			Key:              "clip.mov",
		}},
	}
	store.putJSON(t, "bucket", "control.json", "etag-a", manifest)

	unchanged, err := reader.Read(ctx, ControlManifestReadRequest{Bucket: "bucket", Key: "control.json", LastETag: "etag-a"})
	if err != nil {
		t.Fatal(err)
	}
	if unchanged.Status != ControlManifestNoChange {
		t.Fatalf("unchanged status = %s, want %s", unchanged.Status, ControlManifestNoChange)
	}
	if store.getCount != 0 {
		t.Fatalf("GetObject calls after no-change = %d, want 0", store.getCount)
	}

	updated, err := reader.Read(ctx, ControlManifestReadRequest{Bucket: "bucket", Key: "control.json", LastETag: "old"})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Status != ControlManifestUpdated || updated.ETag != "etag-a" {
		t.Fatalf("updated result = %#v", updated)
	}
	if updated.Manifest.Publisher != "device-a" || len(updated.Manifest.Files) != 1 {
		t.Fatalf("manifest = %#v", updated.Manifest)
	}
	if updated.ContentBytes == 0 {
		t.Fatal("expected content byte count")
	}
}

func TestWriteManifestPreservesMutationIdentity(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "WriteManifest.local.json")
	parentItemID := "folder-1"
	itemID := "file-1"
	written := WrittenFile{
		Operation:        WriteOperationReplace,
		ItemID:           itemID,
		ParentItemID:     &parentItemID,
		BaseRevision:     12,
		BaseVersion:      4,
		IdempotencyKey:   "write-device-a-123",
		Path:             "/Documents/report.pdf",
		StagedPath:       filepath.Join(dir, "report.pdf"),
		LogicalSizeBytes: 42,
		ModifiedTime:     "2026-08-13T12:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "application/pdf",
	}

	if err := RewriteWriteManifest(path, []WrittenFile{written}); err != nil {
		t.Fatal(err)
	}
	manifest, err := ReadWriteManifest(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 1 {
		t.Fatalf("write manifest = %#v, want %#v", manifest.Files, written)
	}
	got := manifest.Files[0]
	if got.Operation != written.Operation || got.ItemID != written.ItemID || got.ParentItemID == nil || *got.ParentItemID != parentItemID ||
		got.BaseRevision != written.BaseRevision || got.BaseVersion != written.BaseVersion || got.IdempotencyKey != written.IdempotencyKey {
		t.Fatalf("write mutation identity = %#v, want %#v", got, written)
	}
}

func TestNormalizeWrittenFileMutationResolvesDeleteFromNamespace(t *testing.T) {
	written := WrittenFile{
		Operation: WriteOperationDelete,
		Path:      "/Documents/report.pdf",
	}
	namespace := Namespace{
		Revision: 9,
		Files:    []File{{FileID: "file-1", Version: 3, Path: "/Documents/report.pdf"}},
	}

	got, err := NormalizeWrittenFileMutation(namespace, "device-a", written)
	if err != nil {
		t.Fatal(err)
	}
	if got.Operation != WriteOperationDelete || got.ItemID != "file-1" || got.BaseRevision != 9 || got.BaseVersion != 3 || got.IdempotencyKey == "" {
		t.Fatalf("normalized delete = %#v", got)
	}
}

func TestStagedWritePublisherDeletesAuthoritativeItem(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := WriteNamespace(namespacePath, Namespace{
		SchemaVersion: 1,
		Workspace:     "supadrive-dev",
		Revision:      8,
		Files:         []File{{FileID: "file-1", Version: 3, Path: "/Documents/report.pdf"}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Operation:      WriteOperationDelete,
		ItemID:         "file-1",
		BaseRevision:   8,
		BaseVersion:    3,
		IdempotencyKey: "delete-1",
		Path:           "/Documents/report.pdf",
	}}); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{deleted: filemutation.DeletedMutation{
		Status: "committed", ItemID: "file-1", Revision: 9,
	}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-a", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 {
		t.Fatalf("summary = %#v", summary)
	}
	if len(mutations.deletes) != 1 || mutations.deletes[0].ItemID != "file-1" || mutations.deletes[0].BaseVersion != 3 {
		t.Fatalf("deletes = %#v", mutations.deletes)
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	if namespace.Revision != 9 || len(namespace.Files) != 0 {
		t.Fatalf("namespace = %#v", namespace)
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 0 {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
}

func TestNormalizeWrittenFileMutationCapturesExistingServerVersion(t *testing.T) {
	written := WrittenFile{
		Path: "/Documents/report.pdf", StagedPath: "/staging/report.pdf",
		LogicalSizeBytes: 42, ModifiedTime: "2026-08-13T12:00:00Z",
	}
	namespace := Namespace{
		Revision: 9,
		Files:    []File{{FileID: "file-1", Version: 3, Path: "/Documents/report.pdf"}},
	}

	got, err := NormalizeWrittenFileMutation(namespace, "device-a", written)
	if err != nil {
		t.Fatal(err)
	}
	if got.Operation != WriteOperationReplace || got.ItemID != "file-1" || got.BaseRevision != 9 || got.BaseVersion != 3 || got.IdempotencyKey == "" {
		t.Fatalf("normalized write = %#v", got)
	}
	again, err := NormalizeWrittenFileMutation(namespace, "device-a", written)
	if err != nil {
		t.Fatal(err)
	}
	if got.IdempotencyKey != again.IdempotencyKey {
		t.Fatalf("idempotency keys changed across retry: %q != %q", got.IdempotencyKey, again.IdempotencyKey)
	}
}

func TestStagedWritePublisherPublishPendingCompletesAndArchives(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mov")
	if err := os.WriteFile(stagedPath, []byte("abcdef"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path:             "/clip.mov",
		StagedPath:       stagedPath,
		LogicalSizeBytes: 6,
		ModifiedTime:     "2026-06-08T00:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "video/quicktime",
	}}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	publisher := StagedWritePublisher{Store: store}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket:            "bucket",
		Region:            "us-east-2",
		ControlKey:        "control.json",
		DeviceID:          "device-a",
		NamespacePath:     namespacePath,
		WriteManifestPath: writeManifestPath,
		ObjectPrefix:      "_supadrive/objects",
		ChunkSize:         3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 || summary.ObjectPut != 2 || summary.UploadedBytes != 6 {
		t.Fatalf("summary = %#v", summary)
	}
	if len(summary.PublishedPaths) != 1 || summary.PublishedPaths[0] != "/clip.mov" {
		t.Fatalf("published paths = %#v", summary.PublishedPaths)
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	file, ok := NamespaceFileByPath(namespace, "/clip.mov")
	if !ok {
		t.Fatal("published file missing from namespace")
	}
	if file.UploadStatus != "complete" || len(file.Chunks) != 2 {
		t.Fatalf("published file = %#v", file)
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 0 {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
	archiveEntries, err := os.ReadDir(filepath.Join(dir, "PublishedWrites"))
	if err != nil {
		t.Fatal(err)
	}
	if len(archiveEntries) != 1 {
		t.Fatalf("archive entries = %d, want 1", len(archiveEntries))
	}
}

func TestStagedWritePublisherUsesAuthoritativeMutationWithoutControlPut(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "report.pdf")
	if err := os.WriteFile(stagedPath, []byte("payload"), 0o600); err != nil {
		t.Fatal(err)
	}
	parentItemID := "folder-1"
	if err := WriteNamespace(namespacePath, Namespace{
		SchemaVersion: 1,
		Workspace:     "supadrive-dev",
		Revision:      7,
		Directories: []ManifestDirectory{{
			ItemID: "folder-1", Version: 2, Path: "/Documents",
		}},
		Files: []File{},
	}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Operation:        WriteOperationCreate,
		ParentItemID:     &parentItemID,
		BaseRevision:     7,
		IdempotencyKey:   "write-1",
		Path:             "/Documents/report.pdf",
		StagedPath:       stagedPath,
		LogicalSizeBytes: 7,
		ModifiedTime:     "2026-08-13T12:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "application/pdf",
	}}); err != nil {
		t.Fatal(err)
	}

	mutations := &fakeFileMutationClient{result: filemutation.CommittedMutation{
		Status:   "committed",
		Revision: 8,
		Item: filemutation.Item{
			ID: "file-1", ParentItemID: &parentItemID, Kind: "file", Name: "report.pdf", Version: 1,
			SizeBytes: 7, ContentType: "application/pdf", ModifiedAt: "2026-08-13T12:00:00Z", ObjectKey: "objects/file-1/v1",
		},
	}}
	store := newFakeObjectStore()
	publisher := StagedWritePublisher{Store: store, Mutations: mutations}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(mutations.requests) != 1 {
		t.Fatalf("mutation requests = %d, want 1", len(mutations.requests))
	}
	request := mutations.requests[0]
	if request.Operation != filemutation.WriteOperationCreate || request.ParentItemID == nil || *request.ParentItemID != parentItemID || request.BaseRevision != 7 || request.IdempotencyKey != "write-1" {
		t.Fatalf("mutation request = %#v", request)
	}
	if len(store.puts) != 0 || summary.ControlPut != 0 || summary.ObjectPut != 1 {
		t.Fatalf("summary = %#v, object puts = %#v", summary, store.puts)
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	file, ok := NamespaceFileByPath(namespace, "/Documents/report.pdf")
	if !ok || namespace.Revision != 8 || file.FileID != "file-1" || file.Version != 1 || file.Key != "objects/file-1/v1" {
		t.Fatalf("namespace = %#v", namespace)
	}
}

func TestStagedWritePublisherAdvancesRevisionAcrossAuthoritativeBatch(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Revision: 7}); err != nil {
		t.Fatal(err)
	}
	writes := []WrittenFile{
		{Path: "/first.txt", StagedPath: filepath.Join(dir, "first.txt"), LogicalSizeBytes: 5, ModifiedTime: "2026-08-13T12:00:00Z", Type: "text/plain"},
		{Path: "/second.txt", StagedPath: filepath.Join(dir, "second.txt"), LogicalSizeBytes: 6, ModifiedTime: "2026-08-13T12:00:01Z", Type: "text/plain"},
	}
	if err := os.WriteFile(writes[0].StagedPath, []byte("first"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(writes[1].StagedPath, []byte("second"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, writes); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{results: []filemutation.CommittedMutation{
		{Status: "committed", Revision: 8, Item: filemutation.Item{ID: "file-1", Version: 1, Name: "first.txt", SizeBytes: 5, ObjectKey: "objects/file-1/v1"}},
		{Status: "committed", Revision: 9, Item: filemutation.Item{ID: "file-2", Version: 1, Name: "second.txt", SizeBytes: 6, ObjectKey: "objects/file-2/v1"}},
	}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations}
	if _, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	}); err != nil {
		t.Fatal(err)
	}
	if len(mutations.requests) != 2 {
		t.Fatalf("mutation requests = %d, want 2", len(mutations.requests))
	}
	if mutations.requests[0].BaseRevision != 7 || mutations.requests[1].BaseRevision != 8 {
		t.Fatalf("base revisions = [%d %d], want [7 8]", mutations.requests[0].BaseRevision, mutations.requests[1].BaseRevision)
	}
	manifest, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 0 {
		t.Fatalf("remaining writes = %#v, want none", manifest.Files)
	}
}

func TestStagedWritePublisherRebasesStaleBaseRevision(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Revision: 159}); err != nil {
		t.Fatal(err)
	}
	stagedPath := filepath.Join(dir, "clip.mov")
	if err := os.WriteFile(stagedPath, []byte("video"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path: "/clip.mov", StagedPath: stagedPath, LogicalSizeBytes: 5, BaseRevision: 158,
		ModifiedTime: "2026-08-29T23:37:00Z", Type: "video/quicktime", Operation: WriteOperationCreate,
	}}); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{results: []filemutation.CommittedMutation{
		{Status: "committed", Revision: 160, Item: filemutation.Item{ID: "file-clip", Version: 1, Name: "clip.mov", SizeBytes: 5, ObjectKey: "objects/clip/v1"}},
	}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations}
	if _, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	}); err != nil {
		t.Fatal(err)
	}
	if len(mutations.requests) != 1 || mutations.requests[0].BaseRevision != 159 {
		t.Fatalf("base revision = %#v, want 159", mutations.requests)
	}
}

func TestStagedWritePublisherRemovesCommittedWriteBeforeLaterConflict(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Revision: 7}); err != nil {
		t.Fatal(err)
	}
	writes := []WrittenFile{
		{Path: "/first.txt", StagedPath: filepath.Join(dir, "first.txt"), LogicalSizeBytes: 5},
		{Path: "/second.txt", StagedPath: filepath.Join(dir, "second.txt"), LogicalSizeBytes: 6},
	}
	for index, contents := range []string{"first", "second"} {
		if err := os.WriteFile(writes[index].StagedPath, []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := RewriteWriteManifest(writeManifestPath, writes); err != nil {
		t.Fatal(err)
	}
	conflict := filemutation.ConflictError{CurrentRevision: 8}
	mutations := &fakeFileMutationClient{
		results: []filemutation.CommittedMutation{{Status: "committed", Revision: 8, Item: filemutation.Item{ID: "file-1", Version: 1, Name: "first.txt", SizeBytes: 5}}},
		errors:  []error{nil, conflict},
	}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations}
	_, err := publisher.PublishPending(context.Background(), StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-a", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	var gotConflict filemutation.ConflictError
	if !errors.As(err, &gotConflict) {
		t.Fatalf("error = %v, want conflict", err)
	}
	manifest, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 1 || manifest.Files[0].Path != "/second.txt" || manifest.Files[0].BaseRevision != 8 {
		t.Fatalf("remaining writes = %#v, want rebased second write only", manifest.Files)
	}
}

func TestStagedWritePublisherPreservesConcurrentReplacementAsConflictCopy(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Revision: 7}); err != nil {
		t.Fatal(err)
	}
	stagedPath := filepath.Join(dir, "edited.mov")
	if err := os.WriteFile(stagedPath, []byte("edited"), 0o600); err != nil {
		t.Fatal(err)
	}
	written := WrittenFile{
		Operation: WriteOperationReplace, ItemID: "file-1", BaseRevision: 7, BaseVersion: 1,
		IdempotencyKey: "edit-1", Path: "/video.mov", StagedPath: stagedPath, LogicalSizeBytes: 6,
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{written}); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{errors: []error{filemutation.ConflictError{CurrentRevision: 9, CurrentVersion: 2}}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations}
	_, err := publisher.PublishPending(context.Background(), StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-b", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	var conflict filemutation.ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("error = %v, want conflict", err)
	}
	manifest, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 1 || manifest.Files[0].Operation != WriteOperationCreate ||
		manifest.Files[0].Path == written.Path || manifest.Files[0].StagedPath != stagedPath ||
		manifest.Files[0].ItemID != "" || manifest.Files[0].BaseRevision != 9 {
		t.Fatalf("conflict copy = %#v", manifest.Files)
	}
}

func TestPublishPriorityRequestUsesAuthenticatedPublisherContract(t *testing.T) {
	publisher := &fakeFileMutationClient{}
	request := PriorityRequest{
		SchemaVersion: 1, RequestID: "request-1", FileID: "file-1", Path: "/movie.mov",
		RequestedOffset: 0, RequestedLength: 1024, RequestingDeviceID: "mac-1", CreatedAt: "2026-08-13T12:00:00Z",
		Chunks: []PriorityRequestedChunk{{Index: 0, Offset: 0, Length: 1024, Key: "objects/file-1/v1.chunk-000000"}},
	}
	if err := PublishPriorityRequest(context.Background(), publisher, "mac-1", "priority-request-1", request); err != nil {
		t.Fatal(err)
	}
	if publisher.priority == nil {
		t.Fatal("priority publication was not sent")
	}
	got := publisher.priority
	if got.DeviceID != "mac-1" || got.IdempotencyKey != "priority-request-1" || got.Request.RequestID != "request-1" {
		t.Fatalf("priority publication = %#v", got)
	}
}

func TestStagedWritePublisherPublishesAllPendingMetadataBeforeChunks(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	firstPath := filepath.Join(dir, "first.pdf")
	secondPath := filepath.Join(dir, "second.pdf")
	if err := os.WriteFile(firstPath, []byte("first"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(secondPath, []byte("second"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{
		{Path: "/first.pdf", StagedPath: firstPath, LogicalSizeBytes: 5, Workspace: "supadrive-dev", Type: "application/pdf"},
		{Path: "/second.pdf", StagedPath: secondPath, LogicalSizeBytes: 6, Workspace: "supadrive-dev", Type: "application/pdf"},
	}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	_, err := (StagedWritePublisher{Store: store}).PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(store.puts) == 0 || store.puts[0].key != "control.json" {
		t.Fatalf("first object put = %#v, want control metadata", store.puts)
	}
	var firstManifest RemoteManifest
	if err := json.Unmarshal(store.puts[0].body, &firstManifest); err != nil {
		t.Fatal(err)
	}
	if len(firstManifest.Files) != 2 {
		t.Fatalf("first control manifest files = %#v, want both pending files", firstManifest.Files)
	}
	for _, file := range firstManifest.Files {
		if file.UploadStatus != "uploading" || len(file.Chunks) != 0 {
			t.Fatalf("initial file metadata = %#v, want uploading with no chunks", file)
		}
	}
}

func TestStagedWritePublisherPublishesChunkSizeBeforeChunks(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mov")
	if err := os.WriteFile(stagedPath, []byte("abcdef"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path: "/clip.mov", StagedPath: stagedPath, LogicalSizeBytes: 6,
		Workspace: "supadrive-dev", Type: "video/quicktime",
	}}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	if _, err := (StagedWritePublisher{Store: store}).PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 3,
	}); err != nil {
		t.Fatal(err)
	}
	if len(store.puts) == 0 || store.puts[0].key != "control.json" {
		t.Fatalf("first object put = %#v, want control metadata", store.puts)
	}
	var firstManifest RemoteManifest
	if err := json.Unmarshal(store.puts[0].body, &firstManifest); err != nil {
		t.Fatal(err)
	}
	if len(firstManifest.Files) != 1 {
		t.Fatalf("first control manifest files = %#v, want the pending file", firstManifest.Files)
	}
	if firstManifest.Files[0].ChunkSizeBytes != 3 || len(firstManifest.Files[0].Chunks) != 0 {
		t.Fatalf("initial manifest file = %#v, want chunkSizeBytes 3 with no chunks", firstManifest.Files[0])
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	file, ok := NamespaceFileByPath(namespace, "/clip.mov")
	if !ok {
		t.Fatal("published file missing from namespace")
	}
	if file.ChunkSizeBytes != 3 {
		t.Fatalf("namespace file chunkSizeBytes = %d, want 3", file.ChunkSizeBytes)
	}
}

func TestStagedWritePublisherKeepsPartialUploadPending(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mov")
	if err := os.WriteFile(stagedPath, []byte("abc"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	pending := WrittenFile{
		Path:             "/clip.mov",
		StagedPath:       stagedPath,
		LogicalSizeBytes: 6,
		ModifiedTime:     "2026-06-08T00:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "video/quicktime",
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{pending}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	publisher := StagedWritePublisher{Store: store}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket:            "bucket",
		Region:            "us-east-2",
		ControlKey:        "control.json",
		DeviceID:          "device-a",
		NamespacePath:     namespacePath,
		WriteManifestPath: writeManifestPath,
		ObjectPrefix:      "_supadrive/objects",
		ChunkSize:         3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 || summary.ObjectPut != 1 || summary.UploadedBytes != 3 {
		t.Fatalf("summary = %#v", summary)
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	file, ok := NamespaceFileByPath(namespace, "/clip.mov")
	if !ok {
		t.Fatal("partial file missing from namespace")
	}
	if file.UploadStatus != "uploading" || len(file.Chunks) != 1 {
		t.Fatalf("partial file = %#v", file)
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 1 || remaining.Files[0].Path != pending.Path {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
	if _, err := os.Stat(filepath.Join(dir, "PublishedWrites")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("PublishedWrites stat err = %v, want not-exist", err)
	}
}

func TestIsLocalVolumeMetaPathIncludesFinderDesktopServices(t *testing.T) {
	if !IsLocalVolumeMetaPath("/.DS_Store") || !IsLocalVolumeMetaPath("/docs/.DS_Store") {
		t.Fatal("expected .DS_Store to be local volume meta")
	}
	if !IsVolumeIconPath("/.VolumeIcon.icns") || !IsAppleDoublePath("/._clip.mov") {
		t.Fatal("expected volume icon and AppleDouble to stay local volume meta")
	}
	if IsLocalVolumeMetaPath("/notes.txt") {
		t.Fatal("did not expect a normal file to be local volume meta")
	}
}

func TestStagedWritePublisherSkipsAppleDoubleWrites(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path:       "/._clip.mov",
		StagedPath: filepath.Join(dir, "._clip.mov"),
		Type:       "application/octet-stream",
	}}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	summary, err := (StagedWritePublisher{Store: store}).PublishPending(ctx, StagedWritePublishRequest{
		Bucket:            "bucket",
		ControlKey:        "control.json",
		DeviceID:          "device-a",
		WriteManifestPath: writeManifestPath,
		ChunkSize:         3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.SidecarsSkipped != 1 || summary.FilesPublished != 0 || len(store.puts) != 0 {
		t.Fatalf("summary = %#v puts=%d", summary, len(store.puts))
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 0 {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
}

func TestNextUploadIndexMatchesRelativeAndAbsolutePaths(t *testing.T) {
	ctx := context.Background()
	store := newFakeObjectStore()
	store.putJSON(t, "bucket", "priority.json", "priority-etag", PriorityManifest{
		SchemaVersion: 1,
		Publisher:     "device-b",
		PublishedAt:   "2026-06-08T00:00:00Z",
		Requests: []PriorityRequest{{
			RequestID:          "request-a",
			Path:               "clip.mov",
			RequestedOffset:    6,
			RequestedLength:    3,
			RequestingDeviceID: "device-b",
			CreatedAt:          "2026-06-08T00:00:00Z",
			Chunks: []PriorityRequestedChunk{{
				Index:  2,
				Offset: 6,
				Length: 3,
			}},
		}},
	})
	publisher := StagedWritePublisher{Store: store}
	index, requestID, err := publisher.NextUploadIndex(ctx, "bucket", "priority.json", "/clip.mov", 3, map[int]bool{}, map[string]bool{})
	if err != nil {
		t.Fatal(err)
	}
	if index != 2 || requestID != "request-a" {
		t.Fatalf("NextUploadIndex() index=%d requestID=%s, want 2 request-a", index, requestID)
	}
}

func TestStagedWritePublisherHonorsPriorityChunkOrdering(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mov")
	if err := os.WriteFile(stagedPath, []byte("abcdef"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path:             "/clip.mov",
		StagedPath:       stagedPath,
		LogicalSizeBytes: 6,
		ModifiedTime:     "2026-06-08T00:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "video/quicktime",
	}}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	store.putJSON(t, "bucket", "priority.json", "priority-etag", PriorityManifest{
		SchemaVersion: 1,
		Publisher:     "device-b",
		PublishedAt:   "2026-06-08T00:00:00Z",
		Requests: []PriorityRequest{{
			RequestID:          "request-a",
			Path:               "/clip.mov",
			RequestedOffset:    3,
			RequestedLength:    3,
			RequestingDeviceID: "device-b",
			CreatedAt:          "2026-06-08T00:00:00Z",
			Chunks: []PriorityRequestedChunk{{
				Index:  1,
				Offset: 3,
				Length: 3,
			}},
		}},
	})

	var logs strings.Builder
	publisher := StagedWritePublisher{
		Store: store,
		Logf: func(format string, args ...any) {
			logs.WriteString(formatString(format, args...))
		},
	}
	_, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket:            "bucket",
		Region:            "us-east-2",
		ControlKey:        "control.json",
		PriorityKey:       "priority.json",
		DeviceID:          "device-a",
		NamespacePath:     namespacePath,
		WriteManifestPath: writeManifestPath,
		ObjectPrefix:      "_supadrive/objects",
		ChunkSize:         3,
	})
	if err != nil {
		t.Fatal(err)
	}

	var chunkKeys []string
	for _, put := range store.puts {
		if strings.HasSuffix(put.key, ".chunk-000000") || strings.HasSuffix(put.key, ".chunk-000001") {
			chunkKeys = append(chunkKeys, put.key)
		}
	}
	if len(chunkKeys) != 2 {
		t.Fatalf("chunk puts = %#v", chunkKeys)
	}
	if !strings.HasSuffix(chunkKeys[0], ".chunk-000001") || !strings.HasSuffix(chunkKeys[1], ".chunk-000000") {
		t.Fatalf("chunk order = %#v", chunkKeys)
	}
	if !strings.Contains(logs.String(), "priorityObserved requestID=request-a") {
		t.Fatalf("priorityObserved missing from logs: %s", logs.String())
	}
	if !strings.Contains(logs.String(), "writeAutoPriorityUpload requestID=request-a") {
		t.Fatalf("writeAutoPriorityUpload missing from logs: %s", logs.String())
	}
}

func TestStagedWritePublisherPrioritizesEveryRequestedChunk(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mov")
	if err := os.WriteFile(stagedPath, []byte("abcdefghi"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path:             "/clip.mov",
		StagedPath:       stagedPath,
		LogicalSizeBytes: 9,
		Workspace:        "supadrive-dev",
		Type:             "video/quicktime",
	}}); err != nil {
		t.Fatal(err)
	}

	store := newFakeObjectStore()
	store.putJSON(t, "bucket", "priority.json", "priority-etag", PriorityManifest{
		SchemaVersion: 1,
		Publisher:     "device-b",
		PublishedAt:   "2026-06-08T00:00:00Z",
		Requests: []PriorityRequest{{
			RequestID:          "request-a",
			Path:               "/clip.mov",
			RequestedOffset:    3,
			RequestedLength:    6,
			RequestingDeviceID: "device-b",
			CreatedAt:          "2026-06-08T00:00:00Z",
			Chunks: []PriorityRequestedChunk{
				{Index: 1, Offset: 3, Length: 3},
				{Index: 2, Offset: 6, Length: 3},
			},
		}},
	})

	if _, err := (StagedWritePublisher{Store: store}).PublishPending(ctx, StagedWritePublishRequest{
		Bucket:            "bucket",
		Region:            "us-east-2",
		ControlKey:        "control.json",
		PriorityKey:       "priority.json",
		DeviceID:          "device-a",
		NamespacePath:     namespacePath,
		WriteManifestPath: writeManifestPath,
		ObjectPrefix:      "_supadrive/objects",
		ChunkSize:         3,
	}); err != nil {
		t.Fatal(err)
	}

	var chunkOrder []string
	for _, put := range store.puts {
		if index := strings.LastIndex(put.key, ".chunk-"); index >= 0 {
			chunkOrder = append(chunkOrder, put.key[index+len(".chunk-"):])
		}
	}
	want := []string{"000001", "000002", "000000"}
	if len(chunkOrder) != len(want) {
		t.Fatalf("chunk puts = %#v, want %#v", chunkOrder, want)
	}
	for i := range want {
		if chunkOrder[i] != want[i] {
			t.Fatalf("chunk order = %#v, want %#v", chunkOrder, want)
		}
	}
}

func writeProgressiveFixture(t *testing.T, dir, contents string, logicalSize int64) (namespacePath, writeManifestPath string) {
	t.Helper()
	namespacePath = filepath.Join(dir, "Namespace.local.json")
	writeManifestPath = filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "movie.mp4")
	if err := os.WriteFile(stagedPath, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Revision: 7, Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Operation:        WriteOperationCreate,
		BaseRevision:     7,
		IdempotencyKey:   "write-1",
		Path:             "/movie.mp4",
		StagedPath:       stagedPath,
		LogicalSizeBytes: logicalSize,
		ModifiedTime:     "2026-08-15T12:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "video/mp4",
	}}); err != nil {
		t.Fatal(err)
	}
	return namespacePath, writeManifestPath
}

func TestStagedWritePublisherUsesProgressiveContractForMultiChunkFiles(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath, writeManifestPath := writeProgressiveFixture(t, dir, "abcdef", 6)

	store := newFakeObjectStore()
	mutations := &fakeFileMutationClient{}
	progressive := &fakeProgressiveClient{}
	var logs strings.Builder
	publisher := StagedWritePublisher{
		Store: store, Mutations: mutations, Progressive: progressive,
		Logf: func(format string, args ...any) { logs.WriteString(formatString(format, args...)) },
	}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(mutations.requests) != 0 {
		t.Fatalf("complete-upload mutations = %#v, want none", mutations.requests)
	}
	if len(progressive.prepareCalls) != 1 {
		t.Fatalf("prepare calls = %d, want 1", len(progressive.prepareCalls))
	}
	prepare := progressive.prepareCalls[0]
	if prepare.Operation != filemutation.WriteOperationCreate || prepare.SizeBytes != 6 || prepare.ChunkSizeBytes != 4 ||
		prepare.IdempotencyKey != "write-1" || prepare.BaseRevision != 7 || prepare.Name != "movie.mp4" {
		t.Fatalf("prepare request = %#v", prepare)
	}
	if string(progressive.uploadedChunks[0]) != "abcd" || string(progressive.uploadedChunks[1]) != "ef" {
		t.Fatalf("uploaded chunks = %#v", progressive.uploadedChunks)
	}
	wantCompleteKeys := []string{"write-1-chunk-000000", "write-1-chunk-000001"}
	gotCompleteKeys := append([]string(nil), progressive.completeKeys...)
	sort.Strings(gotCompleteKeys)
	if !reflect.DeepEqual(gotCompleteKeys, wantCompleteKeys) {
		t.Fatalf("chunk completion keys = %#v, want %#v", progressive.completeKeys, wantCompleteKeys)
	}
	if progressive.finalizeKey != "write-1-finalize" {
		t.Fatalf("finalize key = %q", progressive.finalizeKey)
	}
	if summary.FilesPublished != 1 || summary.ObjectPut != 2 || summary.UploadedBytes != 6 || summary.ControlPut != 0 {
		t.Fatalf("summary = %#v", summary)
	}
	if len(store.puts) != 0 {
		t.Fatalf("direct object puts = %#v, want none (server owns publication)", store.puts)
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	file, ok := NamespaceFileByPath(namespace, "/movie.mp4")
	if !ok {
		t.Fatal("published file missing from namespace")
	}
	if file.FileID != "file-1" || file.UploadStatus != "complete" || file.ChunkSizeBytes != 4 || len(file.Chunks) != 2 {
		t.Fatalf("namespace file = %#v", file)
	}
	if namespace.Revision != progressive.revision {
		t.Fatalf("namespace revision = %d, want %d", namespace.Revision, progressive.revision)
	}
	for _, wanted := range []string{"progressivePrepare path=", "progressiveChunkUploaded path=", "progressiveFinalize path="} {
		if !strings.Contains(logs.String(), wanted) {
			t.Fatalf("logs missing %q: %s", wanted, logs.String())
		}
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 0 {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
}

func TestStagedWritePublisherKeepsCompleteUploadForSingleChunkFiles(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath, writeManifestPath := writeProgressiveFixture(t, dir, "abc", 3)

	mutations := &fakeFileMutationClient{result: filemutation.CommittedMutation{
		Status: "committed", Revision: 8,
		Item: filemutation.Item{ID: "file-1", Kind: "file", Name: "movie.mp4", Version: 1, SizeBytes: 3, ObjectKey: "objects/file-1/v1"},
	}}
	progressive := &fakeProgressiveClient{}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations, Progressive: progressive}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(progressive.prepareCalls) != 0 {
		t.Fatalf("progressive prepares = %#v, want none for a single-chunk file", progressive.prepareCalls)
	}
	if len(mutations.requests) != 1 || summary.FilesPublished != 1 {
		t.Fatalf("complete-upload requests = %d summary = %#v", len(mutations.requests), summary)
	}
}

func TestStagedWritePublisherResumesProgressiveUploadFromServerChunks(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath, writeManifestPath := writeProgressiveFixture(t, dir, "abcdef", 6)

	progressive := &fakeProgressiveClient{initialChunks: []filemutation.ItemChunk{{
		Index: 0, Offset: 0, Length: 4, Key: "objects/uploads/upload-1/movie.mp4.chunk-000000", Status: "available",
	}}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: &fakeFileMutationClient{}, Progressive: progressive}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(progressive.grantIndexes) != 1 || progressive.grantIndexes[0] != 1 {
		t.Fatalf("granted chunks = %#v, want only the missing chunk 1", progressive.grantIndexes)
	}
	if summary.UploadedBytes != 2 || summary.ObjectPut != 1 || summary.FilesPublished != 1 {
		t.Fatalf("summary = %#v", summary)
	}
}

func TestStagedWritePublisherAdoptsAlreadyFinalizedProgressiveUpload(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath, writeManifestPath := writeProgressiveFixture(t, dir, "abcdef", 6)

	progressive := &fakeProgressiveClient{alreadyCommitted: true}
	progressive.item = filemutation.Item{
		ID: "file-1", Kind: "file", Name: "movie.mp4", Version: 1, SizeBytes: 6,
		ObjectKey: "objects/uploads/upload-1/movie.mp4", UploadStatus: "complete", ChunkSizeBytes: 4,
		Chunks: []filemutation.ItemChunk{
			{Index: 0, Offset: 0, Length: 4, Key: "objects/uploads/upload-1/movie.mp4.chunk-000000", Status: "available"},
			{Index: 1, Offset: 4, Length: 2, Key: "objects/uploads/upload-1/movie.mp4.chunk-000001", Status: "available"},
		},
	}
	progressive.revision = 11
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: &fakeFileMutationClient{}, Progressive: progressive}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", DeviceID: "device-a",
		NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 || summary.ObjectPut != 0 || len(progressive.grantIndexes) != 0 {
		t.Fatalf("summary = %#v grants = %#v", summary, progressive.grantIndexes)
	}
	namespace, err := ReadNamespace(namespacePath)
	if err != nil {
		t.Fatal(err)
	}
	file, ok := NamespaceFileByPath(namespace, "/movie.mp4")
	if !ok || file.UploadStatus != "complete" || len(file.Chunks) != 2 || namespace.Revision != 11 {
		t.Fatalf("namespace = %#v file = %#v", namespace, file)
	}
}

func TestStagedWritePublisherHonorsPriorityOrderingForProgressiveUploads(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath, writeManifestPath := writeProgressiveFixture(t, dir, "abcdefgh", 8)

	store := newFakeObjectStore()
	store.putJSON(t, "bucket", "priority.json", "priority-etag", PriorityManifest{
		SchemaVersion: 1,
		Publisher:     "device-b",
		PublishedAt:   "2026-08-15T12:00:00Z",
		Requests: []PriorityRequest{{
			RequestID:          "request-a",
			Path:               "/movie.mp4",
			RequestedOffset:    4,
			RequestedLength:    4,
			RequestingDeviceID: "device-b",
			CreatedAt:          "2026-08-15T12:00:00Z",
			Chunks:             []PriorityRequestedChunk{{Index: 1, Offset: 4, Length: 4}},
		}},
	})
	progressive := &fakeProgressiveClient{}
	var logs strings.Builder
	publisher := StagedWritePublisher{
		Store: store, Mutations: &fakeFileMutationClient{}, Progressive: progressive,
		Logf: func(format string, args ...any) { logs.WriteString(formatString(format, args...)) },
	}
	if _, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", Region: "us-east-2", ControlKey: "control.json", PriorityKey: "priority.json",
		DeviceID: "device-a", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
		ObjectPrefix: "_supadrive/objects", ChunkSize: 4,
	}); err != nil {
		t.Fatal(err)
	}
	if len(progressive.grantIndexes) != 2 {
		t.Fatalf("granted chunks = %#v, want both chunks", progressive.grantIndexes)
	}
	first := strings.Index(logs.String(), `progressiveChunkDispatched path="/movie.mp4" index=1 `)
	second := strings.Index(logs.String(), `progressiveChunkDispatched path="/movie.mp4" index=0 `)
	if first < 0 || second < 0 || first > second {
		t.Fatalf("dispatch order wrong, want prioritized chunk 1 first: %s", logs.String())
	}
}

func TestStagedWritePublisherWaitsForCopyToSettle(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mp4")
	if err := os.WriteFile(stagedPath, []byte("payload"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path: "/clip.mp4", StagedPath: stagedPath, LogicalSizeBytes: 7, Type: "video/mp4",
	}}); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{result: filemutation.CommittedMutation{
		Status: "committed", Revision: 1, Item: filemutation.Item{ID: "file-1", Kind: "file", Name: "clip.mp4", Version: 1, SizeBytes: 7},
	}}
	now := time.Now()
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations, Settle: time.Second, Now: func() time.Time { return now }}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-a", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 0 || len(mutations.requests) != 0 {
		t.Fatalf("published a file still being copied: %#v requests=%d", summary, len(mutations.requests))
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 1 {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
}

func TestStagedWritePublisherUploadsStagedBytesNotStaleLogicalSize(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mp4")
	contents := bytesOfLength(100)
	if err := os.WriteFile(stagedPath, contents, 0o600); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-3 * time.Second)
	if err := os.Chtimes(stagedPath, past, past); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{
		SchemaVersion: 1, Workspace: "supadrive-dev",
		Files: []File{{FileID: "file-1", Version: 1, Path: "/clip.mp4", LogicalSizeBytes: 51}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Operation: WriteOperationCreate, IdempotencyKey: "write-stale", Path: "/clip.mp4",
		StagedPath: stagedPath, LogicalSizeBytes: 51, Type: "video/mp4",
	}}); err != nil {
		t.Fatal(err)
	}
	mutations := &fakeFileMutationClient{result: filemutation.CommittedMutation{
		Status: "committed", Revision: 2,
		Item: filemutation.Item{ID: "file-1", Kind: "file", Name: "clip.mp4", Version: 2, SizeBytes: 100, ObjectKey: "objects/file-1/v2"},
	}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations, Settle: time.Second}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-a", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 || len(mutations.requests) != 1 {
		t.Fatalf("summary = %#v requests=%d", summary, len(mutations.requests))
	}
	request := mutations.requests[0]
	if request.SizeBytes != 100 || request.IdempotencyKey == "write-stale" || request.Operation != filemutation.WriteOperationReplace {
		t.Fatalf("mutation request = %#v, want 100-byte replace with a new idempotency key", request)
	}
}

func TestOverlayPendingStagedSizesDoesNotShrinkLocalCopy(t *testing.T) {
	dir := t.TempDir()
	stagedPath := filepath.Join(dir, "clip.mp4")
	if err := os.WriteFile(stagedPath, bytesOfLength(100), 0o600); err != nil {
		t.Fatal(err)
	}
	namespace := Namespace{
		SchemaVersion: 1,
		Files:         []File{{Path: "/clip.mp4", LogicalSizeBytes: 51, UploadStatus: "complete"}},
	}
	OverlayPendingStagedSizes(&namespace, []WrittenFile{{
		Path: "/clip.mp4", StagedPath: stagedPath, LogicalSizeBytes: 51,
	}})
	file, ok := NamespaceFileByPath(namespace, "/clip.mp4")
	if !ok || file.LogicalSizeBytes != 100 || file.UploadStatus != "uploading" {
		t.Fatalf("namespace file = %#v", file)
	}
}

func TestStagedWritePublisherKeepsGrowingFilePending(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	stagedPath := filepath.Join(dir, "clip.mp4")
	if err := os.WriteFile(stagedPath, bytesOfLength(51), 0o600); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-3 * time.Second)
	if err := os.Chtimes(stagedPath, past, past); err != nil {
		t.Fatal(err)
	}
	if err := WriteNamespace(namespacePath, Namespace{SchemaVersion: 1, Workspace: "supadrive-dev", Files: []File{}}); err != nil {
		t.Fatal(err)
	}
	if err := RewriteWriteManifest(writeManifestPath, []WrittenFile{{
		Path: "/clip.mp4", StagedPath: stagedPath, LogicalSizeBytes: 51, Type: "video/mp4",
	}}); err != nil {
		t.Fatal(err)
	}
	mutations := &growingFileMutationClient{path: stagedPath, result: filemutation.CommittedMutation{
		Status: "committed", Revision: 1, Item: filemutation.Item{ID: "file-1", Kind: "file", Name: "clip.mp4", Version: 1, SizeBytes: 51},
	}}
	publisher := StagedWritePublisher{Store: newFakeObjectStore(), Mutations: mutations, Settle: time.Second}
	summary, err := publisher.PublishPending(ctx, StagedWritePublishRequest{
		Bucket: "bucket", DeviceID: "device-a", NamespacePath: namespacePath, WriteManifestPath: writeManifestPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	if summary.FilesPublished != 1 {
		t.Fatalf("summary = %#v, want the first publish kept pending", summary)
	}
	remaining, err := ReadWriteManifest(writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(remaining.Files) != 1 {
		t.Fatalf("remaining writes = %#v", remaining.Files)
	}
}

type growingFileMutationClient struct {
	path   string
	result filemutation.CommittedMutation
}

func (client *growingFileMutationClient) CommitFile(_ context.Context, request filemutation.FileUploadRequest) (filemutation.CommittedMutation, error) {
	_, _ = io.ReadAll(request.Contents)
	if err := os.WriteFile(client.path, bytesOfLength(100), 0o600); err != nil {
		return filemutation.CommittedMutation{}, err
	}
	return client.result, nil
}

func (client *growingFileMutationClient) DeleteItem(context.Context, filemutation.DeleteItemRequest) (filemutation.DeletedMutation, error) {
	return filemutation.DeletedMutation{}, errors.New("unexpected delete")
}

func bytesOfLength(n int) []byte {
	body := make([]byte, n)
	for i := range body {
		body[i] = byte(i)
	}
	return body
}

func formatString(format string, args ...any) string {
	return fmt.Sprintf(format, args...)
}
