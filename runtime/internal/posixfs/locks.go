package posixfs

import (
	"context"
	"errors"
	"fmt"
	"math"
	"syscall"
	"time"

	"supadrive/internal/spaceapi"
)

const (
	lockEOF           uint64 = math.MaxInt64
	lockTTLSeconds           = 30
	lockRenewInterval        = 10 * time.Second
	lockRetryInterval        = 50 * time.Millisecond
)

type FileLock struct {
	Start uint64
	End   uint64
	Type  uint32
	PID   uint32
}

type lockBackend interface {
	AcquireLock(ctx context.Context, req spaceapi.AcquireFileLockRequest) (*spaceapi.FileLockRecord, *spaceapi.FileLockConflict, error)
	ReleaseLock(ctx context.Context, req spaceapi.ReleaseFileLockRequest) (bool, error)
	ListLocks(ctx context.Context, path, branch string) ([]spaceapi.FileLockRecord, error)
}

type heldLock struct {
	lock       FileLock
	remotePath string
}

type remoteLockRef struct {
	path  string
	owner uint64
	lock  FileLock
}

func normalizeLock(lk FileLock) FileLock {
	if lk.End > lockEOF {
		lk.End = lockEOF
	}
	return lk
}

func locksConflict(a, b FileLock) bool {
	if a.Type != syscall.F_WRLCK && b.Type != syscall.F_WRLCK {
		return false
	}
	return a.Start <= b.End && b.Start <= a.End
}

func (e *Engine) remoteOwner(owner uint64) string {
	return fmt.Sprintf("%s:%d", e.mountID, owner)
}

func (e *Engine) acquireRequest(ref remoteLockRef) spaceapi.AcquireFileLockRequest {
	req := spaceapi.AcquireFileLockRequest{
		Path:       ref.path,
		Branch:     e.opts.Branch,
		OwnerID:    e.remoteOwner(ref.owner),
		LockType:   "read",
		RangeStart: int64(ref.lock.Start),
		RangeEnd:   -1,
		TTLSeconds: lockTTLSeconds,
	}
	if ref.lock.Type == syscall.F_WRLCK {
		req.LockType = "write"
	}
	if ref.lock.End < lockEOF {
		req.RangeEnd = int64(ref.lock.End)
	}
	return req
}

func (e *Engine) lockTarget(ctx context.Context, fhID uint64, flushProvisional bool) (uint64, string, error) {
	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return 0, "", syscall.EBADF
	}
	ino := fh.ino
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return 0, "", syscall.ENOENT
	}
	_, remote := e.opts.Backend.(lockBackend)
	provisional := isProvisionalID(n.itemID)
	e.mu.Unlock()
	if !remote {
		return ino, "", nil
	}
	if provisional && flushProvisional && !e.opts.ReadOnly {
		if err := e.FlushAll(ctx); err != nil {
			return 0, "", err
		}
	}
	e.mu.Lock()
	var path string
	hasPath := false
	if n, ok := e.nodes[ino]; ok && !isProvisionalID(n.itemID) {
		path, hasPath = e.nodePathLocked(n)
	}
	e.mu.Unlock()
	if !hasPath {
		return ino, "", nil
	}
	remotePath, err := e.encodeRemotePath(path)
	if err != nil {
		return 0, "", err
	}
	return ino, remotePath, nil
}

func (e *Engine) localConflictLocked(ino, owner uint64, lk FileLock) (FileLock, bool) {
	for other, held := range e.locks[ino] {
		if other != owner && locksConflict(lk, held.lock) {
			return held.lock, true
		}
	}
	return FileLock{}, false
}

func (e *Engine) Getlk(ctx context.Context, fhID, owner uint64, lk FileLock) (FileLock, error) {
	lk = normalizeLock(lk)
	ino, remotePath, err := e.lockTarget(ctx, fhID, false)
	if err != nil {
		return FileLock{}, err
	}
	e.mu.Lock()
	conflict, found := e.localConflictLocked(ino, owner, lk)
	e.mu.Unlock()
	if found {
		return conflict, nil
	}
	if remotePath != "" {
		recs, err := e.opts.Backend.(lockBackend).ListLocks(ctx, remotePath, e.opts.Branch)
		if err != nil {
			return FileLock{}, mapError(err)
		}
		self := e.remoteOwner(owner)
		for _, rec := range recs {
			if rec.OwnerID == self {
				continue
			}
			other := FileLock{Start: uint64(rec.RangeStart), End: lockEOF, Type: syscall.F_RDLCK}
			if rec.RangeEnd >= 0 {
				other.End = uint64(rec.RangeEnd)
			}
			if rec.LockType == "write" {
				other.Type = syscall.F_WRLCK
			}
			if locksConflict(lk, other) {
				return other, nil
			}
		}
	}
	return FileLock{Type: syscall.F_UNLCK}, nil
}

func (e *Engine) Setlk(ctx context.Context, fhID, owner uint64, lk FileLock, blocking bool) error {
	lk = normalizeLock(lk)
	switch lk.Type {
	case syscall.F_UNLCK:
		return e.unlock(ctx, fhID, owner)
	case syscall.F_RDLCK:
	case syscall.F_WRLCK:
		if e.opts.ReadOnly {
			return syscall.EBADF
		}
	default:
		return syscall.EINVAL
	}
	ino, remotePath, err := e.lockTarget(ctx, fhID, true)
	if err != nil {
		return mapError(err)
	}
	for {
		err := e.tryLock(ctx, fhID, ino, owner, lk, remotePath)
		if !errors.Is(err, syscall.EAGAIN) || !blocking {
			return err
		}
		timer := time.NewTimer(lockRetryInterval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return syscall.EINTR
		case <-e.stopCh:
			timer.Stop()
			return syscall.EINTR
		case <-timer.C:
		}
	}
}

func (e *Engine) tryLock(ctx context.Context, fhID, ino, owner uint64, lk FileLock, remotePath string) error {
	e.mu.Lock()
	_, found := e.localConflictLocked(ino, owner, lk)
	e.mu.Unlock()
	if found {
		return syscall.EAGAIN
	}
	ref := remoteLockRef{path: remotePath, owner: owner, lock: lk}
	if remotePath != "" {
		_, _, err := e.opts.Backend.(lockBackend).AcquireLock(ctx, e.acquireRequest(ref))
		if errors.Is(err, spaceapi.ErrFileLocked) {
			return syscall.EAGAIN
		}
		if err != nil {
			return mapError(err)
		}
	}
	e.mu.Lock()
	if _, found := e.localConflictLocked(ino, owner, lk); found {
		e.mu.Unlock()
		if remotePath != "" {
			_ = e.releaseRemoteLocks(ctx, []remoteLockRef{ref})
		}
		return syscall.EAGAIN
	}
	if e.locks[ino] == nil {
		e.locks[ino] = make(map[uint64]heldLock)
	}
	e.locks[ino][owner] = heldLock{lock: lk, remotePath: remotePath}
	if e.fhOwners[fhID] == nil {
		e.fhOwners[fhID] = make(map[uint64]bool)
	}
	e.fhOwners[fhID][owner] = true
	e.mu.Unlock()
	return nil
}

func (e *Engine) unlock(ctx context.Context, fhID, owner uint64) error {
	e.mu.Lock()
	fh, ok := e.handles[fhID]
	if !ok {
		e.mu.Unlock()
		return syscall.EBADF
	}
	refs := e.removeLockLocked(fh.ino, owner, nil)
	e.mu.Unlock()
	return mapError(e.releaseRemoteLocks(ctx, refs))
}

func (e *Engine) removeLockLocked(ino, owner uint64, refs []remoteLockRef) []remoteLockRef {
	held, ok := e.locks[ino][owner]
	if !ok {
		return refs
	}
	delete(e.locks[ino], owner)
	if len(e.locks[ino]) == 0 {
		delete(e.locks, ino)
	}
	if held.remotePath != "" {
		refs = append(refs, remoteLockRef{path: held.remotePath, owner: owner, lock: held.lock})
	}
	return refs
}

func (e *Engine) dropHandleLocksLocked(fhID, ino uint64) []remoteLockRef {
	var refs []remoteLockRef
	for owner := range e.fhOwners[fhID] {
		refs = e.removeLockLocked(ino, owner, refs)
	}
	delete(e.fhOwners, fhID)
	return refs
}

func (e *Engine) releaseRemoteLocks(ctx context.Context, refs []remoteLockRef) error {
	lb, ok := e.opts.Backend.(lockBackend)
	if !ok {
		return nil
	}
	var firstErr error
	for _, ref := range refs {
		_, err := lb.ReleaseLock(ctx, spaceapi.ReleaseFileLockRequest{
			Path:    ref.path,
			Branch:  e.opts.Branch,
			OwnerID: e.remoteOwner(ref.owner),
		})
		var apiErr *spaceapi.APIError
		if err != nil && !(errors.As(err, &apiErr) && apiErr.StatusCode == 404) && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (e *Engine) remoteLocksLocked() []remoteLockRef {
	var refs []remoteLockRef
	for _, owners := range e.locks {
		for owner, held := range owners {
			if held.remotePath != "" {
				refs = append(refs, remoteLockRef{path: held.remotePath, owner: owner, lock: held.lock})
			}
		}
	}
	return refs
}

func (e *Engine) lockHeartbeatLoop() {
	defer e.wg.Done()
	ticker := time.NewTicker(lockRenewInterval)
	defer ticker.Stop()
	lb := e.opts.Backend.(lockBackend)
	for {
		select {
		case <-e.stopCh:
			return
		case <-ticker.C:
			e.mu.Lock()
			refs := e.remoteLocksLocked()
			e.mu.Unlock()
			for _, ref := range refs {
				_, _, _ = lb.AcquireLock(context.Background(), e.acquireRequest(ref))
			}
		}
	}
}

func (e *Engine) releaseAllRemoteLocks() {
	e.mu.Lock()
	refs := e.remoteLocksLocked()
	e.locks = make(map[uint64]map[uint64]heldLock)
	e.fhOwners = make(map[uint64]map[uint64]bool)
	e.mu.Unlock()
	_ = e.releaseRemoteLocks(context.Background(), refs)
}
