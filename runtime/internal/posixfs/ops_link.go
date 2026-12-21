package posixfs

import (
	"context"
	"fmt"
	"syscall"
	"time"
)

func (e *Engine) Unlink(ctx context.Context, parentIno uint64, name string) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return err
	}

	e.mu.Lock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	key := e.nameKey(name)
	childIno, exists := parent.children[key]
	if !exists {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	child := e.nodes[childIno]
	if child == nil {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	if child.kind == "folder" {
		e.mu.Unlock()
		return syscall.EISDIR
	}
	needSnapshot := child.openHandles > 0 && child.hasRemoteContent && !child.cache.loaded && !child.dirtyContent
	e.mu.Unlock()

	if needSnapshot {
		if err := e.ensureContentLoaded(ctx, childIno); err != nil {
			return err
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok = e.nodes[parentIno]
	if !ok {
		return syscall.ENOENT
	}
	childIno, exists = parent.children[key]
	if !exists {
		return syscall.ENOENT
	}
	child = e.nodes[childIno]
	if child == nil {
		return syscall.ENOENT
	}
	if child.kind == "folder" {
		return syscall.EISDIR
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return syscall.ENOENT
	}
	entryName := parent.childNames[key]
	if entryName == "" {
		entryName = child.name
	}
	childPath := joinSpacePath(parentPath, entryName)

	delete(parent.children, key)
	delete(parent.childNames, key)
	now := time.Now()
	parent.mtime = now
	parent.ctime = now
	child.ctime = now
	e.recordActivityLocked("unlink", childPath, 0)

	if child.nlink > 0 {
		child.nlink--
	}
	if e.detachLinkLocked(child, parentIno, key) {
		e.enqueueLocked(dirtyOp{op: opDelete, ino: child.ino, path: childPath})
		return nil
	}

	child.unlinked = true
	child.parentIno = 0

	if isProvisionalID(child.itemID) && !e.inFlightInos[child.ino] {
		e.cancelOpsForInoLocked(child.ino)
		child.dirty = false
		child.dirtyContent = false
		child.dirtyMeta = false
	} else {
		e.enqueueLocked(dirtyOp{op: opDelete, ino: child.ino, path: childPath})
	}

	if child.openHandles == 0 {
		e.forgetNodeLocked(child)
	}
	return nil
}

func (e *Engine) Symlink(ctx context.Context, parentIno uint64, name, target string) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if err := validateName(name); err != nil {
		return Attr{}, err
	}
	if target == "" {
		return Attr{}, syscall.EINVAL
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	parent, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, syscall.ENOTDIR
	}
	key := e.nameKey(name)
	if _, exists := parent.children[key]; exists {
		return Attr{}, syscall.EEXIST
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	now := time.Now()
	ino := e.nextIno
	e.nextIno++
	m := uint32(0o777)
	n := &node{
		ino:        ino,
		itemID:     fmt.Sprintf("local-%d", ino),
		parentIno:  parentIno,
		name:       name,
		kind:       "symlink",
		mode:       syscall.S_IFLNK | m,
		size:       uint64(len(target)),
		version:    1,
		linkTarget: target,
		atime:      now,
		mtime:      now,
		ctime:      now,
		dirty:      true,
		dirtyMeta:  true,
		cache:      nodeCache{cacheDir: e.opts.CacheDir},
	}
	e.nodes[ino] = n
	e.itemIDToIno[n.itemID] = ino
	parent.children[key] = ino
	parent.childNames[key] = name
	parent.mtime = now
	parent.ctime = now

	fullMode := uint32(syscall.S_IFLNK | m)
	e.enqueueLocked(dirtyOp{
		op:      opSymlink,
		ino:     ino,
		path:    joinSpacePath(parentPath, name),
		target:  target,
		mode:    &fullMode,
		parents: true,
	})
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Readlink(_ context.Context, ino uint64) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return "", syscall.ENOENT
	}
	if n.kind != "symlink" {
		return "", syscall.EINVAL
	}
	return n.linkTarget, nil
}

func (e *Engine) Link(ctx context.Context, targetIno uint64, newParentIno uint64, newName string) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if _, ok := e.opts.Backend.(linkBackend); !ok {
		return Attr{}, syscall.EPERM
	}
	if err := validateName(newName); err != nil {
		return Attr{}, err
	}
	if err := e.ensureDirHydrated(ctx, newParentIno); err != nil {
		return Attr{}, err
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	target, ok := e.nodes[targetIno]
	if !ok || target.unlinked {
		return Attr{}, syscall.ENOENT
	}
	if target.kind == "folder" {
		return Attr{}, syscall.EPERM
	}
	parent, ok := e.nodes[newParentIno]
	if !ok || parent.unlinked {
		return Attr{}, syscall.ENOENT
	}
	if parent.kind != "folder" {
		return Attr{}, syscall.ENOTDIR
	}
	key := e.nameKey(newName)
	if _, exists := parent.children[key]; exists {
		return Attr{}, syscall.EEXIST
	}
	fromPath, ok := e.nodePathLocked(target)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	if target.nlink < 1+len(target.extraLinks) {
		target.nlink = 1 + len(target.extraLinks)
	}
	target.nlink++
	target.extraLinks = append(target.extraLinks, linkRef{parentIno: newParentIno, name: newName})
	parent.children[key] = target.ino
	parent.childNames[key] = newName
	now := time.Now()
	parent.mtime = now
	parent.ctime = now
	target.ctime = now
	e.enqueueLocked(dirtyOp{
		op:       opLink,
		ino:      target.ino,
		fromPath: fromPath,
		toPath:   joinSpacePath(parentPath, newName),
		linkDir:  newParentIno,
		linkName: newName,
	})
	return e.nodeAttrLocked(target), nil
}
