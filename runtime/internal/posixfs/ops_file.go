package posixfs

import (
	"context"
	"fmt"
	"syscall"
	"time"
)

func (e *Engine) Create(ctx context.Context, parentIno uint64, name string, flags uint32, mode uint32) (Attr, uint64, error) {
	if e.opts.ReadOnly {
		return Attr{}, 0, syscall.EROFS
	}
	if err := validateName(name); err != nil {
		return Attr{}, 0, err
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, 0, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, 0, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, 0, syscall.ENOTDIR
	}
	key := e.nameKey(name)
	if existingIno, exists := parent.children[key]; exists {
		if flags&uint32(syscall.O_EXCL) != 0 {
			return Attr{}, 0, syscall.EEXIST
		}
		existing := e.nodes[existingIno]
		if existing == nil || existing.unlinked {
			return Attr{}, 0, syscall.ENOENT
		}
		if existing.kind == "folder" {
			return Attr{}, 0, syscall.EISDIR
		}
		if flags&uint32(syscall.O_TRUNC) != 0 {
			if err := existing.cache.truncate(existing.ino, 0); err != nil {
				return Attr{}, 0, mapError(err)
			}
			e.touchCacheLocked(existing, 0)
			existing.size = 0
			existing.mtime = time.Now()
			existing.ctime = existing.mtime
			existing.writeGen++
			existing.dirty = true
			existing.dirtyContent = true
			fh := e.openHandleLocked(existing, flags)
			if p, ok := e.nodePathLocked(existing); ok {
				e.enqueuePutLocked(existing, p)
			}
			return e.nodeAttrLocked(existing), fh.id, nil
		}
		fh := e.openHandleLocked(existing, flags)
		return e.nodeAttrLocked(existing), fh.id, nil
	}

	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, 0, syscall.ENOENT
	}
	now := time.Now()
	ino := e.nextIno
	e.nextIno++
	m := mode & 0o7777
	if m == 0 {
		m = 0o644
	}
	n := &node{
		ino:          ino,
		itemID:       fmt.Sprintf("local-%d", ino),
		parentIno:    parentIno,
		name:         name,
		kind:         "file",
		mode:         syscall.S_IFREG | m,
		version:      1,
		contentType:  "application/octet-stream",
		atime:        now,
		mtime:        now,
		ctime:        now,
		dirty:        true,
		dirtyContent: true,
		cache:        nodeCache{cacheDir: e.opts.CacheDir, loaded: true},
	}
	if err := n.cache.setBytes(ino, nil); err != nil {
		return Attr{}, 0, mapError(err)
	}
	e.nodes[ino] = n
	e.itemIDToIno[n.itemID] = ino
	parent.children[key] = ino
	parent.childNames[key] = name
	parent.mtime = now
	parent.ctime = now

	fh := e.openHandleLocked(n, flags)
	e.enqueuePutLocked(n, joinSpacePath(parentPath, name))
	e.recordActivityLocked("create", joinSpacePath(parentPath, name), 0)
	return e.nodeAttrLocked(n), fh.id, nil
}

func (e *Engine) Open(_ context.Context, ino uint64, flags uint32) (uint64, error) {
	writable := isWriteFlag(flags)
	if writable && e.opts.ReadOnly {
		return 0, syscall.EROFS
	}
	e.mu.Lock()
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return 0, syscall.ENOENT
	}
	if n.kind == "folder" && writable {
		e.mu.Unlock()
		return 0, syscall.EISDIR
	}
	if flags&uint32(syscall.O_TRUNC) != 0 && writable {
		if err := n.cache.truncate(n.ino, 0); err != nil {
			e.mu.Unlock()
			return 0, mapError(err)
		}
		e.touchCacheLocked(n, 0)
		n.size = 0
		n.mtime = time.Now()
		n.ctime = n.mtime
		n.writeGen++
		fh := e.openHandleLocked(n, flags)
		if p, ok := e.nodePathLocked(n); ok {
			n.dirty = true
			n.dirtyContent = true
			e.enqueuePutLocked(n, p)
		}
		e.mu.Unlock()
		return fh.id, nil
	}
	fh := e.openHandleLocked(n, flags)
	e.mu.Unlock()
	return fh.id, nil
}

func (e *Engine) openHandleLocked(n *node, flags uint32) *fileHandle {
	id := e.nextHandle
	e.nextHandle++
	fh := &fileHandle{
		id:    id,
		ino:   n.ino,
		flags: flags,
	}
	e.handles[id] = fh
	n.openHandles++
	return fh
}

func (e *Engine) Read(ctx context.Context, fhID uint64, off int64, length int) ([]byte, error) {
	if off < 0 {
		return nil, syscall.EINVAL
	}
	if length <= 0 {
		return []byte{}, nil
	}

	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return nil, syscall.EBADF
	}
	n, ok := e.nodes[fh.ino]
	if !ok {
		e.mu.Unlock()
		return nil, syscall.ENOENT
	}
	if n.kind != "file" {
		e.mu.Unlock()
		return nil, syscall.EISDIR
	}
	p, _ := e.nodePathLocked(n)
	e.recordActivityLocked("read", p, int64(length))
	if n.cache.loaded || !n.hasRemoteContent {
		e.touchCacheLocked(n, n.cacheBytes)
		data, err := n.cache.readAt(off, length)
		e.mu.Unlock()
		if err != nil {
			return nil, mapError(err)
		}
		return data, nil
	}
	if uint64(off) >= n.size {
		e.mu.Unlock()
		return []byte{}, nil
	}
	if n.size <= DefaultCacheReadLimit || n.encrypted || n.slabOffset != nil || e.hasEncryption() {
		ino := n.ino
		e.mu.Unlock()
		if err := e.ensureContentLoaded(ctx, ino); err != nil {
			return nil, err
		}
		e.mu.Lock()
		n, ok = e.nodes[ino]
		if !ok {
			e.mu.Unlock()
			return nil, syscall.ENOENT
		}
		data, err := n.cache.readAt(off, length)
		e.mu.Unlock()
		if err != nil {
			return nil, mapError(err)
		}
		return data, nil
	}
	path, hasPath := e.nodePathLocked(n)
	e.mu.Unlock()
	if !hasPath {
		return nil, syscall.EIO
	}
	remotePath, err := e.encodeRemotePath(path)
	if err != nil {
		return nil, mapError(err)
	}
	res, err := e.opts.Backend.ContentURL(ctx, remotePath, e.opts.Branch)
	if err != nil {
		return nil, mapError(err)
	}
	if res.URL == "" {
		if off >= int64(len(res.RawBytes)) {
			return []byte{}, nil
		}
		end := off + int64(length)
		if end > int64(len(res.RawBytes)) {
			end = int64(len(res.RawBytes))
		}
		return append([]byte(nil), res.RawBytes[off:end]...), nil
	}
	data, err := e.opts.Backend.FetchContent(ctx, res.URL, off, int64(length))
	if err != nil {
		return nil, mapError(err)
	}
	return data, nil
}

func (e *Engine) Write(ctx context.Context, fhID uint64, data []byte, off int64) (int, error) {
	if e.opts.ReadOnly {
		return 0, syscall.EROFS
	}
	if off < 0 {
		return 0, syscall.EINVAL
	}

	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return 0, syscall.EBADF
	}
	n, ok := e.nodes[fh.ino]
	if !ok {
		e.mu.Unlock()
		return 0, syscall.ENOENT
	}
	if n.kind != "file" {
		e.mu.Unlock()
		return 0, syscall.EISDIR
	}
	needLoad := n.hasRemoteContent && !n.cache.loaded && !n.dirtyContent && (off > 0 || uint64(len(data)) < n.size || fh.flags&uint32(syscall.O_APPEND) != 0)
	ino := n.ino
	e.mu.Unlock()

	if needLoad {
		if err := e.ensureContentLoaded(ctx, ino); err != nil {
			return 0, err
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	fh, ok = e.handles[fhID]
	if !ok {
		return 0, syscall.EBADF
	}
	n, ok = e.nodes[fh.ino]
	if !ok {
		return 0, syscall.ENOENT
	}
	writeOff := off
	if fh.flags&uint32(syscall.O_APPEND) != 0 {
		writeOff = int64(n.size)
	}
	newSize, err := n.cache.writeAt(n.ino, writeOff, data)
	if err != nil {
		return 0, mapError(err)
	}
	e.touchCacheLocked(n, int64(newSize))
	n.size = newSize
	now := time.Now()
	n.mtime = now
	n.ctime = now
	n.writeGen++
	if p, ok := e.nodePathLocked(n); ok {
		n.dirty = true
		n.dirtyContent = true
		e.enqueuePutLocked(n, p)
		e.recordActivityLocked("write", p, int64(len(data)))
	}
	return len(data), nil
}

func (e *Engine) Flush(_ context.Context, fhID uint64) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	fh, ok := e.handles[fhID]
	if !ok {
		return syscall.EBADF
	}
	n, ok := e.nodes[fh.ino]
	if !ok {
		return nil
	}
	if n.dirty && !n.unlinked && !e.opts.ReadOnly && n.size > 0 {
		e.signalFlushLocked()
	}
	return nil
}

func (e *Engine) Fsync(ctx context.Context, fhID uint64) error {
	if e.opts.ReadOnly {
		return nil
	}
	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return syscall.EBADF
	}
	ino := fh.ino
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if n.unlinked {
		e.mu.Unlock()
		return nil
	}
	if e.opts.RelaxedFsync {
		if n.dirty {
			e.signalFlushLocked()
		}
		e.mu.Unlock()
		return nil
	}
	e.mu.Unlock()
	return e.syncQueue(ctx, true)
}

func (e *Engine) Release(ctx context.Context, fhID uint64) error {
	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return nil
	}
	delete(e.handles, fhID)
	remote := e.dropHandleLocksLocked(fhID, fh.ino)
	n, ok := e.nodes[fh.ino]
	if ok {
		if n.openHandles > 0 {
			n.openHandles--
		}
		if n.unlinked && n.openHandles == 0 {
			e.forgetNodeLocked(n)
		} else if n.openHandles == 0 && n.dirty && !e.opts.ReadOnly {
			e.signalFlushLocked()
		} else if n.openHandles == 0 {
			e.evictCacheLocked(nil)
		}
	}
	e.mu.Unlock()
	e.releaseRemoteLocks(context.WithoutCancel(ctx), remote)
	return nil
}
