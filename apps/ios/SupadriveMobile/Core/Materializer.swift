import Foundation

public struct FileMaterializer: Sendable {
    private let api: SupadriveAPIClient
    public init(api: SupadriveAPIClient = SupadriveAPIClient()) { self.api = api }

    public func materialize(file: ManifestFile, credential: MobileCredential, destination: URL) async throws {
        let partial = destination.deletingLastPathComponent()
            .appending(path: "\(destination.lastPathComponent).partial-\(UUID().uuidString)")
        do {
            try await write(file: file, credential: credential, to: partial)
            guard try size(of: partial) == file.logicalSizeBytes else {
                throw SupadriveMobileError.incompleteFile("\(file.path) is incomplete in cloud storage.")
            }
            try Task.checkCancellation()
            // rename(2) replaces an existing destination atomically, so readers never see a partial file.
            guard rename(partial.path, destination.path) == 0 else {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
        } catch {
            try? FileManager.default.removeItem(at: partial)
            throw error
        }
    }

    private func write(file: ManifestFile, credential: MobileCredential, to partial: URL) async throws {
        let chunks = file.chunks ?? []
        let availableChunks = (file.chunks ?? []).filter { $0.status.isEmpty || $0.status == "available" }.sorted { $0.offset < $1.offset }
        if !chunks.isEmpty {
            try validateCoverage(chunks: availableChunks, size: file.logicalSizeBytes, path: file.path)
            FileManager.default.createFile(atPath: partial.path, contents: nil)
            let handle = try FileHandle(forWritingTo: partial)
            defer { try? handle.close() }
            try handle.truncate(atOffset: UInt64(file.logicalSizeBytes))
            let chunkURL = partial.appendingPathExtension("chunk")
            defer { try? FileManager.default.removeItem(at: chunkURL) }
            for chunk in availableChunks {
                try Task.checkCancellation()
                let relative = try api.relativePath(for: chunk.key, objectPrefix: credential.objectPrefix)
                // Chunks can be up to 1 GiB, so they go through disk instead of memory.
                try await api.download(try await api.downloadGrant(credential: credential, target: "object", relativePath: relative), to: chunkURL)
                guard try size(of: chunkURL) == chunk.length else {
                    throw SupadriveMobileError.incompleteFile("\(file.path) has an incomplete cloud chunk.")
                }
                try handle.seek(toOffset: UInt64(chunk.offset))
                let reader = try FileHandle(forReadingFrom: chunkURL)
                defer { try? reader.close() }
                while let block = try reader.read(upToCount: 4 * 1_024 * 1_024), !block.isEmpty {
                    try Task.checkCancellation()
                    try handle.write(contentsOf: block)
                }
            }
        } else if file.uploadStatus == nil || file.uploadStatus == "complete" {
            try Task.checkCancellation()
            let relative = try api.relativePath(for: file.key, objectPrefix: credential.objectPrefix)
            try await api.download(try await api.downloadGrant(credential: credential, target: "object", relativePath: relative), to: partial)
        } else {
            throw SupadriveMobileError.incompleteFile("\(file.path) is still uploading. Try again after all chunks are available.")
        }
    }

    private func size(of url: URL) throws -> Int64? {
        (try FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value
    }

    public func validateCoverage(chunks: [ManifestChunk], size: Int64, path: String) throws {
        var cursor: Int64 = 0
        for chunk in chunks.sorted(by: { $0.offset < $1.offset }) {
            guard chunk.offset == cursor, chunk.length > 0 else {
                throw SupadriveMobileError.incompleteFile("\(path) is still uploading. Try again after all chunks are available.")
            }
            cursor += chunk.length
        }
        guard cursor == size else {
            throw SupadriveMobileError.incompleteFile("\(path) is still uploading. Try again after all chunks are available.")
        }
    }
}
