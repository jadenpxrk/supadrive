//go:build darwin

package main

import (
	"os/exec"
	"strings"
)

func writeClipboard(text string) error {
	command := exec.Command("/usr/bin/pbcopy")
	command.Stdin = strings.NewReader(text)
	return command.Run()
}
