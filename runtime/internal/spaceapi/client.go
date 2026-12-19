package spaceapi

import (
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

var ErrUnsupported = errors.New("spaceapi: unsupported operation")

type Backend interface {
	KeyMe(ctx context.Context) (*AccessKeyMe, error)
	Tree(ctx context.Context, path, branch, cursor string, limit int) (*TreeResponse, error)
	Stat(ctx context.Context, path, branch string) (*StatResponse, error)
	ContentURL(ctx context.Context, path, branch string) (*ContentURLResponse, error)
	FetchContent(ctx context.Context, targetURL string, offset, length int64) ([]byte, error)
	PutContent(ctx context.Context, path, branch string, body io.Reader, contentType string, mode *uint32, mkdirs bool) (*CommitResult, error)
	PrepareUpload(ctx context.Context, req PrepareUploadRequest) (*UploadGrant, error)
	PutPresigned(ctx context.Context, grant *UploadGrant, reader io.Reader, size int64) error
	FinalizeUpload(ctx context.Context, uploadID string, req FinalizeUploadRequest) (*CommitResult, error)
	Mkdir(ctx context.Context, path, branch string, parents bool, mode *uint32) (*CommitResult, error)
	Symlink(ctx context.Context, path, target, branch string, parents bool, mode *uint32) (*CommitResult, error)
	Rename(ctx context.Context, fromPath, toPath, branch string, replace bool) (*CommitResult, error)
	Delete(ctx context.Context, path, branch string, recursive bool) (*DeleteResponse, error)
	Batch(ctx context.Context, branch string, ops []BatchOperation) (*BatchResponse, error)
	Changes(ctx context.Context, teamID, workspaceID, fileSpaceID string, after int64, limit int) (*ChangesResponse, error)
}

type Config struct {
	BaseURL     string
	Token       string
	TeamID      string
	WorkspaceID string
	FileSpaceID string
	HTTPClient  *http.Client
}

type Client struct {
	baseURL     string
	token       string
	teamID      string
	workspaceID string
	fileSpaceID string
	httpClient  *http.Client
}

func New(cfg Config) (*Client, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if baseURL == "" {
		return nil, fmt.Errorf("spaceapi: base URL is required")
	}
	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Client{
		baseURL:     baseURL,
		token:       strings.TrimSpace(cfg.Token),
		teamID:      strings.TrimSpace(cfg.TeamID),
		workspaceID: strings.TrimSpace(cfg.WorkspaceID),
		fileSpaceID: strings.TrimSpace(cfg.FileSpaceID),
		httpClient:  httpClient,
	}, nil
}

func (c *Client) KeyMe(ctx context.Context) (*AccessKeyMe, error) {
	var out AccessKeyMe
	if err := c.doJSON(ctx, http.MethodGet, "/v1/keys/me", nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Tree(ctx context.Context, path, branch, cursor string, limit int) (*TreeResponse, error) {
	q := url.Values{}
	if path == "" {
		path = "/"
	}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	var out TreeResponse
	if err := c.doJSON(ctx, http.MethodGet, "/v1/files/tree", q, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Stat(ctx context.Context, path, branch string) (*StatResponse, error) {
	q := url.Values{}
	if path == "" {
		path = "/"
	}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	var out StatResponse
	if err := c.doJSON(ctx, http.MethodGet, "/v1/files/stat", q, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) ContentURL(ctx context.Context, path, branch string) (*ContentURLResponse, error) {
	q := url.Values{}
	q.Set("path", path)
	q.Set("redirect", "false")
	if branch != "" {
		q.Set("branch", branch)
	}
	req, err := c.newRequest(ctx, http.MethodGet, "/v1/files/content", q, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil, parseAPIError(resp)
	}
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if strings.Contains(ct, "application/json") || (len(data) > 0 && data[0] == '{') {
		var out ContentURLResponse
		if err := json.Unmarshal(data, &out); err == nil && out.URL != "" {
			return &out, nil
		}
	}
	return &ContentURLResponse{RawBytes: data}, nil
}

func (c *Client) FetchContent(ctx context.Context, targetURL string, offset, length int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	if length > 0 {
		end := offset + length - 1
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", offset, end))
	} else if offset > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		return []byte{}, nil
	}
	if resp.StatusCode >= 300 {
		return nil, parseAPIError(resp)
	}
	return io.ReadAll(resp.Body)
}

func (c *Client) PutContent(ctx context.Context, path, branch string, body io.Reader, contentType string, mode *uint32, mkdirs bool) (*CommitResult, error) {
	q := url.Values{}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	q.Set("mkdirs", strconv.FormatBool(mkdirs))
	if mode != nil {
		q.Set("mode", strconv.FormatUint(uint64(*mode), 10))
	}
	req, err := c.newRequest(ctx, http.MethodPut, "/v1/files/content", q, body)
	if err != nil {
		return nil, err
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	req.Header.Set("Content-Type", contentType)
	var out CommitResult
	if err := c.do(req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) PrepareUpload(ctx context.Context, req PrepareUploadRequest) (*UploadGrant, error) {
	var out UploadGrant
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/uploads/prepare", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) PrepareSlab(ctx context.Context, sizeBytes int64, branch string) (*SlabGrant, error) {
	var out SlabGrant
	req := PrepareSlabRequest{
		SizeBytes:   sizeBytes,
		ContentType: "application/octet-stream",
		Branch:      branch,
	}
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/slabs/prepare", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) EncryptionKey(ctx context.Context) (*EncryptionKeyInfo, error) {
	var out EncryptionKeyInfo
	if err := c.doJSON(ctx, http.MethodGet, "/v1/files/encryption/key", nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) PutPresigned(ctx context.Context, grant *UploadGrant, reader io.Reader, size int64) error {
	method := strings.TrimSpace(grant.Method)
	if method == "" {
		method = http.MethodPut
	}
	req, err := http.NewRequestWithContext(ctx, method, grant.URL, reader)
	if err != nil {
		return err
	}
	if size >= 0 {
		req.ContentLength = size
	}
	for k, v := range grant.Headers {
		req.Header.Set(k, v)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return parseAPIError(resp)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return nil
}

func (c *Client) FinalizeUpload(ctx context.Context, uploadID string, req FinalizeUploadRequest) (*CommitResult, error) {
	var out CommitResult
	path := "/v1/files/uploads/" + url.PathEscape(uploadID) + "/finalize"
	if err := c.doJSON(ctx, http.MethodPost, path, nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Mkdir(ctx context.Context, path, branch string, parents bool, mode *uint32) (*CommitResult, error) {
	var out CommitResult
	req := MkdirRequest{Path: path, Parents: parents, Mode: mode, Branch: branch}
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/mkdir", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Symlink(ctx context.Context, path, target, branch string, parents bool, mode *uint32) (*CommitResult, error) {
	var out CommitResult
	req := SymlinkRequest{Path: path, Target: target, Parents: parents, Mode: mode, Branch: branch}
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/symlink", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Rename(ctx context.Context, fromPath, toPath, branch string, replace bool) (*CommitResult, error) {
	var out CommitResult
	req := RenameRequest{FromPath: fromPath, ToPath: toPath, Replace: replace, Branch: branch}
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/rename", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Delete(ctx context.Context, path, branch string, recursive bool) (*DeleteResponse, error) {
	q := url.Values{}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	q.Set("recursive", strconv.FormatBool(recursive))
	var out DeleteResponse
	if err := c.doJSON(ctx, http.MethodDelete, "/v1/files", q, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Batch(ctx context.Context, branch string, ops []BatchOperation) (*BatchResponse, error) {
	var out BatchResponse
	req := BatchRequest{Branch: branch, Operations: ops}
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/batch", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) ListBranches(ctx context.Context) (*ListBranchesResponse, error) {
	var out ListBranchesResponse
	if err := c.doJSON(ctx, http.MethodGet, "/v1/branches", nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) CreateBranch(ctx context.Context, req CreateBranchRequest) (*BranchSummary, error) {
	var out BranchSummary
	if err := c.doJSON(ctx, http.MethodPost, "/v1/branches", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) LandBranch(ctx context.Context, branchID string, req LandBranchRequest) (*LandBranchResult, error) {
	var out LandBranchResult
	path := "/v1/branches/" + url.PathEscape(branchID) + "/land"
	if err := c.doJSON(ctx, http.MethodPost, path, nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) DeleteBranch(ctx context.Context, branchID string) (*DeleteBranchResponse, error) {
	var out DeleteBranchResponse
	path := "/v1/branches/" + url.PathEscape(branchID)
	if err := c.doJSON(ctx, http.MethodDelete, path, nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) ListVersions(ctx context.Context, path, branch string, limit int) (*ListVersionsResponse, error) {
	q := url.Values{}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	var out ListVersionsResponse
	if err := c.doJSON(ctx, http.MethodGet, "/v1/files/versions", q, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) RevertVersion(ctx context.Context, path, branch string, version int) (*CommitResult, error) {
	var out CommitResult
	req := RevertVersionRequest{Path: path, Version: version, Branch: branch}
	if err := c.doJSON(ctx, http.MethodPost, "/v1/files/revert", nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) ListKeys(ctx context.Context, teamID, workspaceID, fileSpaceID string) (*ListKeysResponse, error) {
	var out ListKeysResponse
	path := spacePathPrefix(teamID, workspaceID, fileSpaceID) + "/keys"
	if err := c.doJSON(ctx, http.MethodGet, path, nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) CreateKey(ctx context.Context, teamID, workspaceID, fileSpaceID string, req CreateKeyRequest) (*CreatedAccessKey, error) {
	var out CreatedAccessKey
	path := spacePathPrefix(teamID, workspaceID, fileSpaceID) + "/keys"
	if err := c.doJSON(ctx, http.MethodPost, path, nil, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) RevokeKey(ctx context.Context, teamID, workspaceID, fileSpaceID, keyID string) (*RevokeKeyResponse, error) {
	var out RevokeKeyResponse
	path := spacePathPrefix(teamID, workspaceID, fileSpaceID) + "/keys/" + url.PathEscape(keyID)
	if err := c.doJSON(ctx, http.MethodDelete, path, nil, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Changes(ctx context.Context, teamID, workspaceID, fileSpaceID string, after int64, limit int) (*ChangesResponse, error) {
	q := url.Values{}
	q.Set("after", strconv.FormatInt(after, 10))
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	var out ChangesResponse
	path := spacePathPrefix(teamID, workspaceID, fileSpaceID) + "/changes"
	if err := c.doJSON(ctx, http.MethodGet, path, q, nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func spacePathPrefix(teamID, workspaceID, fileSpaceID string) string {
	return "/v1/teams/" + url.PathEscape(teamID) +
		"/workspaces/" + url.PathEscape(workspaceID) +
		"/file-spaces/" + url.PathEscape(fileSpaceID)
}

func (c *Client) doJSON(ctx context.Context, method, path string, query url.Values, body any, out any) error {
	var reader io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(buf)
	}
	req, err := c.newRequest(ctx, method, path, query, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return c.do(req, out)
}

func (c *Client) newRequest(ctx context.Context, method, path string, query url.Values, body io.Reader) (*http.Request, error) {
	fullURL := c.baseURL + path
	if len(query) > 0 {
		fullURL += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, fullURL, body)
	if err != nil {
		return nil, err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if c.teamID != "" {
		req.Header.Set("X-Supadrive-Team-Id", c.teamID)
	}
	if c.workspaceID != "" {
		req.Header.Set("X-Supadrive-Workspace-Id", c.workspaceID)
	}
	if c.fileSpaceID != "" {
		req.Header.Set("X-Supadrive-File-Space-Id", c.fileSpaceID)
	}
	return req, nil
}

func (c *Client) do(req *http.Request, out any) error {
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return parseAPIError(resp)
	}
	if out == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func parseAPIError(resp *http.Response) error {
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	apiErr := &APIError{StatusCode: resp.StatusCode}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, apiErr); err != nil || apiErr.Message == "" {
			apiErr.Message = strings.TrimSpace(string(raw))
		}
	}
	return apiErr
}
