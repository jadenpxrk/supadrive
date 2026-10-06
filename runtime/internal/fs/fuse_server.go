//go:build supadrive_cgofuse

package fs

import (
	"context"
	"log"
	"time"

	"supadrive/internal/fsmodel"
	"supadrive/internal/meta"
	"supadrive/internal/syncworker"

	"github.com/winfsp/cgofuse/fuse"
)

type FileSystem struct {
	fuse.FileSystemBase
	resolver *PathResolver
	reader   RangeReader
	logger   *log.Logger
}

func NewFileSystem(tree *meta.Tree, reader RangeReader, logger *log.Logger) *FileSystem {
	return &FileSystem{
		resolver: NewPathResolver(tree),
		reader:   reader,
		logger:   logger,
	}
}

func NewManifestFileSystem(tree *meta.Tree, files map[string]syncworker.ManifestFile, reader RangeReader, logger *log.Logger) *FileSystem {
	return &FileSystem{
		resolver: NewManifestPathResolver(tree, files),
		reader:   reader,
		logger:   logger,
	}
}

func (fs *FileSystem) UpdateManifest(tree *meta.Tree, files map[string]syncworker.ManifestFile) {
	fs.resolver.Update(tree, files)
}

func (fs *FileSystem) Statfs(path string, stat *fuse.Statfs_t) int {
	if _, ok := fs.resolver.Entry(path); !ok {
		return -fuse.ENOENT
	}
	stat.Bsize = 4096
	stat.Frsize = 4096
	stat.Namemax = 255
	return 0
}

func (fs *FileSystem) Getattr(path string, stat *fuse.Stat_t, fh uint64) int {
	entry, ok := fs.resolver.Entry(path)
	if !ok {
		return -fuse.ENOENT
	}

	fillStat(stat, entry)
	return 0
}

func (fs *FileSystem) Readdir(path string, fill func(name string, stat *fuse.Stat_t, ofst int64) bool, ofst int64, fh uint64) int {
	entry, ok := fs.resolver.Entry(path)
	if !ok {
		return -fuse.ENOENT
	}
	if !entry.IsDir {
		return -fuse.ENOTDIR
	}

	fill(".", nil, 0)
	fill("..", nil, 0)

	children, err := fs.resolver.ReadDir(path)
	if err != nil {
		return -fuse.EIO
	}
	for _, child := range children {
		stat := &fuse.Stat_t{}
		fillStat(stat, child)
		if !fill(child.Name, stat, 0) {
			break
		}
	}
	return 0
}

func (fs *FileSystem) Opendir(path string) (int, uint64) {
	entry, ok := fs.resolver.Entry(path)
	if !ok {
		return -fuse.ENOENT, ^uint64(0)
	}
	if !entry.IsDir {
		return -fuse.ENOTDIR, ^uint64(0)
	}
	return 0, 0
}

func (fs *FileSystem) Access(path string, mask uint32) int {
	entry, ok := fs.resolver.Entry(path)
	if !ok {
		return -fuse.ENOENT
	}
	if mask&uint32(fuse.W_OK) != 0 || mask&uint32(fuse.DELETE_OK) != 0 {
		return -fuse.EACCES
	}
	if mask&uint32(fuse.X_OK) != 0 && !entry.IsDir {
		return -fuse.EACCES
	}
	return 0
}

func (fs *FileSystem) Open(path string, flags int) (int, uint64) {
	_, _, err := fs.resolver.FileKey(path)
	if err != nil {
		return -fuse.ENOENT, ^uint64(0)
	}
	if flags&fuse.O_ACCMODE != fuse.O_RDONLY {
		return -fuse.EROFS, ^uint64(0)
	}
	return 0, 0
}

func (fs *FileSystem) Read(path string, buff []byte, ofst int64, fh uint64) int {
	file, entry, err := fs.resolver.FileRecord(path)
	if err != nil {
		return -fuse.ENOENT
	}
	if ofst < 0 {
		return -fuse.EINVAL
	}
	if len(buff) == 0 || ofst >= entry.Size {
		return 0
	}

	plan, err := fsmodel.PlanRead(entry.Size, ofst, len(buff))
	if err != nil {
		return -fuse.EINVAL
	}
	if !plan.Fetch {
		return 0
	}

	data, err := ReadManifestRange(context.Background(), fs.reader, file, plan.Offset, plan.Length)
	if err != nil {
		if fs.logger != nil {
			fs.logger.Printf("read failed path=%q offset=%d length=%d err=%v", path, plan.Offset, plan.Length, err)
		}
		return -fuse.EIO
	}

	copy(buff, data)
	return len(data)
}

func (fs *FileSystem) Write(path string, buff []byte, ofst int64, fh uint64) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Create(path string, flags int, mode uint32) (int, uint64) {
	return -fuse.EROFS, ^uint64(0)
}

func (fs *FileSystem) Mknod(path string, mode uint32, dev uint64) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Mkdir(path string, mode uint32) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Unlink(path string) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Rmdir(path string) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Rename(oldpath string, newpath string) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Link(oldpath string, newpath string) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Symlink(target string, newpath string) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Truncate(path string, size int64, fh uint64) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Chmod(path string, mode uint32) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Chown(path string, uid uint32, gid uint32) int {
	return -fuse.EROFS
}

func (fs *FileSystem) Utimens(path string, tmsp []fuse.Timespec) int {
	return -fuse.EROFS
}

func fillStat(stat *fuse.Stat_t, entry *meta.Entry) {
	attrs := fsmodel.EntryAttributes(entry, time.Now())

	stat.Blksize = attrs.BlockSize
	stat.Blocks = attrs.Blocks
	if attrs.IsDir {
		stat.Mode = fuse.S_IFDIR | attrs.ModePerm
	} else {
		stat.Mode = fuse.S_IFREG | attrs.ModePerm
		stat.Size = attrs.Size
	}
	stat.Nlink = uint32(attrs.Nlink)

	setTimes(stat, attrs.ModTime)
}

func setTimes(stat *fuse.Stat_t, modTime time.Time) {
	if modTime.IsZero() {
		modTime = time.Now()
	}
	sec := modTime.Unix()
	nsec := int64(modTime.Nanosecond())
	stat.Atim.Sec = sec
	stat.Atim.Nsec = nsec
	stat.Mtim.Sec = sec
	stat.Mtim.Nsec = nsec
	stat.Ctim.Sec = sec
	stat.Ctim.Nsec = nsec
}
