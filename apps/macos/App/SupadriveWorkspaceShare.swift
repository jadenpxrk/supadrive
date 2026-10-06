import AppKit
import Foundation

struct SupadriveWorkspaceShareFile: Codable {
    var setupType: String?
    var schemaVersion: Int
    var exportedAt: String
    var accountEmail: String?
    var storageMode: String
    var storageProvider: String?
    var tenantID: String
    var workspaceID: String
    var workspace: String
    var planName: String
    var quotaBytes: Int64
    var bucket: String
    var region: String
    var endpointURL: String?
    var prefix: String?
    var controlKey: String
    var priorityKey: String

    init(config: SupadriveAppConfig) {
        let normalized = config.normalizedForSave()
        setupType = "supadrive-setup"
        schemaVersion = 1
        exportedAt = ISO8601DateFormatter().string(from: Date())
        accountEmail = normalized.accountEmail
        storageMode = normalized.storageModeValue
        storageProvider = normalized.storageProviderValue
        tenantID = normalized.tenantIDValue
        workspaceID = normalized.workspaceIDValue
        workspace = normalized.workspace
        planName = normalized.planNameValue
        quotaBytes = normalized.quotaBytesValue
        bucket = normalized.bucket
        region = normalized.region
        endpointURL = normalized.endpointURL
        prefix = normalized.prefix
        controlKey = normalized.controlKey
        priorityKey = normalized.priorityKey
    }

    var defaultFilename: String {
        "Supadrive-\(SupadriveAppConfig.slugify(workspace)).supadrive-setup"
    }

    func applying(to config: SupadriveAppConfig) -> SupadriveAppConfig {
        var copy = config
        copy.accountEmail = accountEmail
        copy.storageMode = storageMode
        copy.storageProvider = storageProvider ?? copy.storageProviderValue
        copy.tenantID = tenantID
        copy.workspaceID = workspaceID
        copy.workspace = workspace
        copy.planName = planName
        copy.quotaBytes = quotaBytes
        copy.bucket = bucket
        copy.region = region
        copy.endpointURL = endpointURL
        copy.prefix = prefix
        copy.controlKey = controlKey
        copy.priorityKey = priorityKey
        copy.deviceID = SupadriveAppConfig.generatedDeviceID()
        copy.credentialMode = SupadriveAppConfig.CredentialMode.accessKeys.rawValue
        copy.profile = nil
        copy.accessKeyID = nil
        copy.secretAccessKey = nil
        copy.sessionToken = nil
        copy.namespacePath = SupadriveAppConfig.defaultSupportURL.appendingPathComponent("Namespace.local.json").path
        copy.validationNamespacePath = nil
        copy.lastValidationAt = nil
        copy.lastValidationSummary = nil
        copy.lastValidationStorageSignature = nil
        copy.launchAction = nil
        copy.openSpotlightOnLaunch = false
        copy.openSetupOnLaunch = false
        copy.openHomeOnLaunch = config.openHomeOnLaunchValue
        copy.openFirstSpotlightResultOnLaunch = false
        copy.validateConfigOnLaunch = false
        copy.openAtLogin = config.openAtLoginValue
        copy.startSupadriveOnLaunch = true
        return copy
    }

    func write(to url: URL) throws {
        let data = try JSONEncoder.supadrive.encode(self)
        try data.write(to: url, options: [.atomic])
    }

    func encodedString() throws -> String {
        let data = try JSONEncoder.supadrive.encode(self)
        guard let string = String(data: data, encoding: .utf8) else {
            throw SupadriveRuntime.RuntimeError(output: "Could not create workspace invite.")
        }
        return string
    }

    static func read(from url: URL) throws -> SupadriveWorkspaceShareFile {
        let data = try Data(contentsOf: url)
	        if isPortableSetupPayload(data: data) {
	            throw SupadriveRuntime.RuntimeError(output: "This team invite is for another Mac, not this workspace.")
	        }
        return try JSONDecoder().decode(SupadriveWorkspaceShareFile.self, from: data)
    }

    static func read(from string: String) throws -> SupadriveWorkspaceShareFile {
        let normalized = try SupadriveSetupCodeCodec.decodeIfNeeded(string)
        guard let data = normalized.data(using: .utf8) else {
            throw SupadriveRuntime.RuntimeError(output: "Clipboard did not contain a valid workspace invite.")
        }
	        if isPortableSetupPayload(data: data) {
	            throw SupadriveRuntime.RuntimeError(output: "This team invite is for another Mac, not this workspace.")
	        }
        return try JSONDecoder().decode(SupadriveWorkspaceShareFile.self, from: data)
    }

    private static func isPortableSetupPayload(data: Data) -> Bool {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return false
        }
        if object["credentials"] != nil || object["containsCredentials"] != nil {
            return true
        }
        if let setupType = object["setupType"] as? String,
           setupType.localizedCaseInsensitiveContains("portable") {
            return true
        }
        if let schemaVersion = object["schemaVersion"] as? Int,
           schemaVersion >= 2,
           object["bucket"] != nil,
           object["controlKey"] != nil {
            return true
        }
        return false
    }
}

enum SupadriveSetupCodeCodec {
    static let prefix = "SUPADRIVE-SETUP-1:"

    static func encode(_ text: String) -> String {
        let base64 = Data(text.utf8)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return prefix + base64
    }

    static func decodeIfNeeded(_ text: String) throws -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let setupPayload = setupPayload(from: trimmed) {
            return try decodeIfNeeded(setupPayload)
        }
        let compact = trimmed.filter { !$0.isWhitespace }
        guard compact.uppercased().hasPrefix(prefix) else {
            return text
        }
        let encoded = String(compact.dropFirst(prefix.count))
        var padded = encoded
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = padded.count % 4
        if remainder != 0 {
            padded += String(repeating: "=", count: 4 - remainder)
        }
        guard let data = Data(base64Encoded: padded),
              let decoded = String(data: data, encoding: .utf8) else {
            throw SupadriveRuntime.RuntimeError(output: "Supadrive team invite is not valid.")
        }
        return decoded
    }

    private static func setupPayload(from text: String) -> String? {
        guard let components = URLComponents(string: text),
              components.scheme?.lowercased() == "supadrive" else {
            return nil
        }
        let host = components.host?.lowercased() ?? ""
        let path = components.path.lowercased()
        guard host == "setup" || host == "join" || path.contains("setup") || path.contains("join") else {
            return nil
        }
        let queryItems = components.queryItems ?? []
        for name in ["code", "setup", "payload", "text"] {
            if let value = queryItems.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty {
                return value
            }
        }
        return components.fragment?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
    }
}

extension SupadriveAppConfig {
    func workspaceInviteText() throws -> String {
        try SupadriveWorkspaceShareFile(config: self).encodedString()
    }

    func portableSetupCode(includeCredentials: Bool) throws -> String {
        try SupadriveSetupCodeCodec.encode(portableSetupText(includeCredentials: includeCredentials))
    }

    func portableSetupLink(includeCredentials: Bool) throws -> String {
        let code = try portableSetupCode(includeCredentials: includeCredentials)
        var components = URLComponents()
        components.scheme = "supadrive"
        components.host = "setup"
        components.queryItems = [
            URLQueryItem(name: "code", value: code)
        ]
        guard let link = components.string else {
            throw SupadriveRuntime.RuntimeError(output: "Could not encode Supadrive invite link.")
        }
        return link
    }

    func portableSetupText(includeCredentials: Bool) throws -> String {
        let config = normalizedForSave()
        let credentials = exportableCredentials
        if includeCredentials,
           credentials.accessKeyID == nil || credentials.secretAccessKey == nil {
            throw SupadriveRuntime.RuntimeError(output: "No exportable Keychain or pasted credentials are available for this Mac.")
        }
        let setup = SupadrivePortableSetupFile(
            config: config,
            credentials: includeCredentials ? credentials : nil,
            includesCredentials: includeCredentials
        )
        let data = try JSONEncoder.supadrive.encode(setup)
        guard let text = String(data: data, encoding: .utf8) else {
            throw SupadriveRuntime.RuntimeError(output: "Could not encode Supadrive invite.")
        }
        return text
    }
}

struct SupadrivePortableSetupFile: Codable {
    var setupType: String
    var schemaVersion: Int
    var exportedAt: String
    var containsCredentials: Bool
    var importNote: String
    var storageMode: String
    var accountEmail: String?
    var planName: String
    var quotaBytes: Int64
    var workspace: String
    var tenantID: String
    var workspaceID: String
    var storageProvider: String
    var bucket: String
    var region: String
    var endpointURL: String?
    var prefix: String?
    var controlKey: String
    var priorityKey: String
    var credentials: SupadriveStoredCredentials?

    init(config: SupadriveAppConfig, credentials: SupadriveStoredCredentials?, includesCredentials: Bool) {
        setupType = "supadrive-setup"
        schemaVersion = 2
        exportedAt = ISO8601DateFormatter().string(from: Date())
        containsCredentials = includesCredentials
        importNote = includesCredentials ?
            "Contains scoped account access. Import with Supadrive on the other Mac, then delete this file." :
            "Does not contain credentials. Import with Supadrive, then add credentials on that Mac."
        storageMode = config.selectedStorageMode.rawValue
        accountEmail = config.accountEmailValue.nilIfEmpty
        planName = config.planNameValue
        quotaBytes = config.quotaBytesValue
        workspace = config.workspace
        tenantID = config.tenantIDValue
        workspaceID = config.workspaceIDValue
        storageProvider = config.storageProviderValue
        bucket = config.bucket
        region = config.region
        endpointURL = config.endpointURLValue.nilIfEmpty
        prefix = config.prefixValue.nilIfEmpty
        controlKey = config.controlKey
        priorityKey = config.priorityKey
        self.credentials = credentials
    }
}

