//go:build linux && !supadrive_cgofuse

package main

import (
	"context"

	"supadrive/internal/linuxfuse"
	"supadrive/internal/posixfs"
)

func platformMount(ctx context.Context, e *posixfs.Engine, mountpoint string, o mountOptions) (mountedFS, error) {
	return linuxfuse.Mount(ctx, e, mountpoint, linuxfuse.MountOptions{ReadOnly: o.ReadOnly, AllowOther: o.AllowOther, Debug: o.Debug})
}

func platformUnmount(mountpoint string) error {
	return linuxfuse.Unmount(mountpoint)
}
