import CryptoKit
import Foundation
import UniformTypeIdentifiers

public struct ItemVersions: Equatable, Sendable {
    public let content: Data
    public let metadata: Data
}

public enum ItemMetadata {
    public static func versions(for file: ManifestFile) -> ItemVersions {
        let chunks = (file.chunks ?? [])
            .sorted { $0.index < $1.index }
            .map { "\($0.index):\($0.offset):\($0.length):\($0.key):\($0.status)" }
            .joined(separator: "|")
        let contentSource = [
            file.fileID,
            String(file.logicalSizeBytes),
            file.modifiedTime,
            file.key,
            file.uploadStatus ?? "",
            chunks,
        ].joined(separator: "\u{1f}")
        let metadataSource = [contentSource, file.path, file.type].joined(separator: "\u{1f}")
        return ItemVersions(content: digest(contentSource), metadata: digest(metadataSource))
    }

    public static func fingerprint(for node: NamespaceNode) -> String {
        switch node.kind {
        case .directory:
            return digestString("directory\u{1f}\(node.parentIdentifier)\u{1f}\(node.name)\u{1f}\(node.path)")
        case .file(let file):
            return digestString(versions(for: file).metadata.base64EncodedString())
        }
    }

    public static func contentType(filename: String, mimeType: String) -> UTType {
        let normalizedMIME = mimeType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let filenameType = UTType(filenameExtension: (filename as NSString).pathExtension)
        if normalizedMIME.isEmpty || normalizedMIME == "application/octet-stream" {
            return filenameType ?? .data
        }
        return UTType(mimeType: normalizedMIME) ?? filenameType ?? .data
    }

    public static func isStreamableMedia(filename: String, mimeType: String) -> Bool {
        let type = contentType(filename: filename, mimeType: mimeType)
        return type.conforms(to: .movie) || type.conforms(to: .audio)
    }

    private static func digest(_ value: String) -> Data {
        Data(SHA256.hash(data: Data(value.utf8)))
    }

    private static func digestString(_ value: String) -> String {
        digest(value).base64EncodedString()
    }
}

public struct ReconciliationSnapshot: Codable, Equatable, Sendable {
    public let anchor: String
    public let fingerprints: [String: String]

    public init(anchor: String, fingerprints: [String: String]) {
        self.anchor = anchor
        self.fingerprints = fingerprints
    }
}

public struct ReconciliationResult: Equatable, Sendable {
    public let deletedIdentifiers: [String]
    public let changedIdentifiers: [String]
}

public enum ItemReconciliation {
    public static func snapshot(anchor: String, nodes: [NamespaceNode]) -> ReconciliationSnapshot {
        ReconciliationSnapshot(
            anchor: anchor,
            fingerprints: Dictionary(uniqueKeysWithValues: nodes.map { ($0.identifier, ItemMetadata.fingerprint(for: $0)) })
        )
    }

    public static func changes(from previous: ReconciliationSnapshot, to current: ReconciliationSnapshot) -> ReconciliationResult {
        let deleted = previous.fingerprints.keys.filter { current.fingerprints[$0] == nil }.sorted()
        let changed = current.fingerprints.keys.filter { previous.fingerprints[$0] != current.fingerprints[$0] }.sorted()
        return ReconciliationResult(deletedIdentifiers: deleted, changedIdentifiers: changed)
    }
}
