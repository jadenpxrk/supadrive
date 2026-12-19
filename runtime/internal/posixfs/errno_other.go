//go:build !darwin

package posixfs

import "syscall"

const errNoAttr = syscall.ENODATA
