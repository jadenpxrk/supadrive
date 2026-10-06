import FSKit
import Foundation
import OSLog

let supadriveFSKitLogger = Logger(subsystem: "dev.supadrive.fskit", category: "range")

struct SupadriveFSKitNamespaceConfig: Decodable {
    let schemaVersion: Int?
    let workspace: String?
    let deviceID: String?
    let cacheRoot: String?
    let revision: Int64?
    let directories: [SupadriveFSKitDirectoryConfig]?
    let files: [SupadriveFSKitFileConfig]
}

struct SupadriveFSKitDirectoryConfig: Decodable {
    let itemID: String
    let version: Int64?
    let path: String
    let modifiedTime: String?
}

struct SupadriveFSKitFileConfig: Decodable {
    let fileID: String?
    let version: Int64?
    let path: String
    let logicalSizeBytes: Int64
    let modifiedTime: String?
    let workspace: String?
    let source: String?
    let type: String?
    let backendType: String
    let url: String?
    let bucket: String?
    let region: String?
    let key: String?
    let endpoint: String?
    let tags: [String]?
    let uploadStatus: String?
    let chunkSizeBytes: Int64?
    let chunks: [SupadriveFSKitChunkConfig]?
}

struct SupadriveFSKitChunkConfig: Decodable {
    let index: Int
    let offset: Int64
    let length: Int64
    let bucket: String?
    let region: String?
    let key: String?
    let endpoint: String?
    let url: String?
    let status: String?
    let uploadedAt: String?
}

struct SupadriveFSKitWriteManifest: Codable {
    var schemaVersion: Int
    var files: [SupadriveFSKitWrittenFile]
}

func supadriveLoadWriteManifest(from url: URL, fileManager: FileManager = .default) throws -> SupadriveFSKitWriteManifest {
    if !fileManager.fileExists(atPath: url.path) {
        return SupadriveFSKitWriteManifest(schemaVersion: 1, files: [])
    }
    let data = try Data(contentsOf: url)
    return try JSONDecoder().decode(SupadriveFSKitWriteManifest.self, from: data)
}

// supadrive-sync locks the same sidecar while acknowledging completed uploads.
func supadriveUpdateWriteManifest(at url: URL, update: (inout SupadriveFSKitWriteManifest) throws -> Void) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let descriptor = open(url.path + ".lock", O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    defer { close(descriptor) }
    guard flock(descriptor, LOCK_EX) == 0 else {
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    var manifest = try supadriveLoadWriteManifest(from: url)
    try update(&manifest)
    try JSONEncoder().encode(manifest).write(to: url, options: [.atomic])
}

struct SupadriveFSKitWrittenFile: Codable {
    let operation: String?
    let itemID: String?
    let parentItemID: String?
    let baseRevision: Int64?
    let baseVersion: Int64?
    let idempotencyKey: String?
    let path: String
    let stagedPath: String
    let logicalSizeBytes: Int64
    let modifiedTime: String
    let workspace: String
    let type: String
    var dirtyRanges: [SupadriveFSKitDirtyRange]? = nil
    var reuseChunkIndexes: [Int]? = nil
    var sparseReady: Bool? = nil
    var snapshotPath: String? = nil
}

struct SupadriveFSKitDirtyRange: Codable {
    let start: Int64
    let end: Int64
}

func supadriveMergeDirtyRanges(_ ranges: [SupadriveFSKitDirtyRange]) -> [SupadriveFSKitDirtyRange] {
    var merged: [SupadriveFSKitDirtyRange] = []
    for range in ranges.filter({ $0.start >= 0 && $0.end > $0.start }).sorted(by: { $0.start < $1.start }) {
        if let last = merged.last, range.start <= last.end {
            merged[merged.count - 1] = SupadriveFSKitDirtyRange(start: last.start, end: max(last.end, range.end))
        } else {
            merged.append(range)
        }
    }
    return merged
}

struct SupadriveFSKitRuntimeConfig: Decodable {
    let displayName: String?
    let fileName: String?
    let logicalSizeBytes: Int64
    let backendType: String
    let url: String?
    let bucket: String?
    let region: String?
    let key: String?
    let endpoint: String?
    let cacheRoot: String?
}

enum SupadriveFSKitRuntimeError: Error {
    case missingConfig
    case missingURL
    case invalidRange
    case httpStatus(Int)
    case emptyBuffer
}

enum SupadriveFSKitWriteError: Error {
    case missingStagingFile
    case unresolvedParent(String)
}

enum SupadriveFSKitNamespaceStore {
    static let productSupportName = "Supadrive"
    static let legacySupportName = "SupadriveFSKitRuntimeProbe"

    static func candidateConfigURLs(volumeID: String? = nil) -> [URL] {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        if let volumeID = normalizedVolumeID(volumeID), let appSupport {
            return [
                ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_NAMESPACE_CONFIG"],
                ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_RUNTIME_CONFIG"],
                appSupport
                    .appendingPathComponent(productSupportName, isDirectory: true)
                    .appendingPathComponent("Spaces", isDirectory: true)
                    .appendingPathComponent(volumeID, isDirectory: true)
                    .appendingPathComponent("Namespace.local.json")
                    .path
            ].compactMap { $0 }.map { URL(fileURLWithPath: $0) }
        }
        return [
            ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_NAMESPACE_CONFIG"],
            ProcessInfo.processInfo.environment["SUPADRIVE_FSKIT_RUNTIME_CONFIG"],
            appSupport?
                .appendingPathComponent(productSupportName, isDirectory: true)
                .appendingPathComponent("Namespace.local.json")
                .path,
            appSupport?
                .appendingPathComponent(productSupportName, isDirectory: true)
                .appendingPathComponent("RuntimeConfig.local.json")
                .path,
            appSupport?
                .appendingPathComponent(legacySupportName, isDirectory: true)
                .appendingPathComponent("Namespace.local.json")
                .path,
            appSupport?
                .appendingPathComponent(legacySupportName, isDirectory: true)
                .appendingPathComponent("RuntimeConfig.local.json")
                .path,
            "/private/tmp/supadrive-fskit-runtime/Namespace.local.json",
            "/private/tmp/supadrive-fskit-runtime/RuntimeConfig.local.json"
        ].compactMap { $0 }.map { URL(fileURLWithPath: $0) }
    }

    static func loadNamespace(volumeID: String? = nil) -> SupadriveFSKitNamespaceConfig {
        loadNamespaceWithSource(volumeID: volumeID).namespace
    }

    static func loadNamespaceWithSource(volumeID: String? = nil) -> (namespace: SupadriveFSKitNamespaceConfig, sourceURL: URL?) {
        for url in candidateConfigURLs(volumeID: volumeID) {
            guard FileManager.default.fileExists(atPath: url.path) else {
                continue
            }
            do {
                let data = try Data(contentsOf: url)
                let namespace = try JSONDecoder().decode(SupadriveFSKitNamespaceConfig.self, from: data)
                supadriveFSKitLogger.info("supadrive-fskit namespace config loaded path=\(url.path, privacy: .public) files=\(namespace.files.count, privacy: .public) workspace=\((namespace.workspace ?? "unknown"), privacy: .public)")
                return (namespace, url)
            } catch {
                do {
                    let data = try Data(contentsOf: url)
                    let legacy = try JSONDecoder().decode(SupadriveFSKitRuntimeConfig.self, from: data)
                    let path = "/media/\(legacy.fileName ?? legacy.key ?? "fortnite.mp4")"
                    let file = SupadriveFSKitFileConfig(
                        fileID: nil,
                        version: nil,
                        path: path,
                        logicalSizeBytes: legacy.logicalSizeBytes,
                        modifiedTime: nil,
                        workspace: legacy.displayName ?? "supadrive-dev",
                        source: legacy.bucket ?? "presigned-url",
                        type: "video/mp4",
                        backendType: legacy.backendType,
                        url: legacy.url,
                        bucket: legacy.bucket,
                        region: legacy.region,
                        key: legacy.key,
                        endpoint: legacy.endpoint,
                        tags: nil,
                        uploadStatus: nil,
                        chunkSizeBytes: nil,
                        chunks: nil
                    )
                    supadriveFSKitLogger.info("supadrive-fskit legacy runtime config loaded path=\(url.path, privacy: .public) file=\(path, privacy: .public) logicalSize=\(legacy.logicalSizeBytes, privacy: .public)")
                    return (SupadriveFSKitNamespaceConfig(
                        schemaVersion: 1,
                        workspace: legacy.displayName ?? "supadrive-dev",
                        deviceID: nil,
                        cacheRoot: legacy.cacheRoot,
                        revision: nil,
                        directories: nil,
                        files: [file]
                    ), url)
                } catch {
                    supadriveFSKitLogger.error("supadrive-fskit config failed path=\(url.path, privacy: .public) error=\(String(describing: error), privacy: .public)")
                }
            }
        }

        supadriveFSKitLogger.error("supadrive-fskit namespace config missing; using empty namespace")
        return (SupadriveFSKitNamespaceConfig(
            schemaVersion: 1,
            workspace: "supadrive-dev",
            deviceID: nil,
            cacheRoot: nil,
            revision: nil,
            directories: nil,
            files: []
        ), nil)
    }

    static func defaultCacheRoot(namespace: SupadriveFSKitNamespaceConfig) -> URL {
        if let cacheRoot = namespace.cacheRoot, !cacheRoot.isEmpty {
            return URL(fileURLWithPath: cacheRoot, isDirectory: true)
        }
        if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            return appSupport
                .appendingPathComponent(productSupportName, isDirectory: true)
                .appendingPathComponent("RangeCache", isDirectory: true)
        }
        return URL(fileURLWithPath: "/private/tmp/supadrive-fskit-hidden-cache", isDirectory: true)
    }

    private static func normalizedVolumeID(_ value: String?) -> String? {
        guard let value else { return nil }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        let normalized = value.unicodeScalars.map { allowed.contains($0) ? Character(String($0)) : "-" }
        let result = String(normalized).trimmingCharacters(in: .whitespacesAndNewlines)
        return result.isEmpty ? nil : result
    }
}
