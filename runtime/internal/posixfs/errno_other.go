//go:build !darwin && !windows

package posixfs

import "syscall"

const (
	errNoAttr   = syscall.ENODATA
	openAccMode = uint32(syscall.O_ACCMODE)
	lockRead    = uint32(syscall.F_RDLCK)
	lockWrite   = uint32(syscall.F_WRLCK)
	lockUnlock  = uint32(syscall.F_UNLCK)
)
