package posixfs

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync/atomic"
)

type nodeCache struct {
	cacheDir  string
	localPath string
	memData   []byte
	loaded    bool
}

var cacheFileSeq atomic.Uint64

func (c *nodeCache) setBytes(ino uint64, data []byte) error {
	if c.cacheDir != "" {
		c.ensurePath(ino)
		if err := os.WriteFile(c.localPath, data, 0o600); err != nil {
			return err
		}
		c.memData = nil
		c.loaded = true
		return nil
	}
	copied := make([]byte, len(data))
	copy(copied, data)
	c.memData = copied
	c.loaded = true
	return nil
}

func (c *nodeCache) ensurePath(ino uint64) {
	if c.localPath == "" {
		c.localPath = filepath.Join(c.cacheDir, fmt.Sprintf("ino-%d-%d", ino, cacheFileSeq.Add(1)))
	}
}

func (c *nodeCache) adopt(ino uint64, srcPath string) error {
	c.ensurePath(ino)
	if err := os.Rename(srcPath, c.localPath); err != nil {
		return err
	}
	c.memData = nil
	c.loaded = true
	return nil
}

func (c *nodeCache) snapshotToFile() (string, int64, error) {
	src, err := os.Open(c.localPath)
	if err != nil {
		return "", 0, err
	}
	defer src.Close()
	dst, err := os.CreateTemp(c.cacheDir, "upload-*")
	if err != nil {
		return "", 0, err
	}
	size, err := io.Copy(dst, src)
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(dst.Name())
		return "", 0, err
	}
	return dst.Name(), size, nil
}

func (c *nodeCache) readAt(off int64, length int) ([]byte, error) {
	if off < 0 {
		off = 0
	}
	if length <= 0 {
		return []byte{}, nil
	}
	if c.localPath != "" {
		f, err := os.Open(c.localPath)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		buf := make([]byte, length)
		n, err := f.ReadAt(buf, off)
		if err != nil && err != io.EOF {
			return nil, err
		}
		return buf[:n], nil
	}
	if off >= int64(len(c.memData)) {
		return []byte{}, nil
	}
	end := off + int64(length)
	if end > int64(len(c.memData)) {
		end = int64(len(c.memData))
	}
	out := make([]byte, end-off)
	copy(out, c.memData[off:end])
	return out, nil
}

func (c *nodeCache) writeAt(ino uint64, off int64, data []byte) (uint64, error) {
	if off < 0 {
		return 0, fmt.Errorf("negative write offset")
	}
	if c.cacheDir != "" {
		c.ensurePath(ino)
		f, err := os.OpenFile(c.localPath, os.O_CREATE|os.O_RDWR, 0o600)
		if err != nil {
			return 0, err
		}
		defer f.Close()
		if _, err := f.WriteAt(data, off); err != nil {
			return 0, err
		}
		info, err := f.Stat()
		if err != nil {
			return 0, err
		}
		c.loaded = true
		return uint64(info.Size()), nil
	}
	end := int(off) + len(data)
	if end > len(c.memData) {
		grown := make([]byte, end)
		copy(grown, c.memData)
		c.memData = grown
	}
	copy(c.memData[off:], data)
	c.loaded = true
	return uint64(len(c.memData)), nil
}

func (c *nodeCache) truncate(ino uint64, newSize uint64) error {
	if c.cacheDir != "" {
		c.ensurePath(ino)
		f, err := os.OpenFile(c.localPath, os.O_CREATE|os.O_RDWR, 0o600)
		if err != nil {
			return err
		}
		err = f.Truncate(int64(newSize))
		_ = f.Close()
		if err != nil {
			return err
		}
		c.loaded = true
		return nil
	}
	if int(newSize) <= len(c.memData) {
		c.memData = append([]byte(nil), c.memData[:newSize]...)
	} else {
		grown := make([]byte, newSize)
		copy(grown, c.memData)
		c.memData = grown
	}
	c.loaded = true
	return nil
}

func (c *nodeCache) snapshot() ([]byte, error) {
	if c.localPath != "" {
		return os.ReadFile(c.localPath)
	}
	out := make([]byte, len(c.memData))
	copy(out, c.memData)
	return out, nil
}

func (c *nodeCache) remove() {
	if c.localPath != "" {
		_ = os.Remove(c.localPath)
		c.localPath = ""
	}
	c.memData = nil
	c.loaded = false
}
