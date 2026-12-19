package posixfs

import (
	"context"
	"strings"
	"sync"
	"time"
)

type ActivityEntry struct {
	Timestamp time.Time `json:"timestamp"`
	Op        string    `json:"op"`
	Path      string    `json:"path"`
	Bytes     int64     `json:"bytes"`
}

type EngineStats struct {
	PendingOps     int             `json:"pending_ops"`
	PendingBytes   int64           `json:"pending_bytes"`
	CacheBytes     int64           `json:"cache_bytes"`
	MaxCacheBytes  int64           `json:"max_cache_bytes"`
	OpenHandles    int             `json:"open_handles"`
	TotalReads     uint64          `json:"total_reads"`
	TotalWrites    uint64          `json:"total_writes"`
	LastRevision   int64           `json:"last_revision"`
	AccessCutoff   string          `json:"access_cutoff,omitempty"`
	RecentActivity []ActivityEntry `json:"recent_activity"`
}

type PrefetchStats struct {
	Directories int   `json:"directories"`
	Files       int   `json:"files"`
	Bytes       int64 `json:"bytes"`
	Failed      int   `json:"failed"`
}

const prefetchWorkers = 8

func (e *Engine) recordActivityLocked(op, path string, n int64) {
	switch op {
	case "read":
		e.totalReads++
	case "write":
		e.totalWrites++
	}
	entry := ActivityEntry{Timestamp: time.Now(), Op: op, Path: path, Bytes: n}
	if len(e.activity) >= activityRingSize {
		copy(e.activity, e.activity[1:])
		e.activity[len(e.activity)-1] = entry
		return
	}
	e.activity = append(e.activity, entry)
}

func (e *Engine) recordFlushLocked(batch []preparedOp) {
	var total int64
	path := ""
	for _, p := range batch {
		total += int64(len(p.bytes)) + p.size
		if path == "" {
			path = p.raw.path
			if path == "" {
				path = p.raw.toPath
			}
		}
	}
	e.recordActivityLocked("flush", path, total)
}

func (e *Engine) Stats() EngineStats {
	e.mu.Lock()
	defer e.mu.Unlock()
	st := EngineStats{
		PendingOps:     len(e.queue),
		CacheBytes:     e.totalCacheBytes,
		MaxCacheBytes:  e.opts.MaxCacheBytes,
		OpenHandles:    len(e.handles),
		TotalReads:     e.totalReads,
		TotalWrites:    e.totalWrites,
		LastRevision:   e.lastRevision,
		AccessCutoff:   e.accessCutoff,
		RecentActivity: append([]ActivityEntry(nil), e.activity...),
	}
	seen := make(map[uint64]bool)
	for _, op := range e.queue {
		if op.op != opPut || seen[op.ino] {
			continue
		}
		seen[op.ino] = true
		if n := e.nodes[op.ino]; n != nil {
			st.PendingBytes += int64(n.size)
		}
	}
	return st
}

func (e *Engine) Trim() (int, int64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	evicted := 0
	var freed int64
	for _, n := range e.nodes {
		if n.kind != "file" || !n.cache.loaded || !n.hasRemoteContent || n.dirty || n.unlinked ||
			n.openHandles > 0 || e.inFlightInos[n.ino] {
			continue
		}
		freed += n.cacheBytes
		evicted++
		e.dropCacheLocked(n)
	}
	return evicted, freed
}

func (e *Engine) Prefetch(ctx context.Context, rootPath string, includeBlobs bool) (PrefetchStats, error) {
	var st PrefetchStats
	attr, err := e.ResolvePath(ctx, rootPath)
	if err != nil {
		return st, err
	}
	var files []uint64
	if !attr.IsDir {
		if attr.IsFile {
			files = append(files, attr.Ino)
		}
	} else {
		stack := []uint64{attr.Ino}
		for len(stack) > 0 {
			if err := ctx.Err(); err != nil {
				return st, err
			}
			dir := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			entries, err := e.Readdir(ctx, dir)
			if err != nil {
				return st, err
			}
			st.Directories++
			for _, ent := range entries {
				switch {
				case ent.IsDir:
					stack = append(stack, ent.Ino)
				case !ent.IsSymlink:
					files = append(files, ent.Ino)
				}
			}
		}
	}
	st.Files = len(files)
	if !includeBlobs || len(files) == 0 {
		return st, nil
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	work := make(chan uint64)
	for i := 0; i < prefetchWorkers && i < len(files); i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ino := range work {
				err := e.ensureContentLoaded(ctx, ino)
				attr, attrErr := e.Getattr(ctx, ino)
				mu.Lock()
				if err != nil || attrErr != nil {
					st.Failed++
				} else {
					st.Bytes += int64(attr.Size)
				}
				mu.Unlock()
			}
		}()
	}
feed:
	for _, ino := range files {
		select {
		case <-ctx.Done():
			break feed
		case work <- ino:
		}
	}
	close(work)
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return st, err
	}
	return st, nil
}

func (e *Engine) ResolvePath(ctx context.Context, p string) (Attr, error) {
	ino := RootIno
	for _, seg := range splitSpacePath(p) {
		attr, err := e.Lookup(ctx, ino, seg)
		if err != nil {
			return Attr{}, err
		}
		ino = attr.Ino
	}
	return e.Getattr(ctx, ino)
}

func splitSpacePath(p string) []string {
	var out []string
	for _, seg := range strings.Split(p, "/") {
		if seg != "" && seg != "." {
			out = append(out, seg)
		}
	}
	return out
}
