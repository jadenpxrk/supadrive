#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FSKIT_SWIFT="$ROOT/apps/macos/Extension"

require_literal() {
  local literal="$1"
  if [ -d "$FSKIT_SWIFT" ]; then
    if ! /usr/bin/grep -RFq --include='*.swift' -- "$literal" "$FSKIT_SWIFT"; then
      printf 'missing FSKit writable-capacity marker: %s\n' "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq "$literal" "$FSKIT_SWIFT"; then
    printf 'missing FSKit writable-capacity marker: %s\n' "$literal" >&2
    return 1
  fi
}

require_literal 'private static let virtualVolumeBytes: UInt64 = 1_125_899_906_842_624 // 1 PiB'
require_literal 'private static let virtualBlockSize: UInt64 = 4096'
require_literal 'var volumeStatistics: FSStatFSResult'
require_literal 'stats.totalBytes = Self.virtualVolumeBytes'
require_literal 'stats.availableBytes = Self.virtualVolumeBytes'
require_literal 'stats.freeBytes = Self.virtualVolumeBytes'
require_literal 'stats.usedBytes = 0'
require_literal 'stats.totalBlocks = Self.virtualVolumeBytes / Self.virtualBlockSize'
require_literal 'stats.availableBlocks = stats.totalBlocks'
require_literal 'stats.freeBlocks = stats.totalBlocks'
require_literal 'stats.usedBlocks = 0'
require_literal 'attributes.allocSize = stagedURL == nil ? 0 : size'
require_literal 'let stagedURL = try backend.prepareStagedFile(path: childPath)'
require_literal 'try backend.writeStaged(item: supadriveItem, contents: contents, offset: offset)'
require_literal 'try persistWrittenFile(item: item)'
require_literal 'idempotencyKey: "write-\(UUID().uuidString.lowercased())"'

printf 'supadriveFSKitWriteCapacity=virtual-capacity-staged-writes-visible-alloc-zero\n'
