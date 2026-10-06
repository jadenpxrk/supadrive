package main

import (
	"os"
	"path/filepath"
	"strings"
)

func pinSpaceInFinder(state runtimeState) {
	iconPath, _ := bundledVolumeIconPath()
	pinFinderFavorite(state.MountPath, volumeDisplayName(state), iconPath)
}

func ensureVolumeIcon(mountPath string) {
	path := strings.TrimSpace(mountPath)
	if path == "" {
		return
	}
	iconPath, ok := bundledVolumeIconPath()
	if !ok {
		return
	}
	data, err := os.ReadFile(iconPath)
	if err != nil || len(data) == 0 {
		return
	}
	stageVolumeIconForFSKit(data)
	dest := filepath.Join(path, ".VolumeIcon.icns")
	if err := os.WriteFile(dest, data, 0o644); err != nil {
		return
	}
	// FinderInfo custom-icon bit (byte 8 = 0x04 => 0x0400). Required for Icon Services on FSKit.
	finderInfoHex := "0000000000000000040000000000000000000000000000000000000000000000"
	_, _ = runCombined("/usr/bin/xattr", "-wx", "com.apple.FinderInfo", finderInfoHex, path)
	_, _ = runCombined("/usr/bin/SetFile", "-a", "C", path)
	_, _ = runCombined("/usr/bin/chflags", "hidden", dest)
	_, _ = runCombined("/usr/bin/xattr", "-wx", "com.apple.FinderInfo", finderInfoHex, path)
	setFinderVolumeIcon(path, iconPath)
}

func stageBundledVolumeIcon() {
	iconPath, ok := bundledVolumeIconPath()
	if !ok {
		return
	}
	data, err := os.ReadFile(iconPath)
	if err != nil || len(data) == 0 {
		return
	}
	stageVolumeIconForFSKit(data)
}

func stageVolumeIconForFSKit(data []byte) {
	if len(data) == 0 {
		return
	}
	roots := make([]string, 0, 2)
	if fskitRoot, ok := fskitExtensionSupportRoot(); ok {
		roots = append(roots, fskitRoot)
	}
	if home, err := os.UserHomeDir(); err == nil {
		roots = append(roots, filepath.Join(home, "Library", "Application Support", "Supadrive"))
	}
	for _, root := range roots {
		if strings.TrimSpace(root) == "" {
			continue
		}
		if err := os.MkdirAll(root, 0o755); err != nil {
			continue
		}
		_ = os.WriteFile(filepath.Join(root, "VolumeIcon.icns"), data, 0o644)
	}
}

func bundledVolumeIconPath() (string, bool) {
	exe, err := os.Executable()
	if err != nil {
		return "", false
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	dir := filepath.Dir(exe)
	candidates := []string{
		filepath.Join(dir, "..", "Resources", "VolumeIcon.icns"),
		filepath.Join(dir, "..", "..", "..", "..", "Resources", "VolumeIcon.icns"),
		filepath.Join(dir, "..", "Resources", "AppIcon.icns"),
		filepath.Join(dir, "..", "..", "..", "..", "Resources", "AppIcon.icns"),
	}
	for _, candidate := range candidates {
		cleaned := filepath.Clean(candidate)
		info, err := os.Stat(cleaned)
		if err == nil && info.Mode().IsRegular() {
			return cleaned, true
		}
	}
	return "", false
}

func cleanSystemCommandEnv() []string {
	home, _ := os.UserHomeDir()
	user := os.Getenv("USER")
	if user == "" {
		user = os.Getenv("LOGNAME")
	}
	env := []string{
		"PATH=/usr/bin:/bin:/usr/sbin:/sbin",
		"TMPDIR=" + os.TempDir(),
	}
	if home != "" {
		env = append(env, "HOME="+home)
	}
	if user != "" {
		env = append(env, "USER="+user, "LOGNAME="+user)
	}
	if shell := os.Getenv("SHELL"); shell != "" {
		env = append(env, "SHELL="+shell)
	}
	return env
}

func defaultDataRoot() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return filepath.Join(os.TempDir(), defaultSupportName)
	}
	return filepath.Join(home, "Library", "Containers", defaultBundleID, "Data", "Library", "Application Support", defaultSupportName)
}

func defaultSyncHelperPath() string {
	exe, err := os.Executable()
	if err != nil {
		return "supadrive-sync"
	}
	dir := filepath.Dir(exe)
	return filepath.Join(dir, "supadrive-sync")
}
