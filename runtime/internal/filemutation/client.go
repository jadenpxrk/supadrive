package filemutation

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type WriteOperation string

const (
	WriteOperationCreate  WriteOperation = "create"
	WriteOperationReplace WriteOperation = "replace"
	WriteOperationDelete  WriteOperation = "delete"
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
	HTTPClient    *http.Client
	UploadLimiter UploadLimiter
}

type FileUploadRequest struct {
	Operation      WriteOperation
	DeviceID       string
	IdempotencyKey string
	BaseRevision   int64
	ItemID         string
	ParentItemID   *string
	BaseVersion    int64
	Name           string
	ContentType    string
	SizeBytes      int64
	ModifiedAt     string
	Contents       io.Reader
}

type CreateFileRequest struct {
	DeviceID       string  `json:"deviceID"`
	IdempotencyKey string  `json:"idempotencyKey"`
	BaseRevision   int64   `json:"baseRevision"`
	Kind           string  `json:"kind"`
	ParentItemID   *string `json:"parentItemID,omitempty"`
	Name           string  `json:"name"`
	ContentType    string  `json:"contentType,omitempty"`
	SizeBytes      int64   `json:"sizeBytes"`
	ChunkSizeBytes int64   `json:"chunkSizeBytes,omitempty"`
	ModifiedAt     string  `json:"modifiedAt,omitempty"`
}

type ReplaceFileRequest struct {
	DeviceID          string `json:"deviceID"`
	IdempotencyKey    string `json:"idempotencyKey"`
	BaseRevision      int64  `json:"baseRevision"`
	BaseVersion       int64  `json:"baseVersion"`
	ContentType       string `json:"contentType,omitempty"`
	SizeBytes         int64  `json:"sizeBytes"`
	ChunkSizeBytes    int64  `json:"chunkSizeBytes,omitempty"`
	ReuseChunkIndexes []int  `json:"reuseChunkIndexes,omitempty"`
	ModifiedAt        string `json:"modifiedAt,omitempty"`
}

type FinalizeUploadRequest struct {
	DeviceID       string `json:"deviceID"`
	IdempotencyKey string `json:"idempotencyKey"`
	BaseRevision   int64  `json:"baseRevision"`
}

type DeleteItemRequest struct {
	DeviceID       string
	IdempotencyKey string
	BaseRevision   int64
	ItemID         string
	BaseVersion    int64
}

type deleteItemBody struct {
	DeviceID       string `json:"deviceID"`
	IdempotencyKey string `json:"idempotencyKey"`
	BaseRevision   int64  `json:"baseRevision"`
	BaseVersion    int64  `json:"baseVersion"`
}

type DeletedMutation struct {
	Status   string `json:"status"`
	ItemID   string `json:"itemID"`
	Revision int64  `json:"revision"`
}

type ChunkUploadGrantRequest struct {
	DeviceID string `json:"deviceID"`
	Index    int    `json:"index"`
}

type CompleteChunkRequest struct {
	DeviceID       string `json:"deviceID"`
	IdempotencyKey string `json:"idempotencyKey"`
}

type Item struct {
	ID             string      `json:"id"`
	FileSpaceID    string      `json:"fileSpaceID"`
	ParentItemID   *string     `json:"parentItemID"`
	Kind           string      `json:"kind"`
	Name           string      `json:"name"`
	Version        int64       `json:"version"`
	SizeBytes      int64       `json:"sizeBytes,omitempty"`
	ContentType    string      `json:"contentType,omitempty"`
	ModifiedAt     string      `json:"modifiedAt"`
	ObjectKey      string      `json:"objectKey,omitempty"`
	UploadStatus   string      `json:"uploadStatus,omitempty"`
	ChunkSizeBytes int64       `json:"chunkSizeBytes,omitempty"`
	Chunks         []ItemChunk `json:"chunks,omitempty"`
}

type ItemChunk struct {
	Index      int    `json:"index"`
	Offset     int64  `json:"offset"`
	Length     int64  `json:"length"`
	Key        string `json:"key"`
	Status     string `json:"status,omitempty"`
	UploadedAt string `json:"uploadedAt,omitempty"`
}

type UploadGrant struct {
	ID        string            `json:"id"`
	Method    string            `json:"method"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	ObjectKey string            `json:"objectKey"`
	ExpiresAt string            `json:"expiresAt"`
}

type PreparedUpload struct {
	Status   string      `json:"status"`
	Item     Item        `json:"item"`
	Upload   UploadGrant `json:"upload"`
	Revision int64       `json:"revision,omitempty"`
}

type CommittedMutation struct {
	Status   string `json:"status"`
	Item     Item   `json:"item"`
	Revision int64  `json:"revision"`
}

type ProgressiveUploadRequest struct {
	Operation         WriteOperation
	DeviceID          string
	IdempotencyKey    string
	BaseRevision      int64
	ItemID            string
	ParentItemID      *string
	BaseVersion       int64
	Name              string
	ContentType       string
	SizeBytes         int64
	ChunkSizeBytes    int64
	ReuseChunkIndexes []int
	ModifiedAt        string
}

type ProgressiveUploadSession struct {
	ID                string `json:"id"`
	ObjectKey         string `json:"objectKey"`
	ExpectedSizeBytes int64  `json:"expectedSizeBytes"`
	ChunkSizeBytes    int64  `json:"chunkSizeBytes"`
	ChunkCount        int    `json:"chunkCount"`
	ExpiresAt         string `json:"expiresAt"`
}

type ProgressiveUpload struct {
	Status   string                   `json:"status"`
	Revision int64                    `json:"revision"`
	Item     Item                     `json:"item"`
	Upload   ProgressiveUploadSession `json:"upload"`
}

type ChunkRange struct {
	Index  int   `json:"index"`
	Offset int64 `json:"offset"`
	Length int64 `json:"length"`
}

type ChunkUploadGrant struct {
	UploadID  string            `json:"uploadID"`
	Chunk     ChunkRange        `json:"chunk"`
	Method    string            `json:"method"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	ObjectKey string            `json:"objectKey"`
	ExpiresAt string            `json:"expiresAt"`
}

type ChunkProgress struct {
	ChunkCount          int   `json:"chunkCount"`
	AvailableChunkCount int   `json:"availableChunkCount"`
	AvailableBytes      int64 `json:"availableBytes"`
}

type CommittedChunk struct {
	Status   string        `json:"status"`
	Revision int64         `json:"revision"`
	Item     Item          `json:"item"`
	Chunk    ItemChunk     `json:"chunk"`
	Progress ChunkProgress `json:"progress"`
}

type PriorityRequest struct {
	SchemaVersion      int                      `json:"schemaVersion,omitempty"`
	RequestID          string                   `json:"requestID"`
	FileID             string                   `json:"fileID"`
	Path               string                   `json:"path"`
	RequestedOffset    int64                    `json:"requestedOffset"`
	RequestedLength    int64                    `json:"requestedLength"`
	Chunks             []PriorityRequestedChunk `json:"chunks"`
	RequestingDeviceID string                   `json:"requestingDeviceID"`
	CreatedAt          string                   `json:"createdAt"`
}

type PriorityRequestedChunk struct {
	Index  int    `json:"index"`
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
	Key    string `json:"key"`
}

type PriorityRequestPublication struct {
	DeviceID       string          `json:"deviceID"`
	IdempotencyKey string          `json:"idempotencyKey"`
	Request        PriorityRequest `json:"request"`
}

type PriorityRequestResponse struct {
	Status         string `json:"status"`
	IdempotencyKey string `json:"idempotencyKey"`
	RequestID      string `json:"requestID"`
}

type RevisionEvent struct {
	FileSpaceID string `json:"fileSpaceID"`
	Revision    int64  `json:"revision"`
	EmittedAt   string `json:"emittedAt"`
}

type ConflictError struct {
	CurrentRevision int64
	CurrentVersion  int64
}

func (error ConflictError) Error() string {
	return fmt.Sprintf("filespace mutation conflict: current revision %d, current version %d", error.CurrentRevision, error.CurrentVersion)
}

type Client struct {
	baseURL       string
	sessionToken  string
	scopePath     string
	httpClient    *http.Client
	uploadLimiter UploadLimiter
}

func NewClient(config Config) (*Client, error) {
	missing := make([]string, 0, 5)
	for name, value := range map[string]string{
		"base URL": config.BaseURL, "session token": config.SessionToken, "team ID": config.TeamID,
		"workspace ID": config.WorkspaceID, "filespace ID": config.FileSpaceID,
	} {
		if strings.TrimSpace(value) == "" {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("filespace mutations require %s", strings.Join(missing, ", "))
	}
	baseURL := strings.TrimRight(strings.TrimSpace(config.BaseURL), "/")
	if _, err := url.ParseRequestURI(baseURL); err != nil {
		return nil, fmt.Errorf("parse filespace mutation base URL: %w", err)
	}
	httpClient := config.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Client{
		baseURL:      baseURL,
		sessionToken: strings.TrimSpace(config.SessionToken),
		scopePath: fmt.Sprintf(
			"/v1/teams/%s/workspaces/%s/file-spaces/%s",
			url.PathEscape(config.TeamID), url.PathEscape(config.WorkspaceID), url.PathEscape(config.FileSpaceID),
		),
		httpClient:    httpClient,
		uploadLimiter: config.UploadLimiter,
	}, nil
}

func (client *Client) CommitFile(ctx context.Context, input FileUploadRequest) (CommittedMutation, error) {
	prepared, err := client.prepare(ctx, input)
	if err != nil {
		return CommittedMutation{}, err
	}
	if prepared.Status == "committed" {
		return CommittedMutation{Status: prepared.Status, Item: prepared.Item, Revision: prepared.Revision}, nil
	}
	if err := client.upload(ctx, prepared.Upload, input.Contents); err != nil {
		return CommittedMutation{}, err
	}
	var committed CommittedMutation
	err = client.postJSON(ctx, client.scopePath+"/uploads/"+url.PathEscape(prepared.Upload.ID)+"/finalize", FinalizeUploadRequest{
		DeviceID: input.DeviceID, IdempotencyKey: input.IdempotencyKey + "-finalize", BaseRevision: input.BaseRevision,
	}, &committed, http.StatusOK)
	return committed, err
}

// PrepareProgressiveUpload registers a file mutation whose item becomes
// visible with uploadStatus "uploading" before any content is uploaded.
// Replays of an already-finalized upload come back with status "committed".
func (client *Client) PrepareProgressiveUpload(ctx context.Context, input ProgressiveUploadRequest) (ProgressiveUpload, error) {
	if input.ChunkSizeBytes <= 0 {
		return ProgressiveUpload{}, errors.New("progressive upload requires a positive chunk size")
	}
	var path string
	var body any
	switch input.Operation {
	case WriteOperationCreate:
		path = client.scopePath + "/items"
		body = CreateFileRequest{
			DeviceID: input.DeviceID, IdempotencyKey: input.IdempotencyKey, BaseRevision: input.BaseRevision,
			Kind: "file", ParentItemID: input.ParentItemID, Name: input.Name, ContentType: input.ContentType,
			SizeBytes: input.SizeBytes, ChunkSizeBytes: input.ChunkSizeBytes, ModifiedAt: input.ModifiedAt,
		}
	case WriteOperationReplace:
		if input.ItemID == "" || input.BaseVersion <= 0 {
			return ProgressiveUpload{}, errors.New("progressive replacement requires item ID and base version")
		}
		path = client.scopePath + "/items/" + url.PathEscape(input.ItemID) + "/uploads"
		body = ReplaceFileRequest{
			DeviceID: input.DeviceID, IdempotencyKey: input.IdempotencyKey, BaseRevision: input.BaseRevision,
			BaseVersion: input.BaseVersion, ContentType: input.ContentType,
			SizeBytes: input.SizeBytes, ChunkSizeBytes: input.ChunkSizeBytes,
			ReuseChunkIndexes: input.ReuseChunkIndexes, ModifiedAt: input.ModifiedAt,
		}
	default:
		return ProgressiveUpload{}, fmt.Errorf("unsupported write operation %q", input.Operation)
	}
	var prepared ProgressiveUpload
	if err := client.requestJSON(ctx, http.MethodPost, path, body, &prepared, http.StatusCreated, http.StatusOK); err != nil {
		return ProgressiveUpload{}, err
	}
	if prepared.Status == "committed" && prepared.Revision > 0 && prepared.Item.ID != "" {
		return prepared, nil
	}
	if prepared.Status != "uploading" || prepared.Revision <= 0 || prepared.Item.ID == "" ||
		prepared.Upload.ID == "" || prepared.Upload.ObjectKey == "" || prepared.Upload.ChunkSizeBytes <= 0 {
		return ProgressiveUpload{}, errors.New("filespace mutation returned an invalid progressive upload")
	}
	return prepared, nil
}

func (client *Client) RequestChunkUploadGrant(ctx context.Context, deviceID, uploadID string, index int) (ChunkUploadGrant, error) {
	var grant ChunkUploadGrant
	err := client.postJSON(ctx, client.scopePath+"/uploads/"+url.PathEscape(uploadID)+"/chunks",
		ChunkUploadGrantRequest{DeviceID: deviceID, Index: index}, &grant, http.StatusOK)
	if err != nil {
		return ChunkUploadGrant{}, err
	}
	if grant.Method == "" || grant.URL == "" || grant.Chunk.Length <= 0 {
		return ChunkUploadGrant{}, errors.New("filespace mutation returned an invalid chunk upload grant")
	}
	return grant, nil
}

func (client *Client) UploadChunk(ctx context.Context, grant ChunkUploadGrant, contents []byte) error {
	return client.upload(ctx, UploadGrant{
		ID: grant.UploadID, Method: grant.Method, URL: grant.URL,
		Headers: grant.Headers, ObjectKey: grant.ObjectKey, ExpiresAt: grant.ExpiresAt,
	}, bytes.NewReader(contents))
}

func (client *Client) CompleteChunkUpload(ctx context.Context, deviceID, uploadID string, index int, idempotencyKey string) (CommittedChunk, error) {
	var committed CommittedChunk
	err := client.postJSON(ctx,
		client.scopePath+"/uploads/"+url.PathEscape(uploadID)+"/chunks/"+strconv.Itoa(index)+"/complete",
		CompleteChunkRequest{DeviceID: deviceID, IdempotencyKey: idempotencyKey}, &committed, http.StatusOK)
	if err != nil {
		return CommittedChunk{}, err
	}
	if committed.Status != "committed" || committed.Revision <= 0 {
		return CommittedChunk{}, errors.New("filespace mutation returned an invalid chunk commit")
	}
	return committed, nil
}

func (client *Client) FinalizeUpload(ctx context.Context, deviceID, uploadID, idempotencyKey string, baseRevision int64) (CommittedMutation, error) {
	var committed CommittedMutation
	err := client.postJSON(ctx, client.scopePath+"/uploads/"+url.PathEscape(uploadID)+"/finalize", FinalizeUploadRequest{
		DeviceID: deviceID, IdempotencyKey: idempotencyKey, BaseRevision: baseRevision,
	}, &committed, http.StatusOK)
	if err != nil {
		return CommittedMutation{}, err
	}
	if committed.Status != "committed" || committed.Revision <= 0 || committed.Item.ID == "" {
		return CommittedMutation{}, errors.New("filespace mutation returned an invalid committed item")
	}
	return committed, nil
}

func (client *Client) DeleteItem(ctx context.Context, input DeleteItemRequest) (DeletedMutation, error) {
	if strings.TrimSpace(input.ItemID) == "" {
		return DeletedMutation{}, errors.New("filespace delete requires an item ID")
	}
	if input.BaseVersion <= 0 {
		return DeletedMutation{}, errors.New("filespace delete requires a base version")
	}
	var deleted DeletedMutation
	err := client.postJSON(ctx, client.scopePath+"/items/"+url.PathEscape(input.ItemID)+"/delete", deleteItemBody{
		DeviceID: input.DeviceID, IdempotencyKey: input.IdempotencyKey, BaseRevision: input.BaseRevision, BaseVersion: input.BaseVersion,
	}, &deleted, http.StatusOK)
	if err != nil {
		if isItemNotFound(err) {
			return DeletedMutation{Status: "committed", ItemID: input.ItemID, Revision: input.BaseRevision}, nil
		}
		return DeletedMutation{}, err
	}
	if deleted.Status != "committed" || deleted.ItemID == "" {
		return DeletedMutation{}, errors.New("filespace mutation returned an invalid deleted item")
	}
	return deleted, nil
}

func (client *Client) PublishPriorityRequest(
	ctx context.Context,
	deviceID string,
	idempotencyKey string,
	priorityRequest PriorityRequest,
) (PriorityRequestResponse, error) {
	var response PriorityRequestResponse
	err := client.requestJSON(ctx, http.MethodPost, client.scopePath+"/priority-requests", PriorityRequestPublication{
		DeviceID: deviceID, IdempotencyKey: idempotencyKey, Request: priorityRequest,
	}, &response, http.StatusCreated, http.StatusOK)
	return response, err
}

func (client *Client) SubscribeRevisions(ctx context.Context, after int64, onRevision func(RevisionEvent)) error {
	if after < 0 {
		return errors.New("filespace revision subscription requires a non-negative revision")
	}
	if onRevision == nil {
		return errors.New("filespace revision subscription requires a callback")
	}
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		client.baseURL+client.scopePath+"/events?after="+strconv.FormatInt(after, 10),
		nil,
	)
	if err != nil {
		return fmt.Errorf("create filespace revision subscription: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+client.sessionToken)
	request.Header.Set("Accept", "text/event-stream")
	response, err := client.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("subscribe to filespace revisions: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		message, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf("subscribe to filespace revisions: %s: %s", response.Status, strings.TrimSpace(string(message)))
	}

	var eventName string
	var data []string
	dispatch := func() error {
		defer func() {
			eventName = ""
			data = nil
		}()
		if eventName != "revision" {
			return nil
		}
		var event RevisionEvent
		if err := json.Unmarshal([]byte(strings.Join(data, "\n")), &event); err != nil {
			return fmt.Errorf("decode filespace revision event: %w", err)
		}
		if event.FileSpaceID == "" || event.Revision <= 0 {
			return errors.New("filespace revision event is invalid")
		}
		onRevision(event)
		return nil
	}

	scanner := bufio.NewScanner(response.Body)
	for scanner.Scan() {
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if line == "" {
			if err := dispatch(); err != nil {
				return err
			}
			continue
		}
		if strings.HasPrefix(line, "event:") {
			eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		}
		if strings.HasPrefix(line, "data:") {
			data = append(data, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("read filespace revision subscription: %w", err)
	}
	if err := dispatch(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return io.EOF
}

func (client *Client) prepare(ctx context.Context, input FileUploadRequest) (PreparedUpload, error) {
	var path string
	var body any
	switch input.Operation {
	case WriteOperationCreate:
		path = client.scopePath + "/items"
		body = CreateFileRequest{
			DeviceID: input.DeviceID, IdempotencyKey: input.IdempotencyKey, BaseRevision: input.BaseRevision,
			Kind: "file", ParentItemID: input.ParentItemID, Name: input.Name, ContentType: input.ContentType,
			SizeBytes: input.SizeBytes, ModifiedAt: input.ModifiedAt,
		}
	case WriteOperationReplace:
		if input.ItemID == "" || input.BaseVersion <= 0 {
			return PreparedUpload{}, errors.New("replacement upload requires item ID and base version")
		}
		path = client.scopePath + "/items/" + url.PathEscape(input.ItemID) + "/uploads"
		body = ReplaceFileRequest{
			DeviceID: input.DeviceID, IdempotencyKey: input.IdempotencyKey, BaseRevision: input.BaseRevision,
			BaseVersion: input.BaseVersion, ContentType: input.ContentType, SizeBytes: input.SizeBytes, ModifiedAt: input.ModifiedAt,
		}
	default:
		return PreparedUpload{}, fmt.Errorf("unsupported write operation %q", input.Operation)
	}
	var prepared PreparedUpload
	if err := client.postJSON(ctx, path, body, &prepared, http.StatusCreated); err != nil {
		return PreparedUpload{}, err
	}
	if prepared.Status == "committed" && prepared.Revision > 0 && prepared.Item.ID != "" {
		return prepared, nil
	}
	if prepared.Status != "uploading" || prepared.Upload.ID == "" || prepared.Upload.URL == "" {
		return PreparedUpload{}, errors.New("filespace mutation returned an invalid upload grant")
	}
	return prepared, nil
}

func (client *Client) upload(ctx context.Context, grant UploadGrant, contents io.Reader) error {
	if contents == nil {
		return errors.New("filespace mutation upload requires contents")
	}
	if client.uploadLimiter != nil {
		contents = client.uploadLimiter.Reader(contents)
	}
	request, err := http.NewRequestWithContext(ctx, grant.Method, grant.URL, contents)
	if err != nil {
		return fmt.Errorf("create filespace upload request: %w", err)
	}
	for name, value := range grant.Headers {
		request.Header.Set(name, value)
	}
	if contentLength := strings.TrimSpace(request.Header.Get("Content-Length")); contentLength != "" {
		parsed, err := strconv.ParseInt(contentLength, 10, 64)
		if err != nil || parsed < 0 {
			return fmt.Errorf("filespace mutation upload has invalid Content-Length %q", contentLength)
		}
		request.ContentLength = parsed
	}
	response, err := client.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("upload filespace contents: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		message, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf("upload filespace contents: %s: %s", response.Status, strings.TrimSpace(string(message)))
	}
	return nil
}

func (client *Client) postJSON(ctx context.Context, path string, body any, result any, expectedStatus int) error {
	return client.requestJSON(ctx, http.MethodPost, path, body, result, expectedStatus)
}

func isItemNotFound(err error) bool {
	if err == nil {
		return false
	}
	message := err.Error()
	return strings.Contains(message, "404") && (strings.Contains(message, "item_not_found") || strings.Contains(message, "item not found") || strings.Contains(message, "resource not found"))
}

func (client *Client) requestJSON(ctx context.Context, method, path string, body any, result any, expectedStatuses ...int) error {
	data, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("encode filespace mutation request: %w", err)
	}
	request, err := http.NewRequestWithContext(ctx, method, client.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("create filespace mutation request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+client.sessionToken)
	request.Header.Set("Content-Type", "application/json")
	response, err := client.httpClient.Do(request)
	if err != nil {
		return fmt.Errorf("request filespace mutation: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusConflict {
		var conflict struct {
			Error           string `json:"error"`
			Code            string `json:"code"`
			CurrentRevision int64  `json:"currentRevision"`
			CurrentVersion  int64  `json:"currentVersion"`
		}
		_ = json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&conflict)
		if conflict.Code == "revision_conflict" || conflict.Code == "version_conflict" ||
			(conflict.Code == "" && conflict.Error == "version conflict") {
			return ConflictError{CurrentRevision: conflict.CurrentRevision, CurrentVersion: conflict.CurrentVersion}
		}
		code := conflict.Code
		if code == "" {
			code = "conflict"
		}
		message := conflict.Error
		if message == "" {
			message = response.Status
		}
		return fmt.Errorf("filespace mutation rejected: %s: %s", code, message)
	}
	accepted := false
	for _, expectedStatus := range expectedStatuses {
		accepted = accepted || response.StatusCode == expectedStatus
	}
	if !accepted {
		message, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return fmt.Errorf("request filespace mutation: %s: %s", response.Status, strings.TrimSpace(string(message)))
	}
	if err := json.NewDecoder(response.Body).Decode(result); err != nil {
		return fmt.Errorf("decode filespace mutation response: %w", err)
	}
	return nil
}
