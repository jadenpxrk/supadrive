package posixfs

import (
	"context"
	"errors"
	"syscall"
)

type PathEntry struct {
	Name string
	Attr Attr
}

type WriteOptions struct {
	Overwrite bool
	Offset    *int64
	Mkdirs    bool
	Mode      *uint32
}

func SplitPath(p string) []string {
	return splitSpacePath(p)
}

func JoinPath(parts []string) string {
	out := "/"
	for _, part := range parts {
		out = joinSpacePath(out, part)
	}
	return out
}

func (e *Engine) resolveParent(ctx context.Context, p string, mkdirs bool) (uint64, string, error) {
	parts := splitSpacePath(p)
	if len(parts) == 0 {
		return 0, "", syscall.EINVAL
	}
	ino := RootIno
	for _, seg := range parts[:len(parts)-1] {
		attr, err := e.Lookup(ctx, ino, seg)
		if errors.Is(err, syscall.ENOENT) && mkdirs {
			attr, err = e.Mkdir(ctx, ino, seg, 0o755)
		}
		if err != nil {
			return 0, "", err
		}
		if !attr.IsDir {
			return 0, "", syscall.ENOTDIR
		}
		ino = attr.Ino
	}
	return ino, parts[len(parts)-1], nil
}

func (e *Engine) ListDir(ctx context.Context, p string) (Attr, []PathEntry, error) {
	dir, err := e.ResolvePath(ctx, p)
	if err != nil {
		return Attr{}, nil, err
	}
	if !dir.IsDir {
		return dir, nil, syscall.ENOTDIR
	}
	entries, err := e.Readdir(ctx, dir.Ino)
	if err != nil {
		return dir, nil, err
	}
	out := make([]PathEntry, 0, len(entries))
	for _, ent := range entries {
		attr, err := e.Getattr(ctx, ent.Ino)
		if err != nil {
			continue
		}
		out = append(out, PathEntry{Name: ent.Name, Attr: attr})
	}
	return dir, out, nil
}

func (e *Engine) ReadFileAt(ctx context.Context, p string, off int64, length int) ([]byte, Attr, error) {
	attr, err := e.ResolvePath(ctx, p)
	if err != nil {
		return nil, Attr{}, err
	}
	if !attr.IsFile {
		return nil, attr, syscall.EISDIR
	}
	if length < 0 {
		length = int(attr.Size)
	}
	fh, err := e.Open(ctx, attr.Ino, uint32(syscall.O_RDONLY))
	if err != nil {
		return nil, attr, err
	}
	defer e.Release(ctx, fh)
	data, err := e.Read(ctx, fh, off, length)
	return data, attr, err
}

func (e *Engine) WriteFile(ctx context.Context, p string, data []byte, opts WriteOptions) (Attr, bool, error) {
	if e.opts.ReadOnly {
		return Attr{}, false, syscall.EROFS
	}
	parentIno, name, err := e.resolveParent(ctx, p, opts.Mkdirs)
	if err != nil {
		return Attr{}, false, err
	}
	mode := uint32(0o644)
	if opts.Mode != nil {
		mode = *opts.Mode & 0o7777
	}
	existing, err := e.Lookup(ctx, parentIno, name)
	created := errors.Is(err, syscall.ENOENT)
	if err != nil && !created {
		return Attr{}, false, err
	}
	if !created && existing.IsDir {
		return Attr{}, false, syscall.EISDIR
	}
	if !created && !opts.Overwrite && opts.Offset == nil {
		return Attr{}, false, syscall.EEXIST
	}
	var fh uint64
	var attr Attr
	off := int64(0)
	if created {
		attr, fh, err = e.Create(ctx, parentIno, name, uint32(syscall.O_RDWR|syscall.O_CREAT|syscall.O_EXCL), mode)
	} else {
		flags := uint32(syscall.O_RDWR)
		if opts.Offset == nil {
			flags |= uint32(syscall.O_TRUNC)
		}
		fh, err = e.Open(ctx, existing.Ino, flags)
		attr = existing
	}
	if err != nil {
		return Attr{}, false, err
	}
	if opts.Offset != nil {
		off = *opts.Offset
	}
	if len(data) > 0 {
		if _, err := e.Write(ctx, fh, data, off); err != nil {
			_ = e.Release(ctx, fh)
			return Attr{}, false, err
		}
	}
	if err := e.Release(ctx, fh); err != nil {
		return Attr{}, false, err
	}
	attr, err = e.Getattr(ctx, attr.Ino)
	return attr, created, err
}

func (e *Engine) MkdirPath(ctx context.Context, p string, parents bool, mode uint32) (Attr, error) {
	parentIno, name, err := e.resolveParent(ctx, p, parents)
	if err != nil {
		return Attr{}, err
	}
	attr, err := e.Mkdir(ctx, parentIno, name, mode)
	if errors.Is(err, syscall.EEXIST) && parents {
		existing, lookupErr := e.Lookup(ctx, parentIno, name)
		if lookupErr == nil && existing.IsDir {
			return existing, nil
		}
	}
	return attr, err
}

func (e *Engine) SymlinkPath(ctx context.Context, p, target string, parents bool) (Attr, error) {
	parentIno, name, err := e.resolveParent(ctx, p, parents)
	if err != nil {
		return Attr{}, err
	}
	return e.Symlink(ctx, parentIno, name, target)
}

func (e *Engine) RenamePath(ctx context.Context, from, to string, replace bool) (Attr, error) {
	fromParent, fromName, err := e.resolveParent(ctx, from, false)
	if err != nil {
		return Attr{}, err
	}
	toParent, toName, err := e.resolveParent(ctx, to, false)
	if err != nil {
		return Attr{}, err
	}
	if err := e.RenameWithFlags(ctx, fromParent, fromName, toParent, toName, !replace); err != nil {
		return Attr{}, err
	}
	return e.Lookup(ctx, toParent, toName)
}

func (e *Engine) LinkPath(ctx context.Context, target, link string) (Attr, error) {
	src, err := e.ResolvePath(ctx, target)
	if err != nil {
		return Attr{}, err
	}
	parentIno, name, err := e.resolveParent(ctx, link, false)
	if err != nil {
		return Attr{}, err
	}
	return e.Link(ctx, src.Ino, parentIno, name)
}

func (e *Engine) ChmodPath(ctx context.Context, p string, mode uint32) (Attr, error) {
	attr, err := e.ResolvePath(ctx, p)
	if err != nil {
		return Attr{}, err
	}
	return e.Setattr(ctx, attr.Ino, SetAttrRequest{HasMode: true, Mode: mode})
}

func (e *Engine) RemovePath(ctx context.Context, p string, recursive bool) (int, error) {
	parentIno, name, err := e.resolveParent(ctx, p, false)
	if err != nil {
		return 0, err
	}
	attr, err := e.Lookup(ctx, parentIno, name)
	if err != nil {
		return 0, err
	}
	if !attr.IsDir {
		return 1, e.Unlink(ctx, parentIno, name)
	}
	count := 0
	if recursive {
		entries, err := e.Readdir(ctx, attr.Ino)
		if err != nil {
			return 0, err
		}
		for _, ent := range entries {
			n, err := e.RemovePath(ctx, joinSpacePath(p, ent.Name), true)
			count += n
			if err != nil {
				return count, err
			}
		}
	}
	if err := e.Rmdir(ctx, parentIno, name); err != nil {
		return count, err
	}
	return count + 1, nil
}
