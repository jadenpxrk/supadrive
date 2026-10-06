import AppKit
import UniformTypeIdentifiers

extension UTType {
    static let supadriveSetup = UTType(exportedAs: "dev.supadrive.setup")
    static let supadriveWorkspace = UTType(exportedAs: "dev.supadrive.workspace")
}

struct SupadriveAccountInviteResponse: Codable {
    var user: SupadriveAccountUser
    var team: SupadriveAccountTeam
    var membership: SupadriveAccountMembership?
    var workspace: SupadriveAccountWorkspace
    var device: SupadriveAccountDevice?
    var appConfig: SupadriveAccountAppConfig
    var sessionToken: String?
    var sessionExpiresAt: String?
}

struct SupadriveAccountCreateTeamResponse: Codable {
    var team: SupadriveAccountTeam
    var workspace: SupadriveAccountWorkspace
    var membership: SupadriveAccountMembership?
    var device: SupadriveAccountDevice?
    var appConfig: SupadriveAccountAppConfig
    var sessionToken: String?
    var sessionExpiresAt: String?
}

struct SupadriveAccountLoginResponse: Codable {
    var user: SupadriveAccountUser
    var teams: [SupadriveAccountTeamAccount]
    var appConfigs: [SupadriveAccountAppConfig]
    var sessionToken: String?
    var sessionExpiresAt: String?
}

struct SupadriveAccountTeamAccount: Codable {
    var team: SupadriveAccountTeam
    var membership: SupadriveAccountMembership
    var workspace: SupadriveAccountWorkspace
    var device: SupadriveAccountDevice?
    var appConfig: SupadriveAccountAppConfig
}

struct SupadriveAccountTeamState: Codable {
    var team: SupadriveAccountTeam
    var workspaces: [SupadriveAccountWorkspace]
    var fileSpaces: [SupadriveAccountFileSpace]
    var memberships: [SupadriveAccountMembership]
    var members: [SupadriveAccountTeamMember]
    var devices: [SupadriveAccountDevice]
}

struct SupadriveAccountTeamMember: Codable {
    var membership: SupadriveAccountMembership
    var user: SupadriveAccountUser
    var devices: [SupadriveAccountDevice]
}

struct SupadriveAccountDevice: Codable {
    var id: String
    var deviceID: String
    var userID: String
    var teamID: String
    var workspaceID: String
    var createdAt: String
    var lastSeenAt: String
}

struct SupadriveAccountUser: Codable {
    var id: String
    var email: String
    var name: String?
}

struct SupadriveAccountTeam: Codable {
    var id: String
    var name: String
    var plan: String?
    var quotaBytes: Int64?
}

struct SupadriveAccountMembership: Codable {
    var id: String
    var teamID: String
    var userID: String
    var role: String
}

struct SupadriveAccountWorkspace: Codable {
    var id: String
    var teamID: String?
    var name: String
    var storage: SupadriveAccountStorageConfig?
}

struct SupadriveAccountFileSpace: Codable, Identifiable {
    var id: String
    var teamID: String
    var workspaceID: String
    var name: String
    var controlKey: String
    var priorityKey: String
    var objectPrefix: String
    var createdBy: String?
    var createdAt: String
}

struct SupadriveAccountTeamInvite: Codable {
    var id: String
    var token: String
    var teamID: String
    var workspaceID: String
    var email: String?
    var role: String
    var createdAt: String
    var acceptedBy: String?
    var acceptedAt: String?
    var revokedAt: String?
}

struct SupadriveAccountInvitesResponse: Codable {
    var invites: [SupadriveAccountTeamInvite]
}

struct SupadriveAccountStorageConfig: Codable {
    var mode: String
    var provider: String
    var bucket: String
    var region: String
    var endpointURL: String?
    var prefix: String?
}

private struct SupadriveAccountCreateUserRequest: Codable {
    var email: String
    var name: String
}

private struct SupadriveAccountLoginRequest: Codable {
    var email: String
    var deviceID: String
}

private struct SupadriveAccountRequestLoginCodeRequest: Codable {
    var email: String
}

struct SupadriveAccountRequestLoginCodeResponse: Codable {
    var email: String
    var expiresAt: String
    var devCode: String?
}

private struct SupadriveAccountVerifyLoginCodeRequest: Codable {
    var email: String
    var code: String
    var deviceID: String
}

private struct SupadriveAccountRestoreSessionRequest: Codable {
    var deviceID: String
}

private struct SupadriveAccountCreateTeamRequest: Codable {
    var ownerUserID: String
    var name: String
    var workspace: String
    var plan: String
    var quotaBytes: Int64
    var deviceID: String
    var storage: SupadriveAccountStorageConfig?
}

private struct SupadriveAccountCreateInviteRequest: Codable {
    var workspaceID: String
    var email: String
    var role: String
    var createdBy: String
}

private struct SupadriveAccountUpdateWorkspaceStorageRequest: Codable {
    var storage: SupadriveAccountStorageConfig
}

private struct SupadriveAccountCreateFileSpaceRequest: Codable {
    var name: String
    var deviceID: String
}

struct SupadriveAccountCreateFileSpaceResponse: Codable {
    var fileSpace: SupadriveAccountFileSpace
    var appConfig: SupadriveAccountAppConfig
}

struct SupadriveAccountAppConfig: Codable {
    var accountEmail: String
    var storageMode: String
    var storageProvider: String
    var tenantID: String
    var workspaceID: String
    var workspace: String
    var fileSpaceID: String?
    var fileSpace: String?
    var planName: String
    var quotaBytes: Int64
    var bucket: String
    var region: String
    var endpointURL: String?
    var prefix: String?
    var objectPrefix: String?
    var controlKey: String
    var priorityKey: String
    var deviceID: String?
}

enum SupadriveAccountBackendClient {
    static let defaultBaseURL = URL(string: "http://127.0.0.1:38283")!

    static var configuredBaseURLString: String? {
        ProcessInfo.processInfo.environment["SUPADRIVE_API_BASE_URL"]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .nilIfEmpty ??
            ProcessInfo.processInfo.environment["SUPADRIVE_ACCOUNT_SERVICE_URL"]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .nilIfEmpty ??
            packagedBaseURLString
    }

    private static var packagedBaseURLString: String? {
        (Bundle.main.object(forInfoDictionaryKey: "SupadriveAPIBaseURL") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .nilIfEmpty
    }

    static func health(baseURL: URL) async -> Bool {
        let url = baseURL.appendingPathComponent("healthz")
        do {
            let (_, response) = try await URLSession.shared.data(from: url)
            guard let http = response as? HTTPURLResponse else {
                return false
            }
            return (200..<300).contains(http.statusCode)
        } catch {
            return false
        }
    }

    static func acceptInvite(baseURL: URL, email: String, token: String, deviceID: String) async throws -> SupadriveAccountInviteResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("invites")
            .appendingPathComponent(token)
            .appendingPathComponent("accept")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder.supadrive.encode([
            "email": email,
            "deviceID": deviceID
        ])
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 1)
        }
        return try JSONDecoder().decode(SupadriveAccountInviteResponse.self, from: data)
    }

    static func createUser(baseURL: URL, email: String, name: String? = nil) async throws -> SupadriveAccountUser {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("users")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountCreateUserRequest(email: email, name: name ?? ""))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 2)
        }
        return try JSONDecoder().decode(SupadriveAccountUser.self, from: data)
    }

    static func login(baseURL: URL, email: String, deviceID: String) async throws -> SupadriveAccountLoginResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("login")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountLoginRequest(email: email, deviceID: deviceID))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 5)
        }
        return try JSONDecoder().decode(SupadriveAccountLoginResponse.self, from: data)
    }

    static func requestLoginCode(baseURL: URL, email: String) async throws -> SupadriveAccountRequestLoginCodeResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("login")
            .appendingPathComponent("code")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountRequestLoginCodeRequest(email: email))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 9)
        }
        return try JSONDecoder().decode(SupadriveAccountRequestLoginCodeResponse.self, from: data)
    }

    static func verifyLoginCode(baseURL: URL, email: String, code: String, deviceID: String) async throws -> SupadriveAccountLoginResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("login")
            .appendingPathComponent("verify")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountVerifyLoginCodeRequest(
            email: email,
            code: code,
            deviceID: deviceID
        ))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 10)
        }
        return try JSONDecoder().decode(SupadriveAccountLoginResponse.self, from: data)
    }

    static func restoreSession(baseURL: URL, deviceID: String, sessionToken: String) async throws -> SupadriveAccountLoginResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("session")
            .appendingPathComponent("restore")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        applySession(sessionToken, to: &request)
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountRestoreSessionRequest(deviceID: deviceID))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 11)
        }
        return try JSONDecoder().decode(SupadriveAccountLoginResponse.self, from: data)
    }

    static func createTeam(baseURL: URL, ownerUserID: String, teamName: String, workspaceName: String, deviceID: String, storage: SupadriveAccountStorageConfig?) async throws -> SupadriveAccountCreateTeamResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("teams")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountCreateTeamRequest(
            ownerUserID: ownerUserID,
            name: teamName,
            workspace: workspaceName,
            plan: "Supadrive Starter",
            quotaBytes: 100_000_000_000,
            deviceID: deviceID,
            storage: storage
        ))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 3)
        }
        return try JSONDecoder().decode(SupadriveAccountCreateTeamResponse.self, from: data)
    }

    private static func applySession(_ token: String?, to request: inout URLRequest) {
        guard let token, !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return
        }
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }

    static func createInvite(baseURL: URL, teamID: String, workspaceID: String, email: String, createdBy: String? = nil, sessionToken: String? = nil) async throws -> SupadriveAccountTeamInvite {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("teams")
            .appendingPathComponent(teamID)
            .appendingPathComponent("invites")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        applySession(sessionToken, to: &request)
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountCreateInviteRequest(
            workspaceID: workspaceID,
            email: email,
            role: "member",
            createdBy: createdBy ?? ""
        ))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 4)
        }
        return try JSONDecoder().decode(SupadriveAccountTeamInvite.self, from: data)
    }

    static func listInvites(baseURL: URL, teamID: String, sessionToken: String? = nil) async throws -> [SupadriveAccountTeamInvite] {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("teams")
            .appendingPathComponent(teamID)
            .appendingPathComponent("invites")
        var request = URLRequest(url: url)
        applySession(sessionToken, to: &request)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 6)
        }
        return try JSONDecoder().decode(SupadriveAccountInvitesResponse.self, from: data).invites
    }

    static func teamState(baseURL: URL, teamID: String, sessionToken: String? = nil) async throws -> SupadriveAccountTeamState {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("teams")
            .appendingPathComponent(teamID)
        var request = URLRequest(url: url)
        applySession(sessionToken, to: &request)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 8)
        }
        return try JSONDecoder().decode(SupadriveAccountTeamState.self, from: data)
    }

    static func updateWorkspaceStorage(baseURL: URL, teamID: String, workspaceID: String, storage: SupadriveAccountStorageConfig, sessionToken: String? = nil) async throws -> SupadriveAccountWorkspace {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("teams")
            .appendingPathComponent(teamID)
            .appendingPathComponent("workspaces")
            .appendingPathComponent(workspaceID)
            .appendingPathComponent("storage")
        var request = URLRequest(url: url)
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        applySession(sessionToken, to: &request)
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountUpdateWorkspaceStorageRequest(storage: storage))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 12)
        }
        return try JSONDecoder().decode(SupadriveAccountWorkspace.self, from: data)
    }

    static func createFileSpace(baseURL: URL, teamID: String, workspaceID: String, name: String, deviceID: String, sessionToken: String? = nil) async throws -> SupadriveAccountCreateFileSpaceResponse {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("teams")
            .appendingPathComponent(teamID)
            .appendingPathComponent("workspaces")
            .appendingPathComponent(workspaceID)
            .appendingPathComponent("file-spaces")
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        applySession(sessionToken, to: &request)
        request.httpBody = try JSONEncoder.supadrive.encode(SupadriveAccountCreateFileSpaceRequest(
            name: name,
            deviceID: deviceID
        ))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 13)
        }
        return try JSONDecoder().decode(SupadriveAccountCreateFileSpaceResponse.self, from: data)
    }

    static func revokeInvite(baseURL: URL, token: String, sessionToken: String? = nil) async throws -> SupadriveAccountTeamInvite {
        let url = baseURL
            .appendingPathComponent("v1")
            .appendingPathComponent("invites")
            .appendingPathComponent(token)
        var request = URLRequest(url: url)
        request.httpMethod = "DELETE"
        applySession(sessionToken, to: &request)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            throw NSError(domain: "SupadriveAccountBackend", code: 7)
        }
        return try JSONDecoder().decode(SupadriveAccountTeamInvite.self, from: data)
    }
}


extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}

extension JSONEncoder {
    static var supadrive: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }
}

@MainActor
enum SupadriveAccountBackendRuntime {
    private static var process: Process?

    static func ensureStarted(config: SupadriveAppConfig) async throws {
        if await SupadriveAccountBackendClient.health(baseURL: config.accountServiceBaseURL) {
            return
        }
        guard config.usesLocalAccountBackend else {
            throw SupadriveRuntime.RuntimeError(output: "Supadrive account service is unavailable.")
        }
        if let process, process.isRunning {
            try await waitForHealth(baseURL: config.accountServiceBaseURL)
            return
        }
        let executable = config.accountBackendPathValue
        guard FileManager.default.isExecutableFile(atPath: executable) else {
            throw SupadriveRuntime.RuntimeError(output: "Supadrive account service is missing from this app.")
        }
        try FileManager.default.createDirectory(at: SupadriveAppConfig.defaultSupportURL, withIntermediateDirectories: true)
        let logURL = SupadriveAppConfig.defaultSupportURL.appendingPathComponent("AccountBackend.log")
        let stdout = try FileHandle(forWritingTo: ensureLogFile(logURL))
        try stdout.seekToEnd()

        let launched = Process()
        launched.executableURL = URL(fileURLWithPath: executable)
        launched.arguments = config.accountBackendArguments
        launched.environment = config.accountBackendEnvironment()
        launched.standardOutput = stdout
        launched.standardError = stdout
        try launched.run()
        process = launched
        SupadriveAppLog.append("account backend started pid=\(launched.processIdentifier) path=\(executable)")
        try await waitForHealth(baseURL: config.accountServiceBaseURL)
    }

    static func stop() {
        guard let process, process.isRunning else {
            Self.process = nil
            return
        }
        process.terminate()
        Self.process = nil
        SupadriveAppLog.append("account backend stopped")
    }

    private static func waitForHealth(baseURL: URL) async throws {
        for _ in 0..<20 {
            if await SupadriveAccountBackendClient.health(baseURL: baseURL) {
                return
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw SupadriveRuntime.RuntimeError(output: "Supadrive account service did not start.")
    }

    private static func ensureLogFile(_ url: URL) throws -> URL {
        if !FileManager.default.fileExists(atPath: url.path) {
            FileManager.default.createFile(atPath: url.path, contents: nil)
        }
        return url
    }
}
