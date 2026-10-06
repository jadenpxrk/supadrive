import Foundation
import Testing
import UniformTypeIdentifiers
@testable import SupadriveMobileCore

@Test func simulatorCredentialStoreSharesCredentialsWithoutKeychainEntitlement() throws {
    let suiteName = "SupadriveMobileCoreTests.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    let store = SecureStore(accessGroup: nil, simulatorCredentialStore: defaults)
    let credential = MobileCredential(
        sessionToken: "session-token",
        deviceID: "device-1",
        teamID: "team-1",
        workspaceID: "workspace-1",
        fileSpaceID: "space-1",
        objectPrefix: "filespaces/space-1/"
    )

    try store.save(credential, for: "domain-1")

    #expect(try store.load(domainID: "domain-1") == credential)
    store.delete(domainID: "domain-1")
    #expect(throws: SupadriveMobileError.missingSession) {
        try store.load(domainID: "domain-1")
    }
}

@Test func searchesFilesAndFoldersAcrossTheWholeSpace() throws {
    let manifest = RemoteManifest(
        schemaVersion: 2,
        workspace: "Test",
        publisherDeviceID: "mac",
        publishedAt: "2026-08-14T00:00:00Z",
        revision: 4,
        files: [
            ManifestFile(fileID: "brief", path: "/Projects/Launch Brief.pdf", logicalSizeBytes: 12, modifiedTime: "2026-08-14T00:00:00Z", type: "application/pdf", key: "objects/brief", uploadStatus: "complete", chunks: nil, version: 2),
            ManifestFile(fileID: "notes", path: "/Archive/notes.txt", logicalSizeBytes: 8, modifiedTime: "2026-08-14T00:00:00Z", type: "text/plain", key: "objects/notes", uploadStatus: "complete", chunks: nil, version: 1),
        ],
        directories: [
            ManifestDirectory(itemID: "projects", path: "/Projects", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
            ManifestDirectory(itemID: "archive", path: "/Archive", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
        ]
    )
    let tree = NamespaceTree(manifest: manifest)

    let matches = tree.search("launch")

    #expect(matches.map(\.name) == ["Launch Brief.pdf"])
    #expect(tree.search("PROJECT").map(\.name) == ["Projects"])
    #expect(tree.search("   ").isEmpty)
}

@Test func filtersAndSortsBrowserItemsLikeTheDesktopApp() throws {
    let manifest = RemoteManifest(
        schemaVersion: 2,
        workspace: "Test",
        publisherDeviceID: "mac",
        publishedAt: "2026-08-14T00:00:00Z",
        revision: 4,
        files: [
            ManifestFile(fileID: "brief", path: "/Launch Brief.pdf", logicalSizeBytes: 12, modifiedTime: "2026-08-14T00:00:00Z", type: "application/pdf", key: "objects/brief", uploadStatus: "complete", chunks: nil, version: 2),
            ManifestFile(fileID: "notes", path: "/notes.txt", logicalSizeBytes: 8, modifiedTime: "2026-08-14T00:00:00Z", type: "text/plain", key: "objects/notes", uploadStatus: "complete", chunks: nil, version: 1),
        ],
        directories: [
            ManifestDirectory(itemID: "projects", path: "/Projects", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
            ManifestDirectory(itemID: "archive", path: "/Archive", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
        ]
    )
    let tree = NamespaceTree(manifest: manifest)
    let root = tree.children(of: NamespaceTree.rootIdentifier)

    #expect(tree.displayed(root, filter: .folders, sort: .nameDescending).map(\.name) == ["Projects", "Archive"])
    #expect(tree.displayed(root, filter: .files, sort: .sizeDescending).map(\.name) == ["Launch Brief.pdf", "notes.txt"])
    #expect(tree.displayed(root, filter: .all, sort: .nameAscending).map(\.name) == ["Archive", "Projects", "Launch Brief.pdf", "notes.txt"])
}

@Test func moveDestinationsExcludeTheItemAndItsDescendants() throws {
    let manifest = RemoteManifest(
        schemaVersion: 2,
        workspace: "Test",
        publisherDeviceID: "mac",
        publishedAt: "2026-08-14T00:00:00Z",
        revision: 4,
        files: [],
        directories: [
            ManifestDirectory(itemID: "projects", path: "/Projects", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
            ManifestDirectory(itemID: "launch", path: "/Projects/Launch", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
            ManifestDirectory(itemID: "archive", path: "/Archive", modifiedTime: "2026-08-14T00:00:00Z", version: 1),
        ]
    )
    let tree = NamespaceTree(manifest: manifest)
    let projects = try #require(tree.node(identifier: "item:projects"))

    #expect(tree.moveDestinations(excluding: projects).map(\.name) == ["Archive"])
}

@Suite(.serialized) struct APIClientTests {
@Test func unchangedChangeFeedReusesTheCurrentMetadataSnapshot() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"revision\":5,\"items\":[]}"),
        (200, "{\"revision\":5,\"changes\":[],\"hasMore\":false}"),
    ])
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let repository = ManifestRepository(domainID: "space-1", api: api, credentialLoader: { credential() })

    _ = try await repository.snapshot()
    let (refreshed, _) = try await repository.snapshot()

    #expect(refreshed.revision == 5)
    #expect(recorder.paths == [
        "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/items",
        "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/changes",
    ])
}

@Test func snapshotRequiredChangeFeedForcesFreshMetadataSnapshot() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"revision\":5,\"items\":[]}"),
        (200, "{\"revision\":5,\"changes\":[],\"hasMore\":false,\"snapshotRequired\":true}"),
        (200, "{\"revision\":5,\"items\":[]}"),
    ])
    let repository = ManifestRepository(
        domainID: "space-1",
        api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session),
        credentialLoader: { credential() }
    )

    _ = try await repository.snapshot()
    _ = try await repository.snapshot()

    #expect(recorder.paths == [
        "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/items",
        "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/changes",
        "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/items",
    ])
}

@Test func snapshotListsVideosFromTheItemsAPI() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, """
            {"revision":9,"items":[
              {"id":"clip","fileSpaceID":"space-1","kind":"file","parentItemID":null,"name":"Launch Video.mp4","sizeBytes":184223110,"contentType":"video/mp4","modifiedAt":"2026-08-09T11:41:00Z","objectKey":"objects/clip","version":1,"uploadStatus":"complete","chunks":[{"index":0,"offset":0,"length":184223110,"key":"objects/clip.chunk-000000","status":"available","uploadedAt":"2026-08-09T11:41:00Z"}]},
              {"id":"notes","fileSpaceID":"space-1","kind":"file","parentItemID":null,"name":"notes.txt","sizeBytes":8,"contentType":"text/plain","modifiedAt":"2026-08-09T11:41:00Z","objectKey":"objects/notes","version":1}
            ]}
            """),
    ])
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let repository = ManifestRepository(domainID: "space-1", api: api, credentialLoader: { credential() })

    let (manifest, tree) = try await repository.snapshot()

    #expect(tree.children(of: NamespaceTree.rootIdentifier).map(\.name) == ["Launch Video.mp4", "notes.txt"])
    #expect(manifest.files.contains(where: { $0.type == "video/mp4" && $0.logicalSizeBytes == 184_223_110 }))
}

@Test func itemsSnapshot404FallsBackToControlManifest() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (404, "{\"error\":\"not found\"}"),
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/control\",\"headers\":{}}"),
        (200, """
            {"schemaVersion":1,"workspace":"Test","publisherDeviceID":"mac","publishedAt":"2026-08-14T00:00:00Z","revision":3,"files":[
              {"fileID":"clip","path":"/Launch Video.mp4","logicalSizeBytes":12,"modifiedTime":"2026-08-14T00:00:00Z","type":"video/mp4","key":"objects/clip"}
            ]}
            """),
    ])
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let repository = ManifestRepository(domainID: "space-1", api: api, credentialLoader: { credential() })

    let (_, tree) = try await repository.snapshot()

    #expect(tree.children(of: NamespaceTree.rootIdentifier).map(\.name) == ["Launch Video.mp4"])
    #expect(recorder.paths == [
        "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/items",
        "/v1/storage/grants",
        "/control",
    ])
}

@Test func controlManifestKeepsVideosWhenChunkEntriesArePartial() throws {
    let data = Data("""
        {"schemaVersion":1,"workspace":"Test","publisherDeviceID":"mac","publishedAt":"2026-08-14T00:00:00Z","revision":4,"files":[
          {"fileID":"notes","path":"/notes.txt","logicalSizeBytes":8,"modifiedTime":"2026-08-14T00:00:00Z","type":"text/plain","key":"objects/notes"},
          {"fileID":"clip","path":"/Launch Video.mp4","logicalSizeBytes":12,"modifiedTime":"2026-08-14T00:00:00Z","type":"video/mp4","key":"objects/clip","chunks":[{"index":0,"key":"objects/clip.chunk-000000"}]}
        ]}
        """.utf8)

    let manifest = try JSONDecoder().decode(RemoteManifest.self, from: data)

    #expect(manifest.files.map(\.path) == ["/notes.txt", "/Launch Video.mp4"])
    #expect(manifest.files[1].chunks?.first?.key == "objects/clip.chunk-000000")
}

@Test func createsFolderAgainstScopedFilespaceMutationAPI() async throws {
    let recorder = RequestRecorder(response: """
        {"status":"committed","item":{"id":"folder-1","fileSpaceID":"space-1","kind":"folder","parentItemID":null,"name":"Photos","modifiedAt":"2026-08-13T00:00:00Z","version":1},"revision":8}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let credential = credential()

    let response = try await api.createItem(
        credential: credential,
        request: CreateRemoteItemRequest(
            deviceID: credential.deviceID,
            idempotencyKey: "create-folder-1",
            baseRevision: 7,
            kind: .folder,
            parentItemID: nil,
            name: "Photos",
            contentType: nil,
            sizeBytes: nil,
            modifiedAt: nil
        )
    )

    #expect(response.item.id == "folder-1")
    #expect(response.revision == 8)
    let captured = try #require(recorder.request)
    #expect(captured.url?.path == "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/items")
    #expect(captured.httpMethod == "POST")
    let body = try #require(recorder.body)
    let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    #expect(json["deviceID"] as? String == "device-1")
    #expect(json["idempotencyKey"] as? String == "create-folder-1")
    #expect(json["baseRevision"] as? Int == 7)
    #expect(json["kind"] as? String == "folder")
    #expect(json["name"] as? String == "Photos")
}

@Test func buildsEmptyDirectoriesFromRevisionedManifest() throws {
    let data = Data("""
        {
          "schemaVersion": 2,
          "workspace": "Test",
          "publisherDeviceID": "ios",
          "publishedAt": "2026-08-13T00:00:00Z",
          "revision": 12,
          "directories": [
            {"itemID":"folder-1","path":"Photos","modifiedTime":"2026-08-13T00:00:00Z","version":3}
          ],
          "files": []
        }
        """.utf8)

    let manifest = try JSONDecoder().decode(RemoteManifest.self, from: data)
    let directory = try #require(NamespaceTree(manifest: manifest).children(of: NamespaceTree.rootIdentifier).first)

    #expect(manifest.revision == 12)
    #expect(directory.identifier == "item:folder-1")
    #expect(directory.remoteID == "folder-1")
    #expect(directory.version == 3)
    #expect(directory.name == "Photos")
}

@Test func uploadsFileContentsUsingSignedGrant() async throws {
    let recorder = RequestRecorder(response: "")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let contents = Data("supadrive file".utf8)
    let grant = UploadGrant(
        id: "upload-1",
        method: "PUT",
        url: URL(string: "https://objects.example.test/file-1")!,
        headers: ["Content-Type": "text/plain", "Content-Length": String(contents.count), "x-upload-token": "signed"],
        objectKey: "objects/file-1",
        expiresAt: "2026-08-13T01:00:00Z"
    )

    try await api.upload(grant, data: contents)

    let request = try #require(recorder.request)
    #expect(request.url == grant.url)
    #expect(request.httpMethod == "PUT")
    #expect(request.value(forHTTPHeaderField: "Content-Length") == String(contents.count))
    #expect(request.value(forHTTPHeaderField: "x-upload-token") == "signed")
    #expect(recorder.body == contents)
}

@Test func rejectsUploadWhenSignedContentLengthDoesNotMatchData() async throws {
    let recorder = RequestRecorder(response: "")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let grant = UploadGrant(
        id: "upload-length-mismatch",
        method: "PUT",
        url: URL(string: "https://objects.example.test/file-1")!,
        headers: ["Content-Length": "50"],
        objectKey: "objects/file-1",
        expiresAt: "2026-08-13T01:00:00Z"
    )

    await #expect(throws: SupadriveMobileError.invalidConfiguration("The upload size does not match its signed Content-Length.")) {
        try await api.upload(grant, data: Data(repeating: 1, count: 10))
    }
    #expect(recorder.request == nil)
}

@Test func signedContentLengthSetsUploadProgressTotal() async throws {
    let recorder = RequestRecorder(response: "")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let grant = UploadGrant(
        id: "upload-progress",
        method: "PUT",
        url: URL(string: "https://objects.example.test/file-1")!,
        headers: ["Content-Length": "25"],
        objectKey: "objects/file-1",
        expiresAt: "2026-08-13T01:00:00Z"
    )
    let progress = Progress(totalUnitCount: 1)

    try await api.upload(grant, data: Data(repeating: 1, count: 25), progress: progress)

    #expect(progress.totalUnitCount == 25)
    #expect(progress.completedUnitCount == 25)
}

@Test func fileUploadSendsSignedContentLengthAndTracksBytes() async throws {
    let recorder = RequestRecorder(response: "")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let contents = Data("file provider contents".utf8)
    let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try contents.write(to: source)
    defer { try? FileManager.default.removeItem(at: source) }
    let grant = UploadGrant(
        id: "upload-file",
        method: "PUT",
        url: URL(string: "https://objects.example.test/file-1")!,
        headers: ["Content-Length": String(contents.count)],
        objectKey: "objects/file-1",
        expiresAt: "2026-08-13T01:00:00Z"
    )
    let progress = Progress(totalUnitCount: 1)

    try await api.upload(grant, from: source, progress: progress)

    #expect(recorder.request?.value(forHTTPHeaderField: "Content-Length") == String(contents.count))
    #expect(recorder.body == contents)
    #expect(progress.totalUnitCount == Int64(contents.count))
    #expect(progress.completedUnitCount == Int64(contents.count))
}

@Test func cancellingUploadCancelsTheURLSessionTask() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CancellableURLProtocol.self]
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: configuration))
    let grant = UploadGrant(
        id: "upload-cancel",
        method: "PUT",
        url: URL(string: "https://objects.example.test/file-1")!,
        headers: [:],
        objectKey: "objects/file-1",
        expiresAt: "2026-08-13T01:00:00Z"
    )
    let progress = Progress(totalUnitCount: 100)
    let upload = Task { try await api.upload(grant, data: Data(repeating: 1, count: 100), progress: progress) }

    try await Task.sleep(for: .milliseconds(50))
    upload.cancel()

    do {
        try await upload.value
        #expect(Bool(false), "A cancelled upload unexpectedly completed.")
    } catch {
        #expect(error is CancellationError || (error as? URLError)?.code == .cancelled)
    }
}

@Test func finalizesUploadedFileAgainstBaseRevision() async throws {
    let recorder = RequestRecorder(response: """
        {"status":"committed","item":{"id":"file-1","fileSpaceID":"space-1","kind":"file","parentItemID":null,"name":"notes.txt","sizeBytes":14,"contentType":"text/plain","modifiedAt":"2026-08-13T00:00:00Z","objectKey":"objects/file-1","version":1},"revision":9}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    let response = try await api.finalizeUpload(
        credential: credential(),
        uploadID: "upload-1",
        request: FinalizeUploadRequest(deviceID: "device-1", idempotencyKey: "finalize-1", baseRevision: 8)
    )

    #expect(response.item.id == "file-1")
    #expect(response.revision == 9)
    #expect(recorder.request?.url?.path == "/v1/teams/team-1/workspaces/workspace-1/file-spaces/space-1/uploads/upload-1/finalize")
    let body = try #require(recorder.body)
    let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    #expect(json["baseRevision"] as? Int == 8)
    #expect(json["idempotencyKey"] as? String == "finalize-1")
}

@Test func preparesContentAndMetadataAsOneReplacement() async throws {
    let recorder = RequestRecorder(response: """
        {"status":"uploading","item":{"id":"file-1","fileSpaceID":"space-1","kind":"file","parentItemID":"folder-1","name":"renamed.txt","sizeBytes":14,"contentType":"text/plain","modifiedAt":"2026-08-13T00:00:00Z","version":3},"upload":{"id":"upload-1","method":"PUT","url":"https://objects.example.test/file-1","headers":{},"objectKey":"objects/file-1","expiresAt":"2026-08-13T01:00:00Z"}}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    _ = try await api.prepareFileReplacement(
        credential: credential(),
        itemID: "file-1",
        request: PrepareFileReplacementRequest(
            deviceID: "device-1",
            idempotencyKey: "replace-1",
            baseRevision: 8,
            baseVersion: 2,
            contentType: "text/plain",
            sizeBytes: 14,
            modifiedAt: "2026-08-13T00:00:00Z",
            name: "renamed.txt",
            parentItemID: "folder-1"
        )
    )

    let body = try #require(recorder.body)
    let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    #expect(json["name"] as? String == "renamed.txt")
    #expect(json["parentItemID"] as? String == "folder-1")
}

@Test func preparesContentMoveToRootAsOneReplacement() async throws {
    let recorder = RequestRecorder(response: """
        {"status":"uploading","item":{"id":"file-1","fileSpaceID":"space-1","kind":"file","parentItemID":null,"name":"notes.txt","sizeBytes":14,"contentType":"text/plain","modifiedAt":"2026-08-13T00:00:00Z","version":3},"upload":{"id":"upload-1","method":"PUT","url":"https://objects.example.test/file-1","headers":{},"objectKey":"objects/file-1","expiresAt":"2026-08-13T01:00:00Z"}}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    _ = try await api.prepareFileReplacement(
        credential: credential(),
        itemID: "file-1",
        request: PrepareFileReplacementRequest(
            deviceID: "device-1",
            idempotencyKey: "replace-root-1",
            baseRevision: 8,
            baseVersion: 2,
            contentType: "text/plain",
            sizeBytes: 14,
            modifiedAt: nil,
            name: nil,
            parentItemID: .some(nil)
        )
    )

    let body = try #require(recorder.body)
    let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    #expect(json.keys.contains("parentItemID"))
    #expect(json["parentItemID"] is NSNull)
    #expect(json["name"] == nil)
}

@Test func exposesServerVersionConflict() async throws {
    let recorder = RequestRecorder(status: 409, response: """
        {"error":"version conflict","currentRevision":11,"currentVersion":4}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.conflict(currentRevision: 11, currentVersion: 4)) {
        try await api.createItem(
            credential: credential(),
            request: CreateRemoteItemRequest(
                deviceID: "device-1",
                idempotencyKey: "conflict-1",
                baseRevision: 10,
                kind: .folder,
                parentItemID: nil,
                name: "Photos",
                contentType: nil,
                sizeBytes: nil,
                modifiedAt: nil
            )
        )
    }
}

@Test func renamesAndMovesItemWithVersionPreconditions() async throws {
    let recorder = RequestRecorder(response: """
        {"status":"committed","item":{"id":"file-1","fileSpaceID":"space-1","kind":"file","parentItemID":"folder-2","name":"renamed.txt","sizeBytes":14,"contentType":"text/plain","modifiedAt":"2026-08-13T00:00:00Z","objectKey":"objects/file-1","version":3},"revision":12}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let request = UpdateRemoteItemRequest(
        deviceID: "device-1",
        idempotencyKey: "update-1",
        baseRevision: 11,
        baseVersion: 2,
        name: "renamed.txt",
        parentItemID: "folder-2"
    )

    let response = try await api.updateItem(credential: credential(), itemID: "file-1", request: request)

    #expect(response.item.name == "renamed.txt")
    #expect(recorder.request?.httpMethod == "PATCH")
    #expect(recorder.request?.url?.path.hasSuffix("/items/file-1") == true)
    let body = try #require(recorder.body)
    let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
    #expect(json["baseRevision"] as? Int == 11)
    #expect(json["baseVersion"] as? Int == 2)
    #expect(json["parentItemID"] as? String == "folder-2")
}

@Test func copiesAnItemLink() async throws {
    let recorder = RequestRecorder(status: 201, response: """
        {"url":"https://api.staging.supadrive.app/v1/links/link-1","path":"/safe.txt","expiresAt":"2026-08-14T12:00:00.000Z"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    let link = try await api.createItemLink(credential: credential(), itemID: "file-1")

    #expect(link.url.contains("/v1/links/link-1"))
    #expect(link.path == "/safe.txt")
    #expect(recorder.request?.httpMethod == "POST")
    #expect(recorder.request?.url?.path.hasSuffix("/items/file-1/links") == true)
}

@Test func createsAFileSpace() async throws {
    let recorder = RequestRecorder(response: """
        {"fileSpace":{"id":"space-2","teamID":"team-1","workspaceID":"workspace-1","name":"Shoots"},"appConfig":{"accountEmail":"a@b.c","tenantID":"team-1","workspaceID":"workspace-1","workspace":"Studio","fileSpaceID":"space-2","objectPrefix":"tenants/space-2"}}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let created = try await api.createFileSpace(teamID: "team-1", workspaceID: "workspace-1", name: "Shoots", deviceID: "ios-1", token: "token-1")
    #expect(created.resolvedSpace.name == "Shoots")
    #expect(created.resolvedSpace.appConfig.objectPrefix == "tenants/space-2")
    #expect(recorder.request?.httpMethod == "POST")
    #expect(recorder.request?.url?.path.hasSuffix("/file-spaces") == true)
}

@Test func loadsTrashAndFolderGrants() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"revision\":9,\"items\":[{\"id\":\"gone-1\",\"name\":\"clip.mov\",\"kind\":\"file\",\"version\":2}]}"),
        (200, "{\"grants\":[{\"userID\":\"user-2\",\"access\":\"read\"}]}"),
    ])
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let trash = try await api.fileSpaceTrash(credential: credential())
    #expect(trash.items.map(\.name) == ["clip.mov"])
    let grants = try await api.itemGrants(credential: credential(), itemID: "folder-1")
    #expect(grants.grants.first?.access == "read")
}

@Test func deletesOneItemWithVersionPreconditions() async throws {
    let recorder = RequestRecorder(response: """
        {"status":"committed","itemID":"file-1","revision":13}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    let response = try await api.deleteItem(
        credential: credential(),
        itemID: "file-1",
        request: DeleteRemoteItemRequest(deviceID: "device-1", idempotencyKey: "delete-1", baseRevision: 12, baseVersion: 3)
    )

    #expect(response.itemID == "file-1")
    #expect(response.revision == 13)
    #expect(recorder.request?.url?.path.hasSuffix("/items/file-1/delete") == true)
}

@Test func recognizesStructuredDirectoryNotEmptyError() async throws {
    let recorder = RequestRecorder(status: 409, response: """
        {"error":"directory is not empty","code":"directory_not_empty"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.directoryNotEmpty) {
        try await api.deleteItem(
            credential: credential(),
            itemID: "folder-1",
            request: DeleteRemoteItemRequest(deviceID: "device-1", idempotencyKey: "delete-folder", baseRevision: 13, baseVersion: 1)
        )
    }
}

@Test func recognizesStructuredFilenameCollisionError() async throws {
    let recorder = RequestRecorder(status: 409, response: """
        {"error":"resource already exists","code":"filename_collision"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.filenameCollision) {
        try await api.updateItem(
            credential: credential(),
            itemID: "file-1",
            request: UpdateRemoteItemRequest(deviceID: "device-1", idempotencyKey: "collision", baseRevision: 13, baseVersion: 1, name: "taken.txt")
        )
    }
}

@Test func recognizesStructuredItemNotFoundError() async throws {
    let recorder = RequestRecorder(status: 404, response: """
        {"error":"resource not found","code":"item_not_found"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.itemNotFound) {
        try await api.deleteItem(
            credential: credential(),
            itemID: "gone",
            request: DeleteRemoteItemRequest(deviceID: "device-1", idempotencyKey: "delete-gone", baseRevision: 13, baseVersion: 1)
        )
    }
}

@Test func recognizesStructuredDeletionRejectedError() async throws {
    let recorder = RequestRecorder(status: 409, response: """
        {"error":"deletion rejected","code":"deletion_rejected"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.deletionRejected) {
        try await api.deleteItem(
            credential: credential(),
            itemID: "folder-1",
            request: DeleteRemoteItemRequest(deviceID: "device-1", idempotencyKey: "delete-recursive", baseRevision: 13, baseVersion: 1)
        )
    }
}

@Test func recognizesStructuredFilespaceNotReadyError() async throws {
    let recorder = RequestRecorder(status: 503, response: """
        {"error":"filespace migration is not ready","code":"not_ready"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.notReady) {
        try await api.deleteItem(
            credential: credential(),
            itemID: "file-1",
            request: DeleteRemoteItemRequest(deviceID: "device-1", idempotencyKey: "delete-not-ready", baseRevision: 13, baseVersion: 1)
        )
    }
}

@Test func recognizesStructuredQuotaError() async throws {
    let recorder = RequestRecorder(status: 409, response: """
        {"error":"team storage quota exceeded","code":"quota_exceeded"}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    await #expect(throws: SupadriveMobileError.insufficientQuota) {
        try await api.createItem(
            credential: credential(),
            request: CreateRemoteItemRequest(
                deviceID: "device-1", idempotencyKey: "quota", baseRevision: 13, kind: .file,
                parentItemID: nil, name: "large.bin", contentType: "application/octet-stream",
                sizeBytes: 1_000_000, modifiedAt: nil
            )
        )
    }
}

@Test func requestsChangesAfterRevisionCursor() async throws {
    let recorder = RequestRecorder(response: """
        {"revision":14,"changes":[],"hasMore":false,"snapshotRequired":true}
        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    let response = try await api.changes(credential: credential(), after: 12, limit: 50)

    #expect(response.revision == 14)
    #expect(response.snapshotRequired == true)
    let url = try #require(recorder.request?.url)
    let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
    #expect(components.path.hasSuffix("/changes"))
    #expect(components.queryItems?.contains(URLQueryItem(name: "after", value: "12")) == true)
    #expect(components.queryItems?.contains(URLQueryItem(name: "limit", value: "50")) == true)
}

@Test func streamsRevisionEventsAfterRevisionCursor() async throws {
    let recorder = RequestRecorder(response: """
        event: heartbeat
        data: {}

        id: 15
        event: revision
        data: {"fileSpaceID":"space-1","revision":15,"emittedAt":"2026-08-14T12:00:00Z"}

        """)
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)

    var iterator = api.revisionEvents(credential: credential(), after: 14).makeAsyncIterator()
    let event = try await iterator.next()

    #expect(event == FileSpaceRevisionEvent(fileSpaceID: "space-1", revision: 15, emittedAt: "2026-08-14T12:00:00Z"))
    let request = try #require(recorder.request)
    let url = try #require(request.url)
    let components = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
    #expect(components.path.hasSuffix("/events"))
    #expect(components.queryItems?.contains(URLQueryItem(name: "after", value: "14")) == true)
    #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer token-1")
    #expect(request.value(forHTTPHeaderField: "Accept") == "text/event-stream")
}

@Test func rangeDownloadSendsByteRangeHeader() async throws {
    let recorder = RequestRecorder(status: 206, response: "cdef")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let grant = StorageGrant(method: "GET", url: URL(string: "https://objects.example.test/movie")!, headers: [:])

    let data = try await api.download(grant, offset: 2, length: 4)

    #expect(String(data: data, encoding: .utf8) == "cdef")
    #expect(recorder.request?.value(forHTTPHeaderField: "Range") == "bytes=2-5")
}

@Test func rangeDownloadRejectsFullObjectResponse() async throws {
    let recorder = RequestRecorder(response: "abcdefghij")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let grant = StorageGrant(method: "GET", url: URL(string: "https://objects.example.test/movie")!, headers: [:])

    await #expect(throws: SupadriveMobileError.self) {
        try await api.download(grant, offset: 2, length: 4)
    }
}

@Test func rangeDownloadRejectsNonzeroOffsetWithoutLength() async throws {
    let recorder = RequestRecorder(response: "abcdefghij")
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let grant = StorageGrant(method: "GET", url: URL(string: "https://objects.example.test/movie")!, headers: [:])

    await #expect(throws: SupadriveMobileError.invalidConfiguration("A full object download must start at byte zero.")) {
        try await api.download(grant, offset: 2, length: 0)
    }
    #expect(recorder.request == nil)
}

@Test func cancellingRangeDownloadCancelsTheURLSessionTask() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CancellableURLProtocol.self]
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: URLSession(configuration: configuration))
    let grant = StorageGrant(method: "GET", url: URL(string: "https://objects.example.test/movie")!, headers: [:])
    let download = Task { try await api.download(grant, offset: 0, length: 100) }

    try await Task.sleep(for: .milliseconds(50))
    download.cancel()

    do {
        _ = try await download.value
        #expect(Bool(false), "A cancelled range download unexpectedly completed.")
    } catch {
        #expect(error is CancellationError || (error as? URLError)?.code == .cancelled)
    }
}

@Test func readsDirectObjectRangeThroughStorageGrant() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/movie\",\"headers\":{},\"expiresAt\":\"2999-08-14T00:00:00.000Z\"}"),
        (206, "cdef"),
    ])
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let reader = FileRangeReader(api: api)
    let file = ManifestFile(
        fileID: "clip",
        path: "/Launch Video.mp4",
        logicalSizeBytes: 10,
        modifiedTime: "2026-08-14T00:00:00Z",
        type: "video/mp4",
        key: "prefix/movie",
        uploadStatus: "complete",
        chunks: nil
    )

    let data = try await reader.read(file: file, credential: credential(), offset: 2, length: 4)

    #expect(String(data: data, encoding: .utf8) == "cdef")
    #expect(recorder.paths == ["/v1/storage/grants", "/movie"])
    #expect(recorder.rangeHeaders == [nil, "bytes=2-5"])

    let again = try await reader.read(file: file, credential: credential(), offset: 2, length: 4)
    #expect(String(data: again, encoding: .utf8) == "cdef")
    #expect(recorder.paths == ["/v1/storage/grants", "/movie"])
}

@Test func reusesStorageGrantWithFractionalExpiry() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/movie\",\"headers\":{},\"expiresAt\":\"2999-08-14T00:00:00.000Z\"}"),
        (206, "ab"),
        (206, "ef"),
    ])
    let reader = FileRangeReader(api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session))
    let file = ManifestFile(
        fileID: "clip", path: "/movie.mp4", logicalSizeBytes: 10,
        modifiedTime: "2026-08-14T00:00:00Z", type: "video/mp4", key: "prefix/movie",
        uploadStatus: "complete", chunks: nil
    )

    _ = try await reader.read(file: file, credential: credential(), offset: 0, length: 2)
    _ = try await reader.read(file: file, credential: credential(), offset: 4, length: 2)

    #expect(recorder.paths == ["/v1/storage/grants", "/movie", "/movie"])
}

@Test func scopesRangeAndGrantCachesToTheCredential() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/one\",\"headers\":{},\"expiresAt\":\"2999-08-14T00:00:00.000Z\"}"),
        (206, "ab"),
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/two\",\"headers\":{},\"expiresAt\":\"2999-08-14T00:00:00.000Z\"}"),
        (206, "cd"),
    ])
    let reader = FileRangeReader(api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session))
    let file = ManifestFile(
        fileID: "clip", path: "/movie.mp4", logicalSizeBytes: 10,
        modifiedTime: "2026-08-14T00:00:00Z", type: "video/mp4", key: "prefix/movie",
        uploadStatus: "complete", chunks: nil
    )
    let otherCredential = MobileCredential(
        sessionToken: "token-2", deviceID: "device-1", teamID: "team-1",
        workspaceID: "workspace-1", fileSpaceID: "space-1", objectPrefix: "prefix"
    )

    _ = try await reader.read(file: file, credential: credential(), offset: 0, length: 2)
    _ = try await reader.read(file: file, credential: otherCredential, offset: 0, length: 2)

    #expect(recorder.paths == ["/v1/storage/grants", "/one", "/v1/storage/grants", "/two"])
}

@Test func refreshesExpiredStorageGrantBeforeReadingAnotherRange() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/old\",\"headers\":{},\"expiresAt\":\"2000-01-01T00:00:00Z\"}"),
        (206, "ab"),
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/new\",\"headers\":{},\"expiresAt\":\"2999-01-01T00:00:00Z\"}"),
        (206, "ef"),
    ])
    let reader = FileRangeReader(api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session))
    let file = ManifestFile(
        fileID: "clip", path: "/movie.mp4", logicalSizeBytes: 10,
        modifiedTime: "2026-08-14T00:00:00Z", type: "video/mp4", key: "prefix/movie",
        uploadStatus: "complete", chunks: nil
    )

    _ = try await reader.read(file: file, credential: credential(), offset: 0, length: 2)
    _ = try await reader.read(file: file, credential: credential(), offset: 4, length: 2)

    #expect(recorder.paths == ["/v1/storage/grants", "/old", "/v1/storage/grants", "/new"])
}

@Test func retriesRangeDownloadOnceWhenCachedGrantIsRejected() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/old\",\"headers\":{},\"expiresAt\":\"2999-01-01T00:00:00Z\"}"),
        (403, "expired"),
        (200, "{\"method\":\"GET\",\"url\":\"https://objects.example.test/new\",\"headers\":{},\"expiresAt\":\"2999-01-01T00:00:00Z\"}"),
        (206, "cdef"),
    ])
    let reader = FileRangeReader(api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session))
    let file = ManifestFile(
        fileID: "clip", path: "/movie.mp4", logicalSizeBytes: 10,
        modifiedTime: "2026-08-14T00:00:00Z", type: "video/mp4", key: "prefix/movie",
        uploadStatus: "complete", chunks: nil
    )

    let data = try await reader.read(file: file, credential: credential(), offset: 2, length: 4)

    #expect(String(data: data, encoding: .utf8) == "cdef")
    #expect(recorder.paths == ["/v1/storage/grants", "/old", "/v1/storage/grants", "/new"])
}

@Test func materializerReplacesDestinationOnlyAfterACompleteDownload() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "materializer-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let destination = directory.appending(path: "report.pdf")
    try Data("old".utf8).write(to: destination)
    let grant = "{\"method\":\"GET\",\"url\":\"https://objects.example.test/report\",\"headers\":{}}"
    let recorder = ScriptedRequestRecorder(responses: [(200, grant), (200, "abc"), (200, grant), (200, "abcd")])
    let materializer = FileMaterializer(api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session))

    await #expect(throws: SupadriveMobileError.self) {
        try await materializer.materialize(file: file(id: "report", path: "/report.pdf"), credential: credential(), destination: destination)
    }
    #expect(try String(contentsOf: destination, encoding: .utf8) == "old")
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["report.pdf"])

    try await materializer.materialize(file: file(id: "report", path: "/report.pdf"), credential: credential(), destination: destination)
    #expect(try String(contentsOf: destination, encoding: .utf8) == "abcd")
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["report.pdf"])
}

@Test func materializerStreamsChunksIntoPlace() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: "materializer-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let destination = directory.appending(path: "clip.mov")
    let grant = "{\"method\":\"GET\",\"url\":\"https://objects.example.test/chunk\",\"headers\":{}}"
    let recorder = ScriptedRequestRecorder(responses: [(200, grant), (200, "abc"), (200, grant), (200, "de")])
    let materializer = FileMaterializer(api: SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session))
    let clip = ManifestFile(
        fileID: "clip",
        path: "/clip.mov",
        logicalSizeBytes: 5,
        modifiedTime: "2026-08-14T00:00:00Z",
        type: "video/quicktime",
        key: "",
        uploadStatus: "complete",
        chunks: [
            ManifestChunk(index: 1, offset: 3, length: 2, key: "prefix/clip.chunk-1", status: "available"),
            ManifestChunk(index: 0, offset: 0, length: 3, key: "prefix/clip.chunk-0", status: "available"),
        ]
    )

    try await materializer.materialize(file: clip, credential: credential(), destination: destination)

    #expect(try String(contentsOf: destination, encoding: .utf8) == "abcde")
    #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["clip.mov"])
}

@Test func staleSnapshotNeverReplacesANewerRevision() async throws {
    let recorder = ScriptedRequestRecorder(responses: [
        (200, "{\"revision\":7,\"items\":[]}"),
        (200, "{\"revision\":7,\"changes\":[],\"hasMore\":false,\"snapshotRequired\":true}"),
        (200, "{\"revision\":5,\"items\":[]}"),
    ])
    let api = SupadriveAPIClient(baseURL: URL(string: "https://example.test")!, session: recorder.session)
    let repository = ManifestRepository(domainID: "space-1", api: api, credentialLoader: { credential() })

    _ = try await repository.snapshot()
    let (refreshed, _) = try await repository.snapshot()

    #expect(refreshed.revision == 7)
}
}

@Test func snapshotWithDuplicateItemIDsKeepsTheFirstItem() throws {
    let snapshot = try JSONDecoder().decode(FileSpaceSnapshot.self, from: Data("""
        {"revision":3,"items":[
          {"id":"a","fileSpaceID":"space-1","kind":"file","parentItemID":null,"name":"first.txt","version":1},
          {"id":"a","fileSpaceID":"space-1","kind":"file","parentItemID":null,"name":"second.txt","version":1}
        ]}
        """.utf8))

    let manifest = RemoteManifest(snapshot: snapshot, workspace: "space-1")

    #expect(manifest.files.map(\.path) == ["/first.txt", "/first.txt"])
}

@Test func buildsNestedNamespaceAndFiltersFinderMetadata() {
    let manifest = RemoteManifest(schemaVersion: 1, workspace: "Test", publisherDeviceID: "mac", publishedAt: "2026-08-13T00:00:00Z", files: [
        file(id: "1", path: "/docs/report.pdf"),
        file(id: "2", path: "/.DS_Store"),
        file(id: "3", path: "/docs/._report.pdf"),
    ])
    let tree = NamespaceTree(manifest: manifest)
    let root = tree.children(of: NamespaceTree.rootIdentifier)
    #expect(root.map(\.name) == ["docs"])
    #expect(tree.children(of: root[0].identifier).map(\.name) == ["report.pdf"])
}

@Test func derivesOnlyPathsInsideObjectPrefix() throws {
    let api = SupadriveAPIClient()
    #expect(try api.relativePath(for: "teams/t/workspaces/w/filespaces/f/video.mov.chunk-000001", objectPrefix: "teams/t/workspaces/w/filespaces/f") == "video.mov.chunk-000001")
    #expect(throws: SupadriveMobileError.self) { try api.relativePath(for: "teams/other/video.mov", objectPrefix: "teams/t") }
}

@Test func validatesCompleteOutOfOrderChunks() throws {
    let chunks = [
        ManifestChunk(index: 1, offset: 4, length: 2, key: "p/1", status: "available"),
        ManifestChunk(index: 0, offset: 0, length: 4, key: "p/0", status: "available"),
    ]
    try FileMaterializer().validateCoverage(chunks: chunks, size: 6, path: "/a")
}

@Test func rejectsChunkGapsWhileUploadIsInProgress() {
    let chunks = [ManifestChunk(index: 1, offset: 4, length: 2, key: "p/1", status: "available")]
    #expect(throws: SupadriveMobileError.self) { try FileMaterializer().validateCoverage(chunks: chunks, size: 6, path: "/a") }
}

@Test func reconcilesDeletesAndMetadataChanges() {
    let original = NamespaceTree(manifest: manifest(files: [file(id: "1", path: "/old/report.pdf"), file(id: "2", path: "/delete.txt")])).allNodes
    let moved = NamespaceTree(manifest: manifest(files: [file(id: "1", path: "/new/report.pdf")])).allNodes
    let previous = ItemReconciliation.snapshot(anchor: "one", nodes: original)
    let current = ItemReconciliation.snapshot(anchor: "two", nodes: moved)
    let changes = ItemReconciliation.changes(from: previous, to: current)

    #expect(changes.deletedIdentifiers.contains(where: { $0.hasPrefix("item:") && $0 != moved.first(where: { $0.name == "report.pdf" })?.identifier }))
    #expect(changes.deletedIdentifiers.contains(where: { $0.hasPrefix("directory:") }))
    #expect(changes.changedIdentifiers.contains(moved.first(where: { $0.name == "report.pdf" })!.identifier))
}

@Test func fileVersionIgnoresUnrelatedManifestChanges() {
    let report = file(id: "1", path: "/report.pdf")
    let before = ItemMetadata.versions(for: report)
    _ = manifest(files: [report, file(id: "2", path: "/unrelated.txt")])
    #expect(ItemMetadata.versions(for: report) == before)
}

@Test func fileVersionSeparatesContentAndLocationChanges() {
    let original = file(id: "1", path: "/old/report.pdf")
    let moved = file(id: "1", path: "/new/report.pdf")
    #expect(ItemMetadata.versions(for: original).content == ItemMetadata.versions(for: moved).content)
    #expect(ItemMetadata.versions(for: original).metadata != ItemMetadata.versions(for: moved).metadata)
}

@Test func octetStreamUsesFilenameForPreviewType() {
    #expect(ItemMetadata.contentType(filename: "report.pdf", mimeType: "application/octet-stream").preferredFilenameExtension == "pdf")
    #expect(ItemMetadata.contentType(filename: "photo.png", mimeType: "").preferredFilenameExtension == "png")
    #expect(ItemMetadata.contentType(filename: "notes.txt", mimeType: "text/plain").preferredMIMEType == "text/plain")
}

@Test func streamableMediaUsesMovieAndAudioTypes() {
    #expect(ItemMetadata.isStreamableMedia(filename: "Launch Video.mp4", mimeType: "video/mp4"))
    #expect(ItemMetadata.isStreamableMedia(filename: "clip.mov", mimeType: "application/octet-stream"))
    #expect(ItemMetadata.isStreamableMedia(filename: "take.m4a", mimeType: "audio/mp4"))
    #expect(!ItemMetadata.isStreamableMedia(filename: "photo.png", mimeType: "image/png"))
    #expect(!ItemMetadata.isStreamableMedia(filename: "report.pdf", mimeType: "application/pdf"))
}

@Test func plansDirectObjectAndChunkedRanges() throws {
    let direct = try RangePlanner.plan(
        file: ManifestFile(fileID: "a", path: "/movie.mov", logicalSizeBytes: 2_000, modifiedTime: "2026-08-14T00:00:00Z", type: "video/quicktime", key: "prefix/movie.mov", uploadStatus: "complete", chunks: nil),
        offset: 500,
        length: 800
    )
    #expect(direct == [ObjectRange(key: "prefix/movie.mov", objectOffset: 500, destinationOffset: 0, length: 800)])

    let chunked = try RangePlanner.plan(
        file: ManifestFile(
            fileID: "b",
            path: "/movie.mov",
            logicalSizeBytes: 12,
            modifiedTime: "2026-08-14T00:00:00Z",
            type: "video/quicktime",
            key: "",
            uploadStatus: "complete",
            chunks: [
                ManifestChunk(index: 0, offset: 0, length: 6, key: "prefix/movie.chunk-0", status: "available"),
                ManifestChunk(index: 1, offset: 6, length: 6, key: "prefix/movie.chunk-1", status: "available"),
            ]
        ),
        offset: 4,
        length: 6
    )
    #expect(chunked == [
        ObjectRange(key: "prefix/movie.chunk-0", objectOffset: 4, destinationOffset: 0, length: 2),
        ObjectRange(key: "prefix/movie.chunk-1", objectOffset: 0, destinationOffset: 2, length: 4),
    ])
}

@Test func refusesUnavailableChunkRanges() {
    #expect(throws: SupadriveMobileError.self) {
        try RangePlanner.plan(
            file: ManifestFile(
                fileID: "c",
                path: "/movie.mov",
                logicalSizeBytes: 6,
                modifiedTime: "2026-08-14T00:00:00Z",
                type: "video/quicktime",
                key: "",
                uploadStatus: "uploading",
                chunks: [ManifestChunk(index: 0, offset: 0, length: 6, key: "prefix/movie.chunk-0", status: "uploading")]
            ),
            offset: 0,
            length: 6
        )
    }
}

private func manifest(files: [ManifestFile]) -> RemoteManifest {
    RemoteManifest(schemaVersion: 1, workspace: "Test", publisherDeviceID: "mac", publishedAt: "2026-08-13T00:00:00Z", files: files)
}

private func file(id: String, path: String) -> ManifestFile {
    ManifestFile(fileID: id, path: path, logicalSizeBytes: 4, modifiedTime: "2026-08-13T00:00:00Z", type: "application/pdf", key: "prefix/\(id)", uploadStatus: nil, chunks: nil)
}

private func credential() -> MobileCredential {
    MobileCredential(
        sessionToken: "token-1",
        deviceID: "device-1",
        teamID: "team-1",
        workspaceID: "workspace-1",
        fileSpaceID: "space-1",
        objectPrefix: "prefix"
    )
}

private final class RequestRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var capturedRequest: URLRequest?
    private var capturedBody: Data?
    let session: URLSession

    var request: URLRequest? {
        lock.withLock { capturedRequest }
    }

    var body: Data? {
        lock.withLock { capturedBody }
    }

    init(status: Int = 200, response: String) {
        let configuration = URLSessionConfiguration.ephemeral
        let handler = RecorderURLProtocol()
        configuration.protocolClasses = [RecorderURLProtocol.self]
        session = URLSession(configuration: configuration)
        RecorderURLProtocol.handler = { [weak self] request in
            let body = request.httpBody ?? request.httpBodyStream.flatMap { stream in
                stream.open()
                defer { stream.close() }
                var data = Data()
                let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: 4096)
                defer { buffer.deallocate() }
                while stream.hasBytesAvailable {
                    let count = stream.read(buffer, maxLength: 4096)
                    guard count > 0 else { break }
                    data.append(buffer, count: count)
                }
                return data
            }
            self?.lock.withLock {
                self?.capturedRequest = request
                self?.capturedBody = body
            }
            return (status, Data(response.utf8))
        }
        _ = handler
    }
}

private final class ScriptedRequestRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var responses: [(Int, String)]
    private var capturedPaths: [String] = []
    private var capturedRanges: [String?] = []
    let session: URLSession

    var paths: [String] {
        lock.withLock { capturedPaths }
    }

    var rangeHeaders: [String?] {
        lock.withLock { capturedRanges }
    }

    init(responses: [(Int, String)]) {
        self.responses = responses
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RecorderURLProtocol.self]
        session = URLSession(configuration: configuration)
        RecorderURLProtocol.handler = { [weak self] request in
            guard let self else { return (500, Data()) }
            return self.lock.withLock {
                self.capturedPaths.append(request.url?.path ?? "")
                self.capturedRanges.append(request.value(forHTTPHeaderField: "Range"))
                guard !self.responses.isEmpty else { return (500, Data()) }
                let response = self.responses.removeFirst()
                return (response.0, Data(response.1.utf8))
            }
        }
    }
}

private final class RecorderURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (Int, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            let (status, data) = try Self.handler?(request) ?? (500, Data())
            var headers = ["Content-Type": "application/json"]
            if status == 206, let range = request.value(forHTTPHeaderField: "Range")?.replacingOccurrences(of: "bytes=", with: "") {
                headers["Content-Range"] = "bytes \(range)/1000000"
                headers["Content-Length"] = String(data.count)
            }
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
    override func stopLoading() {}
}

private final class CancellableURLProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {}
    override func stopLoading() {}
}
