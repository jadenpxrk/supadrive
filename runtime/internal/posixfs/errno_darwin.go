package posixfs

import "syscall"

const (
	errNoAttr   = syscall.ENOATTR
	openAccMode = uint32(syscall.O_ACCMODE)
	lockRead    = uint32(syscall.F_RDLCK)
	lockWrite   = uint32(syscall.F_WRLCK)
	lockUnlock  = uint32(syscall.F_UNLCK)
)
