package smb2

import (
	"context"
	"encoding/base64"
	"fmt"
	"path"
	"sort"
	"strings"
	"sync"
	"time"

	"supadrive/internal/spaceapi"
)

type memEntry struct {
	id      string
	kind    string
	data    []byte
	mode    uint32
	version int
}

type memBackend struct {
	spaceapi.Backend
	mu      sync.Mutex
	rev     int64
	next    int
	entries map[string]*memEntry
}

func newMemBackend() *memBackend {
	return &memBackend{entries: make(map[string]*memEntry)}
}

func memPath(p string) string {
	return path.Clean("/" + p)
}

func (m *memBackend) itemLocked(p string, e *memEntry) spaceapi.FileSpaceItem {
	size := uint64(len(e.data))
	mode := e.mode
	it := spaceapi.FileSpaceItem{ID: e.id, FileSpaceID: "s-smb", Kind: e.kind, Name: path.Base(p), Mode: &mode,
		Version: e.version, SizeBytes: &size, ModifiedAt: time.Now().UTC().Format(time.RFC3339Nano)}
	if e.kind == "file" {
		it.ObjectKey = "obj/" + e.id
		it.ObjectETag = fmt.Sprintf("v%d", e.version)
	}
	return it
}

func (m *memBackend) putLocked(p, kind string, data []byte, mode uint32) *memEntry {
	m.rev++
	if e, ok := m.entries[p]; ok && e.kind == kind {
		e.data, e.mode = append([]byte(nil), data...), mode
		e.version++
		return e
	}
	m.next++
	e := &memEntry{id: fmt.Sprintf("m-%d", m.next), kind: kind, data: append([]byte(nil), data...), mode: mode, version: 1}
	m.entries[p] = e
	return e
}

func (m *memBackend) Tree(_ context.Context, p, _, _ string, _ int) (*spaceapi.TreeResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	dir := memPath(p)
	resp := &spaceapi.TreeResponse{Revision: m.rev, Path: dir}
	keys := make([]string, 0, len(m.entries))
	for k := range m.entries {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if path.Dir(k) == dir && k != "/" {
			resp.Items = append(resp.Items, m.itemLocked(k, m.entries[k]))
		}
	}
	return resp, nil
}

func (m *memBackend) Stat(_ context.Context, p, _ string) (*spaceapi.StatResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.entries[memPath(p)]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	return &spaceapi.StatResponse{Revision: m.rev, Path: p, Item: m.itemLocked(memPath(p), e)}, nil
}

func (m *memBackend) ContentURL(_ context.Context, p, _ string) (*spaceapi.ContentURLResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.entries[memPath(p)]
	if !ok {
		return nil, &spaceapi.APIError{StatusCode: 404}
	}
	return &spaceapi.ContentURLResponse{RawBytes: append([]byte(nil), e.data...), Item: m.itemLocked(memPath(p), e)}, nil
}

func perm(m *uint32, def uint32) uint32 {
	if m == nil {
		return def
	}
	return *m & 0o7777
}

func (m *memBackend) Batch(_ context.Context, _ string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	resp := &spaceapi.BatchResponse{}
	for _, op := range ops {
		var touched string
		switch op.Op {
		case "mkdir":
			touched = memPath(op.Path)
			if _, ok := m.entries[touched]; !ok {
				m.putLocked(touched, "folder", nil, perm(op.Mode, 0o755))
			}
		case "put_inline":
			touched = memPath(op.Path)
			data, _ := base64.StdEncoding.DecodeString(*op.ContentBase64)
			m.putLocked(touched, "file", data, perm(op.Mode, 0o644))
		case "rename":
			from, to := memPath(op.FromPath), memPath(op.ToPath)
			for k, e := range m.entries {
				if k == from || strings.HasPrefix(k, from+"/") {
					delete(m.entries, k)
					m.entries[to+strings.TrimPrefix(k, from)] = e
				}
			}
			m.rev++
			touched = to
		case "delete":
			p := memPath(op.Path)
			for k := range m.entries {
				if k == p || strings.HasPrefix(k, p+"/") {
					delete(m.entries, k)
				}
			}
			m.rev++
		default:
			return nil, &spaceapi.APIError{StatusCode: 400}
		}
		res := spaceapi.BatchOpResult{Op: op.Op, Status: "committed", Revision: m.rev}
		if e, ok := m.entries[touched]; ok {
			it := m.itemLocked(touched, e)
			res.Item = &it
		}
		resp.Results = append(resp.Results, res)
	}
	resp.Revision = m.rev
	return resp, nil
}

func (m *memBackend) Changes(context.Context, string, string, string, int64, int) (*spaceapi.ChangesResponse, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return &spaceapi.ChangesResponse{Revision: m.rev}, nil
}
