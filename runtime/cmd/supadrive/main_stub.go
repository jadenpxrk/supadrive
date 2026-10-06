//go:build !supadrive_cgofuse

package main

import (
	"fmt"
	"os"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "supadrive: %v\n", err)
		os.Exit(1)
	}
}

func run(_ []string) error {
	return fmt.Errorf("cgofuse adapter is dev-only; build with -tags supadrive_cgofuse to use supadrive mount")
}
