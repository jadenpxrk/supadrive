import FSKit
import Foundation
import OSLog

final class SupadriveFSKitRangeBackend: @unchecked Sendable {
    private let fileManager = FileManager.default
    private var namespace: SupadriveFSKitNamespaceConfig
    private let namespaceURL: URL?
    private var namespaceSignature: String?
    private var writeManifestSignature: String?
    private let rootItem: SupadriveFSKitItem
    private var namespaceVersion: UInt64 = 1
    private var reloadTimer: DispatchSourceTimer?
    private let namespaceQueue = DispatchQueue(label: "dev.supadrive.fskit.namespace.reload")
    private let cacheRoot: URL
    private let writeRoot: URL
    private let writeManifestURL: URL
    private let statsQueue = DispatchQueue(label: "dev.supadrive.fskit.range.stats")
    private let writeQueue = DispatchQueue(label: "dev.supadrive.fskit.write.staging")
    private let progressiveReadCoordinator = SupadriveProgressiveReadCoordinator(log: { message in
        supadriveFSKitLogger.notice("supadrive-fskit \(message, privacy: .public)")
    })
    private var requestCount: Int = 0
    private var totalBackendBytes: Int = 0
    private var largestRangeBytes: Int = 0

    init(volumeID: String? = nil) {
        let loaded = SupadriveFSKitNamespaceStore.loadNamespaceWithSource(volumeID: volumeID)
        self.namespace = loaded.namespace
        self.namespaceURL = loaded.sourceURL
        self.namespaceSignature = Self.signature(for: loaded.sourceURL)
        self.rootItem = supadriveBuildNamespaceRoot(from: loaded.namespace)
        self.cacheRoot = SupadriveFSKitNamespaceStore.defaultCacheRoot(namespace: loaded.namespace)
        let stateRoot: URL
        if let configuredCacheRoot = loaded.namespace.cacheRoot, !configuredCacheRoot.isEmpty {
            stateRoot = URL(fileURLWithPath: configuredCacheRoot, isDirectory: true).deletingLastPathComponent()
        } else {
            stateRoot = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
                .first?
                .appendingPathComponent(SupadriveFSKitNamespaceStore.productSupportName, isDirectory: true)
                ?? URL(fileURLWithPath: "/private/tmp/supadrive-fskit-runtime", isDirectory: true)
        }
        self.writeRoot = stateRoot.appendingPathComponent("WriteStaging", isDirectory: true)
        self.writeManifestURL = stateRoot.appendingPathComponent("WriteManifest.local.json")
        self.writeManifestSignature = Self.signature(for: self.writeManifestURL)
        Self.applyPendingDeleteTombstones(to: self.rootItem, writeManifestURL: self.writeManifestURL)
        rehydrateStagedFiles(on: self.rootItem)
        materializePendingWrites(on: self.rootItem)
        supadriveFSKitLogger.info("supadrive-fskit cache root path=\(self.cacheRoot.path, privacy: .public)")
        supadriveFSKitLogger.info("supadrive-fskit write staging root path=\(self.writeRoot.path, privacy: .public)")
        supadriveFSKitLogger.info("supadrive-fskit namespace reload source=\((loaded.sourceURL?.path ?? "none"), privacy: .public) signature=\((self.namespaceSignature ?? "none"), privacy: .public)")
        appendDebug("init namespace=\(loaded.sourceURL?.path ?? "none") signature=\(self.namespaceSignature ?? "none") files=\(loaded.namespace.files.count)")
        let timer = DispatchSource.makeTimerSource(queue: namespaceQueue)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in
            self?.reloadNamespaceIfNeededLocked()
        }
        timer.resume()
        self.reloadTimer = timer
    }

    private static func signature(for url: URL?) -> String? {
        guard let url else {
            return nil
        }
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let inode = attributes[.systemFileNumber] as? NSNumber,
              let size = attributes[.size] as? NSNumber,
              let modified = attributes[.modificationDate] as? Date else {
            return nil
        }
        // Namespace writers replace the file atomically. Check its identity
        // without reading and hashing the entire catalog on every file read.
        return "\(inode):\(size):\(modified.timeIntervalSince1970)"
    }

    private func reloadNamespaceIfNeededLocked() {
        guard let namespaceURL else {
            return
        }
        guard let nextSignature = Self.signature(for: namespaceURL) else {
            return
        }
        let nextWriteManifestSignature = Self.signature(for: writeManifestURL)
        guard nextSignature != namespaceSignature || nextWriteManifestSignature != writeManifestSignature else {
            return
        }
        do {
            let data = try Data(contentsOf: namespaceURL)
            let nextNamespace = try JSONDecoder().decode(SupadriveFSKitNamespaceConfig.self, from: data)
            let nextRoot = supadriveBuildNamespaceRoot(from: nextNamespace)
            let preservedLocal = rootItem.children.filter { $0.localOnly || $0.isAppleDoubleSidecar || supadriveIsVolumeIconName($0.name) }
            let preservedFlags = rootItem.flagsOverride
            let preservedXattrs = rootItem.xattrs
            namespace = nextNamespace
            rootItem.children = nextRoot.children
            rehydrateStagedFiles(on: rootItem)
            for local in preservedLocal {
                if let existingIndex = rootItem.children.firstIndex(where: {
                    $0.name.caseInsensitiveCompare(local.name) == .orderedSame
                }) {
                    if supadriveIsVolumeIconName(local.name) || local.isAppleDoubleSidecar {
                        rootItem.children[existingIndex] = local
                    }
                    continue
                }
                rootItem.children.append(local)
            }
            rootItem.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            Self.applyPendingDeleteTombstones(to: rootItem, writeManifestURL: writeManifestURL)
            rehydrateStagedFiles(on: rootItem)
            materializePendingWrites(on: rootItem)
            rootItem.flagsOverride = preservedFlags
            rootItem.xattrs = preservedXattrs
            if rootItem.children.contains(where: { supadriveIsVolumeIconName($0.name) }) {
                applyCustomIconMetadata(to: rootItem)
            }
            rootItem.modifiedTime = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
            namespaceSignature = nextSignature
            writeManifestSignature = nextWriteManifestSignature
            namespaceVersion &+= 1
            supadriveFSKitLogger.notice("supadrive-fskit namespace reloaded path=\(namespaceURL.path, privacy: .public) files=\(nextNamespace.files.count, privacy: .public) version=\(self.namespaceVersion, privacy: .public) signature=\(nextSignature, privacy: .public)")
            appendDebug("reload version=\(namespaceVersion) signature=\(nextSignature) files=\(nextNamespace.files.count) paths=\(nextNamespace.files.map { $0.path }.joined(separator: ","))")
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit namespace reload failed path=\(namespaceURL.path, privacy: .public) error=\(String(describing: error), privacy: .public)")
            appendDebug("reload-failed error=\(String(describing: error))")
        }
    }

    func currentNamespace() -> SupadriveFSKitNamespaceConfig {
        namespaceQueue.sync {
            reloadNamespaceIfNeededLocked()
            return namespace
        }
    }

    func currentRoot() -> SupadriveFSKitItem {
        namespaceQueue.sync {
            reloadNamespaceIfNeededLocked()
            return rootItem
        }
    }

    func ensureVolumeBranding() {
        namespaceQueue.sync {
            ensureVolumeBrandingLocked()
        }
    }

    private func ensureVolumeBrandingLocked() {
        applyCustomIconMetadata(to: rootItem)

        if let existing = rootItem.child(named: ".VolumeIcon.icns") {
            existing.flagsOverride = (existing.flagsOverride ?? 0) | supadriveUFHidden
            if existing.size == 0, let iconData = supadriveBundledVolumeIconData(), !iconData.isEmpty {
                do {
                    let stagedURL = try prepareStagedFile(path: "/.VolumeIcon.icns")
                    try iconData.write(to: stagedURL, options: [.atomic])
                    existing.stagedURL = stagedURL
                    existing.size = UInt64(iconData.count)
                    existing.localOnly = true
                    supadriveFSKitLogger.info("supadrive-fskit volume icon refilled bytes=\(iconData.count, privacy: .public)")
                } catch {
                    supadriveFSKitLogger.error("supadrive-fskit volume icon refill failed error=\(String(describing: error), privacy: .public)")
                }
            }
            namespaceVersion &+= 1
            return
        }

        guard let iconData = supadriveBundledVolumeIconData(), !iconData.isEmpty else {
            supadriveFSKitLogger.error("supadrive-fskit volume icon missing from host/appex resources")
            namespaceVersion &+= 1
            return
        }

        do {
            let stagedURL = try prepareStagedFile(path: "/.VolumeIcon.icns")
            try iconData.write(to: stagedURL, options: [.atomic])
            let iconItem = SupadriveFSKitItem(
                id: supadriveStableID(for: "file:/.VolumeIcon.icns"),
                parentID: rootItem.id.rawValue,
                name: ".VolumeIcon.icns",
                path: "/.VolumeIcon.icns",
                type: .file,
                size: UInt64(iconData.count),
                modifiedTime: timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0),
                flagsOverride: supadriveUFHidden,
                stagedURL: stagedURL,
                localOnly: true
            )
            rootItem.children.append(iconItem)
            rootItem.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            namespaceVersion &+= 1
            supadriveFSKitLogger.info("supadrive-fskit volume icon seeded bytes=\(iconData.count, privacy: .public)")
            appendDebug("volume-icon-seeded bytes=\(iconData.count)")
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit volume icon seed failed error=\(String(describing: error), privacy: .public)")
            appendDebug("volume-icon-seed-failed error=\(String(describing: error))")
        }
    }

    func applyCustomIconMetadata(to item: SupadriveFSKitItem) {
        item.flagsOverride = (item.flagsOverride ?? 0) | supadriveUFCustomIcon
        item.xattrs[supadriveFinderInfoXattrName] = supadriveFinderInfoData(
            existing: item.xattrs[supadriveFinderInfoXattrName],
            hasCustomIcon: true
        )
    }

    func setXattr(
        named name: String,
        value: Data?,
        on item: SupadriveFSKitItem,
        policy: FSVolume.SetXattrPolicy
    ) throws {
        try writeQueue.sync {
            let liveItem = item
            switch policy {
            case .alwaysSet:
                guard let value else {
                    throw POSIXError(.EINVAL)
                }
                liveItem.xattrs[name] = value
            case .mustCreate:
                guard liveItem.xattrs[name] == nil else {
                    throw POSIXError(.EEXIST)
                }
                guard let value else {
                    throw POSIXError(.EINVAL)
                }
                liveItem.xattrs[name] = value
            case .mustReplace:
                guard liveItem.xattrs[name] != nil else {
                    throw POSIXError(.ENOATTR)
                }
                guard let value else {
                    throw POSIXError(.EINVAL)
                }
                liveItem.xattrs[name] = value
            case .delete:
                guard liveItem.xattrs[name] != nil else {
                    throw POSIXError(.ENOATTR)
                }
                liveItem.xattrs.removeValue(forKey: name)
            @unknown default:
                throw POSIXError(.EINVAL)
            }

            if name == supadriveFinderInfoXattrName {
                let hasCustomIcon = supadriveFinderInfoHasCustomIcon(liveItem.xattrs[name])
                if hasCustomIcon {
                    liveItem.flagsOverride = (liveItem.flagsOverride ?? 0) | supadriveUFCustomIcon
                } else if let flags = liveItem.flagsOverride {
                    liveItem.flagsOverride = flags & ~supadriveUFCustomIcon
                }
            }

            liveItem.changeTime = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
            supadriveFSKitLogger.info("supadrive-fskit setxattr path=\(liveItem.path, privacy: .public) name=\(name, privacy: .public) policy=\(String(describing: policy), privacy: .public) bytes=\(value?.count ?? 0, privacy: .public)")
        }
    }

    func currentDirectoryVerifier() -> FSDirectoryVerifier {
        namespaceQueue.sync {
            reloadNamespaceIfNeededLocked()
            return FSDirectoryVerifier(rawValue: max(1, namespaceVersion))
        }
    }

    func debugVolumeOperation(_ message: String) {
        namespaceQueue.async { [weak self] in
            self?.appendDebug(message)
        }
    }

    private func appendDebug(_ message: String) {
        let stamp = ISO8601DateFormatter().string(from: Date())
        let line = "\(stamp) \(message)\n"
        let debugURL = cacheRoot.deletingLastPathComponent().appendingPathComponent("LiveReloadDebug.log")
        do {
            try fileManager.createDirectory(at: debugURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            if let data = line.data(using: .utf8) {
                if fileManager.fileExists(atPath: debugURL.path) {
                    let handle = try FileHandle(forWritingTo: debugURL)
                    defer { try? handle.close() }
                    try handle.seekToEnd()
                    try handle.write(contentsOf: data)
                } else {
                    try data.write(to: debugURL, options: [.atomic])
                }
            }
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit debug log write failed error=\(String(describing: error), privacy: .public)")
        }
    }

    func currentItem(matching item: SupadriveFSKitItem) -> SupadriveFSKitItem? {
        if item.localOnly {
            return item
        }
        return namespaceQueue.sync {
            reloadNamespaceIfNeededLocked()
            let live = Self.findItem(path: item.path, root: rootItem)
            if item.stagedURL != nil, live?.stagedURL != item.stagedURL {
                return item
            }
            return live
        }
    }

    private static func findItem(path: String, root: SupadriveFSKitItem) -> SupadriveFSKitItem? {
        let normalized = supadriveNormalizePath(path)
        if normalized == "/" {
            return root
        }
        var cursor = root
        for component in normalized.split(separator: "/").map(String.init) {
            guard let child = cursor.child(named: component) else {
                return nil
            }
            cursor = child
        }
        return cursor
    }

    /// Reads a range, keeping the caller's reply pending while the publisher is
    /// still uploading the chunk that covers it.
    func readProgressively(
        item: SupadriveFSKitItem,
        offset: off_t,
        length: Int,
        completion: @escaping (Result<Data, Error>) -> Void
    ) {
        progressiveReadCoordinator.read(
            attempt: { [weak self] number in
                guard let self else {
                    throw SupadriveFSKitRuntimeError.missingConfig
                }
                // Re-resolve the item so each attempt sees the chunks the sync
                // agent published since the read started.
                guard let liveItem = self.currentItem(matching: item) else {
                    throw POSIXError(.ENOENT)
                }
                return try self.readAttempt(item: liveItem, offset: offset, length: length, attempt: number)
            },
            requestMissingRange: { [weak self] missing in
                self?.requestMissingRange(item: item, missing: missing)
            },
            completion: completion
        )
    }

    func readAttempt(item: SupadriveFSKitItem, offset: off_t, length: Int, attempt: Int = 1) throws -> SupadriveProgressiveReadAttempt {
        if let stagedURL = item.stagedURL, let dirtyRanges = item.dirtyRanges, let backing = item.backing {
            guard offset >= 0, length > 0 else {
                throw SupadriveFSKitRuntimeError.invalidRange
            }
            let (requestedEnd, overflow) = Int64(offset).addingReportingOverflow(Int64(length))
            let end = min(Int64(item.size), overflow ? Int64.max : requestedEnd)
            var cursor = Int64(offset)
            var output = Data()
            func appendBacking(until boundary: Int64) throws -> SupadriveProgressiveMissingRange? {
                let availableEnd = min(boundary, backing.logicalSizeBytes)
                if cursor < availableEnd {
                    let result = try readChunked(item: item, backing: backing, offset: off_t(cursor), length: Int(availableEnd - cursor), attempt: attempt)
                    switch result {
                    case .available(let data): output.append(data)
                    case .missing(let missing): return missing
                    }
                }
                if boundary > availableEnd {
                    output.append(Data(repeating: 0, count: Int(boundary - max(cursor, availableEnd))))
                }
                cursor = boundary
                return nil
            }
            for range in dirtyRanges where range.start < end && range.end > cursor {
                if cursor < range.start, let missing = try appendBacking(until: min(range.start, end)) {
                    return .missing(missing)
                }
                let localEnd = min(range.end, end)
                if cursor < localEnd {
                    let data = try supadriveReadFileRange(url: stagedURL, offset: cursor, length: Int(localEnd - cursor))
                    guard data.count == Int(localEnd - cursor) else { throw POSIXError(.EIO) }
                    output.append(data)
                    cursor = localEnd
                }
            }
            if cursor < end, let missing = try appendBacking(until: end) {
                return .missing(missing)
            }
            return .available(output)
        }
        if let stagedURL = item.stagedURL {
            guard offset >= 0, length > 0 else {
                throw SupadriveFSKitRuntimeError.invalidRange
            }
            let data = try supadriveReadFileRange(url: stagedURL, offset: Int64(offset), length: length)
            supadriveFSKitLogger.info("supadrive-fskit staged read path=\(item.path, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(data.count, privacy: .public)")
            return .available(data)
        }

        guard let backing = item.backing else {
            throw SupadriveFSKitRuntimeError.missingConfig
        }
        if backing.backendType == "chunked-s3" {
            return try readChunked(item: item, backing: backing, offset: offset, length: length, attempt: attempt)
        }
        guard let urlString = backing.url, let objectURL = URL(string: urlString) else {
            throw SupadriveFSKitRuntimeError.missingURL
        }
        guard offset >= 0, length > 0 else {
            throw SupadriveFSKitRuntimeError.invalidRange
        }

        let objectSize = max(0, backing.logicalSizeBytes)
        let clampedLength = Int(min(Int64(length), max(0, objectSize - Int64(offset))))
        guard clampedLength > 0 else {
            return .available(Data())
        }

        let rangeHeader = "bytes=\(offset)-\(Int64(offset) + Int64(clampedLength) - 1)"
        supadriveFSKitLogger.info("supadrive-fskit read-callback path=\(item.path, privacy: .public) item=\(item.name, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(clampedLength, privacy: .public)")

        let cacheURL = self.cacheURL(item: item, offset: Int64(offset), length: clampedLength)
        if let cached = cachedRangeData(exactURL: cacheURL, offset: Int64(offset), length: clampedLength) {
            supadriveFSKitLogger.info("supadrive-fskit cache hit path=\(item.path, privacy: .public) item=\(item.name, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(clampedLength, privacy: .public) returnedBytes=\(cached.count, privacy: .public)")
            appendDebug("cache-hit path=\(item.path) offset=\(Int64(offset)) length=\(clampedLength) returnedBytes=\(cached.count)")
            return .available(cached)
        }

        supadriveFSKitLogger.info("supadrive-fskit backend range request bucket=\((backing.bucket ?? "presigned-url"), privacy: .public) key=\((backing.key ?? item.path), privacy: .public) path=\(item.path, privacy: .public) range=\(rangeHeader, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(clampedLength, privacy: .public)")
        appendDebug("range-request path=\(item.path) key=\(backing.key ?? item.path) range=\(rangeHeader) offset=\(Int64(offset)) length=\(clampedLength)")
        let data = try fetch(url: objectURL, rangeHeader: rangeHeader)
        storeRangeCache(data, at: cacheURL, itemPath: item.path)

        let snapshot = statsQueue.sync { () -> (Int, Int, Int) in
            requestCount += 1
            totalBackendBytes += data.count
            largestRangeBytes = max(largestRangeBytes, data.count)
            return (requestCount, totalBackendBytes, largestRangeBytes)
        }
        supadriveFSKitLogger.info("supadrive-fskit backend range response bucket=\((backing.bucket ?? "presigned-url"), privacy: .public) key=\((backing.key ?? item.path), privacy: .public) path=\(item.path, privacy: .public) range=\(rangeHeader, privacy: .public) returnedBytes=\(data.count, privacy: .public) requestCount=\(snapshot.0, privacy: .public) totalBackendBytes=\(snapshot.1, privacy: .public) largestRangeBytes=\(snapshot.2, privacy: .public)")
        appendDebug("range-response path=\(item.path) key=\(backing.key ?? item.path) range=\(rangeHeader) returnedBytes=\(data.count) requestCount=\(snapshot.0) totalBackendBytes=\(snapshot.1) largestRangeBytes=\(snapshot.2)")
        return .available(data)
    }

    private func readChunked(item: SupadriveFSKitItem, backing: SupadriveFSKitFileConfig, offset: off_t, length: Int, attempt: Int) throws -> SupadriveProgressiveReadAttempt {
        guard offset >= 0, length > 0 else {
            throw SupadriveFSKitRuntimeError.invalidRange
        }
        let objectSize = max(0, backing.logicalSizeBytes)
        let clampedLength = Int(min(Int64(length), max(0, objectSize - Int64(offset))))
        guard clampedLength > 0 else {
            return .available(Data())
        }

        let chunks = (backing.chunks ?? []).filter { chunk in
            chunk.status == nil || chunk.status == "available"
        }.sorted { left, right in
            if left.offset == right.offset {
                return left.index < right.index
            }
            return left.offset < right.offset
        }

        var output = Data()
        var cursor = Int64(offset)
        let endOffset = Int64(offset) + Int64(clampedLength)
        // Retries of a waiting read reuse the first attempt's log line.
        let isFirstAttempt = attempt <= 1
        if isFirstAttempt {
            supadriveFSKitLogger.info("supadrive-fskit read-callback path=\(item.path, privacy: .public) item=\(item.name, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(clampedLength, privacy: .public) backend=chunked-s3 uploadStatus=\((backing.uploadStatus ?? "unknown"), privacy: .public)")
        }

        while cursor < endOffset {
            guard let chunk = chunks.first(where: { cursor >= $0.offset && cursor < $0.offset + $0.length }) else {
                if backing.uploadStatus == "complete" {
                    supadriveFSKitLogger.error("supadrive-fskit complete file missing range path=\(item.path, privacy: .public) offset=\(cursor, privacy: .public) requestedEnd=\(endOffset, privacy: .public) availableChunks=\(chunks.count, privacy: .public)")
                    throw POSIXError(.EIO)
                }
                if isFirstAttempt {
                    supadriveFSKitLogger.info("supadrive-fskit unavailable range path=\(item.path, privacy: .public) offset=\(cursor, privacy: .public) requestedEnd=\(endOffset, privacy: .public) availableChunks=\(chunks.count, privacy: .public) uploadStatus=\((backing.uploadStatus ?? "unknown"), privacy: .public)")
                    appendDebug("unavailable-range path=\(item.path) offset=\(cursor) requestedEnd=\(endOffset) availableChunks=\(chunks.count)")
                }
                return .missing(SupadriveProgressiveMissingRange(path: item.path, offset: cursor, length: endOffset - cursor))
            }
            guard let urlString = chunk.url, let objectURL = URL(string: urlString) else {
                throw SupadriveFSKitRuntimeError.missingURL
            }

            let relativeOffset = cursor - chunk.offset
            let bytesFromChunk = Int(min(endOffset - cursor, chunk.length - relativeOffset))
            let rangeHeader = "bytes=\(relativeOffset)-\(relativeOffset + Int64(bytesFromChunk) - 1)"
            let cacheURL = self.cacheURL(
                item: item,
                cacheIdentity: "\(chunk.bucket ?? backing.bucket ?? "presigned-url")|\(chunk.key ?? item.path)|chunk|\(chunk.index)",
                offset: relativeOffset,
                length: bytesFromChunk
            )
            if let cached = cachedRangeData(exactURL: cacheURL, offset: relativeOffset, length: bytesFromChunk) {
                supadriveFSKitLogger.info("supadrive-fskit cache hit path=\(item.path, privacy: .public) item=\(item.name, privacy: .public) chunk=\(chunk.index, privacy: .public) offset=\(cursor, privacy: .public) length=\(bytesFromChunk, privacy: .public) returnedBytes=\(cached.count, privacy: .public)")
                appendDebug("chunk-cache-hit path=\(item.path) chunk=\(chunk.index) offset=\(cursor) length=\(bytesFromChunk) returnedBytes=\(cached.count)")
                output.append(cached)
                cursor += Int64(cached.count)
                continue
            }

            supadriveFSKitLogger.info("supadrive-fskit backend range request bucket=\((chunk.bucket ?? backing.bucket ?? "presigned-url"), privacy: .public) key=\((chunk.key ?? item.path), privacy: .public) path=\(item.path, privacy: .public) range=\(rangeHeader, privacy: .public) offset=\(cursor, privacy: .public) length=\(bytesFromChunk, privacy: .public) chunk=\(chunk.index, privacy: .public)")
            appendDebug("chunk-range-request path=\(item.path) key=\(chunk.key ?? item.path) chunk=\(chunk.index) range=\(rangeHeader) offset=\(cursor) length=\(bytesFromChunk)")
            let data = try fetch(url: objectURL, rangeHeader: rangeHeader)
            storeRangeCache(data, at: cacheURL, itemPath: item.path)

            let snapshot = statsQueue.sync { () -> (Int, Int, Int) in
                requestCount += 1
                totalBackendBytes += data.count
                largestRangeBytes = max(largestRangeBytes, data.count)
                return (requestCount, totalBackendBytes, largestRangeBytes)
            }
            supadriveFSKitLogger.info("supadrive-fskit backend range response bucket=\((chunk.bucket ?? backing.bucket ?? "presigned-url"), privacy: .public) key=\((chunk.key ?? item.path), privacy: .public) path=\(item.path, privacy: .public) range=\(rangeHeader, privacy: .public) returnedBytes=\(data.count, privacy: .public) requestCount=\(snapshot.0, privacy: .public) totalBackendBytes=\(snapshot.1, privacy: .public) largestRangeBytes=\(snapshot.2, privacy: .public) chunk=\(chunk.index, privacy: .public)")
            appendDebug("chunk-range-response path=\(item.path) key=\(chunk.key ?? item.path) chunk=\(chunk.index) range=\(rangeHeader) returnedBytes=\(data.count) requestCount=\(snapshot.0) totalBackendBytes=\(snapshot.1) largestRangeBytes=\(snapshot.2)")
            output.append(data)
            cursor += Int64(data.count)
        }
        return .available(output)
    }

    private func requestMissingRange(item: SupadriveFSKitItem, missing: SupadriveProgressiveMissingRange) {
        let liveItem = currentItem(matching: item) ?? item
        guard let backing = liveItem.backing else {
            return
        }
        writePriorityRequest(
            item: liveItem,
            backing: backing,
            requestedOffset: missing.offset,
            requestedLength: missing.length
        )
    }

    private func writePriorityRequest(
        item: SupadriveFSKitItem,
        backing: SupadriveFSKitFileConfig,
        requestedOffset: Int64,
        requestedLength: Int64
    ) {
        let createdAt = ISO8601DateFormatter().string(from: Date())
        let availableChunks = (backing.chunks ?? []).filter { chunk in
            chunk.status == nil || chunk.status == "available"
        }
        let chunkSize = supadriveResolvedChunkSizeBytes(
            configured: backing.chunkSizeBytes,
            firstAvailableChunkLength: availableChunks.min(by: { $0.offset < $1.offset })?.length
        )
        let logicalSize = max(backing.logicalSizeBytes, Int64(item.size))
        let requested = supadriveProgressiveChunkRequests(
            requestedOffset: requestedOffset,
            requestedLength: requestedLength,
            chunkSize: chunkSize,
            logicalSizeBytes: logicalSize
        )
        guard let startIndex = requested.first?.index, let endIndex = requested.last?.index else {
            return
        }
        let requestedChunks = requested.map { chunk -> [String: Any] in
            [
                "index": chunk.index,
                "offset": chunk.offset,
                "length": chunk.length,
                "key": "\(backing.key ?? item.path).chunk-\(String(format: "%06d", chunk.index))"
            ]
        }
        // Stable per missing range, so a waiting read never piles up request files.
        let requestID = "\(supadriveStableID(for: "\(item.path)|\(requestedOffset)|\(requestedLength)"))"
        let serverFileID = remoteFileID(for: item)
        if serverFileID == nil {
            supadriveFSKitLogger.error("supadrive-fskit priority request missing server fileID path=\(item.path, privacy: .public) requestID=\(requestID, privacy: .public)")
        }
        let fileID = serverFileID ?? "\(supadriveStableID(for: item.path))"
        let payload: [String: Any] = [
            "schemaVersion": 1,
            "requestID": requestID,
            "fileID": fileID,
            "path": item.path,
            "requestedOffset": requestedOffset,
            "requestedLength": requestedLength,
            "chunks": requestedChunks,
            "requestingDeviceID": currentNamespace().deviceID ?? cacheRoot.deletingLastPathComponent().lastPathComponent,
            "createdAt": createdAt
        ]
        let requestRoot = cacheRoot.deletingLastPathComponent().appendingPathComponent("PriorityRequests", isDirectory: true)
        let requestURL = requestRoot.appendingPathComponent("\(requestID).json")
        do {
            try fileManager.createDirectory(at: requestRoot, withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: requestURL, options: [.atomic])
            supadriveFSKitLogger.notice("supadrive-fskit progressivePriorityRequest path=\(item.path, privacy: .public) requestID=\(requestID, privacy: .public) offset=\(requestedOffset, privacy: .public) length=\(requestedLength, privacy: .public) chunks=\(startIndex, privacy: .public)...\(max(startIndex, endIndex), privacy: .public)")
            appendDebug("priority-request path=\(item.path) requestID=\(requestID) offset=\(requestedOffset) length=\(requestedLength) chunks=\(startIndex)...\(max(startIndex, endIndex)) url=\(requestURL.path)")
        } catch {
            supadriveFSKitLogger.error("supadrive-fskit priority request write failed path=\(item.path, privacy: .public) error=\(String(describing: error), privacy: .public)")
            appendDebug("priority-request-failed path=\(item.path) error=\(String(describing: error))")
        }
    }

    private func fetch(url: URL, rangeHeader: String) throws -> Data {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue(rangeHeader, forHTTPHeaderField: "Range")

        let started = Date()
        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<Data, Error>!
        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error {
                result = .failure(error)
                semaphore.signal()
                return
            }
            if let httpResponse = response as? HTTPURLResponse {
                guard let body = supadriveHTTPRangeBody(
                    status: httpResponse.statusCode,
                    body: data ?? Data(),
                    rangeHeader: rangeHeader,
                    contentRange: httpResponse.value(forHTTPHeaderField: "Content-Range")
                ) else {
                    result = .failure(SupadriveFSKitRuntimeError.httpStatus(httpResponse.statusCode))
                    semaphore.signal()
                    return
                }
                result = .success(body)
                semaphore.signal()
                return
            }
            result = .success(data ?? Data())
            semaphore.signal()
        }.resume()
        semaphore.wait()
        let data = try result.get()
        throttleDownload(byteCount: data.count, since: started)
        return data
    }

    // Elapsed-time pacing: sleep until this fetch's bytes fit inside the
    // downloadBytesPerSecond budget in CachePolicy.json (0 or missing = unlimited).
    private func throttleDownload(byteCount: Int, since started: Date) {
        guard byteCount > 0, let url = spaceStateFileURL("CachePolicy.json"),
              let data = try? Data(contentsOf: url),
              let config = try? JSONDecoder().decode(SupadriveFSKitCachePolicyConfig.self, from: data),
              let limit = config.downloadBytesPerSecond, limit > 0 else {
            return
        }
        let remaining = Double(byteCount) / Double(limit) - Date().timeIntervalSince(started)
        if remaining > 0 {
            Thread.sleep(forTimeInterval: remaining)
        }
    }

    private func cachedRangeData(exactURL: URL, offset: Int64, length: Int) -> Data? {
        if let cached = try? Data(contentsOf: exactURL), cached.count == length {
            return cached
        }
        let directory = exactURL.deletingLastPathComponent()
        let names = (try? fileManager.contentsOfDirectory(atPath: directory.path)) ?? []
        guard let cover = supadriveCoveringRangeName(names: names, offset: offset, length: length) else {
            return nil
        }
        let url = directory.appendingPathComponent(cover.name)
        guard let data = try? Data(contentsOf: url) else {
            return nil
        }
        return supadriveCoveringRangeSlice(
            offset: offset,
            length: length,
            fileOffset: cover.fileOffset,
            fileLength: cover.fileLength,
            data: data
        )
    }

    private func storeRangeCache(_ data: Data, at url: URL, itemPath: String) {
        guard admitRangeCacheWrite(itemPath: itemPath, incomingBytes: data.count) else {
            return
        }
        do {
            try fileManager.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: [.atomic])
        } catch {
            // The bytes already arrived. A full or unavailable cache must not
            // turn a successful remote read into a playback failure.
            supadriveFSKitLogger.error("supadrive-fskit cache write failed path=\(itemPath, privacy: .public) error=\(String(describing: error), privacy: .public)")
        }
    }

    private func cacheURL(item: SupadriveFSKitItem, offset: Int64, length: Int) -> URL {
        cacheURL(
            item: item,
            cacheIdentity: "\(item.backing?.bucket ?? "presigned-url")|\(item.backing?.key ?? item.path)|\(item.path)",
            offset: offset,
            length: length
        )
    }

    private func cacheURL(item: SupadriveFSKitItem, cacheIdentity: String, offset: Int64, length: Int) -> URL {
        let cacheKey = supadriveStableID(for: cacheIdentity)
        return cacheRoot
            .appendingPathComponent(String(cacheKey, radix: 16), isDirectory: true)
            .appendingPathComponent("range-\(offset)-\(length).bin")
    }

    private func spaceStateFileURL(_ name: String) -> URL? {
        namespaceURL?.deletingLastPathComponent().appendingPathComponent(name)
    }

    private func loadPinnedPaths() -> [String] {
        guard let url = spaceStateFileURL("Pinned.json"),
              let data = try? Data(contentsOf: url),
              let config = try? JSONDecoder().decode(SupadriveFSKitPinListConfig.self, from: data) else {
            return []
        }
        return config.paths ?? []
    }

    private func loadCacheSizeBytes() -> Int64 {
        guard let url = spaceStateFileURL("CachePolicy.json"),
              let data = try? Data(contentsOf: url),
              let config = try? JSONDecoder().decode(SupadriveFSKitCachePolicyConfig.self, from: data),
              let size = config.cacheSizeBytes, size > 0 else {
            return supadriveDefaultCacheSizeBytes
        }
        return size
    }

    private func cacheFileInventory() -> [SupadriveCacheFileState] {
        guard let directories = try? fileManager.contentsOfDirectory(
            at: cacheRoot,
            includingPropertiesForKeys: [.isDirectoryKey]
        ) else {
            return []
        }
        var files: [SupadriveCacheFileState] = []
        for directory in directories {
            guard (try? directory.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else {
                continue
            }
            let children = (try? fileManager.contentsOfDirectory(
                at: directory,
                includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey]
            )) ?? []
            for child in children where child.lastPathComponent.hasPrefix("range-") {
                let values = try? child.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
                files.append(SupadriveCacheFileState(
                    directoryName: directory.lastPathComponent,
                    fileName: child.lastPathComponent,
                    sizeBytes: Int64(values?.fileSize ?? 0),
                    modifiedAt: values?.contentModificationDate ?? Date(timeIntervalSince1970: 0)
                ))
            }
        }
        return files
    }

    /// Enforces the cache size cap before a range write. Evicts unpinned range
    /// files oldest-first; returns false when the range must not be cached
    /// (unpinned and no unpinned bytes left to reclaim).
    private func admitRangeCacheWrite(itemPath: String, incomingBytes: Int) -> Bool {
        let pinnedPaths = loadPinnedPaths()
        let cacheSizeBytes = loadCacheSizeBytes()
        let pinnedDirectories = supadrivePinnedCacheDirectoryNames(
            namespace: currentNamespace(),
            pinnedPaths: pinnedPaths
        )
        let plan = supadriveCacheEvictionPlan(
            files: cacheFileInventory(),
            pinnedDirectoryNames: pinnedDirectories,
            cacheSizeBytes: cacheSizeBytes,
            incomingBytes: Int64(incomingBytes)
        )
        for victim in plan.victims {
            let victimURL = cacheRoot
                .appendingPathComponent(victim.directoryName, isDirectory: true)
                .appendingPathComponent(victim.fileName)
            try? fileManager.removeItem(at: victimURL)
        }
        if !plan.victims.isEmpty {
            supadriveFSKitLogger.notice("supadrive-fskit cache evicted files=\(plan.victims.count, privacy: .public) cap=\(cacheSizeBytes, privacy: .public) incoming=\(incomingBytes, privacy: .public) path=\(itemPath, privacy: .public)")
            appendDebug("cache-evict files=\(plan.victims.count) cap=\(cacheSizeBytes) incoming=\(incomingBytes) path=\(itemPath)")
        }
        if !plan.fits, !supadriveIsPathPinned(itemPath, pinnedPaths: pinnedPaths) {
            supadriveFSKitLogger.notice("supadrive-fskit cache full, skipping range cache write path=\(itemPath, privacy: .public) incoming=\(incomingBytes, privacy: .public) cap=\(cacheSizeBytes, privacy: .public)")
            appendDebug("cache-full-skip path=\(itemPath) incoming=\(incomingBytes) cap=\(cacheSizeBytes)")
            return false
        }
        return true
    }

    func prepareLocalDirectory(path: String) throws {
        let directoryURL = writeRoot
            .appendingPathComponent("directories", isDirectory: true)
            .appendingPathComponent(String(supadriveStableID(for: "dir:\(path)"), radix: 16), isDirectory: true)
        try fileManager.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        supadriveFSKitLogger.info("supadrive-fskit staged directory create path=\(path, privacy: .public) statePath=\(directoryURL.path, privacy: .public)")
    }

    func prepareStagedFile(path: String) throws -> URL {
        let stagedURL = stagingURL(path: path)
        try fileManager.createDirectory(at: stagedURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !fileManager.fileExists(atPath: stagedURL.path) {
            fileManager.createFile(atPath: stagedURL.path, contents: nil)
        }
        supadriveFSKitLogger.info("supadrive-fskit staged create path=\(path, privacy: .public) stagedPath=\(stagedURL.path, privacy: .public)")
        return stagedURL
    }

    private func prepareSparseStage(item: SupadriveFSKitItem) throws {
        guard item.stagedURL == nil, item.backing?.backendType == "chunked-s3" else { return }
        let stagedURL = try prepareStagedFile(path: item.path)
        let handle = try FileHandle(forWritingTo: stagedURL)
        guard flock(handle.fileDescriptor, LOCK_EX) == 0 else { throw POSIXError(.EIO) }
        defer { flock(handle.fileDescriptor, LOCK_UN); try? handle.close() }
        try handle.truncate(atOffset: 0)
        item.stagedURL = stagedURL
        item.dirtyRanges = []
    }

    func writeStaged(item: SupadriveFSKitItem, contents: Data, offset: off_t) throws -> Int {
        guard offset >= 0 else { throw SupadriveFSKitRuntimeError.invalidRange }
        return try writeQueue.sync {
            try prepareSparseStage(item: item)
            guard let stagedURL = item.stagedURL else {
                throw SupadriveFSKitWriteError.missingStagingFile
            }
            let handle = try FileHandle(forWritingTo: stagedURL)
            guard flock(handle.fileDescriptor, LOCK_EX) == 0 else { throw POSIXError(.EIO) }
            defer {
                flock(handle.fileDescriptor, LOCK_UN)
                try? handle.close()
            }
            try handle.seek(toOffset: UInt64(offset))
            try handle.write(contentsOf: contents)
            if let ranges = item.dirtyRanges, !contents.isEmpty {
                item.dirtyRanges = supadriveMergeDirtyRanges(ranges + [SupadriveFSKitDirtyRange(
                    start: Int64(offset), end: Int64(offset) + Int64(contents.count)
                )])
            }
            let size = try fileManager.attributesOfItem(atPath: stagedURL.path)[.size] as? NSNumber
            let logicalSize = max(Int64(item.size), size?.int64Value ?? Int64(offset) + Int64(contents.count))
            item.size = UInt64(max(0, logicalSize))
            item.modifiedTime = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
            try persistWrittenFile(item: item)
            if supadriveIsVolumeIconName(item.name) {
                item.flagsOverride = (item.flagsOverride ?? 0) | supadriveUFHidden
                applyCustomIconMetadata(to: rootItem)
            }
            supadriveFSKitLogger.info("supadrive-fskit write-callback path=\(item.path, privacy: .public) offset=\(Int64(offset), privacy: .public) length=\(contents.count, privacy: .public) stagedPath=\(stagedURL.path, privacy: .public) logicalSize=\(Int64(item.size), privacy: .public)")
            return contents.count
        }
    }

    func setLocalAttributes(item: SupadriveFSKitItem, newAttributes: FSItem.SetAttributesRequest) throws -> FSItem.Attributes {
        try writeQueue.sync {
            let canUpdateMetadata = item.canModifyLocally || (item.type == .file && item.backing?.backendType == "chunked-s3")
            var shouldPersistWrittenFile = false

            // Volume branding needs root flags (UF_CUSTOMICON) even though root is not localOnly.
            if newAttributes.isValid(.flags), canUpdateMetadata || item.path == "/" {
                item.flagsOverride = newAttributes.flags
                newAttributes.consumedAttributes.insert(.flags)
                if item.path == "/" || (item.flagsOverride ?? 0) & supadriveUFCustomIcon != 0 {
                    let hasCustomIcon = (item.flagsOverride ?? 0) & supadriveUFCustomIcon != 0
                    item.xattrs[supadriveFinderInfoXattrName] = supadriveFinderInfoData(
                        existing: item.xattrs[supadriveFinderInfoXattrName],
                        hasCustomIcon: hasCustomIcon
                    )
                }
            }
            if newAttributes.isValid(.mode), canUpdateMetadata {
                item.modeOverride = newAttributes.mode
                newAttributes.consumedAttributes.insert(.mode)
            }
            if newAttributes.isValid(.accessTime), canUpdateMetadata {
                item.accessTime = newAttributes.accessTime
                newAttributes.consumedAttributes.insert(.accessTime)
            }
            if newAttributes.isValid(.modifyTime), canUpdateMetadata {
                item.modifiedTime = newAttributes.modifyTime
                newAttributes.consumedAttributes.insert(.modifyTime)
                shouldPersistWrittenFile = item.stagedURL != nil
            }
            if newAttributes.isValid(.changeTime), canUpdateMetadata {
                item.changeTime = newAttributes.changeTime
                newAttributes.consumedAttributes.insert(.changeTime)
            }
            if newAttributes.isValid(.birthTime), canUpdateMetadata {
                item.birthTime = newAttributes.birthTime
                newAttributes.consumedAttributes.insert(.birthTime)
            }

            if newAttributes.isValid(.size), item.type == .file {
                try prepareSparseStage(item: item)
                if let stagedURL = item.stagedURL {
                    if newAttributes.size <= item.size {
                        let handle = try FileHandle(forWritingTo: stagedURL)
                        guard flock(handle.fileDescriptor, LOCK_EX) == 0 else { throw POSIXError(.EIO) }
                        defer {
                            flock(handle.fileDescriptor, LOCK_UN)
                            try? handle.close()
                        }
                        try handle.truncate(atOffset: newAttributes.size)
                        item.size = newAttributes.size
                        if let ranges = item.dirtyRanges {
                            item.dirtyRanges = ranges.compactMap { range in
                                let end = min(range.end, Int64(newAttributes.size))
                                return end > range.start ? SupadriveFSKitDirtyRange(start: range.start, end: end) : nil
                            }
                        }
                        let now = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
                        item.modifiedTime = now
                        item.changeTime = now
                        newAttributes.consumedAttributes.insert(.size)
                        shouldPersistWrittenFile = true
                        appendDebug("setattrs-size path=\(item.path) size=\(item.size)")
                    } else {
                        item.size = newAttributes.size
                        let now = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
                        item.modifiedTime = now
                        item.changeTime = now
                        newAttributes.consumedAttributes.insert(.size)
                        shouldPersistWrittenFile = true
                        appendDebug("setattrs-size-expand-logical-only path=\(item.path) size=\(item.size)")
                    }
                }
            }

            if shouldPersistWrittenFile {
                try persistWrittenFile(item: item)
            }
            return item.attributes
        }
    }

    func forgetWrittenPaths(_ paths: [String]) throws {
        guard !paths.isEmpty else {
            return
        }
        try writeQueue.sync {
            try supadriveUpdateWriteManifest(at: writeManifestURL) { manifest in
                let normalized = Set(paths.map(supadriveNormalizePath))
                manifest.files.removeAll { normalized.contains(supadriveNormalizePath($0.path)) }
                manifest.files.removeAll { supadriveIsAppleDoublePath($0.path) }
            }
        }
    }

    func removeLocalItem(_ item: SupadriveFSKitItem) throws {
        let paths = item.flattened().map(\.path)
        for staged in item.flattened().compactMap(\.stagedURL) {
            try? fileManager.removeItem(at: staged.deletingLastPathComponent())
        }
        try forgetWrittenPaths(paths)
        supadriveFSKitLogger.info("supadrive-fskit local remove path=\(item.path, privacy: .public) paths=\(paths.count, privacy: .public)")
    }

    func remoteFileID(for item: SupadriveFSKitItem) -> String? {
        if let itemID = item.backing?.fileID?.trimmingCharacters(in: .whitespacesAndNewlines), !itemID.isEmpty {
            return itemID
        }
        let path = supadriveNormalizePath(item.path)
        if let file = currentNamespace().files.first(where: { supadriveNormalizePath($0.path) == path }),
           let itemID = file.fileID?.trimmingCharacters(in: .whitespacesAndNewlines),
           !itemID.isEmpty {
            return itemID
        }
        return nil
    }

    func remoteDeleteIdentity(for item: SupadriveFSKitItem) -> (itemID: String, version: Int64)? {
        if let itemID = item.remoteItemID?.trimmingCharacters(in: .whitespacesAndNewlines), !itemID.isEmpty {
            return (itemID, max(item.remoteVersion ?? 0, 1))
        }
        let path = supadriveNormalizePath(item.path)
        let current = currentNamespace()
        if let file = current.files.first(where: { supadriveNormalizePath($0.path) == path }),
           let itemID = file.fileID?.trimmingCharacters(in: .whitespacesAndNewlines),
           !itemID.isEmpty {
            return (itemID, max(file.version ?? 0, 1))
        }
        if let directory = current.directories?.first(where: { supadriveNormalizePath($0.path) == path }) {
            let itemID = directory.itemID.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !itemID.isEmpty else {
                return nil
            }
            return (itemID, max(directory.version ?? 0, 1))
        }
        return nil
    }

    func deleteItemTree(_ item: SupadriveFSKitItem) throws {
        for child in item.children {
            try deleteItemTree(child)
        }
        let identity = remoteDeleteIdentity(for: item)
        guard item.canModifyLocally || identity != nil else {
            throw POSIXError(.EROFS)
        }
        try removeLocalItem(item)
        if identity != nil {
            try persistDeletedItem(item)
        }
    }

    func persistDeletedItem(_ item: SupadriveFSKitItem) throws {
        guard let identity = remoteDeleteIdentity(for: item) else {
            throw POSIXError(.EROFS)
        }
        let itemID = identity.itemID
        let version = identity.version
        guard !item.isAppleDoubleSidecar, !item.isHiddenVolumeMeta else {
            return
        }
        let current = currentNamespace()
        try writeQueue.sync {
            try supadriveUpdateWriteManifest(at: writeManifestURL) { manifest in
                manifest.files.removeAll { supadriveNormalizePath($0.path) == supadriveNormalizePath(item.path) }
                let formatter = ISO8601DateFormatter()
                formatter.formatOptions = [.withInternetDateTime]
                manifest.files.append(SupadriveFSKitWrittenFile(
                    operation: "delete",
                    itemID: itemID,
                    parentItemID: nil,
                    baseRevision: current.revision ?? 0,
                    baseVersion: version,
                    idempotencyKey: "delete-\(UUID().uuidString.lowercased())",
                    path: item.path,
                    stagedPath: "",
                    logicalSizeBytes: 0,
                    modifiedTime: formatter.string(from: Date()),
                    workspace: current.workspace ?? "supadrive-dev",
                    type: item.type == .directory ? "folder" : supadriveContentType(for: item.path)
                ))
            }
        }
        supadriveFSKitLogger.info("supadrive-fskit queued delete path=\(item.path, privacy: .public) itemID=\(itemID, privacy: .public)")
    }

    static func applyPendingDeleteTombstones(to root: SupadriveFSKitItem, writeManifestURL: URL) {
        guard let data = try? Data(contentsOf: writeManifestURL),
              let manifest = try? JSONDecoder().decode(SupadriveFSKitWriteManifest.self, from: data) else {
            return
        }
        let pending = Set(
            manifest.files
                .filter { $0.operation == "delete" }
                .map { supadriveNormalizePath($0.path) }
        )
        guard !pending.isEmpty else {
            return
        }
        func strip(_ item: SupadriveFSKitItem) {
            item.children.removeAll { pending.contains(supadriveNormalizePath($0.path)) }
            for child in item.children {
                strip(child)
            }
        }
        strip(root)
    }

    func renameLocalItem(_ item: SupadriveFSKitItem, toName name: String, path: String, parentID: UInt64, replacing backing: SupadriveFSKitFileConfig? = nil) throws {
        let oldPaths = item.flattened().map(\.path)
        try forgetWrittenPaths(oldPaths)
        if let backing {
            item.backing = backing
            item.localOnly = false
        }
        item.rename(toName: name, path: path, parentID: parentID)
        for staged in item.flattened() where staged.stagedURL != nil {
            try persistWrittenFile(item: staged)
        }
        supadriveFSKitLogger.info("supadrive-fskit local rename oldPaths=\(oldPaths.count, privacy: .public) newPath=\(item.path, privacy: .public)")
    }

    /// Recreate unpublished local files from WriteManifest after remount.
    /// `rehydrateStagedFiles` only attaches staging to items already in the
    /// namespace tree; a create that has not published yet is missing there.
    private func materializePendingWrites(on root: SupadriveFSKitItem) {
        guard let data = try? Data(contentsOf: writeManifestURL),
              let manifest = try? JSONDecoder().decode(SupadriveFSKitWriteManifest.self, from: data) else {
            return
        }
        let now = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
        for written in manifest.files {
            if (written.operation ?? "").caseInsensitiveCompare("delete") == .orderedSame {
                continue
            }
            let path = supadriveNormalizePath(written.path)
            guard !path.isEmpty, !supadriveIsHiddenVolumeMetaPath(path) else {
                continue
            }
            let stagedURL: URL
            if !written.stagedPath.isEmpty, fileManager.fileExists(atPath: written.stagedPath) {
                stagedURL = URL(fileURLWithPath: written.stagedPath)
            } else {
                let fallback = stagingURL(path: path)
                guard fileManager.fileExists(atPath: fallback.path) else {
                    continue
                }
                stagedURL = fallback
            }
            let diskSize = (try? fileManager.attributesOfItem(atPath: stagedURL.path)[.size] as? NSNumber)?.uint64Value ?? 0
            let size = written.dirtyRanges == nil
                ? max(UInt64(max(0, written.logicalSizeBytes)), diskSize)
                : UInt64(max(0, written.logicalSizeBytes))
            if let existing = item(at: path, under: root) {
                existing.stagedURL = stagedURL
                existing.size = size
                existing.dirtyRanges = written.dirtyRanges
                existing.localOnly = existing.backing == nil
                continue
            }
            let parentPath = URL(fileURLWithPath: path).deletingLastPathComponent().path
            let parent = ensureLocalDirectory(path: parentPath == "." || parentPath.isEmpty ? "/" : parentPath, under: root)
            let name = URL(fileURLWithPath: path).lastPathComponent
            guard parent.child(named: name) == nil else {
                continue
            }
            let item = SupadriveFSKitItem(
                id: supadriveStableID(for: "file:\(path)"),
                parentID: parent.id.rawValue,
                name: name,
                path: path,
                type: .file,
                size: size,
                modifiedTime: now,
                stagedURL: stagedURL,
                dirtyRanges: written.dirtyRanges,
                localOnly: true
            )
            parent.children.append(item)
            parent.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            supadriveFSKitLogger.info("supadrive-fskit materialized pending write path=\(path, privacy: .public) size=\(size, privacy: .public)")
        }
    }

    private func item(at path: String, under root: SupadriveFSKitItem) -> SupadriveFSKitItem? {
        let normalized = supadriveNormalizePath(path)
        if normalized == "/" {
            return root
        }
        var current = root
        for component in normalized.split(separator: "/").map(String.init) {
            guard let child = current.child(named: component) else {
                return nil
            }
            current = child
        }
        return current
    }

    private func ensureLocalDirectory(path: String, under root: SupadriveFSKitItem) -> SupadriveFSKitItem {
        let normalized = supadriveNormalizePath(path)
        if normalized == "/" {
            return root
        }
        var current = root
        var built = ""
        let now = timespec(tv_sec: Int(Date().timeIntervalSince1970), tv_nsec: 0)
        for component in normalized.split(separator: "/").map(String.init) {
            built += "/\(component)"
            if let child = current.child(named: component) {
                current = child
                continue
            }
            let directory = SupadriveFSKitItem(
                id: supadriveStableID(for: "local-dir:\(built)"),
                parentID: current.id.rawValue,
                name: component,
                path: built,
                type: .directory,
                modifiedTime: now,
                localOnly: true
            )
            current.children.append(directory)
            current.children.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            current = directory
        }
        return current
    }

    private func rehydrateStagedFiles(on root: SupadriveFSKitItem) {
        let pending = (try? supadriveLoadWriteManifest(from: writeManifestURL).files) ?? []
        for item in root.flattened() where item.type == .file {
            let written = pending.last { supadriveNormalizePath($0.path) == supadriveNormalizePath(item.path) }
            if item.backing != nil && written == nil {
                continue
            }
            let url = stagingURL(path: item.path)
            guard fileManager.fileExists(atPath: url.path) else {
                continue
            }
            let stagedSize = (try? fileManager.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.uint64Value ?? 0
            item.stagedURL = url
            item.dirtyRanges = written?.dirtyRanges
            if let written, written.dirtyRanges != nil {
                item.size = UInt64(max(0, written.logicalSizeBytes))
                continue
            }
            let namespaceSize = item.size
            let size = supadriveOverlayStagedSize(namespaceSize: namespaceSize, stagedSize: stagedSize)
            if size != item.size {
                item.size = size
            }
            if stagedSize > namespaceSize {
                enqueueStagedSizeRepair(item: item, stagedURL: url, stagedSize: Int64(stagedSize))
            }
        }
    }

    private func enqueueStagedSizeRepair(item: SupadriveFSKitItem, stagedURL: URL, stagedSize: Int64) {
        let snapshot = namespace
        let path = item.path
        let itemID = item.backing?.fileID
        let version = item.backing?.version
        let parentPath = URL(fileURLWithPath: path).deletingLastPathComponent().path
        let parentItemID: String? = {
            if parentPath == "/" || parentPath == "" || parentPath == "." {
                return nil
            }
            return snapshot.directories?.first(where: {
                supadriveNormalizePath($0.path) == supadriveNormalizePath(parentPath)
            })?.itemID
        }()
        writeQueue.async { [self] in
            do {
                try supadriveUpdateWriteManifest(at: writeManifestURL) { manifest in
                    if let existing = manifest.files.first(where: { $0.path == path }), existing.logicalSizeBytes >= stagedSize {
                        return
                    }
                    let formatter = ISO8601DateFormatter()
                    formatter.formatOptions = [.withInternetDateTime]
                    manifest.files.removeAll { $0.path == path }
                    manifest.files.append(SupadriveFSKitWrittenFile(
                        operation: itemID == nil ? "create" : "replace",
                        itemID: itemID,
                        parentItemID: parentItemID,
                        baseRevision: snapshot.revision ?? 0,
                        baseVersion: version,
                        idempotencyKey: "write-\(UUID().uuidString.lowercased())",
                        path: path,
                        stagedPath: stagedURL.path,
                        logicalSizeBytes: stagedSize,
                        modifiedTime: formatter.string(from: Date()),
                        workspace: snapshot.workspace ?? "supadrive-dev",
                        type: supadriveContentType(for: path)
                    ))
                }
            } catch {
                supadriveFSKitLogger.error("supadrive-fskit staged repair failed path=\(path, privacy: .public) error=\(String(describing: error), privacy: .public)")
            }
        }
    }

    private func stagingURL(path: String) -> URL {
        writeRoot
            .appendingPathComponent(String(supadriveStableID(for: "write:\(path)"), radix: 16), isDirectory: true)
            .appendingPathComponent(URL(fileURLWithPath: path).lastPathComponent)
    }

    private func persistWrittenFile(item: SupadriveFSKitItem) throws {
        guard let stagedURL = item.stagedURL else {
            return
        }
        guard !item.isAppleDoubleSidecar else {
            supadriveFSKitLogger.info("supadrive-fskit skip appledouble write manifest path=\(item.path, privacy: .public)")
            return
        }
        guard !item.isHiddenVolumeMeta else {
            supadriveFSKitLogger.info("supadrive-fskit skip volume meta write manifest path=\(item.path, privacy: .public)")
            return
        }
        let current = currentNamespace()
        try supadriveUpdateWriteManifest(at: writeManifestURL) { manifest in
            manifest.files.removeAll { supadriveIsHiddenVolumeMetaPath($0.path) }
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime]
            let modifiedTime = formatter.string(from: Date(timeIntervalSince1970: TimeInterval(item.modifiedTime.tv_sec)))
            let existingIndex = manifest.files.lastIndex { $0.path == item.path }
            let existing = existingIndex.map { manifest.files[$0] }
            let diskSize = (try? fileManager.attributesOfItem(atPath: stagedURL.path)[.size] as? NSNumber)?.int64Value ?? Int64(item.size)
            let logicalSize = item.dirtyRanges == nil ? max(Int64(item.size), diskSize) : Int64(item.size)
            let parentPath = URL(fileURLWithPath: item.path).deletingLastPathComponent().path
            let parentItemID: String?
            if parentPath == "/" {
                parentItemID = nil
            } else if let resolved = current.directories?.first(where: {
                supadriveNormalizePath($0.path) == supadriveNormalizePath(parentPath)
            })?.itemID {
                parentItemID = resolved
            } else {
                throw SupadriveFSKitWriteError.unresolvedParent(parentPath)
            }
            let sizeChanged = existing.map { $0.logicalSizeBytes != logicalSize } ?? false
            let dirtyRanges = item.dirtyRanges.map { ranges in
                supadriveMergeDirtyRanges((existing?.dirtyRanges ?? []) + ranges).compactMap { range in
                    let end = min(range.end, logicalSize)
                    return end > range.start ? SupadriveFSKitDirtyRange(start: range.start, end: end) : nil
                }
            }
            item.dirtyRanges = dirtyRanges
            var written = SupadriveFSKitWrittenFile(
                operation: existing == nil
                    ? (item.backing == nil ? "create" : "replace")
                    : (sizeChanged && item.backing != nil ? "replace" : (existing?.operation ?? (item.backing == nil ? "create" : "replace"))),
                itemID: existing?.itemID ?? item.backing?.fileID,
                parentItemID: existing?.parentItemID ?? parentItemID,
                baseRevision: existing?.baseRevision ?? current.revision ?? 0,
                baseVersion: existing?.baseVersion ?? item.backing?.version,
                idempotencyKey: "write-\(UUID().uuidString.lowercased())",
                path: item.path,
                stagedPath: stagedURL.path,
                logicalSizeBytes: logicalSize,
                modifiedTime: modifiedTime,
                workspace: current.workspace ?? "supadrive-dev",
                type: supadriveContentType(for: item.path)
            )
            written.dirtyRanges = dirtyRanges
            if let existingIndex, existing?.sparseReady != true {
                manifest.files.remove(at: existingIndex)
            }
            manifest.files.append(written)
        }
    }
}
