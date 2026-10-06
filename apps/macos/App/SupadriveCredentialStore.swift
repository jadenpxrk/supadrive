import AppKit
import Security

struct SupadriveStoredCredentials: Codable {
    var accessKeyID: String?
    var secretAccessKey: String?
    var sessionToken: String?
}

struct SupadriveStorageSetupPasteValues {
    var storageMode: SupadriveAppConfig.StorageMode?
    var accountEmail: String?
    var planName: String?
    var quotaBytes: Int64?
    var bucket: String?
    var region: String?
    var endpointURL: String?
    var prefix: String?
    var controlKey: String?
    var priorityKey: String?
    var workspace: String?
    var tenantID: String?
    var workspaceID: String?
    var storageProvider: SupadriveAppConfig.StorageProvider?
    var profile: String?
    var credentials: SupadriveStoredCredentials?

    var hasStorageFields: Bool {
        [
            bucket,
            region,
            endpointURL,
            prefix,
            controlKey,
            priorityKey,
            workspace,
            tenantID,
            workspaceID,
            accountEmail,
            planName,
            profile
        ].contains { ($0 ?? "").isEmpty == false } || storageMode != nil || storageProvider != nil || quotaBytes != nil || credentials != nil
    }
}

struct SupadriveStorageSetupApplyResult {
    var config: SupadriveAppConfig
    var summary: String

    func controllerImportMessage(savedConfig: SupadriveAppConfig) -> String {
        let next = nextStep(config: savedConfig, saved: true)
        return "Imported \(savedConfig.workspace) / \(savedConfig.planNameValue). \(next)"
    }

    func preferencesImportMessage() -> String {
        let next = nextStep(config: config, saved: false)
        return "Imported \(config.workspace) / \(config.planNameValue). \(next)"
    }

    private func nextStep(config: SupadriveAppConfig, saved: Bool) -> String {
        if !config.objectStorageConfigured {
            return config.selectedStorageMode == .supadriveHosted ?
                "The setup is missing workspace details." :
                "Add storage details before connecting the folder."
        }
        if !config.credentialReady {
            return config.selectedStorageMode == .supadriveHosted ?
                "Add Supadrive team access before connecting the folder." :
                "Add account access before connecting the folder."
        }
        let credentialText: String
        switch config.selectedCredentialMode {
        case .accessKeys:
            credentialText = saved ? "Account access is saved in Keychain." : "Connecting Supadrive will save account access in Keychain."
        case .localProfile:
            credentialText = "Using access source \(config.profileValue)."
        case .defaultChain:
            credentialText = "Using automatic account access."
        }
        return "\(credentialText) Refresh the file list next; Supadrive search does not open files."
    }
}

extension SupadriveAppConfig {
    func applying(storageSetup setup: SupadriveStorageSetupPasteValues) -> SupadriveStorageSetupApplyResult {
        var copy = self
        var applied: [String] = []
        let previousStorageSignature = storageSignature
        let looksLikeSupadriveStorage = [
            setup.accountEmail,
            setup.planName
        ].contains { ($0 ?? "").isEmpty == false } || setup.quotaBytes != nil
        let incomingStorageMode = setup.storageMode ?? (looksLikeSupadriveStorage ? StorageMode.supadriveHosted : StorageMode.bringYourOwn)
        copy.storageMode = incomingStorageMode.rawValue
        if setup.storageMode != nil || looksLikeSupadriveStorage {
            applied.append(incomingStorageMode == .supadriveHosted ? "Supadrive Storage plan" : "storage mode")
        }
        if let accountEmail = setup.accountEmail {
            copy.accountEmail = accountEmail
            applied.append("account")
        }
        if let planName = setup.planName {
            copy.planName = planName
            applied.append("plan")
        }
        if let quotaBytes = setup.quotaBytes, quotaBytes > 0 {
            copy.quotaBytes = quotaBytes
            applied.append("quota")
        }
        if let provider = setup.storageProvider {
            copy.storageProvider = provider.rawValue
            applied.append("provider")
        }
        if let bucket = setup.bucket {
            copy.bucket = bucket
            applied.append("bucket")
        }
        if let region = setup.region {
            copy.region = region
            applied.append("region")
        }
        if let endpointURL = setup.endpointURL {
            copy.endpointURL = endpointURL
            applied.append("endpoint")
        }
        if let prefix = setup.prefix {
            copy.prefix = prefix
            applied.append("prefix")
        }
        if let controlKey = setup.controlKey {
            copy.controlKey = controlKey
            applied.append("workspace updates")
        }
        if let priorityKey = setup.priorityKey {
            copy.priorityKey = priorityKey
            applied.append("file request updates")
        }
        if let workspace = setup.workspace {
            copy.workspace = workspace
            applied.append("workspace")
        }
        if let tenantID = setup.tenantID {
            copy.tenantID = tenantID
            applied.append("tenant")
        }
        if let workspaceID = setup.workspaceID {
            copy.workspaceID = workspaceID
            applied.append("workspace ID")
        }
        if let credentials = setup.credentials,
           let accessKeyID = credentials.accessKeyID,
           let secretAccessKey = credentials.secretAccessKey {
            copy.credentialMode = CredentialMode.accessKeys.rawValue
            copy.profile = nil
            copy.accessKeyID = accessKeyID
            copy.secretAccessKey = secretAccessKey
            copy.sessionToken = credentials.sessionToken
            applied.append(credentials.sessionToken == nil ? "credentials" : "session credentials")
        } else if let profile = setup.profile {
            copy.credentialMode = CredentialMode.localProfile.rawValue
            copy.profile = profile
            copy.accessKeyID = nil
            copy.secretAccessKey = nil
            copy.sessionToken = nil
            applied.append("credential source")
        } else {
            copy.credentialMode = CredentialMode.accessKeys.rawValue
            copy.profile = nil
            copy.accessKeyID = nil
            copy.secretAccessKey = nil
            copy.sessionToken = nil
            if copy.storageSignature != previousStorageSignature {
                copy.deviceID = SupadriveAppConfig.generatedDeviceID()
                copy.namespacePath = SupadriveAppConfig.defaultSupportURL.appendingPathComponent("Namespace.local.json").path
                copy.validationNamespacePath = nil
                applied.append("this Mac setup")
            }
        }
        copy.lastValidationAt = nil
        copy.lastValidationSummary = nil
        copy.lastValidationStorageSignature = nil
        let summary = applied.isEmpty ? "storage setup" : applied.joined(separator: ", ")
        return SupadriveStorageSetupApplyResult(config: copy, summary: summary)
    }
}

enum SupadriveAccessKeyPasteParser {
    static func parse(_ text: String) throws -> SupadriveStoredCredentials {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var values: [String: String] = [:]
        if let data = trimmed.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) {
            collectJSONValues(json, into: &values)
        }
        collectLineValues(trimmed, into: &values)

        let accessKeyID = firstValue(in: values, keys: [
            "awsaccesskeyid",
            "accesskeyid",
            "accesskey"
        ])
        let secretAccessKey = firstValue(in: values, keys: [
            "awssecretaccesskey",
            "secretaccesskey",
            "secretkey"
        ])
        let sessionToken = firstValue(in: values, keys: [
            "awssessiontoken",
            "sessiontoken",
            "token"
        ])

        guard let accessKeyID, let secretAccessKey else {
            throw SupadriveRuntime.RuntimeError(output: "Expected access key ID and secret access key.")
        }
        return SupadriveStoredCredentials(
            accessKeyID: accessKeyID,
            secretAccessKey: secretAccessKey,
            sessionToken: sessionToken
        )
    }

    fileprivate static func collectJSONValues(_ value: Any, into values: inout [String: String]) {
        if let object = value as? [String: Any] {
            for (key, child) in object {
                if let stringValue = child as? String {
                    let normalized = normalizeKey(key)
                    let trimmed = cleanValue(stringValue)
                    if !trimmed.isEmpty {
                        values[normalized] = trimmed
                    }
                } else if let boolValue = child as? Bool {
                    values[normalizeKey(key)] = boolValue ? "true" : "false"
                } else if let numberValue = child as? NSNumber {
                    values[normalizeKey(key)] = numberValue.stringValue
                } else {
                    collectJSONValues(child, into: &values)
                }
            }
        } else if let array = value as? [Any] {
            for child in array {
                collectJSONValues(child, into: &values)
            }
        }
    }

    fileprivate static func collectLineValues(_ text: String, into values: inout [String: String]) {
        for rawLine in text.components(separatedBy: .newlines) {
            var line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty, !line.hasPrefix("#"), !line.hasPrefix("[") else {
                continue
            }
            if line.hasPrefix("export ") {
                line = String(line.dropFirst("export ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            guard let separator = line.firstIndex(of: "=") else {
                continue
            }
            let key = normalizeKey(String(line[..<separator]))
            let value = cleanValue(String(line[line.index(after: separator)...]))
            if !key.isEmpty, !value.isEmpty {
                values[key] = value
            }
        }
    }

    fileprivate static func firstValue(in values: [String: String], keys: [String]) -> String? {
        for key in keys {
            if let value = values[key], !value.isEmpty {
                return value
            }
        }
        return nil
    }

    fileprivate static func normalizeKey(_ key: String) -> String {
        key
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .filter { $0.isLetter || $0.isNumber }
    }

    fileprivate static func cleanValue(_ value: String) -> String {
        var trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if let comment = trimmed.firstIndex(of: "#") {
            trimmed = String(trimmed[..<comment]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if trimmed.count >= 2 {
            let first = trimmed.first
            let last = trimmed.last
            if (first == "\"" && last == "\"") || (first == "'" && last == "'") {
                trimmed.removeFirst()
                trimmed.removeLast()
            }
        }
        return trimmed.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

enum SupadriveStorageSetupPasteParser {
    static func parse(_ text: String) throws -> SupadriveStorageSetupPasteValues {
        let decodedText = try SupadriveSetupCodeCodec.decodeIfNeeded(text)
        let trimmed = decodedText.trimmingCharacters(in: .whitespacesAndNewlines)
        var values: [String: String] = [:]
        if let data = trimmed.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) {
            SupadriveAccessKeyPasteParser.collectJSONValues(json, into: &values)
        }
        SupadriveAccessKeyPasteParser.collectLineValues(trimmed, into: &values)

        let endpointURL = first(keys: [
            "endpointurl",
            "endpoint",
            "awsendpointurl",
            "s3endpoint",
            "s3endpointurl",
            "objectstorageurl",
            "coveendpointurl"
        ], values: values)
        let providerText = first(keys: [
            "storageprovider",
            "provider",
            "objectstorage",
            "objectstorageprovider"
        ], values: values)
        let storageModeText = first(keys: [
            "storagemode",
            "storageplan",
            "covestoragemode",
            "covestorage",
            "planmode",
            "setuptype",
            "type",
            "kind"
        ], values: values)
        let parsed = SupadriveStorageSetupPasteValues(
            storageMode: inferStorageMode(storageModeText: storageModeText),
            accountEmail: first(keys: [
                "accountemail",
                "email",
                "useremail",
                "coveaccountemail"
            ], values: values),
            planName: first(keys: [
                "plan",
                "planname",
                "coveplan",
                "coveplanname"
            ], values: values),
            quotaBytes: parseQuota(first(keys: [
                "quota",
                "quotabytes",
                "storagequota",
                "covequota",
                "covequotabytes"
            ], values: values)),
            bucket: first(keys: [
                "bucket",
                "s3bucket",
                "awsbucket",
                "covebucket",
                "container"
            ], values: values),
            region: first(keys: [
                "region",
                "awsregion",
                "awsdefaultregion",
                "s3region",
                "coveregion"
            ], values: values),
            endpointURL: endpointURL,
            prefix: first(keys: [
                "prefix",
                "root",
                "rootprefix",
                "s3prefix",
                "coveprefix"
            ], values: values),
            controlKey: first(keys: [
                "controlkey",
                "namespacekey",
                "controlobjectkey",
                "covecontrolkey",
                "covenamespacekey"
            ], values: values),
            priorityKey: first(keys: [
                "prioritykey",
                "priorityobjectkey",
                "coveprioritykey"
            ], values: values),
            workspace: first(keys: [
                "workspace",
                "workspacename",
                "coveworkspace"
            ], values: values),
            tenantID: first(keys: [
                "tenantid",
                "accountid",
                "covetenantid"
            ], values: values),
            workspaceID: first(keys: [
                "workspaceid",
                "coveworkspaceid"
            ], values: values),
            storageProvider: inferProvider(providerText: providerText, endpointURL: endpointURL),
            profile: first(keys: [
                "profile",
                "awsprofile",
                "awsdefaultprofile"
            ], values: values),
            credentials: try? SupadriveAccessKeyPasteParser.parse(trimmed)
        )
        guard parsed.hasStorageFields else {
            throw SupadriveRuntime.RuntimeError(output: "Expected bucket/region, endpoint, profile, credentials, or workspace fields.")
        }
        return parsed
    }

    private static func first(keys: [String], values: [String: String]) -> String? {
        SupadriveAccessKeyPasteParser.firstValue(in: values, keys: keys)
    }

    private static func inferStorageMode(storageModeText: String?) -> SupadriveAppConfig.StorageMode? {
        guard let text = storageModeText?.lowercased() else {
            return nil
        }
        if text.contains("supadrive") || text.contains("hosted") || text.contains("managed") || text == "true" || text == "1" {
            return .supadriveHosted
        }
        if text.contains("bring") || text.contains("own") || text.contains("byo") || text.contains("s3") {
            return .bringYourOwn
        }
        return SupadriveAppConfig.StorageMode(rawValue: text)
    }

    private static func inferProvider(providerText: String?, endpointURL: String?) -> SupadriveAppConfig.StorageProvider? {
        let combined = [providerText, endpointURL]
            .compactMap { $0?.lowercased() }
            .joined(separator: " ")
        if combined.contains("cloudflare") || combined.contains("r2") {
            return .cloudflareR2
        }
        if combined.contains("backblaze") || combined.contains("b2") {
            return .backblazeB2
        }
        if combined.contains("custom") || combined.contains("minio") {
            return .customS3
        }
        if combined.contains("amazon") || combined.contains("aws") || combined.contains("s3") {
            return .amazonS3
        }
        if endpointURL?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false {
            return .customS3
        }
        return nil
    }

    private static func parseQuota(_ value: String?) -> Int64? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
            return nil
        }
        let lower = value.lowercased().replacingOccurrences(of: " ", with: "")
        if let exact = Int64(lower) {
            return exact
        }
        let units: [(String, Int64)] = [
            ("tb", 1_000_000_000_000),
            ("gb", 1_000_000_000),
            ("mb", 1_000_000)
        ]
        for (suffix, multiplier) in units where lower.hasSuffix(suffix) {
            let number = lower.dropLast(suffix.count)
            if let double = Double(number) {
                return Int64(double * Double(multiplier))
            }
        }
        return nil
    }
}

enum SupadriveCredentialStore {
    static let service = "com.supadrive.object-storage"

    static func save(config: SupadriveAppConfig) throws {
        if !config.accessKeyIDValue.isEmpty {
            try set(config.accessKeyIDValue, account: account(deviceID: config.deviceID, field: "accessKeyID"))
        }
        if !config.secretAccessKeyValue.isEmpty {
            try set(config.secretAccessKeyValue, account: account(deviceID: config.deviceID, field: "secretAccessKey"))
        }
        if !config.sessionTokenValue.isEmpty {
            try set(config.sessionTokenValue, account: account(deviceID: config.deviceID, field: "sessionToken"))
        }
    }

    static func credentials(deviceID: String) -> SupadriveStoredCredentials {
        SupadriveStoredCredentials(
            accessKeyID: get(account: account(deviceID: deviceID, field: "accessKeyID")),
            secretAccessKey: get(account: account(deviceID: deviceID, field: "secretAccessKey")),
            sessionToken: get(account: account(deviceID: deviceID, field: "sessionToken"))
        )
    }

    static func hasAccessKeyPair(deviceID: String) -> Bool {
        let stored = credentials(deviceID: deviceID)
        return stored.accessKeyID != nil && stored.secretAccessKey != nil
    }

    static func delete(deviceID: String) throws {
        for field in ["accessKeyID", "secretAccessKey", "sessionToken"] {
            try delete(account: account(deviceID: deviceID, field: field))
        }
    }

    static func account(deviceID: String, field: String) -> String {
        "\(deviceID).\(field)"
    }

    private static func set(_ value: String, account: String) throws {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let update: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecSuccess {
            return
        }
        if status != errSecItemNotFound {
            throw KeychainError(status: status)
        }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(add as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw KeychainError(status: addStatus)
        }
    }

    private static func delete(account: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(status: status)
        }
    }

    private static func get(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let value = String(data: data, encoding: .utf8),
              !value.isEmpty else {
            return nil
        }
        return value
    }

    struct KeychainError: LocalizedError {
        let status: OSStatus
        var errorDescription: String? {
            "Keychain operation failed with status \(status)"
        }
    }
}

enum SupadriveAccountSessionStore {
    static let service = "com.supadrive.account-session"

    static func save(token: String, expiresAt: String, deviceID: String) throws {
        try set(token, account: account(deviceID: deviceID, field: "sessionToken"))
        try set(expiresAt, account: account(deviceID: deviceID, field: "sessionExpiresAt"))
    }

    static func token(deviceID: String) -> String? {
        get(account: account(deviceID: deviceID, field: "sessionToken"))
    }

    static func delete(deviceID: String) throws {
        for field in ["sessionToken", "sessionExpiresAt"] {
            try delete(account: account(deviceID: deviceID, field: field))
        }
    }

    private static func account(deviceID: String, field: String) -> String {
        "\(deviceID).\(field)"
    }

    private static func set(_ value: String, account: String) throws {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let update: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecSuccess {
            return
        }
        if status != errSecItemNotFound {
            throw SupadriveCredentialStore.KeychainError(status: status)
        }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(add as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw SupadriveCredentialStore.KeychainError(status: addStatus)
        }
    }

    private static func delete(account: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw SupadriveCredentialStore.KeychainError(status: status)
        }
    }

    private static func get(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let value = String(data: data, encoding: .utf8),
              !value.isEmpty else {
            return nil
        }
        return value
    }
}
