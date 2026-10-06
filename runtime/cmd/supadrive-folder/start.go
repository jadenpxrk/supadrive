package main

import (
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"supadrive/internal/pincache"
)

func runStart(args []string) error {
	flags := flag.NewFlagSet("start", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	deviceID := flags.String("device-id", "supadrive-device-local", "local Supadrive device ID")
	workspace := flags.String("workspace", defaultWorkspace, "Supadrive filespace/workspace display name")
	mountPath := flags.String("mount", "", "Supadrive FSKit mount path; defaults to /Volumes/Supadrive")
	bucket := flags.String("bucket", "", "S3 bucket for Supadrive namespace control objects")
	region := flags.String("region", "", "AWS region")
	profile := flags.String("profile", "", "optional AWS shared config profile")
	endpointURL := flags.String("endpoint-url", "", "optional S3-compatible endpoint URL")
	controlKey := flags.String("control-key", defaultControlKey, "S3 key for namespace manifest")
	priorityKey := flags.String("priority-key", defaultPriorityKey, "S3 key for priority requests")
	writeObjectPrefix := flags.String("write-object-prefix", "", "S3 prefix for objects written through Supadrive; defaults to a workspace/device prefix")
	apiBaseURL := flags.String("api-base-url", "", "Supadrive API base URL for short-lived storage grants")
	teamID := flags.String("team-id", "", "Supadrive team ID for storage grants")
	workspaceID := flags.String("workspace-id", "", "Supadrive workspace ID for storage grants")
	fileSpaceID := flags.String("file-space-id", "", "Supadrive filespace ID for storage grants")
	syncHelper := flags.String("sync-helper", defaultSyncHelperPath(), "path to the built Supadrive sync helper")
	dataRoot := flags.String("data-root", defaultDataRoot(), "local FSKit app/container state root")
	cacheSizeBytes := flags.Int64("cache-size-bytes", 0, "range cache size cap in bytes; written to CachePolicy.json next to the namespace")
	downloadBytesPerSecond := flags.Int64("download-bytes-per-second", 0, "download throttle in bytes/second; 0 = unlimited; written to CachePolicy.json")
	uploadBytesPerSecond := flags.Int64("upload-bytes-per-second", 0, "upload throttle in bytes/second; 0 = unlimited; written to CachePolicy.json")
	cacheRootOverride := flags.String("cache-root", "", "existing writable directory for the range cache; defaults to the FSKit container")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *bucket == "" || *region == "" {
		return fmt.Errorf("--bucket and --region are required")
	}

	resolvedMountPath := strings.TrimSpace(*mountPath)
	if resolvedMountPath == "" {
		resolvedMountPath = productMountPath(*workspace)
	}
	state := buildState(*deviceID, *workspace, resolvedMountPath, *dataRoot, *fileSpaceID)
	if override := strings.TrimSpace(*cacheRootOverride); override != "" {
		if err := validateCacheRootOverride(override); err != nil {
			return err
		}
		state.CacheRoot = cacheRootForOverride(override, state.VolumeID, state.DeviceID)
	}
	if err := prepareState(state); err != nil {
		return err
	}
	if *cacheSizeBytes > 0 || *downloadBytesPerSecond > 0 || *uploadBytesPerSecond > 0 {
		if err := pincache.WriteCachePolicy(pincache.CachePolicyPath(state.NamespacePath), pincache.CachePolicy{
			CacheSizeBytes:         max(*cacheSizeBytes, 0),
			DownloadBytesPerSecond: max(*downloadBytesPerSecond, 0),
			UploadBytesPerSecond:   max(*uploadBytesPerSecond, 0),
		}); err != nil {
			return fmt.Errorf("write cache policy: %w", err)
		}
	}
	if err := markStartInProgress(state.DataRoot); err != nil {
		return fmt.Errorf("mark start in progress: %w", err)
	}
	defer clearStartInProgress(state.DataRoot)
	if err := appendRuntimeLog(state, "start requested mount=%s volumeName=%s bucket=%s controlKey=%s priorityKey=%s syncHelper=%s", state.MountPath, volumeDisplayName(state), *bucket, *controlKey, *priorityKey, *syncHelper); err != nil {
		return err
	}
	resolvedWriteObjectPrefix := *writeObjectPrefix
	if resolvedWriteObjectPrefix == "" {
		resolvedWriteObjectPrefix = defaultWriteObjectPrefix(*controlKey)
	}
	if err := validateStorageGrantFlags(*apiBaseURL, *teamID, *workspaceID, *fileSpaceID); err != nil {
		return err
	}
	registerErr := make(chan error, 1)
	go func() {
		if err := ensureFSKitRegistered(state); err != nil {
			registerErr <- err
			return
		}
		registerErr <- requireFSKitApproved(state)
	}()
	go func() {
		if err := ensureFinderSyncRegistered(state); err != nil {
			_ = appendRuntimeLog(state, "Finder Sync registration skipped error=%v", err)
		}
	}()
	removeLegacyFinderFavorite(state.MountPath, volumeDisplayName(state))
	existingState, existingStateErr := readState(state.DataRoot)
	namespaceBaselineModTime := namespaceModificationTime(state.NamespacePath)
	if shouldRefreshMountedPath(existingState, existingStateErr, state) {
		for _, candidate := range []string{existingState.MountPath, state.MountPath} {
			candidate = strings.TrimSpace(candidate)
			if candidate == "" || !isListedInMountTable(candidate) {
				continue
			}
			if err := forceUnmount(candidate); err != nil {
				return fmt.Errorf("unmount stale Supadrive mount %s: %w", candidate, err)
			}
		}
	}
	if err := clearDeadMount(state.MountPath); err != nil {
		return err
	}
	if !isMounted(state.MountPath) {
		if err := ensureMountDirectory(state.MountPath); err != nil {
			return err
		}
	}

	reuseExistingWatcher := existingStateErr == nil &&
		existingState.DeviceID == state.DeviceID &&
		existingState.MountPath == state.MountPath &&
		isProcessAlive(existingState.SyncWatcherPID) &&
		watcherCommandMatchesStart(existingState.SyncWatcherCommand, state.WriteManifestPath,
			append(requiredWatcherCommandParts(*apiBaseURL, *teamID, *workspaceID, *fileSpaceID), "--cache-root "+state.CacheRoot))
	if !reuseExistingWatcher {
		pid, command, err := startSyncWatcher(state, *syncHelper, *bucket, *region, *profile, *endpointURL, *controlKey, *priorityKey, resolvedWriteObjectPrefix, *apiBaseURL, *teamID, *workspaceID, *fileSpaceID)
		if err != nil {
			return err
		}
		state.SyncWatcherPID = pid
		state.SyncWatcherCommand = command
	} else {
		state.SyncWatcherPID = existingState.SyncWatcherPID
		state.SyncWatcherCommand = existingState.SyncWatcherCommand
	}
	stopDuplicateSyncWatchers(state, state.SyncWatcherPID)

	var namespaceErr error
	existingReady := namespaceReady(state.NamespacePath, state.DeviceID, time.Time{})
	skipNamespaceWait := existingReady && (reuseExistingWatcher || namespaceHasListedFiles(state.NamespacePath))
	if !skipNamespaceWait {
		minimumNamespaceModTime := time.Time{}
		if !reuseExistingWatcher {
			minimumNamespaceModTime = namespaceBaselineModTime
		}
		namespaceErr = waitForNamespaceAfter(state.NamespacePath, state.DeviceID, minimumNamespaceModTime, 20*time.Second)
	}
	if err := <-registerErr; err != nil {
		if shouldStopWatcherOnStartFailure(reuseExistingWatcher, state.SyncWatcherPID) {
			stopProcessGroup(state.SyncWatcherPID)
		}
		return err
	}
	if namespaceErr != nil {
		if shouldStopWatcherOnStartFailure(reuseExistingWatcher, state.SyncWatcherPID) {
			stopProcessGroup(state.SyncWatcherPID)
		}
		return namespaceErr
	}
	if isMounted(state.MountPath) {
		if err := writeState(state); err != nil {
			return err
		}
		writeActiveMountPath(state)
		ensureVolumeIcon(state.MountPath)
		pinSpaceInFinder(state)
		fmt.Printf("runtime=started\nmountPath=%s\nvolumeName=%s\nsyncWatcherPID=%d\nsyncWatcherCommand=%s\nnamespacePath=%s\n", state.MountPath, volumeDisplayName(state), state.SyncWatcherPID, state.SyncWatcherCommand, state.NamespacePath)
		return nil
	}
	stageBundledVolumeIcon()
	mountResource, output, err := mountFSKitWithRecovery(state)
	if err != nil {
		if shouldStopWatcherOnStartFailure(reuseExistingWatcher, state.SyncWatcherPID) {
			stopProcessGroup(state.SyncWatcherPID)
		}
		return fmt.Errorf("mount FSKit resource %s at %s: %w\n%s", mountResource, state.MountPath, err, output)
	}
	if err := writeState(state); err != nil {
		return err
	}
	writeActiveMountPath(state)
	ensureVolumeIcon(state.MountPath)
	pinSpaceInFinder(state)
	if err := appendRuntimeLog(state, "started syncWatcherPID=%d syncWatcherCommand=%s mountPath=%s mountResource=%s volumeName=%s", state.SyncWatcherPID, state.SyncWatcherCommand, state.MountPath, mountResource, volumeDisplayName(state)); err != nil {
		return err
	}
	fmt.Printf("runtime=started\nmountPath=%s\nvolumeName=%s\nsyncWatcherPID=%d\nsyncWatcherCommand=%s\nnamespacePath=%s\ncacheRoot=%s\npriorityRequestsDir=%s\nlogRoot=%s\n", state.MountPath, volumeDisplayName(state), state.SyncWatcherPID, state.SyncWatcherCommand, state.NamespacePath, state.CacheRoot, state.PriorityRequestsDir, state.LogRoot)
	return nil
}
