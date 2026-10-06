//go:build darwin

package main

import (
	"context"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func watchWriteManifest(ctx context.Context, path string) (<-chan struct{}, error) {
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return nil, err
	}
	directoryFD, err := unix.Open(directory, unix.O_EVTONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	kqueueFD, err := unix.Kqueue()
	if err != nil {
		_ = unix.Close(directoryFD)
		return nil, err
	}
	event := unix.Kevent_t{
		Ident:  uint64(directoryFD),
		Filter: unix.EVFILT_VNODE,
		Flags:  unix.EV_ADD | unix.EV_CLEAR,
		Fflags: unix.NOTE_WRITE | unix.NOTE_RENAME | unix.NOTE_DELETE,
	}
	if _, err := unix.Kevent(kqueueFD, []unix.Kevent_t{event}, nil, nil); err != nil {
		_ = unix.Close(kqueueFD)
		_ = unix.Close(directoryFD)
		return nil, err
	}

	wake := make(chan struct{}, 1)
	go func() {
		defer unix.Close(kqueueFD)
		defer unix.Close(directoryFD)
		events := make([]unix.Kevent_t, 1)
		for ctx.Err() == nil {
			count, err := unix.Kevent(kqueueFD, nil, events, &unix.Timespec{Sec: 1})
			if err != nil {
				continue
			}
			if count == 0 {
				continue
			}
			select {
			case wake <- struct{}{}:
			default:
			}
		}
	}()
	return wake, nil
}
