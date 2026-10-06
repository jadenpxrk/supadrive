package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"supadrive/internal/filemutation"
	"supadrive/internal/storagegrant"
	"supadrive/internal/syncworker"
)

type recordingPriorityPublisher struct {
	requests []filemutation.PriorityRequestPublication
}

type blockingRevisionSubscriber struct {
	after  chan int64
	events chan filemutation.RevisionEvent
}

func (subscriber *blockingRevisionSubscriber) SubscribeRevisions(ctx context.Context, after int64, onRevision func(filemutation.RevisionEvent)) error {
	subscriber.after <- after
	select {
	case event := <-subscriber.events:
		onRevision(event)
		<-ctx.Done()
		return ctx.Err()
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestRevisionSubscriptionWakesWatcherForNewerRevision(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	subscriber := &blockingRevisionSubscriber{after: make(chan int64, 1), events: make(chan filemutation.RevisionEvent, 1)}
	var lastApplied atomic.Int64
	lastApplied.Store(7)
	wake := make(chan struct{}, 1)
	go subscribeToRevisionWakeups(ctx, subscriber, &lastApplied, wake)

	select {
	case after := <-subscriber.after:
		if after != 7 {
			t.Fatalf("subscription after = %d, want 7", after)
		}
	case <-time.After(time.Second):
		t.Fatal("revision subscription did not start")
	}
	subscriber.events <- filemutation.RevisionEvent{FileSpaceID: "space-1", Revision: 8}
	select {
	case <-wake:
	case <-time.After(time.Second):
		t.Fatal("newer revision did not wake watcher")
	}
}

func (publisher *recordingPriorityPublisher) PublishPriorityRequest(_ context.Context, deviceID, idempotencyKey string, request filemutation.PriorityRequest) (filemutation.PriorityRequestResponse, error) {
	publisher.requests = append(publisher.requests, filemutation.PriorityRequestPublication{DeviceID: deviceID, IdempotencyKey: idempotencyKey, Request: request})
	return filemutation.PriorityRequestResponse{Status: "accepted", IdempotencyKey: idempotencyKey, RequestID: request.RequestID}, nil
}

type rejectingPriorityObjectStore struct{}

type recordingReadURLSigner struct {
	keys []string
}

func (signer *recordingReadURLSigner) PresignGetObject(_ context.Context, _, key string, _ time.Duration) (string, error) {
	signer.keys = append(signer.keys, key)
	return "https://example.invalid/" + key, nil
}

func (rejectingPriorityObjectStore) HeadObject(context.Context, string, string) (syncworker.ObjectHead, error) {
	return syncworker.ObjectHead{}, errors.New("unexpected object head")
}

func (rejectingPriorityObjectStore) GetObject(context.Context, string, string) ([]byte, error) {
	return nil, errors.New("unexpected object get")
}

func (rejectingPriorityObjectStore) PutObject(context.Context, string, string, string, []byte) error {
	return errors.New("priority publication must not use object storage")
}

func TestStableFileIDIsStable(t *testing.T) {
	first := stableFileID("/media/fortnite.mp4")
	second := stableFileID("/media/fortnite.mp4")
	if first == "" || first != second {
		t.Fatalf("stableFileID is not stable: %q %q", first, second)
	}
}

func TestHostedPriorityPublicationDoesNotUseStorageGrantUpload(t *testing.T) {
	publisher := &recordingPriorityPublisher{}
	requests := []priorityRequest{{RequestID: "request-1", CreatedAt: "2026-08-13T12:00:00Z"}, {RequestID: "request-2", CreatedAt: "2026-08-13T12:00:01Z"}}
	if err := publishPriorityRequests(context.Background(), rejectingPriorityObjectStore{}, publisher, "bucket", "server-owned-key", "mac-1", requests); err != nil {
		t.Fatal(err)
	}
	if len(publisher.requests) != 2 || publisher.requests[0].IdempotencyKey != "priority-request-1" || publisher.requests[1].IdempotencyKey != "priority-request-2" {
		t.Fatalf("priority requests = %#v", publisher.requests)
	}
}

func TestPublishManifestStripsReadURLs(t *testing.T) {
	namespace := fsNamespace{
		SchemaVersion: 1,
		Workspace:     "supadrive-dev",
		Files: []fsFile{{
			Path:             "/media/fortnite.mp4",
			LogicalSizeBytes: 123,
			ModifiedTime:     "2026-05-17T00:00:00Z",
			Workspace:        "supadrive-dev",
			Source:           "s3://bucket",
			Type:             "video/mp4",
			BackendType:      "presigned-url",
			URL:              "https://example.invalid/secret",
			Bucket:           "bucket",
			Region:           "us-east-2",
			Key:              "fortnite.mp4",
		}},
	}

	manifest := remoteManifest{
		SchemaVersion: 1,
		Workspace:     namespace.Workspace,
		Publisher:     "device-a",
		PublishedAt:   "2026-05-17T00:00:00Z",
	}
	for _, file := range namespace.Files {
		manifest.Files = append(manifest.Files, manifestFile{
			FileID:           stableFileID(file.Path),
			Path:             file.Path,
			LogicalSizeBytes: file.LogicalSizeBytes,
			ModifiedTime:     file.ModifiedTime,
			Workspace:        file.Workspace,
			Source:           file.Source,
			Type:             file.Type,
			Bucket:           file.Bucket,
			Region:           file.Region,
			Key:              file.Key,
			Endpoint:         file.Endpoint,
			Tags:             file.Tags,
		})
	}

	if len(manifest.Files) != 1 {
		t.Fatalf("manifest files = %d, want 1", len(manifest.Files))
	}
	if manifest.Files[0].Key != "fortnite.mp4" {
		t.Fatalf("key = %q", manifest.Files[0].Key)
	}
}

func TestNamespaceListingFromManifestWritesNamesWithoutPresigning(t *testing.T) {
	manifest := remoteManifest{
		Workspace:   "supadrive-dev",
		Revision:    4,
		Directories: []syncworker.ManifestDirectory{{ItemID: "docs", Path: "/Docs", Version: 1}},
		Files: []manifestFile{{
			FileID:           "file-1",
			Path:             "/Docs/from-ios.txt",
			LogicalSizeBytes: 27,
			Workspace:        "supadrive-dev",
			Key:              "objects/file-1/v1",
			UploadStatus:     "complete",
			Chunks: []fsChunk{{
				Index:  0,
				Offset: 0,
				Length: 27,
				Key:    "objects/file-1/v1/chunk-0",
			}},
		}},
	}
	namespace, skipped := namespaceListingFromManifest(manifest, "device-a", "/tmp/cache")
	if skipped != 0 {
		t.Fatalf("skipped = %d, want 0", skipped)
	}
	if namespace.DeviceID != "device-a" || namespace.Revision != 4 || len(namespace.Directories) != 1 {
		t.Fatalf("listing namespace = %#v", namespace)
	}
	if len(namespace.Files) != 1 {
		t.Fatalf("files = %d, want 1", len(namespace.Files))
	}
	file := namespace.Files[0]
	if file.Path != "/Docs/from-ios.txt" || file.LogicalSizeBytes != 27 {
		t.Fatalf("file = %#v", file)
	}
	if file.URL != "" || file.BackendType != "chunked-s3" {
		t.Fatalf("listing should not wait for read URLs: %#v", file)
	}
	if len(file.Chunks) != 1 || file.Chunks[0].URL != "" || file.Chunks[0].Status != "available" {
		t.Fatalf("listing chunks = %#v", file.Chunks)
	}
}

func TestConfirmControlManifestMissingRequiresARetry(t *testing.T) {
	if confirmControlManifestMissing(1) {
		t.Fatal("first missing control HEAD should retry before writing an empty namespace")
	}
	if !confirmControlManifestMissing(2) {
		t.Fatal("second missing control HEAD should confirm an empty filespace")
	}
}

func TestNamespaceFromManifestTreatsCompleteFileWithoutChunksAsDirectObject(t *testing.T) {
	signer := &recordingReadURLSigner{}
	namespace, _, err := namespaceFromManifest(context.Background(), signer, remoteManifest{
		Workspace: "supadrive-dev",
		Files: []manifestFile{{
			FileID:           "file-1",
			Path:             "/from-ios.txt",
			LogicalSizeBytes: 27,
			Workspace:        "supadrive-dev",
			Key:              "objects/file-1/v1",
			UploadStatus:     "complete",
		}},
	}, nil, "bucket", "us-east-2", "", "/tmp/cache", time.Minute, time.Date(2026, 8, 14, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if len(namespace.Files) != 1 {
		t.Fatalf("namespace files = %d, want 1", len(namespace.Files))
	}
	file := namespace.Files[0]
	if file.BackendType != "presigned-url" || file.URL == "" {
		t.Fatalf("file backend = %q URL = %q, want direct presigned object", file.BackendType, file.URL)
	}
	if len(signer.keys) != 1 || signer.keys[0] != "objects/file-1/v1" {
		t.Fatalf("presigned keys = %#v", signer.keys)
	}
}

func TestNamespaceFromManifestReusesUnchangedReadURLs(t *testing.T) {
	now := time.Date(2026, 8, 14, 12, 0, 0, 0, time.UTC)
	previous := fsNamespace{Files: []fsFile{
		{
			FileID:           "direct-file",
			Version:          3,
			Path:             "/direct.txt",
			LogicalSizeBytes: 12,
			Key:              "objects/direct/v3",
			BackendType:      "presigned-url",
			URL:              "https://existing.invalid/direct",
			URLExpiresAt:     now.Add(30 * time.Minute).Format(time.RFC3339Nano),
		},
		{
			FileID:           "chunked-file",
			Version:          2,
			Path:             "/chunked.bin",
			LogicalSizeBytes: 4,
			Key:              "objects/chunked/v2",
			BackendType:      "chunked-s3",
			Chunks: []fsChunk{{
				Index:        0,
				Offset:       0,
				Length:       4,
				Key:          "objects/chunked/v2/chunk-0",
				Status:       "available",
				URL:          "https://existing.invalid/chunk-0",
				URLExpiresAt: now.Add(30 * time.Minute).Format(time.RFC3339Nano),
			}},
		},
	}}
	signer := &recordingReadURLSigner{}
	namespace, _, err := namespaceFromManifest(context.Background(), signer, remoteManifest{
		Workspace:   "supadrive-dev",
		Revision:    9,
		Directories: []syncworker.ManifestDirectory{{ItemID: "new-folder", Path: "/New Folder", Version: 1}},
		Files: []manifestFile{
			{FileID: "direct-file", Version: 3, Path: "/direct.txt", LogicalSizeBytes: 12, Key: "objects/direct/v3", UploadStatus: "complete"},
			{FileID: "chunked-file", Version: 2, Path: "/chunked.bin", LogicalSizeBytes: 4, Key: "objects/chunked/v2", UploadStatus: "complete", Chunks: []fsChunk{{Index: 0, Offset: 0, Length: 4, Key: "objects/chunked/v2/chunk-0", Status: "available"}}},
		},
	}, &previous, "bucket", "us-east-2", "", "/tmp/cache", time.Hour, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(signer.keys) != 0 {
		t.Fatalf("presigned keys = %#v, want unchanged URLs reused", signer.keys)
	}
	if namespace.Files[0].URL != previous.Files[0].URL {
		t.Fatalf("direct URL = %q, want %q", namespace.Files[0].URL, previous.Files[0].URL)
	}
	if namespace.Files[1].Chunks[0].URL != previous.Files[1].Chunks[0].URL {
		t.Fatalf("chunk URL = %q, want %q", namespace.Files[1].Chunks[0].URL, previous.Files[1].Chunks[0].URL)
	}
}

func TestPathJoinS3SkipsEmptyParts(t *testing.T) {
	got := pathJoinS3("/_supadrive/objects/", "", "/workspace/", "device-a", "/file.bin")
	want := "_supadrive/objects/workspace/device-a/file.bin"
	if got != want {
		t.Fatalf("pathJoinS3 = %q, want %q", got, want)
	}
}

func TestDefaultWriteObjectPrefixFollowsControlKey(t *testing.T) {
	got := defaultWriteObjectPrefix("_supadrive/control/workspaces/supadrive-workspace/namespace.json")
	want := "_supadrive/control/workspaces/supadrive-workspace/objects"
	if got != want {
		t.Fatalf("defaultWriteObjectPrefix = %q, want %q", got, want)
	}
}

func TestStagedWriteObjectBaseUsesDeviceAndStablePath(t *testing.T) {
	written := writtenFile{Path: "/Exports/final cut.mov"}
	got := stagedWriteObjectBase("_supadrive/objects/workspace", "device-a", written)
	if !strings.HasPrefix(got, "_supadrive/objects/workspace/device-a/") {
		t.Fatalf("object base = %q, missing workspace/device prefix", got)
	}
	if !strings.HasSuffix(got, "/final cut.mov") {
		t.Fatalf("object base = %q, missing original file name", got)
	}
}

func TestNamespaceFileByPathNormalizesSlashes(t *testing.T) {
	namespace := fsNamespace{
		Files: []fsFile{{
			Path: "/media/upload.mp4",
			Chunks: []fsChunk{{
				Index:  0,
				Offset: 0,
				Length: 1024,
				Status: "available",
			}},
		}},
	}
	file, ok := namespaceFileByPath(namespace, "media/upload.mp4")
	if !ok {
		t.Fatal("expected namespace file to be found")
	}
	if file.Path != "/media/upload.mp4" || len(file.Chunks) != 1 {
		t.Fatalf("namespace file = %#v", file)
	}
}

type fakeReadURLSigner struct{}

func (fakeReadURLSigner) PresignGetObject(_ context.Context, bucket, key string, _ time.Duration) (string, error) {
	return "https://example.invalid/" + bucket + "/" + key, nil
}

func TestNamespaceFromManifestCarriesChunkSizeBeforeAnyChunk(t *testing.T) {
	manifest := remoteManifest{
		SchemaVersion: 1,
		Workspace:     "supadrive-dev",
		Publisher:     "device-a",
		Files: []manifestFile{
			{
				Path:             "/media/upload.mp4",
				LogicalSizeBytes: 5 << 20,
				Key:              "objects/device-a/upload.mp4",
				UploadStatus:     "uploading",
				ChunkSizeBytes:   1 << 20,
			},
			{
				Path:             "/media/legacy.mp4",
				LogicalSizeBytes: 5 << 20,
				Key:              "objects/device-a/legacy.mp4",
				UploadStatus:     "uploading",
			},
		},
	}

	namespace, _, err := namespaceFromManifest(context.Background(), fakeReadURLSigner{}, manifest, nil, "bucket", "us-east-2", "", "", time.Hour, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	uploading, ok := namespaceFileByPath(namespace, "/media/upload.mp4")
	if !ok {
		t.Fatal("uploading file missing from namespace")
	}
	if uploading.BackendType != "chunked-s3" || uploading.ChunkSizeBytes != 1<<20 || len(uploading.Chunks) != 0 {
		t.Fatalf("uploading namespace file = %#v", uploading)
	}
	legacy, ok := namespaceFileByPath(namespace, "/media/legacy.mp4")
	if !ok {
		t.Fatal("legacy file missing from namespace")
	}
	if legacy.ChunkSizeBytes != 0 {
		t.Fatalf("legacy namespace file chunkSizeBytes = %d, want 0", legacy.ChunkSizeBytes)
	}
}

func TestCountUploadedBelowIgnoresChunksOutsideLimit(t *testing.T) {
	uploaded := map[int]bool{
		0: true,
		2: true,
		4: true,
	}
	if got := countUploadedBelow(uploaded, 3); got != 2 {
		t.Fatalf("countUploadedBelow = %d, want 2", got)
	}
	if got := countUploadedBelow(uploaded, 0); got != 0 {
		t.Fatalf("countUploadedBelow limit 0 = %d, want 0", got)
	}
}

func TestRewriteWriteManifestPersistsRemainingFiles(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "WriteManifest.local.json")
	files := []writtenFile{{
		Path:             "/media/upload.mp4",
		StagedPath:       filepath.Join(dir, "upload.mp4"),
		LogicalSizeBytes: 42,
		ModifiedTime:     "2026-06-03T00:00:00Z",
		Workspace:        "supadrive-dev",
		Type:             "video/mp4",
	}}

	if err := rewriteWriteManifest(path, files); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var manifest writeManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	if len(manifest.Files) != 1 || manifest.Files[0].Path != "/media/upload.mp4" {
		t.Fatalf("manifest files = %#v", manifest.Files)
	}
}

func TestWriteManifestWatcherWakesForAtomicReplacement(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("write manifest events use kqueue on macOS")
	}
	directory := t.TempDir()
	path := filepath.Join(directory, "WriteManifest.local.json")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	wake, err := watchWriteManifest(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, []byte(`{"schemaVersion":1,"files":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(temporary, path); err != nil {
		t.Fatal(err)
	}
	select {
	case <-wake:
	case <-time.After(2 * time.Second):
		t.Fatal("write manifest watcher did not wake after atomic replacement")
	}
}

func TestStorageGrantClientTargetForKey(t *testing.T) {
	client := testStorageGrantClient(t, "https://api.supadrive.test", http.DefaultClient)
	tests := []struct {
		name             string
		key              string
		wantTarget       string
		wantRelativePath string
		wantErr          bool
	}{
		{
			name:       "control",
			key:        "/_supadrive/control/team/workspace/namespace.json",
			wantTarget: "control",
		},
		{
			name:       "priority",
			key:        "_supadrive/control/team/workspace/priority.json",
			wantTarget: "priority",
		},
		{
			name:             "object",
			key:              "_supadrive/objects/team/workspace/filespace/device-a/file.mov.chunk-000001",
			wantTarget:       "object",
			wantRelativePath: "device-a/file.mov.chunk-000001",
		},
		{
			name:    "outside object prefix",
			key:     "_supadrive/objects/other/file.mov",
			wantErr: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			target, relativePath, err := client.TargetForKey(tt.key)
			if tt.wantErr {
				if err == nil {
					t.Fatal("expected error")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if target != tt.wantTarget || relativePath != tt.wantRelativePath {
				t.Fatalf("targetForKey = (%q, %q), want (%q, %q)", target, relativePath, tt.wantTarget, tt.wantRelativePath)
			}
		})
	}
}

func TestGrantObjectStoreUsesStorageGrantAPI(t *testing.T) {
	var grantRequests []storageGrantRequest
	signedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/signed/upload":
			if r.Method != http.MethodPut {
				t.Fatalf("upload method = %s, want PUT", r.Method)
			}
			if got := r.Header.Get("Content-Type"); got != "video/mp4" {
				t.Fatalf("content-type = %q, want video/mp4", got)
			}
			body, err := io.ReadAll(r.Body)
			if err != nil {
				t.Fatal(err)
			}
			if string(body) != "chunk-data" {
				t.Fatalf("signed upload body = %q, want chunk-data", string(body))
			}
			w.WriteHeader(http.StatusNoContent)
		case "/signed/head":
			if r.Method != http.MethodHead {
				t.Fatalf("head method = %s, want HEAD", r.Method)
			}
			w.Header().Set("ETag", `"etag-control"`)
			w.WriteHeader(http.StatusOK)
		case "/signed/download":
			if r.Method != http.MethodGet {
				t.Fatalf("download method = %s, want GET", r.Method)
			}
			_, _ = w.Write([]byte("priority-data"))
		default:
			t.Fatalf("unexpected signed path %s", r.URL.Path)
		}
	}))
	defer signedServer.Close()

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/storage/grants" {
			t.Fatalf("grant path = %s, want /v1/storage/grants", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer session-token" {
			t.Fatalf("missing grant authorization header")
		}
		var grantRequest storageGrantRequest
		if err := json.NewDecoder(r.Body).Decode(&grantRequest); err != nil {
			t.Fatal(err)
		}
		grantRequests = append(grantRequests, grantRequest)
		response := storageGrantResponse{
			Method:  map[string]string{"upload": "PUT", "head": "HEAD", "download": "GET"}[grantRequest.Operation],
			URL:     signedServer.URL + "/signed/" + grantRequest.Operation,
			Headers: map[string]string{},
		}
		if grantRequest.ContentType != "" {
			response.Headers["Content-Type"] = grantRequest.ContentType
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(response); err != nil {
			t.Fatal(err)
		}
	}))
	defer apiServer.Close()

	client := testStorageGrantClient(t, apiServer.URL, apiServer.Client())
	store := grantObjectStore{grants: client}
	if err := store.PutObject(context.Background(), "bucket", "_supadrive/objects/team/workspace/filespace/device-a/file.mov.chunk-000001", "video/mp4", []byte("chunk-data")); err != nil {
		t.Fatal(err)
	}
	head, err := store.HeadObject(context.Background(), "bucket", "_supadrive/control/team/workspace/namespace.json")
	if err != nil {
		t.Fatal(err)
	}
	if head.ETag != "etag-control" {
		t.Fatalf("etag = %q, want etag-control", head.ETag)
	}
	data, err := store.GetObject(context.Background(), "bucket", "_supadrive/control/team/workspace/priority.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "priority-data" {
		t.Fatalf("downloaded data = %q, want priority-data", string(data))
	}
	if len(grantRequests) != 3 {
		t.Fatalf("grant request count = %d, want 3", len(grantRequests))
	}
	if grantRequests[0].Target != "object" || grantRequests[0].RelativePath != "device-a/file.mov.chunk-000001" || grantRequests[0].Operation != "upload" {
		t.Fatalf("upload grant request = %#v", grantRequests[0])
	}
	if grantRequests[1].Target != "control" || grantRequests[1].Operation != "head" {
		t.Fatalf("head grant request = %#v", grantRequests[1])
	}
	if grantRequests[2].Target != "priority" || grantRequests[2].Operation != "download" {
		t.Fatalf("download grant request = %#v", grantRequests[2])
	}
}

func TestGrantObjectStoreHeadTreatsForbiddenAsMissing(t *testing.T) {
	signedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/signed/head" {
			t.Fatalf("unexpected signed path %s", r.URL.Path)
		}
		if r.Method != http.MethodHead {
			t.Fatalf("head method = %s, want HEAD", r.Method)
		}
		w.WriteHeader(http.StatusForbidden)
	}))
	defer signedServer.Close()

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		response := storageGrantResponse{
			Method:  http.MethodHead,
			URL:     signedServer.URL + "/signed/head",
			Headers: map[string]string{},
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(response); err != nil {
			t.Fatal(err)
		}
	}))
	defer apiServer.Close()

	client := testStorageGrantClient(t, apiServer.URL, apiServer.Client())
	store := grantObjectStore{grants: client}
	_, err := store.HeadObject(context.Background(), "bucket", "_supadrive/control/team/workspace/namespace.json")
	if !errors.Is(err, syncworker.ErrObjectNotFound) {
		t.Fatalf("head error = %v, want object not found", err)
	}
}

func testStorageGrantClient(t *testing.T, baseURL string, httpClient *http.Client) *storagegrant.Client {
	t.Helper()
	client, err := storagegrant.New(storagegrant.Config{
		BaseURL:      baseURL,
		SessionToken: "session-token",
		TeamID:       "team-a",
		WorkspaceID:  "workspace-a",
		FileSpaceID:  "filespace-a",
		DeviceID:     "device-a",
		ControlKey:   "_supadrive/control/team/workspace/namespace.json",
		PriorityKey:  "_supadrive/control/team/workspace/priority.json",
		ObjectPrefix: "_supadrive/objects/team/workspace/filespace",
		HTTPClient:   httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestWriteEmptyNamespaceIfMissing(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Namespace.local.json")
	if err := writeEmptyNamespaceIfMissing(path, "device-a", filepath.Join(dir, "Cache")); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var namespace fsNamespace
	if err := json.Unmarshal(data, &namespace); err != nil {
		t.Fatal(err)
	}
	if namespace.DeviceID != "device-a" {
		t.Fatalf("deviceID = %q, want device-a", namespace.DeviceID)
	}
	if len(namespace.Files) != 0 {
		t.Fatalf("files = %d, want empty namespace", len(namespace.Files))
	}
}
