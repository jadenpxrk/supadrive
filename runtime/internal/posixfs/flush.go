package posixfs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"syscall"
	"time"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

const (
	sseInitialBackoff = 250 * time.Millisecond
	sseMaxBackoff     = 5 * time.Second
)

type slabPreparer interface {
	PrepareSlab(ctx context.Context, sizeBytes int64, branch string) (*spaceapi.SlabGrant, error)
}

type streamDownloader interface {
	DownloadToWriter(ctx context.Context, rawURL string, dst io.Writer) (int64, error)
}

type encryptionKeyFetcher interface {
	EncryptionKeyVersion(ctx context.Context, version int) (*spaceapi.EncryptionKeyInfo, error)
}

type eventSubscriber interface {
	SubscribeEvents(ctx context.Context, afterRev int64, branch string, onRevision func(int64)) error
}

type handlerSubscriber interface {
	SubscribeEventsWithHandlers(ctx context.Context, afterRev int64, branch string, handlers spaceapi.EventHandlers) error
}

type linkBackend interface {
	Link(ctx context.Context, targetPath, linkPath, branch string) (*spaceapi.CommitResult, error)
}

type subscribeFunc func(ctx context.Context, afterRev int64, branch string, handlers spaceapi.EventHandlers) error

type slabRef struct {
	objectKey     string
	offset        int64
	length        int64
	sizeBytes     int64
	contentSha256 string
	encrypted     bool
	encryptionIV  string
	dekVersion    int
}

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

func (e *Engine) flushBatch(ctx context.Context, batch []preparedOp) error {
	slabRefs := make(map[int]slabRef)
	fallbackLarge := make(map[int]bool)

	dek, dekVer := e.currentDek()
	if preparer, ok := e.opts.Backend.(slabPreparer); ok {
		encrypted := e.hasEncryption()
		var putIndices []int
		for i, p := range batch {
			if p.raw.op == opPut && (len(p.bytes) > 0 || encrypted) {
				putIndices = append(putIndices, i)
			}
		}
		if len(putIndices) > 0 {
			useSlabs := true
			for start := 0; start < len(putIndices) && useSlabs; {
				end := start
				var totalSize int64
				for end < len(putIndices) {
					entrySize := int64(len(batch[putIndices[end]].bytes))
					if encrypted {
						entrySize += int64(crypto.EncryptedOverhead)
					}
					if end > start && totalSize+entrySize > e.opts.PackBytes {
						break
					}
					totalSize += entrySize
					end++
				}
				if totalSize == 0 {
					start = end
					continue
				}
				grant, err := preparer.PrepareSlab(ctx, totalSize, e.opts.Branch)
				if err != nil {
					if isUnsupportedSlabError(err) {
						useSlabs = false
						break
					}
					return err
				}

				buf := bytes.NewBuffer(make([]byte, 0, totalSize))
				pendingRefs := make(map[int]slabRef, end-start)
				for _, idx := range putIndices[start:end] {
					plain := batch[idx].bytes
					offset := int64(buf.Len())
					sha := sha256.Sum256(plain)
					shaHex := hex.EncodeToString(sha[:])
					ref := slabRef{
						objectKey:     grant.ObjectKey,
						offset:        offset,
						sizeBytes:     int64(len(plain)),
						contentSha256: shaHex,
					}
					if encrypted {
						aad := fmt.Sprintf("%s:%s:%d", e.opts.FileSpaceID, grant.ObjectKey, offset)
						enc, err := crypto.EncryptEnvelope(dek, plain, aad)
						if err != nil {
							return err
						}
						ref.length = int64(len(enc))
						ref.encrypted = true
						ref.dekVersion = dekVer
						ref.encryptionIV = base64.StdEncoding.EncodeToString(enc[crypto.MagicLength : crypto.MagicLength+crypto.IVLength])
						buf.Write(enc)
					} else {
						ref.length = int64(len(plain))
						buf.Write(plain)
					}
					pendingRefs[idx] = ref
				}

				uploadGrant := &spaceapi.UploadGrant{
					Method:  grant.Method,
					URL:     grant.URL,
					Headers: grant.Headers,
				}
				if err := e.opts.Backend.PutPresigned(ctx, uploadGrant, bytes.NewReader(buf.Bytes()), int64(buf.Len())); err != nil {
					return err
				}
				for idx, ref := range pendingRefs {
					slabRefs[idx] = ref
				}
				start = end
			}
			if !useSlabs && encrypted {
				for _, idx := range putIndices {
					fallbackLarge[idx] = true
				}
			}
		}
	} else if e.hasEncryption() {
		for i, p := range batch {
			if p.raw.op == opPut {
				fallbackLarge[i] = true
			}
		}
	}

	for i, p := range batch {
		if !fallbackLarge[i] {
			continue
		}
		if err := e.flushLargePut(ctx, p); err != nil {
			return err
		}
	}

	apiOps := make([]spaceapi.BatchOperation, 0, len(batch))
	apiToBatch := make([]int, 0, len(batch))
	for i, p := range batch {
		if fallbackLarge[i] {
			continue
		}
		var remotePath string
		if p.raw.op != opRename {
			var err error
			remotePath, err = e.encodeRemotePath(p.raw.path)
			if err != nil {
				return err
			}
		}
		switch p.raw.op {
		case opMkdir:
			apiOps = append(apiOps, spaceapi.BatchOperation{
				Op:      "mkdir",
				Path:    remotePath,
				Parents: p.raw.parents,
				Mode:    p.raw.mode,
			})
			apiToBatch = append(apiToBatch, i)
		case opSymlink:
			apiOps = append(apiOps, spaceapi.BatchOperation{
				Op:      "symlink",
				Path:    remotePath,
				Target:  p.raw.target,
				Parents: p.raw.parents,
				Mode:    p.raw.mode,
			})
			apiToBatch = append(apiToBatch, i)
		case opRename:
			remoteFrom, err := e.encodeRemotePath(p.raw.fromPath)
			if err != nil {
				return err
			}
			remoteTo, err := e.encodeRemotePath(p.raw.toPath)
			if err != nil {
				return err
			}
			apiOps = append(apiOps, spaceapi.BatchOperation{
				Op:       "rename",
				FromPath: remoteFrom,
				ToPath:   remoteTo,
				Replace:  p.raw.replace,
			})
			apiToBatch = append(apiToBatch, i)
		case opDelete:
			apiOps = append(apiOps, spaceapi.BatchOperation{
				Op:   "delete",
				Path: remotePath,
			})
			apiToBatch = append(apiToBatch, i)
		case opChmod:
			apiOps = append(apiOps, spaceapi.BatchOperation{
				Op:   "chmod",
				Path: remotePath,
				Mode: p.raw.mode,
			})
			apiToBatch = append(apiToBatch, i)
		case opPut:
			ct := p.raw.contentType
			if ct == "" {
				ct = "application/octet-stream"
			}
			if ref, ok := slabRefs[i]; ok {
				off := ref.offset
				length := ref.length
				sz := ref.sizeBytes
				apiOps = append(apiOps, spaceapi.BatchOperation{
					Op:            "put_slab_ref",
					Path:          remotePath,
					SlabObjectKey: ref.objectKey,
					Offset:        &off,
					Length:        &length,
					SizeBytes:     &sz,
					ContentSha256: ref.contentSha256,
					ContentType:   ct,
					Mode:          p.raw.mode,
					Encrypted:     ref.encrypted,
					EncryptionIV:  ref.encryptionIV,
					DekVersion:    dekVersionPtr(ref.dekVersion),
					Mkdirs:        true,
				})
			} else {
				encoded := base64.StdEncoding.EncodeToString(p.bytes)
				apiOps = append(apiOps, spaceapi.BatchOperation{
					Op:            "put_inline",
					Path:          remotePath,
					ContentBase64: &encoded,
					ContentType:   ct,
					Mkdirs:        true,
					Mode:          p.raw.mode,
				})
			}
			apiToBatch = append(apiToBatch, i)
		}
	}
	if len(apiOps) == 0 {
		return nil
	}
	resp, err := e.opts.Backend.Batch(ctx, e.opts.Branch, apiOps)
	if err != nil {
		return err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if resp.Revision == e.lastRevision+1 {
		e.lastRevision = resp.Revision
	}
	for i, res := range resp.Results {
		if i >= len(apiToBatch) {
			break
		}
		if res.Revision == e.lastRevision+1 {
			e.lastRevision = res.Revision
		}
		e.applyFlushResultLocked(batch[apiToBatch[i]].raw, res.Item)
	}
	return nil
}

func (e *Engine) flushLargePut(ctx context.Context, p preparedOp) error {
	if p.filePath != "" {
		defer os.Remove(p.filePath)
	}
	remotePath, err := e.encodeRemotePath(p.raw.path)
	if err != nil {
		return err
	}
	ct := p.raw.contentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	plainSize := int64(len(p.bytes))
	if p.filePath != "" {
		plainSize = p.size
	}
	req := spaceapi.PrepareUploadRequest{
		Path:        remotePath,
		SizeBytes:   plainSize,
		ContentType: ct,
		Mkdirs:      true,
		Mode:        p.raw.mode,
		Branch:      e.opts.Branch,
	}
	encrypted := e.hasEncryption()
	dek, dekVer := e.currentDek()
	if encrypted {
		encSize := plainSize + int64(crypto.EncryptedOverhead)
		sha := sha256.Sum256(p.bytes)
		req.Encrypted = true
		req.EncryptedSizeBytes = &encSize
		req.ContentSha256 = hex.EncodeToString(sha[:])
		req.DekVersion = dekVersionPtr(dekVer)
	}
	grant, err := e.opts.Backend.PrepareUpload(ctx, req)
	if err != nil {
		return err
	}
	var body io.Reader = bytes.NewReader(p.bytes)
	bodySize := plainSize
	if p.filePath != "" {
		f, err := os.Open(p.filePath)
		if err != nil {
			return err
		}
		defer f.Close()
		body = f
	} else if encrypted {
		aad := fmt.Sprintf("%s:%s", e.opts.FileSpaceID, grant.ObjectKey)
		payload, err := crypto.EncryptEnvelope(dek, p.bytes, aad)
		if err != nil {
			return err
		}
		body = bytes.NewReader(payload)
		bodySize = int64(len(payload))
	}
	if err := e.opts.Backend.PutPresigned(ctx, grant, body, bodySize); err != nil {
		return err
	}
	finalizeReq := spaceapi.FinalizeUploadRequest{Branch: e.opts.Branch}
	if encrypted {
		finalizeReq.DekVersion = dekVersionPtr(dekVer)
	}
	committed, err := e.opts.Backend.FinalizeUpload(ctx, grant.UploadID, finalizeReq)
	if err != nil {
		return err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if committed.Revision == e.lastRevision+1 {
		e.lastRevision = committed.Revision
	}
	e.applyFlushResultLocked(p.raw, &committed.Item)
	return nil
}

func (e *Engine) flushLink(ctx context.Context, op dirtyOp) error {
	lb, ok := e.opts.Backend.(linkBackend)
	if !ok {
		return syscall.EPERM
	}
	remoteFrom, err := e.encodeRemotePath(op.fromPath)
	if err != nil {
		return err
	}
	remoteTo, err := e.encodeRemotePath(op.toPath)
	if err != nil {
		return err
	}
	res, err := lb.Link(ctx, remoteFrom, remoteTo, e.opts.Branch)
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if res.Revision == e.lastRevision+1 {
		e.lastRevision = res.Revision
	}
	n := e.nodes[op.ino]
	if n == nil || res.Item.ID == "" {
		return nil
	}
	key := e.nameKey(op.linkName)
	if res.Item.InodeID != "" && n.inodeID == "" {
		n.inodeID = res.Item.InodeID
		e.inodeIDToIno[n.inodeID] = n.ino
	}
	if e.isPrimaryLinkLocked(n, op.linkDir, key) {
		n.itemID = res.Item.ID
		e.itemIDToIno[res.Item.ID] = n.ino
		return nil
	}
	for i := range n.extraLinks {
		l := &n.extraLinks[i]
		if l.parentIno == op.linkDir && e.nameKey(l.name) == key {
			l.itemID = res.Item.ID
			e.itemIDToIno[res.Item.ID] = n.ino
			break
		}
	}
	return nil
}

func isUnsupportedSlabError(err error) bool {
	if errors.Is(err, spaceapi.ErrUnsupported) {
		return true
	}
	var apiErr *spaceapi.APIError
	if errors.As(err, &apiErr) {
		return apiErr.StatusCode == 404 || apiErr.StatusCode == 405 || apiErr.StatusCode == 501
	}
	return false
}

func (e *Engine) applyFlushResultLocked(op dirtyOp, item *spaceapi.FileSpaceItem) {
	n := e.nodes[op.ino]
	if n == nil {
		return
	}
	if item != nil && item.ID != "" {
		if n.itemID != item.ID {
			if old, ok := e.itemIDToIno[n.itemID]; ok && old == n.ino {
				delete(e.itemIDToIno, n.itemID)
			}
			n.itemID = item.ID
			e.itemIDToIno[item.ID] = n.ino
		}
		if item.Version > 0 {
			n.version = item.Version
		}
		if item.ObjectKey != "" {
			n.objectKey = item.ObjectKey
		}
		if item.ObjectETag != "" {
			n.objectETag = item.ObjectETag
		}
		if item.ObjectVersionID != "" {
			n.objectVersionID = item.ObjectVersionID
		}
		if op.op == opPut {
			n.slabOffset = cloneInt64Ptr(item.SlabOffset)
			n.slabLength = cloneInt64Ptr(item.SlabLength)
			n.encrypted = item.Encrypted
			n.dekVersion = itemDekVersion(*item)
		}
		if item.Kind == "file" {
			n.hasRemoteContent = true
			if item.InodeID != "" && n.inodeID == "" {
				n.inodeID = item.InodeID
				e.inodeIDToIno[item.InodeID] = n.ino
			}
		}
	}
	if op.op == opPut && n.writeGen == op.gen {
		n.dirtyContent = false
	}
	if op.op == opMkdir || op.op == opSymlink || op.op == opChmod {
		n.dirtyMeta = false
	}
	if !n.dirtyContent && !n.dirtyMeta {
		n.dirty = false
	}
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

func (e *Engine) pollLoop() {
	defer e.wg.Done()
	ticker := time.NewTicker(e.opts.PollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-e.stopCh:
			return
		case <-ticker.C:
			if e.checkAuthCutoff(e.PollChanges(context.Background())) {
				return
			}
		}
	}
}

func (e *Engine) sseLoop(ctx context.Context, subscribe subscribeFunc) {
	defer e.wg.Done()
	backoff := sseInitialBackoff

	for {
		if ctx.Err() != nil || e.AccessCutoff() != "" {
			return
		}
		e.mu.Lock()
		after := e.lastRevision
		e.mu.Unlock()

		err := subscribe(ctx, after, e.opts.Branch, spaceapi.EventHandlers{
			OnRevision: func(rev int64) {
				e.mu.Lock()
				stale := rev <= e.lastRevision
				e.mu.Unlock()
				if stale {
					return
				}
				_ = e.PollChanges(ctx)
			},
			OnKeyRevoked: func(ev spaceapi.KeyRevokedEvent) {
				e.handleKeyRevoked(ctx, ev)
			},
		})
		if ctx.Err() != nil {
			return
		}
		if e.checkAuthCutoff(err) {
			return
		}
		if err == nil {
			backoff = sseInitialBackoff
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		if backoff < sseMaxBackoff {
			backoff *= 2
			if backoff > sseMaxBackoff {
				backoff = sseMaxBackoff
			}
		}
	}
}

func (e *Engine) handleKeyRevoked(ctx context.Context, ev spaceapi.KeyRevokedEvent) {
	if ev.FileSpaceID != "" && e.opts.FileSpaceID != "" && ev.FileSpaceID != e.opts.FileSpaceID {
		return
	}
	if e.opts.KeyID != "" {
		for _, id := range ev.KeyIDs {
			if id == e.opts.KeyID {
				e.triggerCutoff("MountGrantRevoked")
				return
			}
		}
		return
	}
	e.checkAuthCutoff(e.PollChanges(ctx))
}

func (e *Engine) checkAuthCutoff(err error) bool {
	var apiErr *spaceapi.APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	switch apiErr.StatusCode {
	case http.StatusUnauthorized:
		e.triggerCutoff("MountAuthorizationExpired")
		return true
	case http.StatusForbidden:
		e.triggerCutoff("MountGrantRevoked")
		return true
	}
	return false
}

func (e *Engine) triggerCutoff(reason string) {
	e.mu.Lock()
	if e.accessCutoff != "" {
		e.mu.Unlock()
		return
	}
	e.accessCutoff = reason
	e.mu.Unlock()
	if e.opts.OnCutoff != nil {
		e.opts.OnCutoff(reason)
	}
}

func (e *Engine) AccessCutoff() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.accessCutoff
}

func (e *Engine) PollChanges(ctx context.Context) error {
	if e.opts.TeamID == "" || e.opts.WorkspaceID == "" || e.opts.FileSpaceID == "" {
		return nil
	}
	e.mu.Lock()
	after := e.lastRevision
	e.mu.Unlock()

	resp, err := e.opts.Backend.Changes(ctx, e.opts.TeamID, e.opts.WorkspaceID, e.opts.FileSpaceID, after, 100)
	if err != nil {
		return err
	}

	e.mu.Lock()
	var invalidations []Invalidation
	if resp.SnapshotRequired {
		for _, n := range e.nodes {
			if n.kind == "folder" && !isProvisionalID(n.itemID) {
				n.hydrated = false
			}
			if !n.dirty && !isProvisionalID(n.itemID) {
				if n.kind == "file" {
					e.dropCacheLocked(n)
				}
				invalidations = append(invalidations, Invalidation{Ino: n.ino, ParentIno: n.parentIno, Name: n.name})
			}
		}
	} else {
		targetBranch := e.opts.Branch
		if targetBranch == "" {
			targetBranch = "main"
		}
		startRev := e.lastRevision
		maxRev := startRev
		for _, ch := range resp.Changes {
			if ch.Revision <= startRev {
				continue
			}
			if ch.Revision > maxRev {
				maxRev = ch.Revision
			}
			switch ch.Operation {
			case "upsert":
				if ch.Item == nil {
					continue
				}
				chBranch := ch.Item.BranchID
				if chBranch == "" {
					chBranch = "main"
				}
				if chBranch != targetBranch {
					continue
				}
				parentIno := RootIno
				if ch.Item.ParentItemID != nil && *ch.Item.ParentItemID != "" {
					if pIno, ok := e.itemIDToIno[*ch.Item.ParentItemID]; ok {
						parentIno = pIno
					} else {
						for _, n := range e.nodes {
							if n.kind == "folder" && !isProvisionalID(n.itemID) {
								n.hydrated = false
							}
						}
						continue
					}
				}
				parent := e.nodes[parentIno]
				if parent != nil && parent.kind == "folder" {
					parent.hydrated = false
				}
				decodedName := e.decodeRemoteName(ch.Item.Name)
				if existingIno, ok := e.itemIDToIno[ch.Item.ID]; ok {
					if existing := e.nodes[existingIno]; existing != nil && !existing.dirty {
						itemCopy := *ch.Item
						itemCopy.Name = decodedName
						e.upsertItemLocked(parentIno, itemCopy)
						invalidations = append(invalidations, Invalidation{Ino: existingIno, ParentIno: parentIno, Name: decodedName})
					}
				} else {
					invalidations = append(invalidations, Invalidation{ParentIno: parentIno, Name: decodedName})
				}
			case "delete":
				if existingIno, ok := e.itemIDToIno[ch.ItemID]; ok {
					existing := e.nodes[existingIno]
					if existing == nil || existing.dirty {
						continue
					}
					if ch.ItemID != existing.itemID {
						for _, l := range existing.extraLinks {
							if l.itemID == ch.ItemID {
								if parent, ok := e.nodes[l.parentIno]; ok {
									key := e.nameKey(l.name)
									if parent.children[key] == existingIno {
										delete(parent.children, key)
										delete(parent.childNames, key)
									}
									parent.hydrated = false
								}
								e.detachLinkLocked(existing, l.parentIno, e.nameKey(l.name))
								if existing.nlink > 0 {
									existing.nlink--
								}
								invalidations = append(invalidations, Invalidation{Ino: existingIno, ParentIno: l.parentIno, Name: l.name})
								break
							}
						}
						continue
					}
					parentIno := existing.parentIno
					oldName := existing.name
					if parent, ok := e.nodes[parentIno]; ok {
						key := e.nameKey(oldName)
						if parent.children[key] == existingIno {
							delete(parent.children, key)
							delete(parent.childNames, key)
						}
						parent.hydrated = false
					}
					if e.detachLinkLocked(existing, parentIno, e.nameKey(oldName)) {
						if existing.nlink > 0 {
							existing.nlink--
						}
					} else {
						existing.unlinked = true
						existing.parentIno = 0
						if existing.openHandles == 0 {
							e.forgetNodeLocked(existing)
						}
					}
					invalidations = append(invalidations, Invalidation{Ino: existingIno, ParentIno: parentIno, Name: oldName})
				}
			}
		}
		if maxRev > e.lastRevision {
			e.lastRevision = maxRev
		}
	}
	if (resp.SnapshotRequired || !resp.HasMore) && resp.Revision > e.lastRevision {
		e.lastRevision = resp.Revision
	}
	fn := e.onInvalidate
	e.mu.Unlock()
	if fn != nil {
		for _, inv := range invalidations {
			fn(inv)
		}
	}
	return nil
}
