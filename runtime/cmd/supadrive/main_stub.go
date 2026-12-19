//go:build !supadrive_cgofuse

package main

import (
	"fmt"
	"os"
)

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr, defaultDeps()); err != nil {
		fmt.Fprintf(os.Stderr, "supadrive: %v\n", err)
		os.Exit(1)
	}
}
