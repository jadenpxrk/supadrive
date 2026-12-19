package smb2

import (
	"bytes"
	"errors"
	"path"
	"strings"
	"syscall"

	"supadrive/internal/posixfs"
)

const (
	dispSupersede   = 0
	dispOpen        = 1
	dispCreate      = 2
	dispOpenIf      = 3
	dispOverwrite   = 4
	dispOverwriteIf = 5

	optDirectoryFile    = 0x00000001
	optNonDirectoryFile = 0x00000040
	optDeleteOnClose    = 0x00001000

	accessWriteMask = 0x00000002 | 0x00000004 | 0x00010000 | 0x10000000 | 0x40000000

	closeFlagPostQuery = 0x0001

	queryRestartScans  = 0x01
	queryReturnSingle  = 0x02
	queryReopen        = 0x10
	accessFullRW       = 0x001F01FF
	accessFullReadOnly = 0x001200A9
)

type openFile struct {
	id            [16]byte
	path          string
	stream        string
	ino           uint64
	isDir         bool
	fh            uint64
	hasFh         bool
	access        uint32
	deleteOnClose bool
	dir           *dirCursor
}

type dirCursor struct {
	entries []dirItem
	pos     int
	started bool
}

type dirItem struct {
	name string
	attr posixfs.Attr
}

func splitStreamPath(raw string) (string, string, bool) {
	s := strings.ReplaceAll(raw, `\`, "/")
	base, rest, hasColon := strings.Cut(s, ":")
	p := "/" + strings.Join(posixfs.SplitPath(base), "/")
	if !hasColon {
		return p, "", true
	}
	name, typ, hasType := strings.Cut(rest, ":")
	if hasType && !strings.EqualFold(typ, "$DATA") {
		return "", "", false
	}
	if strings.ContainsAny(name, ":/") {
		return "", "", false
	}
	return p, name, true
}

func (c *conn) streamData(ino uint64, name string) ([]byte, bool, error) {
	n, err := c.s.engine.Getxattr(c.s.ctx, ino, name, nil)
	if err != nil {
		if errors.Is(err, syscall.ENOENT) || statusFromErr(err) == statusUnexpectedIOError {
			return nil, false, nil
		}
		return nil, false, err
	}
	buf := make([]byte, n)
	if n > 0 {
		if _, err := c.s.engine.Getxattr(c.s.ctx, ino, name, buf); err != nil {
			return nil, false, err
		}
	}
	return buf, true, nil
}

func (c *conn) streamNames(ino uint64) []string {
	n, err := c.s.engine.Listxattr(c.s.ctx, ino, nil)
	if err != nil || n == 0 {
		return nil
	}
	buf := make([]byte, n)
	if _, err := c.s.engine.Listxattr(c.s.ctx, ino, buf); err != nil {
		return nil
	}
	var names []string
	for _, part := range bytes.Split(buf, []byte{0}) {
		if len(part) > 0 {
			names = append(names, string(part))
		}
	}
	return names
}

func splitParent(p string) (string, string) {
	return path.Dir(p), path.Base(p)
}

func (c *conn) lookupOpen(req *request, b []byte, at int) (*openFile, uint32) {
	raw, ok := slice(b, at, 16)
	if !ok {
		return nil, statusInvalidParameter
	}
	var id [16]byte
	copy(id[:], raw)
	if id == [16]byte{0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF} {
		id = req.chain.fileID
	}
	of := req.sess.opens[id]
	if of == nil {
		return nil, statusFileClosed
	}
	return of, statusSuccess
}

func (c *conn) closeOpens(sess *session) {
	for id, of := range sess.opens {
		delete(sess.opens, id)
		_ = c.finishClose(of)
	}
}

func (c *conn) finishClose(of *openFile) error {
	e := c.s.engine
	if of.hasFh {
		_ = e.Release(c.s.ctx, of.fh)
	}
	if !of.deleteOnClose {
		return nil
	}
	if of.stream != "" {
		err := e.Removexattr(c.s.ctx, of.ino, of.stream)
		if err != nil && statusFromErr(err) == statusUnexpectedIOError {
			return nil
		}
		return err
	}
	if of.path == "/" {
		return nil
	}
	parentPath, name := splitParent(of.path)
	parent, err := e.ResolvePath(c.s.ctx, parentPath)
	if err != nil {
		return err
	}
	if of.isDir {
		return e.Rmdir(c.s.ctx, parent.Ino, name)
	}
	return e.Unlink(c.s.ctx, parent.Ino, name)
}

func (c *conn) resolveParentDir(p string) (posixfs.Attr, uint32) {
	parentPath, _ := splitParent(p)
	parent, err := c.s.engine.ResolvePath(c.s.ctx, parentPath)
	if err != nil {
		if errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ENOTDIR) {
			return parent, statusObjectPathNotFound
		}
		return parent, statusFromErr(err)
	}
	if !parent.IsDir {
		return parent, statusObjectPathNotFound
	}
	return parent, statusSuccess
}

func (c *conn) maximalAccess() uint32 {
	if c.s.engine.ReadOnly() {
		return accessFullReadOnly
	}
	return accessFullRW
}

func (c *conn) create(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 56 {
		return statusInvalidParameter, nil
	}
	access := le.Uint32(b[24:])
	disposition := le.Uint32(b[36:])
	options := le.Uint32(b[40:])
	nameRaw, ok := slice(req.msg, int(le.Uint16(b[44:])), int(le.Uint16(b[46:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	p, stream, ok := splitStreamPath(decodeUTF16(nameRaw))
	if !ok {
		return statusObjectNameNotFound, nil
	}
	var contexts map[string]bool
	if l := int(le.Uint32(b[52:])); l > 0 {
		raw, ok := slice(req.msg, int(le.Uint32(b[48:])), l)
		if !ok {
			return statusInvalidParameter, nil
		}
		contexts = parseCreateContexts(raw)
	}

	e := c.s.engine
	ctx := c.s.ctx
	ro := e.ReadOnly()
	wantsWrite := access&accessWriteMask != 0
	deleteOnClose := options&optDeleteOnClose != 0
	if disposition > dispOverwriteIf {
		return statusInvalidParameter, nil
	}

	of := &openFile{path: p, stream: stream, access: c.maximalAccess(), deleteOnClose: deleteOnClose}
	var attr posixfs.Attr
	action := uint32(1)
	var streamSize uint64
	if stream != "" {
		if options&optDirectoryFile != 0 {
			return statusNotADirectory, nil
		}
		baseAttr, err := e.ResolvePath(ctx, p)
		if errors.Is(err, syscall.ENOENT) && (disposition == dispCreate || disposition == dispOpenIf || disposition == dispOverwriteIf || disposition == dispSupersede) {
			if ro {
				return statusAccessDenied, nil
			}
			parent, st := c.resolveParentDir(p)
			if st != statusSuccess {
				return st, nil
			}
			_, name := splitParent(p)
			createdAttr, fh, cerr := e.Create(ctx, parent.Ino, name, uint32(syscall.O_RDWR|syscall.O_CREAT|syscall.O_EXCL), 0o644)
			if cerr != nil {
				return statusFromErr(cerr), nil
			}
			_ = e.Release(ctx, fh)
			baseAttr, err = createdAttr, nil
		}
		if err != nil {
			if errors.Is(err, syscall.ENOENT) {
				if _, st := c.resolveParentDir(p); st != statusSuccess {
					return st, nil
				}
				return statusObjectNameNotFound, nil
			}
			if errors.Is(err, syscall.ENOTDIR) {
				return statusObjectPathNotFound, nil
			}
			return statusFromErr(err), nil
		}
		attr = baseAttr
		data, exists, err := c.streamData(attr.Ino, stream)
		if err != nil {
			return statusFromErr(err), nil
		}
		if exists {
			truncate := false
			switch disposition {
			case dispCreate:
				return statusObjectNameCollision, nil
			case dispSupersede:
				truncate, action = true, 0
			case dispOverwrite, dispOverwriteIf:
				truncate, action = true, 3
			}
			if ro && (wantsWrite || truncate || deleteOnClose) {
				return statusAccessDenied, nil
			}
			if truncate {
				if err := e.Setxattr(ctx, attr.Ino, stream, nil, 0); err != nil {
					return statusFromErr(err), nil
				}
				data = nil
			}
			streamSize = uint64(len(data))
		} else {
			if disposition == dispOpen || disposition == dispOverwrite {
				return statusObjectNameNotFound, nil
			}
			if ro {
				return statusAccessDenied, nil
			}
			if err := e.Setxattr(ctx, attr.Ino, stream, nil, 0); err != nil {
				return statusFromErr(err), nil
			}
			action = 2
		}
		of.ino = attr.Ino
		of.isDir = false
	} else {
		existing, err := e.ResolvePath(ctx, p)
		switch {
		case err == nil:
			attr = existing
			if options&optDirectoryFile != 0 && !attr.IsDir {
				return statusNotADirectory, nil
			}
			if options&optNonDirectoryFile != 0 && attr.IsDir {
				return statusFileIsADirectory, nil
			}
			truncate := false
			switch disposition {
			case dispCreate:
				return statusObjectNameCollision, nil
			case dispSupersede:
				truncate, action = true, 0
			case dispOverwrite, dispOverwriteIf:
				truncate, action = true, 3
			}
			if truncate && attr.IsDir {
				return statusInvalidParameter, nil
			}
			if ro && (wantsWrite || truncate || deleteOnClose) {
				return statusAccessDenied, nil
			}
			if deleteOnClose && attr.IsDir && p == "/" {
				return statusAccessDenied, nil
			}
			if !attr.IsDir {
				flags := uint32(syscall.O_RDONLY)
				if wantsWrite || truncate {
					flags = uint32(syscall.O_RDWR)
				}
				if truncate {
					flags |= uint32(syscall.O_TRUNC)
				}
				fh, err := e.Open(ctx, attr.Ino, flags)
				if err != nil {
					return statusFromErr(err), nil
				}
				of.fh, of.hasFh = fh, true
				if attr, err = e.Getattr(ctx, attr.Ino); err != nil {
					_ = e.Release(ctx, fh)
					return statusFromErr(err), nil
				}
			}
		case errors.Is(err, syscall.ENOENT):
			if disposition == dispOpen || disposition == dispOverwrite {
				if _, st := c.resolveParentDir(p); st != statusSuccess {
					return st, nil
				}
				return statusObjectNameNotFound, nil
			}
			if ro {
				return statusAccessDenied, nil
			}
			parent, st := c.resolveParentDir(p)
			if st != statusSuccess {
				return st, nil
			}
			_, name := splitParent(p)
			action = 2
			if options&optDirectoryFile != 0 {
				attr, err = e.Mkdir(ctx, parent.Ino, name, 0o755)
			} else {
				var fh uint64
				attr, fh, err = e.Create(ctx, parent.Ino, name, uint32(syscall.O_RDWR|syscall.O_CREAT|syscall.O_EXCL), 0o644)
				of.fh, of.hasFh = fh, err == nil
			}
			if err != nil {
				return statusFromErr(err), nil
			}
		case errors.Is(err, syscall.ENOTDIR):
			return statusObjectPathNotFound, nil
		default:
			return statusFromErr(err), nil
		}
		of.ino = attr.Ino
		of.isDir = attr.IsDir
	}

	n := c.s.nextFile.Add(1)
	le.PutUint64(of.id[0:], n)
	le.PutUint64(of.id[8:], n)
	req.sess.opens[of.id] = of
	req.chain.fileID = of.id

	var respContexts []createContext
	if contexts["MxAc"] {
		d := make([]byte, 8)
		le.PutUint32(d[4:], of.access)
		respContexts = append(respContexts, createContext{"MxAc", d})
	}
	if contexts["QFid"] {
		d := make([]byte, 32)
		le.PutUint64(d[0:], attr.Ino)
		le.PutUint64(d[8:], c.s.volumeID)
		respContexts = append(respContexts, createContext{"QFid", d})
	}
	ctxBytes := encodeCreateContexts(respContexts)

	eof := endOfFile(attr)
	alloc := allocationSize(attr)
	if of.stream != "" {
		eof = streamSize
		alloc = (streamSize + 4095) &^ 4095
	}
	out := make([]byte, 88, 88+len(ctxBytes))
	le.PutUint16(out[0:], 89)
	le.PutUint32(out[4:], action)
	putTimes(out[8:], attr)
	le.PutUint64(out[40:], alloc)
	le.PutUint64(out[48:], eof)
	le.PutUint32(out[56:], fileAttributes(attr))
	copy(out[64:80], of.id[:])
	if len(ctxBytes) > 0 {
		le.PutUint32(out[80:], headerSize+88)
		le.PutUint32(out[84:], uint32(len(ctxBytes)))
	}
	return statusSuccess, append(out, ctxBytes...)
}

type createContext struct {
	name string
	data []byte
}

func parseCreateContexts(buf []byte) map[string]bool {
	out := map[string]bool{}
	for off := 0; off+16 <= len(buf); {
		next := int(le.Uint32(buf[off:]))
		if name, ok := slice(buf, off+int(le.Uint16(buf[off+4:])), int(le.Uint16(buf[off+6:]))); ok {
			out[string(name)] = true
		}
		if next <= 0 {
			break
		}
		off += next
	}
	return out
}

func encodeCreateContexts(items []createContext) []byte {
	var buf []byte
	last := -1
	for _, it := range items {
		start := align8(len(buf))
		buf = append(buf, make([]byte, start-len(buf))...)
		if last >= 0 {
			le.PutUint32(buf[last:], uint32(start-last))
		}
		entry := make([]byte, 24, 24+len(it.data))
		le.PutUint16(entry[4:], 16)
		le.PutUint16(entry[6:], uint16(len(it.name)))
		le.PutUint16(entry[10:], 24)
		le.PutUint32(entry[12:], uint32(len(it.data)))
		copy(entry[16:], it.name)
		buf = append(buf, append(entry, it.data...)...)
		last = start
	}
	return buf
}

func (c *conn) close(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 24 {
		return statusInvalidParameter, nil
	}
	flags := le.Uint16(b[2:])
	of, st := c.lookupOpen(req, b, 8)
	if st != statusSuccess {
		return st, nil
	}
	delete(req.sess.opens, of.id)
	out := make([]byte, 60)
	le.PutUint16(out[0:], 60)
	if flags&closeFlagPostQuery != 0 && !of.deleteOnClose {
		if attr, err := c.s.engine.Getattr(c.s.ctx, of.ino); err == nil {
			eof := endOfFile(attr)
			if of.stream != "" {
				if data, ok, _ := c.streamData(of.ino, of.stream); ok {
					eof = uint64(len(data))
				} else {
					eof = 0
				}
			}
			le.PutUint16(out[2:], closeFlagPostQuery)
			putTimes(out[8:], attr)
			le.PutUint64(out[40:], (eof+4095)&^4095)
			le.PutUint64(out[48:], eof)
			le.PutUint32(out[56:], fileAttributes(attr))
		}
	}
	if err := c.finishClose(of); err != nil {
		return statusFromErr(err), nil
	}
	return statusSuccess, out
}

func (c *conn) flush(req *request) (uint32, []byte) {
	of, st := c.lookupOpen(req, req.body, 8)
	if st != statusSuccess {
		return st, nil
	}
	if of.stream != "" {
		return statusSuccess, []byte{4, 0, 0, 0}
	}
	var err error
	if of.hasFh {
		err = c.s.engine.Fsync(c.s.ctx, of.fh)
	} else {
		err = c.s.engine.FlushAll(c.s.ctx)
	}
	if err != nil {
		return statusFromErr(err), nil
	}
	return statusSuccess, []byte{4, 0, 0, 0}
}

func (c *conn) read(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 48 {
		return statusInvalidParameter, nil
	}
	length := le.Uint32(b[4:])
	off := le.Uint64(b[8:])
	minimum := le.Uint32(b[32:])
	of, st := c.lookupOpen(req, b, 16)
	if st != statusSuccess {
		return st, nil
	}
	if length > maxIOSize || off > 1<<62 {
		return statusInvalidParameter, nil
	}
	var data []byte
	if of.stream != "" {
		all, exists, err := c.streamData(of.ino, of.stream)
		if err != nil {
			return statusFromErr(err), nil
		}
		if !exists {
			return statusObjectNameNotFound, nil
		}
		if off < uint64(len(all)) {
			end := min(off+uint64(length), uint64(len(all)))
			data = all[off:end]
		}
	} else {
		if of.isDir || !of.hasFh {
			return statusInvalidDeviceRequest, nil
		}
		var err error
		data, err = c.s.engine.Read(c.s.ctx, of.fh, int64(off), int(length))
		if err != nil {
			return statusFromErr(err), nil
		}
	}
	if length > 0 && (len(data) == 0 || uint32(len(data)) < minimum) {
		return statusEndOfFile, nil
	}
	out := make([]byte, 16, 16+len(data))
	le.PutUint16(out[0:], 17)
	out[2] = headerSize + 16
	le.PutUint32(out[4:], uint32(len(data)))
	return statusSuccess, append(out, data...)
}

func (c *conn) write(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 48 {
		return statusInvalidParameter, nil
	}
	of, st := c.lookupOpen(req, b, 16)
	if st != statusSuccess {
		return st, nil
	}
	if c.s.engine.ReadOnly() {
		return statusAccessDenied, nil
	}
	data, ok := slice(req.msg, int(le.Uint16(b[2:])), int(le.Uint32(b[4:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	off := le.Uint64(b[8:])
	if of.stream != "" {
		cur, _, err := c.streamData(of.ino, of.stream)
		if err != nil {
			return statusFromErr(err), nil
		}
		if off == ^uint64(0) {
			off = uint64(len(cur))
		}
		if off > 1<<20 || off+uint64(len(data)) > 1<<20 {
			return statusInvalidParameter, nil
		}
		end := max(len(cur), int(off)+len(data))
		next := make([]byte, end)
		copy(next, cur)
		copy(next[off:], data)
		if err := c.s.engine.Setxattr(c.s.ctx, of.ino, of.stream, next, 0); err != nil {
			return statusFromErr(err), nil
		}
		out := make([]byte, 16)
		le.PutUint16(out[0:], 17)
		le.PutUint32(out[4:], uint32(len(data)))
		return statusSuccess, out
	}
	if of.isDir || !of.hasFh {
		return statusInvalidDeviceRequest, nil
	}
	if off == ^uint64(0) {
		attr, err := c.s.engine.Getattr(c.s.ctx, of.ino)
		if err != nil {
			return statusFromErr(err), nil
		}
		off = attr.Size
	}
	if off > 1<<62 {
		return statusInvalidParameter, nil
	}
	n, err := c.s.engine.Write(c.s.ctx, of.fh, data, int64(off))
	if err != nil {
		return statusFromErr(err), nil
	}
	out := make([]byte, 16)
	le.PutUint16(out[0:], 17)
	le.PutUint32(out[4:], uint32(n))
	return statusSuccess, out
}

func (c *conn) queryDirectory(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 32 {
		return statusInvalidParameter, nil
	}
	class := b[2]
	flags := b[3]
	outLen := int(le.Uint32(b[28:]))
	of, st := c.lookupOpen(req, b, 8)
	if st != statusSuccess {
		return st, nil
	}
	if !of.isDir {
		return statusInvalidParameter, nil
	}
	if !supportedDirClass(class) {
		return statusInvalidInfoClass, nil
	}
	patternRaw, ok := slice(req.msg, int(le.Uint16(b[24:])), int(le.Uint16(b[26:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	if of.dir == nil || flags&(queryRestartScans|queryReopen) != 0 {
		cur, err := c.listDir(of, decodeUTF16(patternRaw))
		if err != nil {
			return statusFromErr(err), nil
		}
		of.dir = cur
	}
	cur := of.dir
	if cur.pos >= len(cur.entries) {
		if !cur.started {
			cur.started = true
			return statusNoSuchFile, nil
		}
		return statusNoMoreFiles, nil
	}
	cur.started = true
	var buf []byte
	last := -1
	for cur.pos < len(cur.entries) {
		enc := encodeDirEntry(class, cur.entries[cur.pos])
		start := align8(len(buf))
		if start+len(enc) > outLen {
			if last < 0 {
				return statusInfoLengthMismatch, nil
			}
			break
		}
		buf = append(buf, make([]byte, start-len(buf))...)
		if last >= 0 {
			le.PutUint32(buf[last:], uint32(start-last))
		}
		buf = append(buf, enc...)
		last = start
		cur.pos++
		if flags&queryReturnSingle != 0 {
			break
		}
	}
	out := make([]byte, 8, 8+len(buf))
	le.PutUint16(out[0:], 9)
	le.PutUint16(out[2:], headerSize+8)
	le.PutUint32(out[4:], uint32(len(buf)))
	return statusSuccess, append(out, buf...)
}

func (c *conn) listDir(of *openFile, pattern string) (*dirCursor, error) {
	e := c.s.engine
	self, err := e.Getattr(c.s.ctx, of.ino)
	if err != nil {
		return nil, err
	}
	parent := self
	if of.path != "/" {
		parentPath, _ := splitParent(of.path)
		if p, err := e.ResolvePath(c.s.ctx, parentPath); err == nil {
			parent = p
		}
	}
	entries, err := e.Readdir(c.s.ctx, of.ino)
	if err != nil {
		return nil, err
	}
	if pattern == "" {
		pattern = "*"
	}
	items := []dirItem{{".", self}, {"..", parent}}
	cur := &dirCursor{}
	for _, it := range items {
		if wildcardMatch(pattern, it.name) {
			cur.entries = append(cur.entries, it)
		}
	}
	for _, ent := range entries {
		if !wildcardMatch(pattern, ent.Name) {
			continue
		}
		attr, err := e.Getattr(c.s.ctx, ent.Ino)
		if err != nil {
			continue
		}
		cur.entries = append(cur.entries, dirItem{ent.Name, attr})
	}
	return cur, nil
}

func wildcardMatch(pattern, name string) bool {
	if pattern == "*" || pattern == "*.*" {
		return true
	}
	p, n := []rune(pattern), []rune(name)
	pi, ni, star, mark := 0, 0, -1, 0
	for ni < len(n) {
		switch {
		case pi < len(p) && (p[pi] == '?' || p[pi] == n[ni]):
			pi++
			ni++
		case pi < len(p) && p[pi] == '*':
			star, mark = pi, ni
			pi++
		case star >= 0:
			pi = star + 1
			mark++
			ni = mark
		default:
			return false
		}
	}
	for pi < len(p) && p[pi] == '*' {
		pi++
	}
	return pi == len(p)
}

func (c *conn) setInfo(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 32 {
		return statusInvalidParameter, nil
	}
	infoType, class := b[2], b[3]
	data, ok := slice(req.msg, int(le.Uint16(b[8:])), int(le.Uint32(b[4:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	of, st := c.lookupOpen(req, b, 16)
	if st != statusSuccess {
		return st, nil
	}
	ok2 := []byte{2, 0}
	switch infoType {
	case 1:
	case 3:
		return statusSuccess, ok2
	default:
		return statusNotSupported, nil
	}
	e := c.s.engine
	ctx := c.s.ctx
	var err error
	switch class {
	case 4:
		if len(data) < 36 {
			return statusInvalidParameter, nil
		}
		var sa posixfs.SetAttrRequest
		if v := le.Uint64(data[8:]); validTime(v) {
			sa.HasAtime, sa.Atime = true, fromFiletime(v)
		}
		if v := le.Uint64(data[16:]); validTime(v) {
			sa.HasMtime, sa.Mtime = true, fromFiletime(v)
		}
		if sa.HasAtime || sa.HasMtime {
			_, err = e.Setattr(ctx, of.ino, sa)
		}
	case 10:
		return c.rename(req, of, data)
	case 13:
		if len(data) < 1 {
			return statusInvalidParameter, nil
		}
		del := data[0] != 0
		if del && (e.ReadOnly() || (of.stream == "" && of.path == "/")) {
			return statusAccessDenied, nil
		}
		if del && of.stream == "" && of.isDir {
			entries, err := e.Readdir(ctx, of.ino)
			if err != nil {
				return statusFromErr(err), nil
			}
			if len(entries) > 0 {
				return statusDirectoryNotEmpty, nil
			}
		}
		of.deleteOnClose = del
	case 19, 20:
		if len(data) < 8 {
			return statusInvalidParameter, nil
		}
		size := le.Uint64(data)
		if of.stream != "" {
			if e.ReadOnly() {
				return statusAccessDenied, nil
			}
			if size > 1<<20 {
				return statusInvalidParameter, nil
			}
			cur, _, gerr := c.streamData(of.ino, of.stream)
			if gerr != nil {
				return statusFromErr(gerr), nil
			}
			if class == 19 && size >= uint64(len(cur)) {
				return statusSuccess, ok2
			}
			next := make([]byte, size)
			copy(next, cur)
			err = e.Setxattr(ctx, of.ino, of.stream, next, 0)
			break
		}
		if class == 19 {
			attr, gerr := e.Getattr(ctx, of.ino)
			if gerr != nil {
				return statusFromErr(gerr), nil
			}
			if size >= attr.Size {
				return statusSuccess, ok2
			}
		}
		_, err = e.Setattr(ctx, of.ino, posixfs.SetAttrRequest{HasSize: true, Size: size})
	default:
		return statusNotSupported, nil
	}
	if err != nil {
		return statusFromErr(err), nil
	}
	return statusSuccess, ok2
}

func validTime(v uint64) bool {
	return v != 0 && v != ^uint64(0) && v != ^uint64(0)-1
}

func (c *conn) rename(req *request, of *openFile, data []byte) (uint32, []byte) {
	if len(data) < 20 {
		return statusInvalidParameter, nil
	}
	replace := data[0] != 0
	raw, ok := slice(data, 20, int(le.Uint32(data[16:])))
	if !ok {
		return statusInvalidParameter, nil
	}
	target, stream, ok := splitStreamPath(decodeUTF16(raw))
	if !ok || stream != "" || target == "/" || of.path == "/" || of.stream != "" {
		return statusObjectNameInvalid, nil
	}
	if target == of.path {
		return statusSuccess, []byte{2, 0}
	}
	if c.s.engine.ReadOnly() {
		return statusAccessDenied, nil
	}
	oldParentPath, oldName := splitParent(of.path)
	oldParent, err := c.s.engine.ResolvePath(c.s.ctx, oldParentPath)
	if err != nil {
		return statusFromErr(err), nil
	}
	newParent, st := c.resolveParentDir(target)
	if st != statusSuccess {
		return st, nil
	}
	_, newName := splitParent(target)
	if err := c.s.engine.RenameWithFlags(c.s.ctx, oldParent.Ino, oldName, newParent.Ino, newName, !replace); err != nil {
		return statusFromErr(err), nil
	}
	old := of.path
	for _, sess := range c.sessions {
		for _, o := range sess.opens {
			if o.path == old {
				o.path = target
			} else if strings.HasPrefix(o.path, old+"/") {
				o.path = target + strings.TrimPrefix(o.path, old)
			}
		}
	}
	return statusSuccess, []byte{2, 0}
}
