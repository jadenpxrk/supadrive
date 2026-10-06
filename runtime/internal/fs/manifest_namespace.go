package fs

import (
	"fmt"
	"time"

	"supadrive/internal/meta"
	"supadrive/internal/syncworker"
)

func TreeFromManifest(manifest syncworker.RemoteManifest) (*meta.Tree, map[string]syncworker.ManifestFile, error) {
	entries := make([]meta.TreeEntry, 0, len(manifest.Files))
	files := make(map[string]syncworker.ManifestFile, len(manifest.Files))

	for _, file := range manifest.Files {
		if syncworker.IsAppleDoublePath(file.Path) {
			continue
		}
		pathKey, err := meta.CleanSupadrivePath(file.Path)
		if err != nil {
			return nil, nil, err
		}
		modTime, err := parseManifestTime(file.ModifiedTime)
		if err != nil {
			return nil, nil, fmt.Errorf("parse modified time for %q: %w", file.Path, err)
		}
		entry := meta.TreeEntry{
			Path:    pathKey,
			Key:     file.Key,
			Size:    file.LogicalSizeBytes,
			ModTime: modTime,
		}
		entries = append(entries, entry)
		file.Path = pathKey
		files[pathKey] = file
	}

	tree, err := meta.NewTreeFromEntries("", entries)
	if err != nil {
		return nil, nil, err
	}
	return tree, files, nil
}

func parseManifestTime(value string) (time.Time, error) {
	if value == "" {
		return time.Time{}, nil
	}
	if parsed, err := time.Parse(time.RFC3339Nano, value); err == nil {
		return parsed, nil
	}
	return time.Parse(time.RFC3339, value)
}
