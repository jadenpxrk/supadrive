package meta

import (
	"errors"
	"fmt"
	"path"
	"sort"
	"strings"
	"time"
)

type Object struct {
	Key     string
	Size    int64
	ModTime time.Time
}

type TreeEntry struct {
	Path    string
	Key     string
	Size    int64
	ModTime time.Time
}

type Entry struct {
	Name     string
	Path     string
	Key      string
	IsDir    bool
	Size     int64
	ModTime  time.Time
	Children map[string]*Entry
}

type Tree struct {
	Bucket string
	Prefix string
	root   *Entry
	nodes  map[string]*Entry
}

func NormalizePrefix(prefix string) string {
	prefix = strings.TrimSpace(prefix)
	prefix = strings.Trim(prefix, "/")
	return prefix
}

func KeyToPath(prefix, key string) (string, error) {
	prefix = NormalizePrefix(prefix)
	key = strings.TrimPrefix(key, "/")

	var rel string
	switch {
	case prefix == "":
		rel = key
	case key == prefix:
		rel = ""
	case strings.HasPrefix(key, prefix+"/"):
		rel = strings.TrimPrefix(key, prefix+"/")
	default:
		return "", fmt.Errorf("key %q is outside prefix %q", key, prefix)
	}

	rel = strings.TrimPrefix(rel, "/")
	rel = strings.TrimSuffix(rel, "/")
	if rel == "" {
		return "/", nil
	}

	parts := strings.Split(rel, "/")
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return "", fmt.Errorf("key %q contains unsupported path segment %q", key, part)
		}
	}

	return "/" + strings.Join(parts, "/"), nil
}

func NewTree(bucket, prefix string, objects []Object) (*Tree, error) {
	prefix = NormalizePrefix(prefix)
	root := &Entry{
		Name:     "",
		Path:     "/",
		IsDir:    true,
		Children: make(map[string]*Entry),
	}
	tree := &Tree{
		Bucket: bucket,
		Prefix: prefix,
		root:   root,
		nodes:  map[string]*Entry{"/": root},
	}

	for _, object := range objects {
		if err := tree.AddObject(object); err != nil {
			return nil, err
		}
	}

	return tree, nil
}

func NewTreeFromEntries(bucket string, entries []TreeEntry) (*Tree, error) {
	root := &Entry{
		Name:     "",
		Path:     "/",
		IsDir:    true,
		Children: make(map[string]*Entry),
	}
	tree := &Tree{
		Bucket: bucket,
		root:   root,
		nodes:  map[string]*Entry{"/": root},
	}

	for _, entry := range entries {
		if err := tree.AddEntry(entry); err != nil {
			return nil, err
		}
	}

	return tree, nil
}

func (t *Tree) AddObject(object Object) error {
	localPath, err := KeyToPath(t.Prefix, object.Key)
	if err != nil {
		return err
	}
	if localPath == "/" {
		return nil
	}

	isDirectoryMarker := strings.HasSuffix(object.Key, "/")
	parts := strings.Split(strings.Trim(localPath, "/"), "/")
	current := t.root

	for i, part := range parts {
		childPath := "/" + path.Join(parts[:i+1]...)
		isLeaf := i == len(parts)-1

		child, ok := current.Children[part]
		if !ok {
			child = &Entry{
				Name:     part,
				Path:     childPath,
				IsDir:    !isLeaf || isDirectoryMarker,
				Children: make(map[string]*Entry),
			}
			current.Children[part] = child
			t.nodes[childPath] = child
		}

		if !child.IsDir && !isLeaf {
			return fmt.Errorf("path conflict: %q is both file and directory", child.Path)
		}

		if isLeaf {
			if isDirectoryMarker {
				if !child.IsDir {
					return fmt.Errorf("path conflict: %q is both file and directory", child.Path)
				}
				child.ModTime = maxTime(child.ModTime, object.ModTime)
				t.touchAncestors(child.Path, object.ModTime)
				return nil
			}

			if child.IsDir && len(child.Children) > 0 {
				return fmt.Errorf("path conflict: %q is both directory and file", child.Path)
			}
			child.IsDir = false
			child.Key = object.Key
			child.Size = object.Size
			child.ModTime = object.ModTime
			child.Children = nil
			t.touchAncestors(child.Path, object.ModTime)
		}

		current = child
	}

	return nil
}

func (t *Tree) AddEntry(entry TreeEntry) error {
	localPath, err := CleanSupadrivePath(entry.Path)
	if err != nil {
		return err
	}
	if localPath == "/" {
		return nil
	}

	parts := strings.Split(strings.Trim(localPath, "/"), "/")
	current := t.root

	for i, part := range parts {
		childPath := "/" + path.Join(parts[:i+1]...)
		isLeaf := i == len(parts)-1

		child, ok := current.Children[part]
		if !ok {
			child = &Entry{
				Name:     part,
				Path:     childPath,
				IsDir:    !isLeaf,
				Children: make(map[string]*Entry),
			}
			current.Children[part] = child
			t.nodes[childPath] = child
		}

		if !child.IsDir && !isLeaf {
			return fmt.Errorf("path conflict: %q is both file and directory", child.Path)
		}

		if isLeaf {
			if child.IsDir && len(child.Children) > 0 {
				return fmt.Errorf("path conflict: %q is both directory and file", child.Path)
			}
			child.IsDir = false
			child.Key = entry.Key
			child.Size = entry.Size
			child.ModTime = entry.ModTime
			child.Children = nil
			t.touchAncestors(child.Path, entry.ModTime)
		}

		current = child
	}

	return nil
}

func (t *Tree) Lookup(p string) (*Entry, bool) {
	p = cleanMountPath(p)
	entry, ok := t.nodes[p]
	return entry, ok
}

func (t *Tree) ReadDir(p string) ([]*Entry, error) {
	entry, ok := t.Lookup(p)
	if !ok {
		return nil, errors.New("path not found")
	}
	if !entry.IsDir {
		return nil, errors.New("path is not a directory")
	}

	children := make([]*Entry, 0, len(entry.Children))
	for _, child := range entry.Children {
		children = append(children, child)
	}
	sort.Slice(children, func(i, j int) bool {
		return children[i].Name < children[j].Name
	})
	return children, nil
}

func (t *Tree) touchAncestors(entryPath string, modTime time.Time) {
	dir := path.Dir(entryPath)
	for {
		if entry, ok := t.nodes[dir]; ok && entry.IsDir {
			entry.ModTime = maxTime(entry.ModTime, modTime)
		}
		if dir == "/" {
			return
		}
		dir = path.Dir(dir)
	}
}

func cleanMountPath(p string) string {
	if p == "" {
		return "/"
	}
	p = path.Clean("/" + strings.TrimPrefix(p, "/"))
	if p == "." {
		return "/"
	}
	return p
}

func CleanSupadrivePath(p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", fmt.Errorf("path is required")
	}
	for _, part := range strings.Split(p, "/") {
		if part == "." || part == ".." {
			return "", fmt.Errorf("path %q contains unsupported path segment %q", p, part)
		}
	}
	p = cleanMountPath(p)
	if p == "/" {
		return p, nil
	}
	return p, nil
}

func maxTime(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}
