import AppKit

struct SupadriveAppConfig: Codable, Sendable {
    var accountEmail: String?
    var storageMode: String?
    var storageProvider: String?
    var tenantID: String?
    var workspaceID: String?
    var fileSpaceID: String?
    var fileSpace: String?
    var planName: String?
    var quotaBytes: Int64?
    var runtimeBinaryPath: String
    var mountPath: String
    var deviceID: String
    var workspace: String
    var bucket: String
    var region: String
    var endpointURL: String?
    var prefix: String?
    var objectPrefix: String?
    var credentialMode: String?
    var profile: String?
    var accessKeyID: String?
    var secretAccessKey: String?
    var sessionToken: String?
    var controlKey: String
    var priorityKey: String
    var namespacePath: String
    var ingestHelperPath: String?
    var validationNamespacePath: String?
    var lastValidationAt: String?
    var lastValidationSummary: String?
    var lastValidationStorageSignature: String?
    var launchAction: String?
    var openSpotlightOnLaunch: Bool?
    var openSetupOnLaunch: Bool?
    var openHomeOnLaunch: Bool?
    var spotlightQuery: String?
    var openFirstSpotlightResultOnLaunch: Bool?
    var validateConfigOnLaunch: Bool?
    var openAtLogin: Bool?
    var startSupadriveOnLaunch: Bool?
    var accountServiceURL: String?

    enum CodingKeys: String, CodingKey {
        case accountEmail
        case storageMode
        case storageProvider
        case tenantID
        case workspaceID
        case fileSpaceID
        case fileSpace
        case planName
        case quotaBytes
        case runtimeBinaryPath
        case mountPath
        case deviceID
        case workspace
        case bucket
        case region
        case endpointURL
        case prefix
        case objectPrefix
        case credentialMode
        case profile
        case controlKey
        case priorityKey
        case namespacePath
        case ingestHelperPath
        case validationNamespacePath
        case lastValidationAt
        case lastValidationSummary
        case lastValidationStorageSignature
        case launchAction
        case openSpotlightOnLaunch
        case openSetupOnLaunch
        case openHomeOnLaunch
        case spotlightQuery
        case openFirstSpotlightResultOnLaunch
        case validateConfigOnLaunch
        case openAtLogin
        case startSupadriveOnLaunch
        case accountServiceURL
    }

    var endpointURLValue: String { endpointURL ?? "" }
    var prefixValue: String { prefix ?? "" }
    var objectPrefixValue: String { objectPrefix ?? "" }
    var credentialModeValue: String {
        if let credentialMode,
           CredentialMode(rawValue: credentialMode) != nil {
            return credentialMode
        }
        if !profileValue.isEmpty {
            return CredentialMode.localProfile.rawValue
        }
        if !accessKeyIDValue.isEmpty || !secretAccessKeyValue.isEmpty || SupadriveCredentialStore.hasAccessKeyPair(deviceID: deviceID) {
            return CredentialMode.accessKeys.rawValue
        }
        return CredentialMode.defaultChain.rawValue
    }
    var profileValue: String { profile ?? "" }
    var accountEmailValue: String { accountEmail ?? "" }
    var storageModeValue: String {
        if let storageMode,
           StorageMode(rawValue: storageMode) != nil {
            return storageMode
        }
        let hasLegacyObjectStorage = !bucket.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            !region.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            !endpointURLValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            !profileValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return hasLegacyObjectStorage ? StorageMode.bringYourOwn.rawValue : StorageMode.supadriveHosted.rawValue
    }
    var storageProviderValue: String { storageProvider ?? StorageProvider.amazonS3.rawValue }
    var tenantIDValue: String { tenantID ?? "" }
    var workspaceIDValue: String { workspaceID ?? "" }
    var fileSpaceIDValue: String { fileSpaceID ?? "" }
    var volumeDisplayName: String {
        let filespaceName = fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !filespaceName.isEmpty {
            return filespaceName
        }
        let workspaceName = workspace.trimmingCharacters(in: .whitespacesAndNewlines)
        if !workspaceName.isEmpty {
            return workspaceName
        }
        return "Supadrive"
    }
    var fileSpaceValue: String { fileSpace ?? "" }
    var planNameValue: String { planName ?? "Supadrive Starter" }
    var quotaBytesValue: Int64 { quotaBytes ?? 100 * 1_000_000_000 }
    var accessKeyIDValue: String { accessKeyID ?? "" }
    var secretAccessKeyValue: String { secretAccessKey ?? "" }
    var sessionTokenValue: String { sessionToken ?? "" }
    var credentialSource: String {
        switch selectedCredentialMode {
        case .accessKeys:
            if !accessKeyIDValue.isEmpty && !secretAccessKeyValue.isEmpty {
                return "keychain"
            }
            if SupadriveCredentialStore.hasAccessKeyPair(deviceID: deviceID) {
                return "keychain"
            }
            return "missing-access-keys"
        case .localProfile:
            return profileValue.isEmpty ? "missing-profile" : "profile"
        case .defaultChain:
            return "default-chain"
        }
    }
    var credentialReady: Bool {
        switch selectedCredentialMode {
        case .accessKeys:
            return (!accessKeyIDValue.isEmpty && !secretAccessKeyValue.isEmpty) ||
                SupadriveCredentialStore.hasAccessKeyPair(deviceID: deviceID)
        case .localProfile:
            return !profileValue.isEmpty
        case .defaultChain:
            return true
        }
    }
    var selectedCredentialMode: CredentialMode {
        CredentialMode(rawValue: credentialModeValue) ?? .defaultChain
    }
    var shouldUseKeychainCredentials: Bool {
        selectedCredentialMode == .accessKeys &&
            ((!accessKeyIDValue.isEmpty && !secretAccessKeyValue.isEmpty) || SupadriveCredentialStore.hasAccessKeyPair(deviceID: deviceID))
    }
    var shouldUseLocalProfile: Bool {
        selectedCredentialMode == .localProfile && !profileValue.isEmpty
    }
    var shouldUseStorageGrants: Bool {
        selectedStorageMode == .supadriveHosted &&
            !accountServiceURLValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !tenantIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !workspaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !objectPrefixValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    var exportableCredentials: SupadriveStoredCredentials {
        if !accessKeyIDValue.isEmpty, !secretAccessKeyValue.isEmpty {
            return SupadriveStoredCredentials(
                accessKeyID: accessKeyIDValue,
                secretAccessKey: secretAccessKeyValue,
                sessionToken: sessionTokenValue.nilIfEmpty
            )
        }
        return SupadriveCredentialStore.credentials(deviceID: deviceID)
    }
    var canExportPortableSetup: Bool {
        guard objectStorageConfigured else { return false }
        let credentials = exportableCredentials
        return credentials.accessKeyID != nil && credentials.secretAccessKey != nil
    }
    var ingestHelperPathValue: String {
        if let ingestHelperPath,
           !Self.shouldUseBundledHelperPath(ingestHelperPath) {
            return ingestHelperPath
        }
        return Self.bundledHelperPath("supadrive-ingest-namespace")
    }
    var validationNamespacePathValue: String {
        validationNamespacePath ?? SupadriveAppConfig.defaultSupportURL
            .appendingPathComponent("ValidationNamespace.local.json")
            .path
    }
    var engineDisplayPath: String {
        Self.isBundledAppHelperPath(runtimeBinaryPath) ? "Bundled in Supadrive" : runtimeBinaryPath
    }
    var metadataHelperDisplayPath: String {
        Self.isBundledAppHelperPath(ingestHelperPathValue) ? "Bundled in Supadrive" : ingestHelperPathValue
    }
    var accountBackendPathValue: String {
        Self.bundledHelperPath("supadrive-account")
    }
    var accountServiceURLValue: String {
        accountServiceURL?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            SupadriveAccountBackendClient.configuredBaseURLString ??
            SupadriveAccountBackendClient.defaultBaseURL.absoluteString
    }
    var accountServiceBaseURL: URL {
        URL(string: accountServiceURLValue) ?? SupadriveAccountBackendClient.defaultBaseURL
    }
    var usesLocalAccountBackend: Bool {
        guard let host = accountServiceBaseURL.host?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }
    var accountBackendListenAddress: String {
        let port = accountServiceBaseURL.port ?? SupadriveAccountBackendClient.defaultBaseURL.port ?? 38283
        return "127.0.0.1:\(port)"
    }
    var accountBackendArguments: [String] {
        [
            "serve",
            "--addr", accountBackendListenAddress,
            "--store", "sqlite",
            "--db", SupadriveAppConfig.defaultSupportURL.appendingPathComponent("Account.sqlite").path,
            "--default-bucket", accountBackendDefaultBucket,
            "--default-region", accountBackendDefaultRegion,
            "--default-prefix", accountBackendDefaultPrefix,
            "--return-login-codes"
        ]
    }

    var accountBackendDefaultBucket: String {
        bucket.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            ProcessInfo.processInfo.environment["SUPADRIVE_ACCOUNT_STORAGE_BUCKET"]?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            Self.privateDevStorageBucket
    }

    var accountBackendDefaultRegion: String {
        region.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            ProcessInfo.processInfo.environment["SUPADRIVE_ACCOUNT_STORAGE_REGION"]?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            ProcessInfo.processInfo.environment["AWS_REGION"]?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            ProcessInfo.processInfo.environment["AWS_DEFAULT_REGION"]?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            Self.privateDevStorageRegion
    }

    var accountBackendDefaultPrefix: String {
        prefixValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            ProcessInfo.processInfo.environment["SUPADRIVE_ACCOUNT_STORAGE_PREFIX"]?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ??
            Self.privateDevStoragePrefix
    }
    var accountStorageConfig: SupadriveAccountStorageConfig {
        SupadriveAccountStorageConfig(
            mode: selectedStorageMode.rawValue,
            provider: selectedStorageProvider.rawValue,
            bucket: bucket.trimmingCharacters(in: .whitespacesAndNewlines),
            region: region.trimmingCharacters(in: .whitespacesAndNewlines),
            endpointURL: endpointURLValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            prefix: prefixValue.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        )
    }
    var lastValidationAtValue: String { lastValidationAt ?? "" }
    var lastValidationSummaryValue: String { lastValidationSummary ?? "" }
    var lastValidationStorageSignatureValue: String { lastValidationStorageSignature ?? "" }
    var openAtLoginValue: Bool { openAtLogin ?? false }
    var openHomeOnLaunchValue: Bool { openHomeOnLaunch ?? true }
    var startSupadriveOnLaunchValue: Bool { startSupadriveOnLaunch ?? true }
    var storageSignature: String {
        [
            selectedStorageMode.rawValue,
            selectedStorageProvider.rawValue,
            bucket.trimmingCharacters(in: .whitespacesAndNewlines),
            region.trimmingCharacters(in: .whitespacesAndNewlines),
            endpointURLValue.trimmingCharacters(in: .whitespacesAndNewlines),
            prefixValue.trimmingCharacters(in: .whitespacesAndNewlines),
            tenantIDValue.trimmingCharacters(in: .whitespacesAndNewlines),
            workspaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines),
            workspace.trimmingCharacters(in: .whitespacesAndNewlines),
            fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines),
            fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines),
            controlKey.trimmingCharacters(in: .whitespacesAndNewlines),
            priorityKey.trimmingCharacters(in: .whitespacesAndNewlines),
            selectedCredentialMode.rawValue,
            shouldUseLocalProfile ? profileValue.trimmingCharacters(in: .whitespacesAndNewlines) : "",
            credentialSource
        ].joined(separator: "|")
    }
    var hasCurrentStorageValidation: Bool {
        !lastValidationAtValue.isEmpty && lastValidationStorageSignatureValue == storageSignature
    }
    var selectedStorageMode: StorageMode {
        StorageMode(rawValue: storageModeValue) ?? .bringYourOwn
    }
    var selectedStorageProvider: StorageProvider {
        StorageProvider(rawValue: storageProviderValue) ?? .amazonS3
    }
    var workspaceConfigured: Bool {
        let hasWorkspaceIdentity = !workspace.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !tenantIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !workspaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !deviceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if selectedStorageMode == .supadriveHosted {
            return hasWorkspaceIdentity && objectStorageConfigured
        }
        return hasWorkspaceIdentity
    }
    var objectStorageConfigured: Bool {
        guard !bucket.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !region.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return false
        }
        if selectedStorageMode == .bringYourOwn,
           selectedStorageProvider != .amazonS3,
           endpointURLValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return false
        }
        return true
    }
    var startBlockerMessage: String? {
        if !workspaceConfigured {
            return selectedStorageMode == .supadriveHosted ?
                "Join a Supadrive team before connecting the Supadrive folder." :
                "Create or join a Supadrive team in Settings before connecting the Supadrive folder."
        }
        if fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Create a filespace before connecting the Supadrive folder."
        }
        if !objectStorageConfigured {
            return selectedStorageMode == .supadriveHosted ?
                "Connect team storage before connecting the Supadrive folder." :
                "Add storage details in Settings before connecting the Supadrive folder."
        }
        if !credentialReady {
            return selectedStorageMode == .supadriveHosted ?
                "Add this Mac's Supadrive team access before connecting the Supadrive folder." :
                "Choose an account access method in Settings before connecting the Supadrive folder."
        }
        if !hasCurrentStorageValidation {
            return selectedStorageMode == .supadriveHosted ?
                "Check the Supadrive workspace before setting up the Supadrive folder." :
                "Refresh the file list in Supadrive Home or Settings before setting up the Supadrive folder."
        }
        if !Self.isUsableMountDirectory(productMountURL) {
            return "Supadrive Folder is not prepared. Choose Prepare Supadrive Folder."
        }
        return nil
    }
    func needsSetupAttention(fskitReady: Bool, runtimeMounted: Bool, syncRunning: Bool) -> Bool {
        if !workspaceConfigured || !objectStorageConfigured {
            return true
        }
        if fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return true
        }
        if !credentialReady {
            return true
        }
        if !hasCurrentStorageValidation {
            return true
        }
        if runtimeMounted && !syncRunning {
            return true
        }
        if !runtimeMounted && !fskitReady {
            return true
        }
        return false
    }
    var quotaText: String {
        ByteCountFormatter.string(fromByteCount: quotaBytesValue, countStyle: .file)
    }
    var controlPrefix: String {
        let tenant = tenantIDValue.isEmpty ? "tenant-local" : tenantIDValue
        let workspace = workspaceIDValue.isEmpty ? "workspace-local" : workspaceIDValue
        return "_supadrive/control/tenants/\(Self.slugify(tenant))/workspaces/\(Self.slugify(workspace))"
    }
    var defaultControlKey: String {
        "\(controlPrefix)/namespace.json"
    }
    var defaultPriorityKey: String {
        "\(controlPrefix)/priority.json"
    }
    var usesDefaultWorkspaceKeys: Bool {
        controlKey == defaultControlKey && priorityKey == defaultPriorityKey
    }
    var workspaceKeySummary: String {
        usesDefaultWorkspaceKeys ? "Default file updates" : "Custom update objects"
    }
    var defaultObjectPrefix: String {
        let tenant = tenantIDValue.isEmpty ? "tenant-local" : tenantIDValue
        let workspace = workspaceIDValue.isEmpty ? "workspace-local" : workspaceIDValue
        return "_supadrive/objects/tenants/\(Self.slugify(tenant))/workspaces/\(Self.slugify(workspace))"
    }

    static var defaultConfigURL: URL {
        defaultSupportURL.appendingPathComponent("SupadriveConfig.json")
    }

    static var defaultSupportURL: URL {
        if let supportPath = ProcessInfo.processInfo.environment["SUPADRIVE_APP_SUPPORT"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !supportPath.isEmpty {
            return URL(fileURLWithPath: supportPath, isDirectory: true)
        }
        return URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent("Library/Application Support/Supadrive")
    }

    static var volumesRootURL: URL {
        URL(fileURLWithPath: "/Volumes", isDirectory: true)
    }
}
