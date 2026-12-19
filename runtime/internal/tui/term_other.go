//go:build !darwin && !linux

package tui

import (
	"errors"
	"os/exec"
)

func IsTerminal(uintptr) bool { return false }

func makeRaw(int) (func(), error) {
	return nil, errors.New("the interactive terminal UI is not supported on this platform")
}

func detach(*exec.Cmd) {}
