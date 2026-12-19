package mountctl

import (
	"bytes"
	"context"
	crand "crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"supadrive/internal/posixfs"
)

const (
	StatusMounted      = "Mounted"
	StatusStopped      = "Stopped"
	StatusUnresponsive = "Unresponsive"
	maxSocketPath      = 100
)

var ErrMountNotFound = errors.New("mountctl: mount not found")

type Engine interface {
	Stats() posixfs.EngineStats
	FlushAll(ctx context.Context) error
	Trim() (int, int64)
	Prefetch(ctx context.Context, rootPath string, includeBlobs bool) (posixfs.PrefetchStats, error)
}

type HostTokens interface {
	CreateToken(name string, readOnly bool, ttl time.Duration) (any, error)
	ListTokens() any
	RevokeToken(id string) error
}

type MountInfo struct {
	ID             string                  `json:"id"`
	PID            int                     `json:"pid"`
	Mountpoint     string                  `json:"mountpoint"`
	SpaceID        string                  `json:"space_id"`
	Branch         string                  `json:"branch"`
	ReadOnly       bool                    `json:"read_only"`
	Remote         bool                    `json:"remote,omitempty"`
	Status         string                  `json:"status"`
	Socket         string                  `json:"socket"`
	StartedAt      time.Time               `json:"started_at"`
	PendingBytes   int64                   `json:"pending_bytes"`
	PendingOps     int                     `json:"pending_ops"`
	CacheBytes     int64                   `json:"cache_bytes"`
	ObserveURL     string                  `json:"observe_url,omitempty"`
	HostURL        string                  `json:"host_url,omitempty"`
	AccessCutoffs  []string                `json:"access_cutoffs"`
	RecentActivity []posixfs.ActivityEntry `json:"recent_activity,omitempty"`
}

type UnmountResult struct {
	Status       string `json:"status"`
	PendingBytes int64  `json:"pending_bytes"`
	Mountpoint   string `json:"mountpoint,omitempty"`
}

type TrimResult struct {
	EvictedFiles int   `json:"evicted_files"`
	FreedBytes   int64 `json:"freed_bytes"`
}

type PrefetchRequest struct {
	Path  string `json:"path"`
	Blobs bool   `json:"blobs"`
}

type HostTokenRequest struct {
	Name     string `json:"name"`
	ReadOnly bool   `json:"readOnly"`
	TTL      string `json:"ttl,omitempty"`
}

type ServeOptions struct {
	OnUnmount func()
	Host      HostTokens
}

type Controller struct {
	stateDir string
	info     MountInfo
	engine   Engine
	opts     ServeOptions
	listener net.Listener
	server   *http.Server
	once     sync.Once
}

func StateDir(getenv func(string) string) (string, error) {
	if dir := strings.TrimSpace(getenv("SUPADRIVE_STATE_DIR")); dir != "" {
		return dir, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("mountctl: resolve home directory: %w", err)
	}
	return filepath.Join(home, ".supadrive"), nil
}

func mountsDir(stateDir string) string {
	return filepath.Join(stateDir, "mounts")
}

func socketFallbackDir() string {
	if runtime.GOOS == "windows" {
		return os.TempDir()
	}
	return "/tmp"
}

func socketPath(stateDir, id string) string {
	p := filepath.Join(mountsDir(stateDir), id+".sock")
	if len(p) <= maxSocketPath {
		return p
	}
	return filepath.Join(socketFallbackDir(), "sd-"+strings.TrimPrefix(id, "m-")+".sock")
}

func NormalizeMountpoint(p string) string {
	if abs, err := filepath.Abs(p); err == nil {
		return filepath.Clean(abs)
	}
	return filepath.Clean(p)
}

func Register(stateDir string, info MountInfo, engine Engine, opts ServeOptions) (*Controller, error) {
	if err := os.MkdirAll(mountsDir(stateDir), 0o700); err != nil {
		return nil, fmt.Errorf("mountctl: create state dir: %w", err)
	}
	if info.ID == "" {
		var buf [4]byte
		if _, err := crand.Read(buf[:]); err != nil {
			return nil, err
		}
		info.ID = "m-" + hex.EncodeToString(buf[:])
	}
	info.PID = os.Getpid()
	info.Mountpoint = NormalizeMountpoint(info.Mountpoint)
	info.Status = StatusMounted
	info.Socket = socketPath(stateDir, info.ID)
	if info.StartedAt.IsZero() {
		info.StartedAt = time.Now().UTC()
	}
	_ = os.Remove(info.Socket)
	ln, err := net.Listen("unix", info.Socket)
	if err != nil {
		return nil, fmt.Errorf("mountctl: listen on control socket: %w", err)
	}
	_ = os.Chmod(info.Socket, 0o600)
	c := &Controller{stateDir: stateDir, info: info, engine: engine, opts: opts, listener: ln}
	if err := writeInfo(stateDir, info); err != nil {
		_ = ln.Close()
		_ = os.Remove(info.Socket)
		return nil, err
	}
	c.server = &http.Server{Handler: c.handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = c.server.Serve(ln) }()
	return c, nil
}

func writeInfo(stateDir string, info MountInfo) error {
	data, err := json.MarshalIndent(info, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(mountsDir(stateDir), info.ID+".json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (c *Controller) Info() MountInfo {
	info := c.info
	st := c.engine.Stats()
	info.PendingBytes = st.PendingBytes
	info.PendingOps = st.PendingOps
	info.CacheBytes = st.CacheBytes
	info.RecentActivity = st.RecentActivity
	info.AccessCutoffs = []string{}
	if st.AccessCutoff != "" {
		info.AccessCutoffs = append(info.AccessCutoffs, st.AccessCutoff)
	}
	return info
}

func (c *Controller) Close() error {
	var err error
	c.once.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		err = c.server.Shutdown(ctx)
		_ = os.Remove(c.info.Socket)
		_ = os.Remove(filepath.Join(mountsDir(c.stateDir), c.info.ID+".json"))
	})
	return err
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": err.Error()})
}

func (c *Controller) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, c.Info())
	})
	mux.HandleFunc("POST /unmount", func(w http.ResponseWriter, r *http.Request) {
		if err := c.engine.FlushAll(r.Context()); err != nil {
			st := c.engine.Stats()
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error(), "pending_bytes": st.PendingBytes})
			return
		}
		pending := c.engine.Stats().PendingBytes
		if c.opts.OnUnmount != nil {
			c.opts.OnUnmount()
		}
		writeJSON(w, http.StatusOK, UnmountResult{Status: "unmounted", PendingBytes: pending, Mountpoint: c.info.Mountpoint})
	})
	mux.HandleFunc("POST /trim", func(w http.ResponseWriter, _ *http.Request) {
		files, freed := c.engine.Trim()
		writeJSON(w, http.StatusOK, TrimResult{EvictedFiles: files, FreedBytes: freed})
	})
	mux.HandleFunc("POST /prefetch", func(w http.ResponseWriter, r *http.Request) {
		req := PrefetchRequest{Path: "/"}
		if r.ContentLength != 0 {
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				writeError(w, http.StatusBadRequest, err)
				return
			}
		}
		if req.Path == "" {
			req.Path = "/"
		}
		st, err := c.engine.Prefetch(r.Context(), req.Path, req.Blobs)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, st)
	})
	mux.HandleFunc("POST /host/tokens", func(w http.ResponseWriter, r *http.Request) {
		if c.opts.Host == nil {
			writeError(w, http.StatusNotFound, errors.New("hosting is not enabled for this mount; remount with --host"))
			return
		}
		var req HostTokenRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		var ttl time.Duration
		if req.TTL != "" {
			d, err := time.ParseDuration(req.TTL)
			if err != nil {
				writeError(w, http.StatusBadRequest, err)
				return
			}
			ttl = d
		}
		tok, err := c.opts.Host.CreateToken(req.Name, req.ReadOnly, ttl)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusCreated, tok)
	})
	mux.HandleFunc("GET /host/tokens", func(w http.ResponseWriter, _ *http.Request) {
		if c.opts.Host == nil {
			writeError(w, http.StatusNotFound, errors.New("hosting is not enabled for this mount; remount with --host"))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"tokens": c.opts.Host.ListTokens()})
	})
	mux.HandleFunc("DELETE /host/tokens/{id}", func(w http.ResponseWriter, r *http.Request) {
		if c.opts.Host == nil {
			writeError(w, http.StatusNotFound, errors.New("hosting is not enabled for this mount; remount with --host"))
			return
		}
		id := r.PathValue("id")
		if err := c.opts.Host.RevokeToken(id); err != nil {
			writeError(w, http.StatusNotFound, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"revoked": true, "id": id})
	})
	return mux
}

func readInfos(stateDir string) ([]MountInfo, error) {
	entries, err := os.ReadDir(mountsDir(stateDir))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []MountInfo
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(mountsDir(stateDir), ent.Name()))
		if err != nil {
			continue
		}
		var info MountInfo
		if json.Unmarshal(data, &info) == nil && info.ID != "" {
			out = append(out, info)
		}
	}
	return out, nil
}

func socketClient(sock string, timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
		},
	}
}

func call(ctx context.Context, sock, method, path string, body any, timeout time.Duration, out any) error {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://mount"+path, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := socketClient(sock, timeout).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&e)
		if e.Error == "" {
			e.Error = resp.Status
		}
		return errors.New(e.Error)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

func pidAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	return p.Signal(syscall.Signal(0)) == nil
}

func probe(ctx context.Context, info MountInfo) MountInfo {
	var live MountInfo
	if err := call(ctx, info.Socket, http.MethodGet, "/status", nil, time.Second, &live); err == nil {
		return live
	}
	if pidAlive(info.PID) {
		info.Status = StatusUnresponsive
	} else {
		info.Status = StatusStopped
	}
	if info.AccessCutoffs == nil {
		info.AccessCutoffs = []string{}
	}
	return info
}

func ListMounts(ctx context.Context, stateDir string) ([]MountInfo, error) {
	infos, err := readInfos(stateDir)
	if err != nil {
		return nil, err
	}
	out := make([]MountInfo, 0, len(infos))
	for _, info := range infos {
		out = append(out, probe(ctx, info))
	}
	return out, nil
}

func FindMount(ctx context.Context, stateDir, target string) (MountInfo, error) {
	infos, err := readInfos(stateDir)
	if err != nil {
		return MountInfo{}, err
	}
	norm := NormalizeMountpoint(target)
	for _, info := range infos {
		if info.ID == target || info.Mountpoint == norm || (info.SpaceID != "" && info.SpaceID == target) {
			return probe(ctx, info), nil
		}
	}
	return MountInfo{}, fmt.Errorf("%w: %s", ErrMountNotFound, target)
}

func CleanStaleMount(stateDir string, info MountInfo) error {
	_ = os.Remove(info.Socket)
	err := os.Remove(filepath.Join(mountsDir(stateDir), info.ID+".json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func liveMount(ctx context.Context, stateDir, target string) (MountInfo, error) {
	info, err := FindMount(ctx, stateDir, target)
	if err != nil {
		return info, err
	}
	if info.Status != StatusMounted {
		return info, fmt.Errorf("mount %s is %s", info.Mountpoint, strings.ToLower(info.Status))
	}
	return info, nil
}

func RequestUnmount(ctx context.Context, stateDir, target string) (UnmountResult, error) {
	info, err := FindMount(ctx, stateDir, target)
	if err != nil {
		return UnmountResult{}, err
	}
	if info.Status == StatusStopped {
		if err := CleanStaleMount(stateDir, info); err != nil {
			return UnmountResult{}, err
		}
		return UnmountResult{Status: "cleaned", Mountpoint: info.Mountpoint}, nil
	}
	var res UnmountResult
	if err := call(ctx, info.Socket, http.MethodPost, "/unmount", struct{}{}, 0, &res); err != nil {
		return UnmountResult{}, err
	}
	if res.Mountpoint == "" {
		res.Mountpoint = info.Mountpoint
	}
	return res, nil
}

func RequestTrim(ctx context.Context, stateDir, target string) (TrimResult, error) {
	info, err := liveMount(ctx, stateDir, target)
	if err != nil {
		return TrimResult{}, err
	}
	var res TrimResult
	err = call(ctx, info.Socket, http.MethodPost, "/trim", struct{}{}, 0, &res)
	return res, err
}

func RequestPrefetch(ctx context.Context, stateDir, target, path string, blobs bool) (posixfs.PrefetchStats, error) {
	info, err := liveMount(ctx, stateDir, target)
	if err != nil {
		return posixfs.PrefetchStats{}, err
	}
	var res posixfs.PrefetchStats
	err = call(ctx, info.Socket, http.MethodPost, "/prefetch", PrefetchRequest{Path: path, Blobs: blobs}, 0, &res)
	return res, err
}

func CreateHostToken(ctx context.Context, stateDir, target string, req HostTokenRequest) (MountInfo, json.RawMessage, error) {
	info, err := liveMount(ctx, stateDir, target)
	if err != nil {
		return info, nil, err
	}
	var raw json.RawMessage
	err = call(ctx, info.Socket, http.MethodPost, "/host/tokens", req, 10*time.Second, &raw)
	return info, raw, err
}

func ListHostTokens(ctx context.Context, stateDir, target string) (json.RawMessage, error) {
	info, err := liveMount(ctx, stateDir, target)
	if err != nil {
		return nil, err
	}
	var out struct {
		Tokens json.RawMessage `json:"tokens"`
	}
	err = call(ctx, info.Socket, http.MethodGet, "/host/tokens", nil, 10*time.Second, &out)
	return out.Tokens, err
}

func RevokeHostToken(ctx context.Context, stateDir, target, id string) error {
	info, err := liveMount(ctx, stateDir, target)
	if err != nil {
		return err
	}
	return call(ctx, info.Socket, http.MethodDelete, "/host/tokens/"+id, nil, 10*time.Second, nil)
}
