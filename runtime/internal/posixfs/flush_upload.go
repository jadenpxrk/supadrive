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
	"os"
	"syscall"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

type slabPreparer interface {
	PrepareSlab(ctx context.Context, sizeBytes int64, branch string) (*spaceapi.SlabGrant, error)
}

type linkBackend interface {
	Link(ctx context.Context, targetPath, linkPath, branch string) (*spaceapi.CommitResult, error)
}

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
