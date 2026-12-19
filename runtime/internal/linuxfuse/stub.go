//go:build !linux

package linuxfuse

import (
	"context"
	"fmt"

	"supadrive/internal/posixfs"
)

const unsupportedMessage = "Linux FUSE mount requires Linux; on macOS use SupadriveFolder"

type MountOptions struct {
	ReadOnly   bool
	AllowOther bool
	Debug      bool
	FsName     string
}

type MountedFS struct{}

func (m *MountedFS) Wait() {}

func (m *MountedFS) Unmount() error {
	return fmt.Errorf("%s", unsupportedMessage)
}

func Mount(_ context.Context, _ *posixfs.Engine, _ string, _ MountOptions) (*MountedFS, error) {
	return nil, fmt.Errorf("%s", unsupportedMessage)
}

func Unmount(_ string) error {
	return fmt.Errorf("%s", unsupportedMessage)
}
