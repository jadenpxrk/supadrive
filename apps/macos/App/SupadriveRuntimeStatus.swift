import Foundation

struct SupadriveRuntimeStatus {
    var mounted = false
    var syncWatcherAlive = false
    var mountPath = ""
    var syncWatcherPID = ""
    var syncWatcherCommand = ""
    var namespacePath = ""
    var cacheRoot = ""
    var writeManifestPath = ""
    var priorityRequestsDir = ""
    var logRoot = ""
    var lastSync = ""
    var namespaceFileCount = 0
    var namespaceLogicalBytes: Int64 = 0
    var namespaceWorkspaceCount = 0
    var namespaceSourceCount = 0
    var namespaceLatestModified = ""
    var namespaceMetadataLoaded = false
    var cacheSizeBytes: Int64 = 0
    var pendingWriteCount = 0
    var pendingWriteBytes: Int64 = 0
    var pendingWriteUploadedBytes: Int64 = 0
    var publishedWriteCount = 0
    var pendingPriorityRequestCount = 0
    var volumeFreeBytes: Int64?
    var volumeCapacityBytes: Int64?
    var volumeFileSystemType = ""
    var stateLoaded = false
    var fskitDiscovered = false
    var fskitEnabled = false
    var fskitElectedMatchesBundled = false
    var fskitElectedPath = ""
    var fskitStaleRegistrationCount = 0
    var rawOutput = "No status yet"

    init() {}

    init(output: String) {
        rawOutput = output
        let values = Dictionary(uniqueKeysWithValues: output
            .split(separator: "\n")
            .compactMap { line -> (String, String)? in
                let parts = line.split(separator: "=", maxSplits: 1).map(String.init)
                guard parts.count == 2 else { return nil }
                return (parts[0], parts[1])
            })
        stateLoaded = values["stateLoaded"] != "false"
        mounted = values["mounted"] == "true" || values["runtime"] == "started"
        syncWatcherAlive = values["syncWatcherAlive"] == "true"
        mountPath = values["mountPath"] ?? ""
        syncWatcherPID = values["syncWatcherPID"] ?? ""
        syncWatcherCommand = values["syncWatcherCommand"] ?? ""
        namespacePath = values["namespacePath"] ?? ""
        cacheRoot = values["cacheRoot"] ?? ""
        writeManifestPath = values["writeManifestPath"] ?? ""
        priorityRequestsDir = values["priorityRequestsDir"] ?? ""
        logRoot = values["logRoot"] ?? ""
        let namespaceUsage = SupadriveLocalStatus.namespaceUsage(path: namespacePath)
        namespaceFileCount = namespaceUsage.fileCount
        namespaceLogicalBytes = namespaceUsage.logicalBytes
        namespaceWorkspaceCount = namespaceUsage.workspaceCount
        namespaceSourceCount = namespaceUsage.sourceCount
        namespaceLatestModified = namespaceUsage.latestModified
        namespaceMetadataLoaded = namespaceUsage.loaded
        cacheSizeBytes = SupadriveLocalStatus.directorySize(path: cacheRoot)
        let pendingProgress = SupadriveLocalStatus.pendingWriteProgress(writeManifestPath: writeManifestPath, namespacePath: namespacePath)
        pendingWriteCount = Int(values["pendingWriteCount"] ?? "") ?? pendingProgress.count
        pendingWriteBytes = Int64(values["pendingWriteBytes"] ?? "") ?? pendingProgress.logicalBytes
        pendingWriteUploadedBytes = Int64(values["pendingWriteUploadedBytes"] ?? "") ?? pendingProgress.uploadedBytes
        publishedWriteCount = SupadriveLocalStatus.publishedWriteCount(writeManifestPath: writeManifestPath)
        pendingPriorityRequestCount = SupadriveLocalStatus.visibleFileCount(path: priorityRequestsDir)
        fskitDiscovered = values["fskitDiscovered"] == "true"
        fskitEnabled = values["fskitEnabled"] == "true"
        fskitElectedMatchesBundled = values["fskitElectedMatchesBundled"] == "true"
        fskitElectedPath = values["fskitElectedPath"] ?? ""
        fskitStaleRegistrationCount = Int(values["fskitStaleRegistrationCount"] ?? "") ?? 0
        lastSync = SupadriveLocalStatus.lastSyncSummary(logRoot: logRoot)
        if mounted, !mountPath.isEmpty {
            let volume = SupadriveLocalStatus.volumeSpace(path: mountPath)
            volumeFreeBytes = volume.freeBytes
            volumeCapacityBytes = volume.capacityBytes
            volumeFileSystemType = SupadriveLocalStatus.fileSystemType(path: mountPath)
        }
    }

    func displayMountPath(configuredPath: String) -> String {
        mountPath.isEmpty ? configuredPath : mountPath
    }

    var displayLastSync: String {
        if lastSync.isEmpty {
            return "No sync yet"
        }
        if lastSync.contains("watchUpdate") {
            return "Metadata updated recently"
        }
        if lastSync.contains("watchNoChange") {
            return "Checked recently; no changes"
        }
        if lastSync.contains("backendRequests") {
            return "File updates active"
        }
        return lastSync
    }

    var displayCacheSize: String {
        ByteCountFormatter.string(fromByteCount: cacheSizeBytes, countStyle: .file)
    }

    var displayCacheLocation: String {
        cacheRoot.isEmpty ? "This Mac only" : "This Mac only, hidden local cache"
    }

    var displayNamespaceLogicalSize: String {
        ByteCountFormatter.string(fromByteCount: namespaceLogicalBytes, countStyle: .file)
    }

    var displayPendingUploads: String {
        if pendingWriteCount <= 0 {
            if publishedWriteCount > 0 {
                return "\(publishedWriteCount) file\(publishedWriteCount == 1 ? "" : "s") added"
            }
            return "None"
        }
        let size = ByteCountFormatter.string(fromByteCount: pendingWriteBytes, countStyle: .file)
        let fileText = "\(pendingWriteCount) file\(pendingWriteCount == 1 ? "" : "s")"
        if pendingWriteUploadedBytes > 0 && pendingWriteUploadedBytes < pendingWriteBytes {
            let uploaded = ByteCountFormatter.string(fromByteCount: pendingWriteUploadedBytes, countStyle: .file)
            return "\(fileText) uploading, \(uploaded) of \(size)"
        }
        if pendingWriteUploadedBytes >= pendingWriteBytes && pendingWriteBytes > 0 {
            return "\(fileText) finishing, \(size)"
        }
        return "\(fileText) waiting to upload, \(size)"
    }

    var displayPlaybackPriority: String {
        if pendingPriorityRequestCount <= 0 {
            return "None"
        }
        return "\(pendingPriorityRequestCount) request\(pendingPriorityRequestCount == 1 ? "" : "s") waiting"
    }

    var displayVolumeSpace: String {
        guard mounted else {
            return "Not mounted"
        }
        if mountedFilesystemMismatch {
            return "Path is \(volumeFileSystemType), not Supadrive"
        }
        guard let free = volumeFreeBytes, let capacity = volumeCapacityBytes else {
            return "Unknown"
        }
        let freeText = ByteCountFormatter.string(fromByteCount: free, countStyle: .file)
        let capacityText = ByteCountFormatter.string(fromByteCount: capacity, countStyle: .file)
        return "\(freeText) free of \(capacityText)"
    }

    var volumeSpaceHealthy: Bool {
        guard mounted else {
            return true
        }
        if mountedFilesystemMismatch {
            return false
        }
        return (volumeFreeBytes ?? 0) > 0
    }

    var supadriveVolumeMounted: Bool {
        mounted && !mountedFilesystemMismatch
    }

    var mountedFilesystemMismatch: Bool {
        mounted && !volumeFileSystemType.isEmpty && volumeFileSystemType != "supadrive"
    }
}

enum SupadriveLocalStatus {
    static func volumeSpace(path: String) -> (freeBytes: Int64?, capacityBytes: Int64?) {
        guard !path.isEmpty,
              let output = try? SupadriveCommand.run("/bin/df", ["-k", path], timeout: 3) else {
            return (nil, nil)
        }
        let lines = output
            .split(separator: "\n")
            .map(String.init)
            .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard lines.count >= 2 else {
            return (nil, nil)
        }
        let columns = lines[1].split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
        guard columns.count >= 4,
              let capacityBlocks = Int64(columns[1]),
              let freeBlocks = Int64(columns[3]) else {
            return (nil, nil)
        }
        return (freeBlocks * 1024, capacityBlocks * 1024)
    }

    static func fileSystemType(path: String) -> String {
        guard !path.isEmpty,
              let output = try? SupadriveCommand.run("/usr/bin/stat", ["-f", "%T", path], timeout: 3) else {
            return ""
        }
        return output.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func namespaceFileCount(path: String) -> Int {
        namespaceUsage(path: path).fileCount
    }

    static func namespaceUsage(path: String) -> SupadriveNamespaceUsage {
        guard !path.isEmpty,
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let namespace = try? JSONDecoder().decode(SupadriveNamespace.self, from: data) else {
            return SupadriveNamespaceUsage()
        }
        var seenPaths = Set<String>()
        var workspaceNames = Set<String>()
        var sourceNames = Set<String>()
        var logicalBytes: Int64 = 0
        var latestModified = ""
        for file in namespace.files {
            let normalizedPath = normalizeSupadrivePath(file.path)
            guard !normalizedPath.isEmpty,
                  !normalizedPath.hasPrefix("/._"),
                  !normalizedPath.contains("/._"),
                  seenPaths.insert(normalizedPath.lowercased()).inserted else {
                continue
            }
            logicalBytes += max(0, file.logicalSizeBytes)
            let workspace = file.workspace.isEmpty ? namespace.workspace : file.workspace
            if !workspace.isEmpty {
                workspaceNames.insert(workspace)
            }
            if !file.source.isEmpty {
                sourceNames.insert(file.source)
            }
            if file.modifiedTime.localizedStandardCompare(latestModified) == .orderedDescending {
                latestModified = file.modifiedTime
            }
        }
        return SupadriveNamespaceUsage(
            loaded: true,
            fileCount: seenPaths.count,
            logicalBytes: logicalBytes,
            workspaceCount: workspaceNames.count,
            sourceCount: sourceNames.count,
            latestModified: latestModified
        )
    }

    static func pendingWriteCount(path: String) -> Int {
        pendingWriteSummary(path: path).count
    }

    static func pendingWriteBytes(path: String) -> Int64 {
        pendingWriteSummary(path: path).logicalBytes
    }

    static func pendingWriteProgress(writeManifestPath: String, namespacePath: String) -> (count: Int, logicalBytes: Int64, uploadedBytes: Int64) {
        let pending = pendingWriteSummary(path: writeManifestPath)
        guard pending.count > 0 else {
            return (0, 0, 0)
        }
        let namespaceUploads = namespaceUploadedBytes(path: namespacePath)
        let uploaded = pending.files.reduce(Int64(0)) { partial, file in
            partial + (namespaceUploads[normalizeSupadrivePath(file.path)] ?? 0)
        }
        return (pending.count, pending.logicalBytes, uploaded)
    }

    private static func pendingWriteSummary(path: String) -> (count: Int, logicalBytes: Int64, files: [(path: String, logicalBytes: Int64)]) {
        struct WriteManifest: Decodable {
            struct File: Decodable {
                let path: String?
                let logicalSizeBytes: Int64?
            }
            let files: [File]?
        }
        guard !path.isEmpty,
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let manifest = try? JSONDecoder().decode(WriteManifest.self, from: data),
              let files = manifest.files else {
            return (0, 0, [])
        }
        let pending = files.map { file in
            (
                path: normalizeSupadrivePath(file.path ?? ""),
                logicalBytes: max(0, file.logicalSizeBytes ?? 0)
            )
        }
        let bytes = pending.reduce(Int64(0)) { partial, file in
            partial + file.logicalBytes
        }
        return (pending.count, bytes, pending)
    }

    private static func namespaceUploadedBytes(path: String) -> [String: Int64] {
        struct Namespace: Decodable {
            struct File: Decodable {
                struct Chunk: Decodable {
                    let length: Int64?
                    let status: String?
                }
                let path: String?
                let uploadStatus: String?
                let chunks: [Chunk]?
            }
            let files: [File]?
        }
        guard !path.isEmpty,
              let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
              let namespace = try? JSONDecoder().decode(Namespace.self, from: data),
              let files = namespace.files else {
            return [:]
        }
        var result: [String: Int64] = [:]
        for file in files {
            let key = normalizeSupadrivePath(file.path ?? "")
            guard !key.isEmpty else {
                continue
            }
            let uploaded = (file.chunks ?? []).reduce(Int64(0)) { partial, chunk in
                guard chunk.status == nil || chunk.status == "available" else {
                    return partial
                }
                return partial + max(0, chunk.length ?? 0)
            }
            result[key] = max(result[key] ?? 0, uploaded)
        }
        return result
    }

    private static func normalizeSupadrivePath(_ path: String) -> String {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = trimmed.split(separator: "/").joined(separator: "/")
        return body.isEmpty ? "" : "/\(body)"
    }

    static func directorySize(path: String) -> Int64 {
        guard !path.isEmpty,
              let enumerator = FileManager.default.enumerator(
                at: URL(fileURLWithPath: path),
                includingPropertiesForKeys: [.fileAllocatedSizeKey, .totalFileAllocatedSizeKey],
                options: [.skipsHiddenFiles]
              ) else {
            return 0
        }
        var total: Int64 = 0
        for case let url as URL in enumerator {
            let values = try? url.resourceValues(forKeys: [.fileAllocatedSizeKey, .totalFileAllocatedSizeKey])
            total += Int64(values?.totalFileAllocatedSize ?? values?.fileAllocatedSize ?? 0)
        }
        return total
    }

    static func visibleFileCount(path: String) -> Int {
        guard !path.isEmpty,
              let contents = try? FileManager.default.contentsOfDirectory(
                at: URL(fileURLWithPath: path, isDirectory: true),
                includingPropertiesForKeys: [.isRegularFileKey],
                options: [.skipsHiddenFiles]
              ) else {
            return 0
        }
        return contents.filter { url in
            (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
        }.count
    }

    static func publishedWriteCount(writeManifestPath: String) -> Int {
        guard !writeManifestPath.isEmpty else {
            return 0
        }
        let archivePath = URL(fileURLWithPath: writeManifestPath)
            .deletingLastPathComponent()
            .appendingPathComponent("PublishedWrites", isDirectory: true)
            .path
        return visibleFileCount(path: archivePath)
    }

    static func lastSyncSummary(logRoot: String) -> String {
        guard !logRoot.isEmpty else { return "" }
        let url = URL(fileURLWithPath: logRoot).appendingPathComponent("sync-watcher.log")
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return text
            .split(separator: "\n")
            .reversed()
            .first(where: { $0.contains("watchUpdate") || $0.contains("watchNoChange") || $0.contains("backendRequests") })
            .map(String.init) ?? ""
    }
}

struct SupadriveNamespaceUsage {
    var loaded = false
    var fileCount = 0
    var logicalBytes: Int64 = 0
    var workspaceCount = 0
    var sourceCount = 0
    var latestModified = ""
}
