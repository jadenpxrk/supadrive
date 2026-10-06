package filemutation

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestClientCreatesUploadsAndFinalizesFile(t *testing.T) {
	var prepared CreateFileRequest
	var finalized FinalizeUploadRequest
	var uploaded string
	httpClient := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		response := func(status int, body string) *http.Response {
			return &http.Response{StatusCode: status, Status: http.StatusText(status), Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}
		}
		if r.URL.Host == "signed.supadrive.test" {
			if r.Method != http.MethodPut || r.Header.Get("Content-Type") != "application/pdf" {
				t.Fatalf("signed request method=%s content-type=%q", r.Method, r.Header.Get("Content-Type"))
			}
			if r.ContentLength != 7 {
				t.Fatalf("signed request content length=%d, want 7", r.ContentLength)
			}
			data, err := io.ReadAll(r.Body)
			if err != nil {
				t.Fatal(err)
			}
			uploaded = string(data)
			return response(http.StatusOK, ""), nil
		}
		if r.Header.Get("Authorization") != "Bearer session-token" {
			t.Fatalf("Authorization = %q", r.Header.Get("Authorization"))
		}
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/items"):
			if err := json.NewDecoder(r.Body).Decode(&prepared); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(PreparedUpload{
				Status: "uploading",
				Item:   Item{ID: "file-1", Kind: "file", Name: "report.pdf", Version: 1},
				Upload: UploadGrant{ID: "upload-1", Method: http.MethodPut, URL: "https://signed.supadrive.test/upload-1", Headers: map[string]string{"Content-Type": "application/pdf", "content-length": "7"}},
			})
			return response(http.StatusCreated, string(body)), nil
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/uploads/upload-1/finalize"):
			if err := json.NewDecoder(r.Body).Decode(&finalized); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(CommittedMutation{
				Status:   "committed",
				Revision: 8,
				Item:     Item{ID: "file-1", Kind: "file", Name: "report.pdf", Version: 1, SizeBytes: 7, ContentType: "application/pdf", ObjectKey: "objects/file-1/v1"},
			})
			return response(http.StatusOK, string(body)), nil
		default:
			return response(http.StatusNotFound, "not found"), nil
		}
	})}

	client, err := NewClient(Config{
		BaseURL:      "https://api.supadrive.test",
		SessionToken: "session-token",
		TeamID:       "team-1",
		WorkspaceID:  "workspace-1",
		FileSpaceID:  "filespace-1",
		HTTPClient:   httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	result, err := client.CommitFile(context.Background(), FileUploadRequest{
		Operation:      WriteOperationCreate,
		DeviceID:       "mac-1",
		IdempotencyKey: "write-1",
		BaseRevision:   7,
		ParentItemID:   stringPointer("folder-1"),
		Name:           "report.pdf",
		ContentType:    "application/pdf",
		SizeBytes:      7,
		ModifiedAt:     "2026-08-13T12:00:00Z",
		Contents:       struct{ io.Reader }{Reader: strings.NewReader("payload")},
	})
	if err != nil {
		t.Fatal(err)
	}
	if prepared.DeviceID != "mac-1" || prepared.IdempotencyKey != "write-1" || prepared.BaseRevision != 7 || prepared.ParentItemID == nil || *prepared.ParentItemID != "folder-1" || prepared.Name != "report.pdf" {
		t.Fatalf("prepare request = %#v", prepared)
	}
	if uploaded != "payload" {
		t.Fatalf("uploaded = %q", uploaded)
	}
	if finalized.DeviceID != "mac-1" || finalized.IdempotencyKey != "write-1-finalize" || finalized.BaseRevision != 7 {
		t.Fatalf("finalize request = %#v", finalized)
	}
	if result.Revision != 8 || result.Item.ID != "file-1" || result.Item.ObjectKey != "objects/file-1/v1" {
		t.Fatalf("committed result = %#v", result)
	}
}

func TestClientProgressiveUploadFlow(t *testing.T) {
	var prepared CreateFileRequest
	var completedChunkBody CompleteChunkRequest
	var grantBody ChunkUploadGrantRequest
	var finalized FinalizeUploadRequest
	var uploadedChunk string
	httpClient := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		response := func(status int, body string) *http.Response {
			return &http.Response{StatusCode: status, Status: http.StatusText(status), Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}
		}
		if r.URL.Host == "signed.supadrive.test" {
			if r.Method != http.MethodPut || r.ContentLength != 4 {
				t.Fatalf("signed chunk request method=%s contentLength=%d", r.Method, r.ContentLength)
			}
			data, err := io.ReadAll(r.Body)
			if err != nil {
				t.Fatal(err)
			}
			uploadedChunk = string(data)
			return response(http.StatusOK, ""), nil
		}
		if r.Header.Get("Authorization") != "Bearer session-token" {
			t.Fatalf("Authorization = %q", r.Header.Get("Authorization"))
		}
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/items"):
			if err := json.NewDecoder(r.Body).Decode(&prepared); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(ProgressiveUpload{
				Status:   "uploading",
				Revision: 8,
				Item: Item{
					ID: "file-1", Kind: "file", Name: "movie.mp4", Version: 1, SizeBytes: 6,
					ObjectKey: "objects/uploads/upload-1/movie.mp4", UploadStatus: "uploading", ChunkSizeBytes: 4,
				},
				Upload: ProgressiveUploadSession{
					ID: "upload-1", ObjectKey: "objects/uploads/upload-1/movie.mp4",
					ExpectedSizeBytes: 6, ChunkSizeBytes: 4, ChunkCount: 2, ExpiresAt: "2026-08-15T12:15:00Z",
				},
			})
			return response(http.StatusCreated, string(body)), nil
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/uploads/upload-1/chunks"):
			if err := json.NewDecoder(r.Body).Decode(&grantBody); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(ChunkUploadGrant{
				UploadID: "upload-1",
				Chunk:    ChunkRange{Index: 0, Offset: 0, Length: 4},
				Method:   http.MethodPut, URL: "https://signed.supadrive.test/chunk-0",
				Headers:   map[string]string{"Content-Length": "4"},
				ObjectKey: "objects/uploads/upload-1/movie.mp4.chunk-000000",
				ExpiresAt: "2026-08-15T12:15:00Z",
			})
			return response(http.StatusOK, string(body)), nil
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/uploads/upload-1/chunks/0/complete"):
			if err := json.NewDecoder(r.Body).Decode(&completedChunkBody); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(CommittedChunk{
				Status:   "committed",
				Revision: 9,
				Item: Item{ID: "file-1", Version: 1, UploadStatus: "uploading", ChunkSizeBytes: 4, Chunks: []ItemChunk{{
					Index: 0, Offset: 0, Length: 4, Key: "objects/uploads/upload-1/movie.mp4.chunk-000000", Status: "available",
				}}},
				Chunk:    ItemChunk{Index: 0, Offset: 0, Length: 4, Key: "objects/uploads/upload-1/movie.mp4.chunk-000000", Status: "available"},
				Progress: ChunkProgress{ChunkCount: 2, AvailableChunkCount: 1, AvailableBytes: 4},
			})
			return response(http.StatusOK, string(body)), nil
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/uploads/upload-1/finalize"):
			if err := json.NewDecoder(r.Body).Decode(&finalized); err != nil {
				t.Fatal(err)
			}
			body, _ := json.Marshal(CommittedMutation{
				Status: "committed", Revision: 10,
				Item: Item{ID: "file-1", Version: 1, UploadStatus: "complete", ChunkSizeBytes: 4},
			})
			return response(http.StatusOK, string(body)), nil
		default:
			return response(http.StatusNotFound, "not found"), nil
		}
	})}

	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	preparedUpload, err := client.PrepareProgressiveUpload(context.Background(), ProgressiveUploadRequest{
		Operation: WriteOperationCreate, DeviceID: "mac-1", IdempotencyKey: "write-1", BaseRevision: 7,
		Name: "movie.mp4", ContentType: "video/mp4", SizeBytes: 6, ChunkSizeBytes: 4, ModifiedAt: "2026-08-15T12:00:00Z",
	})
	if err != nil {
		t.Fatal(err)
	}
	if prepared.ChunkSizeBytes != 4 || prepared.SizeBytes != 6 || prepared.Kind != "file" {
		t.Fatalf("prepare request = %#v", prepared)
	}
	if preparedUpload.Status != "uploading" || preparedUpload.Revision != 8 || preparedUpload.Upload.ChunkCount != 2 {
		t.Fatalf("prepared upload = %#v", preparedUpload)
	}
	grant, err := client.RequestChunkUploadGrant(context.Background(), "mac-1", preparedUpload.Upload.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	if grantBody.DeviceID != "mac-1" || grantBody.Index != 0 {
		t.Fatalf("grant request = %#v", grantBody)
	}
	if err := client.UploadChunk(context.Background(), grant, []byte("abcd")); err != nil {
		t.Fatal(err)
	}
	if uploadedChunk != "abcd" {
		t.Fatalf("uploaded chunk = %q", uploadedChunk)
	}
	completed, err := client.CompleteChunkUpload(context.Background(), "mac-1", preparedUpload.Upload.ID, 0, "write-1-chunk-000000")
	if err != nil {
		t.Fatal(err)
	}
	if completedChunkBody.IdempotencyKey != "write-1-chunk-000000" || completed.Revision != 9 || completed.Progress.AvailableChunkCount != 1 {
		t.Fatalf("chunk completion = %#v body=%#v", completed, completedChunkBody)
	}
	committed, err := client.FinalizeUpload(context.Background(), "mac-1", preparedUpload.Upload.ID, "write-1-finalize", 7)
	if err != nil {
		t.Fatal(err)
	}
	if finalized.IdempotencyKey != "write-1-finalize" || committed.Revision != 10 || committed.Item.UploadStatus != "complete" {
		t.Fatalf("finalize = %#v body=%#v", committed, finalized)
	}
}

func TestClientProgressivePrepareAcceptsCommittedReplay(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		body, _ := json.Marshal(ProgressiveUpload{
			Status: "committed", Revision: 12,
			Item: Item{ID: "file-1", Version: 1, UploadStatus: "complete"},
		})
		return &http.Response{
			StatusCode: http.StatusCreated, Status: "Created",
			Body: io.NopCloser(strings.NewReader(string(body))), Header: make(http.Header),
		}, nil
	})}
	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := client.PrepareProgressiveUpload(context.Background(), ProgressiveUploadRequest{
		Operation: WriteOperationCreate, DeviceID: "mac-1", IdempotencyKey: "write-1",
		Name: "movie.mp4", SizeBytes: 6, ChunkSizeBytes: 4,
	})
	if err != nil {
		t.Fatal(err)
	}
	if prepared.Status != "committed" || prepared.Revision != 12 {
		t.Fatalf("prepared = %#v", prepared)
	}
}

func TestClientDoesNotFlattenStructuredRejectionIntoConflict(t *testing.T) {
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusConflict,
			Status:     "Conflict",
			Body:       io.NopCloser(strings.NewReader(`{"error":"idempotency key already used","code":"idempotency_mismatch"}`)),
			Header:     make(http.Header),
		}, nil
	})}
	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.PublishPriorityRequest(context.Background(), "mac-1", "priority-1", PriorityRequest{RequestID: "request-1"})
	if err == nil || !strings.Contains(err.Error(), "idempotency_mismatch") {
		t.Fatalf("error = %v, want structured idempotency rejection", err)
	}
	var conflict ConflictError
	if errors.As(err, &conflict) {
		t.Fatalf("structured rejection was flattened into conflict: %v", err)
	}
}

func TestClientAcceptsCommittedPrepareRetry(t *testing.T) {
	requests := 0
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		requests++
		body, _ := json.Marshal(CommittedMutation{
			Status: "committed", Revision: 8,
			Item: Item{ID: "file-1", Kind: "file", Name: "report.pdf", Version: 1, ObjectKey: "objects/file-1/v1"},
		})
		return &http.Response{
			StatusCode: http.StatusCreated, Status: "Created",
			Body: io.NopCloser(strings.NewReader(string(body))), Header: make(http.Header),
		}, nil
	})}
	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	result, err := client.CommitFile(context.Background(), FileUploadRequest{
		Operation: WriteOperationCreate, DeviceID: "mac-1", IdempotencyKey: "write-1",
		Name: "report.pdf", SizeBytes: 7, Contents: strings.NewReader("payload"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if requests != 1 || result.Status != "committed" || result.Revision != 8 {
		t.Fatalf("requests=%d result=%#v", requests, result)
	}
}

func TestClientPublishesIndividualPriorityRequestThroughScopedAPI(t *testing.T) {
	var received PriorityRequestPublication
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodPost || request.URL.Path != "/v1/teams/team-1/workspaces/workspace-1/file-spaces/filespace-1/priority-requests" {
			t.Fatalf("priority request = %s %s", request.Method, request.URL.Path)
		}
		if request.Header.Get("Authorization") != "Bearer session-token" {
			t.Fatalf("Authorization = %q", request.Header.Get("Authorization"))
		}
		if err := json.NewDecoder(request.Body).Decode(&received); err != nil {
			t.Fatal(err)
		}
		return &http.Response{
			StatusCode: http.StatusCreated, Status: "Created", Header: make(http.Header),
			Body: io.NopCloser(strings.NewReader(`{"status":"accepted","idempotencyKey":"priority-1","requestID":"request-1"}`)),
		}, nil
	})}
	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	priorityRequest := PriorityRequest{
		SchemaVersion: 1, RequestID: "request-1", FileID: "file-1", Path: "/movie.mov",
		RequestedOffset: 0, RequestedLength: 1024, RequestingDeviceID: "mac-1", CreatedAt: "2026-08-13T12:00:00Z",
		Chunks: []PriorityRequestedChunk{{Index: 0, Offset: 0, Length: 1024, Key: "objects/file-1/v1.chunk-000000"}},
	}
	response, err := client.PublishPriorityRequest(context.Background(), "mac-1", "priority-1", priorityRequest)
	if err != nil {
		t.Fatal(err)
	}
	if received.DeviceID != "mac-1" || received.IdempotencyKey != "priority-1" || received.Request.RequestID != "request-1" {
		t.Fatalf("priority publication = %#v", received)
	}
	if response.Status != "accepted" || response.IdempotencyKey != "priority-1" || response.RequestID != "request-1" {
		t.Fatalf("priority response = %#v", response)
	}
}

func TestClientSubscribesToScopedRevisionEvents(t *testing.T) {
	var received []RevisionEvent
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodGet || request.URL.Path != "/v1/teams/team-1/workspaces/workspace-1/file-spaces/filespace-1/events" {
			t.Fatalf("event request = %s %s", request.Method, request.URL.Path)
		}
		if request.URL.Query().Get("after") != "7" {
			t.Fatalf("after = %q", request.URL.Query().Get("after"))
		}
		if request.Header.Get("Authorization") != "Bearer session-token" || request.Header.Get("Accept") != "text/event-stream" {
			t.Fatalf("event headers = %#v", request.Header)
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Status:     "OK",
			Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
			Body: io.NopCloser(strings.NewReader(
				"event: heartbeat\ndata: {}\n\n" +
					"id: 8\nevent: revision\ndata: {\"fileSpaceID\":\"filespace-1\",\"revision\":8,\"emittedAt\":\"2026-08-14T12:00:00Z\"}\n\n",
			)),
		}, nil
	})}
	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	err = client.SubscribeRevisions(context.Background(), 7, func(event RevisionEvent) {
		received = append(received, event)
	})
	if !errors.Is(err, io.EOF) {
		t.Fatalf("subscribe error = %v, want EOF", err)
	}
	if len(received) != 1 || received[0].FileSpaceID != "filespace-1" || received[0].Revision != 8 {
		t.Fatalf("received = %#v", received)
	}
}

func TestClientDeletesItem(t *testing.T) {
	var received deleteItemBody
	httpClient := &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		if request.Method != http.MethodPost || request.URL.Path != "/v1/teams/team-1/workspaces/workspace-1/file-spaces/filespace-1/items/file-1/delete" {
			t.Fatalf("delete request = %s %s", request.Method, request.URL.Path)
		}
		if err := json.NewDecoder(request.Body).Decode(&received); err != nil {
			t.Fatal(err)
		}
		return &http.Response{
			StatusCode: http.StatusOK, Status: "OK", Header: make(http.Header),
			Body: io.NopCloser(strings.NewReader(`{"status":"committed","itemID":"file-1","revision":9}`)),
		}, nil
	})}
	client, err := NewClient(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-1", WorkspaceID: "workspace-1", FileSpaceID: "filespace-1", HTTPClient: httpClient,
	})
	if err != nil {
		t.Fatal(err)
	}
	result, err := client.DeleteItem(context.Background(), DeleteItemRequest{
		DeviceID: "mac-1", IdempotencyKey: "delete-1", BaseRevision: 8, ItemID: "file-1", BaseVersion: 3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if received.DeviceID != "mac-1" || received.IdempotencyKey != "delete-1" || received.BaseRevision != 8 || received.BaseVersion != 3 {
		t.Fatalf("delete body = %#v", received)
	}
	if result.Status != "committed" || result.ItemID != "file-1" || result.Revision != 9 {
		t.Fatalf("deleted result = %#v", result)
	}
}

func stringPointer(value string) *string { return &value }

type roundTripFunc func(*http.Request) (*http.Response, error)

func (roundTrip roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return roundTrip(request)
}
