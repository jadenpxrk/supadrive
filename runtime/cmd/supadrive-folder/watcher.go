package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)


func startSyncWatcher(state runtimeState, syncHelper, bucket, region, profile, endpointURL, controlKey, priorityKey, writeObjectPrefix, apiBaseURL, teamID, workspaceID, fileSpaceID string) (int, string, error) {
	helperPath, err := exec.LookPath(syncHelper)
	if err != nil {
		return 0, "", fmt.Errorf("find sync helper %q: %w; build helpers first, for example scripts/build_fskit_runtime_binaries.sh", syncHelper, err)
	}
	logPath := filepath.Join(state.LogRoot, "sync-watcher.log")
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return 0, "", fmt.Errorf("open sync watcher log: %w", err)
	}
	fallbackPollInterval := "1s"
	if apiBaseURL != "" {
		fallbackPollInterval = "2s"
	}
	args := []string{
		"watch",
		"--device-id", state.DeviceID,
		"--out", state.NamespacePath,
		"--cache-root", state.CacheRoot,
		"--mount-path", state.MountPath,
		"--priority-requests-dir", state.PriorityRequestsDir,
		"--bucket", bucket,
		"--region", region,
		"--control-key", controlKey,
		"--priority-key", priorityKey,
		"--write-manifest", state.WriteManifestPath,
		"--write-object-prefix", writeObjectPrefix,
		"--interval", fallbackPollInterval,
	}
	if profile != "" {
		args = append(args, "--profile", profile)
	}
	if endpointURL != "" {
		args = append(args, "--endpoint-url", endpointURL)
	}
	if apiBaseURL != "" {
		args = append(args,
			"--api-base-url", apiBaseURL,
			"--team-id", teamID,
			"--workspace-id", workspaceID,
			"--file-space-id", fileSpaceID,
		)
	}
	command := strings.Join(append([]string{helperPath}, args...), " ")
	if err := appendRuntimeLog(state, "starting sync watcher command=%s", command); err != nil {
		_ = logFile.Close()
		return 0, "", err
	}
	cmd := exec.Command(helperPath, args...)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.SysProcAttr = commandSysProcAttr()
	if err := cmd.Start(); err != nil {
		_ = logFile.Close()
		return 0, "", fmt.Errorf("start sync watcher: %w", err)
	}
	go func() {
		_ = cmd.Wait()
		_ = logFile.Close()
	}()
	return cmd.Process.Pid, command, nil
}

func watcherCommandSupportsLocalWrites(command, writeManifestPath string) bool {
	return strings.Contains(command, "--write-manifest") && strings.Contains(command, writeManifestPath)
}

func watcherCommandMatchesStart(command, writeManifestPath string, requiredParts []string) bool {
	if !watcherCommandSupportsLocalWrites(command, writeManifestPath) {
		return false
	}
	for _, part := range requiredParts {
		if part != "" && !strings.Contains(command, part) {
			return false
		}
	}
	return true
}

func requiredWatcherCommandParts(apiBaseURL, teamID, workspaceID, fileSpaceID string) []string {
	if strings.TrimSpace(apiBaseURL) == "" {
		return nil
	}
	return []string{"--api-base-url", apiBaseURL, "--team-id", teamID, "--workspace-id", workspaceID, "--file-space-id", fileSpaceID}
}

func validateCacheRootOverride(path string) error {
	if !filepath.IsAbs(path) {
		return fmt.Errorf("--cache-root %q must be an absolute path", path)
	}
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("--cache-root %q must be an existing directory: %w", path, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("--cache-root %q is not a directory", path)
	}
	probe, err := os.CreateTemp(path, ".supadrive-cache-probe-*")
	if err != nil {
		return fmt.Errorf("--cache-root %q is not writable: %w", path, err)
	}
	probeName := probe.Name()
	_ = probe.Close()
	_ = os.Remove(probeName)
	return nil
}

// cacheRootForOverride mirrors the default per-Space/per-device cache layout
// beneath the user-chosen directory so Spaces never share range files.
func cacheRootForOverride(override, volumeID, deviceID string) string {
	if volumeID != "" {
		return filepath.Join(override, "Spaces", sanitizeResourceComponent(volumeID), "Devices", deviceID, "cache")
	}
	return filepath.Join(override, "Devices", deviceID, "cache")
}

func validateStorageGrantFlags(apiBaseURL, teamID, workspaceID, fileSpaceID string) error {
	if strings.TrimSpace(apiBaseURL) == "" {
		return nil
	}
	var missing []string
	if strings.TrimSpace(teamID) == "" {
		missing = append(missing, "--team-id")
	}
	if strings.TrimSpace(workspaceID) == "" {
		missing = append(missing, "--workspace-id")
	}
	if strings.TrimSpace(fileSpaceID) == "" {
		missing = append(missing, "--file-space-id")
	}
	if len(missing) > 0 {
		return fmt.Errorf("--api-base-url requires %s", strings.Join(missing, ", "))
	}
	return nil
}

func shouldStopWatcherOnStartFailure(reuseExistingWatcher bool, watcherPID int) bool {
	return !reuseExistingWatcher && watcherPID > 0
}

func shouldRefreshMountedPath(existingState runtimeState, existingStateErr error, nextState runtimeState) bool {
	if existingStateErr != nil {
		return false
	}
	if existingState.MountPath != "" && nextState.MountPath != "" && existingState.MountPath != nextState.MountPath {
		return true
	}
	if existingState.MountPath != nextState.MountPath {
		return false
	}
	return (existingState.DeviceID != "" && nextState.DeviceID != "" && existingState.DeviceID != nextState.DeviceID) ||
		(existingState.Workspace != "" && nextState.Workspace != "" && existingState.Workspace != nextState.Workspace) ||
		(existingState.VolumeName != nextState.VolumeName && nextState.VolumeName != "")
}

func writeActiveMountPath(state runtimeState) {
	path := strings.TrimSpace(state.MountPath)
	if path == "" || strings.TrimSpace(state.DataRoot) == "" {
		return
	}
	payload := []byte(path + "\n")
	_ = os.WriteFile(filepath.Join(state.DataRoot, "ActiveMountPath.txt"), payload, 0o600)
	if home, err := os.UserHomeDir(); err == nil {
		shared := filepath.Join(home, "Library", "Application Support", "Supadrive")
		_ = os.MkdirAll(shared, 0o755)
		_ = os.WriteFile(filepath.Join(shared, "ActiveMountPath.txt"), payload, 0o600)
	}
	notifyFinderMountChanged()
}

func clearActiveMountPath(state runtimeState) {
	if strings.TrimSpace(state.DataRoot) == "" {
		return
	}
	_ = os.Remove(filepath.Join(state.DataRoot, "ActiveMountPath.txt"))
	if home, err := os.UserHomeDir(); err == nil {
		_ = os.Remove(filepath.Join(home, "Library", "Application Support", "Supadrive", "ActiveMountPath.txt"))
	}
	notifyFinderMountChanged()
}

func defaultWriteObjectPrefix(controlKey string) string {
	parent := filepath.ToSlash(filepath.Dir(strings.Trim(controlKey, "/")))
	if parent == "." || parent == "/" || parent == "" {
		parent = pathJoinRuntime("_supadrive", "control", "workspaces", defaultWorkspace)
	}
	return pathJoinRuntime(parent, "objects")
}

func pathJoinRuntime(parts ...string) string {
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

