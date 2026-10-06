#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing product menu marker: %s\n' "$literal" >&2
    return 1
  fi
}

forbid_literal() {
  local literal="$1"
  if /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'developer/setup action leaked into top-level Supadrive menu: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'private var menuStatusTitle: String'
require_literal 'item.button?.toolTip = "Supadrive"'
require_literal 'return "Supadrive Folder is connected"'
require_literal 'return "Open Supadrive Home"'
require_literal 'menu.addItem(menuItem("Supadrive Home", #selector(showAccount)))'
require_literal 'let openFolderItem = menuItem("Open Supadrive Folder", #selector(openSupadriveFolder))'
require_literal 'let spotlight = menuItem("Supadrive Spotlight", #selector(openSpotlight))'
require_literal 'spotlight.keyEquivalentModifierMask = [.option]'
require_literal 'menu.addItem(menuItem("Settings", #selector(showPreferences)))'
require_literal 'menu.addItem(menuItem("Help & Support", #selector(showStatus)))'
require_literal 'menu.addItem(menuItem("Quit Supadrive", #selector(quit)))'
require_literal 'autoConnectSupadriveIfReady(reason: "launch")'
require_literal 'autoConnectSupadriveIfReady(reason: "configured-launch")'
require_literal 'showAccount()'
require_literal 'private func startPreflightBlocker() -> String?'
require_literal 'Installed Supadrive needs attention: \(package.summary)'

forbid_literal 'menu.addItem(menuItem("Get Started...", #selector(showSetup)))'
forbid_literal 'menu.addItem(manageSupadriveMenuItem())'
forbid_literal 'menu.addItem(menuItem("Supadrive Account...", #selector(showAccount)))'
forbid_literal 'menu.addItem(menuItem("Preferences...", #selector(showPreferences)))'
forbid_literal 'menu.addItem(menuItem("Repair Spotlight Shortcut", #selector(repairSpotlightShortcut)))'
forbid_literal 'menuItem("Run Health Check", #selector(runHealthCheckFromMenu))'
forbid_literal 'menuItem("Export Health Report...", #selector(exportProductCheck))'
forbid_literal 'menuItem("Export Streaming Report...", #selector(exportStreamingCheck))'
forbid_literal 'menuItem("Copy Media Validation Checklist", #selector(copyMediaValidationChecklist))'
forbid_literal 'menu.addItem(menuItem("Setup Guide...", #selector(showSetup)))'
forbid_literal 'menu.addItem(menuItem("Setup Supadrive...", #selector(showSetup)))'
forbid_literal 'menu.addItem(menuItem("Import Supadrive Setup...", #selector(joinWorkspace)))'
forbid_literal 'menu.addItem(menuItem("Paste Supadrive Setup...", #selector(pasteSupadriveSetup)))'
forbid_literal 'menu.addItem(menuItem("Copy Setup Request", #selector(copySetupRequest)))'
forbid_literal 'menu.addItem(menuItem("Open Filesystem Approval", #selector(openFilesystemApproval)))'
forbid_literal 'menu.addItem(menuItem("Copy Support Summary", #selector(copySupportSummary)))'
forbid_literal 'menu.addItem(menuItem("Open Support Folder", #selector(openSupportFolder)))'
forbid_literal 'menu.addItem(menuItem("Support Diagnostics...", #selector(exportDiagnostics)))'
forbid_literal 'return "Finish Supadrive setup"'

printf 'supadriveProductMenuUX=home-folder-spotlight-settings-support-quit\n'
