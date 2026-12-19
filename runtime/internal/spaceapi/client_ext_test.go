package spaceapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestClientDelegationEndpoints(t *testing.T) {
	ctx := context.Background()
	type seen struct {
		method, path, query, rng string
		body                     []byte
	}
	var last seen
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		last = seen{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery, rng: r.Header.Get("Range")}
		if r.Body != nil {
			last.body, _ = io.ReadAll(r.Body)
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files/stats":
			return jsonResponse(200, StatManyResponse{Revision: 3, BranchID: "main", Results: []StatManyResult{
				{Path: "/a", Status: 200, Item: &FileSpaceItem{ID: "i1", Name: "a", Kind: "file", InodeID: "ino-1", Nlink: 2}},
				{Path: "/b", Status: 404, Error: "resource not found"},
			}}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/files/content":
			resp := &http.Response{StatusCode: 206, Header: http.Header{"Content-Range": []string{"bytes 2-4/10"}}, Body: io.NopCloser(strings.NewReader("cde"))}
			return resp, nil
		case r.Method == http.MethodPut && r.URL.Path == "/v1/files/content":
			return jsonResponse(200, CommitResult{Status: "committed", Revision: 4}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files/sync":
			return jsonResponse(200, SyncResponse{Synced: true, Revision: 5, BranchID: "dev"}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/files/link":
			return jsonResponse(201, CommitResult{Status: "committed", Revision: 6, Item: FileSpaceItem{ID: "i2", InodeID: "ino-1", Nlink: 2}}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/branches/feat/conflicts":
			return jsonResponse(200, BranchConflictsResponse{SourceBranchID: "feat", TargetBranchID: "main", Conflicts: []BranchConflict{{Path: "/x", ItemID: "i9", Reason: "modified_in_both"}}}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/regions":
			return jsonResponse(200, RegionsResponse{Regions: []string{"us-east-1", "eu-west-1"}}), nil
		case r.Method == http.MethodPost && r.URL.Path == "/v1/keys":
			return jsonResponse(201, ScopedAccessKey{ID: "k9", Name: "child", Access: "admin", Secret: "sd_k_child"}), nil
		case r.Method == http.MethodGet && r.URL.Path == "/v1/keys":
			return jsonResponse(200, ListScopedKeysResponse{Keys: []ScopedAccessKey{{ID: "k9"}}}), nil
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/keys/k9":
			return jsonResponse(200, RevokeScopedKeyResponse{Revoked: true, ID: "k9", RevokedIDs: []string{"k9", "k10"}}), nil
		case strings.HasPrefix(r.URL.Path, "/v1/files/e2ee/"):
			sub := strings.TrimPrefix(r.URL.Path, "/v1/files/e2ee/")
			owner := "fp-owner"
			device := E2eeDeviceRecord{DeviceFingerprint: "fp-1", Status: "pending", Access: "read"}
			switch {
			case sub == "init" || sub == "owner" || sub == "rotate-signing":
				return jsonResponse(200, E2eeOwnerState{FileSpaceID: "s1", OwnerFingerprint: &owner, SigningGeneration: 2}), nil
			case sub == "requests" && r.Method == http.MethodPost:
				return jsonResponse(201, E2eeDeviceResponse{Request: &device}), nil
			case sub == "requests" || sub == "log":
				return jsonResponse(200, E2eeDevicesResponse{Devices: []E2eeDeviceRecord{device}}), nil
			default:
				device.Status = "granted"
				return jsonResponse(200, E2eeDeviceResponse{Device: &device}), nil
			}
		}
		return jsonResponse(404, map[string]string{"error": "not found"}), nil
	})
	client, err := New(Config{BaseURL: "https://api.example", Token: "sd_k_tok", HTTPClient: &http.Client{Transport: rt}})
	if err != nil {
		t.Fatal(err)
	}

	stats, err := client.StatMany(ctx, []string{"/a", "/b"}, "main")
	if err != nil || len(stats.Results) != 2 || stats.Results[0].Item.Nlink != 2 || stats.Results[1].Status != 404 {
		t.Fatalf("StatMany: %+v err=%v", stats, err)
	}
	var statReq StatManyRequest
	if err := json.Unmarshal(last.body, &statReq); err != nil || statReq.Branch != "main" || len(statReq.Paths) != 2 {
		t.Fatalf("StatMany body: %s", last.body)
	}

	data, total, err := client.ReadRange(ctx, "/a", "main", 2, 4)
	if err != nil || string(data) != "cde" || total != 10 || last.rng != "bytes=2-4" {
		t.Fatalf("ReadRange: %q total=%d err=%v range=%q", data, total, err, last.rng)
	}
	if _, _, err := client.ReadRange(ctx, "/a", "", 5, -1); err != nil || last.rng != "bytes=5-" {
		t.Fatalf("open ReadRange: err=%v range=%q", err, last.rng)
	}

	overwrite := false
	offset := int64(7)
	if _, err := client.WriteContent(ctx, "/a", "dev", strings.NewReader("xyz"), WriteContentOptions{Overwrite: &overwrite, Offset: &offset, Mkdirs: true}); err != nil {
		t.Fatalf("WriteContent: %v", err)
	}
	for _, want := range []string{"overwrite=false", "offset=7", "mkdirs=true", "branch=dev"} {
		if !strings.Contains(last.query, want) {
			t.Fatalf("WriteContent query %q missing %q", last.query, want)
		}
	}
	if string(last.body) != "xyz" {
		t.Fatalf("WriteContent body %q", last.body)
	}

	if res, err := client.Sync(ctx, "dev"); err != nil || !res.Synced || res.Revision != 5 {
		t.Fatalf("Sync: %+v err=%v", res, err)
	}
	if res, err := client.Link(ctx, "/a", "/b", ""); err != nil || res.Item.InodeID != "ino-1" {
		t.Fatalf("Link: %+v err=%v", res, err)
	}
	var linkReq LinkRequest
	if err := json.Unmarshal(last.body, &linkReq); err != nil || linkReq.TargetPath != "/a" || linkReq.LinkPath != "/b" {
		t.Fatalf("Link body: %s", last.body)
	}
	if res, err := client.BranchConflicts(ctx, "feat", "main"); err != nil || len(res.Conflicts) != 1 || last.query != "targetBranch=main" {
		t.Fatalf("BranchConflicts: %+v err=%v q=%s", res, err, last.query)
	}
	if res, err := client.Regions(ctx); err != nil || len(res.Regions) != 2 {
		t.Fatalf("Regions: %+v err=%v", res, err)
	}

	expires := 3600
	created, err := client.CreateScopedKey(ctx, CreateScopedKeyRequest{TeamID: "t1", WorkspaceID: "w1", Name: "child", Access: "admin", ExpiresInSeconds: &expires})
	if err != nil || created.ID != "k9" {
		t.Fatalf("CreateScopedKey: %+v err=%v", created, err)
	}
	if strings.Contains(string(last.body), "fileSpaceID") {
		t.Fatalf("workspace key body should omit fileSpaceID: %s", last.body)
	}
	if list, err := client.ListScopedKeys(ctx, "t1", "w1"); err != nil || len(list.Keys) != 1 || last.query != "teamID=t1&workspaceID=w1" {
		t.Fatalf("ListScopedKeys: %+v err=%v q=%s", list, err, last.query)
	}
	if res, err := client.RevokeScopedKey(ctx, "k9"); err != nil || len(res.RevokedIDs) != 2 {
		t.Fatalf("RevokeScopedKey: %+v err=%v", res, err)
	}

	if st, err := client.InitE2ee(ctx, E2eeInitRequest{OwnerFingerprint: "fp-owner", SigningPublicKey: "pk"}); err != nil || *st.OwnerFingerprint != "fp-owner" {
		t.Fatalf("InitE2ee: %+v err=%v", st, err)
	}
	if _, err := client.E2eeOwner(ctx); err != nil {
		t.Fatalf("E2eeOwner: %v", err)
	}
	if rec, err := client.RequestE2eeAccess(ctx, E2eeDeviceRequestInput{DeviceFingerprint: "fp-1", PublicKeyBase64: "pub"}); err != nil || rec.Status != "pending" {
		t.Fatalf("RequestE2eeAccess: %+v err=%v", rec, err)
	}
	if list, err := client.ListE2eeRequests(ctx, "pending"); err != nil || len(list) != 1 || last.query != "status=pending" {
		t.Fatalf("ListE2eeRequests: %+v err=%v", list, err)
	}
	if rec, err := client.GrantE2eeAccess(ctx, E2eeGrantInput{DeviceFingerprint: "fp-1", WrappedDriveKey: "w", Access: "read"}); err != nil || rec.Status != "granted" {
		t.Fatalf("GrantE2eeAccess: %+v err=%v", rec, err)
	}
	if _, err := client.GetE2eeGrant(ctx, "fp-1"); err != nil || last.path != "/v1/files/e2ee/grants/fp-1" {
		t.Fatalf("GetE2eeGrant: err=%v path=%s", err, last.path)
	}
	if _, err := client.RevokeE2eeGrant(ctx, "fp-1"); err != nil || last.method != http.MethodDelete {
		t.Fatalf("RevokeE2eeGrant: err=%v method=%s", err, last.method)
	}
	if list, err := client.E2eeLog(ctx); err != nil || len(list) != 1 {
		t.Fatalf("E2eeLog: %+v err=%v", list, err)
	}
	if st, err := client.RotateE2eeSigning(ctx, E2eeRotateSigningInput{SigningPublicKey: "pk2"}); err != nil || st.SigningGeneration != 2 {
		t.Fatalf("RotateE2eeSigning: %+v err=%v", st, err)
	}
}

func TestSubscribeEventsDispatchesKeyRevoked(t *testing.T) {
	rt := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		pr, pw := io.Pipe()
		go func() {
			_, _ = io.WriteString(pw, "event: revision\ndata: {\"fileSpaceID\":\"s1\",\"revision\":4}\n\n")
			_, _ = io.WriteString(pw, "event: key_revoked\ndata: {\"type\":\"key_revoked\",\"fileSpaceID\":\"s1\",\"keyIDs\":[\"k1\",\"k2\"],\"emittedAt\":\"2026-12-19T00:00:00Z\"}\n\n")
			<-r.Context().Done()
			_ = pw.Close()
		}()
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/event-stream"}}, Body: pr}, nil
	})
	client, err := New(Config{BaseURL: "https://api.example", HTTPClient: &http.Client{Transport: rt}})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var revs []int64
	var revoked KeyRevokedEvent
	err = client.SubscribeEventsWithHandlers(ctx, 0, "", EventHandlers{
		OnRevision: func(rev int64) { revs = append(revs, rev) },
		OnKeyRevoked: func(ev KeyRevokedEvent) {
			revoked = ev
			cancel()
		},
	})
	if err != nil {
		t.Fatalf("SubscribeEventsWithHandlers: %v", err)
	}
	if len(revs) != 1 || revs[0] != 4 || revoked.FileSpaceID != "s1" || len(revoked.KeyIDs) != 2 || revoked.KeyIDs[1] != "k2" {
		t.Fatalf("unexpected events revs=%v revoked=%+v", revs, revoked)
	}
}
