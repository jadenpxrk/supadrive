//go:build darwin && !supadrive_cgofuse

package main

import (
	"context"

	"supadrive/internal/posixfs"
	"supadrive/internal/smb2"
)

func platformMount(ctx context.Context, e *posixfs.Engine, mountpoint string, o mountOptions) (mountedFS, error) {
	return smb2.Mount(ctx, e, mountpoint, smb2.MountOptions{ReadOnly: o.ReadOnly})
}

func platformUnmount(mountpoint string) error {
	return smb2.Unmount(mountpoint)
}
