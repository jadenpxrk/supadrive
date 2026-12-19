package smb2

import (
	"strings"

	"supadrive/internal/posixfs"
)

const (
	attrDirectory = 0x10
	attrNormal    = 0x80

	fsCaseSensitiveSearch = 0x1
	fsCasePreservedNames  = 0x2
	fsUnicodeOnDisk       = 0x4
	fsNamedStreams        = 0x40000

	volumeLabel    = "Supadrive"
	fileSystemName = "Supadrive"
	bytesPerSector = 512
)

func fileAttributes(a posixfs.Attr) uint32 {
	if a.IsDir {
		return attrDirectory
	}
	return attrNormal
}

func endOfFile(a posixfs.Attr) uint64 {
	if a.IsDir {
		return 0
	}
	return a.Size
}

func allocationSize(a posixfs.Attr) uint64 {
	return (endOfFile(a) + 4095) &^ 4095
}

func putTimes(b []byte, a posixfs.Attr) {
	le.PutUint64(b[0:], filetime(a.Ctime))
	le.PutUint64(b[8:], filetime(a.Atime))
	le.PutUint64(b[16:], filetime(a.Mtime))
	le.PutUint64(b[24:], filetime(a.Ctime))
}

func supportedDirClass(class byte) bool {
	switch class {
	case 1, 2, 3, 12, 37, 38:
		return true
	}
	return false
}

func encodeDirEntry(class byte, it dirItem) []byte {
	name := encodeUTF16(it.name)
	a := it.attr
	if class == 12 {
		b := make([]byte, 12, 12+len(name))
		le.PutUint32(b[8:], uint32(len(name)))
		return append(b, name...)
	}
	var fixed int
	switch class {
	case 1:
		fixed = 64
	case 2:
		fixed = 68
	case 3:
		fixed = 94
	case 37:
		fixed = 104
	case 38:
		fixed = 80
	}
	b := make([]byte, fixed, fixed+len(name))
	putTimes(b[8:], a)
	le.PutUint64(b[40:], endOfFile(a))
	le.PutUint64(b[48:], allocationSize(a))
	le.PutUint32(b[56:], fileAttributes(a))
	le.PutUint32(b[60:], uint32(len(name)))
	switch class {
	case 37:
		le.PutUint64(b[96:], a.Ino)
	case 38:
		le.PutUint64(b[72:], a.Ino)
	}
	return append(b, name...)
}

func (c *conn) queryInfo(req *request) (uint32, []byte) {
	b := req.body
	if len(b) < 40 {
		return statusInvalidParameter, nil
	}
	infoType, class := b[2], b[3]
	outLen := int(le.Uint32(b[4:]))
	of, st := c.lookupOpen(req, b, 24)
	if st != statusSuccess {
		return st, nil
	}
	var data []byte
	fixed := false
	switch infoType {
	case 1:
		attr, err := c.s.engine.Getattr(c.s.ctx, of.ino)
		if err != nil {
			return statusFromErr(err), nil
		}
		data, fixed = c.fileInfo(class, of, attr)
	case 2:
		data, fixed = c.fsInfo(class)
	case 3:
		data = securityDescriptor()
		if len(data) > outLen {
			body := errorBody()
			le.PutUint32(body[4:], 4)
			return statusBufferTooSmall, append(body[:8], le.AppendUint32(nil, uint32(len(data)))...)
		}
	default:
		return statusInvalidParameter, nil
	}
	if data == nil {
		return statusInvalidInfoClass, nil
	}
	status := statusSuccess
	if len(data) > outLen {
		if fixed {
			return statusInfoLengthMismatch, nil
		}
		data = data[:outLen]
		status = statusBufferOverflow
	}
	out := make([]byte, 8, 8+len(data))
	le.PutUint16(out[0:], 9)
	le.PutUint16(out[2:], headerSize+8)
	le.PutUint32(out[4:], uint32(len(data)))
	return status, append(out, data...)
}

func basicInfo(a posixfs.Attr) []byte {
	b := make([]byte, 40)
	putTimes(b, a)
	le.PutUint32(b[32:], fileAttributes(a))
	return b
}

func (c *conn) streamSize(of *openFile, a posixfs.Attr) (uint64, bool) {
	if of.stream == "" {
		return endOfFile(a), a.IsDir
	}
	if data, ok, _ := c.streamData(of.ino, of.stream); ok {
		return uint64(len(data)), false
	}
	return 0, false
}

func standardInfoSize(size uint64, isDir bool, nlink uint32, deletePending bool) []byte {
	b := make([]byte, 24)
	le.PutUint64(b[0:], (size+4095)&^4095)
	le.PutUint64(b[8:], size)
	if nlink == 0 {
		nlink = 1
	}
	le.PutUint32(b[16:], nlink)
	if deletePending {
		b[20] = 1
	}
	if isDir {
		b[21] = 1
	}
	return b
}

func (c *conn) encodeStreams(a posixfs.Attr) []byte {
	type streamEntry struct {
		name string
		size uint64
	}
	var entries []streamEntry
	if !a.IsDir {
		entries = append(entries, streamEntry{"::$DATA", a.Size})
	}
	for _, name := range c.streamNames(a.Ino) {
		if data, ok, _ := c.streamData(a.Ino, name); ok {
			entries = append(entries, streamEntry{":" + name + ":$DATA", uint64(len(data))})
		}
	}
	var buf []byte
	last := -1
	for _, ent := range entries {
		start := align8(len(buf))
		buf = append(buf, make([]byte, start-len(buf))...)
		if last >= 0 {
			le.PutUint32(buf[last:], uint32(start-last))
		}
		name := encodeUTF16(ent.name)
		rec := make([]byte, 24, 24+len(name))
		le.PutUint32(rec[4:], uint32(len(name)))
		le.PutUint64(rec[8:], ent.size)
		le.PutUint64(rec[16:], (ent.size+4095)&^4095)
		buf = append(buf, append(rec, name...)...)
		last = start
	}
	return buf
}

func (c *conn) fileInfo(class byte, of *openFile, a posixfs.Attr) ([]byte, bool) {
	size, isDir := c.streamSize(of, a)
	switch class {
	case 4:
		return basicInfo(a), true
	case 5:
		return standardInfoSize(size, isDir, a.Nlink, of.deleteOnClose), true
	case 6:
		return le.AppendUint64(nil, a.Ino), true
	case 7, 16, 17:
		return make([]byte, 4), true
	case 8:
		return le.AppendUint32(nil, of.access), true
	case 14:
		return make([]byte, 8), true
	case 18:
		fullPath := strings.ReplaceAll(of.path, "/", `\`)
		if of.stream != "" {
			fullPath += ":" + of.stream + ":$DATA"
		}
		name := encodeUTF16(fullPath)
		b := append(basicInfo(a), standardInfoSize(size, isDir, a.Nlink, of.deleteOnClose)...)
		b = le.AppendUint64(b, a.Ino)
		b = le.AppendUint32(b, 0)
		b = le.AppendUint32(b, of.access)
		b = append(b, make([]byte, 16)...)
		b = le.AppendUint32(b, uint32(len(name)))
		return append(b, name...), false
	case 22:
		return c.encodeStreams(a), false
	case 34:
		b := make([]byte, 56)
		putTimes(b, a)
		le.PutUint64(b[32:], (size+4095)&^4095)
		le.PutUint64(b[40:], size)
		le.PutUint32(b[48:], fileAttributes(a))
		return b, true
	case 35:
		return le.AppendUint32(le.AppendUint32(nil, fileAttributes(a)), 0), true
	}
	return nil, false
}

func (c *conn) fsInfo(class byte) ([]byte, bool) {
	st := c.s.engine.Statfs(c.s.ctx, posixfs.RootIno)
	sectorsPerUnit := st.Bsize / bytesPerSector
	switch class {
	case 1:
		label := encodeUTF16(volumeLabel)
		b := make([]byte, 18, 18+len(label))
		le.PutUint64(b[0:], filetime(c.s.started))
		le.PutUint32(b[8:], uint32(c.s.volumeID))
		le.PutUint32(b[12:], uint32(len(label)))
		return append(b, label...), false
	case 3:
		b := make([]byte, 24)
		le.PutUint64(b[0:], st.Blocks)
		le.PutUint64(b[8:], st.Bavail)
		le.PutUint32(b[16:], sectorsPerUnit)
		le.PutUint32(b[20:], bytesPerSector)
		return b, true
	case 4:
		return le.AppendUint32(le.AppendUint32(nil, 0x07), 0x20), true
	case 5:
		name := encodeUTF16(fileSystemName)
		b := make([]byte, 12, 12+len(name))
		le.PutUint32(b[0:], fsCaseSensitiveSearch|fsCasePreservedNames|fsUnicodeOnDisk|fsNamedStreams)
		le.PutUint32(b[4:], st.Namemax)
		le.PutUint32(b[8:], uint32(len(name)))
		return append(b, name...), false
	case 7:
		b := make([]byte, 32)
		le.PutUint64(b[0:], st.Blocks)
		le.PutUint64(b[8:], st.Bavail)
		le.PutUint64(b[16:], st.Bfree)
		le.PutUint32(b[24:], sectorsPerUnit)
		le.PutUint32(b[28:], bytesPerSector)
		return b, true
	case 11:
		b := make([]byte, 28)
		for i := 0; i < 16; i += 4 {
			le.PutUint32(b[i:], bytesPerSector)
		}
		return b, true
	}
	return nil, false
}

func securityDescriptor() []byte {
	sid := []byte{1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0}
	b := make([]byte, 20, 44)
	b[0] = 1
	le.PutUint16(b[2:], 0x8004)
	le.PutUint32(b[4:], 20)
	le.PutUint32(b[8:], 32)
	b = append(b, sid...)
	return append(b, sid...)
}
