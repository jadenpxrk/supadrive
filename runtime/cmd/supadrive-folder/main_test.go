package main

import (
	"bytes"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHostAppContentsDir(t *testing.T) {
	tests := []struct {
		name string
		dir  string
		want string
		ok   bool
	}{
		{
			name: "top-level helper",
			dir:  "/Applications/Supadrive.app/Contents/Helpers",
			want: "/Applications/Supadrive.app/Contents",
			ok:   true,
		},
		{
			name: "nested filesystem helper app",
			dir:  "/Applications/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS",
			want: "/Applications/Supadrive.app/Contents",
			ok:   true,
		},
		{
			name: "not bundled",
			dir:  "/usr/local/bin",
			ok:   false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := hostAppContentsDir(tt.dir)
			if ok != tt.ok {
				t.Fatalf("ok=%v, want %v", ok, tt.ok)
			}
			if ok && filepath.Clean(got) != filepath.Clean(tt.want) {
				t.Fatalf("hostAppContentsDir()=%q, want %q", got, tt.want)
			}
		})
	}
}

func TestWatcherCommandSupportsLocalWrites(t *testing.T) {
	writeManifest := "/Users/example/Library/Application Support/Supadrive/Devices/device-a/WriteManifest.local.json"
	current := "/Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --write-manifest " + writeManifest + " --interval 1s"
	if !watcherCommandSupportsLocalWrites(current, writeManifest) {
		t.Fatal("expected current watcher command to support local writes")
	}

	stale := "/Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --interval 1s"
	if watcherCommandSupportsLocalWrites(stale, writeManifest) {
		t.Fatal("expected stale watcher command without write manifest to be rejected")
	}
}

func TestValidateCacheRootOverride(t *testing.T) {
	dir := t.TempDir()
	if err := validateCacheRootOverride(dir); err != nil {
		t.Fatalf("writable directory rejected: %v", err)
	}
	if err := validateCacheRootOverride("relative/cache"); err == nil {
		t.Fatal("relative path must be rejected")
	}
	if err := validateCacheRootOverride(filepath.Join(dir, "missing")); err == nil {
		t.Fatal("missing directory must be rejected")
	}
	file := filepath.Join(dir, "file")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := validateCacheRootOverride(file); err == nil {
		t.Fatal("plain file must be rejected")
	}
}

func TestCacheRootForOverrideScopesBySpaceAndDevice(t *testing.T) {
	got := cacheRootForOverride("/Users/ava/SupadriveCache", "space one", "mac-1")
	want := filepath.Join("/Users/ava/SupadriveCache", "Spaces", "space-one", "Devices", "mac-1", "cache")
	if got != want {
		t.Fatalf("cacheRootForOverride = %q, want %q", got, want)
	}
	legacy := cacheRootForOverride("/Users/ava/SupadriveCache", "", "mac-1")
	if legacy != filepath.Join("/Users/ava/SupadriveCache", "Devices", "mac-1", "cache") {
		t.Fatalf("legacy cacheRootForOverride = %q", legacy)
	}
}

func TestMountFSKitArgsAreBrowseable(t *testing.T) {
	got := mountFSKitArgs("supadrive://space/test", "/Volumes/Client Footage", "Client Footage")
	want := []string{"-v", "-F", "-t", "supadrive", "-o", "browse,local,volname=Client Footage", "supadrive://space/test", "/Volumes/Client Footage"}
	if strings.Join(got, "\x00") != strings.Join(want, "\x00") {
		t.Fatalf("mount args = %#v, want %#v", got, want)
	}
}

func TestShouldRetryMountAfterFSKitSettle(t *testing.T) {
	retryable := []string{
		"mount: File system named supadrive not found\n",
		"com.apple.extensionKit.errorDomain error 2.",
		"mount: Unable to invoke task\n",
		"Resource busy\n",
	}
	for _, output := range retryable {
		if !shouldRetryMountAfterFSKitSettle(output) {
			t.Fatalf("expected retry for %q", output)
		}
	}
	if shouldRetryMountAfterFSKitSettle("Module com.jaehyeongpark.supadrive.filesystem is disabled!\n") {
		t.Fatal("disabled module should not retry")
	}
}

func TestRemoveEmptyMountPlaceholder(t *testing.T) {
	root := t.TempDir()
	empty := filepath.Join(root, "empty")
	if err := os.Mkdir(empty, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := removeEmptyMountPlaceholder(empty); err != nil {
		t.Fatalf("remove empty: %v", err)
	}
	if _, err := os.Lstat(empty); err != nil {
		t.Fatalf("expected empty readable mount dir kept: %v", err)
	}

	filled := filepath.Join(root, "filled")
	if err := os.Mkdir(filled, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filled, "keep.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := removeEmptyMountPlaceholder(filled); err != nil {
		t.Fatalf("filled placeholder: %v", err)
	}
	if _, err := os.Lstat(filled); err != nil {
		t.Fatalf("expected filled directory kept: %v", err)
	}
}

func TestProductMountPathUsesFilespaceName(t *testing.T) {
	if got := productMountPath("Home"); got != "/Volumes/Supadrive/Home" {
		t.Fatalf("productMountPath(Home) = %q", got)
	}
	if got := productMountPath("Client Footage"); got != "/Volumes/Supadrive/Client Footage" {
		t.Fatalf("productMountPath(Client Footage) = %q", got)
	}
	if got := productMountPath("   "); got != "/Volumes/Supadrive/Supadrive" {
		t.Fatalf("productMountPath(empty) = %q", got)
	}
}

func TestBuildStateScopesFSKitStateByVolumeID(t *testing.T) {
	left := buildState("device-a", "Projects", "/Volumes/Supadrive/Projects--space-a", t.TempDir(), "space-a")
	right := buildState("device-a", "Archive", "/Volumes/Supadrive/Archive--space-b", t.TempDir(), "space-b")

	if left.NamespacePath == right.NamespacePath {
		t.Fatalf("namespace paths must be independent: %q", left.NamespacePath)
	}
	if !strings.Contains(left.NamespacePath, filepath.Join("Spaces", "space-a", "Namespace.local.json")) {
		t.Fatalf("left namespace path = %q", left.NamespacePath)
	}
	if !strings.Contains(right.WriteManifestPath, filepath.Join("Spaces", "space-b", "Devices", "device-a", "WriteManifest.local.json")) {
		t.Fatalf("right write manifest path = %q", right.WriteManifestPath)
	}
}

func TestMountOptionValueRemovesCommaSeparator(t *testing.T) {
	if got := mountOptionValue("Client, Footage", "Supadrive"); got != "Client  Footage" {
		t.Fatalf("mount option value = %q", got)
	}
	if got := mountOptionValue("   ", "Supadrive"); got != "Supadrive" {
		t.Fatalf("mount option fallback = %q", got)
	}
}

func TestVolumeDisplayNamePrefersExplicitVolumeName(t *testing.T) {
	state := runtimeState{Workspace: "Workspace", VolumeName: "Home"}
	if got := volumeDisplayName(state); got != "Home" {
		t.Fatalf("volumeDisplayName = %q, want Home", got)
	}
	state.VolumeName = ""
	if got := volumeDisplayName(state); got != "Workspace" {
		t.Fatalf("volumeDisplayName fallback = %q, want Workspace", got)
	}
	state.Workspace = ""
	if got := volumeDisplayName(state); got != defaultSupportName {
		t.Fatalf("volumeDisplayName empty = %q, want %q", got, defaultSupportName)
	}
}

func TestMountResourceURLIncludesDisplayName(t *testing.T) {
	dataRoot := t.TempDir()
	state := buildState("device-a", "Client Footage", "", dataRoot, "6e7dc327-62fd-4821-a04d-cabda4ea8882")
	if state.MountPath != "/Volumes/Supadrive/Client Footage" {
		t.Fatalf("mount path = %q, want /Volumes/Supadrive/Client Footage", state.MountPath)
	}
	got := mountResourceURL(state)
	parsed, err := url.Parse(got)
	if err != nil {
		t.Fatalf("parse mount resource: %v", err)
	}
	if parsed.Scheme != "supadrive" {
		t.Fatalf("mount resource scheme = %q, want supadrive", parsed.Scheme)
	}
	if parsed.Host != "space" {
		t.Fatalf("mount resource host = %q, want space", parsed.Host)
	}
	if !strings.HasPrefix(parsed.Path, "/Client-Footage/device-a/") {
		t.Fatalf("mount resource path = %q, want workspace and device", parsed.Path)
	}
	if parsed.Query().Get("name") != "Client Footage" {
		t.Fatalf("display name = %q, want Client Footage", parsed.Query().Get("name"))
	}
	if parsed.Query().Get("id") != state.VolumeID {
		t.Fatalf("volume id = %q, want %q", parsed.Query().Get("id"), state.VolumeID)
	}
	if strings.Contains(parsed.RawQuery, "+") {
		t.Fatalf("raw query = %q, want spaces encoded as %%20 not +", parsed.RawQuery)
	}
	if !strings.Contains(parsed.RawQuery, "name=Client%20Footage") {
		t.Fatalf("raw query = %q, want name=Client%%20Footage", parsed.RawQuery)
	}
}

func TestBuildStateTargetsFSKitDeviceWriteManifest(t *testing.T) {
	state := buildState("device-a", "Client Footage", "", t.TempDir())
	want := filepath.Join(state.DeviceRoot, "WriteManifest.local.json")
	if state.WriteManifestPath != want {
		t.Fatalf("write manifest path = %q, want %q", state.WriteManifestPath, want)
	}
}

func TestWatcherCommandMatchesStorageGrantStart(t *testing.T) {
	writeManifest := "/Users/example/Library/Application Support/Supadrive/Devices/device-a/WriteManifest.local.json"
	required := requiredWatcherCommandParts("https://api.supadrive.app", "team-a", "workspace-a", "filespace-a")
	current := "/Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --write-manifest " + writeManifest + " --api-base-url https://api.supadrive.app --team-id team-a --workspace-id workspace-a --file-space-id filespace-a --interval 1s"
	if !watcherCommandMatchesStart(current, writeManifest, required) {
		t.Fatal("expected current grant watcher command to match")
	}

	stale := "/Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --write-manifest " + writeManifest + " --interval 1s"
	if watcherCommandMatchesStart(stale, writeManifest, required) {
		t.Fatal("expected watcher without storage grant args to be rejected")
	}

	if !watcherCommandMatchesStart(stale, writeManifest, nil) {
		t.Fatal("expected non-grant watcher command to match when no grant args are required")
	}
}

func TestParsePSPIDCommand(t *testing.T) {
	pid, command, ok := parsePSPIDCommand("  72165 /Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --out /Users/example/Library/Application Support/Supadrive/Namespace.local.json")
	if !ok {
		t.Fatal("expected ps line to parse")
	}
	if pid != 72165 {
		t.Fatalf("pid = %d, want 72165", pid)
	}
	if command != "/Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --out /Users/example/Library/Application Support/Supadrive/Namespace.local.json" {
		t.Fatalf("command = %q", command)
	}

	if _, _, ok := parsePSPIDCommand("not-a-pid supadrive-sync watch"); ok {
		t.Fatal("expected nonnumeric pid to be rejected")
	}
}

func TestSyncWatcherTargetsNamespace(t *testing.T) {
	namespacePath := "/Users/example/Library/Application Support/Supadrive/Namespace.local.json"
	command := "/Applications/Supadrive.app/Contents/Helpers/supadrive-sync watch --device-id mac --out " + namespacePath + " --interval 1s"
	if !syncWatcherTargetsNamespace(command, namespacePath) {
		t.Fatal("expected watcher for namespace to match")
	}

	otherNamespace := "/Users/example/Library/Application Support/Supadrive/Other.local.json"
	if syncWatcherTargetsNamespace(command, otherNamespace) {
		t.Fatal("expected watcher for a different namespace to be rejected")
	}

	nonWatcher := "/Applications/Supadrive.app/Contents/MacOS/Electron --out " + namespacePath
	if syncWatcherTargetsNamespace(nonWatcher, namespacePath) {
		t.Fatal("expected non-watcher command to be rejected")
	}
}

func TestShouldStopWatcherOnStartFailure(t *testing.T) {
	if !shouldStopWatcherOnStartFailure(false, 1234) {
		t.Fatal("new watcher should be stopped when start fails")
	}
	if shouldStopWatcherOnStartFailure(true, 1234) {
		t.Fatal("reused watcher should not be stopped when start fails")
	}
	if shouldStopWatcherOnStartFailure(false, 0) {
		t.Fatal("missing watcher pid should not be stopped")
	}
}

func TestShouldRefreshMountedPathWhenDeviceChanges(t *testing.T) {
	current := runtimeState{DeviceID: "supadrive-device-local", Workspace: "Editorial", MountPath: "/Volumes/Editorial"}
	next := runtimeState{DeviceID: "mac-supadrive", Workspace: "Editorial", MountPath: "/Volumes/Editorial"}
	if !shouldRefreshMountedPath(current, nil, next) {
		t.Fatal("expected existing mount to refresh when device ID changes")
	}

	next.DeviceID = current.DeviceID
	next.Workspace = "Reviews"
	next.MountPath = "/Volumes/Reviews"
	if !shouldRefreshMountedPath(current, nil, next) {
		t.Fatal("expected existing mount to refresh when workspace/path changes")
	}

	next.Workspace = current.Workspace
	next.MountPath = current.MountPath
	if shouldRefreshMountedPath(current, nil, next) {
		t.Fatal("same device ID and workspace should keep existing mount")
	}

	current.VolumeName = ""
	next.VolumeName = "Editorial"
	if !shouldRefreshMountedPath(current, nil, next) {
		t.Fatal("expected existing mount to refresh when old state has no volume name")
	}
}

func TestPluginKitOutputShowsEnabledPathUsesBundleID(t *testing.T) {
	appex := "/Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex"
	output := `
     dev.supadrive.Other.FileSystem(1.0) ABC /Applications/Other.app/Contents/Extensions/Other.appex
   + com.jaehyeongpark.supadrive.filesystem(1.0) DEF /Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
`
	if !pluginKitOutputShowsEnabledPath(output, appex, defaultBundleID) {
		t.Fatal("expected enabled Supadrive filesystem path to be detected")
	}
	if pluginKitOutputShowsEnabledPath(output, appex, "dev.supadrive.Other.FileSystem") {
		t.Fatal("expected wrong bundle ID to be rejected")
	}
}

func TestPluginKitRegisteredPathsFindsOnlySupadriveBundle(t *testing.T) {
	output := `
     com.apple.fskit.exfat((null)) 501DEC6B /System/Library/ExtensionKit/Extensions/com.apple.fskit.exfat.appex
+    com.jaehyeongpark.supadrive.filesystem(0.1) A0ACC855 /Users/me/Library/Developer/Xcode/DerivedData/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
     com.example.apple-samplecode.Passthrough.SupadriveProbe.AppEx(1.0) 672B137F /Applications/PassthroughFSKitSample.app/Contents/Extensions/PassthroughAppEx.appex
     com.jaehyeongpark.supadrive.filesystem(0.1) DEF /Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
`
	got := pluginKitRegisteredPaths(output, defaultBundleID)
	want := []string{
		"/Users/me/Library/Developer/Xcode/DerivedData/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex",
		"/Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex",
	}
	if len(got) != len(want) {
		t.Fatalf("registered paths = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("registered path %d = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestStalePluginKitRegisteredPathsIncludesLegacyProofBundle(t *testing.T) {
	expected := "/Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex"
	output := `
     dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe(0.1) E83038AE /Applications/Supadrive.app/Contents/Extensions/SupadriveFSKitRuntimeProbe.appex
     com.jaehyeongpark.supadrive.filesystem(0.1) OLD /Users/me/Library/Developer/Xcode/DerivedData/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
+    com.jaehyeongpark.supadrive.filesystem(0.1) NEW /Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
`
	got := stalePluginKitRegisteredPaths(output, expected, defaultBundleID)
	want := []string{
		"/Users/me/Library/Developer/Xcode/DerivedData/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex",
		"/Applications/Supadrive.app/Contents/Extensions/SupadriveFSKitRuntimeProbe.appex",
	}
	if len(got) != len(want) {
		t.Fatalf("stale paths = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("stale path %d = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestFSKitStatusFromPluginKitOutput(t *testing.T) {
	expected := "/Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex"
	output := `
     com.apple.fskit.exfat((null)) 501DEC6B /System/Library/ExtensionKit/Extensions/com.apple.fskit.exfat.appex
     com.jaehyeongpark.supadrive.filesystem(0.1) OLD /Users/me/Library/Developer/Xcode/DerivedData/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
+    com.jaehyeongpark.supadrive.filesystem(0.1) NEW /Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
`
	status := fskitStatusFromPluginKitOutput(output, expected, defaultBundleID)
	if !status.Discovered || !status.Enabled || !status.ElectedMatchesBundled {
		t.Fatalf("status = %#v, want discovered/enabled/matching", status)
	}
	if status.ElectedPath != expected {
		t.Fatalf("elected path = %q, want %q", status.ElectedPath, expected)
	}
	if status.StaleRegistrationCount != 1 {
		t.Fatalf("stale count = %d, want 1", status.StaleRegistrationCount)
	}
}

func TestFSKitStatusFromPluginKitOutputCountsLegacyProofRegistration(t *testing.T) {
	expected := "/Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex"
	output := `
     dev.supadrive.fskit.runtime-probe-host.SupadriveFSKitRuntimeProbe(0.1) E83038AE /Applications/Supadrive.app/Contents/Extensions/SupadriveFSKitRuntimeProbe.appex
+    com.jaehyeongpark.supadrive.filesystem(0.1) NEW /Applications/Supadrive.app/Contents/Extensions/SupadriveFilesystem.appex
`
	status := fskitStatusFromPluginKitOutput(output, expected, defaultBundleID)
	if !status.Discovered || !status.Enabled || !status.ElectedMatchesBundled {
		t.Fatalf("status = %#v, want discovered/enabled/matching", status)
	}
	if status.StaleRegistrationCount != 1 {
		t.Fatalf("stale count = %d, want 1", status.StaleRegistrationCount)
	}
}

func TestStatusWithoutRuntimeStateStillReportsProductState(t *testing.T) {
	dir := t.TempDir()
	var stdout bytes.Buffer
	oldStdout := os.Stdout
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = writer
	runErr := runStatus([]string{"--data-root", dir})
	_ = writer.Close()
	os.Stdout = oldStdout
	if _, err := stdout.ReadFrom(reader); err != nil {
		t.Fatal(err)
	}
	if runErr != nil {
		t.Fatal(runErr)
	}
	output := stdout.String()
	for _, marker := range []string{
		"stateLoaded=false",
		"mountPath=/Volumes/Supadrive",
		"mounted=false",
		"fskitBundleID=com.jaehyeongpark.supadrive.filesystem",
		"fskitDiscovered=",
		"fskitEnabled=",
		"fskitElectedMatchesBundled=",
	} {
		if !strings.Contains(output, marker) {
			t.Fatalf("status output missing %q:\n%s", marker, output)
		}
	}
}

func TestIsStartInProgressExpiresStaleMarker(t *testing.T) {
	dir := t.TempDir()
	path := startInProgressPath(dir)
	stale := time.Now().UTC().Add(-startInProgressStaleAfter - time.Minute).Format(time.RFC3339Nano)
	if err := os.WriteFile(path, []byte(stale+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if isStartInProgress(dir) {
		t.Fatal("stale StartInProgress should not count as connecting")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("stale StartInProgress should be removed")
	}
}

func TestIsStartInProgressKeepsFreshMarker(t *testing.T) {
	dir := t.TempDir()
	if err := markStartInProgress(dir); err != nil {
		t.Fatal(err)
	}
	if !isStartInProgress(dir) {
		t.Fatal("fresh StartInProgress should count as connecting")
	}
}

func TestDefaultWriteObjectPrefixFollowsControlKey(t *testing.T) {
	got := defaultWriteObjectPrefix("_supadrive/control/workspaces/supadrive-workspace/namespace.json")
	want := "_supadrive/control/workspaces/supadrive-workspace/objects"
	if got != want {
		t.Fatalf("defaultWriteObjectPrefix = %q, want %q", got, want)
	}
}

func TestPendingWriteStatus(t *testing.T) {
	dir := t.TempDir()
	writePath := filepath.Join(dir, "WriteManifest.local.json")
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeData := []byte(`{"schemaVersion":1,"files":[{"path":"/media/a.mp4","logicalSizeBytes":10},{"path":"media/b.mp4","logicalSizeBytes":32}]}`)
	if err := os.WriteFile(writePath, writeData, 0o600); err != nil {
		t.Fatal(err)
	}
	namespaceData := []byte(`{"schemaVersion":1,"files":[{"path":"/media/a.mp4","chunks":[{"length":4,"status":"available"}]},{"path":"/media/b.mp4","chunks":[{"length":7,"status":"available"},{"length":3,"status":"pending"}]}]}`)
	if err := os.WriteFile(namespacePath, namespaceData, 0o600); err != nil {
		t.Fatal(err)
	}
	status := pendingWriteStatus(writePath, namespacePath)
	if status.Count != 2 || status.LogicalBytes != 42 || status.UploadedBytes != 11 {
		t.Fatalf("pendingWriteStatus = %#v, want count=2 logical=42 uploaded=11", status)
	}
}

func TestListSpaceFilesSkipsVolumeMetaAndSorts(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	namespaceData := []byte(`{"schemaVersion":1,"files":[{"path":"/docs/B.pdf","logicalSizeBytes":20,"type":"application/pdf"},{"path":"/.VolumeIcon.icns","logicalSizeBytes":100},{"path":"/._hidden","logicalSizeBytes":1},{"path":"/.DS_Store","logicalSizeBytes":12},{"path":"/docs/a.txt","chunks":[{"length":5,"status":"available"}]}]}`)
	if err := os.WriteFile(namespacePath, namespaceData, 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := listSpaceFiles(namespacePath, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Files) != 2 {
		t.Fatalf("list.Files = %#v, want 2 entries", list.Files)
	}
	if list.Files[0].Path != "/docs/a.txt" || list.Files[0].LogicalSizeBytes != 5 {
		t.Fatalf("first file = %#v, want /docs/a.txt size 5", list.Files[0])
	}
	if list.Files[1].Path != "/docs/B.pdf" || list.Files[1].LogicalSizeBytes != 20 || list.Files[1].Type != "application/pdf" {
		t.Fatalf("second file = %#v, want /docs/B.pdf", list.Files[1])
	}
}

func TestListSpaceFilesMissingNamespace(t *testing.T) {
	list, err := listSpaceFiles(filepath.Join(t.TempDir(), "missing.json"), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Files) != 0 {
		t.Fatalf("missing namespace should return empty list, got %#v", list.Files)
	}
}

func TestListSpaceFilesOmitsPendingDeletes(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	namespaceData := []byte(`{"schemaVersion":1,"files":[{"path":"/keep.txt","logicalSizeBytes":4},{"path":"/gone.txt","logicalSizeBytes":5},{"path":"/folder/child.txt","logicalSizeBytes":6}]}`)
	if err := os.WriteFile(namespacePath, namespaceData, 0o600); err != nil {
		t.Fatal(err)
	}
	manifestData := []byte(`{"schemaVersion":1,"files":[{"operation":"delete","path":"/gone.txt"},{"operation":"delete","path":"/folder"},{"operation":"upsert","path":"/other.txt","logicalSizeBytes":1}]}`)
	if err := os.WriteFile(writeManifestPath, manifestData, 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := listSpaceFiles(namespacePath, writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Files) != 2 || list.Files[0].Path != "/keep.txt" || list.Files[1].Path != "/other.txt" {
		t.Fatalf("list.Files = %#v, want /keep.txt and pending /other.txt", list.Files)
	}
}

func TestListSpaceFilesIncludesPendingCreates(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	writeManifestPath := filepath.Join(dir, "WriteManifest.local.json")
	if err := os.WriteFile(namespacePath, []byte(`{"schemaVersion":1,"files":[{"path":"/keep.txt","logicalSizeBytes":4}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	manifestData := []byte(`{"schemaVersion":1,"files":[{"operation":"create","path":"/clip.mp4","logicalSizeBytes":150000000,"type":"video/mp4"},{"operation":"delete","path":"/gone.txt"}]}`)
	if err := os.WriteFile(writeManifestPath, manifestData, 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := listSpaceFiles(namespacePath, writeManifestPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Files) != 2 {
		t.Fatalf("list.Files = %#v, want keep.txt and clip.mp4", list.Files)
	}
	if list.Files[0].Path != "/clip.mp4" || list.Files[0].LogicalSizeBytes != 150000000 {
		t.Fatalf("first file = %#v, want /clip.mp4", list.Files[0])
	}
	if list.Files[1].Path != "/keep.txt" {
		t.Fatalf("second file = %#v, want /keep.txt", list.Files[1])
	}
}

func TestNamespaceHasListedFilesIgnoresEmptyPlaceholders(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	if namespaceHasListedFiles(namespacePath) {
		t.Fatal("missing namespace should not count as listed files")
	}
	empty := []byte(`{"schemaVersion":1,"workspace":"cached","deviceID":"device-a","files":[]}`)
	if err := os.WriteFile(namespacePath, empty, 0o600); err != nil {
		t.Fatal(err)
	}
	if namespaceHasListedFiles(namespacePath) {
		t.Fatal("empty placeholder should not skip waiting for the first real tree")
	}
	populated := []byte(`{"schemaVersion":1,"workspace":"cached","deviceID":"device-a","files":[{"path":"/clip.mp4","logicalSizeBytes":12}]}`)
	if err := os.WriteFile(namespacePath, populated, 0o600); err != nil {
		t.Fatal(err)
	}
	if !namespaceHasListedFiles(namespacePath) {
		t.Fatal("populated namespace should count as listed files")
	}
}

func TestNamespaceReadyUsesExistingLocalTree(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	data := []byte(`{"schemaVersion":1,"workspace":"cached","deviceID":"device-a","files":[]}`)
	if err := os.WriteFile(namespacePath, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if !namespaceReady(namespacePath, "device-a", time.Time{}) {
		t.Fatal("existing namespace should be mountable without waiting for a rewrite")
	}
	if namespaceReady(namespacePath, "device-b", time.Time{}) {
		t.Fatal("namespace for another device should not be treated as ready")
	}
}

func TestWaitForNamespaceAcceptsEmptyFilespace(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	data := []byte(`{"schemaVersion":1,"workspace":"empty","deviceID":"device-a","files":[]}`)
	if err := os.WriteFile(namespacePath, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := waitForNamespace(namespacePath, "device-a", 10*time.Millisecond); err != nil {
		t.Fatalf("empty namespace should be mountable: %v", err)
	}
}

func TestWaitForNamespaceAfterWaitsForFreshSync(t *testing.T) {
	dir := t.TempDir()
	namespacePath := filepath.Join(dir, "Namespace.local.json")
	old := []byte(`{"schemaVersion":1,"workspace":"old","deviceID":"device-a","files":[]}`)
	if err := os.WriteFile(namespacePath, old, 0o600); err != nil {
		t.Fatal(err)
	}
	baseline := namespaceModificationTime(namespacePath)

	if err := waitForNamespaceAfter(namespacePath, "device-a", baseline, 20*time.Millisecond); err == nil {
		t.Fatal("expected unchanged namespace to remain unready")
	}

	updated := []byte(`{"schemaVersion":1,"workspace":"updated","deviceID":"device-a","files":[]}`)
	if err := os.WriteFile(namespacePath, updated, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(namespacePath, time.Now().Add(time.Second), time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := waitForNamespaceAfter(namespacePath, "device-a", baseline, 100*time.Millisecond); err != nil {
		t.Fatalf("fresh namespace should be accepted: %v", err)
	}
}
