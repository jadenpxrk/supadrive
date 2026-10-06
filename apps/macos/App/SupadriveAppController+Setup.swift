import AppKit

@MainActor
extension SupadriveAppController {
    func openWorkspaceFiles(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        for url in urls {
            if handleSupadriveURL(url) {
                continue
            }
            importWorkspaceFile(url, validateAfterImport: true)
        }
    }

    @discardableResult
    func handleSupadriveURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "supadrive" else {
            return false
        }

        if isSupadriveHomeURL(url) {
            lastMessage = "Supadrive Home is open."
            SupadriveAppLog.append("supadrive home url received \(supadriveURLLogSummary(url))")
            showAccount()
            rebuildMenu()
            return true
        }

        guard isSupadriveSetupURL(url) else {
            lastMessage = "Supadrive link is not supported. Open a Supadrive team invite link."
            SupadriveAppLog.append("unsupported supadrive url received \(supadriveURLLogSummary(url))")
            showAccount()
            rebuildMenu()
            return true
        }

        guard let setupText = setupPayload(from: url) else {
            lastMessage = "Supadrive team invite link is missing its invite code."
            SupadriveAppLog.append("supadrive setup url missing setup payload \(supadriveURLLogSummary(url))")
            showSetup()
            rebuildMenu()
            return true
        }

        do {
            let message = try saveSetupText(setupText, source: "supadrive-url")
            let canAutoValidate = config.objectStorageConfigured && config.credentialReady
            lastMessage = canAutoValidate ? "\(message) Refreshing the file list next." : setupImportNextStepMessage(base: message)
            SupadriveAppLog.append("supadrive setup url imported objectStorageConfigured=\(config.objectStorageConfigured) credentialReady=\(config.credentialReady)")
            showSetup()
            rebuildMenu()
            if canAutoValidate {
                validateStorageAfterSetupImport()
            }
        } catch {
            lastMessage = "Supadrive invite link could not be imported."
            SupadriveAppLog.append("supadrive setup url import failed: \(error.localizedDescription)")
            showSetup()
            rebuildMenu()
        }
        return true
    }

    private func isSupadriveHomeURL(_ url: URL) -> Bool {
        let host = url.host?.lowercased() ?? ""
        if host == "home" {
            return true
        }
        let pathComponents = url.pathComponents.map { $0.lowercased() }
        return pathComponents.contains("home")
    }

    func isSupadriveSetupURL(_ url: URL) -> Bool {
        let host = url.host?.lowercased() ?? ""
        if host == "setup" || host == "join" {
            return true
        }
        let pathComponents = url.pathComponents.map { $0.lowercased() }
        if pathComponents.contains("setup") || pathComponents.contains("join") {
            return true
        }
        let queryItems = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        return firstQueryValue(in: queryItems, names: ["code", "setup", "payload", "text"]) != nil
    }

    private func setupPayload(from url: URL) -> String? {
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let queryItems = components?.queryItems ?? []
        if let queryPayload = firstQueryValue(in: queryItems, names: ["code", "setup", "payload", "text"]) {
            return queryPayload
        }
        if let fragment = url.fragment?.removingPercentEncoding?.trimmingCharacters(in: .whitespacesAndNewlines),
           !fragment.isEmpty {
            return fragment
        }
        if let fragment = url.fragment?.trimmingCharacters(in: .whitespacesAndNewlines), !fragment.isEmpty {
            return fragment
        }
        for component in url.pathComponents {
            let decoded = (component.removingPercentEncoding ?? component)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let lower = decoded.lowercased()
            guard !decoded.isEmpty, decoded != "/", lower != "setup", lower != "join" else {
                continue
            }
            return decoded
        }
        return nil
    }

    private func supadriveURLLogSummary(_ url: URL) -> String {
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let queryNames = (components?.queryItems ?? [])
            .map(\.name)
            .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            .sorted()
            .joined(separator: ",")
        return "host=\(url.host ?? "-") pathComponentCount=\(url.pathComponents.count) queryNames=\(queryNames.isEmpty ? "-" : queryNames) fragmentPresent=\((url.fragment ?? "").isEmpty ? "no" : "yes")"
    }

    func firstQueryValue(in queryItems: [URLQueryItem], names: [String]) -> String? {
        for name in names {
            if let value = queryItems.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty {
                return value
            }
        }
        return nil
    }

    @discardableResult
    func importWorkspaceFile(_ url: URL, validateAfterImport: Bool = false) -> Bool {
        do {
            let text = try String(contentsOf: url, encoding: .utf8)
            let message = try saveSetupText(text, source: url.path)
            let canAutoValidate = validateAfterImport && config.objectStorageConfigured && config.credentialReady
            lastMessage = canAutoValidate ? "\(message) Refreshing the file list next." : setupImportNextStepMessage(base: message)
            showSetup()
            rebuildMenu()
            if canAutoValidate {
                validateStorageAfterSetupImport()
            } else if validateAfterImport {
                SupadriveAppLog.append("invite file opened without auto-validation objectStorageConfigured=\(config.objectStorageConfigured) credentialReady=\(config.credentialReady)")
            }
            return true
        } catch {
            lastMessage = "File import failed. Open a Supadrive team invite or storage details file."
            SupadriveAppLog.append("setup artifact import failed path=\(url.path) error=\(error.localizedDescription)")
            showSetup()
            rebuildMenu()
            return false
        }
    }

    func setupImportNextStepMessage(base: String) -> String {
        if !config.objectStorageConfigured {
            return "\(base) This invite is missing storage details; open Settings and connect storage."
        }
        if !config.credentialReady {
            return "\(base) Add account access for this Mac, or open a trusted-Mac invite that includes scoped access."
        }
        if !config.hasCurrentStorageValidation {
            return "\(base) Supadrive will refresh the file list next."
        }
        return "\(base) Supadrive will connect the folder when ready."
    }

    func saveSetupText(_ text: String, source: String) throws -> String {
        do {
            let share = try SupadriveWorkspaceShareFile.read(from: text)
            let updated = share.applying(to: config).resolvedForCurrentBundle()
            try updated.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            SupadriveAppLog.append("workspace setup imported source=\(source) workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) device=\(config.deviceID)")
            return "Joined workspace \(config.workspace). Add account access, then connect Supadrive Folder."
        } catch {
            let setup = try SupadriveStorageSetupPasteParser.parse(text)
            let result = config.applying(storageSetup: setup)
            try result.config.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            SupadriveAppLog.append("storage setup imported source=\(source) applied=\(result.summary) hasCredentials=\(setup.credentials != nil) hasProfile=\(setup.profile != nil)")
            return result.controllerImportMessage(savedConfig: config)
        }
    }

    func validateStorageAfterSetupImport() {
        guard config.objectStorageConfigured, config.credentialReady else {
            SupadriveAppLog.append("setup import cannot auto-validate yet objectStorageConfigured=\(config.objectStorageConfigured) credentialReady=\(config.credentialReady)")
            return
        }
        validateStorageFromSetup(startAfterSuccess: true)
    }

    func requestCopyWorkspaceInvite() {
        do {
            let invite = try config.workspaceInviteText()
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(invite, forType: .string)
            lastMessage = "Supadrive team invite copied. It does not include secrets."
            SupadriveAppLog.append("workspace setup copied workspace=\(config.workspace) device=\(config.deviceID)")
            rebuildMenu()
        } catch {
            lastMessage = "Supadrive team invite copy failed: \(error.localizedDescription)"
            SupadriveAppLog.append("workspace setup copy failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }
    func validateStorageFromSetup() {
        validateStorageFromSetup(startAfterSuccess: false)
    }

    func validateStorageAndStartFromSetup() {
        validateStorageFromSetup(startAfterSuccess: true)
    }

    func prepareFilesystemRegistration() {
        lastMessage = "Preparing Supadrive Folder..."
        SupadriveAppLog.append("prepare filesystem requested")
        Task.detached {
            let result = Result { try SupadriveFSKitExtensionStatus.ensureRegisteredAndEnabled(resetFirst: false) }
            await MainActor.run {
                switch result {
                case .success:
                    self.refreshStatus(silent: true)
                    self.lastMessage = "Supadrive Folder access is ready."
                    SupadriveAppLog.append("prepare filesystem succeeded")
                    self.scheduleFilesystemApprovalWatch(reason: "prepare-filesystem")
                case .failure(let error):
                    self.lastMessage = SupadriveRuntime.userFacingMessage(for: error)
                    SupadriveAppLog.append("prepare filesystem failed error=\(self.lastMessage)")
                    self.scheduleFilesystemApprovalWatch(reason: "prepare-filesystem-failed")
                }
                self.rebuildMenu()
            }
        }
    }

    func repairFilesystemRegistration() {
        lastMessage = "Refreshing Supadrive Folder setup..."
        SupadriveAppLog.append("repair filesystem registration requested")
        Task.detached {
            let result = Result { try SupadriveFSKitExtensionStatus.ensureRegisteredAndEnabled(resetFirst: true) }
            await MainActor.run {
                switch result {
                case .success:
                    self.refreshStatus(silent: true)
                    self.lastMessage = "Supadrive Folder setup was refreshed."
                    SupadriveAppLog.append("repair filesystem registration succeeded")
                    self.scheduleFilesystemApprovalWatch(reason: "repair-filesystem")
                case .failure(let error):
                    self.lastMessage = SupadriveRuntime.userFacingMessage(for: error)
                    SupadriveAppLog.append("repair filesystem registration failed error=\(self.lastMessage)")
                    self.scheduleFilesystemApprovalWatch(reason: "repair-filesystem-failed")
                }
                self.rebuildMenu()
            }
        }
    }
}
