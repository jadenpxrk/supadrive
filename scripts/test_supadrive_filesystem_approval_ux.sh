#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
RUNTIME_GO="$ROOT/runtime/cmd/supadrive-folder/main.go"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing Supadrive folder permission UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal '@objc private func openFilesystemApproval()'
require_literal '@objc func showFilesystemApproval()'
require_literal 'struct SupadriveFilesystemApprovalView'
require_literal 'Text("Supadrive Folder Access")'
require_literal 'Text("Enable Supadrive Folder")'
require_literal 'struct SupadrivePrimaryDashboardButtonStyle: ButtonStyle'
require_literal 'struct SupadriveSecondaryDashboardButtonStyle: ButtonStyle'
require_literal 'Button("Open System Settings")'
require_literal 'Button("Check Again")'
require_literal 'Button("Copy Steps")'
require_literal 'permissionStatusCard("Supadrive Folder", value: mountedPath, complete: runtimeStatus.supadriveVolumeMounted)'
require_literal 'permissionStatusCard("Folder Access", value: filesystemExtensionText, complete: filesystemReady)'
require_literal 'permissionStatusCard("Installed Supadrive", value: packageIntegrity.ready ? "Ready" : "Needs update", complete: packageIntegrity.ready)'
require_literal 'Text("What to do")'
require_literal '@State private var liveFSKitStatus: SupadriveFSKitExtensionStatus'
require_literal 'liveFSKitStatus = SupadriveFSKitExtensionStatus.detect()'
require_literal '.onReceive(Timer.publish(every: 1.0, on: .main, in: .common).autoconnect())'
require_literal 'func requestCheckFilesystemApproval()'
require_literal 'controller.requestCheckFilesystemApproval()'
require_literal 'autoConnectSupadriveIfReady(reason: "folder-approval-check")'
require_literal 'scheduleFilesystemApprovalWatch(reason: "manual-check")'
require_literal 'private func permissionStatusCard(_ title: String, value: String, complete: Bool) -> some View'
require_literal 'private func permissionStep(_ step: String, _ text: String) -> some View'
require_literal 'private var registrationReady: Bool'
require_literal 'private var registrationText: String'
require_literal 'Refreshing older Supadrive entry'
require_literal 'Different Supadrive entry selected'
require_literal 'func requestOpenFilesystemApproval()'
require_literal 'var filesystemApprovalWatchTask: Task<Void, Never>?'
require_literal 'scheduleFilesystemApprovalWatch(reason: "approval-window")'
require_literal 'scheduleFilesystemApprovalWatch(reason: "system-settings")'
require_literal 'autoConnectSupadriveIfReady(reason: "folder-approval")'
require_literal 'private func shouldOpenFilesystemApprovalOnLaunch() -> Bool'
require_literal 'opening Supadrive Folder approval on launch because Supadrive is discovered but not enabled'
require_literal 'registerSupadriveFolderPermissionIfNeeded(reason: "launch-approval-check")'
require_literal 'registerSupadriveFolderPermissionIfNeeded(reason: reason)'
require_literal 'try SupadriveFSKitExtensionStatus.registerBundledExtension()'
require_literal 'static func registerBundledExtension() throws'
require_literal 'Open System Settings from this screen.'
require_literal 'Under File System Extensions, enable Supadrive.'
require_literal 'Return to Supadrive. Supadrive watches for approval and connects Supadrive Folder automatically.'
require_literal 'filesystem approval watch scheduled reason='
require_literal 'Supadrive is still waiting for macOS folder access. Open macOS Settings and enable Supadrive.'
require_literal 'private func showFolderAccessIfNeededAfterLaunch(action: String) -> Bool'
require_literal 'Supadrive needs macOS folder access before it can connect Supadrive Folder.'
require_literal 'scheduleFilesystemApprovalWatch(reason: "post-launch-permission-needed")'
require_literal 'showFilesystemApproval()'
require_literal 'func requestCopyFilesystemApprovalGuide()'
require_literal 'SupadriveFilesystemApprovalGuide.make('
require_literal 'NSWorkspace.shared.open(SupadriveFilesystemApprovalGuide.settingsURL)'
require_literal 'Opened macOS settings and copied Supadrive folder setup steps.'
require_literal 'enum SupadriveFilesystemApprovalGuide'
require_literal 'Supadrive Folder Permission'
require_literal 'secretValuesIncluded=no'
require_literal 'credentialsIncluded=no'
require_literal 'systemSettingsPath=System Settings -> General -> Login Items & Extensions -> File System Extensions'
require_literal 'requiredItem=Supadrive under File System Extensions'
require_literal 'optionalItem=Supadrive under Login Items or Background Items only controls whether Supadrive opens at login'
require_literal 'If macOS also shows Supadrive Extensions, Login Items, or Background Items, leave those alone.'
require_literal 'If the switch flips off, stop toggling and save a Support Report.'
require_literal 'The product folder is /Volumes/<filespace-name>.'
require_literal 'macFUSERequired=no'
require_literal 'recoverySecurityChangesRequired=no'
require_literal 'visibleAllocationTarget=0 bytes on disk'
require_literal 'lowerText.contains("module com.jaehyeongpark.supadrive.filesystem is disabled")'
require_literal 'static func isFilesystemPermissionError(_ error: Error) -> Bool'
require_literal 'Supadrive Folder permission is off in macOS. Enable Supadrive under System Settings → General → Login Items & Extensions → File System Extensions, then connect Supadrive Folder again.'
require_literal 'scheduleFilesystemApprovalWatch(reason: "start-permission-failed")'
require_literal 'scheduleFilesystemApprovalWatch(reason: "restart-permission-failed")'
require_literal 'showFilesystemApproval()'
require_literal 'macOS can see Supadrive, but Supadrive Folder permission is not enabled yet. Turn Supadrive on under File System Extensions, then Supadrive will finish'
require_literal 'case filesystemApproval'
require_literal 'title: "Enable Supadrive Folder"'
require_literal 'actionTitle: "Enable Supadrive Folder"'
require_literal 'action: .filesystemApproval'
require_literal 'controller.requestShowFilesystemApproval()'
require_literal 'macOS can see Supadrive, but Supadrive Folder access is not enabled yet. Enable Supadrive once, then Supadrive connects \(mountPath) automatically.'
require_literal 'var fskitElectedMatchesBundled = false'
require_literal 'fskitElectedPath = values["fskitElectedPath"] ?? ""'
require_literal 'fskitStaleRegistrationCount = Int(values["fskitStaleRegistrationCount"] ?? "") ?? 0'
require_literal 'var electedMatchesBundled = false'
require_literal 'var staleRegistrationCount = 0'
require_literal 'enabledModulesContains(bundleIdentifier)'
require_literal 'Supadrive is registered, but macOS has not approved Supadrive Folder access yet.'
require_literal 'macOS is using an older Supadrive Folder component. Refresh Supadrive Folder setup.'
require_literal 'SupadriveAppLog.append("waiting for user FSKit/PluginKit agents to settle")'
if /usr/bin/grep -RFq --include='*.swift' -- 'menu.addItem(menuItem("Open Filesystem Approval", #selector(openFilesystemApproval)))' "$HOST_SWIFT"; then
  printf 'Supadrive Folder permission should live in setup/support surfaces, not the top-level tray menu\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- '["-9", "pkd", "pluginkit", "fskit_agent", "extensionkitservice"]' "$HOST_SWIFT"; then
  printf 'Supadrive Folder repair should not use SIGKILL for macOS extension services\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- '"/usr/bin/killall"' "$HOST_SWIFT" ||
   /usr/bin/grep -Fq 'exec.Command("/usr/bin/killall"' "$RUNTIME_GO" ||
   /usr/bin/grep -Fq 'killall", "-9"' "$RUNTIME_GO"; then
  printf 'Supadrive product runtime should not terminate macOS FSKit/ExtensionKit agents automatically\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Text("Supadrive Filesystem Approval")' "$HOST_SWIFT"; then
  printf 'old Supadrive Filesystem Approval title leaked into product UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'GroupBox("What Matters")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'GroupBox("macOS Steps")' "$HOST_SWIFT"; then
  printf 'old diagnostic GroupBox layout leaked into Supadrive Folder access UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'FSKit Modules' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'File System Extensions switch' "$HOST_SWIFT"; then
  printf 'internal filesystem-extension wording leaked into Supadrive Folder permission UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Open Filesystem Approval")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Open File System Extensions")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Open Supadrive Folder Permission")' "$HOST_SWIFT"; then
  printf 'old Open Filesystem Approval button leaked into product UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Text("Supadrive Folder Permission")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'GroupBox("Supadrive Folder Permission")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'return "Supadrive Folder Permission"' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'title: "Supadrive Folder Permission"' "$HOST_SWIFT"; then
  printf 'old Supadrive Folder Permission title leaked into product UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'GroupBox("Approval Steps")' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Button("Copy Approval Guide")' "$HOST_SWIFT"; then
  printf 'approval jargon leaked into Supadrive Folder permission UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Reset Supadrive Filesystem Registration' "$HOST_SWIFT"; then
  printf 'old Reset Supadrive Filesystem Registration wording leaked into product UI\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Button("Reset Registration"' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Reset Supadrive Folder Permission' "$HOST_SWIFT"; then
  printf 'registration/reset jargon leaked into Supadrive Folder permission UI\n' >&2
  exit 1
fi

printf 'supadriveFolderPermissionUX=ready\n'
