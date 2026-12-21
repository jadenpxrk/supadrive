package s3meta

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"time"

	"supadrive/internal/spaceapi"
)

func (b *Backend) sync(ctx context.Context) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.syncLocked(ctx)
}

func (b *Backend) syncLocked(ctx context.Context) error {
	if !b.loaded {
		st := newSnapshotState(b.defaultCaseSens)
		var baseRev int64
		headData, _, err := b.store.Get(ctx, b.layout.headKey())
		if err == nil {
			var head headRecord
			if json.Unmarshal(headData, &head) == nil {
				st.CaseSensitive = head.CaseSensitive
				if head.SnapshotKey != "" {
					snap, snapErr := b.loadSnapshot(ctx, head.SnapshotKey)
					if snapErr == nil {
						st = snap
						ensureStateMaps(st)
						baseRev = head.SnapshotRevision
						if baseRev == 0 {
							baseRev = st.Revision
						}
					}
				}
			}
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		idx := newStateIndex()
		idx.rebuild(st)
		b.state = st
		b.idx = idx
		b.snapshotBaseRev = baseRev
		b.changeLog = nil
		b.loaded = true
	}
	return b.replayTailLocked(ctx)
}

func (b *Backend) appendChangesLocked(changes []spaceapi.FileSpaceChange) {
	if len(changes) == 0 {
		return
	}
	b.changeLog = append(b.changeLog, changes...)
	if b.maxChangeLog <= 0 || len(b.changeLog) <= b.maxChangeLog {
		return
	}
	cut := len(b.changeLog) - b.maxChangeLog
	cutRev := b.changeLog[cut-1].Revision
	for cut < len(b.changeLog) && b.changeLog[cut].Revision == cutRev {
		cut++
	}
	if cutRev > b.snapshotBaseRev {
		b.snapshotBaseRev = cutRev
	}
	remaining := make([]spaceapi.FileSpaceChange, len(b.changeLog)-cut)
	copy(remaining, b.changeLog[cut:])
	b.changeLog = remaining
}

func (b *Backend) replayTailLocked(ctx context.Context) error {
	commitsPrefix := b.layout.commitsPrefix()
	afterKey := b.layout.commitKey(b.state.Revision)
	for {
		keys, err := b.store.ListAfter(ctx, commitsPrefix, afterKey, 1000)
		if err != nil {
			return err
		}
		if len(keys) == 0 {
			return nil
		}
		afterKey = keys[len(keys)-1]
		for _, k := range keys {
			raw, _, err := b.store.Get(ctx, k)
			if err != nil {
				if errors.Is(err, ErrNotFound) {
					continue
				}
				return err
			}
			var rec CommitRecord
			if err := json.Unmarshal(raw, &rec); err != nil {
				return fmt.Errorf("s3meta: decode commit %s: %w", k, err)
			}
			if rec.Revision <= b.state.Revision {
				continue
			}
			applyCommit(b.state, b.idx, &rec)
			b.appendChangesLocked(rec.Changes)
		}
		if len(keys) < 1000 {
			return nil
		}
	}
}

func (b *Backend) loadSnapshot(ctx context.Context, key string) (*snapshotState, error) {
	raw, _, err := b.store.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	data, err := io.ReadAll(gz)
	if err != nil {
		return nil, err
	}
	var st snapshotState
	if err := json.Unmarshal(data, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func (b *Backend) writeCheckpoint(ctx context.Context, snap *snapshotState) {
	if snap == nil || snap.Revision <= 0 {
		return
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		return
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err := gz.Write(raw); err != nil {
		_ = gz.Close()
		return
	}
	if err := gz.Close(); err != nil {
		return
	}
	snapKey := b.layout.snapshotKey(snap.Revision)
	if _, err := b.store.PutIfNoneMatch(ctx, snapKey, "application/gzip", buf.Bytes()); err != nil && !errors.Is(err, ErrPreconditionFailed) {
		return
	}
	if existingData, _, err := b.store.Get(ctx, b.layout.headKey()); err == nil {
		var existing headRecord
		if json.Unmarshal(existingData, &existing) == nil && existing.Revision >= snap.Revision {
			return
		}
	}
	head := headRecord{
		Version:          1,
		Revision:         snap.Revision,
		SnapshotRevision: snap.Revision,
		SnapshotKey:      snapKey,
		CaseSensitive:    snap.CaseSensitive,
	}
	headJSON, err := json.Marshal(head)
	if err != nil {
		return
	}
	_, _ = b.store.Put(ctx, b.layout.headKey(), "application/json", bytes.NewReader(headJSON), int64(len(headJSON)))
}

func (b *Backend) commit(ctx context.Context, branch string, buildFn func(tx *stateTx) error) (int64, error) {
	b.commitMu.Lock()
	defer b.commitMu.Unlock()

	branchID := normBranch(branch)
	for attempt := 0; attempt < b.maxCASRetries; attempt++ {
		if attempt >= 2 {
			delay := time.Duration(10+rand.Intn(40)) * time.Millisecond
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(delay):
			}
		}

		b.mu.Lock()
		if !b.loaded {
			if err := b.syncLocked(ctx); err != nil {
				b.mu.Unlock()
				return 0, err
			}
		}
		nextRev := b.state.Revision + 1
		tx, err := newStateTx(b.state, b.idx, nextRev, branchID, b.nowRFC3339(), b.fileSpaceID)
		if err == nil {
			err = buildFn(tx)
		}
		if err != nil {
			b.mu.Unlock()
			return 0, err
		}
		rec := tx.finalize()
		curRev := b.state.Revision
		b.mu.Unlock()

		if rec == nil {
			return curRev, nil
		}

		payload, err := json.Marshal(rec)
		if err != nil {
			return 0, err
		}

		_, putErr := b.store.PutIfNoneMatch(ctx, b.layout.commitKey(rec.Revision), "application/json", payload)
		if putErr != nil {
			if errors.Is(putErr, ErrPreconditionFailed) {
				if err := b.sync(ctx); err != nil {
					return 0, err
				}
				continue
			}
			return 0, putErr
		}

		var snap *snapshotState
		b.mu.Lock()
		if b.state.Revision == rec.Revision-1 {
			applyCommit(b.state, b.idx, rec)
			b.appendChangesLocked(rec.Changes)
		} else if b.state.Revision < rec.Revision-1 {
			_ = b.replayTailLocked(ctx)
		}
		if b.checkpointInterval > 0 && rec.Revision%b.checkpointInterval == 0 && b.state.Revision == rec.Revision {
			snap = cloneState(b.state)
		}
		b.mu.Unlock()

		if snap != nil {
			b.writeCheckpoint(ctx, snap)
		}
		return rec.Revision, nil
	}
	return 0, apiErr(409, "cas_conflict", "metadata commit exceeded retry limit")
}

func (b *Backend) commitItem(ctx context.Context, branch string, withNlink bool, fn func(tx *stateTx) (*spaceapi.FileSpaceItem, error)) (*spaceapi.CommitResult, error) {
	var committed spaceapi.FileSpaceItem
	rev, err := b.commit(ctx, branch, func(tx *stateTx) error {
		it, err := fn(tx)
		if err != nil {
			return err
		}
		committed = *cloneItem(it)
		if withNlink {
			committed.Nlink = tx.nlinkOf(it)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &spaceapi.CommitResult{
		Status:   "ok",
		Revision: rev,
		Item:     committed,
		ItemID:   committed.ID,
	}, nil
}
