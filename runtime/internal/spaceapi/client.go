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

var (
	ErrUnsupported = errors.New("spaceapi: unsupported operation")
	ErrFileLocked  = errors.New("spaceapi: file is locked")
)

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
	return doJSON[AccessKeyMe](c, ctx, http.MethodGet, "/v1/keys/me", nil, nil)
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
	return doJSON[TreeResponse](c, ctx, http.MethodGet, "/v1/files/tree", q, nil)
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
	return doJSON[StatResponse](c, ctx, http.MethodGet, "/v1/files/stat", q, nil)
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
	return doJSON[UploadGrant](c, ctx, http.MethodPost, "/v1/files/uploads/prepare", nil, req)
}

func (c *Client) PrepareSlab(ctx context.Context, sizeBytes int64, branch string) (*SlabGrant, error) {
	req := PrepareSlabRequest{
		SizeBytes:   sizeBytes,
		ContentType: "application/octet-stream",
		Branch:      branch,
	}
	return doJSON[SlabGrant](c, ctx, http.MethodPost, "/v1/files/slabs/prepare", nil, req)
}

func (c *Client) EncryptionKey(ctx context.Context) (*EncryptionKeyInfo, error) {
	return doJSON[EncryptionKeyInfo](c, ctx, http.MethodGet, "/v1/files/encryption/key", nil, nil)
}

func (c *Client) EncryptionKeyVersion(ctx context.Context, version int) (*EncryptionKeyInfo, error) {
	var q url.Values
	if version > 0 {
		q = url.Values{"version": {strconv.Itoa(version)}}
	}
	return doJSON[EncryptionKeyInfo](c, ctx, http.MethodGet, "/v1/files/encryption/key", q, nil)
}

func (c *Client) DownloadToWriter(ctx context.Context, rawURL string, dst io.Writer) (int64, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return 0, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return 0, parseAPIError(resp)
	}
	return io.Copy(dst, resp.Body)
}

func (c *Client) AcquireLock(ctx context.Context, in AcquireFileLockRequest) (*FileLockRecord, *FileLockConflict, error) {
	buf, err := json.Marshal(in)
	if err != nil {
		return nil, nil, err
	}
	req, err := c.newRequest(ctx, http.MethodPost, "/v1/files/locks/acquire", nil, bytes.NewReader(buf))
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusConflict {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		var body struct {
			Code     string            `json:"code"`
			Conflict *FileLockConflict `json:"conflict"`
		}
		if json.Unmarshal(raw, &body) == nil && body.Code == "file_locked" {
			return nil, body.Conflict, ErrFileLocked
		}
		return nil, nil, &APIError{StatusCode: resp.StatusCode, Code: body.Code, Message: strings.TrimSpace(string(raw))}
	}
	if resp.StatusCode >= 300 {
		return nil, nil, parseAPIError(resp)
	}
	var out AcquireFileLockResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, nil, err
	}
	return out.Lock, nil, nil
}

func (c *Client) ReleaseLock(ctx context.Context, req ReleaseFileLockRequest) (bool, error) {
	out, err := doJSON[ReleaseFileLockResponse](c, ctx, http.MethodPost, "/v1/files/locks/release", nil, req)
	if err != nil {
		return false, err
	}
	return out.Released, nil
}

func (c *Client) ListLocks(ctx context.Context, path, branch string) ([]FileLockRecord, error) {
	q := url.Values{"path": {path}}
	if branch != "" {
		q.Set("branch", branch)
	}
	out, err := doJSON[ListFileLocksResponse](c, ctx, http.MethodGet, "/v1/files/locks", q, nil)
	if err != nil {
		return nil, err
	}
	return out.Locks, nil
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
	return doJSON[CommitResult](c, ctx, http.MethodPost, "/v1/files/uploads/"+url.PathEscape(uploadID)+"/finalize", nil, req)
}

func (c *Client) Mkdir(ctx context.Context, path, branch string, parents bool, mode *uint32) (*CommitResult, error) {
	return doJSON[CommitResult](c, ctx, http.MethodPost, "/v1/files/mkdir", nil, MkdirRequest{Path: path, Parents: parents, Mode: mode, Branch: branch})
}

func (c *Client) Symlink(ctx context.Context, path, target, branch string, parents bool, mode *uint32) (*CommitResult, error) {
	return doJSON[CommitResult](c, ctx, http.MethodPost, "/v1/files/symlink", nil, SymlinkRequest{Path: path, Target: target, Parents: parents, Mode: mode, Branch: branch})
}

func (c *Client) Rename(ctx context.Context, fromPath, toPath, branch string, replace bool) (*CommitResult, error) {
	return doJSON[CommitResult](c, ctx, http.MethodPost, "/v1/files/rename", nil, RenameRequest{FromPath: fromPath, ToPath: toPath, Replace: replace, Branch: branch})
}

func (c *Client) Delete(ctx context.Context, path, branch string, recursive bool) (*DeleteResponse, error) {
	q := url.Values{}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	q.Set("recursive", strconv.FormatBool(recursive))
	return doJSON[DeleteResponse](c, ctx, http.MethodDelete, "/v1/files", q, nil)
}

func (c *Client) Batch(ctx context.Context, branch string, ops []BatchOperation) (*BatchResponse, error) {
	return doJSON[BatchResponse](c, ctx, http.MethodPost, "/v1/files/batch", nil, BatchRequest{Branch: branch, Operations: ops})
}

func (c *Client) ListBranches(ctx context.Context) (*ListBranchesResponse, error) {
	return doJSON[ListBranchesResponse](c, ctx, http.MethodGet, "/v1/branches", nil, nil)
}

func (c *Client) CreateBranch(ctx context.Context, req CreateBranchRequest) (*BranchSummary, error) {
	return doJSON[BranchSummary](c, ctx, http.MethodPost, "/v1/branches", nil, req)
}

func (c *Client) LandBranch(ctx context.Context, branchID string, req LandBranchRequest) (*LandBranchResult, error) {
	return doJSON[LandBranchResult](c, ctx, http.MethodPost, "/v1/branches/"+url.PathEscape(branchID)+"/land", nil, req)
}

func (c *Client) DeleteBranch(ctx context.Context, branchID string) (*DeleteBranchResponse, error) {
	return doJSON[DeleteBranchResponse](c, ctx, http.MethodDelete, "/v1/branches/"+url.PathEscape(branchID), nil, nil)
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
	return doJSON[ListVersionsResponse](c, ctx, http.MethodGet, "/v1/files/versions", q, nil)
}

func (c *Client) RevertVersion(ctx context.Context, path, branch string, version int) (*CommitResult, error) {
	return doJSON[CommitResult](c, ctx, http.MethodPost, "/v1/files/revert", nil, RevertVersionRequest{Path: path, Version: version, Branch: branch})
}

func (c *Client) ListKeys(ctx context.Context, teamID, workspaceID, fileSpaceID string) (*ListKeysResponse, error) {
	return doJSON[ListKeysResponse](c, ctx, http.MethodGet, spacePathPrefix(teamID, workspaceID, fileSpaceID)+"/keys", nil, nil)
}

func (c *Client) CreateKey(ctx context.Context, teamID, workspaceID, fileSpaceID string, req CreateKeyRequest) (*CreatedAccessKey, error) {
	return doJSON[CreatedAccessKey](c, ctx, http.MethodPost, spacePathPrefix(teamID, workspaceID, fileSpaceID)+"/keys", nil, req)
}

func (c *Client) RevokeKey(ctx context.Context, teamID, workspaceID, fileSpaceID, keyID string) (*RevokeKeyResponse, error) {
	return doJSON[RevokeKeyResponse](c, ctx, http.MethodDelete, spacePathPrefix(teamID, workspaceID, fileSpaceID)+"/keys/"+url.PathEscape(keyID), nil, nil)
}

func (c *Client) Changes(ctx context.Context, teamID, workspaceID, fileSpaceID string, after int64, limit int) (*ChangesResponse, error) {
	q := url.Values{}
	q.Set("after", strconv.FormatInt(after, 10))
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	return doJSON[ChangesResponse](c, ctx, http.MethodGet, spacePathPrefix(teamID, workspaceID, fileSpaceID)+"/changes", q, nil)
}

func spacePathPrefix(teamID, workspaceID, fileSpaceID string) string {
	return "/v1/teams/" + url.PathEscape(teamID) +
		"/workspaces/" + url.PathEscape(workspaceID) +
		"/file-spaces/" + url.PathEscape(fileSpaceID)
}

func doJSON[T any](c *Client, ctx context.Context, method, path string, query url.Values, body any) (*T, error) {
	var reader io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(buf)
	}
	req, err := c.newRequest(ctx, method, path, query, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	var out T
	if err := c.do(req, &out); err != nil {
		return nil, err
	}
	return &out, nil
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

func (c *Client) StatMany(ctx context.Context, paths []string, branch string) (*StatManyResponse, error) {
	return doJSON[StatManyResponse](c, ctx, http.MethodPost, "/v1/files/stats", nil, StatManyRequest{Paths: paths, Branch: branch})
}

func (c *Client) openContent(ctx context.Context, path, branch, rangeHeader string) (*http.Response, error) {
	q := url.Values{"path": {path}}
	if branch != "" {
		q.Set("branch", branch)
	}
	req, err := c.newRequest(ctx, http.MethodGet, "/v1/files/content", q, nil)
	if err != nil {
		return nil, err
	}
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 {
		defer resp.Body.Close()
		return nil, parseAPIError(resp)
	}
	return resp, nil
}

func (c *Client) ReadRange(ctx context.Context, path, branch string, start, end int64) ([]byte, int64, error) {
	rng := fmt.Sprintf("bytes=%d-", start)
	if end >= start && end >= 0 {
		rng = fmt.Sprintf("bytes=%d-%d", start, end)
	}
	resp, err := c.openContent(ctx, path, branch, rng)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, 0, err
	}
	total := int64(len(data))
	if cr := resp.Header.Get("Content-Range"); cr != "" {
		if i := strings.LastIndex(cr, "/"); i >= 0 {
			if v, err := strconv.ParseInt(strings.TrimSpace(cr[i+1:]), 10, 64); err == nil {
				total = v
			}
		}
	}
	return data, total, nil
}

func (c *Client) Download(ctx context.Context, path, branch string, dst io.Writer) (int64, error) {
	resp, err := c.openContent(ctx, path, branch, "")
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	return io.Copy(dst, resp.Body)
}

func (c *Client) WriteContent(ctx context.Context, path, branch string, data io.Reader, opts WriteContentOptions) (*CommitResult, error) {
	q := url.Values{}
	q.Set("path", path)
	if branch != "" {
		q.Set("branch", branch)
	}
	q.Set("mkdirs", strconv.FormatBool(opts.Mkdirs))
	if opts.Overwrite != nil {
		q.Set("overwrite", strconv.FormatBool(*opts.Overwrite))
	}
	if opts.Offset != nil {
		q.Set("offset", strconv.FormatInt(*opts.Offset, 10))
	}
	if opts.Mode != nil {
		q.Set("mode", strconv.FormatUint(uint64(*opts.Mode), 10))
	}
	req, err := c.newRequest(ctx, http.MethodPut, "/v1/files/content", q, data)
	if err != nil {
		return nil, err
	}
	ct := opts.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	req.Header.Set("Content-Type", ct)
	var out CommitResult
	if err := c.do(req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Sync(ctx context.Context, branch string) (*SyncResponse, error) {
	return doJSON[SyncResponse](c, ctx, http.MethodPost, "/v1/files/sync", nil, SyncRequest{Branch: branch})
}

func (c *Client) Link(ctx context.Context, targetPath, linkPath, branch string) (*CommitResult, error) {
	return doJSON[CommitResult](c, ctx, http.MethodPost, "/v1/files/link", nil, LinkRequest{TargetPath: targetPath, LinkPath: linkPath, Branch: branch})
}

func (c *Client) BranchConflicts(ctx context.Context, branchID, targetBranch string) (*BranchConflictsResponse, error) {
	var q url.Values
	if targetBranch != "" {
		q = url.Values{"targetBranch": {targetBranch}}
	}
	return doJSON[BranchConflictsResponse](c, ctx, http.MethodGet, "/v1/branches/"+url.PathEscape(branchID)+"/conflicts", q, nil)
}

func (c *Client) Regions(ctx context.Context) (*RegionsResponse, error) {
	return doJSON[RegionsResponse](c, ctx, http.MethodGet, "/v1/regions", nil, nil)
}

func (c *Client) CreateScopedKey(ctx context.Context, req CreateScopedKeyRequest) (*ScopedAccessKey, error) {
	return doJSON[ScopedAccessKey](c, ctx, http.MethodPost, "/v1/keys", nil, req)
}

func (c *Client) ListScopedKeys(ctx context.Context, teamID, workspaceID string) (*ListScopedKeysResponse, error) {
	q := url.Values{}
	if teamID != "" {
		q.Set("teamID", teamID)
	}
	if workspaceID != "" {
		q.Set("workspaceID", workspaceID)
	}
	return doJSON[ListScopedKeysResponse](c, ctx, http.MethodGet, "/v1/keys", q, nil)
}

func (c *Client) RevokeScopedKey(ctx context.Context, keyID string) (*RevokeScopedKeyResponse, error) {
	return doJSON[RevokeScopedKeyResponse](c, ctx, http.MethodDelete, "/v1/keys/"+url.PathEscape(keyID), nil, nil)
}

const e2eePrefix = "/v1/files/e2ee/"

func (c *Client) InitE2ee(ctx context.Context, req E2eeInitRequest) (*E2eeOwnerState, error) {
	return doJSON[E2eeOwnerState](c, ctx, http.MethodPost, e2eePrefix+"init", nil, req)
}

func (c *Client) E2eeOwner(ctx context.Context) (*E2eeOwnerState, error) {
	return doJSON[E2eeOwnerState](c, ctx, http.MethodGet, e2eePrefix+"owner", nil, nil)
}

func (c *Client) RequestE2eeAccess(ctx context.Context, req E2eeDeviceRequestInput) (*E2eeDeviceRecord, error) {
	out, err := doJSON[E2eeDeviceResponse](c, ctx, http.MethodPost, e2eePrefix+"requests", nil, req)
	if err != nil {
		return nil, err
	}
	return out.Request, nil
}

func (c *Client) ListE2eeRequests(ctx context.Context, status string) ([]E2eeDeviceRecord, error) {
	var q url.Values
	if status != "" {
		q = url.Values{"status": {status}}
	}
	out, err := doJSON[E2eeDevicesResponse](c, ctx, http.MethodGet, e2eePrefix+"requests", q, nil)
	if err != nil {
		return nil, err
	}
	return out.Devices, nil
}

func (c *Client) GrantE2eeAccess(ctx context.Context, req E2eeGrantInput) (*E2eeDeviceRecord, error) {
	out, err := doJSON[E2eeDeviceResponse](c, ctx, http.MethodPost, e2eePrefix+"grants", nil, req)
	if err != nil {
		return nil, err
	}
	return out.Device, nil
}

func (c *Client) GetE2eeGrant(ctx context.Context, fingerprint string) (*E2eeDeviceRecord, error) {
	out, err := doJSON[E2eeDeviceResponse](c, ctx, http.MethodGet, e2eePrefix+"grants/"+url.PathEscape(fingerprint), nil, nil)
	if err != nil {
		return nil, err
	}
	return out.Device, nil
}

func (c *Client) RevokeE2eeGrant(ctx context.Context, fingerprint string) (*E2eeDeviceRecord, error) {
	out, err := doJSON[E2eeDeviceResponse](c, ctx, http.MethodDelete, e2eePrefix+"grants/"+url.PathEscape(fingerprint), nil, nil)
	if err != nil {
		return nil, err
	}
	return out.Device, nil
}

func (c *Client) E2eeLog(ctx context.Context) ([]E2eeDeviceRecord, error) {
	out, err := doJSON[E2eeDevicesResponse](c, ctx, http.MethodGet, e2eePrefix+"log", nil, nil)
	if err != nil {
		return nil, err
	}
	return out.Devices, nil
}

func (c *Client) RotateE2eeSigning(ctx context.Context, req E2eeRotateSigningInput) (*E2eeOwnerState, error) {
	return doJSON[E2eeOwnerState](c, ctx, http.MethodPost, e2eePrefix+"rotate-signing", nil, req)
}

func (c *Client) LoginCode(ctx context.Context, email string) (*LoginCodeResponse, error) {
	return doJSON[LoginCodeResponse](c, ctx, http.MethodPost, "/v1/login/code", nil, map[string]string{"email": email})
}

func (c *Client) LoginVerify(ctx context.Context, email, code, deviceID string) (*LoginResponse, error) {
	return doJSON[LoginResponse](c, ctx, http.MethodPost, "/v1/login/verify", nil, map[string]string{"email": email, "code": code, "deviceID": deviceID})
}

func (c *Client) RestoreSession(ctx context.Context, deviceID string) (*LoginResponse, error) {
	return doJSON[LoginResponse](c, ctx, http.MethodPost, "/v1/session/restore", nil, map[string]string{"deviceID": deviceID})
}

func (c *Client) TeamState(ctx context.Context, teamID string) (*TeamState, error) {
	return doJSON[TeamState](c, ctx, http.MethodGet, "/v1/teams/"+url.PathEscape(teamID), nil, nil)
}

func (c *Client) CreateFileSpace(ctx context.Context, teamID, workspaceID string, req CreateFileSpaceRequest) (*CreateFileSpaceResponse, error) {
	return doJSON[CreateFileSpaceResponse](c, ctx, http.MethodPost, "/v1/teams/"+url.PathEscape(teamID)+"/workspaces/"+url.PathEscape(workspaceID)+"/file-spaces", nil, req)
}
