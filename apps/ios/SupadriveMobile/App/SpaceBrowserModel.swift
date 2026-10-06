import Combine
import Foundation
import UIKit
import UniformTypeIdentifiers

@MainActor
final class SpaceBrowserModel: ObservableObject {
    @Published private(set) var manifest: RemoteManifest?
    @Published private(set) var tree: NamespaceTree?
    @Published private(set) var thumbnails: [String: UIImage] = [:]
    @Published private(set) var transferState: BrowserTransferState = .idle
    @Published var layout: BrowserLayout = .grid
    @Published var itemFilter: BrowserItemFilter = .all
    @Published var itemSort: BrowserItemSort = .nameAscending
    @Published var searchText = ""
    @Published var presentedError: BrowserPresentedError?
    @Published var previewURL: URL?
    @Published var streamPreview: StreamPreviewItem?
    @Published var trash: FileSpaceTrash?

    let space: FileSpace
    let credential: MobileCredential

    private let repository: ManifestRepository
    private let api: SupadriveAPIClient
    private let thumbnailCache: FileThumbnailCache
    private var revisionTask: Task<Void, Never>?
    private var recoveryTask: Task<Void, Never>?
    private var startGeneration = 0

    init(
        space: FileSpace,
        credential: MobileCredential,
        api: SupadriveAPIClient = SupadriveAPIClient(),
        thumbnailCache: FileThumbnailCache
    ) {
        self.space = space
        self.credential = credential
        self.api = api
        self.thumbnailCache = thumbnailCache
        self.repository = ManifestRepository(
            domainID: space.id,
            api: api,
            credentialLoader: { credential }
        )
    }

    deinit {
        revisionTask?.cancel()
        recoveryTask?.cancel()
    }

    func start() async {
#if DEBUG
        if SupadrivePreviewMode.isActive {
            layout = SupadrivePreviewMode.layout
            transferState = SupadrivePreviewMode.transferState
            if let manifest = SupadrivePreviewMode.manifest {
                self.manifest = manifest
                self.tree = NamespaceTree(manifest: manifest)
            }
            return
        }
#endif
        guard revisionTask == nil, recoveryTask == nil else { return }
        startGeneration &+= 1
        let generation = startGeneration
        await refresh(showActivity: true)
        guard !Task.isCancelled, generation == startGeneration else { return }
        revisionTask = Task { [weak self, api, credential] in
            var retryDelay = Duration.seconds(1)
            while !Task.isCancelled {
                guard let after = self.map({ $0.manifest?.revision ?? 0 }) else { return }
                var receivedRevision = false
                do {
                    for try await event in api.revisionEvents(credential: credential, after: after) {
                        // Only hold the model while applying an event so an open stream never keeps it alive.
                        guard !Task.isCancelled, let self else { return }
                        guard event.revision > (self.manifest?.revision ?? 0) else { continue }
                        receivedRevision = true
                        await self.refresh(showActivity: false)
                    }
                } catch is CancellationError {
                    return
                } catch {
                }
                if receivedRevision { retryDelay = .seconds(1) }
                try? await Task.sleep(for: retryDelay)
                retryDelay = min(retryDelay * 2, .seconds(15))
            }
        }
        recoveryTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                guard !Task.isCancelled else { return }
                await self?.refresh(showActivity: false)
            }
        }
    }

    func stop() {
        startGeneration &+= 1
        revisionTask?.cancel()
        revisionTask = nil
        recoveryTask?.cancel()
        recoveryTask = nil
    }

    func refresh(showActivity: Bool = true) async {
#if DEBUG
        if SupadrivePreviewMode.isActive { return }
#endif
        if showActivity, transferState == .idle { transferState = .refreshing }
        defer {
            if transferState == .refreshing { transferState = .idle }
        }
        do {
            let (manifest, tree) = try await repository.snapshot()
            apply(manifest, tree: tree)
        } catch {
            if showActivity || tree == nil {
                presentedError = BrowserPresentedError(message: error.localizedDescription)
            }
        }
    }

    var hasActiveFilters: Bool {
        !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || itemFilter != .all
    }

    func items(in folderIdentifier: String) -> [NamespaceNode] {
        guard let tree else { return [] }
        let items = searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? tree.children(of: folderIdentifier)
            : tree.search(searchText)
        return tree.displayed(items, filter: itemFilter, sort: itemSort)
    }

    func folders(excluding node: NamespaceNode? = nil) -> [NamespaceNode] {
        guard let tree else { return [] }
        return tree.moveDestinations(excluding: node)
    }

    func createFolder(named name: String, in parentIdentifier: String) async {
        await performMutation {
            let parentID = try self.remoteParentID(for: parentIdentifier)
            let _: ItemMutationResponse = try await self.api.createItem(
                credential: self.credential,
                request: CreateRemoteItemRequest(
                    deviceID: self.credential.deviceID,
                    idempotencyKey: self.idempotencyKey("create-folder"),
                    baseRevision: try self.currentRevision(),
                    kind: .folder,
                    parentItemID: parentID,
                    name: name,
                    contentType: nil,
                    sizeBytes: nil,
                    modifiedAt: Date.now.formatted(.iso8601)
                )
            )
        }
    }

    func upload(_ urls: [URL], to parentIdentifier: String) async {
        for url in urls {
            guard !Task.isCancelled, await upload(url, to: parentIdentifier) else { return }
        }
    }

    func rename(_ node: NamespaceNode, to name: String) async {
        await performMutation {
            let itemID = try self.remoteItemID(for: node)
            let _: ItemMutationResponse = try await self.api.updateItem(
                credential: self.credential,
                itemID: itemID,
                request: UpdateRemoteItemRequest(
                    deviceID: self.credential.deviceID,
                    idempotencyKey: self.idempotencyKey("rename"),
                    baseRevision: try self.currentRevision(),
                    baseVersion: try self.version(for: node),
                    name: name
                )
            )
        }
    }

    func move(_ node: NamespaceNode, to parentIdentifier: String) async {
        await performMutation {
            let itemID = try self.remoteItemID(for: node)
            let parentID = try self.remoteParentID(for: parentIdentifier)
            let _: ItemMutationResponse = try await self.api.updateItem(
                credential: self.credential,
                itemID: itemID,
                request: UpdateRemoteItemRequest(
                    deviceID: self.credential.deviceID,
                    idempotencyKey: self.idempotencyKey("move"),
                    baseRevision: try self.currentRevision(),
                    baseVersion: try self.version(for: node),
                    name: nil,
                    parentItemID: .some(parentID)
                )
            )
        }
    }

    func loadTrash() async {
        do {
            trash = try await api.fileSpaceTrash(credential: credential)
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }

    func restoreTrashItem(_ item: TrashItem) async {
        await performMutation {
            let _: ItemMutationResponse = try await self.api.restoreItem(
                credential: self.credential,
                itemID: item.id,
                request: RestoreItemRequest(
                    deviceID: self.credential.deviceID,
                    idempotencyKey: self.idempotencyKey("restore"),
                    baseRevision: self.trash?.revision ?? (try self.currentRevision()),
                    baseVersion: item.version
                )
            )
            self.trash = try await self.api.fileSpaceTrash(credential: self.credential)
        }
    }

    func emptyTrash() async {
        do {
            _ = try await api.emptyTrash(credential: credential)
            trash = try await api.fileSpaceTrash(credential: credential)
            try await reloadAfterMutation()
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }

    func loadItemGrants(for node: NamespaceNode) async -> [ItemGrant] {
        do {
            return try await api.itemGrants(credential: credential, itemID: try remoteItemID(for: node)).grants
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
            return []
        }
    }

    func setItemGrant(for node: NamespaceNode, userID: String, access: String) async {
        do {
            try await api.setItemGrant(credential: credential, itemID: try remoteItemID(for: node), userID: userID, access: access)
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }

    func copyLink(_ node: NamespaceNode) async {
        do {
            let link = try await api.createItemLink(
                credential: credential,
                itemID: try remoteItemID(for: node)
            )
            UIPasteboard.general.string = link.url
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }

    func delete(_ node: NamespaceNode) async {
        await performMutation {
            let _: DeleteRemoteItemResponse = try await self.api.deleteItem(
                credential: self.credential,
                itemID: try self.remoteItemID(for: node),
                request: DeleteRemoteItemRequest(
                    deviceID: self.credential.deviceID,
                    idempotencyKey: self.idempotencyKey("delete"),
                    baseRevision: try self.currentRevision(),
                    baseVersion: try self.version(for: node)
                )
            )
        }
    }

    /// Includes the file version so a replaced file gets a fresh thumbnail.
    func thumbnailKey(for node: NamespaceNode) -> String {
        guard case .file(let file) = node.kind else { return node.identifier }
        return "\(node.identifier)#v\(file.version ?? 0)"
    }

    func loadThumbnail(for node: NamespaceNode) async {
        let key = thumbnailKey(for: node)
        guard thumbnails[key] == nil, case .file(let file) = node.kind else { return }
        let type = ItemMetadata.contentType(filename: file.path, mimeType: file.type)
        guard type.conforms(to: .image) || type.conforms(to: .pdf) || type.conforms(to: .movie) else { return }
        do {
            if let thumbnail = try await thumbnailCache.thumbnail(
                file: file,
                credential: credential,
                maximumBytes: 50 * 1_024 * 1_024
            ) {
                thumbnails[key] = thumbnail
            }
        } catch {
        }
    }

    func preview(_ node: NamespaceNode) async {
        guard case .file(let file) = node.kind else { return }
        if ItemMetadata.isStreamableMedia(filename: file.path, mimeType: file.type) {
            streamPreview = StreamPreviewItem(file: file, credential: credential, name: node.name)
            return
        }
        transferState = .downloading(name: node.name)
        defer { transferState = .idle }
        do {
            previewURL = try await thumbnailCache.materializedURL(file: file, credential: credential)
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }

    private func upload(_ url: URL, to parentIdentifier: String) async -> Bool {
        let accessing = url.startAccessingSecurityScopedResource()
        defer { if accessing { url.stopAccessingSecurityScopedResource() } }
        var pendingItem: RemoteItem?
        do {
            let values = try url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
            let size = Int64(values.fileSize ?? 0)
            let fileType = UTType(filenameExtension: url.pathExtension)
            let contentType = fileType?.preferredMIMEType ?? "application/octet-stream"
            let chunkSize: Int64 = 8 * 1_024 * 1_024
            let progressiveChunkSize = fileType?.conforms(to: .movie) == true && size > chunkSize ? chunkSize : nil
            transferState = .uploading(name: url.lastPathComponent, fraction: 0)
            let jpeg = try? await thumbnailCache.localThumbnail(url: url)
            var request = CreateRemoteItemRequest(
                    deviceID: credential.deviceID,
                    idempotencyKey: idempotencyKey("create-file"),
                    baseRevision: try currentRevision(),
                    kind: .file,
                    parentItemID: try remoteParentID(for: parentIdentifier),
                    name: url.lastPathComponent,
                    contentType: contentType,
                    sizeBytes: size,
                    modifiedAt: (values.contentModificationDate ?? .now).formatted(.iso8601),
                    chunkSizeBytes: progressiveChunkSize
                )
            request.thumbnailJPEG = jpeg?.base64EncodedString()
            let created = try await api.createItem(credential: credential, request: request)
            pendingItem = created.item
            guard let grant = created.upload else { throw SupadriveMobileError.invalidResponse }
            try await reloadAfterMutation()
            let finalizeRevision: Int64
            if let chunkCount = grant.chunkCount, chunkCount > 1 {
                finalizeRevision = try await uploadChunks(grant: grant, source: url, name: url.lastPathComponent, size: size)
            } else {
                let progress = Progress(totalUnitCount: max(1, size))
                let observation = Task { [weak self] in
                    while !Task.isCancelled {
                        self?.transferState = .uploading(name: url.lastPathComponent, fraction: progress.fractionCompleted)
                        try? await Task.sleep(for: .milliseconds(100))
                    }
                }
                defer { observation.cancel() }
                try await api.upload(grant, from: url, progress: progress)
                observation.cancel()
                await observation.value
                finalizeRevision = try created.revision ?? currentRevision()
            }
            transferState = .finalizing(name: url.lastPathComponent)
            // A finalize that fails client-side may still have committed, and create-finalize keeps the
            // item version, so a cleanup delete here could trash a completed upload.
            pendingItem = nil
            let _: ItemMutationResponse = try await api.finalizeUpload(
                credential: credential,
                uploadID: grant.id,
                request: FinalizeUploadRequest(
                    deviceID: credential.deviceID,
                    idempotencyKey: idempotencyKey("finalize-file"),
                    baseRevision: finalizeRevision
                )
            )
            transferState = .idle
            try await reloadAfterMutation()
            return true
        } catch {
            if let pendingItem {
                // The uploading item already holds the name, so drop it or a retry fails with filename_collision.
                _ = try? await api.deleteItem(
                    credential: credential,
                    itemID: pendingItem.id,
                    request: DeleteRemoteItemRequest(
                        deviceID: credential.deviceID,
                        idempotencyKey: idempotencyKey("delete-failed-upload"),
                        baseRevision: (try? currentRevision()) ?? 0,
                        baseVersion: pendingItem.version
                    )
                )
            }
            transferState = .idle
            presentedError = BrowserPresentedError(message: error.localizedDescription)
            return false
        }
    }

    private func uploadChunks(grant: UploadGrant, source: URL, name: String, size: Int64) async throws -> Int64 {
        guard let chunkCount = grant.chunkCount, chunkCount > 0 else { throw SupadriveMobileError.invalidResponse }
        let handle = try FileHandle(forReadingFrom: source)
        defer { try? handle.close() }
        var indices = Array(0..<chunkCount)
        if chunkCount > 1 {
            indices.removeLast()
            indices.insert(chunkCount - 1, at: 1)
        }
        var uploadedBytes: Int64 = 0
        var revision: Int64?
        for index in indices {
            try Task.checkCancellation()
            let chunkGrant = try await api.chunkUploadGrant(credential: credential, uploadID: grant.id, index: index)
            try handle.seek(toOffset: UInt64(chunkGrant.chunk.offset))
            guard let data = try handle.read(upToCount: Int(chunkGrant.chunk.length)), Int64(data.count) == chunkGrant.chunk.length else {
                throw SupadriveMobileError.invalidResponse
            }
            try await api.upload(chunkGrant, data: data)
            let completed = try await api.completeChunkUpload(credential: credential, uploadID: grant.id, index: index, idempotencyKey: idempotencyKey("complete-chunk-\(index)"))
            revision = completed.revision ?? revision
            uploadedBytes += chunkGrant.chunk.length
            transferState = .uploading(name: name, fraction: Double(uploadedBytes) / Double(max(1, size)))
        }
        return try revision ?? currentRevision()
    }

    private func performMutation(_ operation: () async throws -> Void) async {
        do {
            try await operation()
            try await reloadAfterMutation()
        } catch {
            presentedError = BrowserPresentedError(message: error.localizedDescription)
        }
    }

    private func reloadAfterMutation() async throws {
        await repository.invalidate()
        let (manifest, tree) = try await repository.snapshot()
        apply(manifest, tree: tree)
    }

    private func apply(_ manifest: RemoteManifest, tree: NamespaceTree) {
        // Refreshes can finish out of order; never step back to an older revision.
        if let current = self.manifest?.revision, (manifest.revision ?? .min) < current { return }
        self.manifest = manifest
        self.tree = tree
    }

    private func currentRevision() throws -> Int64 {
        guard let revision = manifest?.revision else { throw SupadriveMobileError.notReady }
        return revision
    }

    private func version(for node: NamespaceNode) throws -> Int64 {
        guard let version = node.version else { throw SupadriveMobileError.notReady }
        return version
    }

    private func remoteItemID(for node: NamespaceNode) throws -> String {
        guard let remoteID = node.remoteID, !remoteID.isEmpty else { throw SupadriveMobileError.notReady }
        return remoteID
    }

    private func remoteParentID(for identifier: String) throws -> String? {
        if identifier == NamespaceTree.rootIdentifier { return nil }
        guard let parent = tree?.node(identifier: identifier) else { throw SupadriveMobileError.itemNotFound }
        return try remoteItemID(for: parent)
    }

    private func idempotencyKey(_ operation: String) -> String {
        "ios-app-\(operation)-\(UUID().uuidString.lowercased())"
    }
}
