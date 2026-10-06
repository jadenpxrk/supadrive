//go:build !windows

package main

import (
	"syscall"
	"time"
)

func commandSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}

func isProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

func stopProcessGroup(pid int) {
	if pid <= 0 {
		return
	}
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	time.Sleep(1500 * time.Millisecond)
	if isProcessAlive(pid) {
		_ = syscall.Kill(-pid, syscall.SIGKILL)
	}
}
