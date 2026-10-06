package fsmodel

import (
	"fmt"
	"time"

	"supadrive/internal/meta"
)

const (
	DefaultBlockSize = int64(4096)
	FilePermissions  = uint32(0444)
	DirPermissions   = uint32(0555)
)

type Attributes struct {
	IsDir     bool
	ModePerm  uint32
	Nlink     uint64
	Size      int64
	Blocks    int64
	BlockSize int64
	ModTime   time.Time
}

type ReadPlan struct {
	Fetch  bool
	Offset int64
	Length int
}

func EntryAttributes(entry *meta.Entry, fallbackTime time.Time) Attributes {
	modTime := entry.ModTime
	if modTime.IsZero() {
		modTime = fallbackTime
	}

	attrs := Attributes{
		IsDir:     entry.IsDir,
		Blocks:    0,
		BlockSize: DefaultBlockSize,
		ModTime:   modTime,
	}
	if entry.IsDir {
		attrs.ModePerm = DirPermissions
		attrs.Nlink = 2
		return attrs
	}

	attrs.ModePerm = FilePermissions
	attrs.Nlink = 1
	attrs.Size = entry.Size
	return attrs
}

func PlanRead(fileSize int64, offset int64, bufferLength int) (ReadPlan, error) {
	if fileSize < 0 {
		return ReadPlan{}, fmt.Errorf("file size must be non-negative: %d", fileSize)
	}
	if offset < 0 {
		return ReadPlan{}, fmt.Errorf("offset must be non-negative: %d", offset)
	}
	if bufferLength < 0 {
		return ReadPlan{}, fmt.Errorf("buffer length must be non-negative: %d", bufferLength)
	}
	if bufferLength == 0 || offset >= fileSize {
		return ReadPlan{}, nil
	}

	length := bufferLength
	remaining := fileSize - offset
	if int64(length) > remaining {
		length = int(remaining)
	}

	return ReadPlan{
		Fetch:  true,
		Offset: offset,
		Length: length,
	}, nil
}
