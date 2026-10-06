package syncworker

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
)

// The filesystem extension uses the same persistent lock file. Hold it only
// while reading and replacing the queue, never while uploading file contents.
func updateWriteManifest(path string, update func(*WriteManifest)) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := lockFileExclusive(lock); err != nil {
		return fmt.Errorf("lock write manifest: %w", err)
	}
	manifest, err := ReadWriteManifest(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	manifest.SchemaVersion = 1
	update(&manifest)
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode write manifest: %w", err)
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), ".write-manifest-*")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	defer temporary.Close()
	if _, err := temporary.Write(append(data, '\n')); err != nil {
		return err
	}
	if err := temporary.Sync(); err != nil {
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	return os.Rename(temporary.Name(), path)
}

// Only change entries still identical to the snapshot being acknowledged.
// New files and edits made while an upload was running remain queued.
func reconcileWriteManifest(path string, previous, replacements []WrittenFile) (bool, error) {
	matched := 0
	err := updateWriteManifest(path, func(manifest *WriteManifest) {
		used := make([]bool, len(previous))
		remaining := make([]WrittenFile, 0, len(manifest.Files))
		for _, current := range manifest.Files {
			index := -1
			for i, old := range previous {
				if !used[i] && reflect.DeepEqual(old, current) {
					index = i
					break
				}
			}
			if index < 0 {
				remaining = append(remaining, current)
				continue
			}
			used[index] = true
			matched++
			if len(previous) == 1 && len(replacements) == 1 {
				remaining = append(remaining, replacements[0])
			} else {
				for _, replacement := range replacements {
					if reflect.DeepEqual(replacement, current) {
						remaining = append(remaining, replacement)
						break
					}
				}
			}
		}
		manifest.Files = remaining
	})
	return matched == len(previous), err
}
