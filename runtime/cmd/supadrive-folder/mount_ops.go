package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func waitForNamespace(path, deviceID string, timeout time.Duration) error {
	return waitForNamespaceAfter(path, deviceID, time.Time{}, timeout)
}

func namespaceReady(path, deviceID string, modifiedAfter time.Time) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var namespace namespaceConfig
	if json.Unmarshal(data, &namespace) != nil || namespace.DeviceID != deviceID {
		return false
	}
	if modifiedAfter.IsZero() {
		return true
	}
	info, err := os.Stat(path)
	return err == nil && info.ModTime().After(modifiedAfter)
}

func namespaceHasListedFiles(path string) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var namespace namespaceConfig
	if json.Unmarshal(data, &namespace) != nil {
		return false
	}
	return len(namespace.Files) > 0
}

func waitForNamespaceAfter(path, deviceID string, modifiedAfter time.Time, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if namespaceReady(path, deviceID, modifiedAfter) {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("namespace did not populate within %s: %s", timeout, path)
}

func namespaceModificationTime(path string) time.Time {
	info, err := os.Stat(path)
	if err != nil {
		return time.Time{}
	}
	return info.ModTime()
}

func ensureMountDirectory(path string) error {
	if err := clearDeadMount(path); err != nil {
		return err
	}
	if err := os.MkdirAll(path, 0o755); err != nil {
		return fmt.Errorf("create mount path %s: %w", path, err)
	}
	return nil
}

func isListedInMountTable(path string) bool {
	output, err := exec.Command("mount").Output()
	if err != nil {
		return false
	}
	mountOutput := string(output)
	for _, candidate := range mountPathCandidates(path) {
		needle := " on " + candidate + " "
		if strings.Contains(mountOutput, needle) {
			return true
		}
	}
	return false
}

func clearDeadMount(path string) error {
	path = strings.TrimSpace(path)
	if path == "" || !isListedInMountTable(path) {
		return nil
	}
	if _, err := os.ReadDir(path); err == nil {
		return nil
	}
	return forceUnmount(path)
}

func forceUnmount(path string) error {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil
	}
	unmountPath := mountedPathFor(path)
	if output, err := runCombined("umount", "-f", unmountPath); err == nil {
		return nil
	} else {
		if output2, err2 := runCombined("/usr/sbin/diskutil", "unmount", "force", unmountPath); err2 == nil {
			return nil
		} else {
			return fmt.Errorf("force unmount %s: %w\n%s\n%s", unmountPath, err2, output, output2)
		}
	}
}

func isMounted(path string) bool {
	output, err := exec.Command("mount").Output()
	if err != nil {
		return false
	}
	mountOutput := string(output)
	for _, candidate := range mountPathCandidates(path) {
		needle := " on " + candidate + " "
		if !strings.Contains(mountOutput, needle) {
			continue
		}
		// Dead FSKit mounts stay in the mount table after the module is disabled.
		// Treat I/O failures as not mounted so product status can recover.
		if _, err := os.ReadDir(candidate); err != nil {
			return false
		}
		return true
	}
	return false
}

func mountedPathFor(path string) string {
	output, err := exec.Command("mount").Output()
	if err != nil {
		return path
	}
	mountOutput := string(output)
	for _, candidate := range mountPathCandidates(path) {
		needle := " on " + candidate + " "
		if strings.Contains(mountOutput, needle) {
			return candidate
		}
	}
	return path
}

func mountPathCandidates(path string) []string {
	candidates := []string{path}
	if resolved, err := filepath.EvalSymlinks(path); err == nil && resolved != path {
		candidates = append(candidates, resolved)
	}
	return candidates
}

func readExistingWatcherPID(state runtimeState) int {
	current, err := readState(state.DataRoot)
	if err != nil {
		return 0
	}
	return current.SyncWatcherPID
}

func stopDuplicateSyncWatchers(state runtimeState, keepPID int) {
	output, err := exec.Command("ps", "-axo", "pid=,command=").Output()
	if err != nil {
		_ = appendRuntimeLog(state, "list sync watchers failed: %v", err)
		return
	}
	for _, line := range strings.Split(string(output), "\n") {
		pid, command, ok := parsePSPIDCommand(line)
		if !ok || pid == keepPID {
			continue
		}
		if syncWatcherTargetsNamespace(command, state.NamespacePath) {
			_ = appendRuntimeLog(state, "stopping duplicate sync watcher pid=%d command=%s", pid, command)
			stopProcessGroup(pid)
		}
	}
}

func parsePSPIDCommand(line string) (int, string, bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return 0, "", false
	}
	fields := strings.Fields(trimmed)
	if len(fields) < 2 {
		return 0, "", false
	}
	pid, err := strconv.Atoi(fields[0])
	if err != nil {
		return 0, "", false
	}
	command := strings.TrimSpace(strings.TrimPrefix(trimmed, fields[0]))
	if command == "" {
		return 0, "", false
	}
	return pid, command, true
}

func syncWatcherTargetsNamespace(command, namespacePath string) bool {
	return strings.Contains(command, "supadrive-sync watch") &&
		strings.Contains(command, "--out "+namespacePath)
}

func writeState(state runtimeState) error {
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(filepath.Join(state.DataRoot, "RuntimeState.json"), data, 0o600)
}

const startInProgressStaleAfter = 5 * time.Minute

func startInProgressPath(dataRoot string) string {
	return filepath.Join(dataRoot, "StartInProgress")
}

func markStartInProgress(dataRoot string) error {
	return os.WriteFile(startInProgressPath(dataRoot), []byte(time.Now().UTC().Format(time.RFC3339Nano)+"\n"), 0o600)
}

func clearStartInProgress(dataRoot string) {
	_ = os.Remove(startInProgressPath(dataRoot))
}

func isStartInProgress(dataRoot string) bool {
	path := startInProgressPath(dataRoot)
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	stamped, parseErr := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(data)))
	if parseErr != nil {
		info, statErr := os.Stat(path)
		if statErr != nil {
			return false
		}
		stamped = info.ModTime()
	}
	if time.Since(stamped) > startInProgressStaleAfter {
		clearStartInProgress(dataRoot)
		return false
	}
	return true
}

func clearOrphanedSyncWatcher(state *runtimeState) bool {
	if state == nil || state.SyncWatcherPID <= 0 || !isProcessAlive(state.SyncWatcherPID) {
		return false
	}
	if isMounted(state.MountPath) || isStartInProgress(state.DataRoot) {
		return false
	}
	_ = appendRuntimeLog(*state, "clearing orphaned sync watcher pid=%d mountPath=%s", state.SyncWatcherPID, state.MountPath)
	stopProcessGroup(state.SyncWatcherPID)
	state.SyncWatcherPID = 0
	state.SyncWatcherCommand = ""
	_ = writeState(*state)
	clearActiveMountPath(*state)
	return true
}

func readState(dataRoot string) (runtimeState, error) {
	data, err := os.ReadFile(filepath.Join(dataRoot, "RuntimeState.json"))
	if err != nil {
		return runtimeState{}, fmt.Errorf("read runtime state: %w", err)
	}
	var state runtimeState
	if err := json.Unmarshal(data, &state); err != nil {
		return runtimeState{}, fmt.Errorf("decode runtime state: %w", err)
	}
	return state, nil
}

func appendRuntimeLog(state runtimeState, format string, args ...any) error {
	if err := os.MkdirAll(state.LogRoot, 0o700); err != nil {
		return err
	}
	line := time.Now().UTC().Format(time.RFC3339Nano) + " " + fmt.Sprintf(format, args...) + "\n"
	return appendFile(filepath.Join(state.LogRoot, "runtime.log"), line)
}

func appendFile(path, line string) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = file.WriteString(line)
	return err
}

func runCombined(name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Env = cleanSystemCommandEnv()
	output, err := cmd.CombinedOutput()
	return string(output), err
}
