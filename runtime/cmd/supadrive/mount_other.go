//go:build !linux && !darwin && !supadrive_cgofuse

package main

import (
	"context"
	"errors"

	"supadrive/internal/posixfs"
)

var errMountUnsupported = errors.New("supadrive mount is supported on Linux and macOS only")

func platformMount(context.Context, *posixfs.Engine, string, mountOptions) (mountedFS, error) {
	return nil, errMountUnsupported
}

func platformUnmount(string) error {
	return errMountUnsupported
}
