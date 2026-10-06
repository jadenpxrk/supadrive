#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_SWIFT="$ROOT/apps/macos/App"
FSKIT_SWIFT="$ROOT/apps/macos/Extension"
SYNC_GO="$ROOT/runtime/cmd/supadrive-sync"
SYNC_STAGED="$ROOT/runtime/internal/syncworker/staged_write.go"
FOLDER_GO="$ROOT/runtime/cmd/supadrive-folder"
DESKTOP_COPY="$ROOT/apps/desktop/src/main/file-copy.ts"
DESKTOP_FOLDER="$ROOT/apps/desktop/src/main/folder-service.ts"

require_literal() {
  local literal="$1"
  local file="$2"
  if [ -d "$file" ]; then
    if ! /usr/bin/grep -RFq -- "$literal" "$file"; then
      printf 'missing first-file upload marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
      return 1
    fi
    return 0
  fi
  if ! /usr/bin/grep -Fq "$literal" "$file"; then
    printf 'missing first-file upload marker in %s: %s\n' "${file#$ROOT/}" "$literal" >&2
    return 1
  fi
}

require_literal 'func requestAddFilesToSupadriveFolder()' "$HOST_SWIFT"
require_literal 'func requestAddDroppedFilesToSupadriveFolder(_ urls: [URL])' "$HOST_SWIFT"
require_literal 'private func copyFilesToSupadriveFolder(_ urls: [URL], mountPath: String, source: String)' "$HOST_SWIFT"
require_literal 'guard status.supadriveVolumeMounted else {' "$HOST_SWIFT"
require_literal 'lastMessage = "Supadrive Folder is still preparing. Open Supadrive Home and try again when the Supadrive Folder is ready."' "$HOST_SWIFT"
require_literal 'panel.title = "Add Files to Supadrive"' "$HOST_SWIFT"
require_literal 'panel.prompt = "Add"' "$HOST_SWIFT"
require_literal 'panel.allowsMultipleSelection = true' "$HOST_SWIFT"
require_literal 'let destinationRoot = URL(fileURLWithPath: mountPath, isDirectory: true)' "$HOST_SWIFT"
require_literal 'let destinationURL = try uniqueSupadriveDestinationURL(for: sourceURL, in: destinationRoot)' "$HOST_SWIFT"
require_literal 'try FileManager.default.copyItem(at: sourceURL, to: destinationURL)' "$HOST_SWIFT"
require_literal 'lastMessage = added == 1 ? "Added 1 file to Supadrive. Upload appears in Supadrive Home."' "$HOST_SWIFT"
require_literal 'refreshStatus(silent: true)' "$HOST_SWIFT"
require_literal 'var uploadProgressRefreshTask: Task<Void, Never>?' "$HOST_SWIFT"
require_literal 'scheduleUploadProgressRefresh(reason: "files-added")' "$HOST_SWIFT"
require_literal 'scheduleUploadProgressRefresh(reason: "pending-uploads")' "$HOST_SWIFT"
require_literal 'upload progress refresh scheduled reason=' "$HOST_SWIFT"
require_literal 'const status = await this.backend.status();' "$DESKTOP_FOLDER"
require_literal 'return this.importFiles(result.filePaths, destinationPath);' "$DESKTOP_FOLDER"
require_literal 'return copyFilesToSupadriveFolder(sources, destinationRoot);' "$DESKTOP_FOLDER"
require_literal 'open(destination, "wx")' "$DESKTOP_COPY"
require_literal 'if ((error as CopyError).code === "EEXIST") {' "$DESKTOP_COPY"
require_literal 'return posix.join(destinationRoot, `${stem} ${index}${extension}`);' "$DESKTOP_COPY"

require_literal 'var firstFileUploadPanel: some View' "$HOST_SWIFT"
require_literal '@State var isFileDropTarget = false' "$HOST_SWIFT"
require_literal '.dropDestination(for: URL.self)' "$HOST_SWIFT"
require_literal 'controller.requestAddDroppedFilesToSupadriveFolder(urls)' "$HOST_SWIFT"
require_literal 'isFileDropTarget = targeted' "$HOST_SWIFT"
require_literal 'Text(firstFileUploadTitle)' "$HOST_SWIFT"
require_literal 'Text(firstFileUploadDetail)' "$HOST_SWIFT"
require_literal 'ProgressView(value: firstFileUploadProgress)' "$HOST_SWIFT"
require_literal 'firstFileUploadProgressText' "$HOST_SWIFT"
require_literal 'return "Uploading files"' "$HOST_SWIFT"
require_literal 'return "Supadrive is uploading the files you added. You can keep working while uploads finish."' "$HOST_SWIFT"
require_literal 'return "\(uploaded) of \(total) uploaded"' "$HOST_SWIFT"
require_literal 'controller.requestAddFilesToSupadriveFolder()' "$HOST_SWIFT"

require_literal 'writeManifestPath = values["writeManifestPath"] ?? ""' "$HOST_SWIFT"
require_literal 'let pendingProgress = SupadriveLocalStatus.pendingWriteProgress(writeManifestPath: writeManifestPath, namespacePath: namespacePath)' "$HOST_SWIFT"
require_literal 'pendingWriteCount = Int(values["pendingWriteCount"] ?? "") ?? pendingProgress.count' "$HOST_SWIFT"
require_literal 'pendingWriteBytes = Int64(values["pendingWriteBytes"] ?? "") ?? pendingProgress.logicalBytes' "$HOST_SWIFT"
require_literal 'pendingWriteUploadedBytes = Int64(values["pendingWriteUploadedBytes"] ?? "") ?? pendingProgress.uploadedBytes' "$HOST_SWIFT"
require_literal 'publishedWriteCount = SupadriveLocalStatus.publishedWriteCount(writeManifestPath: writeManifestPath)' "$HOST_SWIFT"
require_literal 'static func publishedWriteCount(writeManifestPath: String) -> Int' "$HOST_SWIFT"
require_literal 'return "\(publishedWriteCount) file\(publishedWriteCount == 1 ? "" : "s") added"' "$HOST_SWIFT"
require_literal 'var firstFileAddedOnThisMac: Bool' "$HOST_SWIFT"
require_literal 'status.pendingWriteCount > 0 || status.publishedWriteCount > 0' "$HOST_SWIFT"
require_literal 'static func pendingWriteProgress(writeManifestPath: String, namespacePath: String)' "$HOST_SWIFT"
require_literal 'static func pendingWriteSummary(path: String)' "$HOST_SWIFT"
require_literal 'static func namespaceUploadedBytes(path: String)' "$HOST_SWIFT"

require_literal 'private static let virtualVolumeBytes: UInt64 = 1_125_899_906_842_624 // 1 PiB' "$FSKIT_SWIFT"
require_literal 'stats.availableBytes = Self.virtualVolumeBytes' "$FSKIT_SWIFT"
require_literal 'stats.freeBytes = Self.virtualVolumeBytes' "$FSKIT_SWIFT"
require_literal 'attributes.allocSize = stagedURL == nil ? 0 : size' "$FSKIT_SWIFT"
require_literal 'func prepareStagedFile(path: String) throws -> URL' "$FSKIT_SWIFT"
require_literal 'func writeStaged(item: SupadriveFSKitItem, contents: Data, offset: off_t) throws -> Int' "$FSKIT_SWIFT"
require_literal 'try persistWrittenFile(item: item)' "$FSKIT_SWIFT"
require_literal 'var written = SupadriveFSKitWrittenFile(' "$FSKIT_SWIFT"
require_literal 'stagedPath: stagedURL.path' "$FSKIT_SWIFT"
require_literal 'logicalSizeBytes: logicalSize' "$FSKIT_SWIFT"
require_literal 'guard !item.isAppleDoubleSidecar else {' "$FSKIT_SWIFT"
require_literal 'supadrive-fskit skip appledouble write manifest' "$FSKIT_SWIFT"

require_literal 'flags.String("write-manifest", "", "local FSKit write manifest JSON; when set, staged writes are uploaded and published automatically")' "$SYNC_GO"
require_literal 'publishPendingWrites(' "$SYNC_GO"
require_literal 'syncworker.StagedWritePublisher' "$SYNC_GO"
require_literal 'Settle: syncworker.StagedWriteSettleWindow' "$SYNC_GO"
require_literal 'written.LogicalSizeBytes = stat.Size()' "$SYNC_STAGED"
require_literal 'func (publisher StagedWritePublisher) PublishStaged(' "$SYNC_STAGED"
require_literal 'UploadStatus:     "uploading",' "$SYNC_STAGED"
require_literal 'if err := PutControlManifest(ctx, publisher.Store, request.Bucket, request.ControlKey, *namespace, request.DeviceID); err != nil {' "$SYNC_STAGED"
require_literal 'chunkKey := fmt.Sprintf("%s.chunk-%06d", objectBase, index)' "$SYNC_STAGED"
require_literal 'publisher.Store.PutObject(ctx, request.Bucket, chunkKey' "$SYNC_STAGED"
require_literal 'progressFile.UploadStatus = "complete"' "$SYNC_STAGED"
require_literal 'ArchivePublishedWrites(request.WriteManifestPath, completedFiles)' "$SYNC_STAGED"
require_literal 'reconcileWriteManifest(request.WriteManifestPath, writes.Files, remaining)' "$SYNC_STAGED"
require_literal 'if IsLocalVolumeMetaPath(written.Path) {' "$SYNC_STAGED"
require_literal 'summary.SidecarsSkipped++' "$SYNC_STAGED"

require_literal 'watcherCommandMatchesStart(existingState.SyncWatcherCommand, state.WriteManifestPath' "$FOLDER_GO"
require_literal 'requiredWatcherCommandParts(*apiBaseURL, *teamID, *workspaceID, *fileSpaceID)' "$FOLDER_GO"
require_literal 'shouldStopWatcherOnStartFailure(reuseExistingWatcher, state.SyncWatcherPID)' "$FOLDER_GO"
require_literal '"--write-manifest", state.WriteManifestPath' "$FOLDER_GO"
require_literal 'fmt.Printf("writeManifestPath=%s\n", state.WriteManifestPath)' "$FOLDER_GO"
require_literal 'fmt.Printf("pendingWriteCount=%d\n", pendingWrites.Count)' "$FOLDER_GO"
require_literal 'fmt.Printf("pendingWriteBytes=%d\n", pendingWrites.LogicalBytes)' "$FOLDER_GO"
require_literal 'fmt.Printf("pendingWriteUploadedBytes=%d\n", pendingWrites.UploadedBytes)' "$FOLDER_GO"

printf 'supadriveFirstFileUploadFlow=product-copy-hidden-staging-auto-upload-visible-alloc-zero\n'
