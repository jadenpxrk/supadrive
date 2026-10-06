import Foundation

public enum SupadriveMobileConfiguration {
    public static let apiBaseURL = (Bundle.main.object(forInfoDictionaryKey: "SupadriveAPIBaseURL") as? String)
        .flatMap(URL.init(string:)) ?? URL(string: "https://api.staging.supadrive.app")!
    public static let appGroup = "group.app.supadrive.mobile"
    public static let keychainAccessGroup = "$(AppIdentifierPrefix)app.supadrive.mobile.shared"
}

public struct User: Codable, Sendable {
    public let id: String
    public let email: String
    public let name: String?
}

public struct Team: Codable, Identifiable, Sendable {
    public let id: String
    public let name: String
}

public struct Workspace: Codable, Identifiable, Sendable {
    public let id: String
    public let teamID: String
    public let name: String
}

public struct AppConfig: Codable, Sendable {
    public let accountEmail: String
    public let tenantID: String
    public let workspaceID: String
    public let workspace: String
    public let fileSpaceID: String?
    public let fileSpace: String?
    public let deviceID: String?
    public let controlKey: String?
    public let objectPrefix: String?
}

public struct FileSpace: Codable, Identifiable, Sendable {
    public let id: String
    public let teamID: String
    public let workspaceID: String
    public let name: String
    public let purgeAt: String?
    public let appConfig: AppConfig

    public init(id: String, teamID: String, workspaceID: String, name: String, purgeAt: String? = nil, appConfig: AppConfig) {
        self.id = id
        self.teamID = teamID
        self.workspaceID = workspaceID
        self.name = name
        self.purgeAt = purgeAt
        self.appConfig = appConfig
    }
}

public struct LoginTeam: Codable, Sendable {
    public let team: Team
    public let workspace: Workspace
    public let appConfig: AppConfig
}

public struct LoginResponse: Codable, Sendable {
    public let user: User
    public let teams: [LoginTeam]
    public let sessionToken: String?
    public let sessionExpiresAt: String?
}

public struct TeamState: Codable, Sendable {
    public let team: Team
    public let workspaces: [Workspace]
    public let fileSpaces: [FileSpace]
}

public struct CreateFileSpaceResponse: Codable, Sendable {
    public let fileSpace: CreatedFileSpace
    public let appConfig: AppConfig

    public struct CreatedFileSpace: Codable, Sendable {
        public let id: String
        public let teamID: String
        public let workspaceID: String
        public let name: String
        public let appConfig: AppConfig?
    }

    public var resolvedSpace: FileSpace {
        FileSpace(
            id: fileSpace.id,
            teamID: fileSpace.teamID,
            workspaceID: fileSpace.workspaceID,
            name: fileSpace.name,
            appConfig: fileSpace.appConfig ?? appConfig
        )
    }
}

public struct TeamUsage: Codable, Sendable {
    public let plan: String
    public let planID: String
    public let planName: String
    public let memberCount: Int
    public let maxMembers: Int
    public let usedBytes: Int64
    public let includedBytes: Int64
    public let quotaBytes: Int64
    public let maxBytes: Int64
}

public struct TeamMemberAccess: Codable, Sendable {
    public let fileSpaceID: String
    public let fileSpaceName: String
    public let access: String
}

public struct TeamMember: Codable, Identifiable, Sendable {
    public let userID: String
    public let email: String
    public let name: String?
    public let role: String
    public let createdAt: String
    public let access: [TeamMemberAccess]
    public var id: String { userID }
}

public struct TeamInvite: Codable, Identifiable, Sendable {
    public let id: String
    public let teamID: String
    public let teamName: String
    public let email: String
    public let role: String
    public let defaultAccess: String
    public let invitedByUserID: String
    public let expiresAt: String
    public let acceptedAt: String?
    public let createdAt: String
    public let status: String
}

public struct TeamDirectory: Codable, Sendable {
    public let team: Team
    public let currentUserID: String
    public let currentUserRole: String
    public let usage: TeamUsage
    public let members: [TeamMember]
    public let invites: [TeamInvite]
}

public struct ItemGrant: Codable, Sendable {
    public let userID: String
    public let access: String
}

public struct ItemGrantsResponse: Codable, Sendable {
    public let grants: [ItemGrant]
}

public struct TrashItem: Codable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let kind: String
    public let version: Int64
    public let sizeBytes: Int64?
    public let deletedAt: String?
}

public struct FileSpaceTrash: Codable, Sendable {
    public let revision: Int64
    public let items: [TrashItem]
}

public struct EmptyTrashResponse: Codable, Sendable {
    public let removed: Int
}

public struct RestoreItemRequest: Codable, Equatable, Sendable {
    public let deviceID: String
    public let idempotencyKey: String
    public let baseRevision: Int64
    public let baseVersion: Int64
}

public struct OkResponse: Codable, Sendable {
    public let ok: Bool?
}

public struct StorageGrant: Codable, Equatable, Sendable {
    public let method: String
    public let url: URL
    public let headers: [String: String]
    public let expiresAt: String?

    public init(method: String, url: URL, headers: [String: String], expiresAt: String? = nil) {
        self.method = method
        self.url = url
        self.headers = headers
        self.expiresAt = expiresAt
    }
}

public struct UploadGrant: Codable, Equatable, Sendable {
    public let id: String
    public let method: String?
    public let url: URL?
    public let headers: [String: String]?
    public let objectKey: String
    public let expectedSizeBytes: Int64?
    public let chunkSizeBytes: Int64?
    public let chunkCount: Int?
    public let expiresAt: String

    public init(id: String, method: String, url: URL, headers: [String: String], objectKey: String, expiresAt: String) {
        self.id = id
        self.method = method
        self.url = url
        self.headers = headers
        self.objectKey = objectKey
        self.expectedSizeBytes = nil
        self.chunkSizeBytes = nil
        self.chunkCount = nil
        self.expiresAt = expiresAt
    }
}

public struct UploadChunk: Codable, Equatable, Sendable {
    public let index: Int
    public let offset: Int64
    public let length: Int64
}

public struct ChunkUploadGrant: Codable, Equatable, Sendable {
    public let uploadID: String
    public let chunk: UploadChunk
    public let method: String
    public let url: URL
    public let headers: [String: String]
    public let objectKey: String
    public let expiresAt: String
}

public enum RemoteItemKind: String, Codable, Sendable {
    case file
    case folder
}

public struct RemoteItem: Codable, Equatable, Sendable {
    public let id: String
    public let fileSpaceID: String
    public let kind: RemoteItemKind
    public let parentItemID: String?
    public let name: String
    public let contentType: String?
    public let sizeBytes: Int64?
    public let modifiedAt: String?
    public let objectKey: String?
    public let version: Int64
    public let uploadStatus: String?
    public let chunks: [ManifestChunk]?
}

public struct FileSpaceSnapshot: Codable, Equatable, Sendable {
    public let revision: Int64
    public let items: [RemoteItem]
}

public struct ItemLinkResponse: Codable, Equatable, Sendable {
    public let url: String
    public let path: String
    public let expiresAt: String
}

public struct CreateItemLinkRequest: Encodable, Equatable, Sendable {}

public struct CreateRemoteItemRequest: Codable, Equatable, Sendable {
    public var thumbnailJPEG: String? = nil
    public let deviceID: String
    public let idempotencyKey: String
    public let baseRevision: Int64
    public let kind: RemoteItemKind
    public let parentItemID: String?
    public let name: String
    public let contentType: String?
    public let sizeBytes: Int64?
    public let modifiedAt: String?
    public let chunkSizeBytes: Int64?

    public init(deviceID: String, idempotencyKey: String, baseRevision: Int64, kind: RemoteItemKind, parentItemID: String?, name: String, contentType: String?, sizeBytes: Int64?, modifiedAt: String?, chunkSizeBytes: Int64? = nil) {
        self.deviceID = deviceID
        self.idempotencyKey = idempotencyKey
        self.baseRevision = baseRevision
        self.kind = kind
        self.parentItemID = parentItemID
        self.name = name
        self.contentType = contentType
        self.sizeBytes = sizeBytes
        self.modifiedAt = modifiedAt
        self.chunkSizeBytes = chunkSizeBytes
    }
}

public struct ItemMutationResponse: Codable, Equatable, Sendable {
    public let status: String
    public let item: RemoteItem
    public let revision: Int64?
    public let upload: UploadGrant?
}

public struct PrepareFileReplacementRequest: Encodable, Equatable, Sendable {
    public let deviceID: String
    public let idempotencyKey: String
    public let baseRevision: Int64
    public let baseVersion: Int64
    public let contentType: String?
    public let sizeBytes: Int64
    public let modifiedAt: String?
    public let name: String?
    public let parentItemID: String??

    public init(deviceID: String, idempotencyKey: String, baseRevision: Int64, baseVersion: Int64, contentType: String?, sizeBytes: Int64, modifiedAt: String?, name: String? = nil, parentItemID: String?? = nil) {
        self.deviceID = deviceID
        self.idempotencyKey = idempotencyKey
        self.baseRevision = baseRevision
        self.baseVersion = baseVersion
        self.contentType = contentType
        self.sizeBytes = sizeBytes
        self.modifiedAt = modifiedAt
        self.name = name
        self.parentItemID = parentItemID
    }

    private enum CodingKeys: String, CodingKey { case deviceID, idempotencyKey, baseRevision, baseVersion, contentType, sizeBytes, modifiedAt, name, parentItemID }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(deviceID, forKey: .deviceID)
        try container.encode(idempotencyKey, forKey: .idempotencyKey)
        try container.encode(baseRevision, forKey: .baseRevision)
        try container.encode(baseVersion, forKey: .baseVersion)
        try container.encodeIfPresent(contentType, forKey: .contentType)
        try container.encode(sizeBytes, forKey: .sizeBytes)
        try container.encodeIfPresent(modifiedAt, forKey: .modifiedAt)
        try container.encodeIfPresent(name, forKey: .name)
        if let parentItemID { try container.encode(parentItemID, forKey: .parentItemID) }
    }
}

public struct DeleteRemoteItemRequest: Codable, Equatable, Sendable {
    public let deviceID: String
    public let idempotencyKey: String
    public let baseRevision: Int64
    public let baseVersion: Int64

    public init(deviceID: String, idempotencyKey: String, baseRevision: Int64, baseVersion: Int64) {
        self.deviceID = deviceID
        self.idempotencyKey = idempotencyKey
        self.baseRevision = baseRevision
        self.baseVersion = baseVersion
    }
}

public struct DeleteRemoteItemResponse: Codable, Equatable, Sendable {
    public let status: String
    public let itemID: String
    public let revision: Int64
}

public enum RemoteChangeOperation: String, Codable, Sendable { case upsert, delete }
public struct RemoteChange: Codable, Equatable, Sendable {
    public let revision: Int64
    public let operation: RemoteChangeOperation
    public let itemID: String
    public let item: RemoteItem?
}
public struct RemoteChangesResponse: Codable, Equatable, Sendable {
    public let revision: Int64
    public let changes: [RemoteChange]
    public let hasMore: Bool
    public let snapshotRequired: Bool?
}

public struct FileSpaceRevisionEvent: Codable, Equatable, Sendable {
    public let fileSpaceID: String
    public let revision: Int64
    public let emittedAt: String

    public init(fileSpaceID: String, revision: Int64, emittedAt: String) {
        self.fileSpaceID = fileSpaceID
        self.revision = revision
        self.emittedAt = emittedAt
    }
}

public struct FinalizeUploadRequest: Codable, Equatable, Sendable {
    public let deviceID: String
    public let idempotencyKey: String
    public let baseRevision: Int64

    public init(deviceID: String, idempotencyKey: String, baseRevision: Int64) {
        self.deviceID = deviceID
        self.idempotencyKey = idempotencyKey
        self.baseRevision = baseRevision
    }
}

public struct UpdateRemoteItemRequest: Encodable, Equatable, Sendable {
    public let deviceID: String
    public let idempotencyKey: String
    public let baseRevision: Int64
    public let baseVersion: Int64
    public let name: String?
    public let parentItemID: String??

    public init(deviceID: String, idempotencyKey: String, baseRevision: Int64, baseVersion: Int64, name: String?, parentItemID: String?? = nil) {
        self.deviceID = deviceID
        self.idempotencyKey = idempotencyKey
        self.baseRevision = baseRevision
        self.baseVersion = baseVersion
        self.name = name
        self.parentItemID = parentItemID
    }

    private enum CodingKeys: String, CodingKey { case deviceID, idempotencyKey, baseRevision, baseVersion, name, parentItemID }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(deviceID, forKey: .deviceID)
        try container.encode(idempotencyKey, forKey: .idempotencyKey)
        try container.encode(baseRevision, forKey: .baseRevision)
        try container.encode(baseVersion, forKey: .baseVersion)
        try container.encodeIfPresent(name, forKey: .name)
        if let parentItemID { try container.encode(parentItemID, forKey: .parentItemID) }
    }
}

public struct MobileCredential: Codable, Equatable, Sendable {
    public let sessionToken: String
    public let deviceID: String
    public let teamID: String
    public let workspaceID: String
    public let fileSpaceID: String
    public let objectPrefix: String
}

public struct AccountSession: Codable, Equatable, Sendable {
    public let token: String
    public let expiresAt: String
    public let deviceID: String
}

public struct RemoteManifest: Codable, Sendable {
    public let schemaVersion: Int
    public let workspace: String
    public let publisherDeviceID: String?
    public let publishedAt: String
    public let revision: Int64?
    public let files: [ManifestFile]
    public let directories: [ManifestDirectory]?

    public init(schemaVersion: Int, workspace: String, publisherDeviceID: String?, publishedAt: String, revision: Int64? = nil, files: [ManifestFile], directories: [ManifestDirectory]? = nil) {
        self.schemaVersion = schemaVersion
        self.workspace = workspace
        self.publisherDeviceID = publisherDeviceID
        self.publishedAt = publishedAt
        self.revision = revision
        self.files = files
        self.directories = directories
    }

    public init(snapshot: FileSpaceSnapshot, workspace: String) {
        let paths = snapshotItemPaths(snapshot.items)
        self.init(
            schemaVersion: 2,
            workspace: workspace,
            publisherDeviceID: nil,
            publishedAt: ISO8601DateFormatter().string(from: Date()),
            revision: snapshot.revision,
            files: snapshot.items.compactMap { item in
                guard item.kind == .file, let path = paths[item.id] else { return nil }
                return ManifestFile(
                    fileID: item.id,
                    path: path,
                    logicalSizeBytes: item.sizeBytes ?? 0,
                    modifiedTime: item.modifiedAt ?? "",
                    type: item.contentType ?? "application/octet-stream",
                    key: item.objectKey ?? "",
                    uploadStatus: item.uploadStatus,
                    chunks: item.chunks,
                    version: item.version
                )
            },
            directories: snapshot.items.compactMap { item in
                guard item.kind == .folder, let path = paths[item.id] else { return nil }
                return ManifestDirectory(
                    itemID: item.id,
                    path: path,
                    modifiedTime: item.modifiedAt ?? "",
                    version: item.version
                )
            }
        )
    }

    public var syncAnchor: String { revision.map(String.init) ?? publishedAt }

    enum CodingKeys: String, CodingKey {
        case schemaVersion, workspace, publisherDeviceID, publishedAt, revision, files, directories
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            schemaVersion: try container.decodeIfPresent(Int.self, forKey: .schemaVersion) ?? 1,
            workspace: try container.decodeIfPresent(String.self, forKey: .workspace) ?? "",
            publisherDeviceID: try container.decodeIfPresent(String.self, forKey: .publisherDeviceID),
            publishedAt: try container.decodeIfPresent(String.self, forKey: .publishedAt) ?? "",
            revision: try container.decodeIfPresent(Int64.self, forKey: .revision),
            files: (try container.decodeIfPresent([LossyDecodable<ManifestFile>].self, forKey: .files) ?? []).compactMap(\.value),
            directories: try container.decodeIfPresent([ManifestDirectory].self, forKey: .directories)
        )
    }
}

public struct ManifestFile: Codable, Equatable, Sendable {
    public let fileID: String
    public let path: String
    public let logicalSizeBytes: Int64
    public let modifiedTime: String
    public let type: String
    public let key: String
    public let uploadStatus: String?
    public let chunks: [ManifestChunk]?
    public let version: Int64?

    public init(fileID: String, path: String, logicalSizeBytes: Int64, modifiedTime: String, type: String, key: String, uploadStatus: String?, chunks: [ManifestChunk]?, version: Int64? = nil) {
        self.fileID = fileID
        self.path = path
        self.logicalSizeBytes = logicalSizeBytes
        self.modifiedTime = modifiedTime
        self.type = type
        self.key = key
        self.uploadStatus = uploadStatus
        self.chunks = chunks
        self.version = version
    }

    enum CodingKeys: String, CodingKey {
        case fileID, path, logicalSizeBytes, modifiedTime, type, key, uploadStatus, chunks, version
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let path = try container.decode(String.self, forKey: .path)
        self.init(
            fileID: try container.decodeIfPresent(String.self, forKey: .fileID) ?? "",
            path: path,
            logicalSizeBytes: try container.decodeIfPresent(Int64.self, forKey: .logicalSizeBytes) ?? 0,
            modifiedTime: try container.decodeIfPresent(String.self, forKey: .modifiedTime) ?? "",
            type: try container.decodeIfPresent(String.self, forKey: .type) ?? "application/octet-stream",
            key: try container.decodeIfPresent(String.self, forKey: .key) ?? "",
            uploadStatus: try container.decodeIfPresent(String.self, forKey: .uploadStatus),
            chunks: try container.decodeIfPresent([LossyDecodable<ManifestChunk>].self, forKey: .chunks)?.compactMap(\.value),
            version: try container.decodeIfPresent(Int64.self, forKey: .version)
        )
    }
}

public struct ManifestDirectory: Codable, Equatable, Sendable {
    public let itemID: String
    public let path: String
    public let modifiedTime: String
    public let version: Int64?
}

public struct ManifestChunk: Codable, Equatable, Sendable {
    public let index: Int
    public let offset: Int64
    public let length: Int64
    public let key: String
    public let status: String

    public init(index: Int, offset: Int64, length: Int64, key: String, status: String) {
        self.index = index
        self.offset = offset
        self.length = length
        self.key = key
        self.status = status
    }

    enum CodingKeys: String, CodingKey {
        case index, offset, length, key, status
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            index: try container.decode(Int.self, forKey: .index),
            offset: try container.decodeIfPresent(Int64.self, forKey: .offset) ?? 0,
            length: try container.decodeIfPresent(Int64.self, forKey: .length) ?? 0,
            key: try container.decodeIfPresent(String.self, forKey: .key) ?? "",
            status: try container.decodeIfPresent(String.self, forKey: .status) ?? ""
        )
    }
}

private struct LossyDecodable<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}

private func snapshotItemPaths(_ items: [RemoteItem]) -> [String: String] {
    let byID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var paths: [String: String] = [:]
    func resolve(_ itemID: String, visited: Set<String> = []) -> String? {
        if let cached = paths[itemID] { return cached }
        if visited.contains(itemID) { return nil }
        guard let item = byID[itemID] else { return nil }
        let path: String
        if let parentID = item.parentItemID {
            guard let parentPath = resolve(parentID, visited: visited.union([itemID])) else { return nil }
            path = parentPath.hasSuffix("/") ? parentPath + item.name : parentPath + "/" + item.name
        } else {
            path = item.name.hasPrefix("/") ? item.name : "/" + item.name
        }
        paths[itemID] = path
        return path
    }
    for item in items {
        _ = resolve(item.id)
    }
    return paths
}

public struct NamespaceNode: Equatable, Identifiable, Sendable {
    public enum Kind: Equatable, Sendable { case directory, file(ManifestFile) }
    public let identifier: String
    public let parentIdentifier: String
    public let name: String
    public let path: String
    public let kind: Kind
    public let remoteID: String?
    public let version: Int64?
    public var id: String { identifier }
    public var isDirectory: Bool {
        if case .directory = kind { return true }
        return false
    }
    public var sizeBytes: Int64 {
        if case .file(let file) = kind { return file.logicalSizeBytes }
        return 0
    }
}

public enum BrowserItemFilter: String, CaseIterable, Sendable {
    case all
    case folders
    case files
}

public enum BrowserItemSort: String, CaseIterable, Sendable {
    case nameAscending
    case nameDescending
    case sizeDescending
    case sizeAscending
}

public enum SupadriveMobileError: LocalizedError, Equatable {
    case invalidResponse
    case http(Int, String)
    case missingSession
    case invalidConfiguration(String)
    case incompleteFile(String)
    case conflict(currentRevision: Int64, currentVersion: Int64?)
    case directoryNotEmpty
    case filenameCollision
    case itemNotFound
    case invalidItemHierarchy
    case deletionRejected
    case notReady
    case insufficientQuota

    public var errorDescription: String? {
        switch self {
        case .invalidResponse: "Supadrive returned an invalid response."
        case .http(let status, let message): message.isEmpty ? "Supadrive returned HTTP \(status)." : message
        case .missingSession: "Sign in to Supadrive again."
        case .invalidConfiguration(let message), .incompleteFile(let message): message
        case .conflict: "This item changed on another device. Files will refresh it before retrying."
        case .directoryNotEmpty: "Remove the items inside this folder before deleting it."
        case .filenameCollision: "An item with this name already exists."
        case .itemNotFound: "This item no longer exists."
        case .invalidItemHierarchy: "This item cannot be moved to that folder."
        case .deletionRejected: "This item could not be deleted."
        case .notReady: "This Space is still preparing writable access. Try again shortly."
        case .insufficientQuota: "This upload would exceed the team's storage quota."
        }
    }
}
