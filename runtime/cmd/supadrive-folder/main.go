package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"supadrive/internal/pincache"
	"supadrive/internal/syncworker"
)

const (
	defaultBundleID    = "com.jaehyeongpark.supadrive.filesystem"
	defaultWorkspace   = "supadrive-workspace"
	defaultMountRoot   = "/Volumes"
	defaultSupportName = "Supadrive"
	defaultControlKey  = "_supadrive/control/workspaces/supadrive-workspace/namespace.json"
	defaultPriorityKey = "_supadrive/control/workspaces/supadrive-workspace/priority.json"
)

var legacyFSKitBundleIDs = []string{
	"dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe",
	"dev.supadrive.fskit.runtime-probe",
}

type runtimeState struct {
	DeviceID            string `json:"deviceID"`
	Workspace           string `json:"workspace"`
	VolumeName          string `json:"volumeName,omitempty"`
	VolumeID            string `json:"volumeID,omitempty"`
	MountPath           string `json:"mountPath"`
	DataRoot            string `json:"dataRoot"`
	DeviceRoot          string `json:"deviceRoot"`
	NamespacePath       string `json:"namespacePath"`
	CacheRoot           string `json:"cacheRoot"`
	WriteManifestPath   string `json:"writeManifestPath"`
	PriorityRequestsDir string `json:"priorityRequestsDir"`
	LogRoot             string `json:"logRoot"`
	SyncWatcherPID      int    `json:"syncWatcherPID"`
	SyncWatcherCommand  string `json:"syncWatcherCommand,omitempty"`
	StartedAt           string `json:"startedAt"`
}

type namespaceConfig struct {
	SchemaVersion int             `json:"schemaVersion"`
	Workspace     string          `json:"workspace"`
	DeviceID      string          `json:"deviceID,omitempty"`
	CacheRoot     string          `json:"cacheRoot,omitempty"`
	Files         []namespaceFile `json:"files"`
}

type namespaceFile struct {
	Path             string           `json:"path"`
	LogicalSizeBytes int64            `json:"logicalSizeBytes,omitempty"`
	Type             string           `json:"type,omitempty"`
	Chunks           []namespaceChunk `json:"chunks,omitempty"`
}

type spaceFileListEntry struct {
	Path             string `json:"path"`
	LogicalSizeBytes int64  `json:"logicalSizeBytes"`
	Type             string `json:"type,omitempty"`
}

type spaceFileList struct {
	Files []spaceFileListEntry `json:"files"`
}

type namespaceChunk struct {
	Length int64  `json:"length"`
	Status string `json:"status,omitempty"`
}

type writeManifestStatusFile struct {
	Path             string `json:"path"`
	LogicalSizeBytes int64  `json:"logicalSizeBytes"`
	Operation        string `json:"operation"`
	Type             string `json:"type"`
}

type writeManifestStatus struct {
	Files []writeManifestStatusFile `json:"files"`
}

type pendingWriteSummary struct {
	Count         int
	LogicalBytes  int64
	UploadedBytes int64
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "%s: %v\n", commandName(), err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New(usage())
	}
	switch args[0] {
	case "start":
		return runStart(args[1:])
	case "stop":
		return runStop(args[1:])
	case "status":
		return runStatus(args[1:])
	case "list-files":
		return runListFiles(args[1:])
	case "unpin-all":
		return runUnpinAll(args[1:])
	case "drop-cache":
		return runDropCache(args[1:])
	default:
		return errors.New(usage())
	}
}

func commandName() string {
	name := filepath.Base(os.Args[0])
	if name == "." || name == string(filepath.Separator) || strings.TrimSpace(name) == "" {
		return "SupadriveFolder"
	}
	return name
}

func usage() string {
	return fmt.Sprintf("usage: %s start|stop|status|list-files|unpin-all|drop-cache [flags]", commandName())
}

func singleLine(value string) string {
	return strings.Join(strings.Fields(value), " ")
}

func runStop(args []string) error {
	flags := flag.NewFlagSet("stop", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	dataRoot := flags.String("data-root", defaultDataRoot(), "local FSKit app/container state root")
	if err := flags.Parse(args); err != nil {
		return err
	}
	defer clearStartInProgress(*dataRoot)
	state, err := readState(*dataRoot)
	if err != nil {
		return err
	}
	if state.MountPath != "" {
		removeLegacyFinderFavorite(state.MountPath, volumeDisplayName(state))
	}
	if state.MountPath != "" && isListedInMountTable(state.MountPath) {
		if err := forceUnmount(state.MountPath); err != nil {
			return fmt.Errorf("unmount %s: %w", state.MountPath, err)
		}
	}
	clearActiveMountPath(state)
	if state.SyncWatcherPID > 0 {
		stopProcessGroup(state.SyncWatcherPID)
	}
	stopDuplicateSyncWatchers(state, 0)
	if err := appendRuntimeLog(state, "stopped mountPath=%s syncWatcherPID=%d", state.MountPath, state.SyncWatcherPID); err != nil {
		return err
	}
	fmt.Printf("runtime=stopped\nmountPath=%s\nsyncWatcherPID=%d\n", state.MountPath, state.SyncWatcherPID)
	return nil
}

func runStatus(args []string) error {
	flags := flag.NewFlagSet("status", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	dataRoot := flags.String("data-root", defaultDataRoot(), "local FSKit app/container state root")
	if err := flags.Parse(args); err != nil {
		return err
	}
	state, err := readState(*dataRoot)
	if err != nil {
		state = buildState("unknown", defaultWorkspace, productMountPath(defaultSupportName), *dataRoot)
		fmt.Printf("stateLoaded=false\n")
		fmt.Printf("stateError=%s\n", singleLine(err.Error()))
	} else {
		fmt.Printf("stateLoaded=true\n")
	}
	fmt.Printf("deviceID=%s\n", state.DeviceID)
	fmt.Printf("mountPath=%s\n", state.MountPath)
	fskit := currentFSKitStatus()
	mounted := isMounted(state.MountPath)
	if !fskit.Enabled && !mounted && isListedInMountTable(state.MountPath) {
		// Disabling the FSKit module can leave a dead mount entry. A healthy mount
		// remains authoritative when PluginKit discovery is temporarily stale.
		if err := forceUnmount(state.MountPath); err != nil {
			_ = appendRuntimeLog(state, "status clear disabled-module mount failed path=%s err=%v", state.MountPath, err)
		} else {
			clearActiveMountPath(state)
		}
		mounted = isMounted(state.MountPath)
	}
	if clearOrphanedSyncWatcher(&state) {
		mounted = isMounted(state.MountPath)
	}
	fmt.Printf("mounted=%t\n", mounted)
	fmt.Printf("syncWatcherPID=%d\n", state.SyncWatcherPID)
	fmt.Printf("syncWatcherAlive=%t\n", isProcessAlive(state.SyncWatcherPID))
	fmt.Printf("syncWatcherCommand=%s\n", state.SyncWatcherCommand)
	fmt.Printf("startInProgress=%t\n", isStartInProgress(state.DataRoot))
	fmt.Printf("namespacePath=%s\n", state.NamespacePath)
	fmt.Printf("cacheRoot=%s\n", state.CacheRoot)
	fmt.Printf("writeManifestPath=%s\n", state.WriteManifestPath)
	pendingWrites := pendingWriteStatus(state.WriteManifestPath, state.NamespacePath)
	fmt.Printf("pendingWriteCount=%d\n", pendingWrites.Count)
	fmt.Printf("pendingWriteBytes=%d\n", pendingWrites.LogicalBytes)
	fmt.Printf("pendingWriteUploadedBytes=%d\n", pendingWrites.UploadedBytes)
	fmt.Printf("priorityRequestsDir=%s\n", state.PriorityRequestsDir)
	fmt.Printf("logRoot=%s\n", state.LogRoot)
	pinList, pinListErr := pincache.ReadPinList(pincache.PinListPath(state.NamespacePath))
	if pinListErr != nil {
		pinList = pincache.PinList{Paths: []string{}}
	}
	fmt.Printf("pinnedCount=%d\n", len(pinList.Paths))
	fmt.Printf("pinnedPaths=%s\n", strings.Join(pinList.Paths, ","))
	fmt.Printf("fskitBundleID=%s\n", fskit.BundleID)
	fmt.Printf("fskitExpectedPath=%s\n", fskit.ExpectedPath)
	fmt.Printf("fskitDiscovered=%t\n", fskit.Discovered)
	fmt.Printf("fskitEnabled=%t\n", fskit.Enabled)
	fmt.Printf("fskitElectedPath=%s\n", fskit.ElectedPath)
	fmt.Printf("fskitElectedMatchesBundled=%t\n", fskit.ElectedMatchesBundled)
	fmt.Printf("fskitStaleRegistrationCount=%d\n", fskit.StaleRegistrationCount)
	return nil
}

func runUnpinAll(args []string) error {
	flags := flag.NewFlagSet("unpin-all", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	dataRoot := flags.String("data-root", defaultDataRoot(), "local FSKit app/container state root")
	if err := flags.Parse(args); err != nil {
		return err
	}
	state := statusState(*dataRoot)
	pinListPath := pincache.PinListPath(state.NamespacePath)
	if err := unpinAll(pinListPath); err != nil {
		return err
	}
	postFinderPinState(pincache.PinStatePayload(state.MountPath, nil, nil, nil))
	fmt.Printf("unpinAll=true\npinList=%s\n", pinListPath)
	return nil
}

func runDropCache(args []string) error {
	flags := flag.NewFlagSet("drop-cache", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	dataRoot := flags.String("data-root", defaultDataRoot(), "local FSKit app/container state root")
	if err := flags.Parse(args); err != nil {
		return err
	}
	state := statusState(*dataRoot)
	pinList, err := pincache.ReadPinList(pincache.PinListPath(state.NamespacePath))
	if err != nil {
		return err
	}
	var namespace syncworker.Namespace
	if data, readErr := os.ReadFile(state.NamespacePath); readErr == nil {
		_ = json.Unmarshal(data, &namespace)
	}
	removed, freedBytes, err := dropUnpinnedCache(state.CacheRoot, namespace, pinList.Paths)
	if err != nil {
		return err
	}
	fmt.Printf("dropCache=true\nremovedFiles=%d\nfreedBytes=%d\n", removed, freedBytes)
	return nil
}

func unpinAll(pinListPath string) error {
	return pincache.WritePinList(pinListPath, pincache.PinList{SchemaVersion: 1, Paths: []string{}})
}

// Pinned ranges must survive so pinned files stay fully local.
func dropUnpinnedCache(cacheRoot string, namespace syncworker.Namespace, pinnedPaths []string) (int, int64, error) {
	files, err := pincache.ListCacheFiles(cacheRoot)
	if err != nil {
		return 0, 0, err
	}
	pinnedDirs := pincache.PinnedCacheDirs(namespace, pinnedPaths)
	var removed int
	var freedBytes int64
	for _, file := range files {
		if pinnedDirs[file.Dir] {
			continue
		}
		if err := os.Remove(filepath.Join(cacheRoot, file.Dir, file.Name)); err == nil {
			removed++
			freedBytes += file.SizeBytes
		}
	}
	return removed, freedBytes, nil
}

func statusState(dataRoot string) runtimeState {
	state, err := readState(dataRoot)
	if err != nil {
		return buildState("unknown", defaultWorkspace, productMountPath(defaultSupportName), dataRoot)
	}
	return state
}

func buildState(deviceID, workspace, mountPath, dataRoot string, volumeIDs ...string) runtimeState {
	volumeID := ""
	if len(volumeIDs) > 0 {
		volumeID = strings.TrimSpace(volumeIDs[0])
	}
	deviceRoot := filepath.Join(dataRoot, "Devices", deviceID)
	volumeName := strings.TrimSpace(workspace)
	if volumeName == "" {
		volumeName = defaultSupportName
	}
	resolvedMountPath := strings.TrimSpace(mountPath)
	if resolvedMountPath == "" {
		resolvedMountPath = productMountPath(volumeName)
	}
	namespacePath := filepath.Join(dataRoot, "Namespace.local.json")
	cacheRoot := filepath.Join(deviceRoot, "cache")
	writeManifestPath := filepath.Join(deviceRoot, "WriteManifest.local.json")
	// FSKit runs sandboxed in its appex container. Writes and namespace loads happen
	// there, not under Electron's supadrive-desktop support folder.
	if fskitRoot, ok := fskitExtensionSupportRoot(); ok {
		stateRoot := fskitRoot
		if volumeID != "" {
			stateRoot = filepath.Join(fskitRoot, "Spaces", sanitizeResourceComponent(volumeID))
		}
		namespacePath = filepath.Join(stateRoot, "Namespace.local.json")
		cacheRoot = filepath.Join(stateRoot, "Devices", deviceID, "cache")
		deviceRoot = filepath.Join(stateRoot, "Devices", deviceID)
		writeManifestPath = filepath.Join(deviceRoot, "WriteManifest.local.json")
	}
	return runtimeState{
		DeviceID:            deviceID,
		Workspace:           workspace,
		VolumeName:          volumeName,
		VolumeID:            volumeID,
		MountPath:           resolvedMountPath,
		DataRoot:            dataRoot,
		DeviceRoot:          deviceRoot,
		NamespacePath:       namespacePath,
		CacheRoot:           cacheRoot,
		WriteManifestPath:   writeManifestPath,
		PriorityRequestsDir: filepath.Join(deviceRoot, "PriorityRequests"),
		LogRoot:             filepath.Join(dataRoot, "Logs"),
		StartedAt:           time.Now().UTC().Format(time.RFC3339Nano),
	}
}

func fskitExtensionSupportRoot() (string, bool) {
	home, err := os.UserHomeDir()
	if err != nil || strings.TrimSpace(home) == "" {
		return "", false
	}
	return filepath.Join(home, "Library", "Containers", defaultBundleID, "Data", "Library", "Application Support", defaultSupportName), true
}

func prepareState(state runtimeState) error {
	paths := []string{state.DataRoot, state.DeviceRoot, state.CacheRoot, state.PriorityRequestsDir, state.LogRoot}
	if fskitRoot, ok := fskitExtensionSupportRoot(); ok {
		paths = append(paths, fskitRoot)
	}
	for _, path := range paths {
		if err := os.MkdirAll(path, 0o700); err != nil {
			return fmt.Errorf("create runtime directory %s: %w", path, err)
		}
	}
	if _, err := os.Stat(state.NamespacePath); err == nil {
		return nil
	}
	namespace := namespaceConfig{
		SchemaVersion: 1,
		Workspace:     state.Workspace,
		DeviceID:      state.DeviceID,
		CacheRoot:     state.CacheRoot,
		Files:         []namespaceFile{},
	}
	data, err := json.MarshalIndent(namespace, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(state.NamespacePath, data, 0o600)
}
