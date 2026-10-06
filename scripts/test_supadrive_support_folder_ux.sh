#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing support folder UX marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal '@objc private func openSupportFolder()'
require_literal 'func requestOpenSupportFolder()'
require_literal 'let supportURL = SupadriveAppConfig.defaultSupportURL'
require_literal 'FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)'
require_literal 'NSWorkspace.shared.open(supportURL)'
require_literal 'lastMessage = "Opened Supadrive support folder."'
require_literal 'SupadriveAppLog.append("support folder opened path='
require_literal 'Button("Open Support Folder")'
require_literal 'Open Supadrive support files and exported reports in Finder.'
if /usr/bin/grep -RFq --include='*.swift' -- 'Open logs, config, local metadata' "$HOST_SWIFT"; then
  printf 'Support folder help leaked metadata wording\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'Open logs, config, the local Supadrive listing, and exported reports in Finder.' "$HOST_SWIFT"; then
  printf 'Support folder help exposed raw local files in the product UI\n' >&2
  exit 1
fi
require_literal 'supportFolder=\(SupadriveAppConfig.defaultSupportURL.path)'
if /usr/bin/grep -RFq --include='*.swift' -- 'menu.addItem(menuItem("Open Support Folder", #selector(openSupportFolder)))' "$HOST_SWIFT"; then
  printf 'Open Support Folder should live in Help & Support, not the top-level tray menu\n' >&2
  exit 1
fi

printf 'supadriveSupportFolderUX=ready\n'
