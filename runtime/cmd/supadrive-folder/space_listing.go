package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"
	
	"supadrive/internal/syncworker"
)


func runListFiles(args []string) error {
	flags := flag.NewFlagSet("list-files", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	dataRoot := flags.String("data-root", defaultDataRoot(), "local FSKit app/container state root")
	if err := flags.Parse(args); err != nil {
		return err
	}
	state, err := readState(*dataRoot)
	if err != nil {
		state = buildState("unknown", defaultWorkspace, productMountPath(defaultSupportName), *dataRoot)
	}
	list, err := listSpaceFiles(state.NamespacePath, state.WriteManifestPath)
	if err != nil {
		return err
	}
	data, err := json.Marshal(list)
	if err != nil {
		return fmt.Errorf("encode space files: %w", err)
	}
	fmt.Printf("%s\n", data)
	return nil
}

func listSpaceFiles(namespacePath, writeManifestPath string) (spaceFileList, error) {
	list := spaceFileList{Files: []spaceFileListEntry{}}
	data, err := os.ReadFile(namespacePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return list, nil
		}
		return list, fmt.Errorf("read namespace: %w", err)
	}
	var namespace namespaceConfig
	if err := json.Unmarshal(data, &namespace); err != nil {
		return list, fmt.Errorf("decode namespace: %w", err)
	}
	manifest := loadWriteManifest(writeManifestPath)
	deleted := pendingDeletedPathsFrom(manifest)
	seen := map[string]int{}
	for _, file := range namespace.Files {
		path := normalizeSupadrivePath(file.Path)
		if path == "" || syncworker.IsLocalVolumeMetaPath(path) || pathIsPendingDeleted(path, deleted) {
			continue
		}
		size := file.LogicalSizeBytes
		if size <= 0 {
			for _, chunk := range file.Chunks {
				if chunk.Length > 0 {
					size += chunk.Length
				}
			}
		}
		seen[path] = len(list.Files)
		list.Files = append(list.Files, spaceFileListEntry{
			Path:             path,
			LogicalSizeBytes: size,
			Type:             strings.TrimSpace(file.Type),
		})
	}
	for _, pending := range pendingWrittenFilesFrom(manifest, deleted) {
		if index, ok := seen[pending.Path]; ok {
			if pending.LogicalSizeBytes > list.Files[index].LogicalSizeBytes {
				list.Files[index].LogicalSizeBytes = pending.LogicalSizeBytes
			}
			continue
		}
		seen[pending.Path] = len(list.Files)
		list.Files = append(list.Files, pending)
	}
	sort.Slice(list.Files, func(i, j int) bool {
		return strings.ToLower(list.Files[i].Path) < strings.ToLower(list.Files[j].Path)
	})
	return list, nil
}

func loadWriteManifest(path string) writeManifestStatus {
	var manifest writeManifestStatus
	if strings.TrimSpace(path) == "" {
		return manifest
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return manifest
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return manifest
	}
	return manifest
}

func pendingWrittenFilesFrom(manifest writeManifestStatus, deleted map[string]struct{}) []spaceFileListEntry {
	var files []spaceFileListEntry
	for _, file := range manifest.Files {
		if strings.EqualFold(strings.TrimSpace(file.Operation), "delete") {
			continue
		}
		path := normalizeSupadrivePath(file.Path)
		if path == "" || syncworker.IsLocalVolumeMetaPath(path) || pathIsPendingDeleted(path, deleted) {
			continue
		}
		files = append(files, spaceFileListEntry{
			Path:             path,
			LogicalSizeBytes: file.LogicalSizeBytes,
			Type:             strings.TrimSpace(file.Type),
		})
	}
	return files
}

func pendingDeletedPathsFrom(manifest writeManifestStatus) map[string]struct{} {
	deleted := map[string]struct{}{}
	for _, file := range manifest.Files {
		if !strings.EqualFold(strings.TrimSpace(file.Operation), "delete") {
			continue
		}
		path := normalizeSupadrivePath(file.Path)
		if path != "" {
			deleted[path] = struct{}{}
		}
	}
	return deleted
}

func pathIsPendingDeleted(path string, deleted map[string]struct{}) bool {
	if _, ok := deleted[path]; ok {
		return true
	}
	for candidate := range deleted {
		if strings.HasPrefix(path, candidate+"/") {
			return true
		}
	}
	return false
}

func pendingWriteStatus(writeManifestPath, namespacePath string) pendingWriteSummary {
	var summary pendingWriteSummary
	data, err := os.ReadFile(writeManifestPath)
	if err != nil {
		return summary
	}
	var manifest writeManifestStatus
	if err := json.Unmarshal(data, &manifest); err != nil {
		return summary
	}
	uploadedByPath := namespaceUploadedBytes(namespacePath)
	for _, file := range manifest.Files {
		normalizedPath := normalizeSupadrivePath(file.Path)
		if file.LogicalSizeBytes > 0 {
			summary.LogicalBytes += file.LogicalSizeBytes
		}
		if uploaded := uploadedByPath[normalizedPath]; uploaded > 0 {
			summary.UploadedBytes += uploaded
		}
		summary.Count++
	}
	return summary
}

func namespaceUploadedBytes(namespacePath string) map[string]int64 {
	result := map[string]int64{}
	data, err := os.ReadFile(namespacePath)
	if err != nil {
		return result
	}
	var namespace namespaceConfig
	if err := json.Unmarshal(data, &namespace); err != nil {
		return result
	}
	for _, file := range namespace.Files {
		var uploaded int64
		for _, chunk := range file.Chunks {
			if chunk.Status == "" || chunk.Status == "available" {
				if chunk.Length > 0 {
					uploaded += chunk.Length
				}
			}
		}
		path := normalizeSupadrivePath(file.Path)
		if path != "" && uploaded > result[path] {
			result[path] = uploaded
		}
	}
	return result
}

func normalizeSupadrivePath(path string) string {
	trimmed := strings.TrimSpace(path)
	parts := strings.FieldsFunc(trimmed, func(r rune) bool { return r == '/' })
	if len(parts) == 0 {
		return ""
	}
	return "/" + strings.Join(parts, "/")
}
