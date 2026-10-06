#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
DESKTOP_MAIN="$ROOT/apps/desktop/src/main/index.ts"
DESKTOP_SPOTLIGHT="$ROOT/apps/desktop/src/main/spotlight-window.ts"
DESKTOP_WINDOW="$ROOT/apps/desktop/src/main/main-window.ts"

require_literal() {
  local literal="$1"
  if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$HOST_SWIFT"; then
    printf 'missing expected Supadrive Spotlight UX wiring: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'spotlight.keyEquivalent = " "'
require_literal 'spotlight.keyEquivalentModifierMask = [.option]'
require_literal 'RegisterEventHotKey('
require_literal 'styleMask: [.borderless, .nonactivatingPanel]'
require_literal 'window.hasShadow = true'
require_literal 'window.isFloatingPanel = true'
require_literal 'window.orderFrontRegardless()'
require_literal 'NSMouseInRect(mouseLocation, screen.frame, false)'
require_literal '@objc private func repairSpotlightShortcut()'
require_literal 'func requestRepairSpotlightShortcut()'
require_literal 'Button("Repair Spotlight Shortcut")'
require_literal 'controller.requestRepairSpotlightShortcut()'
require_literal 'var spotlightGlobalEscapeMonitor: Any?'
require_literal 'NSEvent.addGlobalMonitorForEvents(matching: .keyDown)'
require_literal 'spotlight global escape pressed'
require_literal 'private func removeSpotlightEventMonitors()'
require_literal 'removeSpotlightGlobalEscapeMonitor()'
require_literal '.onExitCommand'
require_literal 'keyboardHint("esc", "Close")'
require_literal 'keyboardHint("⌘↩", "Reveal")'
require_literal 'Search Supadrive files.'
require_literal 'Looking through your Supadrive file list. Files are not opened.'
require_literal 'Search by name, folder, type, size, date, workspace, or source.'
require_literal 'status = "\(matches.count) result'
require_literal 'contentFetches=0'
require_literal 'NSWorkspace.shared.open(selected.openURL)'
require_literal 'NSWorkspace.shared.activateFileViewerSelecting([selected.openURL])'
if /usr/bin/grep -RFq --include='*.swift' -- 'Search reads local Supadrive metadata only.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'content fetches: 0' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'status = "\(matches.count) metadata result' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'No local Supadrive metadata matched this query.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Searching local Supadrive metadata. Files are not opened.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Reading the local Supadrive listing. File contents are not fetched.' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'Reading the local workspace listing. File contents are not fetched.' "$HOST_SWIFT"; then
  printf 'Supadrive Spotlight leaked proof-quality search wording\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'NSApp.activate(ignoringOtherApps: true)' "$HOST_SWIFT"; then
  printf 'Supadrive Spotlight should not activate Supadrive and steal focus from the current app\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- 'menu.addItem(menuItem("Repair Spotlight Shortcut", #selector(repairSpotlightShortcut)))' "$HOST_SWIFT"; then
  printf 'Supadrive Spotlight repair should not be a top-level tray item\n' >&2
  exit 1
fi
if /usr/bin/grep -RFq --include='*.swift' -- '.padding(30)' "$HOST_SWIFT" ||
   /usr/bin/grep -RFq --include='*.swift' -- 'NSSize(width: 820, height: 620)' "$HOST_SWIFT"; then
  printf 'Supadrive Spotlight should not use a large transparent wrapper around the command palette\n' >&2
  exit 1
fi
if ! /usr/bin/grep -Fq 'if (win !== runtime.spotlightWindow) {' "$DESKTOP_WINDOW"; then
  printf 'Electron theme updates must preserve the transparent Spotlight window background\n' >&2
  exit 1
fi
if ! /usr/bin/grep -Fq 'type: "panel" as const' "$DESKTOP_SPOTLIGHT"; then
  printf 'Electron Spotlight must use a nonactivating macOS panel\n' >&2
  exit 1
fi
if ! /usr/bin/grep -Fq 'disableSpotlightWindowAnimation(runtime.spotlightWindow);' "$DESKTOP_SPOTLIGHT"; then
  printf 'Electron Spotlight must disable AppKit window animation through the native bridge\n' >&2
  exit 1
fi
if /usr/bin/grep -Fq 'COMMAND_PANEL_IDLE_SIZE_PX' "$DESKTOP_SPOTLIGHT" ||
   /usr/bin/grep -Fq 'collapseSpotlightOnScreen' "$DESKTOP_SPOTLIGHT"; then
  printf 'Electron Spotlight must remain pre-sized instead of visibly expanding a one-pixel panel\n' >&2
  exit 1
fi
if /usr/bin/grep -Fq 'spotlightWindow.hide();' "$DESKTOP_SPOTLIGHT"; then
  printf 'Electron Spotlight must not hide its warm native panel between presentations\n' >&2
  exit 1
fi
if /usr/bin/grep -Fq 'if (!open) {' "$ROOT/apps/desktop/src/renderer/src/spotlight-app.tsx"; then
  printf 'Electron Spotlight must keep its renderer content mounted between presentations\n' >&2
  exit 1
fi
spotlight_guard_line="$(/usr/bin/grep -nF 'runtime.spotlightActivationGuard = true;' "$DESKTOP_SPOTLIGHT" | /usr/bin/head -1 | /usr/bin/cut -d: -f1)"
spotlight_await_line="$(/usr/bin/grep -nF 'const win = await ensureSpotlightWindow();' "$DESKTOP_SPOTLIGHT" | /usr/bin/head -1 | /usr/bin/cut -d: -f1)"
if [[ -z "$spotlight_guard_line" || -z "$spotlight_await_line" || "$spotlight_guard_line" -ge "$spotlight_await_line" ]]; then
  printf 'Electron Spotlight must guard app activation before awaiting its window\n' >&2
  exit 1
fi
if /usr/bin/grep -Fq 'mainWindow.hide();' "$DESKTOP_MAIN" "$DESKTOP_SPOTLIGHT" "$DESKTOP_WINDOW"; then
  printf 'Electron Spotlight must not hide or animate an already-visible main window\n' >&2
  exit 1
fi
if /usr/bin/grep -Fq 'mainWindow.showInactive();' "$DESKTOP_MAIN" "$DESKTOP_SPOTLIGHT" "$DESKTOP_WINDOW"; then
  printf 'Electron Spotlight must not show the main window while Spotlight is open\n' >&2
  exit 1
fi
if /usr/bin/grep -Fq 'restoreMainAfterSpotlight' "$DESKTOP_MAIN" "$DESKTOP_SPOTLIGHT" "$DESKTOP_WINDOW"; then
  printf 'Electron Spotlight dismissal must not force the main window in front\n' >&2
  exit 1
fi

printf 'supadriveSpotlightUX=ready\n'
