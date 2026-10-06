import AppKit
import Foundation

extension SupadriveAppConfig {
    static func mountURL(forDisplayName displayName: String) -> URL {
        volumesRootURL.appendingPathComponent(sanitizeMountComponent(displayName), isDirectory: true)
    }

    static var defaultMountPath: String {
        mountURL(forDisplayName: "Supadrive").path
    }

    static func sanitizeMountComponent(_ value: String) -> String {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return "Supadrive"
        }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " .-_"))
        let mapped = String(trimmed.unicodeScalars.map { scalar -> Character in
            allowed.contains(scalar) ? Character(scalar) : "-"
        })
        let cleaned = mapped.trimmingCharacters(in: CharacterSet(charactersIn: " .-_"))
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return "Supadrive"
        }
        return cleaned
    }

    var productMountURL: URL {
        Self.mountURL(forDisplayName: volumeDisplayName)
    }

    var productMountPath: String {
        productMountURL.path
    }

    static var bundledHelpersURL: URL {
        Bundle.main.bundleURL
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("Helpers", isDirectory: true)
    }

    static var bundledFilesystemServicePath: String {
        bundledHelpersURL
            .appendingPathComponent("SupadriveFilesystemHelper.app", isDirectory: true)
            .appendingPathComponent("Contents", isDirectory: true)
            .appendingPathComponent("MacOS", isDirectory: true)
            .appendingPathComponent("SupadriveFolder")
            .path
    }

    static func bundledHelperPath(_ name: String) -> String {
        if name == "SupadriveFolder" {
            return bundledFilesystemServicePath
        }
        return bundledHelpersURL.appendingPathComponent(name).path
    }

    static func load() -> SupadriveAppConfig {
        if let explicitPath = ProcessInfo.processInfo.environment["SUPADRIVE_APP_CONFIG"] {
            let url = URL(fileURLWithPath: explicitPath)
            if let decoded = loadConfig(from: url) {
                return decoded.resolvedForCurrentBundle()
            }
        } else {
            if let decoded = loadConfig(from: defaultConfigURL) {
                return decoded.resolvedForCurrentBundle()
            }
        }
        let support = defaultSupportURL
        let tenantID = Self.generatedTenantID()
        let workspaceID = Self.generatedWorkspaceID()
        let defaultControlKey = "_supadrive/control/tenants/\(Self.slugify(tenantID))/workspaces/\(Self.slugify(workspaceID))/namespace.json"
        let defaultPriorityKey = "_supadrive/control/tenants/\(Self.slugify(tenantID))/workspaces/\(Self.slugify(workspaceID))/priority.json"
        let accountServiceURL =
            SupadriveAccountBackendClient.configuredBaseURLString ??
            SupadriveAccountBackendClient.defaultBaseURL.absoluteString

        return SupadriveAppConfig(
            accountEmail: nil,
            storageMode: StorageMode.supadriveHosted.rawValue,
            storageProvider: StorageProvider.amazonS3.rawValue,
            tenantID: tenantID,
            workspaceID: workspaceID,
            fileSpaceID: nil,
            fileSpace: nil,
            planName: "Supadrive Starter",
            quotaBytes: 100 * 1_000_000_000,
            runtimeBinaryPath: bundledHelperPath("SupadriveFolder"),
            mountPath: defaultMountPath,
            deviceID: Self.generatedDeviceID(),
            workspace: "Workspace",
            bucket: "",
            region: "",
            endpointURL: nil,
            prefix: nil,
            objectPrefix: nil,
            credentialMode: CredentialMode.accessKeys.rawValue,
            profile: nil,
            accessKeyID: nil,
            secretAccessKey: nil,
            sessionToken: nil,
            controlKey: defaultControlKey,
            priorityKey: defaultPriorityKey,
            namespacePath: support.appendingPathComponent("Namespace.local.json").path,
            ingestHelperPath: nil,
            validationNamespacePath: nil,
            lastValidationAt: nil,
            lastValidationSummary: nil,
            lastValidationStorageSignature: nil,
            launchAction: nil,
            openSpotlightOnLaunch: false,
            openSetupOnLaunch: false,
            openHomeOnLaunch: true,
            spotlightQuery: nil,
            openFirstSpotlightResultOnLaunch: false,
            validateConfigOnLaunch: false,
            openAtLogin: false,
            startSupadriveOnLaunch: true,
            accountServiceURL: accountServiceURL
        ).resolvedForCurrentBundle()
    }

    static func loadConfig(from url: URL) -> SupadriveAppConfig? {
        guard let data = try? Data(contentsOf: url) else {
            return nil
        }
        return try? JSONDecoder().decode(SupadriveAppConfig.self, from: data)
    }

    func save() throws {
        var copy = normalizedForSave()
        try SupadriveCredentialStore.save(config: copy)
        copy.accessKeyID = nil
        copy.secretAccessKey = nil
        copy.sessionToken = nil
        try FileManager.default.createDirectory(at: Self.defaultSupportURL, withIntermediateDirectories: true)
        let data = try JSONEncoder.supadrive.encode(copy)
        try data.write(to: Self.defaultConfigURL, options: [.atomic])
    }

    func normalizedForSave() -> SupadriveAppConfig {
        var copy = resolvedForCurrentBundle()
        copy.mountPath = copy.productMountPath
        copy.accountEmail = copy.accountEmailValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.storageMode = copy.storageModeValue
        copy.storageProvider = copy.storageProviderValue
        copy.tenantID = copy.tenantIDValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.workspaceID = copy.workspaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.fileSpaceID = copy.fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.fileSpace = copy.fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.planName = copy.planNameValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        if copy.quotaBytesValue <= 0 {
            copy.quotaBytes = 100 * 1_000_000_000
        }
        copy.endpointURL = copy.endpointURLValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.prefix = copy.prefixValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.objectPrefix = copy.objectPrefix?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.credentialMode = copy.credentialModeValue
        switch copy.selectedCredentialMode {
        case .accessKeys:
            copy.profile = nil
            copy.accessKeyID = copy.accessKeyIDValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            copy.secretAccessKey = copy.secretAccessKeyValue.nilIfEmpty
            copy.sessionToken = copy.sessionTokenValue.nilIfEmpty
        case .localProfile:
            copy.profile = copy.profileValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            copy.accessKeyID = nil
            copy.secretAccessKey = nil
            copy.sessionToken = nil
        case .defaultChain:
            copy.profile = nil
            copy.accessKeyID = nil
            copy.secretAccessKey = nil
            copy.sessionToken = nil
        }
        copy.ingestHelperPath = copy.ingestHelperPathValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.validationNamespacePath = copy.validationNamespacePathValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.lastValidationAt = copy.lastValidationAtValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.lastValidationSummary = copy.lastValidationSummaryValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.lastValidationStorageSignature = copy.lastValidationStorageSignatureValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.openAtLogin = copy.openAtLoginValue
        copy.openHomeOnLaunch = copy.openHomeOnLaunchValue
        copy.startSupadriveOnLaunch = true
        copy.accountServiceURL = copy.accountServiceURLValue
        if copy.controlKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copy.controlKey = copy.defaultControlKey
        }
        if copy.priorityKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copy.priorityKey = copy.defaultPriorityKey
        }
        return copy
    }

    func resolvedForCurrentBundle() -> SupadriveAppConfig {
        var copy = self
        if Self.shouldUseBundledHelperPath(copy.runtimeBinaryPath) || Self.isBundledAppHelperPath(copy.runtimeBinaryPath) {
            copy.runtimeBinaryPath = Self.bundledHelperPath("SupadriveFolder")
        }
        copy.mountPath = copy.productMountPath
        if let ingestHelperPath = copy.ingestHelperPath {
            if Self.shouldUseBundledHelperPath(ingestHelperPath) || Self.isBundledAppHelperPath(ingestHelperPath) {
                copy.ingestHelperPath = Self.bundledHelperPath("supadrive-ingest-namespace")
            }
        }
        if copy.namespacePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copy.namespacePath = Self.defaultSupportURL.appendingPathComponent("Namespace.local.json").path
        }
        if copy.tenantIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copy.tenantID = Self.generatedTenantID()
        }
        if copy.workspaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copy.workspaceID = Self.generatedWorkspaceID()
        }
        if copy.planNameValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            copy.planNameValue == "Supadrive Developer" {
            copy.planName = "Supadrive Starter"
        }
        if copy.quotaBytesValue <= 0 {
            copy.quotaBytes = 100 * 1_000_000_000
        }
        copy.startSupadriveOnLaunch = true
        return copy
    }

    func applying(accountInvite invite: SupadriveAccountAppConfig) -> SupadriveAppConfig {
        var copy = self
        copy.accountEmail = invite.accountEmail.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.storageMode = invite.storageMode.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? StorageMode.supadriveHosted.rawValue
        copy.storageProvider = invite.storageProvider.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? StorageProvider.amazonS3.rawValue
        copy.tenantID = invite.tenantID.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.workspaceID = invite.workspaceID.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.workspace = invite.workspace.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Workspace"
        copy.fileSpaceID = invite.fileSpaceID?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.fileSpace = invite.fileSpace?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.planName = invite.planName.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Supadrive Starter"
        copy.quotaBytes = invite.quotaBytes > 0 ? invite.quotaBytes : 100 * 1_000_000_000
        copy.bucket = invite.bucket.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.region = invite.region.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.endpointURL = invite.endpointURL?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.prefix = invite.prefix?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.objectPrefix = invite.objectPrefix?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        copy.controlKey = invite.controlKey.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.priorityKey = invite.priorityKey.trimmingCharacters(in: .whitespacesAndNewlines)
        if let deviceID = invite.deviceID?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
            copy.deviceID = deviceID
        }
        copy.credentialMode = CredentialMode.accessKeys.rawValue
        copy.profile = nil
        copy.validationNamespacePath = nil
        copy.lastValidationAt = nil
        copy.lastValidationSummary = nil
        copy.lastValidationStorageSignature = nil
        return copy.resolvedForCurrentBundle()
    }

    static func isUsableMountDirectory(_ url: URL) -> Bool {
        mountDirectoryStatus(url).usable
    }

    static func mountDirectoryStatus(_ url: URL) -> (usable: Bool, message: String) {
        let path = url.path
        if (try? FileManager.default.destinationOfSymbolicLink(atPath: path)) != nil {
            return (false, "\(path) is an old symlink; reinstall Supadrive to prepare a real mount directory")
        }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory), isDirectory.boolValue else {
            return (false, "\(path) has not been prepared yet")
        }
        guard FileManager.default.isWritableFile(atPath: path) else {
            return (false, "\(path) is not writable for this user")
        }
        return (true, "\(path) is ready")
    }

    static func shouldUseBundledHelperPath(_ path: String) -> Bool {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        if trimmed.contains("/Supadrive.app/Contents/Helpers/SupadriveFolder") {
            return true
        }
        if trimmed.contains("/Supadrive.app/Contents/Helpers/SupadriveFilesystemHelper.app/Contents/MacOS/SupadriveFolder") {
            return true
        }
        if trimmed.contains("/.build/supadrive-runtime/") || trimmed.contains("/Programming/supadrive/") {
            return true
        }
        return !FileManager.default.isExecutableFile(atPath: trimmed)
    }

    static func isBundledAppHelperPath(_ path: String) -> Bool {
        path.contains("/Supadrive.app/Contents/Helpers/")
    }

    enum StorageMode: String, CaseIterable, Identifiable {
        case supadriveHosted = "supadrive-hosted"
        case bringYourOwn = "bring-your-own"

        var id: String { rawValue }

        var title: String {
            switch self {
            case .supadriveHosted:
                return "Supadrive Storage"
            case .bringYourOwn:
                return "Custom Storage"
            }
        }

        var subtitle: String {
            switch self {
            case .supadriveHosted:
                return "Join a Supadrive team. Supadrive saves scoped account access in Keychain and hides provider details."
            case .bringYourOwn:
                return "Connect storage your organization already controls."
            }
        }
    }

    enum CredentialMode: String, CaseIterable, Identifiable {
        case accessKeys = "access-keys"
        case localProfile = "local-profile"
        case defaultChain = "default-chain"

        var id: String { rawValue }

        var title: String {
            switch self {
            case .accessKeys:
                return "Account Access in Keychain"
        case .localProfile:
            return "Existing Access Source"
            case .defaultChain:
                return "Automatic Account Access (Advanced)"
            }
        }

        var subtitle: String {
            switch self {
            case .accessKeys:
                return "Recommended. Supadrive stores scoped account access in Keychain and keeps local settings secret-free."
        case .localProfile:
            return "Use only on Macs that already have the named access source."
        case .defaultChain:
                return "Supadrive uses account access already available to Supadrive."
            }
        }
    }

    enum StorageProvider: String, CaseIterable, Identifiable {
        case amazonS3 = "amazon-s3"
        case cloudflareR2 = "cloudflare-r2"
        case backblazeB2 = "backblaze-b2"
        case customS3 = "custom-s3"

        var id: String { rawValue }

        var title: String {
            switch self {
            case .amazonS3:
                return "Amazon S3"
            case .cloudflareR2:
                return "Cloudflare R2"
            case .backblazeB2:
                return "Backblaze B2"
            case .customS3:
                return "Other Compatible Storage"
            }
        }

        var subtitle: String {
            switch self {
            case .amazonS3:
                return "Use Amazon S3 with a bucket and region."
            case .cloudflareR2:
                return "Use Cloudflare R2 with its endpoint URL."
            case .backblazeB2:
                return "Use Backblaze B2 with its endpoint URL."
            case .customS3:
                return "Use another compatible storage endpoint, bucket, and region."
            }
        }

        var endpointHint: String {
            switch self {
            case .amazonS3:
                return "Optional. Leave blank for normal AWS S3."
            case .cloudflareR2:
                return "Required for R2, for example https://ACCOUNT_ID.r2.cloudflarestorage.com."
            case .backblazeB2:
                return "Required for Backblaze B2."
            case .customS3:
                return "Required for most compatible storage providers."
            }
        }

        var regionHint: String {
            switch self {
            case .amazonS3:
                return "AWS region, for example us-east-2."
            case .cloudflareR2:
                return "R2 usually uses auto."
            case .backblazeB2:
                return "B2 S3 region, for example us-west-004."
            case .customS3:
                return "Provider region, or the region value your storage provider expects."
            }
        }
    }

    static func generatedDeviceID() -> String {
        let host = Host.current().localizedName ?? "mac"
        let slug = slugify(host)
        return "supadrive-\(slug)-\(UUID().uuidString.lowercased().prefix(8))"
    }

    static func generatedTenantID() -> String {
        "tenant-\(UUID().uuidString.lowercased().prefix(12))"
    }

    static func generatedWorkspaceID() -> String {
        "workspace-\(UUID().uuidString.lowercased().prefix(12))"
    }

    static func generatedControlKey(workspace: String) -> String {
        "_supadrive/control/workspaces/\(slugify(workspace))/namespace.json"
    }

    static func generatedPriorityKey(workspace: String) -> String {
        "_supadrive/control/workspaces/\(slugify(workspace))/priority.json"
    }

    static func slugify(_ value: String) -> String {
        let mapped = value.lowercased().map { character -> Character in
            if character.isLetter || character.isNumber {
                return character
            }
            return "-"
        }
        let collapsed = String(mapped)
            .split(separator: "-", omittingEmptySubsequences: true)
            .joined(separator: "-")
        return collapsed.isEmpty ? "default" : collapsed
    }

    func withGeneratedWorkspaceDefaults(workspaceName: String) -> SupadriveAppConfig {
        var copy = self
        let normalizedWorkspace = workspaceName.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "supadrive-workspace"
        copy.workspace = normalizedWorkspace
        if copy.tenantIDValue.isEmpty {
            copy.tenantID = Self.generatedTenantID()
        }
        copy.workspaceID = Self.generatedWorkspaceID()
        copy.deviceID = Self.generatedDeviceID()
        copy = copy.withDefaultWorkspaceKeys()
        copy.mountPath = copy.productMountPath
        return copy
    }

    func withDefaultWorkspaceKeys() -> SupadriveAppConfig {
        var copy = self
        copy.controlKey = copy.defaultControlKey
        copy.priorityKey = copy.defaultPriorityKey
        return copy
    }

    func runtimeEnvironment() -> [String: String]? {
        var env = ProcessInfo.processInfo.environment

        switch selectedCredentialMode {
        case .accessKeys:
            env.removeValue(forKey: "AWS_PROFILE")
            env.removeValue(forKey: "AWS_DEFAULT_PROFILE")
            if !accessKeyIDValue.isEmpty && !secretAccessKeyValue.isEmpty {
                env["AWS_ACCESS_KEY_ID"] = accessKeyIDValue
                env["AWS_SECRET_ACCESS_KEY"] = secretAccessKeyValue
                if !sessionTokenValue.isEmpty {
                    env["AWS_SESSION_TOKEN"] = sessionTokenValue
                } else {
                    env.removeValue(forKey: "AWS_SESSION_TOKEN")
                }
                return env
            }
            let keychain = SupadriveCredentialStore.credentials(deviceID: deviceID)
            if let accessKeyID = keychain.accessKeyID, let secretAccessKey = keychain.secretAccessKey {
                env["AWS_ACCESS_KEY_ID"] = accessKeyID
                env["AWS_SECRET_ACCESS_KEY"] = secretAccessKey
                if let sessionToken = keychain.sessionToken {
                    env["AWS_SESSION_TOKEN"] = sessionToken
                } else {
                    env.removeValue(forKey: "AWS_SESSION_TOKEN")
                }
                return env
            }
            return nil
        case .localProfile:
            env.removeValue(forKey: "AWS_ACCESS_KEY_ID")
            env.removeValue(forKey: "AWS_SECRET_ACCESS_KEY")
            env.removeValue(forKey: "AWS_SESSION_TOKEN")
            env["AWS_PROFILE"] = profileValue
            env["AWS_DEFAULT_PROFILE"] = profileValue
            return env
        case .defaultChain:
            return nil
        }
    }

    func accountBackendEnvironment() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["SUPADRIVE_ACCOUNT_STORAGE_BUCKET"] = accountBackendDefaultBucket
        env["SUPADRIVE_ACCOUNT_STORAGE_REGION"] = accountBackendDefaultRegion
        env["SUPADRIVE_ACCOUNT_STORAGE_PREFIX"] = accountBackendDefaultPrefix
        let endpoint = endpointURLValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if endpoint.isEmpty {
            env.removeValue(forKey: "SUPADRIVE_ACCOUNT_STORAGE_ENDPOINT_URL")
        } else {
            env["SUPADRIVE_ACCOUNT_STORAGE_ENDPOINT_URL"] = endpoint
        }
        env.removeValue(forKey: "AWS_ACCESS_KEY_ID")
        env.removeValue(forKey: "AWS_SECRET_ACCESS_KEY")
        env.removeValue(forKey: "AWS_SESSION_TOKEN")
        if let webhookURL = env["SUPADRIVE_ACCOUNT_LOGIN_CODE_WEBHOOK_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !webhookURL.isEmpty {
            env["SUPADRIVE_ACCOUNT_LOGIN_CODE_WEBHOOK_URL"] = webhookURL
        }
        if let webhookURL = env["SUPADRIVE_ACCOUNT_INVITE_WEBHOOK_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !webhookURL.isEmpty {
            env["SUPADRIVE_ACCOUNT_INVITE_WEBHOOK_URL"] = webhookURL
        }
        return env
    }

    func applyingAccountCredentialDefaults(previous: SupadriveAppConfig) -> SupadriveAppConfig {
        var copy = self
        switch previous.selectedCredentialMode {
        case .accessKeys:
            if previous.credentialReady {
                copy.credentialMode = CredentialMode.accessKeys.rawValue
                copy.profile = nil
                copy.accessKeyID = previous.accessKeyID
                copy.secretAccessKey = previous.secretAccessKey
                copy.sessionToken = previous.sessionToken
                return copy.resolvedForCurrentBundle()
            }
        case .localProfile:
            let profile = previous.profileValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if !profile.isEmpty {
                copy.credentialMode = CredentialMode.localProfile.rawValue
                copy.profile = profile
                copy.accessKeyID = nil
                copy.secretAccessKey = nil
                copy.sessionToken = nil
                return copy.resolvedForCurrentBundle()
            }
        case .defaultChain:
            copy.credentialMode = CredentialMode.defaultChain.rawValue
            copy.profile = nil
            copy.accessKeyID = nil
            copy.secretAccessKey = nil
            copy.sessionToken = nil
            return copy.resolvedForCurrentBundle()
        }

        if let profile = Self.localAccountStorageCredentialProfile {
            copy.credentialMode = CredentialMode.localProfile.rawValue
            copy.profile = profile
        } else {
            copy.credentialMode = CredentialMode.defaultChain.rawValue
            copy.profile = nil
        }
        copy.accessKeyID = nil
        copy.secretAccessKey = nil
        copy.sessionToken = nil
        return copy.resolvedForCurrentBundle()
    }

    static var localAccountStorageCredentialProfile: String? {
        let env = ProcessInfo.processInfo.environment
        return [
            env["SUPADRIVE_ACCOUNT_STORAGE_PROFILE"],
            env["AWS_PROFILE"],
            env["AWS_DEFAULT_PROFILE"],
            Self.localAWSProfileExists("supadrive-dev") ? "supadrive-dev" : nil
        ]
        .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty }
        .first
    }

    static let privateDevStorageBucket = ""
    static let privateDevStorageRegion = "us-east-2"
    static let privateDevStoragePrefix = "_supadrive/private-dev"

    static func localAWSProfileExists(_ profile: String) -> Bool {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let candidates = [
            home.appendingPathComponent(".aws/config").path,
            home.appendingPathComponent(".aws/credentials").path
        ]
        return candidates.contains { path in
            guard let text = try? String(contentsOfFile: path, encoding: .utf8) else {
                return false
            }
            return text.contains("[profile \(profile)]") || text.contains("[\(profile)]")
        }
    }
}
