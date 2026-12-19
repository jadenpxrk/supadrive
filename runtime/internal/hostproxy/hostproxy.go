package hostproxy

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"supadrive/internal/posixfs"
	"supadrive/internal/spaceapi"
)

const (
	signedURLTTL      = 5 * time.Minute
	streamChunkBytes  = 1 << 20
	eventPollInterval = 200 * time.Millisecond
	keepaliveInterval = 15 * time.Second
	defaultTreeLimit  = 1000
)

type Options struct {
	Engine        *posixfs.Engine
	Tokens        *TokenManager
	FileSpaceID   string
	Branch        string
	CaseSensitive bool
	ReadOnly      bool
}

type stagedUpload struct {
	path    string
	mkdirs  bool
	mode    *uint32
	tokenID string
	tmpPath string
}

type Server struct {
	opts    Options
	mux     *http.ServeMux
	signKey []byte
	mutRev  atomic.Int64
	locks   lockTable

	mu       sync.Mutex
	uploads  map[string]*stagedUpload
	srv      *http.Server
	url      string
	done     chan struct{}
	doneOnce sync.Once
}

type tokenKey struct{}

func New(opts Options) *Server {
	if opts.Tokens == nil {
		opts.Tokens = NewTokenManager()
	}
	key := make([]byte, 32)
	_, _ = rand.Read(key)
	s := &Server{opts: opts, signKey: key, uploads: make(map[string]*stagedUpload), done: make(chan struct{})}
	mux := http.NewServeMux()
	route := func(pattern string, write bool, h http.HandlerFunc) {
		mux.Handle(pattern, s.authed(write, h))
	}
	route("GET /v1/keys/me", false, s.handleKeyMe)
	route("GET /v1/files/tree", false, s.handleTree)
	route("GET /v1/files/stat", false, s.handleStat)
	route("POST /v1/files/stats", false, s.handleStats)
	route("GET /v1/files/content", false, s.handleContentGet)
	route("PUT /v1/files/content", true, s.handleContentPut)
	route("POST /v1/files/uploads/prepare", true, s.handlePrepareUpload)
	route("POST /v1/files/uploads/{id}/finalize", true, s.handleFinalizeUpload)
	route("POST /v1/files/mkdir", true, s.handleMkdir)
	route("POST /v1/files/symlink", true, s.handleSymlink)
	route("POST /v1/files/rename", true, s.handleRename)
	route("DELETE /v1/files", true, s.handleDelete)
	route("POST /v1/files/link", true, s.handleLink)
	route("POST /v1/files/batch", true, s.handleBatch)
	route("POST /v1/files/sync", true, s.handleSync)
	route("GET /v1/files/events", false, s.handleEvents)
	route("GET /v1/teams/{team}/workspaces/{workspace}/file-spaces/{space}/changes", false, s.handleChanges)
	route("POST /v1/files/locks/acquire", false, s.handleLockAcquire)
	route("POST /v1/files/locks/release", false, s.handleLockRelease)
	route("GET /v1/files/locks", false, s.handleLockList)
	mux.HandleFunc("GET /v1/files/raw", s.handleRaw)
	mux.HandleFunc("PUT /v1/files/uploads/{id}/data", s.handleUploadData)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "route not found")
	})
	s.mux = mux
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *Server) Start(addr string) (string, error) {
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return "", err
	}
	srv := &http.Server{Handler: s, ReadHeaderTimeout: 10 * time.Second}
	s.mu.Lock()
	s.srv = srv
	s.url = "http://" + ln.Addr().String()
	s.mu.Unlock()
	go func() { _ = srv.Serve(ln) }()
	return s.URL(), nil
}

func (s *Server) URL() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.url
}

func (s *Server) Close() error {
	s.doneOnce.Do(func() { close(s.done) })
	s.mu.Lock()
	srv := s.srv
	uploads := s.uploads
	s.uploads = make(map[string]*stagedUpload)
	s.mu.Unlock()
	for _, up := range uploads {
		_ = os.Remove(up.tmpPath)
	}
	if srv != nil {
		return srv.Close()
	}
	return nil
}

func (s *Server) authed(write bool, h http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		secret, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok {
			writeError(w, http.StatusUnauthorized, "unauthorized", "missing host token")
			return
		}
		tok, err := s.opts.Tokens.Authenticate(strings.TrimSpace(secret))
		if err != nil {
			writeError(w, http.StatusUnauthorized, "unauthorized", err.Error())
			return
		}
		if write && (tok.ReadOnly || s.opts.ReadOnly) {
			writeError(w, http.StatusForbidden, "forbidden", "read-only host token")
			return
		}
		h(w, r.WithContext(context.WithValue(r.Context(), tokenKey{}, tok)))
	})
}

func callerToken(r *http.Request) Token {
	tok, _ := r.Context().Value(tokenKey{}).(Token)
	return tok
}

func (s *Server) fileSpaceID() string {
	if s.opts.FileSpaceID != "" {
		return s.opts.FileSpaceID
	}
	return "host"
}

func (s *Server) branchID() string {
	if s.opts.Branch != "" {
		return s.opts.Branch
	}
	return "main"
}

func (s *Server) revision() int64 {
	return s.opts.Engine.Stats().LastRevision + s.mutRev.Load()
}

func (s *Server) bump() int64 {
	s.mutRev.Add(1)
	return s.revision()
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]string{"error": msg, "code": code})
}

func writeEngineError(w http.ResponseWriter, err error) {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	switch errno {
	case syscall.ENOENT:
		writeError(w, http.StatusNotFound, "not_found", "resource not found")
	case syscall.EEXIST:
		writeError(w, http.StatusConflict, "filename_collision", "path already exists")
	case syscall.ENOTEMPTY:
		writeError(w, http.StatusConflict, "directory_not_empty", "directory is not empty")
	case syscall.EROFS, syscall.EACCES, syscall.EPERM:
		writeError(w, http.StatusForbidden, "forbidden", errno.Error())
	case syscall.EINVAL, syscall.ENOTDIR, syscall.EISDIR:
		writeError(w, http.StatusBadRequest, "invalid_request", errno.Error())
	default:
		writeError(w, http.StatusInternalServerError, "internal", errno.Error())
	}
}

func decodeBody(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<20)).Decode(v); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "invalid JSON body")
		return false
	}
	return true
}

func itemID(parentIno uint64, name string, a posixfs.Attr) string {
	if a.Ino == posixfs.RootIno {
		return "root"
	}
	if a.IsFile && a.Nlink > 1 {
		return fmt.Sprintf("h-%d-%d-%s", a.Ino, parentIno, name)
	}
	return fmt.Sprintf("h-%d", a.Ino)
}

func (s *Server) item(parentIno uint64, name string, a posixfs.Attr) spaceapi.FileSpaceItem {
	kind := "file"
	switch {
	case a.IsDir:
		kind = "folder"
	case a.IsSymlink:
		kind = "symlink"
	}
	mode := a.Mode & 0o7777
	size := a.Size
	it := spaceapi.FileSpaceItem{
		ID:          itemID(parentIno, name, a),
		FileSpaceID: s.fileSpaceID(),
		BranchID:    s.branchID(),
		Kind:        kind,
		Name:        name,
		Mode:        &mode,
		LinkTarget:  a.LinkTarget,
		Version:     a.Version,
		SizeBytes:   &size,
		ModifiedAt:  a.Mtime.UTC().Format(time.RFC3339Nano),
	}
	if parentIno != 0 && parentIno != posixfs.RootIno {
		pid := fmt.Sprintf("h-%d", parentIno)
		it.ParentItemID = &pid
	}
	if a.IsFile {
		it.ObjectKey = fmt.Sprintf("host/%d", a.Ino)
		it.ObjectETag = fmt.Sprintf("%d-%d", a.Mtime.UnixNano(), a.Size)
		it.InodeID = fmt.Sprintf("h-%d", a.Ino)
		it.Nlink = int(a.Nlink)
	}
	return it
}

func cleanPath(p string) string {
	return posixfs.JoinPath(posixfs.SplitPath(p))
}

func (s *Server) itemAt(ctx context.Context, p string) (spaceapi.FileSpaceItem, posixfs.Attr, error) {
	parts := posixfs.SplitPath(p)
	attr, err := s.opts.Engine.ResolvePath(ctx, p)
	if err != nil {
		return spaceapi.FileSpaceItem{}, attr, err
	}
	if len(parts) == 0 {
		return s.item(0, "/", attr), attr, nil
	}
	parent, err := s.opts.Engine.ResolvePath(ctx, posixfs.JoinPath(parts[:len(parts)-1]))
	if err != nil {
		return spaceapi.FileSpaceItem{}, attr, err
	}
	return s.item(parent.Ino, parts[len(parts)-1], attr), attr, nil
}

func (s *Server) handleKeyMe(w http.ResponseWriter, r *http.Request) {
	tok := callerToken(r)
	access := "write"
	if tok.ReadOnly || s.opts.ReadOnly {
		access = "read"
	}
	var expires *string
	if tok.ExpiresAt != nil {
		v := tok.ExpiresAt.UTC().Format(time.RFC3339)
		expires = &v
	}
	writeJSON(w, http.StatusOK, spaceapi.AccessKeyMe{
		ID:            tok.ID,
		Name:          tok.Name,
		TeamID:        "host",
		WorkspaceID:   "host",
		FileSpaceID:   s.fileSpaceID(),
		Access:        access,
		ExpiresAt:     expires,
		CaseSensitive: s.opts.CaseSensitive,
	})
}

func (s *Server) handleTree(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := cleanPath(q.Get("path"))
	dir, entries, err := s.opts.Engine.ListDir(r.Context(), p)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	offset, _ := strconv.Atoi(q.Get("cursor"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = defaultTreeLimit
	}
	if offset < 0 || offset > len(entries) {
		offset = len(entries)
	}
	end := min(offset+limit, len(entries))
	items := make([]spaceapi.FileSpaceItem, 0, end-offset)
	for _, ent := range entries[offset:end] {
		items = append(items, s.item(dir.Ino, ent.Name, ent.Attr))
	}
	resp := spaceapi.TreeResponse{Revision: s.revision(), BranchID: s.branchID(), Path: p, Items: items}
	if end < len(entries) {
		next := strconv.Itoa(end)
		resp.NextCursor = &next
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleStat(w http.ResponseWriter, r *http.Request) {
	p := cleanPath(r.URL.Query().Get("path"))
	it, _, err := s.itemAt(r.Context(), p)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, spaceapi.StatResponse{Revision: s.revision(), BranchID: s.branchID(), Path: p, Item: it})
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.StatManyRequest
	if !decodeBody(w, r, &req) {
		return
	}
	results := make([]spaceapi.StatManyResult, 0, len(req.Paths))
	for _, p := range req.Paths {
		it, _, err := s.itemAt(r.Context(), p)
		if err != nil {
			results = append(results, spaceapi.StatManyResult{Path: p, Status: http.StatusNotFound, Error: "resource not found"})
			continue
		}
		results = append(results, spaceapi.StatManyResult{Path: p, Status: http.StatusOK, Item: &it})
	}
	writeJSON(w, http.StatusOK, spaceapi.StatManyResponse{Revision: s.revision(), BranchID: s.branchID(), Results: results})
}

func (s *Server) sign(parts ...string) string {
	mac := hmac.New(sha256.New, s.signKey)
	mac.Write([]byte(strings.Join(parts, "|")))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Server) verify(sig string, parts ...string) bool {
	return hmac.Equal([]byte(sig), []byte(s.sign(parts...)))
}

func (s *Server) handleContentGet(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := cleanPath(q.Get("path"))
	if q.Get("redirect") != "false" {
		s.serveContent(w, r, p)
		return
	}
	it, attr, err := s.itemAt(r.Context(), p)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	if !attr.IsFile {
		writeError(w, http.StatusBadRequest, "invalid_request", "item is not a file")
		return
	}
	exp := time.Now().Add(signedURLTTL)
	expStr := strconv.FormatInt(exp.Unix(), 10)
	tid := callerToken(r).ID
	v := url.Values{"path": {p}, "exp": {expStr}, "tid": {tid}, "sig": {s.sign("raw", p, expStr, tid)}}
	writeJSON(w, http.StatusOK, spaceapi.ContentURLResponse{
		URL:       "http://" + r.Host + "/v1/files/raw?" + v.Encode(),
		ExpiresAt: exp.UTC().Format(time.RFC3339),
		Item:      it,
	})
}

func signatureLive(expStr string) bool {
	exp, err := strconv.ParseInt(expStr, 10, 64)
	return err == nil && time.Now().Unix() <= exp
}

func (s *Server) handleRaw(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p, expStr, tid := q.Get("path"), q.Get("exp"), q.Get("tid")
	if !s.verify(q.Get("sig"), "raw", p, expStr, tid) || !signatureLive(expStr) {
		writeError(w, http.StatusForbidden, "forbidden", "invalid or expired signature")
		return
	}
	if _, err := s.opts.Tokens.status(tid); err != nil {
		writeError(w, http.StatusForbidden, "forbidden", err.Error())
		return
	}
	s.serveContent(w, r, p)
}

func parseRange(header string, total int64) (int64, int64, bool, bool) {
	spec, ok := strings.CutPrefix(strings.TrimSpace(header), "bytes=")
	if !ok || strings.Contains(spec, ",") {
		return 0, 0, false, false
	}
	startStr, endStr, ok := strings.Cut(spec, "-")
	if !ok {
		return 0, 0, false, false
	}
	var start, end int64
	var err error
	if startStr == "" {
		n, err := strconv.ParseInt(endStr, 10, 64)
		if err != nil || n <= 0 {
			return 0, 0, false, false
		}
		start, end = max(total-n, 0), total-1
	} else {
		if start, err = strconv.ParseInt(startStr, 10, 64); err != nil || start < 0 {
			return 0, 0, false, false
		}
		end = total - 1
		if endStr != "" {
			if end, err = strconv.ParseInt(endStr, 10, 64); err != nil || end < start {
				return 0, 0, false, false
			}
			end = min(end, total-1)
		}
	}
	if start >= total {
		return 0, 0, true, false
	}
	return start, end, true, true
}

func (s *Server) serveContent(w http.ResponseWriter, r *http.Request, p string) {
	ctx := r.Context()
	attr, err := s.opts.Engine.ResolvePath(ctx, p)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	if !attr.IsFile {
		writeError(w, http.StatusBadRequest, "invalid_request", "item is not a file")
		return
	}
	total := int64(attr.Size)
	w.Header().Set("Accept-Ranges", "bytes")
	start, end := int64(0), total-1
	status := http.StatusOK
	if rh := r.Header.Get("Range"); rh != "" {
		rs, re, isRange, ok := parseRange(rh, total)
		if isRange && !ok {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", total))
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		if isRange {
			start, end, status = rs, re, http.StatusPartialContent
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, total))
		}
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(end-start+1, 10))
	w.WriteHeader(status)
	for off := start; off <= end; {
		n := min(int64(streamChunkBytes), end-off+1)
		data, _, err := s.opts.Engine.ReadFileAt(ctx, p, off, int(n))
		if err != nil || len(data) == 0 {
			return
		}
		if _, err := w.Write(data); err != nil {
			return
		}
		off += int64(len(data))
	}
}

func parseMode(raw string) *uint32 {
	if raw == "" {
		return nil
	}
	v, err := strconv.ParseUint(raw, 10, 32)
	if err != nil {
		return nil
	}
	m := uint32(v) & 0o7777
	return &m
}

func (s *Server) commit(w http.ResponseWriter, r *http.Request, p string, status int) {
	it, _, err := s.itemAt(r.Context(), p)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, status, spaceapi.CommitResult{Status: "committed", Revision: s.bump(), Item: it})
}

func (s *Server) handleContentPut(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := cleanPath(q.Get("path"))
	data, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "could not read body")
		return
	}
	opts := posixfs.WriteOptions{Overwrite: q.Get("overwrite") != "false", Mkdirs: q.Get("mkdirs") == "true", Mode: parseMode(q.Get("mode"))}
	if raw := q.Get("offset"); raw != "" {
		off, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || off < 0 {
			writeError(w, http.StatusBadRequest, "invalid_request", "invalid offset")
			return
		}
		opts.Offset = &off
	}
	_, created, err := s.opts.Engine.WriteFile(r.Context(), p, data, opts)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	s.commit(w, r, p, status)
}

func randomID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func (s *Server) handlePrepareUpload(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.PrepareUploadRequest
	if !decodeBody(w, r, &req) {
		return
	}
	if req.Encrypted {
		writeError(w, http.StatusBadRequest, "invalid_request", "host proxy does not accept client-encrypted uploads")
		return
	}
	tmp, err := os.CreateTemp("", "supadrive-host-upload-*")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	_ = tmp.Close()
	id := randomID()
	p := cleanPath(req.Path)
	s.mu.Lock()
	s.uploads[id] = &stagedUpload{path: p, mkdirs: req.Mkdirs, mode: req.Mode, tokenID: callerToken(r).ID, tmpPath: tmp.Name()}
	s.mu.Unlock()
	exp := time.Now().Add(signedURLTTL)
	expStr := strconv.FormatInt(exp.Unix(), 10)
	v := url.Values{"exp": {expStr}, "sig": {s.sign("upload", id, expStr)}}
	segs := posixfs.SplitPath(p)
	name := ""
	if len(segs) > 0 {
		name = segs[len(segs)-1]
	}
	size := uint64(max(req.SizeBytes, 0))
	writeJSON(w, http.StatusCreated, spaceapi.UploadGrant{
		UploadID:  id,
		Method:    http.MethodPut,
		URL:       "http://" + r.Host + "/v1/files/uploads/" + id + "/data?" + v.Encode(),
		ObjectKey: "host-upload/" + id,
		ExpiresAt: exp.UTC().Format(time.RFC3339),
		Item:      spaceapi.FileSpaceItem{Kind: "file", Name: name, FileSpaceID: s.fileSpaceID(), SizeBytes: &size, ContentType: req.ContentType},
	})
}

func (s *Server) handleUploadData(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	q := r.URL.Query()
	if !s.verify(q.Get("sig"), "upload", id, q.Get("exp")) || !signatureLive(q.Get("exp")) {
		writeError(w, http.StatusForbidden, "forbidden", "invalid or expired signature")
		return
	}
	s.mu.Lock()
	up := s.uploads[id]
	s.mu.Unlock()
	if up == nil {
		writeError(w, http.StatusNotFound, "not_found", "upload not found")
		return
	}
	if _, err := s.opts.Tokens.status(up.tokenID); err != nil {
		writeError(w, http.StatusForbidden, "forbidden", err.Error())
		return
	}
	f, err := os.OpenFile(up.tmpPath, os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	_, err = io.Copy(f, r.Body)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Server) handleFinalizeUpload(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.mu.Lock()
	up := s.uploads[id]
	if up != nil && up.tokenID == callerToken(r).ID {
		delete(s.uploads, id)
	}
	s.mu.Unlock()
	if up == nil || up.tokenID != callerToken(r).ID {
		writeError(w, http.StatusNotFound, "not_found", "upload not found")
		return
	}
	defer os.Remove(up.tmpPath)
	data, err := os.ReadFile(up.tmpPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	_, created, err := s.opts.Engine.WriteFile(r.Context(), up.path, data, posixfs.WriteOptions{Overwrite: true, Mkdirs: up.mkdirs, Mode: up.mode})
	if err != nil {
		writeEngineError(w, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	s.commit(w, r, up.path, status)
}

func modeOr(m *uint32, def uint32) uint32 {
	if m == nil {
		return def
	}
	return *m & 0o7777
}

func (s *Server) handleMkdir(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.MkdirRequest
	if !decodeBody(w, r, &req) {
		return
	}
	p := cleanPath(req.Path)
	if _, err := s.opts.Engine.MkdirPath(r.Context(), p, req.Parents, modeOr(req.Mode, 0o755)); err != nil {
		writeEngineError(w, err)
		return
	}
	s.commit(w, r, p, http.StatusCreated)
}

func (s *Server) handleSymlink(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.SymlinkRequest
	if !decodeBody(w, r, &req) {
		return
	}
	p := cleanPath(req.Path)
	if _, err := s.opts.Engine.SymlinkPath(r.Context(), p, req.Target, req.Parents); err != nil {
		writeEngineError(w, err)
		return
	}
	s.commit(w, r, p, http.StatusCreated)
}

func (s *Server) handleRename(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.RenameRequest
	if !decodeBody(w, r, &req) {
		return
	}
	to := cleanPath(req.ToPath)
	if _, err := s.opts.Engine.RenamePath(r.Context(), cleanPath(req.FromPath), to, req.Replace); err != nil {
		writeEngineError(w, err)
		return
	}
	s.commit(w, r, to, http.StatusOK)
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	p := cleanPath(q.Get("path"))
	it, _, err := s.itemAt(r.Context(), p)
	if err != nil {
		writeEngineError(w, err)
		return
	}
	count, err := s.opts.Engine.RemovePath(r.Context(), p, q.Get("recursive") == "true")
	if err != nil {
		writeEngineError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, spaceapi.DeleteResponse{Status: "deleted", Revision: s.bump(), DeletedCount: count, ItemID: it.ID})
}

func (s *Server) handleLink(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.LinkRequest
	if !decodeBody(w, r, &req) {
		return
	}
	link := cleanPath(req.LinkPath)
	if _, err := s.opts.Engine.LinkPath(r.Context(), cleanPath(req.TargetPath), link); err != nil {
		writeEngineError(w, err)
		return
	}
	s.commit(w, r, link, http.StatusCreated)
}

func (s *Server) applyBatchOp(ctx context.Context, op spaceapi.BatchOperation) (string, int, error) {
	e := s.opts.Engine
	switch op.Op {
	case "mkdir":
		p := cleanPath(op.Path)
		_, err := e.MkdirPath(ctx, p, op.Parents, modeOr(op.Mode, 0o755))
		return p, 0, err
	case "symlink":
		p := cleanPath(op.Path)
		_, err := e.SymlinkPath(ctx, p, op.Target, op.Parents)
		return p, 0, err
	case "rename":
		to := cleanPath(op.ToPath)
		_, err := e.RenamePath(ctx, cleanPath(op.FromPath), to, op.Replace)
		return to, 0, err
	case "delete":
		n, err := e.RemovePath(ctx, cleanPath(op.Path), op.Recursive)
		return "", n, err
	case "chmod":
		p := cleanPath(op.Path)
		_, err := e.ChmodPath(ctx, p, modeOr(op.Mode, 0o644))
		return p, 0, err
	case "put_inline":
		p := cleanPath(op.Path)
		var data []byte
		if op.ContentBase64 != nil {
			var err error
			if data, err = base64.StdEncoding.DecodeString(*op.ContentBase64); err != nil {
				return "", 0, syscall.EINVAL
			}
		}
		_, _, err := e.WriteFile(ctx, p, data, posixfs.WriteOptions{Overwrite: true, Mkdirs: op.Mkdirs, Mode: op.Mode})
		return p, 0, err
	}
	return "", 0, syscall.EINVAL
}

func (s *Server) handleBatch(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.BatchRequest
	if !decodeBody(w, r, &req) {
		return
	}
	results := make([]spaceapi.BatchOpResult, 0, len(req.Operations))
	for _, op := range req.Operations {
		p, count, err := s.applyBatchOp(r.Context(), op)
		if err != nil {
			writeEngineError(w, err)
			return
		}
		res := spaceapi.BatchOpResult{Op: op.Op, Status: "committed", Revision: s.bump(), DeletedCount: count}
		if p != "" {
			if it, _, err := s.itemAt(r.Context(), p); err == nil {
				res.Item = &it
				res.ItemID = it.ID
			}
		}
		results = append(results, res)
	}
	writeJSON(w, http.StatusOK, spaceapi.BatchResponse{Revision: s.revision(), Results: results})
}

func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) {
	if err := s.opts.Engine.FlushAll(r.Context()); err != nil {
		writeError(w, http.StatusBadGateway, "sync_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, spaceapi.SyncResponse{Synced: true, Revision: s.revision(), BranchID: s.branchID(), SyncedAt: time.Now().UTC().Format(time.RFC3339Nano)})
}

func (s *Server) handleChanges(w http.ResponseWriter, r *http.Request) {
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	rev := s.revision()
	writeJSON(w, http.StatusOK, spaceapi.ChangesResponse{Revision: rev, Changes: []spaceapi.FileSpaceChange{}, SnapshotRequired: after < rev})
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "internal", "streaming unsupported")
		return
	}
	tok := callerToken(r)
	last, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
	send := func(event string, v any) bool {
		data, _ := json.Marshal(v)
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}
	poll := time.NewTicker(eventPollInterval)
	defer poll.Stop()
	keepalive := time.NewTicker(keepaliveInterval)
	defer keepalive.Stop()
	for {
		if _, err := s.opts.Tokens.status(tok.ID); err != nil {
			send("key_revoked", spaceapi.KeyRevokedEvent{Type: "key_revoked", FileSpaceID: s.fileSpaceID(), KeyIDs: []string{tok.ID}, EmittedAt: time.Now().UTC().Format(time.RFC3339Nano)})
			return
		}
		if rev := s.revision(); rev > last {
			last = rev
			if !send("revision", spaceapi.RevisionEvent{FileSpaceID: s.fileSpaceID(), Revision: rev, EmittedAt: time.Now().UTC().Format(time.RFC3339Nano)}) {
				return
			}
		}
		select {
		case <-r.Context().Done():
			return
		case <-s.done:
			return
		case <-keepalive.C:
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-poll.C:
		}
	}
}

func (s *Server) handleLockAcquire(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.AcquireFileLockRequest
	if !decodeBody(w, r, &req) {
		return
	}
	req.Path = cleanPath(req.Path)
	if req.OwnerID == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "ownerID is required")
		return
	}
	rec, conflict := s.locks.acquire(s.fileSpaceID(), s.branchID(), req)
	if conflict != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "file is locked", "code": "file_locked", "conflict": conflict})
		return
	}
	writeJSON(w, http.StatusOK, spaceapi.AcquireFileLockResponse{Lock: rec})
}

func (s *Server) handleLockRelease(w http.ResponseWriter, r *http.Request) {
	var req spaceapi.ReleaseFileLockRequest
	if !decodeBody(w, r, &req) {
		return
	}
	writeJSON(w, http.StatusOK, spaceapi.ReleaseFileLockResponse{Released: s.locks.release(cleanPath(req.Path), req.OwnerID)})
}

func (s *Server) handleLockList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, spaceapi.ListFileLocksResponse{Locks: s.locks.list(cleanPath(r.URL.Query().Get("path")))})
}
