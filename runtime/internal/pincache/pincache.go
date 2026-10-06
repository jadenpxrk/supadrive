package pincache

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"supadrive/internal/syncworker"
)

// DefaultCacheSizeBytes is the per-device/space cache cap when no
// CachePolicy.json exists (25 GiB).
const DefaultCacheSizeBytes int64 = 25 * 1024 * 1024 * 1024

const (
	// PinChangedNotification is posted by Finder Sync with a JSON object string
	// {"action":"pin"|"unpin","mountPath":"/Volumes/Supadrive/<Space>","path":"/rel"}.
	PinChangedNotification = "dev.supadrive.pin-path-changed"
	// PinStateNotification is posted by the sync helper with a JSON object string
	// {"mountPath":"...","paths":[...],"pinning":[...],"failed":[...]} so Finder
	// Sync can enable its menu and choose badges.
	PinStateNotification = "dev.supadrive.pin-state-changed"
	// PinStateRequestNotification is posted by Finder Sync at launch to ask the
	// sync helper to rebroadcast the pin state for its Space.
	PinStateRequestNotification = "dev.supadrive.pin-state-request"
	// CopyLinkNotification is posted by Finder Sync with a JSON object string
	// {"mountPath":"/Volumes/Supadrive/<Space>","path":"/rel"}; the sync helper
	// creates the share link because the sandboxed appex has no session.
	CopyLinkNotification = "dev.supadrive.copy-link"
)

type PinList struct {
	SchemaVersion int      `json:"schemaVersion"`
	Paths         []string `json:"paths"`
}

type CachePolicy struct {
	CacheSizeBytes         int64 `json:"cacheSizeBytes"`
	DownloadBytesPerSecond int64 `json:"downloadBytesPerSecond"`
	UploadBytesPerSecond   int64 `json:"uploadBytesPerSecond"`
}

func PinListPath(namespacePath string) string {
	return filepath.Join(filepath.Dir(namespacePath), "Pinned.json")
}

func CachePolicyPath(namespacePath string) string {
	return filepath.Join(filepath.Dir(namespacePath), "CachePolicy.json")
}

func NormalizePath(path string) string {
	parts := strings.FieldsFunc(strings.TrimSpace(path), func(r rune) bool { return r == '/' })
	kept := parts[:0]
	for _, part := range parts {
		if part != "" && part != "." {
			kept = append(kept, part)
		}
	}
	return "/" + strings.Join(kept, "/")
}

// IsPinned reports whether path is pinned directly or lives under a pinned
// folder (prefix match with a trailing-slash boundary).
func IsPinned(pinnedPaths []string, path string) bool {
	normalized := NormalizePath(path)
	for _, pinned := range pinnedPaths {
		pinnedPath := NormalizePath(pinned)
		if normalized == pinnedPath {
			return true
		}
		if pinnedPath != "/" && strings.HasPrefix(normalized, pinnedPath+"/") {
			return true
		}
	}
	return false
}

func ReadPinList(path string) (PinList, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return PinList{SchemaVersion: 1, Paths: []string{}}, nil
		}
		return PinList{}, fmt.Errorf("read pin list: %w", err)
	}
	var list PinList
	if err := json.Unmarshal(data, &list); err != nil {
		return PinList{}, fmt.Errorf("decode pin list: %w", err)
	}
	if list.Paths == nil {
		list.Paths = []string{}
	}
	return list, nil
}

func WritePinList(path string, list PinList) error {
	list.SchemaVersion = 1
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return fmt.Errorf("encode pin list: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create pin list directory: %w", err)
	}
	tempPath := path + ".tmp"
	if err := os.WriteFile(tempPath, data, 0o600); err != nil {
		return fmt.Errorf("write pin list: %w", err)
	}
	if err := os.Rename(tempPath, path); err != nil {
		return fmt.Errorf("replace pin list: %w", err)
	}
	return nil
}

func (list *PinList) Pin(path string) bool {
	normalized := NormalizePath(path)
	if normalized == "/" {
		return false
	}
	for _, existing := range list.Paths {
		if NormalizePath(existing) == normalized {
			return false
		}
	}
	list.Paths = append(list.Paths, normalized)
	sort.Strings(list.Paths)
	return true
}

// Unpin removes exactly path; children pinned separately stay pinned.
func (list *PinList) Unpin(path string) bool {
	normalized := NormalizePath(path)
	kept := list.Paths[:0]
	changed := false
	for _, existing := range list.Paths {
		if NormalizePath(existing) == normalized {
			changed = true
			continue
		}
		kept = append(kept, existing)
	}
	list.Paths = kept
	return changed
}

func ReadCacheSizeBytes(path string) int64 {
	return ReadCachePolicy(path).CacheSizeBytes
}

// ReadCachePolicy defaults the cache size and treats missing or non-positive
// throttle keys as unlimited (0), so cache-size-only files still parse.
func ReadCachePolicy(path string) CachePolicy {
	policy := CachePolicy{CacheSizeBytes: DefaultCacheSizeBytes}
	data, err := os.ReadFile(path)
	if err != nil {
		return policy
	}
	var stored CachePolicy
	if json.Unmarshal(data, &stored) != nil {
		return policy
	}
	if stored.CacheSizeBytes > 0 {
		policy.CacheSizeBytes = stored.CacheSizeBytes
	}
	if stored.DownloadBytesPerSecond > 0 {
		policy.DownloadBytesPerSecond = stored.DownloadBytesPerSecond
	}
	if stored.UploadBytesPerSecond > 0 {
		policy.UploadBytesPerSecond = stored.UploadBytesPerSecond
	}
	return policy
}

func WriteCachePolicy(path string, policy CachePolicy) error {
	data, err := json.MarshalIndent(policy, "", "  ")
	if err != nil {
		return fmt.Errorf("encode cache policy: %w", err)
	}
	data = append(data, '\n')
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create cache policy directory: %w", err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return fmt.Errorf("write cache policy: %w", err)
	}
	return nil
}

// PinBudgetBytes is the share of the cache pinned files may occupy (80%).
func PinBudgetBytes(cacheSizeBytes int64) int64 {
	return cacheSizeBytes / 5 * 4
}

// StableID mirrors the FSKit supadriveStableID hash so Go writes cache range
// files into the same per-identity directories the extension reads.
func StableID(value string) uint64 {
	var hash uint64 = 14_695_981_039_346_656_037
	for _, b := range []byte(value) {
		hash ^= uint64(b)
		hash *= 1_099_511_628_211
	}
	masked := hash & 0x7fff_ffff_ffff_ffff
	if masked < 2 {
		return 2
	}
	return masked
}

func CacheDirName(identity string) string {
	return fmt.Sprintf("%x", StableID(identity))
}

func wholeFileCacheIdentity(file syncworker.File) string {
	return file.Bucket + "|" + file.Key + "|" + NormalizePath(file.Path)
}

func chunkCacheIdentity(chunk syncworker.Chunk) string {
	return fmt.Sprintf("%s|%s|chunk|%d", chunk.Bucket, chunk.Key, chunk.Index)
}

// PinnedCacheDirs lists the cache directory names whose range files belong to
// pinned paths and therefore must never be evicted.
func PinnedCacheDirs(namespace syncworker.Namespace, pinnedPaths []string) map[string]bool {
	dirs := map[string]bool{}
	if len(pinnedPaths) == 0 {
		return dirs
	}
	for _, file := range namespace.Files {
		if !IsPinned(pinnedPaths, file.Path) {
			continue
		}
		dirs[CacheDirName(wholeFileCacheIdentity(file))] = true
		for _, chunk := range file.Chunks {
			dirs[CacheDirName(chunkCacheIdentity(chunk))] = true
		}
	}
	return dirs
}

type CacheFile struct {
	Dir       string
	Name      string
	SizeBytes int64
	ModTime   time.Time
}

// EvictionPlan selects unpinned range files (oldest mtime first) to delete so
// incomingBytes fits under cacheSizeBytes. fits is false when even evicting
// every unpinned file would not make room.
func EvictionPlan(files []CacheFile, pinnedDirs map[string]bool, cacheSizeBytes, incomingBytes int64) (victims []CacheFile, fits bool) {
	var total int64
	for _, file := range files {
		total += file.SizeBytes
	}
	if total+incomingBytes <= cacheSizeBytes {
		return nil, true
	}
	evictable := make([]CacheFile, 0, len(files))
	for _, file := range files {
		if !pinnedDirs[file.Dir] {
			evictable = append(evictable, file)
		}
	}
	sort.Slice(evictable, func(i, j int) bool {
		return evictable[i].ModTime.Before(evictable[j].ModTime)
	})
	for _, file := range evictable {
		if total+incomingBytes <= cacheSizeBytes {
			break
		}
		victims = append(victims, file)
		total -= file.SizeBytes
	}
	return victims, total+incomingBytes <= cacheSizeBytes
}

func ListCacheFiles(cacheRoot string) ([]CacheFile, error) {
	entries, err := os.ReadDir(cacheRoot)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var files []CacheFile
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		children, err := os.ReadDir(filepath.Join(cacheRoot, entry.Name()))
		if err != nil {
			continue
		}
		for _, child := range children {
			if child.IsDir() || !strings.HasPrefix(child.Name(), "range-") {
				continue
			}
			info, err := child.Info()
			if err != nil {
				continue
			}
			files = append(files, CacheFile{
				Dir:       entry.Name(),
				Name:      child.Name(),
				SizeBytes: info.Size(),
				ModTime:   info.ModTime(),
			})
		}
	}
	return files, nil
}

type PinEvent struct {
	Action    string `json:"action"`
	MountPath string `json:"mountPath"`
	Path      string `json:"path"`
}

func ParsePinEvent(object string) (PinEvent, error) {
	var event PinEvent
	if err := json.Unmarshal([]byte(object), &event); err != nil {
		return PinEvent{}, fmt.Errorf("decode pin event: %w", err)
	}
	if event.Action != "pin" && event.Action != "unpin" {
		return PinEvent{}, fmt.Errorf("unknown pin action %q", event.Action)
	}
	if NormalizePath(event.Path) == "/" {
		return PinEvent{}, fmt.Errorf("pin path missing")
	}
	return event, nil
}

type CopyLinkEvent struct {
	MountPath string `json:"mountPath"`
	Path      string `json:"path"`
}

func ParseCopyLinkEvent(object string) (CopyLinkEvent, error) {
	var event CopyLinkEvent
	if err := json.Unmarshal([]byte(object), &event); err != nil {
		return CopyLinkEvent{}, fmt.Errorf("decode copy-link event: %w", err)
	}
	if NormalizePath(event.Path) == "/" {
		return CopyLinkEvent{}, fmt.Errorf("copy-link path missing")
	}
	return event, nil
}

func ApplyPinEvent(pinListPath string, event PinEvent) (bool, error) {
	if syncworker.IsLocalVolumeMetaPath(event.Path) {
		return false, nil
	}
	list, err := ReadPinList(pinListPath)
	if err != nil {
		return false, err
	}
	var changed bool
	if event.Action == "pin" {
		changed = list.Pin(event.Path)
	} else {
		changed = list.Unpin(event.Path)
	}
	if !changed {
		return false, nil
	}
	return true, WritePinList(pinListPath, list)
}

// pinning and failed are subsets of paths so Finder Sync can pick a badge
// without reading the FSKit container.
func PinStatePayload(mountPath string, paths, pinning, failed []string) string {
	if paths == nil {
		paths = []string{}
	}
	if pinning == nil {
		pinning = []string{}
	}
	if failed == nil {
		failed = []string{}
	}
	data, err := json.Marshal(struct {
		MountPath string   `json:"mountPath"`
		Paths     []string `json:"paths"`
		Pinning   []string `json:"pinning"`
		Failed    []string `json:"failed"`
	}{MountPath: mountPath, Paths: paths, Pinning: pinning, Failed: failed})
	if err != nil {
		return `{"mountPath":"","paths":[],"pinning":[],"failed":[]}`
	}
	return string(data)
}

// PinStateArrays classifies each pin-list entry for the badge payload: an
// entry covering a file that failed in the last prefetch is failed; an entry
// still missing cache pieces is pinning; anything else is fully local.
func PinStateArrays(namespace syncworker.Namespace, pinnedPaths []string, cacheRoot string, failedFiles []string) (pinning, failed []string) {
	files, err := ListCacheFiles(cacheRoot)
	if err != nil {
		files = nil
	}
	existing := map[string]int64{}
	for _, file := range files {
		existing[file.Dir+"/"+file.Name] = file.SizeBytes
	}
	for _, pinned := range pinnedPaths {
		entry := NormalizePath(pinned)
		entryFailed := false
		entryIncomplete := false
		for _, file := range namespace.Files {
			if syncworker.IsLocalVolumeMetaPath(file.Path) || !IsPinned([]string{entry}, file.Path) {
				continue
			}
			filePath := NormalizePath(file.Path)
			for _, failedFile := range failedFiles {
				if NormalizePath(failedFile) == filePath {
					entryFailed = true
				}
			}
			for _, piece := range prefetchPieces(file) {
				if existing[piece.dir+"/"+piece.name] != piece.length {
					entryIncomplete = true
					break
				}
			}
			if entryFailed {
				break
			}
		}
		if entryFailed {
			failed = append(failed, pinned)
		} else if entryIncomplete {
			pinning = append(pinning, pinned)
		}
	}
	return pinning, failed
}
