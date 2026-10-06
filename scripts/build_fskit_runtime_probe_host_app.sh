#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi

scripts/sign_fskit_runtime_probe_adhoc.sh

sdk_path="$(xcrun --show-sdk-path)"
swiftc_path="$(xcrun --find swiftc)"

build_root="${SUPADRIVE_FSKIT_BUILD_DIR:-$ROOT/.build/fskit-runtime-probe}"
appex_path="$build_root/SupadriveFSKitRuntimeProbe.appex"
app_name="SupadriveFSKitRuntimeProbeHost.app"
executable_name="SupadriveFSKitRuntimeProbeHost"
app_path="$build_root/$app_name"
contents_path="$app_path/Contents"
macos_path="$contents_path/MacOS"
plugins_path="$contents_path/PlugIns"
executable_path="$macos_path/$executable_name"
cache_root="${TMPDIR:-/tmp}/supadrive-fskit-runtime-probe-host-build"

rm -rf "$app_path"
mkdir -p "$macos_path" "$plugins_path" "$cache_root/clang" "$cache_root/swift"
cp "apps/macos/App/HostInfo.plist" "$contents_path/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleExecutable $executable_name" "$contents_path/Info.plist"
printf "APPL????" > "$contents_path/PkgInfo"
ditto "$appex_path" "$plugins_path/SupadriveFSKitRuntimeProbe.appex"

CLANG_MODULE_CACHE_PATH="$cache_root/clang" \
  "$swiftc_path" \
  -emit-executable \
  -parse-as-library \
  -sdk "$sdk_path" \
  -module-cache-path "$cache_root/swift" \
  -o "$executable_path" \
  "apps/macos/App/HostMain.swift" \
  "apps/macos/App/SupadriveAccountBackend.swift" \
  "apps/macos/App/SupadriveDashboardChrome.swift" \
  "apps/macos/App/SupadriveAccountView.swift" \
  "apps/macos/App/SupadriveFilesystemApprovalView.swift" \
  "apps/macos/App/SupadrivePreferencesView.swift" \
  "apps/macos/App/SupadriveProductGuides.swift" \
  "apps/macos/App/SupadriveSpotlightView.swift" \
  "apps/macos/App/SupadriveSpotlightChrome.swift" \
  "apps/macos/App/SupadriveAppConfig.swift" \
  "apps/macos/App/SupadriveRuntimeStatus.swift" \
  "apps/macos/App/SupadriveHostDiagnostics.swift" \
  "apps/macos/App/SupadriveShareSetupView.swift" \
  "apps/macos/App/SupadriveHostSupport.swift" \
  "apps/macos/App/SupadriveStatusView.swift" \
  "apps/macos/App/SupadriveAppController+Menu.swift" \
  "apps/macos/App/SupadriveAppController+Spotlight.swift" \
  "apps/macos/App/SupadriveAppController+Account.swift" \
  "apps/macos/App/SupadriveAppController+Setup.swift" \
  "apps/macos/App/SupadriveAppController+Support.swift" \
  "apps/macos/App/SupadriveAppController+Folder.swift" \
  "apps/macos/App/SupadriveAppController+Status.swift" \
  "apps/macos/App/SupadriveAppController+Runtime.swift" \
  "apps/macos/App/SupadriveAppController+Windows.swift" \
  "apps/macos/App/SupadriveWorkspaceShare.swift" \
  "apps/macos/App/SupadriveHostProcess.swift" \
  "apps/macos/App/SupadrivePackageIntegrity.swift" \
  "apps/macos/App/SupadriveAccountView+FirstRun.swift" \
  "apps/macos/App/SupadriveAccountView+Dashboard.swift" \
  "apps/macos/App/SupadriveAccountView+Upload.swift" \
  "apps/macos/App/SupadriveAccountView+Panels.swift" \
  "apps/macos/App/SupadrivePreferencesView+Support.swift" \
  "apps/macos/App/SupadriveAppConfig+Load.swift" \
  "apps/macos/App/SupadriveCredentialStore.swift" \
  "apps/macos/App/SupadriveSupportSnapshot.swift" \
  "apps/macos/App/SupadriveProductCheck.swift"

codesign --force --sign - "$plugins_path/SupadriveFSKitRuntimeProbe.appex"
codesign --force --sign - "$app_path"
codesign --verify --deep --strict --verbose=2 "$app_path"

plutil -lint "$contents_path/Info.plist"
plutil -lint "$plugins_path/SupadriveFSKitRuntimeProbe.appex/Contents/Info.plist"

echo "appPath=$app_path"
echo "extensionPath=$plugins_path/SupadriveFSKitRuntimeProbe.appex"
file "$executable_path"
codesign -dv "$app_path" 2>&1
echo "extensionDiscoveryInstallMountProofStillRequired=yes"
echo "developerIDOrAppStoreSigningStillRequired=yes"
echo "gate=pass"
echo "FSKit runtime probe host app build passed"
