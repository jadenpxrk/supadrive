package tui

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"unicode/utf8"
)

func Run(ctx context.Context, stdin io.Reader, stdout io.Writer, m *Model) error {
	if f, ok := stdin.(*os.File); ok {
		restore, err := makeRaw(int(f.Fd()))
		if err != nil {
			return err
		}
		defer restore()
	}
	_, _ = io.WriteString(stdout, "\x1b[?1049h\x1b[?25l")
	defer func() { _, _ = io.WriteString(stdout, "\x1b[?25h\x1b[?1049l") }()
	m.Start(ctx)
	keys := make(chan []Key)
	readErr := make(chan error, 1)
	done := make(chan struct{})
	defer close(done)
	go func() {
		buf := make([]byte, 256)
		for {
			n, err := stdin.Read(buf)
			if n > 0 {
				select {
				case keys <- ParseKeys(buf[:n]):
				case <-done:
					return
				}
			}
			if err != nil {
				readErr <- err
				return
			}
		}
	}()
	for {
		_, _ = io.WriteString(stdout, "\x1b[H\x1b[2J"+strings.ReplaceAll(m.View(), "\n", "\r\n"))
		select {
		case <-ctx.Done():
			return nil
		case err := <-readErr:
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		case batch := <-keys:
			for _, k := range batch {
				m.Update(ctx, k)
				if m.Quit() {
					return nil
				}
			}
		}
	}
}

func ParseKeys(b []byte) []Key {
	var out []Key
	for len(b) > 0 {
		switch c := b[0]; {
		case c == 0x1b && len(b) >= 3 && (b[1] == '[' || b[1] == 'O'):
			switch b[2] {
			case 'A':
				out = append(out, Key{Code: KeyUp})
			case 'B':
				out = append(out, Key{Code: KeyDown})
			}
			b = b[3:]
			continue
		case c == 0x1b:
			out = append(out, Key{Code: KeyEsc})
		case c == 0x03:
			out = append(out, Key{Code: KeyCtrlC})
		case c == '\r' || c == '\n':
			out = append(out, Key{Code: KeyEnter})
		case c == 0x7f || c == 0x08:
			out = append(out, Key{Code: KeyBackspace})
		case c == '\t':
			out = append(out, Key{Code: KeyTab})
		case c < 0x20:
		default:
			r, size := utf8.DecodeRune(b)
			out = append(out, Key{Code: KeyRune, Rune: r})
			b = b[size:]
			continue
		}
		b = b[1:]
	}
	return out
}

func LaunchDetached(logPath string, args, env []string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	cmd := exec.Command(exe, args...)
	cmd.Env = append(os.Environ(), env...)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	detach(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
