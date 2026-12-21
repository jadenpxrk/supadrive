package posixfs

import (
	"context"
	"errors"
	"time"
)

type opKind int

const (
	opMkdir opKind = iota
	opSymlink
	opRename
	opDelete
	opChmod
	opPut
	opLink
)

type dirtyOp struct {
	seq         uint64
	op          opKind
	ino         uint64
	path        string
	fromPath    string
	toPath      string
	target      string
	parents     bool
	replace     bool
	mode        *uint32
	contentType string
	gen         uint64
	linkDir     uint64
	linkName    string
}

type preparedOp struct {
	raw      dirtyOp
	bytes    []byte
	filePath string
	size     int64
	large    bool
}

func (e *Engine) enqueueLocked(op dirtyOp) uint64 {
	op.seq = e.nextSeq
	e.nextSeq++
	e.queue = append(e.queue, op)
	e.signalFlushLocked()
	return op.seq
}

func (e *Engine) enqueuePutLocked(n *node, path string) uint64 {
	mode := n.mode & 0o7777
	if len(e.queue) > 0 && !e.inFlightInos[n.ino] {
		last := &e.queue[len(e.queue)-1]
		if last.op == opPut && last.ino == n.ino && last.path == path {
			last.gen = n.writeGen
			last.mode = &mode
			last.contentType = n.contentType
			if n.openHandles == 0 {
				e.signalFlushLocked()
			}
			return last.seq
		}
	}
	op := dirtyOp{
		seq:         e.nextSeq,
		op:          opPut,
		ino:         n.ino,
		path:        path,
		mode:        &mode,
		contentType: n.contentType,
		gen:         n.writeGen,
	}
	e.nextSeq++
	e.queue = append(e.queue, op)
	if n.openHandles == 0 {
		e.signalFlushLocked()
	}
	return op.seq
}

func (e *Engine) cancelOpsForInoLocked(ino uint64) {
	if len(e.queue) == 0 {
		return
	}
	kept := e.queue[:0]
	for _, item := range e.queue {
		if item.ino == ino {
			continue
		}
		kept = append(kept, item)
	}
	e.queue = kept
}

func (e *Engine) signalFlushLocked() {
	if e.closed {
		return
	}
	select {
	case e.flushSignal <- struct{}{}:
	default:
	}
}

func (e *Engine) flushLoop() {
	defer e.wg.Done()
	ticker := time.NewTicker(e.opts.FlushInterval)
	defer ticker.Stop()

	for {
		select {
		case <-e.stopCh:
			return
		case <-e.flushSignal:
			_ = e.FlushAll(context.Background())
		case <-ticker.C:
			_ = e.FlushAll(context.Background())
		}
	}
}

func (e *Engine) FlushAll(ctx context.Context) error {
	return e.syncQueue(ctx, false)
}

func queueFlushedLocked(queue []dirtyOp, targetSeq uint64) bool {
	return len(queue) == 0 || queue[0].seq > targetSeq
}

func (e *Engine) syncQueue(ctx context.Context, group bool) error {
	e.mu.Lock()
	if len(e.queue) == 0 {
		e.mu.Unlock()
		return nil
	}
	targetSeq := e.queue[len(e.queue)-1].seq
	for !queueFlushedLocked(e.queue, targetSeq) {
		if e.flushing {
			done := e.flushDone
			e.mu.Unlock()
			select {
			case <-done:
			case <-ctx.Done():
				return ctx.Err()
			}
			e.mu.Lock()
			err := e.lastFlushErr
			if err != nil && !queueFlushedLocked(e.queue, targetSeq) &&
				!errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
				e.mu.Unlock()
				return err
			}
			continue
		}
		done := make(chan struct{})
		e.flushing = true
		e.flushDone = done
		e.mu.Unlock()

		err := e.leadFlush(ctx, group)

		e.mu.Lock()
		e.lastFlushErr = err
		e.flushing = false
		close(done)
		if err != nil {
			e.mu.Unlock()
			return err
		}
		group = false
	}
	e.mu.Unlock()
	return nil
}

func (e *Engine) leadFlush(ctx context.Context, group bool) error {
	if group && e.opts.FsyncGroupWindow > 0 {
		timer := time.NewTimer(e.opts.FsyncGroupWindow)
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-e.stopCh:
			timer.Stop()
		}
	}
	e.mu.Lock()
	if len(e.queue) == 0 {
		e.mu.Unlock()
		return nil
	}
	drainTarget := e.queue[len(e.queue)-1].seq
	e.mu.Unlock()
	return e.flushUpTo(ctx, drainTarget)
}

func (e *Engine) flushUpTo(ctx context.Context, targetSeq uint64) error {
	for {
		e.mu.Lock()
		if queueFlushedLocked(e.queue, targetSeq) {
			e.mu.Unlock()
			return nil
		}

		var batch []preparedOp
		for i := 0; i < len(e.queue) && len(batch) < e.opts.MaxBatchOps; i++ {
			item := e.queue[i]
			if item.seq > targetSeq {
				break
			}
			prep := preparedOp{raw: item}
			if item.op == opLink {
				if len(batch) == 0 {
					batch = append(batch, prep)
				}
				break
			}
			if item.op == opPut {
				n := e.nodes[item.ino]
				if n == nil {
					batch = append(batch, prep)
					continue
				}
				prep.raw.gen = n.writeGen
				if !e.hasEncryption() && n.cache.localPath != "" && n.size > uint64(e.opts.InlineMaxBytes) {
					if len(batch) > 0 {
						break
					}
					filePath, size, err := n.cache.snapshotToFile()
					if err != nil {
						e.mu.Unlock()
						return mapError(err)
					}
					prep.filePath = filePath
					prep.size = size
					prep.large = true
					batch = append(batch, prep)
					break
				}
				data, err := n.cache.snapshot()
				if err != nil {
					e.mu.Unlock()
					return mapError(err)
				}
				prep.bytes = data
				if len(data) > e.opts.InlineMaxBytes {
					if len(batch) > 0 {
						break
					}
					prep.large = true
					batch = append(batch, prep)
					break
				}
			}
			batch = append(batch, prep)
		}
		for _, p := range batch {
			e.inFlightInos[p.raw.ino] = true
		}
		e.mu.Unlock()

		var execErr error
		if len(batch) == 1 && batch[0].raw.op == opLink {
			execErr = e.flushLink(ctx, batch[0].raw)
		} else if len(batch) == 1 && batch[0].large {
			execErr = e.flushLargePut(ctx, batch[0])
		} else {
			execErr = e.flushBatch(ctx, batch)
		}

		e.mu.Lock()
		for _, p := range batch {
			delete(e.inFlightInos, p.raw.ino)
		}
		if execErr != nil {
			e.mu.Unlock()
			return execErr
		}
		e.removeCompletedOpsLocked(batch)
		e.recordFlushLocked(batch)
		e.evictCacheLocked(nil)
		e.mu.Unlock()
	}
}

func dekVersionPtr(v int) *int {
	if v <= 0 {
		return nil
	}
	return &v
}

func (e *Engine) removeCompletedOpsLocked(batch []preparedOp) {
	done := make(map[uint64]bool, len(batch))
	for _, p := range batch {
		done[p.raw.seq] = true
	}
	kept := e.queue[:0]
	for _, item := range e.queue {
		if done[item.seq] {
			continue
		}
		kept = append(kept, item)
	}
	e.queue = kept
}
