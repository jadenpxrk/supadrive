package posixfs

import (
	"context"
	"sort"
	"syscall"
)

const (
	xattrCreate  = 1
	xattrReplace = 2
)

func copyToDest(val []byte, dest []byte) (int, error) {
	if len(dest) == 0 {
		return len(val), nil
	}
	if len(dest) < len(val) {
		return 0, syscall.ERANGE
	}
	return copy(dest, val), nil
}

func (e *Engine) Getxattr(_ context.Context, ino uint64, attr string, dest []byte) (int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return 0, syscall.ENOENT
	}
	val, ok := n.xattrs[attr]
	if !ok {
		return 0, errNoAttr
	}
	return copyToDest(val, dest)
}

func (e *Engine) Setxattr(_ context.Context, ino uint64, attr string, data []byte, flags uint32) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	if attr == "" {
		return syscall.EINVAL
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return syscall.ENOENT
	}
	_, exists := n.xattrs[attr]
	if flags&xattrCreate != 0 && exists {
		return syscall.EEXIST
	}
	if flags&xattrReplace != 0 && !exists {
		return errNoAttr
	}
	if n.xattrs == nil {
		n.xattrs = make(map[string][]byte)
	}
	n.xattrs[attr] = append([]byte{}, data...)
	return nil
}

func (e *Engine) Listxattr(_ context.Context, ino uint64, dest []byte) (int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return 0, syscall.ENOENT
	}
	names := make([]string, 0, len(n.xattrs))
	for name := range n.xattrs {
		names = append(names, name)
	}
	sort.Strings(names)
	var buf []byte
	for _, name := range names {
		buf = append(buf, name...)
		buf = append(buf, 0)
	}
	return copyToDest(buf, dest)
}

func (e *Engine) Removexattr(_ context.Context, ino uint64, attr string) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return syscall.ENOENT
	}
	if _, exists := n.xattrs[attr]; !exists {
		return errNoAttr
	}
	delete(n.xattrs, attr)
	return nil
}
