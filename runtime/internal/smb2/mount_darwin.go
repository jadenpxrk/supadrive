//go:build darwin

package smb2

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"supadrive/internal/posixfs"
)

type MountOptions struct {
	ReadOnly bool
}

type MountedFS struct {
	mountpoint string
	server     *Server
	done       chan struct{}
	once       sync.Once
	mu         sync.Mutex
	err        error
}

func Mount(ctx context.Context, engine *posixfs.Engine, mountpoint string, opts MountOptions) (*MountedFS, error) {
	abs, err := filepath.Abs(mountpoint)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, err
	}
	user, password, err := NewCredentials()
	if err != nil {
		return nil, err
	}
	srv, err := NewServer(Options{Engine: engine, User: user, Password: password})
	if err != nil {
		return nil, err
	}
	if err := srv.Listen("127.0.0.1:0"); err != nil {
		return nil, err
	}
	args := []string{"-N", "-o", "nobrowse"}
	if opts.ReadOnly || engine.ReadOnly() {
		args = append(args, "-o", "rdonly")
	}
	url := fmt.Sprintf("//%s:%s@127.0.0.1:%d/%s", user, password, srv.Addr().Port, DefaultShare)
	cmd := exec.CommandContext(ctx, "mount_smbfs", append(args, url, abs)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		_ = srv.Close()
		msg := strings.ReplaceAll(strings.TrimSpace(string(out)), password, "***")
		return nil, fmt.Errorf("mount_smbfs %s: %v: %s", abs, err, msg)
	}
	m := &MountedFS{mountpoint: abs, server: srv, done: make(chan struct{})}
	go m.watch()
	return m, nil
}

func (m *MountedFS) watch() {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-m.done:
			return
		case <-m.server.Done():
			m.finish(nil)
			return
		case <-t.C:
			if !isMountpoint(m.mountpoint) {
				_ = m.server.Close()
				m.finish(nil)
				return
			}
		}
	}
}

func (m *MountedFS) finish(err error) {
	m.once.Do(func() {
		m.mu.Lock()
		m.err = err
		m.mu.Unlock()
		close(m.done)
	})
}

func (m *MountedFS) Wait() {
	<-m.done
}

func (m *MountedFS) Unmount() error {
	select {
	case <-m.done:
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.err
	default:
	}
	err := Unmount(m.mountpoint)
	if err != nil {
		err = run("diskutil", "unmount", "force", m.mountpoint)
	}
	_ = m.server.Close()
	m.finish(err)
	return err
}

func Unmount(mountpoint string) error {
	if err := run("umount", mountpoint); err == nil {
		return nil
	}
	return run("diskutil", "unmount", mountpoint)
}

func run(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func isMountpoint(p string) bool {
	var self, parent syscall.Stat_t
	if syscall.Stat(p, &self) != nil || syscall.Stat(filepath.Dir(p), &parent) != nil {
		return false
	}
	return self.Dev != parent.Dev
}
