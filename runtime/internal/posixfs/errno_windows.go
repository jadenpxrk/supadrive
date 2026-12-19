//go:build windows

package posixfs

import "syscall"

const (
	errNoAttr          = syscall.ENODATA
	openAccMode uint32 = 0x3
	lockRead    uint32 = 0
	lockWrite   uint32 = 1
	lockUnlock  uint32 = 2
)
