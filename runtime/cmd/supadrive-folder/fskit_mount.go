package main

import (
	"fmt"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)


func mountFSKit(state runtimeState) (string, string, error) {
	mountResource := mountResourceURL(state)
	output, err := runCombined("mount", mountFSKitArgs(mountResource, state.MountPath, volumeDisplayName(state))...)
	return mountResource, output, err
}

func mountFSKitArgs(mountResource, mountPath, volumeName string) []string {
	return []string{"-v", "-F", "-t", "supadrive", "-o", "browse,local,volname=" + mountOptionValue(volumeName, defaultSupportName), mountResource, mountPath}
}

func mountOptionValue(value, fallback string) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(value, ",", " "))
	if cleaned == "" {
		return fallback
	}
	return cleaned
}

func mountFSKitWithRecovery(state runtimeState) (string, string, error) {
	const maxAttempts = 12
	var mountResource string
	var output string
	var err error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if attempt > 1 {
			// Failed mounts often leave wedged appex processes that make the next
			// attempt return Resource busy / Unable to invoke task.
			_ = terminateWedgedFSKitExtension(state)
			waitForFSKitAgentsToSettle(state, attempt)
			wait := time.Duration(attempt) * 250 * time.Millisecond
			if wait > 2*time.Second {
				wait = 2 * time.Second
			}
			time.Sleep(wait)
			_ = clearMountPointForRetry(state.MountPath)
			// Re-registering with pluginkit -a tears down live extension
			// instances and restarts the cold-start race. Only re-register when
			// PluginKit no longer shows the bundled module as elected.
			status := currentFSKitStatus()
			if !status.Discovered || !status.ElectedMatchesBundled || !status.Enabled {
				if registerErr := ensureFSKitRegistered(state); registerErr != nil {
					return mountResource, output, registerErr
				}
				if approveErr := requireFSKitApproved(state); approveErr != nil {
					return mountResource, output, approveErr
				}
				waitForFSKitAgentsToSettle(state, attempt)
			} else if attempt == 3 || attempt == 7 {
				// Soft-cycle the user agent once mid-retry without pluginkit -a.
				_ = appendRuntimeLog(state, "soft-restarting fskit_agent before mount attempt=%d", attempt)
				_, _ = runCombined("/usr/bin/killall", "fskit_agent")
				time.Sleep(2 * time.Second)
			}
		}
		mountResource, output, err = mountFSKit(state)
		if err == nil {
			if attempt > 1 {
				_ = appendRuntimeLog(state, "mount recovered after attempt=%d mountResource=%s", attempt, mountResource)
			}
			return mountResource, output, nil
		}
		_ = terminateWedgedFSKitExtension(state)
		if !shouldRetryMountAfterFSKitSettle(output) {
			return mountResource, output, err
		}
		_ = appendRuntimeLog(state, "mount attempt failed with recoverable FSKit state attempt=%d/%d output=%q", attempt, maxAttempts, output)
	}
	return mountResource, output, err
}

func ensureFSKitRegistered(state runtimeState) error {
	appexPath, bundleID, ok := bundledFSKitExtensionPath()
	if !ok {
		return nil
	}
	if _, err := os.Stat(appexPath); err != nil {
		return fmt.Errorf("find bundled FSKit extension %q: %w", appexPath, err)
	}
	if removed, err := removeStaleFSKitRegistrations(appexPath, bundleID); err != nil {
		_ = appendRuntimeLog(state, "stale FSKit registration cleanup failed bundled=%s bundleID=%s error=%v", appexPath, bundleID, err)
	} else if len(removed) > 0 {
		_ = appendRuntimeLog(state, "removed stale FSKit registrations bundled=%s bundleID=%s removed=%s", appexPath, bundleID, strings.Join(removed, ","))
	}

	status := currentFSKitStatus()
	if status.Discovered && status.Enabled && status.ElectedMatchesBundled {
		_ = appendRuntimeLog(state, "FSKit extension already elected appex=%s bundleID=%s; skipping pluginkit -a", appexPath, bundleID)
		return nil
	}

	if output, err := runCombined("/usr/bin/pluginkit", "-a", appexPath); err != nil {
		return fmt.Errorf("register FSKit extension %s: %w\n%s", appexPath, err, output)
	}
	if output, err := runCombined("/usr/bin/pluginkit", "-e", "use", "-i", bundleID, "-p", "com.apple.fskit.fsmodule"); err != nil {
		return fmt.Errorf("enable FSKit extension %s: %w\n%s", bundleID, err, output)
	}
	if err := waitForPluginKitElection(appexPath, bundleID, 8*time.Second); err != nil {
		_ = appendRuntimeLog(state, "FSKit extension election not visible before mount appex=%s bundleID=%s error=%v", appexPath, bundleID, err)
	}
	_ = appendRuntimeLog(state, "registered FSKit extension appex=%s bundleID=%s", appexPath, bundleID)
	return nil
}

func ensureFinderSyncRegistered(state runtimeState) error {
	appexPath, bundleID, ok := bundledFinderSyncExtensionPath()
	if !ok {
		return nil
	}
	if _, err := os.Stat(appexPath); err != nil {
		return nil
	}
	output, err := runCombined("/usr/bin/pluginkit", "-m", "-v", "-p", "com.apple.FinderSync")
	if err == nil {
		expectedPath := filepath.Clean(appexPath)
		for _, path := range stalePluginKitRegisteredPaths(output, expectedPath, bundleID) {
			if filepath.Clean(path) == expectedPath {
				continue
			}
			if removeOutput, removeErr := runCombined("/usr/bin/pluginkit", "-r", path); removeErr != nil {
				_ = appendRuntimeLog(state, "remove stale Finder Sync failed path=%s error=%v output=%s", path, removeErr, removeOutput)
			} else {
				_ = appendRuntimeLog(state, "removed stale Finder Sync path=%s", path)
			}
		}
		if pluginKitOutputShowsEnabledPath(output, appexPath, bundleID) {
			return nil
		}
	}
	if output, err := runCombined("/usr/bin/pluginkit", "-a", appexPath); err != nil {
		return fmt.Errorf("register Finder Sync %s: %w\n%s", appexPath, err, output)
	}
	if output, err := runCombined("/usr/bin/pluginkit", "-e", "use", "-i", bundleID); err != nil {
		return fmt.Errorf("enable Finder Sync %s: %w\n%s", bundleID, err, output)
	}
	_ = appendRuntimeLog(state, "registered Finder Sync appex=%s bundleID=%s", appexPath, bundleID)
	notifyFinderMountChanged()
	return nil
}

func bundledFinderSyncExtensionPath() (string, string, bool) {
	exe, err := os.Executable()
	if err != nil {
		return "", "", false
	}
	contentsDir, ok := hostAppContentsDir(filepath.Dir(exe))
	if !ok {
		return "", "", false
	}
	path := filepath.Join(contentsDir, "PlugIns", "SupadriveFinderSync.appex")
	if _, err := os.Stat(path); err != nil {
		return "", "", false
	}
	return path, "com.jaehyeongpark.supadrive.finder", true
}

func removeStaleFSKitRegistrations(appexPath, bundleID string) ([]string, error) {
	output, err := runCombined("/usr/bin/pluginkit", "-m", "-v", "-p", "com.apple.fskit.fsmodule")
	if err != nil {
		return nil, fmt.Errorf("list FSKit modules: %w\n%s", err, output)
	}
	var removed []string
	expectedPath := filepath.Clean(appexPath)
	for _, path := range stalePluginKitRegisteredPaths(output, expectedPath, bundleID) {
		if filepath.Clean(path) == expectedPath {
			continue
		}
		if removeOutput, removeErr := runCombined("/usr/bin/pluginkit", "-r", path); removeErr != nil {
			return removed, fmt.Errorf("remove stale FSKit module %s: %w\n%s", path, removeErr, removeOutput)
		}
		removed = append(removed, path)
	}
	return removed, nil
}

func stalePluginKitRegisteredPaths(output, expectedPath, bundleID string) []string {
	bundleIDs := append([]string{bundleID}, legacyFSKitBundleIDs...)
	seen := map[string]bool{}
	var paths []string
	for _, id := range bundleIDs {
		for _, path := range pluginKitRegisteredPaths(output, id) {
			cleanPath := cleanPluginKitPath(path)
			if cleanPath == cleanPluginKitPath(expectedPath) || seen[cleanPath] {
				continue
			}
			seen[cleanPath] = true
			paths = append(paths, cleanPath)
		}
	}
	return paths
}

func waitForPluginKitElection(appexPath, bundleID string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var lastOutput string
	var lastErr error
	for time.Now().Before(deadline) {
		output, err := runCombined("/usr/bin/pluginkit", "-m", "-v", "-p", "com.apple.fskit.fsmodule")
		lastOutput = output
		lastErr = err
		if err == nil && pluginKitOutputShowsEnabledPath(output, appexPath, bundleID) {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	if lastErr != nil {
		return fmt.Errorf("verify FSKit extension election for %s: %w\n%s", appexPath, lastErr, lastOutput)
	}
	return fmt.Errorf("FSKit extension election did not point at %s:\n%s", appexPath, lastOutput)
}

func pluginKitRegisteredPaths(output, bundleID string) []string {
	var paths []string
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if !strings.Contains(trimmed, bundleID) {
			continue
		}
		if path := pluginKitLinePath(trimmed); path != "" {
			paths = append(paths, cleanPluginKitPath(path))
		}
	}
	return paths
}

func pluginKitLinePath(line string) string {
	fields := strings.Fields(line)
	if len(fields) == 0 {
		return ""
	}
	candidate := fields[len(fields)-1]
	if !strings.HasPrefix(candidate, "/") {
		return ""
	}
	return cleanPluginKitPath(candidate)
}

func cleanPluginKitPath(value string) string {
	return path.Clean(value)
}

func pluginKitOutputShowsEnabledPath(output, appexPath, bundleID string) bool {
	cleanPath := cleanPluginKitPath(appexPath)
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.Contains(trimmed, bundleID) && strings.Contains(trimmed, cleanPath) {
			return strings.HasPrefix(trimmed, "+")
		}
	}
	return false
}

type fskitStatus struct {
	BundleID               string
	ExpectedPath           string
	Discovered             bool
	Enabled                bool
	ElectedPath            string
	ElectedMatchesBundled  bool
	StaleRegistrationCount int
}

func currentFSKitStatus() fskitStatus {
	appexPath, bundleID, ok := bundledFSKitExtensionPath()
	if !ok {
		bundleID = defaultBundleID
	}
	status := fskitStatus{
		BundleID:     bundleID,
		ExpectedPath: appexPath,
	}
	output, err := runCombined("/usr/bin/pluginkit", "-m", "-v", "-p", "com.apple.fskit.fsmodule")
	if err != nil {
		return status
	}
	status = fskitStatusFromPluginKitOutput(output, appexPath, bundleID)
	status.Enabled = status.Enabled && fskitModuleApproved(bundleID)
	return status
}

func fskitModuleApproved(bundleID string) bool {
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	path := filepath.Join(home, "Library", "Group Containers", "group.com.apple.fskit.settings", "enabledModules.plist")
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return strings.Contains(string(data), bundleID)
}

func fskitStatusFromPluginKitOutput(output, appexPath, bundleID string) fskitStatus {
	status := fskitStatus{
		BundleID:     bundleID,
		ExpectedPath: appexPath,
	}
	expectedPath := cleanPluginKitPath(appexPath)
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		isCurrent := strings.Contains(trimmed, bundleID)
		isLegacy := false
		if !isCurrent {
			for _, legacyID := range legacyFSKitBundleIDs {
				if strings.Contains(trimmed, legacyID) {
					isLegacy = true
					break
				}
			}
		}
		if !isCurrent && !isLegacy {
			continue
		}
		path := pluginKitLinePath(trimmed)
		if path == "" {
			continue
		}
		if isLegacy {
			status.StaleRegistrationCount++
			continue
		}
		status.Discovered = true
		if strings.HasPrefix(trimmed, "+") {
			status.Enabled = true
			status.ElectedPath = path
			status.ElectedMatchesBundled = cleanPluginKitPath(path) == expectedPath
		}
		if cleanPluginKitPath(path) != expectedPath {
			status.StaleRegistrationCount++
		}
	}
	return status
}

func bundledFSKitExtensionPath() (string, string, bool) {
	exe, err := os.Executable()
	if err != nil {
		return "", "", false
	}
	contentsDir, ok := hostAppContentsDir(filepath.Dir(exe))
	if !ok {
		return "", "", false
	}
	candidates := []struct {
		path     string
		bundleID string
	}{
		{filepath.Join(contentsDir, "Extensions", "SupadriveFilesystem.appex"), defaultBundleID},
	}
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate.path); err == nil {
			return candidate.path, candidate.bundleID, true
		}
	}
	return candidates[0].path, candidates[0].bundleID, true
}

func hostAppContentsDir(startDir string) (string, bool) {
	dir := filepath.Clean(startDir)
	for i := 0; i < 8; i++ {
		if filepath.Base(dir) == "Helpers" && filepath.Base(filepath.Dir(dir)) == "Contents" {
			return filepath.Dir(dir), true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return "", false
}

func requireFSKitApproved(state runtimeState) error {
	status := currentFSKitStatus()
	if status.Enabled {
		return nil
	}
	_ = appendRuntimeLog(state, "FSKit module not approved discovered=%t elected=%s approved=false", status.Discovered, status.ElectedPath)
	return fmt.Errorf("%s", fsKitPermissionRequiredMessage)
}

const fsKitPermissionRequiredMessage = "Supadrive Folder permission is off in macOS. Enable Supadrive under System Settings → General → Login Items & Extensions → File System Extensions, then connect again."

func shouldRetryMountAfterFSKitSettle(output string) bool {
	if strings.Contains(output, "is disabled") ||
		(strings.Contains(output, "Module ") && strings.Contains(output, "disabled")) {
		return false
	}
	return strings.Contains(output, "com.apple.extensionKit.errorDomain error 2") ||
		strings.Contains(output, "File system named supadrive not found") ||
		strings.Contains(output, "Unable to invoke task") ||
		strings.Contains(output, "Resource busy")
}

func clearMountPointForRetry(path string) error {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil
	}
	_ = forceUnmount(path)
	// Failed FSKit mounts often leave an empty /Volumes placeholder that is not
	// listed in the mount table but returns EBUSY on the next mount attempt.
	if !isListedInMountTable(path) {
		_ = removeEmptyMountPlaceholder(path)
	}
	if err := ensureMountDirectory(path); err != nil {
		return err
	}
	return nil
}

func terminateWedgedFSKitExtension(state runtimeState) error {
	output, err := runCombined("/usr/bin/killall", "SupadriveFilesystem")
	if err != nil {
		// killall exits 1 when no matching process exists.
		if strings.Contains(output, "No matching processes") || strings.TrimSpace(output) == "" {
			return nil
		}
		_ = appendRuntimeLog(state, "kill wedged SupadriveFilesystem failed error=%v output=%q", err, output)
		return err
	}
	_ = appendRuntimeLog(state, "terminated wedged SupadriveFilesystem processes before mount retry")
	time.Sleep(500 * time.Millisecond)
	return nil
}

func removeEmptyMountPlaceholder(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("mount path %s must be a real folder", path)
	}
	if !info.IsDir() {
		return fmt.Errorf("mount path %s exists and is not a folder", path)
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return fmt.Errorf("read mount path %s: %w", path, err)
	}
	if len(entries) > 0 {
		return nil
	}
	// Keep empty readable directories under /Volumes. Removing them forces another
	// administrator mkdir on the next connect/retry.
	return nil
}

func waitForFSKitAgentsToSettle(state runtimeState, attempt int) {
	_ = appendRuntimeLog(state, "waiting for FSKit and ExtensionKit to settle before mount retry attempt=%d", attempt)
	delay := 400 * time.Millisecond
	if attempt >= 3 {
		delay = time.Second
	}
	time.Sleep(delay)
}

func mountResourceURL(state runtimeState) string {
	displayName := volumeDisplayName(state)
	resource := url.URL{
		Scheme: "supadrive",
		Host:   "space",
		Path: "/" + strings.Join([]string{
			sanitizeResourceComponent(displayName),
			sanitizeResourceComponent(state.DeviceID),
			sanitizeResourceComponent(state.StartedAt),
		}, "/"),
	}
	query := resource.Query()
	query.Set("name", displayName)
	if volumeID := strings.TrimSpace(state.VolumeID); volumeID != "" {
		query.Set("id", volumeID)
	}
	// Encode spaces as %20. Default QueryEscape uses '+', and FSKit/Swift
	// URLComponents leave that literal so Finder shows Cross+Platform+Test.
	resource.RawQuery = strings.ReplaceAll(query.Encode(), "+", "%20")
	return resource.String()
}

func volumeDisplayName(state runtimeState) string {
	if name := strings.TrimSpace(state.VolumeName); name != "" {
		return name
	}
	if name := strings.TrimSpace(state.Workspace); name != "" {
		return name
	}
	return defaultSupportName
}

func productMountPath(displayName string) string {
	name := strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '/' || r == ':' || r < 0x20 {
			return '-'
		}
		return r
	}, displayName))
	if name == "" {
		name = defaultSupportName
	}
	return path.Join(defaultMountRoot, defaultSupportName, name)
}

func sanitizeResourceComponent(value string) string {
	value = strings.TrimSpace(value)
	return strings.Trim(strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z':
			return r
		case r >= 'A' && r <= 'Z':
			return r
		case r >= '0' && r <= '9':
			return r
		case r == '-' || r == '_' || r == '.':
			return r
		default:
			return '-'
		}
	}, value), "-")
}
