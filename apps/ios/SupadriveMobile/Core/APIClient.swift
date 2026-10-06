import Foundation

public struct SupadriveAPIClient: Sendable {
    public let baseURL: URL
    private let session: URLSession

    public init(baseURL: URL = SupadriveMobileConfiguration.apiBaseURL, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.session = session
    }

    public func requestLoginCode(email: String) async throws {
        let _: LoginCodeResponse = try await post("/v1/login/code", body: ["email": email])
    }

    public func verifyLoginCode(email: String, code: String, deviceID: String) async throws -> LoginResponse {
        try await post("/v1/login/verify", body: ["email": email, "code": code, "deviceID": deviceID])
    }

    public func restoreSession(token: String, deviceID: String) async throws -> LoginResponse {
        try await post("/v1/session/restore", body: ["deviceID": deviceID], token: token)
    }

    public func revokeSession(token: String) async throws {
        try await sendVoid("/v1/session", method: "DELETE", token: token)
    }

    public func revokeAllSessions(token: String) async throws {
        try await sendVoid("/v1/sessions", method: "DELETE", token: token)
    }

    public func teamState(teamID: String, token: String) async throws -> TeamState {
        try await get("/v1/teams/\(teamID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? teamID)", token: token)
    }

    public func teamDirectory(teamID: String, token: String) async throws -> TeamDirectory {
        try await get("/v1/teams/\(encode(teamID))/members", token: token)
    }

    public func createFileSpace(teamID: String, workspaceID: String, name: String, deviceID: String, token: String) async throws -> CreateFileSpaceResponse {
        try await sendJSON(
            "/v1/teams/\(encode(teamID))/workspaces/\(encode(workspaceID))/file-spaces",
            method: "POST",
            body: ["name": name, "deviceID": deviceID],
            token: token
        )
    }

    public func deleteFileSpace(
        teamID: String,
        workspaceID: String,
        fileSpaceID: String,
        confirmationPhrase: String,
        code: String,
        token: String
    ) async throws {
        try await sendVoid(
            "/v1/teams/\(encode(teamID))/workspaces/\(encode(workspaceID))/file-spaces/\(encode(fileSpaceID))",
            method: "DELETE",
            token: token,
            body: [
                "confirmationPhrase": confirmationPhrase,
                "code": code,
            ]
        )
    }

    public func cancelFileSpaceDeletion(teamID: String, workspaceID: String, fileSpaceID: String, token: String) async throws {
        try await sendVoid(
            "/v1/teams/\(encode(teamID))/workspaces/\(encode(workspaceID))/file-spaces/\(encode(fileSpaceID))/cancel-deletion",
            method: "POST",
            token: token,
            body: [:]
        )
    }

    public func createInvite(teamID: String, email: String, defaultAccess: String, token: String) async throws -> TeamInvite {
        try await sendJSON(
            "/v1/teams/\(encode(teamID))/invites",
            method: "POST",
            body: ["email": email, "defaultAccess": defaultAccess],
            token: token
        )
    }

    public func itemGrants(credential: MobileCredential, itemID: String) async throws -> ItemGrantsResponse {
        try await get(scopedPath(credential: credential, suffix: "/items/\(encode(itemID))/grants"), token: credential.sessionToken)
    }

    public func setItemGrant(credential: MobileCredential, itemID: String, userID: String, access: String) async throws {
        let _: OkResponse = try await sendJSON(
            scopedPath(credential: credential, suffix: "/items/\(encode(itemID))/grants"),
            method: "PUT",
            body: ["userID": userID, "access": access],
            token: credential.sessionToken
        )
    }

    public func fileSpaceTrash(credential: MobileCredential) async throws -> FileSpaceTrash {
        try await get(scopedPath(credential: credential, suffix: "/trash"), token: credential.sessionToken)
    }

    public func restoreItem(credential: MobileCredential, itemID: String, request: RestoreItemRequest) async throws -> ItemMutationResponse {
        try await send(
            scopedPath(credential: credential, suffix: "/items/\(encode(itemID))/restore"),
            method: "POST",
            body: request,
            token: credential.sessionToken
        )
    }

    public func emptyTrash(credential: MobileCredential) async throws -> EmptyTrashResponse {
        try await sendJSON(
            scopedPath(credential: credential, suffix: "/trash/empty"),
            method: "POST",
            body: [:],
            token: credential.sessionToken
        )
    }

    public func downloadGrant(credential: MobileCredential, target: String, relativePath: String? = nil) async throws -> StorageGrant {
        var body: [String: Any] = [
            "teamID": credential.teamID,
            "workspaceID": credential.workspaceID,
            "fileSpaceID": credential.fileSpaceID,
            "deviceID": credential.deviceID,
            "target": target,
            "operation": "download",
            "expiresInSeconds": 900,
        ]
        body["relativePath"] = relativePath
        return try await postAny("/v1/storage/grants", body: body, token: credential.sessionToken)
    }

    public func download(_ grant: StorageGrant) async throws -> Data {
        try await download(grant, offset: 0, length: 0)
    }

    public func download(_ grant: StorageGrant, offset: Int64, length: Int) async throws -> Data {
        if offset < 0 || length < 0 {
            throw SupadriveMobileError.invalidConfiguration("Supadrive received an invalid object range.")
        }
        var request = URLRequest(url: grant.url)
        request.httpMethod = grant.method
        grant.headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        var requestedEnd: Int64?
        if length > 0 {
            let (end, overflow) = offset.addingReportingOverflow(Int64(length) - 1)
            guard !overflow else {
                throw SupadriveMobileError.invalidConfiguration("Supadrive received an invalid object range.")
            }
            requestedEnd = end
            request.setValue("bytes=\(offset)-\(end)", forHTTPHeaderField: "Range")
        }
        if length <= 0 {
            guard offset == 0 else {
                throw SupadriveMobileError.invalidConfiguration("A full object download must start at byte zero.")
            }
            let (data, response) = try await session.data(for: request)
            try validate(response: response, data: data)
            return data
        }

        try Task.checkCancellation()
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw SupadriveMobileError.invalidResponse
        }
        guard http.statusCode == 206 else {
            if (200..<300).contains(http.statusCode) {
                throw SupadriveMobileError.invalidResponse
            }
            throw SupadriveMobileError.http(http.statusCode, "")
        }
        guard let requestedEnd,
              let contentRange = http.value(forHTTPHeaderField: "Content-Range"),
              Self.matches(contentRange: contentRange, offset: offset, end: requestedEnd),
              let contentLength = http.value(forHTTPHeaderField: "Content-Length"),
              Int64(contentLength) == Int64(length) else {
            throw SupadriveMobileError.invalidResponse
        }

        try Task.checkCancellation()
        var data = Data()
        data.reserveCapacity(length)
        for try await byte in bytes {
            try Task.checkCancellation()
            data.append(byte)
            if data.count == length { break }
        }
        try Task.checkCancellation()
        guard data.count == length else { throw SupadriveMobileError.invalidResponse }
        return data
    }

    public func download(_ grant: StorageGrant, to destination: URL) async throws {
        var request = URLRequest(url: grant.url)
        request.httpMethod = grant.method
        grant.headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        let (temporaryURL, response) = try await session.download(for: request)
        try validate(response: response, data: Data())
        try? FileManager.default.removeItem(at: destination)
        try FileManager.default.moveItem(at: temporaryURL, to: destination)
    }

    public func upload(_ grant: UploadGrant, data: Data, progress: Progress? = nil) async throws {
        guard let method = grant.method, let url = grant.url, let headers = grant.headers else {
            throw SupadriveMobileError.invalidResponse
        }
        let expectedSizeBytes = try signedUploadSize(grant, actualSizeBytes: Int64(data.count))
        try await upload(method: method, url: url, headers: headers, expectedSizeBytes: expectedSizeBytes, progress: progress) { request, completion in
            session.uploadTask(with: request, from: data, completionHandler: completion)
        }
    }

    public func upload(_ grant: UploadGrant, from source: URL, progress: Progress? = nil) async throws {
        guard let method = grant.method, let url = grant.url, let headers = grant.headers else {
            throw SupadriveMobileError.invalidResponse
        }
        let values = try source.resourceValues(forKeys: [.fileSizeKey])
        guard let fileSize = values.fileSize else {
            throw SupadriveMobileError.invalidConfiguration("Supadrive could not determine the upload size.")
        }
        let expectedSizeBytes = try signedUploadSize(grant, actualSizeBytes: Int64(fileSize))
        try await upload(method: method, url: url, headers: headers, expectedSizeBytes: expectedSizeBytes, progress: progress) { request, completion in
            session.uploadTask(with: request, fromFile: source, completionHandler: completion)
        }
    }

    public func upload(_ grant: ChunkUploadGrant, data: Data) async throws {
        guard Int64(data.count) == grant.chunk.length else {
            throw SupadriveMobileError.invalidConfiguration("The upload chunk size does not match its signed Content-Length.")
        }
        try await upload(method: grant.method, url: grant.url, headers: grant.headers, expectedSizeBytes: grant.chunk.length, progress: nil) { request, completion in
            session.uploadTask(with: request, from: data, completionHandler: completion)
        }
    }

    public func listItems(credential: MobileCredential) async throws -> FileSpaceSnapshot {
        try await get(scopedPath(credential: credential, suffix: "/items"), token: credential.sessionToken)
    }

    public func sharedThumbnail(credential: MobileCredential, path: String) async throws -> Data? {
        let response: SharedThumbnailResponse = try await perform(thumbnailRequest(credential, path))
        return response.jpeg.flatMap { Data(base64Encoded: $0) }
    }

    private func thumbnailRequest(_ credential: MobileCredential, _ path: String) -> URLRequest {
        let url = baseURL.appendingPathComponent(scopedPath(credential: credential, suffix: "/thumbnail"))
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "path", value: path)]
        var request = URLRequest(url: components.url!, timeoutInterval: 10)
        request.setValue("Bearer \(credential.sessionToken)", forHTTPHeaderField: "Authorization")
        return request
    }

    public func createItem(credential: MobileCredential, request: CreateRemoteItemRequest) async throws -> ItemMutationResponse {
        try await send(
            scopedPath(credential: credential, suffix: "/items"),
            method: "POST",
            body: request,
            token: credential.sessionToken
        )
    }

    public func finalizeUpload(credential: MobileCredential, uploadID: String, request: FinalizeUploadRequest) async throws -> ItemMutationResponse {
        let encodedID = uploadID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? uploadID
        return try await send(
            scopedPath(credential: credential, suffix: "/uploads/\(encodedID)/finalize"),
            method: "POST",
            body: request,
            token: credential.sessionToken
        )
    }

    public func chunkUploadGrant(credential: MobileCredential, uploadID: String, index: Int) async throws -> ChunkUploadGrant {
        try await sendJSON(scopedPath(credential: credential, suffix: "/uploads/\(encode(uploadID))/chunks"), method: "POST", body: ["deviceID": credential.deviceID, "index": index] as [String: Any], token: credential.sessionToken)
    }

    public func completeChunkUpload(credential: MobileCredential, uploadID: String, index: Int, idempotencyKey: String) async throws -> ItemMutationResponse {
        try await sendJSON(scopedPath(credential: credential, suffix: "/uploads/\(encode(uploadID))/chunks/\(index)/complete"), method: "POST", body: ["deviceID": credential.deviceID, "idempotencyKey": idempotencyKey], token: credential.sessionToken)
    }

    public func updateItem(credential: MobileCredential, itemID: String, request: UpdateRemoteItemRequest) async throws -> ItemMutationResponse {
        let encodedID = itemID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? itemID
        return try await send(
            scopedPath(credential: credential, suffix: "/items/\(encodedID)"),
            method: "PATCH",
            body: request,
            token: credential.sessionToken
        )
    }

    public func prepareFileReplacement(credential: MobileCredential, itemID: String, request: PrepareFileReplacementRequest) async throws -> ItemMutationResponse {
        let encodedID = itemID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? itemID
        return try await send(
            scopedPath(credential: credential, suffix: "/items/\(encodedID)/uploads"),
            method: "POST",
            body: request,
            token: credential.sessionToken
        )
    }

    public func createItemLink(credential: MobileCredential, itemID: String) async throws -> ItemLinkResponse {
        let encodedID = itemID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? itemID
        return try await send(
            scopedPath(credential: credential, suffix: "/items/\(encodedID)/links"),
            method: "POST",
            body: CreateItemLinkRequest(),
            token: credential.sessionToken
        )
    }

    public func deleteItem(credential: MobileCredential, itemID: String, request: DeleteRemoteItemRequest) async throws -> DeleteRemoteItemResponse {
        let encodedID = itemID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? itemID
        return try await send(
            scopedPath(credential: credential, suffix: "/items/\(encodedID)/delete"),
            method: "POST",
            body: request,
            token: credential.sessionToken
        )
    }

    public func changes(credential: MobileCredential, after revision: Int64, limit: Int = 100) async throws -> RemoteChangesResponse {
        var components = URLComponents(url: baseURL.appendingPathComponent(scopedPath(credential: credential, suffix: "/changes")), resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "after", value: String(revision)), URLQueryItem(name: "limit", value: String(limit))]
        guard let url = components?.url else { throw SupadriveMobileError.invalidConfiguration("Supadrive could not create a changes URL.") }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(credential.sessionToken)", forHTTPHeaderField: "Authorization")
        return try await perform(request)
    }

    public func revisionEvents(
        credential: MobileCredential,
        after revision: Int64
    ) -> AsyncThrowingStream<FileSpaceRevisionEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var components = URLComponents(
                        url: baseURL.appendingPathComponent(scopedPath(credential: credential, suffix: "/events")),
                        resolvingAgainstBaseURL: false
                    )
                    components?.queryItems = [URLQueryItem(name: "after", value: String(revision))]
                    guard let url = components?.url else {
                        throw SupadriveMobileError.invalidConfiguration("Supadrive could not create an events URL.")
                    }
                    var request = URLRequest(url: url)
                    request.setValue("Bearer \(credential.sessionToken)", forHTTPHeaderField: "Authorization")
                    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                    let (bytes, response) = try await session.bytes(for: request)
                    try validate(response: response, data: Data())

                    func dispatch(_ block: Data) throws {
                        guard !block.isEmpty, let text = String(data: block, encoding: .utf8) else { return }
                        var eventName = ""
                        var dataLines: [String] = []
                        for line in text.split(whereSeparator: \Character.isNewline) {
                            if line.hasPrefix("event:") {
                                eventName = line.dropFirst("event:".count).trimmingCharacters(in: .whitespaces)
                            } else if line.hasPrefix("data:") {
                                dataLines.append(line.dropFirst("data:".count).trimmingCharacters(in: .whitespaces))
                            }
                        }
                        guard eventName == "revision" else { return }
                        let data = Data(dataLines.joined(separator: "\n").utf8)
                        continuation.yield(try JSONDecoder().decode(FileSpaceRevisionEvent.self, from: data))
                    }

                    var block = Data()
                    for try await byte in bytes {
                        try Task.checkCancellation()
                        block.append(byte)
                        if block.suffix(2) == Data([0x0A, 0x0A]) {
                            try dispatch(block.dropLast(2))
                            block.removeAll(keepingCapacity: true)
                        } else if block.suffix(4) == Data([0x0D, 0x0A, 0x0D, 0x0A]) {
                            try dispatch(block.dropLast(4))
                            block.removeAll(keepingCapacity: true)
                        }
                    }
                    try dispatch(block)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { @Sendable _ in task.cancel() }
        }
    }

    public func relativePath(for key: String, objectPrefix: String) throws -> String {
        let normalizedKey = key.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let normalizedPrefix = objectPrefix.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/"
        guard normalizedKey.hasPrefix(normalizedPrefix) else {
            throw SupadriveMobileError.invalidConfiguration("An object is outside this Space's storage prefix.")
        }
        let relative = String(normalizedKey.dropFirst(normalizedPrefix.count))
        guard !relative.isEmpty else {
            throw SupadriveMobileError.invalidConfiguration("An object has an empty storage path.")
        }
        return relative
    }

    private func encode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
    }

    private func sendVoid(_ path: String, method: String, token: String, body: [String: Any]? = nil) async throws {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
    }

    private func sendJSON<T: Decodable>(_ path: String, method: String, body: [String: Any]?, token: String) async throws -> T {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await perform(request)
    }

    private func get<T: Decodable>(_ path: String, token: String) async throws -> T {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return try await perform(request)
    }

    private func post<T: Decodable>(_ path: String, body: [String: String], token: String? = nil) async throws -> T {
        try await postAny(path, body: body, token: token)
    }

    private func postAny<T: Decodable>(_ path: String, body: [String: Any], token: String? = nil) async throws -> T {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await perform(request)
    }

    private func send<Response: Decodable, Body: Encodable>(_ path: String, method: String, body: Body, token: String) async throws -> Response {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONEncoder().encode(body)
        return try await perform(request)
    }

    private func scopedPath(credential: MobileCredential, suffix: String) -> String {
        let components = [credential.teamID, credential.workspaceID, credential.fileSpaceID]
            .map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? $0 }
        return "/v1/teams/\(components[0])/workspaces/\(components[1])/file-spaces/\(components[2])\(suffix)"
    }

    private func uploadRequest(method: String, url: URL, headers: [String: String]) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        return request
    }

    private func upload(
        method: String,
        url: URL,
        headers: [String: String],
        expectedSizeBytes: Int64,
        progress: Progress?,
        makeTask: (URLRequest, @escaping @Sendable (Data?, URLResponse?, (any Error)?) -> Void) -> URLSessionUploadTask
    ) async throws {
        try Task.checkCancellation()
        let taskBox = UploadTaskBox()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                let task = makeTask(uploadRequest(method: method, url: url, headers: headers)) { data, response, error in
                    if let error { continuation.resume(throwing: error); return }
                    do {
                        try validate(response: response ?? URLResponse(), data: data ?? Data())
                        continuation.resume()
                    } catch { continuation.resume(throwing: error) }
                }
                taskBox.task = task
                if let progress {
                    progress.totalUnitCount = expectedSizeBytes
                    progress.addChild(task.progress, withPendingUnitCount: expectedSizeBytes)
                }
                if Task.isCancelled { task.cancel() }
                task.resume()
            }
        } onCancel: {
            taskBox.task?.cancel()
        }
    }

    private func signedUploadSize(_ grant: UploadGrant, actualSizeBytes: Int64) throws -> Int64 {
        guard let value = grant.headers?.first(where: { $0.key.caseInsensitiveCompare("Content-Length") == .orderedSame })?.value else {
            return actualSizeBytes
        }
        guard let signedSizeBytes = Int64(value), signedSizeBytes >= 0, signedSizeBytes == actualSizeBytes else {
            throw SupadriveMobileError.invalidConfiguration("The upload size does not match its signed Content-Length.")
        }
        return signedSizeBytes
    }

    private func perform<T: Decodable>(_ request: URLRequest) async throws -> T {
        let (data, response) = try await session.data(for: request)
        try validate(response: response, data: data)
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw SupadriveMobileError.invalidResponse }
    }

    private static func matches(contentRange: String, offset: Int64, end: Int64) -> Bool {
        let parts = contentRange.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true)
        guard parts.count == 2, parts[0].lowercased() == "bytes" else { return false }
        let rangeParts = parts[1].split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        guard rangeParts.count == 2 else { return false }
        let bounds = rangeParts[0].split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard bounds.count == 2,
              Int64(bounds[0]) == offset,
              Int64(bounds[1]) == end else {
            return false
        }
        guard rangeParts[1] == "*" else {
            guard let total = Int64(rangeParts[1]) else { return false }
            return total > end
        }
        return true
    }

    private func validate(response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw SupadriveMobileError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 409, let conflict = try? JSONDecoder().decode(ConflictResponse.self, from: data) {
                throw SupadriveMobileError.conflict(currentRevision: conflict.currentRevision, currentVersion: conflict.currentVersion)
            }
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let message = json?["error"] as? String ?? String(data: data, encoding: .utf8) ?? ""
            let code = json?["code"] as? String
            if code == "directory_not_empty" {
                throw SupadriveMobileError.directoryNotEmpty
            }
            if code == "filename_collision" {
                throw SupadriveMobileError.filenameCollision
            }
            if code == "item_not_found" { throw SupadriveMobileError.itemNotFound }
            if code == "invalid_item_hierarchy" { throw SupadriveMobileError.invalidItemHierarchy }
            if code == "deletion_rejected" { throw SupadriveMobileError.deletionRejected }
            if code == "not_ready" { throw SupadriveMobileError.notReady }
            if code == "download_not_authorized" { throw SupadriveMobileError.http(403, message) }
            if code == "quota_exceeded" { throw SupadriveMobileError.insufficientQuota }
            throw SupadriveMobileError.http(http.statusCode, message)
        }
    }
}

private struct LoginCodeResponse: Decodable { let email: String; let expiresAt: String }
private struct SharedThumbnailResponse: Decodable { let jpeg: String? }
private struct ConflictResponse: Decodable { let currentRevision: Int64; let currentVersion: Int64? }

private final class UploadTaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var storedTask: URLSessionUploadTask?

    var task: URLSessionUploadTask? {
        get { lock.withLock { storedTask } }
        set { lock.withLock { storedTask = newValue } }
    }
}
