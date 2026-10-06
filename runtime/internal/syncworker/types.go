package syncworker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var ErrObjectNotFound = errors.New("object not found")

type ObjectHead struct {
	ETag string
}

type ObjectStore interface {
	HeadObject(ctx context.Context, bucket, key string) (ObjectHead, error)
	GetObject(ctx context.Context, bucket, key string) ([]byte, error)
	PutObject(ctx context.Context, bucket, key, contentType string, data []byte) error
}

type Namespace struct {
	SchemaVersion int                 `json:"schemaVersion"`
	Workspace     string              `json:"workspace"`
	DeviceID      string              `json:"deviceID,omitempty"`
	CacheRoot     string              `json:"cacheRoot,omitempty"`
	Revision      int64               `json:"revision,omitempty"`
	Directories   []ManifestDirectory `json:"directories,omitempty"`
	Files         []File              `json:"files"`
}

type File struct {
	FileID           string   `json:"fileID,omitempty"`
	Version          int64    `json:"version,omitempty"`
	Path             string   `json:"path"`
	LogicalSizeBytes int64    `json:"logicalSizeBytes"`
	ModifiedTime     string   `json:"modifiedTime"`
	Workspace        string   `json:"workspace"`
	Source           string   `json:"source"`
	Type             string   `json:"type"`
	BackendType      string   `json:"backendType"`
	URL              string   `json:"url"`
	URLExpiresAt     string   `json:"urlExpiresAt,omitempty"`
	Bucket           string   `json:"bucket"`
	Region           string   `json:"region"`
	Key              string   `json:"key"`
	Endpoint         string   `json:"endpoint,omitempty"`
	Tags             []string `json:"tags,omitempty"`
	UploadStatus     string   `json:"uploadStatus,omitempty"`
	ChunkSizeBytes   int64    `json:"chunkSizeBytes,omitempty"`
	Chunks           []Chunk  `json:"chunks,omitempty"`
}

type RemoteManifest struct {
	SchemaVersion int                 `json:"schemaVersion"`
	Workspace     string              `json:"workspace"`
	Publisher     string              `json:"publisherDeviceID"`
	PublishedAt   string              `json:"publishedAt"`
	Revision      int64               `json:"revision,omitempty"`
	Directories   []ManifestDirectory `json:"directories,omitempty"`
	Files         []ManifestFile      `json:"files"`
}

type ManifestFile struct {
	FileID           string   `json:"fileID"`
	Version          int64    `json:"version,omitempty"`
	Path             string   `json:"path"`
	LogicalSizeBytes int64    `json:"logicalSizeBytes"`
	ModifiedTime     string   `json:"modifiedTime"`
	Workspace        string   `json:"workspace"`
	Source           string   `json:"source"`
	Type             string   `json:"type"`
	Bucket           string   `json:"bucket"`
	Region           string   `json:"region"`
	Key              string   `json:"key"`
	Endpoint         string   `json:"endpoint,omitempty"`
	Tags             []string `json:"tags,omitempty"`
	UploadStatus     string   `json:"uploadStatus,omitempty"`
	ChunkSizeBytes   int64    `json:"chunkSizeBytes,omitempty"`
	Chunks           []Chunk  `json:"chunks,omitempty"`
}

type ManifestDirectory struct {
	ItemID       string `json:"itemID"`
	Version      int64  `json:"version,omitempty"`
	Path         string `json:"path"`
	ModifiedTime string `json:"modifiedTime,omitempty"`
}

type Chunk struct {
	Index        int    `json:"index"`
	Offset       int64  `json:"offset"`
	Length       int64  `json:"length"`
	Bucket       string `json:"bucket"`
	Region       string `json:"region"`
	Key          string `json:"key"`
	Endpoint     string `json:"endpoint,omitempty"`
	URL          string `json:"url,omitempty"`
	URLExpiresAt string `json:"urlExpiresAt,omitempty"`
	Status       string `json:"status"`
	UploadedAt   string `json:"uploadedAt,omitempty"`
}

type PriorityManifest struct {
	SchemaVersion int               `json:"schemaVersion"`
	Publisher     string            `json:"publisherDeviceID"`
	PublishedAt   string            `json:"publishedAt"`
	Requests      []PriorityRequest `json:"requests"`
}

type PriorityRequest struct {
	SchemaVersion      int                      `json:"schemaVersion,omitempty"`
	RequestID          string                   `json:"requestID"`
	FileID             string                   `json:"fileID"`
	Path               string                   `json:"path"`
	RequestedOffset    int64                    `json:"requestedOffset"`
	RequestedLength    int64                    `json:"requestedLength"`
	Chunks             []PriorityRequestedChunk `json:"chunks"`
	RequestingDeviceID string                   `json:"requestingDeviceID"`
	CreatedAt          string                   `json:"createdAt"`
}

type PriorityRequestedChunk struct {
	Index  int    `json:"index"`
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
	Key    string `json:"key"`
}

type WriteManifest struct {
	SchemaVersion int           `json:"schemaVersion"`
	Files         []WrittenFile `json:"files"`
}

type WriteOperation string

const (
	WriteOperationCreate  WriteOperation = "create"
	WriteOperationReplace WriteOperation = "replace"
	WriteOperationDelete  WriteOperation = "delete"
)

type WrittenFile struct {
	Operation         WriteOperation `json:"operation,omitempty"`
	ItemID            string         `json:"itemID,omitempty"`
	ParentItemID      *string        `json:"parentItemID,omitempty"`
	BaseRevision      int64          `json:"baseRevision,omitempty"`
	BaseVersion       int64          `json:"baseVersion,omitempty"`
	IdempotencyKey    string         `json:"idempotencyKey,omitempty"`
	Path              string         `json:"path"`
	StagedPath        string         `json:"stagedPath"`
	LogicalSizeBytes  int64          `json:"logicalSizeBytes"`
	ModifiedTime      string         `json:"modifiedTime"`
	Workspace         string         `json:"workspace"`
	Type              string         `json:"type"`
	DirtyRanges       *[]DirtyRange  `json:"dirtyRanges,omitempty"`
	ReuseChunkIndexes []int          `json:"reuseChunkIndexes,omitempty"`
	SparseReady       bool           `json:"sparseReady,omitempty"`
	SnapshotPath      string         `json:"snapshotPath,omitempty"`
}

type DirtyRange struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

type AutoWritePublishSummary struct {
	FilesPublished  int
	SidecarsSkipped int
	ObjectPut       int
	ControlPut      int
	UploadedBytes   int64
	PublishedPaths  []string
	Complete        bool
}

func ReadNamespace(path string) (Namespace, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Namespace{}, fmt.Errorf("read namespace: %w", err)
	}
	var namespace Namespace
	if err := json.Unmarshal(data, &namespace); err != nil {
		return Namespace{}, fmt.Errorf("decode namespace: %w", err)
	}
	return namespace, nil
}

func WriteNamespace(outPath string, namespace Namespace) error {
	data, err := json.MarshalIndent(namespace, "", "  ")
	if err != nil {
		return fmt.Errorf("encode namespace: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(outPath), 0o700); err != nil {
		return fmt.Errorf("create namespace directory: %w", err)
	}
	tempPath := outPath + ".tmp"
	if err := os.WriteFile(tempPath, data, 0o600); err != nil {
		return fmt.Errorf("write namespace: %w", err)
	}
	if err := os.Rename(tempPath, outPath); err != nil {
		return fmt.Errorf("replace namespace: %w", err)
	}
	return nil
}

func ReadWriteManifest(path string) (WriteManifest, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return WriteManifest{}, fmt.Errorf("read write manifest: %w", err)
	}
	var manifest WriteManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		return WriteManifest{}, fmt.Errorf("decode write manifest: %w", err)
	}
	return manifest, nil
}

func RewriteWriteManifest(path string, files []WrittenFile) error {
	return updateWriteManifest(path, func(manifest *WriteManifest) {
		manifest.Files = files
	})
}

func ArchivePublishedWrites(writeManifestPath string, files []WrittenFile) error {
	if len(files) == 0 {
		return nil
	}
	archive := WriteManifest{
		SchemaVersion: 1,
		Files:         files,
	}
	data, err := json.MarshalIndent(archive, "", "  ")
	if err != nil {
		return fmt.Errorf("encode published write archive: %w", err)
	}
	data = append(data, '\n')
	archiveDir := filepath.Join(filepath.Dir(writeManifestPath), "PublishedWrites")
	if err := os.MkdirAll(archiveDir, 0o700); err != nil {
		return fmt.Errorf("create published write archive directory: %w", err)
	}
	archivePath := filepath.Join(archiveDir, time.Now().UTC().Format("20060102T150405.000000000Z")+".json")
	if err := os.WriteFile(archivePath, data, 0o600); err != nil {
		return fmt.Errorf("write published write archive: %w", err)
	}
	return nil
}

func WriteEmptyNamespaceIfMissing(path, deviceID, cacheRoot string) error {
	if data, err := os.ReadFile(path); err == nil {
		var existing Namespace
		if json.Unmarshal(data, &existing) == nil && existing.DeviceID == deviceID {
			return nil
		}
	}
	namespace := Namespace{
		SchemaVersion: 1,
		Workspace:     "supadrive-workspace",
		DeviceID:      deviceID,
		CacheRoot:     cacheRoot,
		Files:         []File{},
	}
	return WriteNamespace(path, namespace)
}

func ManifestFromNamespace(namespace Namespace, deviceID string) RemoteManifest {
	manifest := RemoteManifest{
		SchemaVersion: 1,
		Workspace:     namespace.Workspace,
		Publisher:     deviceID,
		PublishedAt:   time.Now().UTC().Format(time.RFC3339Nano),
		Revision:      namespace.Revision,
		Directories:   append([]ManifestDirectory(nil), namespace.Directories...),
		Files:         make([]ManifestFile, 0, len(namespace.Files)),
	}
	for _, file := range namespace.Files {
		if IsAppleDoublePath(file.Path) {
			continue
		}
		chunks := append([]Chunk(nil), file.Chunks...)
		for i := range chunks {
			chunks[i].URL = ""
		}
		manifest.Files = append(manifest.Files, ManifestFile{
			FileID:           FirstNonEmpty(file.FileID, StableFileID(file.Path)),
			Version:          file.Version,
			Path:             file.Path,
			LogicalSizeBytes: file.LogicalSizeBytes,
			ModifiedTime:     file.ModifiedTime,
			Workspace:        FirstNonEmpty(file.Workspace, namespace.Workspace),
			Source:           file.Source,
			Type:             file.Type,
			Bucket:           file.Bucket,
			Region:           file.Region,
			Key:              file.Key,
			Endpoint:         file.Endpoint,
			Tags:             file.Tags,
			UploadStatus:     file.UploadStatus,
			ChunkSizeBytes:   file.ChunkSizeBytes,
			Chunks:           chunks,
		})
	}
	return manifest
}

func PutControlManifest(ctx context.Context, store ObjectStore, bucket, controlKey string, namespace Namespace, deviceID string) error {
	manifest := ManifestFromNamespace(namespace, deviceID)
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("encode remote manifest: %w", err)
	}
	data = append(data, '\n')
	if err := store.PutObject(ctx, bucket, controlKey, "application/vnd.supadrive.namespace+json", data); err != nil {
		return fmt.Errorf("put control manifest: %w", err)
	}
	return nil
}

func RemoveNamespacePath(namespace *Namespace, path string) {
	key := SupadriveManifestPathKey(path)
	files := make([]File, 0, len(namespace.Files))
	for _, file := range namespace.Files {
		if SupadriveManifestPathKey(file.Path) != key {
			files = append(files, file)
		}
	}
	namespace.Files = files
	directories := make([]ManifestDirectory, 0, len(namespace.Directories))
	for _, directory := range namespace.Directories {
		if SupadriveManifestPathKey(directory.Path) != key {
			directories = append(directories, directory)
		}
	}
	namespace.Directories = directories
}

func NamespaceDirectoryByPath(namespace Namespace, path string) (ManifestDirectory, bool) {
	key := SupadriveManifestPathKey(path)
	for _, directory := range namespace.Directories {
		if SupadriveManifestPathKey(directory.Path) == key {
			return directory, true
		}
	}
	return ManifestDirectory{}, false
}

func UpsertNamespaceFile(namespace *Namespace, file File) {
	for i := range namespace.Files {
		if namespace.Files[i].Path == file.Path {
			namespace.Files[i] = file
			return
		}
	}
	namespace.Files = append(namespace.Files, file)
}

func NamespaceFileByPath(namespace Namespace, path string) (File, bool) {
	key := SupadriveManifestPathKey(path)
	for _, file := range namespace.Files {
		if SupadriveManifestPathKey(file.Path) == key {
			return file, true
		}
	}
	return File{}, false
}

func FirstProgressiveWrittenFile(files []WrittenFile) (WrittenFile, int, bool) {
	var skipped int
	for _, file := range files {
		if IsAppleDoublePath(file.Path) {
			skipped++
			continue
		}
		return file, skipped, true
	}
	return WrittenFile{}, skipped, false
}

func CountUploadedBelow(uploaded map[int]bool, limit int) int {
	count := 0
	for index := range uploaded {
		if index >= 0 && index < limit {
			count++
		}
	}
	return count
}

func NextSequentialUploadIndex(chunkCount int, uploaded map[int]bool) int {
	for index := 0; index < chunkCount; index++ {
		if !uploaded[index] {
			return index
		}
	}
	return -1
}

func StagedWriteObjectBase(prefix, deviceID string, written WrittenFile) string {
	name := filepath.Base(written.Path)
	if name == "." || name == string(filepath.Separator) || strings.TrimSpace(name) == "" {
		name = StableFileID(written.Path)
	}
	return PathJoinS3(prefix, deviceID, StableFileID(written.Path), name)
}

func SupadriveManifestPathKey(path string) string {
	return "/" + strings.Trim(strings.TrimSpace(path), "/")
}

func IsAppleDoublePath(path string) bool {
	return strings.HasPrefix(filepath.Base(path), "._")
}

func IsVolumeIconPath(path string) bool {
	return filepath.Base(path) == ".VolumeIcon.icns"
}

func IsFinderDesktopServicesPath(path string) bool {
	switch filepath.Base(path) {
	case ".DS_Store", ".localized", "Icon\r":
		return true
	default:
		return false
	}
}

func IsLocalVolumeMetaPath(path string) bool {
	return IsAppleDoublePath(path) || IsVolumeIconPath(path) || IsFinderDesktopServicesPath(path)
}

func TagsForWrittenFile(path, contentType string) []string {
	tags := []string{"supadrive-upload"}
	if strings.HasPrefix(contentType, "video/") {
		tags = append(tags, "media")
	}
	if ext := strings.TrimPrefix(filepath.Ext(path), "."); ext != "" {
		tags = append(tags, ext)
	}
	return tags
}

func PathJoinS3(parts ...string) string {
	joined := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.Trim(part, "/")
		if part == "" {
			continue
		}
		joined = append(joined, part)
	}
	return strings.Join(joined, "/")
}

func DefaultWriteObjectPrefix(controlKey string) string {
	parent := filepath.ToSlash(filepath.Dir(strings.Trim(controlKey, "/")))
	if parent == "." || parent == "/" || parent == "" {
		parent = "_supadrive/control/workspaces/supadrive-runtime"
	}
	return PathJoinS3(parent, "objects")
}

func StableFileID(path string) string {
	var hash uint64 = 14_695_981_039_346_656_037
	for _, b := range []byte(strings.TrimSpace(path)) {
		hash ^= uint64(b)
		hash *= 1_099_511_628_211
	}
	return fmt.Sprintf("%016x", hash&0x7fff_ffff_ffff_ffff)
}

func FirstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}
