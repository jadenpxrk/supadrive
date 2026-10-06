import FSKit
import Foundation
import OSLog

enum SupadriveFSKitTypeSurfaceProbe {
    static let itemAttributes: Any.Type = FSItem.Attributes.self
    static let supportedCapabilities: Any.Type = FSVolume.SupportedCapabilities.self
    static let directoryEntryPacker: Any.Type = FSDirectoryEntryPacker.self
    static let mutableFileDataBuffer: Any.Type = FSMutableFileDataBuffer.self
    static let unaryFileSystemOperations: Any.Type = (any FSUnaryFileSystemOperations).self
    static let volumeOperations: Any.Type = (any FSVolume.Operations).self
    static let volumeReadWriteOperations: Any.Type = (any FSVolume.ReadWriteOperations).self
    static let volumeXattrOperations: Any.Type = (any FSVolume.XattrOperations).self
}

@available(macOS 26.0, *)
func supadriveGenericURLResource(spaceID: String) -> FSGenericURLResource? {
    var components = URLComponents()
    components.scheme = "supadrive"
    components.host = "space"
    components.path = "/\(spaceID)"

    guard let url = components.url else {
        return nil
    }

    return FSGenericURLResource(url: url)
}

func supadriveSupportedCapabilities() -> FSVolume.SupportedCapabilities {
    let capabilities = FSVolume.SupportedCapabilities()
    capabilities.supportsSparseFiles = true
    capabilities.supports2TBFiles = true
    capabilities.supportsFastStatFS = true
    capabilities.supportsSymbolicLinks = false
    capabilities.supportsHardLinks = false
    return capabilities
}

func packSupadriveFileEntry(
    name: FSFileName,
    itemID: FSItem.Identifier,
    itemType: FSItem.ItemType,
    nextCookie: UInt64,
    attributes: FSItem.Attributes,
    packer: FSDirectoryEntryPacker
) -> Bool {
    packer.packEntry(
        name: name,
        itemType: itemType,
        itemID: itemID,
        nextCookie: FSDirectoryCookie(rawValue: nextCookie),
        attributes: attributes
    )
}

func supadriveNormalizePath(_ path: String) -> String {
    let components = path
        .split(separator: "/")
        .map(String.init)
        .filter { !$0.isEmpty && $0 != "." }
    return "/" + components.joined(separator: "/")
}

func supadriveIsAppleDoubleName(_ name: String) -> Bool {
    name.hasPrefix("._")
}

func supadriveIsVolumeIconName(_ name: String) -> Bool {
    name == ".VolumeIcon.icns"
}

func supadriveIsFinderDesktopServicesName(_ name: String) -> Bool {
    name == ".DS_Store" || name == ".localized" || name == "Icon\r"
}

// BSD chflags bits Finder uses for volume branding.
let supadriveUFCustomIcon: UInt32 = 0x0000_0400
let supadriveUFHidden: UInt32 = 0x0000_8000
let supadriveFinderInfoXattrName = "com.apple.FinderInfo"
let supadriveFinderFlagHasCustomIcon: UInt16 = 0x0400

func supadriveFinderInfoHasCustomIcon(_ data: Data?) -> Bool {
    guard let data, data.count >= 10 else {
        return false
    }
    let flags = UInt16(data[8]) << 8 | UInt16(data[9])
    return flags & supadriveFinderFlagHasCustomIcon != 0
}

func supadriveFinderInfoData(existing: Data?, hasCustomIcon: Bool) -> Data {
    var bytes = [UInt8](repeating: 0, count: 32)
    if let existing, existing.count >= 32 {
        bytes = Array(existing.prefix(32))
    } else if let existing, !existing.isEmpty {
        for (index, byte) in existing.prefix(32).enumerated() {
            bytes[index] = byte
        }
    }
    var flags = UInt16(bytes[8]) << 8 | UInt16(bytes[9])
    if hasCustomIcon {
        flags |= supadriveFinderFlagHasCustomIcon
    } else {
        flags &= ~supadriveFinderFlagHasCustomIcon
    }
    bytes[8] = UInt8((flags >> 8) & 0xff)
    bytes[9] = UInt8(flags & 0xff)
    return Data(bytes)
}

func supadriveBundledVolumeIconData() -> Data? {
    var candidates: [URL] = []
    let bundle = Bundle.main
    if let url = bundle.url(forResource: "VolumeIcon", withExtension: "icns") {
        candidates.append(url)
    }
    if let url = bundle.url(forResource: "AppIcon", withExtension: "icns") {
        candidates.append(url)
    }
    if let url = bundle.url(forResource: "icon", withExtension: "icns") {
        candidates.append(url)
    }

    let appexURL = bundle.bundleURL
    candidates.append(appexURL.appendingPathComponent("Contents/Resources/VolumeIcon.icns"))
    candidates.append(appexURL.appendingPathComponent("Contents/Resources/AppIcon.icns"))
    candidates.append(appexURL.appendingPathComponent("Contents/Resources/icon.icns"))

    // Host app Resources: Supadrive.app/Contents/PlugIns/*.appex -> ../../Resources
    let hostResources = appexURL
        .deletingLastPathComponent()
        .deletingLastPathComponent()
        .appendingPathComponent("Resources", isDirectory: true)
    candidates.append(hostResources.appendingPathComponent("AppIcon.icns"))
    candidates.append(hostResources.appendingPathComponent("icon.icns"))
    candidates.append(hostResources.appendingPathComponent("VolumeIcon.icns"))

    if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
        candidates.append(
            appSupport
                .appendingPathComponent(SupadriveFSKitNamespaceStore.productSupportName, isDirectory: true)
                .appendingPathComponent("VolumeIcon.icns")
        )
    }

    let fileManager = FileManager.default
    for candidate in candidates {
        guard fileManager.fileExists(atPath: candidate.path) else {
            continue
        }
        if let data = try? Data(contentsOf: candidate), !data.isEmpty {
            supadriveFSKitLogger.info("supadrive-fskit volume icon source path=\(candidate.path, privacy: .public) bytes=\(data.count, privacy: .public)")
            return data
        }
    }
    return nil
}

func supadriveIsAppleDoublePath(_ path: String) -> Bool {
    supadriveNormalizePath(path)
        .split(separator: "/")
        .contains { supadriveIsAppleDoubleName(String($0)) }
}

func supadriveIsHiddenVolumeMetaPath(_ path: String) -> Bool {
    let components = supadriveNormalizePath(path).split(separator: "/").map(String.init)
    return components.contains {
        supadriveIsAppleDoubleName($0) || supadriveIsVolumeIconName($0) || supadriveIsFinderDesktopServicesName($0)
    }
}

struct SupadriveFSKitPinListConfig: Decodable {
    let schemaVersion: Int?
    let paths: [String]?
}

struct SupadriveFSKitCachePolicyConfig: Decodable {
    let cacheSizeBytes: Int64?
    let downloadBytesPerSecond: Int64?
}

let supadriveDefaultCacheSizeBytes: Int64 = 25 * 1024 * 1024 * 1024

func supadriveIsPathPinned(_ path: String, pinnedPaths: [String]) -> Bool {
    let normalized = supadriveNormalizePath(path)
    for pinned in pinnedPaths {
        let pinnedPath = supadriveNormalizePath(pinned)
        if normalized == pinnedPath {
            return true
        }
        if pinnedPath != "/", normalized.hasPrefix(pinnedPath + "/") {
            return true
        }
    }
    return false
}

struct SupadriveCacheFileState {
    let directoryName: String
    let fileName: String
    let sizeBytes: Int64
    let modifiedAt: Date
}

func supadriveParseHTTPRangeHeader(_ header: String) -> (offset: Int64, length: Int)? {
    guard header.hasPrefix("bytes=") else {
        return nil
    }
    let parts = header.dropFirst("bytes=".count).split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 2, let start = Int64(parts[0]), let end = Int64(parts[1]),
          start >= 0, end >= start, end - start < Int64(Int.max) else {
        return nil
    }
    return (start, Int(end - start + 1))
}

// QuickTime seeks the MP4 header and then the moov atom. If storage ignores
// Range and returns the whole object (HTTP 200), the read must still be the
// requested slice or the player reports the file as incompatible.
func supadriveHTTPRangeBody(status: Int, body: Data, rangeHeader: String, contentRange: String? = nil) -> Data? {
    guard let range = supadriveParseHTTPRangeHeader(rangeHeader), range.offset >= 0 else {
        return nil
    }
    if status == 206 {
        guard let contentRange, contentRange.hasPrefix("bytes "),
              let interval = contentRange.dropFirst("bytes ".count).split(separator: "/").first,
              let returned = supadriveParseHTTPRangeHeader("bytes=\(interval)"),
              returned.offset == range.offset, returned.length == range.length,
              body.count == range.length else {
            return nil
        }
        return body
    }
    guard status == 200 else {
        return nil
    }
    let start = Int(range.offset)
    guard start <= body.count, range.length <= body.count - start else {
        return nil
    }
    return body.subdata(in: start..<(start + range.length))
}

func supadriveOverlayStagedSize(namespaceSize: UInt64, stagedSize: UInt64) -> UInt64 {
    max(namespaceSize, stagedSize)
}

func supadriveReadFileRange(url: URL, offset: Int64, length: Int) throws -> Data {
    let handle = try FileHandle(forReadingFrom: url)
    defer {
        try? handle.close()
    }
    try handle.seek(toOffset: UInt64(max(0, offset)))
    guard let data = try handle.read(upToCount: max(0, length)) else {
        return Data()
    }
    return data
}

func supadriveParseRangeCacheName(_ name: String) -> (offset: Int64, length: Int)? {
    guard name.hasPrefix("range-"), name.hasSuffix(".bin") else {
        return nil
    }
    let body = name.dropFirst("range-".count).dropLast(".bin".count)
    let parts = body.split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 2, let offset = Int64(parts[0]), let length = Int(parts[1]), length > 0 else {
        return nil
    }
    return (offset, length)
}

// Prefetch writes 8 MiB pieces (range-<offset>-<length>.bin). Finder reads
// exact smaller ranges, so a covering piece still counts as a cache hit.
func supadriveCoveringRangeName(
    names: [String],
    offset: Int64,
    length: Int
) -> (name: String, fileOffset: Int64, fileLength: Int)? {
    guard length > 0, offset >= 0 else {
        return nil
    }
    let end = offset + Int64(length)
    for name in names {
        guard let range = supadriveParseRangeCacheName(name) else {
            continue
        }
        let fileEnd = range.offset + Int64(range.length)
        if range.offset <= offset && fileEnd >= end {
            return (name, range.offset, range.length)
        }
    }
    return nil
}

func supadriveCoveringRangeSlice(
    offset: Int64,
    length: Int,
    fileOffset: Int64,
    fileLength: Int,
    data: Data
) -> Data? {
    let start = offset - fileOffset
    let end = start + Int64(length)
    guard start >= 0, end <= Int64(fileLength), end <= Int64(data.count) else {
        return nil
    }
    return data.subdata(in: Int(start)..<Int(end))
}

/// Cache directory names whose range files belong to pinned paths. Mirrors the
/// identity strings used by cacheURL so eviction can protect pinned ranges.
func supadrivePinnedCacheDirectoryNames(
    namespace: SupadriveFSKitNamespaceConfig,
    pinnedPaths: [String]
) -> Set<String> {
    var names: Set<String> = []
    guard !pinnedPaths.isEmpty else {
        return names
    }
    for file in namespace.files {
        let path = supadriveNormalizePath(file.path)
        guard supadriveIsPathPinned(path, pinnedPaths: pinnedPaths) else {
            continue
        }
        let wholeIdentity = "\(file.bucket ?? "presigned-url")|\(file.key ?? path)|\(path)"
        names.insert(String(supadriveStableID(for: wholeIdentity), radix: 16))
        for chunk in file.chunks ?? [] {
            let chunkIdentity = "\(chunk.bucket ?? file.bucket ?? "presigned-url")|\(chunk.key ?? path)|chunk|\(chunk.index)"
            names.insert(String(supadriveStableID(for: chunkIdentity), radix: 16))
        }
    }
    return names
}

/// Picks unpinned range files (oldest mtime first) to delete so incomingBytes
/// fits under cacheSizeBytes. fits is false when pinned bytes alone exceed it.
func supadriveCacheEvictionPlan(
    files: [SupadriveCacheFileState],
    pinnedDirectoryNames: Set<String>,
    cacheSizeBytes: Int64,
    incomingBytes: Int64
) -> (victims: [SupadriveCacheFileState], fits: Bool) {
    var total = files.reduce(Int64(0)) { $0 + $1.sizeBytes }
    guard total + incomingBytes > cacheSizeBytes else {
        return ([], true)
    }
    let evictable = files
        .filter { !pinnedDirectoryNames.contains($0.directoryName) }
        .sorted { $0.modifiedAt < $1.modifiedAt }
    var victims: [SupadriveCacheFileState] = []
    for file in evictable {
        if total + incomingBytes <= cacheSizeBytes {
            break
        }
        victims.append(file)
        total -= file.sizeBytes
    }
    return (victims, total + incomingBytes <= cacheSizeBytes)
}

func supadriveStableID(for path: String) -> UInt64 {
    var hash: UInt64 = 14_695_981_039_346_656_037
    for byte in path.utf8 {
        hash ^= UInt64(byte)
        hash &*= 1_099_511_628_211
    }
    let masked = hash & 0x7fff_ffff_ffff_ffff
    return max(masked, 2)
}

func supadriveTimespec(from value: String?) -> timespec {
    guard let value else {
        return timespec(tv_sec: 1_715_000_000, tv_nsec: 0)
    }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: value) {
        return timespec(tv_sec: Int(date.timeIntervalSince1970), tv_nsec: 0)
    }
    formatter.formatOptions = [.withInternetDateTime]
    if let date = formatter.date(from: value) {
        return timespec(tv_sec: Int(date.timeIntervalSince1970), tv_nsec: 0)
    }
    return timespec(tv_sec: 1_715_000_000, tv_nsec: 0)
}

func supadriveContentType(for path: String) -> String {
    let lower = path.lowercased()
    if lower.hasSuffix(".mp4") {
        return "video/mp4"
    }
    if lower.hasSuffix(".mov") {
        return "video/quicktime"
    }
    if lower.hasSuffix(".zip") {
        return "application/zip"
    }
    return "application/octet-stream"
}
