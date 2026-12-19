package hostproxy

import (
	"math"
	"sync"
	"time"

	"supadrive/internal/spaceapi"
)

const defaultLockTTL = 30 * time.Second

type lockTable struct {
	mu    sync.Mutex
	locks map[string][]spaceapi.FileLockRecord
}

func lockEnd(v int64) int64 {
	if v < 0 {
		return math.MaxInt64
	}
	return v
}

func (t *lockTable) liveLocked(path string, now time.Time) []spaceapi.FileLockRecord {
	kept := t.locks[path][:0]
	for _, l := range t.locks[path] {
		if exp, err := time.Parse(time.RFC3339Nano, l.ExpiresAt); err == nil && exp.After(now) {
			kept = append(kept, l)
		}
	}
	if len(kept) == 0 {
		delete(t.locks, path)
		return nil
	}
	t.locks[path] = kept
	return kept
}

func (t *lockTable) acquire(fileSpaceID, branch string, req spaceapi.AcquireFileLockRequest) (*spaceapi.FileLockRecord, *spaceapi.FileLockConflict) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now().UTC()
	current := t.liveLocked(req.Path, now)
	start, end := req.RangeStart, lockEnd(req.RangeEnd)
	for _, l := range current {
		if l.OwnerID == req.OwnerID {
			continue
		}
		if l.LockType != "write" && req.LockType != "write" {
			continue
		}
		if start <= lockEnd(l.RangeEnd) && l.RangeStart <= end {
			return nil, &spaceapi.FileLockConflict{OwnerID: l.OwnerID, LockType: l.LockType, RangeStart: l.RangeStart, RangeEnd: l.RangeEnd, ExpiresAt: l.ExpiresAt}
		}
	}
	ttl := defaultLockTTL
	if req.TTLSeconds > 0 {
		ttl = time.Duration(req.TTLSeconds) * time.Second
	}
	rec := spaceapi.FileLockRecord{
		FileSpaceID: fileSpaceID,
		BranchID:    branch,
		ItemID:      req.Path,
		OwnerID:     req.OwnerID,
		LockType:    req.LockType,
		RangeStart:  req.RangeStart,
		RangeEnd:    req.RangeEnd,
		ExpiresAt:   now.Add(ttl).Format(time.RFC3339Nano),
		UpdatedAt:   now.Format(time.RFC3339Nano),
	}
	if t.locks == nil {
		t.locks = make(map[string][]spaceapi.FileLockRecord)
	}
	kept := current[:0]
	for _, l := range current {
		if l.OwnerID != req.OwnerID {
			kept = append(kept, l)
		}
	}
	t.locks[req.Path] = append(kept, rec)
	return &rec, nil
}

func (t *lockTable) release(path, owner string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	current := t.liveLocked(path, time.Now().UTC())
	kept := current[:0]
	released := false
	for _, l := range current {
		if l.OwnerID == owner {
			released = true
			continue
		}
		kept = append(kept, l)
	}
	if len(kept) == 0 {
		delete(t.locks, path)
	} else {
		t.locks[path] = kept
	}
	return released
}

func (t *lockTable) list(path string) []spaceapi.FileLockRecord {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]spaceapi.FileLockRecord{}, t.liveLocked(path, time.Now().UTC())...)
}
