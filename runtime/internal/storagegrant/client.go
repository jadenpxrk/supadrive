package storagegrant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"supadrive/internal/logging"
	"supadrive/internal/syncworker"
)

// pincache.RateLimiter satisfies this; a nil implementation must pass the reader through.
type UploadLimiter interface {
	Reader(reader io.Reader) io.Reader
}

type Config struct {
	BaseURL       string
	SessionToken  string
	TeamID        string
	WorkspaceID   string
	FileSpaceID   string
	DeviceID      string
	ControlKey    string
	PriorityKey   string
	ObjectPrefix  string
	HTTPClient    *http.Client
	UploadLimiter UploadLimiter
}

type Request struct {
	TeamID           string `json:"teamID"`
	WorkspaceID      string `json:"workspaceID"`
	FileSpaceID      string `json:"fileSpaceID"`
	DeviceID         string `json:"deviceID"`
	Target           string `json:"target"`
	Operation        string `json:"operation"`
	RelativePath     string `json:"relativePath,omitempty"`
	ContentType      string `json:"contentType,omitempty"`
	ExpiresInSeconds int    `json:"expiresInSeconds,omitempty"`
}

type Response struct {
	Method    string            `json:"method"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	Bucket    string            `json:"bucket"`
	ObjectKey string            `json:"objectKey"`
	ExpiresAt string            `json:"expiresAt"`
}

type Client struct {
	baseURL       string
	sessionToken  string
	teamID        string
	workspaceID   string
	fileSpaceID   string
	deviceID      string
	controlKey    string
	priorityKey   string
	objectPrefix  string
	httpClient    *http.Client
	uploadLimiter UploadLimiter
}

func New(config Config) (*Client, error) {
	missing := missingConfig(config)
	if len(missing) > 0 {
		return nil, fmt.Errorf("storage grants require %s", strings.Join(missing, ", "))
	}
	httpClient := config.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Client{
		baseURL:       strings.TrimRight(strings.TrimSpace(config.BaseURL), "/"),
		sessionToken:  strings.TrimSpace(config.SessionToken),
		teamID:        strings.TrimSpace(config.TeamID),
		workspaceID:   strings.TrimSpace(config.WorkspaceID),
		fileSpaceID:   strings.TrimSpace(config.FileSpaceID),
		deviceID:      strings.TrimSpace(config.DeviceID),
		controlKey:    normalizeKey(config.ControlKey),
		priorityKey:   normalizeKey(config.PriorityKey),
		objectPrefix:  normalizeKey(config.ObjectPrefix),
		httpClient:    httpClient,
		uploadLimiter: config.UploadLimiter,
	}, nil
}

func missingConfig(config Config) []string {
	values := []struct {
		name  string
		value string
	}{
		{"API base URL", config.BaseURL},
		{"session token", config.SessionToken},
		{"team ID", config.TeamID},
		{"workspace ID", config.WorkspaceID},
		{"filespace ID", config.FileSpaceID},
		{"device ID", config.DeviceID},
		{"control key", config.ControlKey},
		{"object prefix", config.ObjectPrefix},
	}
	var missing []string
	for _, value := range values {
		if strings.TrimSpace(value.value) == "" {
			missing = append(missing, value.name)
		}
	}
	return missing
}

func (client *Client) HeadObject(ctx context.Context, _bucket, key string) (syncworker.ObjectHead, error) {
	grant, err := client.issue(ctx, "head", key, "", time.Hour)
	if err != nil {
		return syncworker.ObjectHead{}, err
	}
	response, err := client.signedRequest(ctx, grant, nil, "")
	if err != nil {
		return syncworker.ObjectHead{}, err
	}
	_ = response.Body.Close()
	return syncworker.ObjectHead{ETag: strings.Trim(strings.TrimSpace(response.Header.Get("ETag")), "\"")}, nil
}

func (client *Client) GetObject(ctx context.Context, _bucket, key string) ([]byte, error) {
	grant, err := client.issue(ctx, "download", key, "", time.Hour)
	if err != nil {
		return nil, err
	}
	response, err := client.signedRequest(ctx, grant, nil, "")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	return io.ReadAll(response.Body)
}

func (client *Client) PutObject(ctx context.Context, _bucket, key, contentType string, data []byte) error {
	grant, err := client.issue(ctx, "upload", key, contentType, time.Hour)
	if err != nil {
		return err
	}
	body := io.Reader(bytes.NewReader(data))
	if client.uploadLimiter != nil {
		body = client.uploadLimiter.Reader(body)
	}
	response, err := client.signedRequestWithLength(ctx, grant, body, "", int64(len(data)))
	if err != nil {
		return err
	}
	_ = response.Body.Close()
	return nil
}

func (client *Client) ReadRange(ctx context.Context, key string, offset int64, length int) ([]byte, error) {
	if offset < 0 || length < 0 {
		return nil, errors.New("storage grant range must be non-negative")
	}
	if length == 0 {
		return nil, nil
	}
	grant, err := client.issue(ctx, "download", key, "", time.Hour)
	if err != nil {
		return nil, err
	}
	rangeHeader := fmt.Sprintf("bytes=%d-%d", offset, offset+int64(length)-1)
	logging.LogRangeRequest(nil, grant.Bucket, grant.ObjectKey, offset, length, rangeHeader)
	response, err := client.signedRequest(ctx, grant, nil, rangeHeader)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	return io.ReadAll(response.Body)
}

func (client *Client) PresignGetObject(ctx context.Context, _bucket, key string, expires time.Duration) (string, error) {
	grant, err := client.issue(ctx, "download", key, "", expires)
	if err != nil {
		return "", err
	}
	return grant.URL, nil
}

func (client *Client) TargetForKey(key string) (string, string, error) {
	normalizedKey := normalizeKey(key)
	if normalizedKey == client.controlKey {
		return "control", "", nil
	}
	if client.priorityKey != "" && normalizedKey == client.priorityKey {
		return "priority", "", nil
	}
	prefix := client.objectPrefix + "/"
	if strings.HasPrefix(normalizedKey, prefix) {
		relativePath := strings.TrimPrefix(normalizedKey, prefix)
		if relativePath != "" {
			return "object", relativePath, nil
		}
	}
	return "", "", fmt.Errorf("storage grant key %q is outside the filespace object prefix", normalizedKey)
}

func (client *Client) issue(ctx context.Context, operation, key, contentType string, expires time.Duration) (Response, error) {
	target, relativePath, err := client.TargetForKey(key)
	if err != nil {
		return Response{}, err
	}
	if target == "priority" && operation == "upload" {
		return Response{}, errors.New("priority publication requires the dedicated priority API")
	}
	body, err := json.Marshal(Request{
		TeamID:           client.teamID,
		WorkspaceID:      client.workspaceID,
		FileSpaceID:      client.fileSpaceID,
		DeviceID:         client.deviceID,
		Target:           target,
		Operation:        operation,
		RelativePath:     relativePath,
		ContentType:      contentType,
		ExpiresInSeconds: expiresInSeconds(expires),
	})
	if err != nil {
		return Response{}, fmt.Errorf("encode storage grant request: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, client.baseURL+"/v1/storage/grants", bytes.NewReader(body))
	if err != nil {
		return Response{}, fmt.Errorf("create storage grant request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+client.sessionToken)
	request.Header.Set("Content-Type", "application/json")
	response, err := client.httpClient.Do(request)
	if err != nil {
		return Response{}, fmt.Errorf("request storage grant: %w", err)
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 4096))
	if err != nil {
		return Response{}, fmt.Errorf("read storage grant response: %w", err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return Response{}, fmt.Errorf("request storage grant: %s: %s", response.Status, strings.TrimSpace(string(responseBody)))
	}
	var grant Response
	if err := json.Unmarshal(responseBody, &grant); err != nil {
		return Response{}, fmt.Errorf("decode storage grant response: %w", err)
	}
	return grant, nil
}

func (client *Client) signedRequest(ctx context.Context, grant Response, body io.Reader, rangeHeader string) (*http.Response, error) {
	return client.signedRequestWithLength(ctx, grant, body, rangeHeader, -1)
}

func (client *Client) signedRequestWithLength(ctx context.Context, grant Response, body io.Reader, rangeHeader string, contentLength int64) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, grant.Method, grant.URL, body)
	if err != nil {
		return nil, fmt.Errorf("create signed storage request: %w", err)
	}
	// Throttled bodies hide their length from net/http; restore it so S3
	// receives a Content-Length instead of chunked encoding.
	if contentLength >= 0 {
		request.ContentLength = contentLength
	}
	for name, value := range grant.Headers {
		request.Header.Set(name, value)
	}
	if rangeHeader != "" {
		request.Header.Set("Range", rangeHeader)
	}
	response, err := client.httpClient.Do(request)
	if err != nil {
		return nil, fmt.Errorf("use signed storage grant: %w", err)
	}
	if response.StatusCode == http.StatusNotFound || (grant.Method == http.MethodHead && response.StatusCode == http.StatusForbidden) {
		_ = response.Body.Close()
		return nil, syncworker.ErrObjectNotFound
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		responseBody, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		_ = response.Body.Close()
		return nil, fmt.Errorf("use signed storage grant: %s: %s", response.Status, strings.TrimSpace(string(responseBody)))
	}
	return response, nil
}

func expiresInSeconds(expires time.Duration) int {
	seconds := int(expires.Seconds())
	if seconds < 60 {
		return 60
	}
	if seconds > 3600 {
		return 3600
	}
	return seconds
}

func normalizeKey(key string) string {
	return strings.Trim(strings.TrimSpace(key), "/")
}
