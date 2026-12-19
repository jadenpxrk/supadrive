package spaceapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func jsonResponse(status int, body any) *http.Response {
	data, _ := json.Marshal(body)
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(bytes.NewReader(data)),
	}
}

func TestClientRoutesAndContracts(t *testing.T) {
	ctx := context.Background()
	mode := uint32(0o644)
	size := uint64(5)
	branch := "feature/test"

	var lastMethod, lastPath, lastQuery, lastAuth string
	var lastBody []byte

	httpClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			lastMethod = r.Method
			lastPath = r.URL.Path
			lastQuery = r.URL.RawQuery
			lastAuth = r.Header.Get("Authorization")
			if r.Body != nil {
				lastBody, _ = io.ReadAll(r.Body)
			} else {
				lastBody = nil
			}
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/v1/keys/me":
				return jsonResponse(200, AccessKeyMe{
					ID:            "k1",
					Name:          "ci",
					TeamID:        "t1",
					WorkspaceID:   "w1",
					FileSpaceID:   "s1",
					BranchID:      &branch,
					Access:        "write",
					CaseSensitive: true,
					Storage:       AccessKeyStorage{Bucket: "b", Region: "us-east-1", ObjectPrefix: "p/"},
				}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/files/tree":
				return jsonResponse(200, TreeResponse{
					Revision: 4,
					BranchID: "main",
					Path:     "/",
					Items:    []FileSpaceItem{{ID: "i1", Kind: "file", Name: "a.txt", Version: 1, SizeBytes: &size}},
				}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/files/stat":
				if r.URL.Query().Get("path") == "/missing" {
					return jsonResponse(404, map[string]string{"error": "resource not found", "code": "item_not_found"}), nil
				}
				return jsonResponse(200, StatResponse{
					Revision: 4,
					BranchID: "main",
					Path:     "/a.txt",
					Item:     FileSpaceItem{ID: "i1", Kind: "file", Name: "a.txt", Version: 1, SizeBytes: &size},
				}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/files/content":
				if r.URL.Query().Get("path") == "/raw.bin" {
					return &http.Response{
						StatusCode: 200,
						Header:     http.Header{"Content-Type": []string{"application/octet-stream"}},
						Body:       io.NopCloser(strings.NewReader("raw-data")),
					}, nil
				}
				return jsonResponse(200, ContentURLResponse{
					URL:       "https://obj.example/a.txt?sig=1",
					ExpiresAt: "2026-12-19T00:00:00Z",
					Item:      FileSpaceItem{ID: "i1", Kind: "file", Name: "a.txt", Version: 1},
				}), nil
			case r.Method == http.MethodGet && r.URL.Host == "obj.example":
				if r.Header.Get("Range") != "bytes=1-3" {
					t.Errorf("unexpected range header: %q", r.Header.Get("Range"))
				}
				return &http.Response{
					StatusCode: 206,
					Header:     http.Header{"Content-Type": []string{"application/octet-stream"}},
					Body:       io.NopCloser(strings.NewReader("bcd")),
				}, nil
			case r.Method == http.MethodPut && r.URL.Path == "/v1/files/content":
				return jsonResponse(201, CommitResult{
					Status:   "committed",
					Revision: 5,
					Item:     FileSpaceItem{ID: "i2", Kind: "file", Name: "b.txt", Version: 1},
				}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/uploads/prepare":
				return jsonResponse(201, UploadGrant{
					UploadID: "u1",
					Method:   "PUT",
					URL:      "https://upload.example/u1",
					Headers:  map[string]string{"X-Test": "1"},
				}), nil
			case r.Method == http.MethodPut && r.URL.Host == "upload.example":
				if r.Header.Get("X-Test") != "1" {
					t.Errorf("missing presigned header")
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(""))}, nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/uploads/u1/finalize":
				return jsonResponse(200, CommitResult{Status: "committed", Revision: 6}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/mkdir":
				return jsonResponse(201, CommitResult{Status: "committed", Revision: 7}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/symlink":
				return jsonResponse(201, CommitResult{Status: "committed", Revision: 8}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/rename":
				return jsonResponse(200, CommitResult{Status: "committed", Revision: 9}), nil
			case r.Method == http.MethodDelete && r.URL.Path == "/v1/files":
				return jsonResponse(200, DeleteResponse{Status: "committed", Revision: 10, DeletedCount: 1}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/batch":
				return jsonResponse(200, BatchResponse{Revision: 11, Results: []BatchOpResult{{Op: "mkdir", Status: "committed", Revision: 11}}}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/branches":
				return jsonResponse(200, ListBranchesResponse{Branches: []BranchSummary{{ID: "main"}}}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/branches":
				return jsonResponse(201, BranchSummary{ID: "feat"}), nil
			case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/land"):
				return jsonResponse(200, LandBranchResult{Landed: true, Revision: 12, SourceBranchID: "feature/test", TargetBranchID: "main"}), nil
			case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/v1/branches/"):
				return jsonResponse(200, DeleteBranchResponse{Deleted: true, ID: "feat"}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/files/versions":
				return jsonResponse(200, ListVersionsResponse{ItemID: "i1", BranchID: "main", Versions: []FileVersionEntry{{Version: 1}}}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/files/revert":
				return jsonResponse(200, CommitResult{Status: "committed", Revision: 13}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/keys":
				return jsonResponse(200, ListKeysResponse{Keys: []AccessKeySummary{{ID: "k1"}}}), nil
			case r.Method == http.MethodPost && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/keys":
				return jsonResponse(201, CreatedAccessKey{AccessKeySummary: AccessKeySummary{ID: "k2"}, Secret: "sd_k_secret"}), nil
			case r.Method == http.MethodDelete && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/keys/k2":
				return jsonResponse(200, RevokeKeyResponse{Revoked: true, ID: "k2"}), nil
			case r.Method == http.MethodGet && r.URL.Path == "/v1/teams/t1/workspaces/w1/file-spaces/s1/changes":
				return jsonResponse(200, ChangesResponse{Revision: 14, Changes: []FileSpaceChange{{Revision: 14, Operation: "upsert", ItemID: "i1"}}}), nil
			default:
				return jsonResponse(404, map[string]string{"error": "resource not found", "code": "item_not_found"}), nil
			}
		}),
	}

	client, err := New(Config{BaseURL: "https://api.example/", Token: "sd_k_tok", HTTPClient: httpClient})
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	me, err := client.KeyMe(ctx)
	if err != nil || !me.CaseSensitive || lastAuth != "Bearer sd_k_tok" {
		t.Fatalf("KeyMe: me=%+v err=%v auth=%q", me, err, lastAuth)
	}

	tree, err := client.Tree(ctx, "/", "main", "c1", 50)
	if err != nil || len(tree.Items) != 1 || !strings.Contains(lastQuery, "cursor=c1") {
		t.Fatalf("Tree: tree=%+v err=%v query=%q", tree, err, lastQuery)
	}

	stat, err := client.Stat(ctx, "/a.txt", "main")
	if err != nil || stat.Item.ID != "i1" {
		t.Fatalf("Stat: stat=%+v err=%v", stat, err)
	}

	contentJSON, err := client.ContentURL(ctx, "/a.txt", "main")
	if err != nil || contentJSON.URL != "https://obj.example/a.txt?sig=1" {
		t.Fatalf("ContentURL json: %+v err=%v", contentJSON, err)
	}
	contentRaw, err := client.ContentURL(ctx, "/raw.bin", "main")
	if err != nil || string(contentRaw.RawBytes) != "raw-data" {
		t.Fatalf("ContentURL raw: %+v err=%v", contentRaw, err)
	}

	chunk, err := client.FetchContent(ctx, contentJSON.URL, 1, 3)
	if err != nil || string(chunk) != "bcd" {
		t.Fatalf("FetchContent: %q err=%v", chunk, err)
	}

	if _, err := client.PutContent(ctx, "/b.txt", "main", strings.NewReader("hi"), "text/plain", &mode, true); err != nil {
		t.Fatalf("PutContent: %v", err)
	}
	if !strings.Contains(lastQuery, "mkdirs=true") || string(lastBody) != "hi" {
		t.Fatalf("PutContent request mismatch: query=%q body=%q", lastQuery, lastBody)
	}

	grant, err := client.PrepareUpload(ctx, PrepareUploadRequest{Path: "/big.bin", SizeBytes: 1024})
	if err != nil || grant.UploadID != "u1" {
		t.Fatalf("PrepareUpload: %+v err=%v", grant, err)
	}
	if err := client.PutPresigned(ctx, grant, strings.NewReader("payload"), 7); err != nil {
		t.Fatalf("PutPresigned: %v", err)
	}
	if _, err := client.FinalizeUpload(ctx, grant.UploadID, FinalizeUploadRequest{}); err != nil {
		t.Fatalf("FinalizeUpload: %v", err)
	}

	if _, err := client.Mkdir(ctx, "/dir", "main", true, &mode); err != nil {
		t.Fatalf("Mkdir: %v", err)
	}
	if _, err := client.Symlink(ctx, "/ln", "/dir", "main", false, nil); err != nil {
		t.Fatalf("Symlink: %v", err)
	}
	if _, err := client.Rename(ctx, "/a", "/b", "main", true); err != nil {
		t.Fatalf("Rename: %v", err)
	}
	if _, err := client.Delete(ctx, "/b", "main", true); err != nil || !strings.Contains(lastQuery, "recursive=true") {
		t.Fatalf("Delete: err=%v query=%q", err, lastQuery)
	}
	if _, err := client.Batch(ctx, "main", []BatchOperation{{Op: "mkdir", Path: "/x"}}); err != nil {
		t.Fatalf("Batch: %v", err)
	}
	if _, err := client.ListBranches(ctx); err != nil {
		t.Fatalf("ListBranches: %v", err)
	}
	if _, err := client.CreateBranch(ctx, CreateBranchRequest{Name: "feat"}); err != nil {
		t.Fatalf("CreateBranch: %v", err)
	}
	if res, err := client.LandBranch(ctx, "feature/test", LandBranchRequest{Strategy: "fail"}); err != nil || !res.Landed {
		t.Fatalf("LandBranch: %+v err=%v", res, err)
	}
	if lastMethod != http.MethodPost || !strings.Contains(lastPath, "feature") {
		t.Fatalf("LandBranch path unexpected: %s %s", lastMethod, lastPath)
	}
	if _, err := client.DeleteBranch(ctx, "feat"); err != nil {
		t.Fatalf("DeleteBranch: %v", err)
	}
	if _, err := client.ListVersions(ctx, "/a.txt", "main", 10); err != nil {
		t.Fatalf("ListVersions: %v", err)
	}
	if _, err := client.RevertVersion(ctx, "/a.txt", "main", 1); err != nil {
		t.Fatalf("RevertVersion: %v", err)
	}
	if _, err := client.ListKeys(ctx, "t1", "w1", "s1"); err != nil {
		t.Fatalf("ListKeys: %v", err)
	}
	if k, err := client.CreateKey(ctx, "t1", "w1", "s1", CreateKeyRequest{Name: "n", Access: "read"}); err != nil || k.Secret != "sd_k_secret" {
		t.Fatalf("CreateKey: %+v err=%v", k, err)
	}
	if _, err := client.RevokeKey(ctx, "t1", "w1", "s1", "k2"); err != nil {
		t.Fatalf("RevokeKey: %v", err)
	}
	if ch, err := client.Changes(ctx, "t1", "w1", "s1", 10, 50); err != nil || ch.Revision != 14 {
		t.Fatalf("Changes: %+v err=%v", ch, err)
	}

	_, err = client.Stat(ctx, "/missing", "main")
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != 404 || apiErr.Code != "item_not_found" {
		t.Fatalf("expected 404 APIError, got %v", err)
	}
}

func TestSlabEncryptionAndSSEClient(t *testing.T) {
	encSize := int64(1056)
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files/slabs/prepare":
			var req PrepareSlabRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Fatalf("decode PrepareSlab: %v", err)
			}
			if req.SizeBytes != 4096 || req.Branch != "dev" {
				t.Fatalf("unexpected PrepareSlab req: %+v", req)
			}
			return jsonResponse(201, SlabGrant{
				SlabID:    "slab-1",
				ObjectKey: "slabs/s1/slab-1",
				Method:    "PUT",
				URL:       "https://obj.example/slab-1",
				Headers:   map[string]string{"Content-Type": "application/octet-stream"},
			}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/files/encryption/key":
			return jsonResponse(200, EncryptionKeyInfo{
				EncryptionMode: "managed_kms",
				DekVersion:     2,
				DekBase64:      "YWJj",
			}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files/uploads/prepare":
			var req PrepareUploadRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Fatalf("decode PrepareUpload: %v", err)
			}
			if !req.Encrypted || req.EncryptedSizeBytes == nil || *req.EncryptedSizeBytes != encSize || req.ContentSha256 != "deadbeef" {
				t.Fatalf("unexpected encrypted PrepareUpload req: %+v", req)
			}
			return jsonResponse(201, UploadGrant{
				UploadID:  "up-enc",
				Method:    "PUT",
				URL:       "https://upload.example/up-enc",
				ObjectKey: "obj/up-enc",
			}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/files/events":
			if r.URL.Query().Get("after") != "7" || r.URL.Query().Get("branch") != "dev" {
				t.Fatalf("unexpected SSE query: %s", r.URL.RawQuery)
			}
			if r.Header.Get("Accept") != "text/event-stream" {
				t.Fatalf("missing text/event-stream Accept header")
			}
			pr, pw := io.Pipe()
			go func() {
				_, _ = io.WriteString(pw, ": keepalive\n\n")
				_, _ = io.WriteString(pw, "event: heartbeat\ndata: {}\n\n")
				_, _ = io.WriteString(pw, "event: revision\ndata: {\"fileSpaceID\":\"s1\",\"revision\":8,\"emittedAt\":\"2026-12-19T00:00:00Z\"}\n\n")
				_, _ = io.WriteString(pw, "event: revision\ndata: {\"fileSpaceID\":\"s1\",\"revision\":9,\"emittedAt\":\"2026-12-19T00:00:01Z\"}\n\n")
				<-r.Context().Done()
				_ = pw.Close()
			}()
			return &http.Response{
				StatusCode: 200,
				Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
				Body:       pr,
			}, nil
		default:
			return jsonResponse(404, map[string]string{"error": "not found"}), nil
		}
	})

	client, err := New(Config{BaseURL: "https://api.example", Token: "sd_k_tok", HTTPClient: &http.Client{Transport: rt}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	ctx := context.Background()

	grant, err := client.PrepareSlab(ctx, 4096, "dev")
	if err != nil || grant.ObjectKey != "slabs/s1/slab-1" {
		t.Fatalf("PrepareSlab: %+v err=%v", grant, err)
	}

	keyInfo, err := client.EncryptionKey(ctx)
	if err != nil || keyInfo.EncryptionMode != "managed_kms" || keyInfo.DekVersion != 2 {
		t.Fatalf("EncryptionKey: %+v err=%v", keyInfo, err)
	}

	if _, err := client.PrepareUpload(ctx, PrepareUploadRequest{
		Path:               "/secret.bin",
		SizeBytes:          1024,
		Encrypted:          true,
		EncryptedSizeBytes: &encSize,
		ContentSha256:      "deadbeef",
	}); err != nil {
		t.Fatalf("PrepareUpload encrypted: %v", err)
	}

	sseCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var revs []int64
	err = client.SubscribeEvents(sseCtx, 7, "dev", func(rev int64) {
		revs = append(revs, rev)
		if len(revs) == 2 {
			cancel()
		}
	})
	if err != nil {
		t.Fatalf("SubscribeEvents: %v", err)
	}
	if len(revs) != 2 || revs[0] != 8 || revs[1] != 9 {
		t.Fatalf("unexpected SSE revisions: %v", revs)
	}
}

func TestClientLocksKeyVersionsAndStreaming(t *testing.T) {
	ctx := context.Background()
	var lastQuery string
	var lastBody []byte
	httpClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			lastQuery = r.URL.RawQuery
			lastBody = nil
			if r.Body != nil {
				lastBody, _ = io.ReadAll(r.Body)
			}
			switch r.URL.Path {
			case "/v1/files/encryption/key":
				return jsonResponse(200, EncryptionKeyInfo{EncryptionMode: "managed_kms", DekVersion: 2, DekBase64: "a2V5"}), nil
			case "/v1/files/locks/acquire":
				var req AcquireFileLockRequest
				_ = json.Unmarshal(lastBody, &req)
				if req.OwnerID == "busy" {
					return jsonResponse(409, map[string]any{
						"error":    "file is locked",
						"code":     "file_locked",
						"conflict": FileLockConflict{OwnerID: "other", LockType: "write", RangeEnd: -1},
					}), nil
				}
				return jsonResponse(200, map[string]any{"lock": FileLockRecord{OwnerID: req.OwnerID, LockType: req.LockType, RangeEnd: req.RangeEnd}}), nil
			case "/v1/files/locks/release":
				return jsonResponse(200, ReleaseFileLockResponse{Released: true}), nil
			case "/v1/files/locks":
				return jsonResponse(200, ListFileLocksResponse{Locks: []FileLockRecord{{OwnerID: "o1", LockType: "read"}}}), nil
			case "/blob":
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("streamed-bytes"))}, nil
			}
			return jsonResponse(404, map[string]string{"error": "not found"}), nil
		}),
	}
	c, err := New(Config{BaseURL: "https://api.test", Token: "tok", HTTPClient: httpClient})
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	key, err := c.EncryptionKeyVersion(ctx, 2)
	if err != nil || key.DekVersion != 2 || lastQuery != "version=2" {
		t.Fatalf("EncryptionKeyVersion: %+v query=%q err=%v", key, lastQuery, err)
	}
	if _, err := c.EncryptionKeyVersion(ctx, 0); err != nil || lastQuery != "" {
		t.Fatalf("EncryptionKeyVersion(0) should omit version: query=%q err=%v", lastQuery, err)
	}

	lock, conflict, err := c.AcquireLock(ctx, AcquireFileLockRequest{Path: "/a", OwnerID: "me", LockType: "write", RangeEnd: -1, TTLSeconds: 30})
	if err != nil || conflict != nil || lock == nil || lock.OwnerID != "me" {
		t.Fatalf("AcquireLock: lock=%+v conflict=%+v err=%v", lock, conflict, err)
	}
	if !strings.Contains(string(lastBody), `"rangeEnd":-1`) || !strings.Contains(string(lastBody), `"ttlSeconds":30`) {
		t.Fatalf("unexpected acquire body: %s", lastBody)
	}
	lock, conflict, err = c.AcquireLock(ctx, AcquireFileLockRequest{Path: "/a", OwnerID: "busy", LockType: "write"})
	if !errors.Is(err, ErrFileLocked) || lock != nil || conflict == nil || conflict.OwnerID != "other" || conflict.RangeEnd != -1 {
		t.Fatalf("AcquireLock conflict: lock=%+v conflict=%+v err=%v", lock, conflict, err)
	}
	if released, err := c.ReleaseLock(ctx, ReleaseFileLockRequest{Path: "/a", OwnerID: "me"}); err != nil || !released {
		t.Fatalf("ReleaseLock: %v %v", released, err)
	}
	locks, err := c.ListLocks(ctx, "/a", "main")
	if err != nil || len(locks) != 1 || lastQuery != "branch=main&path=%2Fa" {
		t.Fatalf("ListLocks: %+v query=%q err=%v", locks, lastQuery, err)
	}

	var buf bytes.Buffer
	n, err := c.DownloadToWriter(ctx, "https://api.test/blob", &buf)
	if err != nil || n != int64(len("streamed-bytes")) || buf.String() != "streamed-bytes" {
		t.Fatalf("DownloadToWriter: n=%d body=%q err=%v", n, buf.String(), err)
	}
	if _, err := c.DownloadToWriter(ctx, "https://api.test/missing", &buf); err == nil {
		t.Fatalf("DownloadToWriter should surface HTTP errors")
	}
}
