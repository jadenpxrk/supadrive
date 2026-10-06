package storagegrant

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestClientReadsAuthenticatedObjectRange(t *testing.T) {
	var logs bytes.Buffer
	previousOutput := log.Writer()
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(previousOutput) })
	var issued Request
	signed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Range"); got != "bytes=8-11" {
			t.Fatalf("Range = %q, want bytes=8-11", got)
		}
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte("data"))
	}))
	defer signed.Close()

	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer session-token" {
			t.Fatalf("Authorization = %q", got)
		}
		if err := json.NewDecoder(r.Body).Decode(&issued); err != nil {
			t.Fatal(err)
		}
		_ = json.NewEncoder(w).Encode(Response{
			Method: http.MethodGet, URL: signed.URL + "?X-Amz-Signature=private-signature",
			Headers: map[string]string{}, Bucket: "bucket-a",
			ObjectKey: "tenants/team-a/workspace-a/filespace-a/objects/video.mov",
		})
	}))
	defer api.Close()

	client, err := New(Config{
		BaseURL:      api.URL,
		SessionToken: "session-token",
		TeamID:       "team-a",
		WorkspaceID:  "workspace-a",
		FileSpaceID:  "filespace-a",
		DeviceID:     "windows-a",
		ControlKey:   "tenants/team-a/workspace-a/filespace-a/control.json",
		ObjectPrefix: "tenants/team-a/workspace-a/filespace-a/objects",
		HTTPClient:   api.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	data, err := client.ReadRange(context.Background(), "tenants/team-a/workspace-a/filespace-a/objects/video.mov", 8, 4)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "data" {
		t.Fatalf("data = %q, want data", string(data))
	}
	if issued.Target != "object" || issued.RelativePath != "video.mov" || issued.Operation != "download" {
		t.Fatalf("grant request = %#v", issued)
	}
	if !strings.Contains(logs.String(), `s3 range request bucket="bucket-a" key="tenants/team-a/workspace-a/filespace-a/objects/video.mov" offset=8 length=4 range="bytes=8-11"`) {
		t.Fatal("range log is missing the object identity or byte range")
	}
	for _, secret := range []string{"session-token", signed.URL, "private-signature"} {
		if strings.Contains(logs.String(), secret) {
			t.Fatal("range log contains a session token or signed URL")
		}
	}
}

func TestClientMapsControlAndObjectKeys(t *testing.T) {
	client, err := New(Config{
		BaseURL:      "https://api.supadrive.test",
		SessionToken: "session-token",
		TeamID:       "team-a",
		WorkspaceID:  "workspace-a",
		FileSpaceID:  "filespace-a",
		DeviceID:     "windows-a",
		ControlKey:   "tenants/team-a/workspace-a/filespace-a/control.json",
		PriorityKey:  "tenants/team-a/workspace-a/filespace-a/priority.json",
		ObjectPrefix: "tenants/team-a/workspace-a/filespace-a/objects",
	})
	if err != nil {
		t.Fatal(err)
	}
	if target, _, err := client.TargetForKey("/tenants/team-a/workspace-a/filespace-a/control.json"); err != nil || target != "control" {
		t.Fatalf("control target = %q, err = %v", target, err)
	}
	if target, relative, err := client.TargetForKey("tenants/team-a/workspace-a/filespace-a/objects/folder/file.mov"); err != nil || target != "object" || relative != "folder/file.mov" {
		t.Fatalf("object target = %q relative = %q err = %v", target, relative, err)
	}
}

func TestClientRejectsPriorityStorageGrantUploads(t *testing.T) {
	client, err := New(Config{
		BaseURL: "https://api.supadrive.test", SessionToken: "session-token",
		TeamID: "team-a", WorkspaceID: "workspace-a", FileSpaceID: "filespace-a", DeviceID: "mac-a",
		ControlKey: "scope/control.json", PriorityKey: "scope/priority.json", ObjectPrefix: "scope/objects",
	})
	if err != nil {
		t.Fatal(err)
	}
	err = client.PutObject(context.Background(), "bucket", "scope/priority.json", "application/vnd.supadrive.priority+json", []byte("{}"))
	if err == nil || !strings.Contains(err.Error(), "dedicated priority API") {
		t.Fatalf("error = %v, want dedicated priority API rejection", err)
	}
}
