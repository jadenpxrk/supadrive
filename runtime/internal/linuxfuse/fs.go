//go:build linux

package linuxfuse

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"

	"github.com/hanwen/go-fuse/v2/fs"
	"github.com/hanwen/go-fuse/v2/fuse"

	"supadrive/internal/posixfs"
)

type MountOptions struct {
	ReadOnly   bool
	AllowOther bool
	Debug      bool
	FsName     string
}

type MountedFS struct {
	server     *fuse.Server
	mountpoint string
}

func (m *MountedFS) Wait() {
	if m.server != nil {
		m.server.Wait()
	}
}

func (m *MountedFS) Unmount() error {
	if m.server != nil {
		if err := m.server.Unmount(); err == nil {
			return nil
		}
	}
	return Unmount(m.mountpoint)
}

func Mount(_ context.Context, engine *posixfs.Engine, mountpoint string, opts MountOptions) (*MountedFS, error) {
	if engine == nil {
		return nil, fmt.Errorf("linuxfuse: engine is required")
	}
	fsName := opts.FsName
	if fsName == "" {
		fsName = "supadrive"
	}
	entryTimeout := time.Second
	attrTimeout := time.Second
	mountOpts := fuse.MountOptions{
		FsName:      fsName,
		Name:        "supadrive",
		AllowOther:  opts.AllowOther,
		Debug:       opts.Debug,
		MaxWrite:    128 * 1024,
		EnableLocks: true,
	}
	if opts.ReadOnly || engine.ReadOnly() {
		mountOpts.Options = append(mountOpts.Options, "ro")
	}

	reg := &inodeRegistry{nodes: make(map[uint64]*node)}
	root := &node{
		engine:   engine,
		registry: reg,
		ino:      posixfs.RootIno,
	}
	reg.set(posixfs.RootIno, root)
	server, err := fs.Mount(mountpoint, root, &fs.Options{
		MountOptions: mountOpts,
		EntryTimeout: &entryTimeout,
		AttrTimeout:  &attrTimeout,
		RootStableAttr: &fs.StableAttr{
			Mode: syscall.S_IFDIR,
			Ino:  posixfs.RootIno,
		},
		NullPermissions: true,
	})
	if err != nil {
		return nil, err
	}
	engine.SetInvalidator(func(inv posixfs.Invalidation) {
		go func() {
			if inv.Ino != 0 {
				if target := reg.get(inv.Ino); target != nil {
					_ = target.NotifyContent(0, 0)
				}
			}
			if inv.ParentIno != 0 && inv.Name != "" {
				if parent := reg.get(inv.ParentIno); parent != nil {
					_ = parent.NotifyEntry(inv.Name)
				}
			}
		}()
	})
	return &MountedFS{
		server:     server,
		mountpoint: mountpoint,
	}, nil
}

func Unmount(mountpoint string) error {
	for _, bin := range []string{"fusermount3", "fusermount"} {
		if path, err := exec.LookPath(bin); err == nil {
			if exec.Command(path, "-u", mountpoint).Run() == nil {
				return nil
			}
		}
	}
	if err := syscall.Unmount(mountpoint, 0); err != nil {
		return fmt.Errorf("unmount %s: %w", mountpoint, err)
	}
	return nil
}

type inodeRegistry struct {
	mu    sync.RWMutex
	nodes map[uint64]*node
}

func (r *inodeRegistry) set(ino uint64, n *node) {
	r.mu.Lock()
	r.nodes[ino] = n
	r.mu.Unlock()
}

func (r *inodeRegistry) setIfAbsent(ino uint64, n *node) {
	r.mu.Lock()
	if r.nodes[ino] == nil {
		r.nodes[ino] = n
	}
	r.mu.Unlock()
}

func (r *inodeRegistry) get(ino uint64) *node {
	r.mu.RLock()
	n := r.nodes[ino]
	r.mu.RUnlock()
	return n
}

func (r *inodeRegistry) del(ino uint64, n *node) {
	r.mu.Lock()
	if r.nodes[ino] == n {
		delete(r.nodes, ino)
	}
	r.mu.Unlock()
}

type node struct {
	fs.Inode
	engine   *posixfs.Engine
	registry *inodeRegistry
	ino      uint64
}

var (
	_ fs.NodeLookuper      = (*node)(nil)
	_ fs.NodeGetattrer     = (*node)(nil)
	_ fs.NodeSetattrer     = (*node)(nil)
	_ fs.NodeReaddirer     = (*node)(nil)
	_ fs.NodeCreater       = (*node)(nil)
	_ fs.NodeOpener        = (*node)(nil)
	_ fs.NodeMkdirer       = (*node)(nil)
	_ fs.NodeUnlinker      = (*node)(nil)
	_ fs.NodeRmdirer       = (*node)(nil)
	_ fs.NodeRenamer       = (*node)(nil)
	_ fs.NodeSymlinker     = (*node)(nil)
	_ fs.NodeReadlinker    = (*node)(nil)
	_ fs.NodeStatfser      = (*node)(nil)
	_ fs.NodeLinker        = (*node)(nil)
	_ fs.NodeOnForgetter   = (*node)(nil)
	_ fs.NodeGetxattrer    = (*node)(nil)
	_ fs.NodeSetxattrer    = (*node)(nil)
	_ fs.NodeListxattrer   = (*node)(nil)
	_ fs.NodeRemovexattrer = (*node)(nil)
)

func (n *node) OnForget() {
	if n.registry != nil && n.ino != posixfs.RootIno {
		n.registry.del(n.ino, n)
	}
}

func (n *node) newChild(ctx context.Context, attr posixfs.Attr) *fs.Inode {
	child := &node{
		engine:   n.engine,
		registry: n.registry,
		ino:      attr.Ino,
	}
	inode := n.NewInode(ctx, child, fs.StableAttr{
		Mode: attr.Mode & syscall.S_IFMT,
		Ino:  attr.Ino,
	})
	if n.registry != nil {
		n.registry.setIfAbsent(attr.Ino, child)
	}
	return inode
}

func (n *node) Lookup(ctx context.Context, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	attr, err := n.engine.Lookup(context.WithoutCancel(ctx), n.ino, name)
	if err != nil {
		return nil, toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	return n.newChild(ctx, attr), 0
}

func (n *node) Getattr(ctx context.Context, _ fs.FileHandle, out *fuse.AttrOut) syscall.Errno {
	attr, err := n.engine.Getattr(ctx, n.ino)
	if err != nil {
		return toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	return 0
}

func (n *node) Setattr(ctx context.Context, _ fs.FileHandle, in *fuse.SetAttrIn, out *fuse.AttrOut) syscall.Errno {
	var req posixfs.SetAttrRequest
	if mode, ok := in.GetMode(); ok {
		req.HasMode = true
		req.Mode = mode
	}
	if size, ok := in.GetSize(); ok {
		req.HasSize = true
		req.Size = size
	}
	if atime, ok := in.GetATime(); ok {
		req.HasAtime = true
		req.Atime = atime
	}
	if mtime, ok := in.GetMTime(); ok {
		req.HasMtime = true
		req.Mtime = mtime
	}
	attr, err := n.engine.Setattr(ctx, n.ino, req)
	if err != nil {
		return toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	return 0
}

func (n *node) Readdir(ctx context.Context) (fs.DirStream, syscall.Errno) {
	entries, err := n.engine.Readdir(context.WithoutCancel(ctx), n.ino)
	if err != nil {
		return nil, toErrno(err)
	}
	out := make([]fuse.DirEntry, 0, len(entries))
	for _, e := range entries {
		out = append(out, fuse.DirEntry{
			Name: e.Name,
			Ino:  e.Ino,
			Mode: e.Mode & syscall.S_IFMT,
		})
	}
	return fs.NewListDirStream(out), 0
}

func (n *node) Create(ctx context.Context, name string, flags uint32, mode uint32, out *fuse.EntryOut) (*fs.Inode, fs.FileHandle, uint32, syscall.Errno) {
	attr, fhID, err := n.engine.Create(context.WithoutCancel(ctx), n.ino, name, flags, mode)
	if err != nil {
		return nil, nil, 0, toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	fh := &fileHandle{engine: n.engine, id: fhID}
	return n.newChild(ctx, attr), fh, 0, 0
}

func (n *node) Open(ctx context.Context, flags uint32) (fs.FileHandle, uint32, syscall.Errno) {
	fhID, err := n.engine.Open(ctx, n.ino, flags)
	if err != nil {
		return nil, 0, toErrno(err)
	}
	return &fileHandle{engine: n.engine, id: fhID}, 0, 0
}

func (n *node) Mkdir(ctx context.Context, name string, mode uint32, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	attr, err := n.engine.Mkdir(context.WithoutCancel(ctx), n.ino, name, mode)
	if err != nil {
		return nil, toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	return n.newChild(ctx, attr), 0
}

func (n *node) Unlink(ctx context.Context, name string) syscall.Errno {
	return toErrno(n.engine.Unlink(context.WithoutCancel(ctx), n.ino, name))
}

func (n *node) Rmdir(ctx context.Context, name string) syscall.Errno {
	return toErrno(n.engine.Rmdir(context.WithoutCancel(ctx), n.ino, name))
}

const renameNoreplace = 1

func (n *node) Rename(ctx context.Context, name string, newParent fs.InodeEmbedder, newName string, flags uint32) syscall.Errno {
	if flags&^uint32(renameNoreplace) != 0 {
		return syscall.EINVAL
	}
	dest, ok := newParent.(*node)
	if !ok {
		return syscall.EXDEV
	}
	return toErrno(n.engine.RenameWithFlags(context.WithoutCancel(ctx), n.ino, name, dest.ino, newName, flags&renameNoreplace != 0))
}

func (n *node) Symlink(ctx context.Context, target, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	attr, err := n.engine.Symlink(context.WithoutCancel(ctx), n.ino, name, target)
	if err != nil {
		return nil, toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	return n.newChild(ctx, attr), 0
}

func (n *node) Readlink(ctx context.Context) ([]byte, syscall.Errno) {
	target, err := n.engine.Readlink(ctx, n.ino)
	if err != nil {
		return nil, toErrno(err)
	}
	return []byte(target), 0
}

func (n *node) Statfs(ctx context.Context, out *fuse.StatfsOut) syscall.Errno {
	st := n.engine.Statfs(ctx, n.ino)
	out.Blocks = st.Blocks
	out.Bfree = st.Bfree
	out.Bavail = st.Bavail
	out.Files = st.Files
	out.Ffree = st.Ffree
	out.Bsize = st.Bsize
	out.Frsize = st.Frsize
	out.NameLen = st.Namemax
	return 0
}

func (n *node) Link(ctx context.Context, target fs.InodeEmbedder, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	t, ok := target.(*node)
	if !ok {
		return nil, syscall.EXDEV
	}
	attr, err := n.engine.Link(context.WithoutCancel(ctx), t.ino, n.ino, name)
	if err != nil {
		return nil, toErrno(err)
	}
	fillAttr(&out.Attr, attr)
	return t.EmbeddedInode(), 0
}

func (n *node) Getxattr(ctx context.Context, attr string, dest []byte) (uint32, syscall.Errno) {
	size, err := n.engine.Getxattr(ctx, n.ino, attr, dest)
	return uint32(size), toErrno(err)
}

func (n *node) Setxattr(ctx context.Context, attr string, data []byte, flags uint32) syscall.Errno {
	return toErrno(n.engine.Setxattr(ctx, n.ino, attr, data, flags))
}

func (n *node) Listxattr(ctx context.Context, dest []byte) (uint32, syscall.Errno) {
	size, err := n.engine.Listxattr(ctx, n.ino, dest)
	return uint32(size), toErrno(err)
}

func (n *node) Removexattr(ctx context.Context, attr string) syscall.Errno {
	return toErrno(n.engine.Removexattr(ctx, n.ino, attr))
}

type fileHandle struct {
	engine *posixfs.Engine
	id     uint64
}

var (
	_ fs.FileReader   = (*fileHandle)(nil)
	_ fs.FileWriter   = (*fileHandle)(nil)
	_ fs.FileFlusher  = (*fileHandle)(nil)
	_ fs.FileFsyncer  = (*fileHandle)(nil)
	_ fs.FileReleaser = (*fileHandle)(nil)
	_ fs.FileGetlker  = (*fileHandle)(nil)
	_ fs.FileSetlker  = (*fileHandle)(nil)
	_ fs.FileSetlkwer = (*fileHandle)(nil)
)

func toEngineLock(lk *fuse.FileLock) posixfs.FileLock {
	return posixfs.FileLock{Start: lk.Start, End: lk.End, Type: lk.Typ, PID: lk.Pid}
}

func (h *fileHandle) Getlk(ctx context.Context, owner uint64, lk *fuse.FileLock, _ uint32, out *fuse.FileLock) syscall.Errno {
	conflict, err := h.engine.Getlk(context.WithoutCancel(ctx), h.id, owner, toEngineLock(lk))
	if err != nil {
		return toErrno(err)
	}
	*out = fuse.FileLock{Start: conflict.Start, End: conflict.End, Typ: conflict.Type, Pid: conflict.PID}
	return 0
}

func (h *fileHandle) Setlk(ctx context.Context, owner uint64, lk *fuse.FileLock, _ uint32) syscall.Errno {
	return toErrno(h.engine.Setlk(context.WithoutCancel(ctx), h.id, owner, toEngineLock(lk), false))
}

func (h *fileHandle) Setlkw(ctx context.Context, owner uint64, lk *fuse.FileLock, _ uint32) syscall.Errno {
	return toErrno(h.engine.Setlk(ctx, h.id, owner, toEngineLock(lk), true))
}

func (h *fileHandle) Read(ctx context.Context, dest []byte, off int64) (fuse.ReadResult, syscall.Errno) {
	data, err := h.engine.Read(context.WithoutCancel(ctx), h.id, off, len(dest))
	if err != nil {
		return nil, toErrno(err)
	}
	return fuse.ReadResultData(data), 0
}

func (h *fileHandle) Write(ctx context.Context, data []byte, off int64) (uint32, syscall.Errno) {
	n, err := h.engine.Write(context.WithoutCancel(ctx), h.id, data, off)
	if err != nil {
		return 0, toErrno(err)
	}
	return uint32(n), 0
}

func (h *fileHandle) Flush(ctx context.Context) syscall.Errno {
	return toErrno(h.engine.Flush(ctx, h.id))
}

func (h *fileHandle) Fsync(ctx context.Context, _ uint32) syscall.Errno {
	return toErrno(h.engine.Fsync(context.WithoutCancel(ctx), h.id))
}

func (h *fileHandle) Release(ctx context.Context) syscall.Errno {
	return toErrno(h.engine.Release(ctx, h.id))
}

func fillAttr(dst *fuse.Attr, src posixfs.Attr) {
	dst.Ino = src.Ino
	dst.Mode = src.Mode
	dst.Nlink = src.Nlink
	dst.Size = src.Size
	dst.Uid = src.UID
	dst.Gid = src.GID
	dst.Blksize = src.Blksize
	dst.Blocks = src.Blocks
	dst.SetTimes(&src.Atime, &src.Mtime, &src.Ctime)
}

func toErrno(err error) syscall.Errno {
	if err == nil {
		return 0
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return errno
	}
	fmt.Fprintf(os.Stderr, "supadrive fuse error: %v\n", err)
	return syscall.EIO
}
