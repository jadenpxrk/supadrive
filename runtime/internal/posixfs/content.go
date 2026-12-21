package posixfs

import (
	"context"
	"fmt"
	"io"
	"os"
	"syscall"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

type streamDownloader interface {
	DownloadToWriter(ctx context.Context, rawURL string, dst io.Writer) (int64, error)
}

type contentRef struct {
	objectKey  string
	slabOffset *int64
	slabLength *int64
	encrypted  bool
	dekVersion int
}

func (e *Engine) ensureContentLoaded(ctx context.Context, ino uint64) error {
	e.mu.Lock()
	n, ok := e.nodes[ino]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if n.kind != "file" {
		e.mu.Unlock()
		return syscall.EISDIR
	}
	if n.cache.loaded || !n.hasRemoteContent || n.size == 0 {
		if !n.cache.loaded && n.size == 0 {
			n.cache.loaded = true
		}
		e.mu.Unlock()
		return nil
	}
	path, hasPath := e.nodePathLocked(n)
	if !hasPath {
		e.mu.Unlock()
		return syscall.EIO
	}
	gen := n.writeGen
	ref := contentRef{
		objectKey:  n.objectKey,
		slabOffset: cloneInt64Ptr(n.slabOffset),
		slabLength: cloneInt64Ptr(n.slabLength),
		encrypted:  n.encrypted,
		dekVersion: n.dekVersion,
	}
	e.mu.Unlock()

	res, ref, err := e.resolveContent(ctx, path, ref)
	if err != nil {
		return mapError(err)
	}
	if dl, ok := e.opts.Backend.(streamDownloader); ok && e.opts.CacheDir != "" && res.URL != "" &&
		ref.slabOffset == nil && !ref.encrypted && !e.hasEncryption() {
		return e.streamContentToCache(ctx, dl, ino, gen, res.URL)
	}
	data, err := e.decodeContent(ctx, res, ref)
	if err != nil {
		return mapError(err)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok = e.nodes[ino]
	if !ok {
		return syscall.ENOENT
	}
	if n.writeGen != gen || n.dirtyContent {
		return nil
	}
	if err := n.cache.setBytes(ino, data); err != nil {
		return mapError(err)
	}
	n.size = uint64(len(data))
	e.touchCacheLocked(n, int64(len(data)))
	return nil
}

func (e *Engine) streamContentToCache(ctx context.Context, dl streamDownloader, ino, gen uint64, rawURL string) error {
	tmp, err := os.CreateTemp(e.opts.CacheDir, "download-*")
	if err != nil {
		return mapError(err)
	}
	tmpPath := tmp.Name()
	size, err := dl.DownloadToWriter(ctx, rawURL, tmp)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(tmpPath)
		return mapError(err)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		_ = os.Remove(tmpPath)
		return syscall.ENOENT
	}
	if n.writeGen != gen || n.dirtyContent || n.cache.loaded {
		_ = os.Remove(tmpPath)
		return nil
	}
	if err := n.cache.adopt(ino, tmpPath); err != nil {
		_ = os.Remove(tmpPath)
		return mapError(err)
	}
	n.size = uint64(size)
	e.touchCacheLocked(n, size)
	return nil
}

func (e *Engine) resolveContent(ctx context.Context, path string, ref contentRef) (*spaceapi.ContentURLResponse, contentRef, error) {
	remotePath, err := e.encodeRemotePath(path)
	if err != nil {
		return nil, ref, err
	}
	res, err := e.opts.Backend.ContentURL(ctx, remotePath, e.opts.Branch)
	if err != nil {
		return nil, ref, err
	}
	if res.SlabOffset != nil {
		ref.slabOffset = res.SlabOffset
	} else if res.Item.SlabOffset != nil {
		ref.slabOffset = res.Item.SlabOffset
	}
	if res.SlabLength != nil {
		ref.slabLength = res.SlabLength
	} else if res.Item.SlabLength != nil {
		ref.slabLength = res.Item.SlabLength
	}
	if res.Item.ObjectKey != "" {
		ref.objectKey = res.Item.ObjectKey
	}
	if res.Item.Encrypted {
		ref.encrypted = true
	}
	if res.Item.DekVersion != nil {
		ref.dekVersion = *res.Item.DekVersion
	}
	return res, ref, nil
}

func (e *Engine) decodeContent(ctx context.Context, res *spaceapi.ContentURLResponse, ref contentRef) ([]byte, error) {
	var raw []byte
	var err error
	if res.URL == "" {
		raw = res.RawBytes
	} else if ref.slabOffset != nil && ref.slabLength != nil {
		raw, err = e.opts.Backend.FetchContent(ctx, res.URL, *ref.slabOffset, *ref.slabLength)
	} else {
		raw, err = e.opts.Backend.FetchContent(ctx, res.URL, 0, 0)
	}
	if err != nil {
		return nil, err
	}

	shouldDecrypt := ref.encrypted ||
		(len(e.opts.EncryptionKey) == crypto.DEKLength && crypto.IsEncryptedEnvelope(raw))
	if !shouldDecrypt {
		return raw, nil
	}
	if len(e.opts.EncryptionKey) != crypto.DEKLength {
		return nil, crypto.ErrInvalidKeyLength
	}
	key, err := e.resolveDek(ctx, ref.dekVersion)
	if err != nil {
		return nil, err
	}
	spaceID := res.Item.FileSpaceID
	if spaceID == "" {
		spaceID = e.opts.FileSpaceID
	}
	aad := fmt.Sprintf("%s:%s", spaceID, ref.objectKey)
	if ref.slabOffset != nil {
		aad = fmt.Sprintf("%s:%s:%d", spaceID, ref.objectKey, *ref.slabOffset)
	}
	return crypto.DecryptEnvelope(key, raw, aad)
}
