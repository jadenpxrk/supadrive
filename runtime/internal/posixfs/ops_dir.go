package posixfs

import (
	"context"
	"fmt"
	"sort"
	"syscall"
	"time"
)

func (e *Engine) Lookup(ctx context.Context, parentIno uint64, name string) (Attr, error) {
	if name == "" || name == "." {
		return e.Getattr(ctx, parentIno)
	}
	if name == ".." {
		e.mu.Lock()
		defer e.mu.Unlock()
		n, ok := e.nodes[parentIno]
		if !ok {
			return Attr{}, syscall.ENOENT
		}
		if n.parentIno == 0 {
			return e.nodeAttrLocked(e.nodes[RootIno]), nil
		}
		return e.nodeAttrLocked(e.nodes[n.parentIno]), nil
	}
	if err := e.ensureDirHydrated(ctx, parentIno); err != nil {
		return Attr{}, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	dir, ok := e.nodes[parentIno]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	childIno, ok := dir.children[e.nameKey(name)]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	child, ok := e.nodes[childIno]
	if !ok || child.unlinked {
		return Attr{}, syscall.ENOENT
	}
	return e.nodeAttrLocked(child), nil
}

func (e *Engine) Getattr(_ context.Context, ino uint64) (Attr, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Setattr(ctx context.Context, ino uint64, req SetAttrRequest) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if req.HasSize {
		e.mu.Lock()
		n, ok := e.nodes[ino]
		if !ok {
			e.mu.Unlock()
			return Attr{}, syscall.ENOENT
		}
		if n.kind == "folder" {
			e.mu.Unlock()
			return Attr{}, syscall.EISDIR
		}
		needLoad := req.Size > 0 && n.hasRemoteContent && !n.cache.loaded && !n.dirtyContent
		e.mu.Unlock()
		if needLoad {
			if err := e.ensureContentLoaded(ctx, ino); err != nil {
				return Attr{}, err
			}
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	n, ok := e.nodes[ino]
	if !ok {
		return Attr{}, syscall.ENOENT
	}
	now := time.Now()
	path, hasPath := e.nodePathLocked(n)

	if req.HasMode {
		newMode := (n.mode & syscall.S_IFMT) | (req.Mode & 0o7777)
		if newMode != n.mode {
			n.mode = newMode
			n.ctime = now
			if hasPath {
				n.dirty = true
				n.dirtyMeta = true
				m := n.mode & 0o7777
				e.enqueueLocked(dirtyOp{op: opChmod, ino: n.ino, path: path, mode: &m})
			}
		}
	}
	if req.HasSize {
		if n.kind == "folder" {
			return Attr{}, syscall.EISDIR
		}
		if err := n.cache.truncate(n.ino, req.Size); err != nil {
			return Attr{}, mapError(err)
		}
		e.touchCacheLocked(n, int64(req.Size))
		n.size = req.Size
		n.mtime = now
		n.ctime = now
		n.writeGen++
		if hasPath {
			n.dirty = true
			n.dirtyContent = true
			e.enqueuePutLocked(n, path)
		}
	}
	if req.HasAtime {
		n.atime = req.Atime
	}
	if req.HasMtime {
		n.mtime = req.Mtime
	}
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Readdir(ctx context.Context, dirIno uint64) ([]DirEntry, error) {
	if err := e.ensureDirHydrated(ctx, dirIno); err != nil {
		return nil, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	dir, ok := e.nodes[dirIno]
	if !ok {
		return nil, syscall.ENOENT
	}
	if dir.kind != "folder" {
		return nil, syscall.ENOTDIR
	}
	entries := make([]DirEntry, 0, len(dir.children))
	for k, childIno := range dir.children {
		child, ok := e.nodes[childIno]
		if !ok || child.unlinked {
			continue
		}
		entries = append(entries, DirEntry{
			Name:      dir.childNames[k],
			Ino:       child.ino,
			Mode:      child.mode,
			IsDir:     child.kind == "folder",
			IsSymlink: child.kind == "symlink",
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Name < entries[j].Name
	})
	return entries, nil
}

func (e *Engine) Mkdir(ctx context.Context, parentIno uint64, name string, mode uint32) (Attr, error) {
	if e.opts.ReadOnly {
		return Attr{}, syscall.EROFS
	}
	if err := validateName(name); err != nil {
		return Attr{}, err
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
	m := mode & 0o7777
	if m == 0 {
		m = 0o755
	}
	n := &node{
		ino:        ino,
		itemID:     fmt.Sprintf("local-%d", ino),
		parentIno:  parentIno,
		name:       name,
		kind:       "folder",
		mode:       syscall.S_IFDIR | m,
		version:    1,
		atime:      now,
		mtime:      now,
		ctime:      now,
		hydrated:   true,
		children:   make(map[string]uint64),
		childNames: make(map[string]string),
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

	modeCopy := m
	e.enqueueLocked(dirtyOp{
		op:      opMkdir,
		ino:     ino,
		path:    joinSpacePath(parentPath, name),
		mode:    &modeCopy,
		parents: true,
	})
	return e.nodeAttrLocked(n), nil
}

func (e *Engine) Rmdir(ctx context.Context, parentIno uint64, name string) error {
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
	if child.kind != "folder" {
		e.mu.Unlock()
		return syscall.ENOTDIR
	}
	e.mu.Unlock()

	if err := e.ensureDirHydrated(ctx, childIno); err != nil {
		return err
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
	if len(child.children) > 0 {
		return syscall.ENOTEMPTY
	}
	parentPath, ok := e.nodePathLocked(parent)
	if !ok {
		return syscall.ENOENT
	}
	childPath := joinSpacePath(parentPath, child.name)

	delete(parent.children, key)
	delete(parent.childNames, key)
	now := time.Now()
	parent.mtime = now
	parent.ctime = now

	child.unlinked = true
	child.parentIno = 0

	if isProvisionalID(child.itemID) && !e.inFlightInos[child.ino] {
		e.cancelOpsForInoLocked(child.ino)
	} else {
		e.enqueueLocked(dirtyOp{op: opDelete, ino: child.ino, path: childPath})
	}
	e.forgetNodeLocked(child)
	return nil
}

func (e *Engine) Rename(ctx context.Context, oldParentIno uint64, oldName string, newParentIno uint64, newName string) error {
	return e.RenameWithFlags(ctx, oldParentIno, oldName, newParentIno, newName, false)
}

func (e *Engine) RenameWithFlags(ctx context.Context, oldParentIno uint64, oldName string, newParentIno uint64, newName string, noReplace bool) error {
	if e.opts.ReadOnly {
		return syscall.EROFS
	}
	if err := validateName(newName); err != nil {
		return err
	}
	if err := e.ensureDirHydrated(ctx, oldParentIno); err != nil {
		return err
	}
	if newParentIno != oldParentIno {
		if err := e.ensureDirHydrated(ctx, newParentIno); err != nil {
			return err
		}
	}

	e.mu.Lock()
	newParent, ok := e.nodes[newParentIno]
	if !ok {
		e.mu.Unlock()
		return syscall.ENOENT
	}
	newKey := e.nameKey(newName)
	var replacedIno uint64
	var needReplacedSnapshot bool
	if targetIno, exists := newParent.children[newKey]; exists {
		if noReplace {
			e.mu.Unlock()
			return syscall.EEXIST
		}
		target := e.nodes[targetIno]
		if target != nil && target.kind == "folder" {
			e.mu.Unlock()
			if err := e.ensureDirHydrated(ctx, targetIno); err != nil {
				return err
			}
			e.mu.Lock()
			target = e.nodes[targetIno]
			if target != nil && len(target.children) > 0 {
				e.mu.Unlock()
				return syscall.ENOTEMPTY
			}
		} else if target != nil && target.openHandles > 0 && target.hasRemoteContent && !target.cache.loaded && !target.dirtyContent {
			replacedIno = targetIno
			needReplacedSnapshot = true
		}
	}
	e.mu.Unlock()

	if needReplacedSnapshot {
		if err := e.ensureContentLoaded(ctx, replacedIno); err != nil {
			return err
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	oldParent, ok := e.nodes[oldParentIno]
	if !ok {
		return syscall.ENOENT
	}
	newParent, ok = e.nodes[newParentIno]
	if !ok {
		return syscall.ENOENT
	}
	oldKey := e.nameKey(oldName)
	srcIno, exists := oldParent.children[oldKey]
	if !exists {
		return syscall.ENOENT
	}
	src := e.nodes[srcIno]
	if src == nil || src.unlinked {
		return syscall.ENOENT
	}
	if oldParentIno == newParentIno && oldName == newName {
		return nil
	}

	oldParentPath, ok := e.nodePathLocked(oldParent)
	if !ok {
		return syscall.ENOENT
	}
	newParentPath, ok := e.nodePathLocked(newParent)
	if !ok {
		return syscall.ENOENT
	}
	srcName := oldParent.childNames[oldKey]
	if srcName == "" {
		srcName = src.name
	}
	fromPath := joinSpacePath(oldParentPath, srcName)
	toPath := joinSpacePath(newParentPath, newName)

	replace := false
	if targetIno, targetExists := newParent.children[newKey]; targetExists && targetIno != srcIno {
		if noReplace {
			return syscall.EEXIST
		}
		target := e.nodes[targetIno]
		if target != nil {
			if src.kind == "folder" && target.kind != "folder" {
				return syscall.ENOTDIR
			}
			if src.kind != "folder" && target.kind == "folder" {
				return syscall.EISDIR
			}
			if target.kind == "folder" && len(target.children) > 0 {
				return syscall.ENOTEMPTY
			}
			replace = true
			if target.nlink > 0 {
				target.nlink--
			}
			if !e.detachLinkLocked(target, newParentIno, newKey) {
				target.unlinked = true
				target.parentIno = 0
				if isProvisionalID(target.itemID) && !e.inFlightInos[target.ino] {
					e.cancelOpsForInoLocked(target.ino)
				}
				if target.openHandles == 0 {
					e.forgetNodeLocked(target)
				}
			}
		}
	}

	delete(oldParent.children, oldKey)
	delete(oldParent.childNames, oldKey)
	newParent.children[newKey] = srcIno
	newParent.childNames[newKey] = newName
	if e.isPrimaryLinkLocked(src, oldParentIno, oldKey) {
		src.parentIno = newParentIno
		src.name = newName
	} else {
		for i := range src.extraLinks {
			l := &src.extraLinks[i]
			if l.parentIno == oldParentIno && e.nameKey(l.name) == oldKey {
				l.parentIno = newParentIno
				l.name = newName
				break
			}
		}
	}
	now := time.Now()
	src.ctime = now
	oldParent.mtime = now
	newParent.mtime = now
	e.recordActivityLocked("rename", toPath, 0)

	e.enqueueLocked(dirtyOp{
		op:       opRename,
		ino:      srcIno,
		fromPath: fromPath,
		toPath:   toPath,
		replace:  replace,
	})
	return nil
}

func (e *Engine) Statfs(_ context.Context, _ uint64) StatfsResult {
	const blockSize = uint32(4096)
	const totalBytes = uint64(1 << 40)
	blocks := totalBytes / uint64(blockSize)
	return StatfsResult{
		Blocks:  blocks,
		Bfree:   blocks / 2,
		Bavail:  blocks / 2,
		Files:   1_000_000,
		Ffree:   900_000,
		Bsize:   blockSize,
		Frsize:  blockSize,
		Namemax: 255,
	}
}
