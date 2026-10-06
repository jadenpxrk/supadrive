package fs

import (
	"fmt"
	"sync"

	"supadrive/internal/meta"
	"supadrive/internal/syncworker"
)

type PathResolver struct {
	mu    sync.RWMutex
	tree  *meta.Tree
	files map[string]syncworker.ManifestFile
}

func NewPathResolver(tree *meta.Tree) *PathResolver {
	return &PathResolver{tree: tree}
}

func NewManifestPathResolver(tree *meta.Tree, files map[string]syncworker.ManifestFile) *PathResolver {
	return &PathResolver{tree: tree, files: files}
}

func (r *PathResolver) Update(tree *meta.Tree, files map[string]syncworker.ManifestFile) {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.tree = tree
	r.files = files
}

func (r *PathResolver) Entry(path string) (*meta.Entry, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	return r.tree.Lookup(path)
}

func (r *PathResolver) ReadDir(path string) ([]*meta.Entry, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	return r.tree.ReadDir(path)
}

func (r *PathResolver) FileKey(path string) (string, *meta.Entry, error) {
	entry, ok := r.Entry(path)
	if !ok {
		return "", nil, fmt.Errorf("path not found: %s", path)
	}
	if entry.IsDir {
		return "", nil, fmt.Errorf("path is a directory: %s", path)
	}
	return entry.Key, entry, nil
}

func (r *PathResolver) FileRecord(path string) (syncworker.ManifestFile, *meta.Entry, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	entry, ok := r.tree.Lookup(path)
	if !ok {
		return syncworker.ManifestFile{}, nil, fmt.Errorf("path not found: %s", path)
	}
	if entry.IsDir {
		return syncworker.ManifestFile{}, nil, fmt.Errorf("path is a directory: %s", path)
	}

	if r.files != nil {
		key, err := meta.CleanSupadrivePath(path)
		if err != nil {
			return syncworker.ManifestFile{}, nil, err
		}
		if file, ok := r.files[key]; ok {
			return file, entry, nil
		}
	}

	return syncworker.ManifestFile{
		Path:             entry.Path,
		LogicalSizeBytes: entry.Size,
		Key:              entry.Key,
	}, entry, nil
}
