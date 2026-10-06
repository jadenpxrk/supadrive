//go:build windows

package main

import "syscall"

func commandSysProcAttr() *syscall.SysProcAttr {
	return nil
}

func isProcessAlive(pid int) bool {
	return pid > 0
}

func stopProcessGroup(pid int) {
}
