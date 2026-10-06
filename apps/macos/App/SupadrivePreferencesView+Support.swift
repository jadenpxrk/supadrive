import AppKit
import SwiftUI

extension SupadrivePreferencesView {
    var setupPathBinding: Binding<SetupPath> {
        Binding(
            get: { setupPath },
            set: { path in
                setupPath = path
                switch path {
                case .guided:
                    draft.storageMode = SupadriveAppConfig.StorageMode.supadriveHosted.rawValue
                    showSupportStorageSetup = false
                    showWorkspaceDetails = false
                    showManualStorageDetails = false
                    showManualCredentialDetails = false
                    validationStatus = "Join a Supadrive team. Supadrive saves scoped access in Keychain and prepares the file list."
                case .manual:
                    draft.storageMode = SupadriveAppConfig.StorageMode.bringYourOwn.rawValue
                    showSupportStorageSetup = true
                    showWorkspaceDetails = true
                    showManualStorageDetails = true
                    showManualCredentialDetails = draft.selectedCredentialMode == .accessKeys
                    validationStatus = "Custom Storage is for storage your organization already controls."
                }
            }
        )
    }

    var showAdvancedProductControls: Bool {
        ProcessInfo.processInfo.environment["SUPADRIVE_SHOW_ADVANCED_SETTINGS"] == "1"
    }

    var showManualConfiguration: Bool {
        showAdvancedProductControls && (setupPath == .manual || draft.selectedStorageMode == .bringYourOwn)
    }

    var currentMacDisplayName: String {
        Host.current().localizedName ?? "This Mac"
    }

    var storageModeBinding: Binding<SupadriveAppConfig.StorageMode> {
        Binding(
            get: { draft.selectedStorageMode },
            set: {
                draft.storageMode = $0.rawValue
                setupPath = $0 == .bringYourOwn ? .manual : .guided
            }
        )
    }

    var storageProviderBinding: Binding<SupadriveAppConfig.StorageProvider> {
        Binding(
            get: { draft.selectedStorageProvider },
            set: { draft.storageProvider = $0.rawValue }
        )
    }

    var credentialModeBinding: Binding<SupadriveAppConfig.CredentialMode> {
        Binding(
            get: { draft.selectedCredentialMode },
            set: { draft.credentialMode = $0.rawValue }
        )
    }

    var openAtLoginBinding: Binding<Bool> {
        Binding(
            get: { draft.openAtLoginValue },
            set: { draft.openAtLogin = $0 }
        )
    }

    var openHomeOnLaunchBinding: Binding<Bool> {
        Binding(
            get: { draft.openHomeOnLaunchValue },
            set: { draft.openHomeOnLaunch = $0 }
        )
    }

    func textField(_ title: String, text: Binding<String>) -> some View {
        LabeledContent(title) {
            TextField(title, text: text)
                .textFieldStyle(.roundedBorder)
        }
    }

    func optionalTextField(_ title: String, text: Binding<String?>) -> some View {
        LabeledContent(title) {
            TextField(title, text: Binding(
                get: { text.wrappedValue ?? "" },
                set: { text.wrappedValue = $0.isEmpty ? nil : $0 }
            ))
            .textFieldStyle(.roundedBorder)
        }
    }

    func optionalSecureField(_ title: String, text: Binding<String?>) -> some View {
        LabeledContent(title) {
            SecureField(title, text: Binding(
                get: { text.wrappedValue ?? "" },
                set: { text.wrappedValue = $0.isEmpty ? nil : $0 }
            ))
            .textFieldStyle(.roundedBorder)
        }
    }

    func preferenceStatusRow(_ title: String, value: String, complete: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(complete ? "Ready" : "Needed")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(complete ? .secondary : .primary)
                .frame(width: 54, alignment: .leading)
            Text(title)
                .fontWeight(.medium)
            Text(value.isEmpty ? "-" : value)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
        }
        .font(.callout)
    }

    func validate(startAfterSuccess: Bool) {
        guard draft.objectStorageConfigured else {
            validationStatus = draft.selectedStorageMode == .supadriveHosted ?
                "Join a Supadrive team before refreshing the file list." :
                "Add storage details before refreshing the file list."
            return
        }
        guard draft.credentialReady else {
            validationStatus = draft.selectedStorageMode == .supadriveHosted ?
                "Add Supadrive team account access before refreshing the file list." :
                "Choose an account access method and add the required access before refreshing the file list."
            return
        }
        isValidating = true
        validationStatus = startAfterSuccess ? "Preparing Supadrive Folder..." : "Refreshing file list..."
        let config = normalizedDraft()
        Task.detached {
            let result = Result { try SupadriveConfigValidator.validate(config: config) }
            await MainActor.run {
                isValidating = false
                switch result {
                case .success(let output):
                    let summary = SupadriveConfigValidator.summary(output: output).nilIfEmpty ?? "File list refreshed; no files opened"
                    draft = config
                    draft.lastValidationAt = ISO8601DateFormatter().string(from: Date())
                    draft.lastValidationSummary = summary
                    draft.lastValidationStorageSignature = config.storageSignature
                    onSave(draft.normalizedForSave())
                    validationStatus = "File list refreshed. No files were opened."
                    SupadriveAppLog.append("preferences validation succeeded and saved credentialSource=\(config.credentialSource) \(summary)")
                    if startAfterSuccess {
                        onStart()
                    }
                case .failure(let error):
                    let message = SupadriveRuntime.userFacingMessage(for: error)
                    validationStatus = "Refresh failed: \(message)"
                    SupadriveAppLog.append("preferences validation failed: \(message)")
                }
            }
        }
    }

    func exportWorkspaceFile() {
        let share = SupadriveWorkspaceShareFile(config: normalizedDraft())
        let panel = NSSavePanel()
        panel.title = "Export Workspace"
        panel.prompt = "Export"
        panel.nameFieldStringValue = share.defaultFilename
        panel.allowedContentTypes = [.supadriveSetup, .supadriveWorkspace]
        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }
        do {
            try share.write(to: url)
            validationStatus = "Exported workspace invite to \(url.path). It contains no account access."
            SupadriveAppLog.append("workspace share exported path=\(url.path)")
        } catch {
            validationStatus = "Workspace export failed: \(error.localizedDescription)"
            SupadriveAppLog.append("workspace share export failed: \(error.localizedDescription)")
        }
    }

    func copyWorkspaceInvite() {
        do {
            let invite = try normalizedDraft().workspaceInviteText()
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(invite, forType: .string)
            validationStatus = "Copied workspace invite. It includes no secrets."
            SupadriveAppLog.append("workspace setup copied from preferences workspace=\(draft.workspace)")
        } catch {
            validationStatus = "Workspace invite export failed: \(error.localizedDescription)"
            SupadriveAppLog.append("workspace setup copy failed: \(error.localizedDescription)")
        }
    }

    func importWorkspaceFromClipboard() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            validationStatus = "Clipboard does not contain a workspace invite."
            return
        }
        do {
            let share = try SupadriveWorkspaceShareFile.read(from: text)
            draft = share.applying(to: draft).resolvedForCurrentBundle()
            workspaceName = draft.workspace
            validationStatus = "Imported workspace invite. This Mac received its own team details; choose an account access method, then connect Supadrive Folder."
            SupadriveAppLog.append("workspace setup pasted workspace=\(draft.workspace) tenant=\(draft.tenantIDValue) workspaceID=\(draft.workspaceIDValue) device=\(draft.deviceID)")
        } catch {
            validationStatus = "Workspace invite import failed: \(error.localizedDescription)"
            SupadriveAppLog.append("workspace setup paste failed: \(error.localizedDescription)")
        }
    }

    func importWorkspaceFile() {
        let panel = NSOpenPanel()
        panel.title = "Import Workspace"
        panel.prompt = "Import"
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.supadriveSetup, .supadriveWorkspace, .json]
        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }
        do {
            let share = try SupadriveWorkspaceShareFile.read(from: url)
            draft = share.applying(to: draft).resolvedForCurrentBundle()
            workspaceName = draft.workspace
            validationStatus = "Imported workspace \(draft.workspace). This Mac received its own team details; add account access, then connect Supadrive Folder."
            SupadriveAppLog.append("workspace share imported path=\(url.path) workspace=\(draft.workspace) tenant=\(draft.tenantIDValue) workspaceID=\(draft.workspaceIDValue) device=\(draft.deviceID)")
        } catch {
            validationStatus = "Workspace import failed: \(error.localizedDescription)"
            SupadriveAppLog.append("workspace share import failed: \(error.localizedDescription)")
        }
    }

    func applyAccountSetupText(startAfterSuccess: Bool) {
        let trimmed = accountSetupText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            validationStatus = "Enter a Supadrive team invite first."
            return
        }
        do {
            let message = try applySetupArtifactText(trimmed, source: "preferences setup field")
            accountSetupText = ""
            validationStatus = message
            if startAfterSuccess {
                validate(startAfterSuccess: true)
            }
        } catch {
            validationStatus = "Setup import failed: \(error.localizedDescription)"
            SupadriveAppLog.append("preferences setup field import failed: \(error.localizedDescription)")
        }
    }

    func pasteAccountSetupFromClipboard() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            validationStatus = "Clipboard does not contain a Supadrive team invite."
            return
        }
        do {
            let message = try applySetupArtifactText(text, source: "preferences clipboard")
            accountSetupText = ""
            validationStatus = message
        } catch {
            validationStatus = "Clipboard invite import failed: \(error.localizedDescription)"
            SupadriveAppLog.append("preferences clipboard setup import failed: \(error.localizedDescription)")
        }
    }

    func importAccountSetupFile() {
        let panel = NSOpenPanel()
        panel.title = "Import Supadrive Invite"
        panel.prompt = "Import"
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.supadriveSetup, .supadriveWorkspace, .json, .plainText, .text, .data]
        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }
        do {
            let text = try String(contentsOf: url, encoding: .utf8)
            let message = try applySetupArtifactText(text, source: url.path)
            accountSetupText = ""
            validationStatus = message
        } catch {
            validationStatus = "Invite import failed: \(error.localizedDescription)"
            SupadriveAppLog.append("preferences invite file import failed path=\(url.path) error=\(error.localizedDescription)")
        }
    }

    func copySetupRequest() {
        let request = SupadriveSetupRequest.make(
            config: normalizedDraft(),
            runtimeStatus: nil,
            fskitStatus: nil,
            preflightStatus: nil,
            packageIntegrity: nil
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(request, forType: .string)
        validationStatus = "Copied Supadrive team help request. It includes no secrets."
        SupadriveAppLog.append("preferences setup request copied workspace=\(draft.workspace) tenant=\(draft.tenantIDValue) workspaceID=\(draft.workspaceIDValue) device=\(draft.deviceID)")
    }

    func applySetupArtifactText(_ text: String, source: String) throws -> String {
        do {
            let share = try SupadriveWorkspaceShareFile.read(from: text)
            draft = share.applying(to: draft).resolvedForCurrentBundle()
            workspaceName = draft.workspace
            SupadriveAppLog.append("preferences workspace setup imported source=\(source) workspace=\(draft.workspace) tenant=\(draft.tenantIDValue) workspaceID=\(draft.workspaceIDValue) device=\(draft.deviceID)")
            return "Imported workspace \(draft.workspace). This Mac received its own Supadrive team details; add account access if needed, then connect Supadrive Folder."
        } catch {
            let setup = try SupadriveStorageSetupPasteParser.parse(text)
            let result = applyStorageSetup(setup)
            SupadriveAppLog.append("preferences account/storage setup imported source=\(source) applied=\(result.summary) hasCredentials=\(setup.credentials != nil) hasProfile=\(setup.profile != nil)")
            return "\(result.preferencesImportMessage()) Supadrive local settings stay secret-free."
        }
    }

    func pasteStorageSetupFromClipboard() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            validationStatus = "Clipboard does not contain Supadrive storage details."
            return
        }
        do {
            let setup = try SupadriveStorageSetupPasteParser.parse(text)
            let result = applyStorageSetup(setup)
            validationStatus = "\(result.preferencesImportMessage()) Supadrive local settings stay secret-free."
            SupadriveAppLog.append("storage setup pasted applied=\(result.summary) hasCredentials=\(setup.credentials != nil) hasProfile=\(setup.profile != nil)")
        } catch {
            validationStatus = "Could not parse storage setup: \(error.localizedDescription)"
            SupadriveAppLog.append("storage setup paste failed: \(error.localizedDescription)")
        }
    }

    func importStorageSetupFile() {
        let panel = NSOpenPanel()
        panel.title = "Import Supadrive Storage Details"
        panel.prompt = "Import"
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.supadriveSetup, .supadriveWorkspace, .json, .plainText, .text, .data]
        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }
        do {
            let text = try String(contentsOf: url, encoding: .utf8)
            let setup = try SupadriveStorageSetupPasteParser.parse(text)
            let result = applyStorageSetup(setup)
            validationStatus = "\(result.preferencesImportMessage()) Supadrive local settings stay secret-free."
            SupadriveAppLog.append("storage details file imported path=\(url.path) applied=\(result.summary) hasCredentials=\(setup.credentials != nil) hasProfile=\(setup.profile != nil)")
        } catch {
            validationStatus = "Could not import team invite or storage details: \(error.localizedDescription)"
            SupadriveAppLog.append("storage details file import failed error=\(error.localizedDescription)")
        }
    }

    func exportStorageSetupFile(includeCredentials: Bool) {
        let panel = NSSavePanel()
	        panel.title = includeCredentials ? "Export Trusted-Mac Invite" : "Export Supadrive Storage Details"
        panel.prompt = "Export"
        let name = workspaceName.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Workspace"
	        let suffix = includeCredentials ? "trusted-mac" : "storage-details"
        panel.nameFieldStringValue = "Supadrive-\(SupadriveAppConfig.slugify(name))-\(suffix).supadrive-setup"
        panel.allowedContentTypes = [.supadriveSetup]
        guard panel.runModal() == .OK, let url = panel.url else {
            return
        }
        do {
            let text = try normalizedDraft().portableSetupText(includeCredentials: includeCredentials)
            try text.write(to: url, atomically: true, encoding: .utf8)
            validationStatus = includeCredentials ?
	                "Exported trusted-Mac invite to \(url.path). It contains scoped account access; import it on the other Mac, then delete the file." :
                "Exported Supadrive storage details to \(url.path). Add account access on the other Mac, then import it."
            SupadriveAppLog.append("storage details file exported path=\(url.path) includesSecrets=\(includeCredentials)")
        } catch {
            validationStatus = "Storage details export failed: \(error.localizedDescription)"
            SupadriveAppLog.append("storage details file export failed error=\(error.localizedDescription)")
        }
    }

    func copySetupCode(includeCredentials: Bool) {
        do {
            let code = try normalizedDraft().portableSetupCode(includeCredentials: includeCredentials)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(code, forType: .string)
            validationStatus = includeCredentials ?
                "Copied one-line team invite. It contains scoped account access; paste it on the other Mac, then clear the clipboard." :
                "Copied one-line workspace invite. Add account access on the other Mac, then validate."
            SupadriveAppLog.append("storage trusted-mac invite copied includesSecrets=\(includeCredentials)")
        } catch {
            validationStatus = "Trusted-Mac invite copy failed: \(error.localizedDescription)"
            SupadriveAppLog.append("storage trusted-mac invite copy failed error=\(error.localizedDescription)")
        }
    }

    func copySetupLink(includeCredentials: Bool) {
        do {
            let link = try normalizedDraft().portableSetupLink(includeCredentials: includeCredentials)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(link, forType: .string)
            validationStatus = includeCredentials ?
                "Copied trusted-Mac invite link. It contains scoped account access; open it on the other Mac, then clear the clipboard." :
                "Copied workspace invite link. Add account access on the other Mac, then validate."
            SupadriveAppLog.append("storage trusted-mac invite link copied includesSecrets=\(includeCredentials)")
        } catch {
            validationStatus = "Invite link copy failed: \(error.localizedDescription)"
            SupadriveAppLog.append("storage trusted-mac invite link copy failed error=\(error.localizedDescription)")
        }
    }

    @discardableResult
    func applyStorageSetup(_ setup: SupadriveStorageSetupPasteValues) -> SupadriveStorageSetupApplyResult {
        let result = draft.applying(storageSetup: setup)
        draft = result.config
        workspaceName = draft.workspace
        return result
    }

    func pasteAccessKeysFromClipboard() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            validationStatus = "Clipboard does not contain account access."
            return
        }
        do {
            let credentials = try SupadriveAccessKeyPasteParser.parse(text)
            draft.credentialMode = SupadriveAppConfig.CredentialMode.accessKeys.rawValue
            draft.profile = nil
            draft.accessKeyID = credentials.accessKeyID
            draft.secretAccessKey = credentials.secretAccessKey
            draft.sessionToken = credentials.sessionToken
            validationStatus = credentials.sessionToken == nil ?
                "Pasted account access. Save or connect Supadrive Folder to store it in Keychain." :
                "Pasted session access. Save or connect Supadrive Folder to store it in Keychain."
            SupadriveAppLog.append("access key material pasted into preferences device=\(draft.deviceID) hasSessionToken=\(credentials.sessionToken != nil)")
        } catch {
            validationStatus = "Could not parse account access: \(error.localizedDescription)"
            SupadriveAppLog.append("access key paste parse failed: \(error.localizedDescription)")
        }
    }

    func forgetSavedAccessKeys() {
        do {
            try SupadriveCredentialStore.delete(deviceID: draft.deviceID)
            draft.accessKeyID = nil
            draft.secretAccessKey = nil
            draft.sessionToken = nil
            validationStatus = "Removed saved Keychain credentials for this Mac."
            SupadriveAppLog.append("keychain credentials removed device=\(draft.deviceID)")
        } catch {
            validationStatus = "Could not remove saved account access: \(error.localizedDescription)"
            SupadriveAppLog.append("keychain credential removal failed: \(error.localizedDescription)")
        }
    }

    var mountPathHelp: String {
        let status = SupadriveAppConfig.mountDirectoryStatus(draft.productMountURL)
        return status.usable ? "Supadrive Folder is prepared on this Mac." : "\(status.message). Open Supadrive Home and choose Prepare Supadrive Folder."
    }

    var credentialStatusText: String {
        if draft.selectedStorageMode == .supadriveHosted {
            if !draft.accessKeyIDValue.isEmpty && !draft.secretAccessKeyValue.isEmpty {
                return "Workspace access will be saved for this Mac."
            }
            if SupadriveCredentialStore.hasAccessKeyPair(deviceID: draft.deviceID) {
                return "Workspace access is saved for this Mac."
            }
            return "Sign in or join a Supadrive workspace."
        }
        switch draft.selectedCredentialMode {
        case .accessKeys:
            if !draft.accessKeyIDValue.isEmpty && !draft.secretAccessKeyValue.isEmpty {
                return "Will save credentials to Keychain."
            }
            if SupadriveCredentialStore.hasAccessKeyPair(deviceID: draft.deviceID) {
                return "Keychain credentials are saved for this Mac."
            }
            return "Access key and secret key are required."
        case .localProfile:
            if !draft.profileValue.isEmpty {
                return "Using access source \(draft.profileValue)."
            }
            return "Local access source name is required."
        case .defaultChain:
            return "Using automatic account access."
        }
    }

    var storageStatusText: String {
        if !draft.objectStorageConfigured {
            return "Storage needed"
        }
        if draft.selectedStorageMode == .supadriveHosted {
            return "\(draft.planNameValue) / \(draft.quotaText)"
        }
        return "\(draft.selectedStorageProvider.title) / \(draft.bucket)"
    }

    var workspaceStatusText: String {
        if draft.workspaceConfigured {
            return workspaceName
        }
        return draft.selectedStorageMode == .supadriveHosted ? "Join a Supadrive team first" : "Create or join a Supadrive team"
    }

    var accountSetupStatusText: String {
        let normalized = normalizedDraft()
        if normalized.hasCurrentStorageValidation {
            return "Ready to connect Supadrive Folder"
        }
        if normalized.workspaceConfigured && normalized.objectStorageConfigured && normalized.credentialReady {
            return "Ready to refresh file list"
        }
        if normalized.objectStorageConfigured && !normalized.credentialReady {
            return "Workspace storage imported; account access needed for this Mac"
        }
        return normalized.selectedStorageMode == .supadriveHosted ?
            "Join or create a Supadrive team from your account" :
            "Join a workspace, or enter storage details"
    }

    var hasCredentialSource: Bool {
        draft.credentialReady
    }

    var canExportSetupWithCredentials: Bool {
        normalizedDraft().canExportPortableSetup
    }

    var canValidateStorage: Bool {
        draft.workspaceConfigured &&
            draft.objectStorageConfigured &&
            draft.credentialReady
    }

    var canStartFromPreferences: Bool {
        let normalized = normalizedDraft()
        return normalized.workspaceConfigured &&
            normalized.objectStorageConfigured &&
            normalized.credentialReady &&
            normalized.hasCurrentStorageValidation
    }

    var startButtonTitle: String {
        canStartFromPreferences ? "Connect Supadrive Folder" : "Refresh File List"
    }

    var preferencesNextStep: String {
        let normalized = normalizedDraft()
        if !normalized.workspaceConfigured {
            return normalized.selectedStorageMode == .supadriveHosted ? "Join a Supadrive team." : "Create or join a Supadrive team."
        }
        if !normalized.objectStorageConfigured {
            return normalized.selectedStorageMode == .supadriveHosted ? "Connect Supadrive team storage." : "Connect storage."
        }
        if !normalized.credentialReady {
            return normalized.selectedStorageMode == .supadriveHosted ? "Sign in or join a Supadrive workspace." : "Add account access for this Mac."
        }
        if !normalized.hasCurrentStorageValidation {
            return "Refresh the file list."
        }
        return "Ready to prepare Supadrive Folder."
    }

    func normalizedDraft() -> SupadriveAppConfig {
        var copy = draft
        copy.workspace = workspaceName.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Workspace"
        return copy.normalizedForSave()
    }
}
