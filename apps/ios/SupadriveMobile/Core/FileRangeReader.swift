import CryptoKit
import Foundation

public actor FileRangeReader {
    private let api: SupadriveAPIClient
    private var grants: [String: StorageGrant] = [:]
    private var spans: [String: [CachedSpan]] = [:]
    private var cacheBytes = 0
    private let maxCacheBytes = 24 * 1_024 * 1_024

    public init(api: SupadriveAPIClient = SupadriveAPIClient()) {
        self.api = api
    }

    public func read(file: ManifestFile, credential: MobileCredential, offset: Int64, length: Int) async throws -> Data {
        let id = cacheID(file, credential: credential)
        if let cached = cachedSpan(id, offset: offset, length: length) {
            return cached
        }
        let ranges = try RangePlanner.plan(file: file, offset: offset, length: length)
        var buffer = Data(count: ranges.reduce(0) { $0 + $1.length })
        for range in ranges {
            try Task.checkCancellation()
            let relative = try api.relativePath(for: range.key, objectPrefix: credential.objectPrefix)
            let data = try await download(relativePath: relative, credential: credential, offset: range.objectOffset, length: range.length)
            guard data.count == range.length else {
                throw SupadriveMobileError.incompleteFile("\(file.path) has an incomplete cloud range.")
            }
            let start = buffer.startIndex.advanced(by: range.destinationOffset)
            buffer.replaceSubrange(start..<start.advanced(by: range.length), with: data)
        }
        storeSpan(id, offset: offset, data: buffer)
        return buffer
    }

    private func grant(relativePath: String, credential: MobileCredential) async throws -> StorageGrant {
        let id = grantID(relativePath: relativePath, credential: credential)
        if let cached = grants[id], isUsable(cached) { return cached }
        let issued = try await api.downloadGrant(credential: credential, target: "object", relativePath: relativePath)
        if isUsable(issued) { grants[id] = issued } else { grants.removeValue(forKey: id) }
        return issued
    }

    private func download(relativePath: String, credential: MobileCredential, offset: Int64, length: Int) async throws -> Data {
        do {
            return try await api.download(try await grant(relativePath: relativePath, credential: credential), offset: offset, length: length)
        } catch SupadriveMobileError.http(let status, _) where status == 401 || status == 403 {
            grants.removeValue(forKey: grantID(relativePath: relativePath, credential: credential))
            return try await api.download(try await grant(relativePath: relativePath, credential: credential), offset: offset, length: length)
        }
    }

    private func isUsable(_ grant: StorageGrant) -> Bool {
        guard let expiresAt = grant.expiresAt,
              let expiry = date(from: expiresAt) else { return false }
        return expiry.timeIntervalSinceNow > 30
    }

    private func grantID(relativePath: String, credential: MobileCredential) -> String {
        "\(credentialScopeID(credential))/\(relativePath)"
    }

    private func cacheID(_ file: ManifestFile, credential: MobileCredential) -> String {
        "\(credentialScopeID(credential))/\(file.fileID)-\(file.version ?? 0)-\(file.logicalSizeBytes)"
    }

    private func credentialScopeID(_ credential: MobileCredential) -> String {
        let source = [
            credential.sessionToken,
            credential.deviceID,
            credential.teamID,
            credential.workspaceID,
            credential.fileSpaceID,
            credential.objectPrefix,
        ].joined(separator: "\u{1f}")
        return Data(SHA256.hash(data: Data(source.utf8))).base64EncodedString()
    }

    private func date(from value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    private func cachedSpan(_ id: String, offset: Int64, length: Int) -> Data? {
        guard length > 0 else { return Data() }
        let end = offset + Int64(length)
        for span in spans[id] ?? [] {
            let spanEnd = span.offset + Int64(span.data.count)
            if span.offset <= offset && spanEnd >= end {
                let start = Int(offset - span.offset)
                return span.data.subdata(in: start..<(start + length))
            }
        }
        return nil
    }

    private func storeSpan(_ id: String, offset: Int64, data: Data) {
        guard !data.isEmpty else { return }
        spans[id, default: []].append(CachedSpan(offset: offset, data: data))
        cacheBytes += data.count
        while cacheBytes > maxCacheBytes {
            guard let key = spans.keys.first, var list = spans[key], !list.isEmpty else { break }
            cacheBytes -= list.removeFirst().data.count
            if list.isEmpty { spans.removeValue(forKey: key) } else { spans[key] = list }
        }
    }
}

private struct CachedSpan {
    let offset: Int64
    let data: Data
}
