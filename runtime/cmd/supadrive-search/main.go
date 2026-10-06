package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"supadrive/internal/meta"
)

type indexedFile struct {
	Name         string   `json:"name"`
	Path         string   `json:"path"`
	Extension    string   `json:"extension"`
	Type         string   `json:"type"`
	LogicalSize  int64    `json:"logicalSize"`
	ModifiedTime string   `json:"modifiedTime"`
	Workspace    string   `json:"workspace"`
	Source       string   `json:"source"`
	Tags         []string `json:"tags,omitempty"`
}

type namespaceConfig struct {
	SchemaVersion int             `json:"schemaVersion"`
	Workspace     string          `json:"workspace"`
	Files         []namespaceFile `json:"files"`
}

type namespaceFile struct {
	Path             string   `json:"path"`
	LogicalSizeBytes int64    `json:"logicalSizeBytes"`
	ModifiedTime     string   `json:"modifiedTime"`
	Workspace        string   `json:"workspace"`
	Source           string   `json:"source"`
	Type             string   `json:"type"`
	Bucket           string   `json:"bucket"`
	Region           string   `json:"region"`
	Key              string   `json:"key"`
	Tags             []string `json:"tags,omitempty"`
}

func main() {
	indexPath := flag.String("index", "", "path to local Supadrive metadata index JSON")
	mountPath := flag.String("mount", "", "mounted Supadrive filesystem root")
	flag.Parse()

	if *indexPath == "" || *mountPath == "" || flag.NArg() != 1 {
		fmt.Fprintf(os.Stderr, "usage: %s --index INDEX.json --mount /path/to/supadrive query\n", commandName())
		os.Exit(2)
	}

	entries, err := loadIndex(*indexPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "load index: %v\n", err)
		os.Exit(1)
	}

	query := strings.ToLower(flag.Arg(0))
	for _, entry := range entries {
		if !matches(entry, query) {
			continue
		}
		resultPath := filepath.Join(*mountPath, strings.TrimPrefix(entry.Path, "/"))
		fmt.Printf("name=%s\n", entry.Name)
		fmt.Printf("path=%s\n", entry.Path)
		fmt.Printf("type=%s\n", entry.Type)
		fmt.Printf("extension=%s\n", entry.Extension)
		fmt.Printf("logicalSize=%d\n", entry.LogicalSize)
		fmt.Printf("modifiedTime=%s\n", entry.ModifiedTime)
		fmt.Printf("workspace=%s\n", entry.Workspace)
		fmt.Printf("source=%s\n", entry.Source)
		fmt.Printf("openPath=%s\n", resultPath)
		return
	}

	fmt.Println("no results")
}

func commandName() string {
	name := filepath.Base(os.Args[0])
	if name == "" || name == "." {
		return "supadrive-search"
	}
	return name
}

func loadIndex(path string) ([]indexedFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	var namespace namespaceConfig
	if err := json.Unmarshal(data, &namespace); err == nil && len(namespace.Files) > 0 {
		entries := make([]indexedFile, 0, len(namespace.Files))
		for _, file := range namespace.Files {
			filePath, err := meta.CleanSupadrivePath(file.Path)
			if err != nil {
				return nil, fmt.Errorf("invalid namespace path %q: %w", file.Path, err)
			}
			name := filepath.Base(filePath)
			extension := strings.TrimPrefix(filepath.Ext(name), ".")
			workspace := file.Workspace
			if workspace == "" {
				workspace = namespace.Workspace
			}
			source := file.Source
			if source == "" {
				source = file.Bucket
			}
			if source == "" {
				source = file.Region
			}
			entries = append(entries, indexedFile{
				Name:         name,
				Path:         filePath,
				Extension:    extension,
				Type:         file.Type,
				LogicalSize:  file.LogicalSizeBytes,
				ModifiedTime: file.ModifiedTime,
				Workspace:    workspace,
				Source:       source,
				Tags:         file.Tags,
			})
		}
		return entries, nil
	}

	var entries []indexedFile
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, err
	}
	for index := range entries {
		entryPath, err := meta.CleanSupadrivePath(entries[index].Path)
		if err != nil {
			return nil, fmt.Errorf("invalid index path %q: %w", entries[index].Path, err)
		}
		entries[index].Path = entryPath
		if entries[index].Name == "" {
			entries[index].Name = filepath.Base(entryPath)
		}
	}
	return entries, nil
}

func matches(entry indexedFile, query string) bool {
	fields := []string{
		entry.Name,
		entry.Path,
		entry.Extension,
		entry.Type,
		strconv.FormatInt(entry.LogicalSize, 10),
		entry.Workspace,
		entry.Source,
	}
	if parsed, err := time.Parse(time.RFC3339, entry.ModifiedTime); err == nil {
		fields = append(fields, parsed.Format("2006-01-02"))
	}
	fields = append(fields, entry.Tags...)

	for _, field := range fields {
		if strings.Contains(strings.ToLower(field), query) {
			return true
		}
	}
	return false
}
