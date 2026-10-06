import AppKit

@MainActor
extension SupadriveAppController {
    @objc func startSupadrive() {
        do {
            if let blocker = startPreflightBlocker() {
                lastMessage = blocker
                SupadriveAppLog.append("start blocked: \(blocker)")
                showSetup()
                rebuildMenu()
                return
            }
            try SupadriveRuntime.startWithLaunchAgent(config: config, appURL: Bundle.main.bundleURL)
            lastMessage = "Connecting Supadrive Folder..."
            SupadriveAppLog.append("scheduled Supadrive folder start launch agent while Supadrive stays open")
            refreshStatusAfterRuntimeLaunch(action: "started")
        } catch {
            lastMessage = SupadriveRuntime.userFacingMessage(for: error)
            SupadriveAppLog.append("schedule Supadrive folder start failed error=\(lastMessage)")
            if SupadriveRuntime.isFilesystemPermissionError(error) {
                scheduleFilesystemApprovalWatch(reason: "start-permission-failed")
                showFilesystemApproval()
            }
            rebuildMenu()
        }
    }

    @objc func stopSupadrive() {
        runRuntimeInBackground("Stopping Supadrive") { [config] in
            try SupadriveRuntime.run(config: config, command: "stop")
        }
    }

    @objc func restartSupadrive() {
        do {
            if let blocker = startPreflightBlocker() {
                lastMessage = blocker
                SupadriveAppLog.append("restart blocked: \(blocker)")
                showSetup()
                rebuildMenu()
                return
            }
            _ = try? SupadriveRuntime.run(config: config, command: "stop")
            try SupadriveRuntime.startWithLaunchAgent(config: config, appURL: Bundle.main.bundleURL)
            lastMessage = "Reconnecting Supadrive Folder"
            SupadriveAppLog.append("scheduled Supadrive folder restart launch agent while Supadrive stays open")
            refreshStatusAfterRuntimeLaunch(action: "restarted")
        } catch {
            lastMessage = SupadriveRuntime.userFacingMessage(for: error)
            SupadriveAppLog.append("schedule Supadrive folder restart failed error=\(lastMessage)")
            if SupadriveRuntime.isFilesystemPermissionError(error) {
                scheduleFilesystemApprovalWatch(reason: "restart-permission-failed")
                showFilesystemApproval()
            }
            rebuildMenu()
        }
    }

    private func startPreflightBlocker() -> String? {
        if let blocker = config.startBlockerMessage {
            return blocker
        }
        let package = SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        if !package.ready {
            return "Installed Supadrive needs attention: \(package.summary)"
        }
        let preflight = SupadrivePreflightStatus.snapshot(config: config)
        if !preflight.ready {
            return preflight.summary
        }
        return nil
    }

    func autoConnectSupadriveIfReady(reason: String) {
        refreshStatus(silent: true, allowAutoConnect: false)
        registerSupadriveFolderPermissionIfNeeded(reason: reason)
        let fskitReady = SupadriveFSKitExtensionStatus.detect().ready
        guard !status.supadriveVolumeMounted,
              !status.mountedFilesystemMismatch,
              fskitReady,
              packageReadyForAutoConnect,
              config.workspaceConfigured,
              config.objectStorageConfigured,
              config.credentialReady,
              config.hasCurrentStorageValidation else {
            return
        }
        let signature = autoConnectSignature
        guard lastAutoConnectAttemptSignature != signature else {
            SupadriveAppLog.append("auto-connect Supadrive skipped duplicate reason=\(reason) signature=\(signature)")
            return
        }
        lastAutoConnectAttemptSignature = signature
        SupadriveAppLog.append("auto-connect Supadrive requested reason=\(reason) mount=\(config.mountPath)")
        continueSetupStartFlow()
    }

    func registerSupadriveFolderPermissionIfNeeded(reason: String) {
        guard shouldRegisterSupadriveFolderPermission else {
            SupadriveAppLog.append("Supadrive Folder permission registration skipped reason=\(reason) app is outside /Applications")
            return
        }
        let status = SupadriveFSKitExtensionStatus.detect()
        guard !status.electedMatchesBundled else {
            return
        }
        do {
            try SupadriveFSKitExtensionStatus.registerBundledExtension()
            SupadriveAppLog.append("Supadrive Folder permission registered reason=\(reason)")
        } catch {
            SupadriveAppLog.append("Supadrive Folder permission registration skipped reason=\(reason) error=\(error.localizedDescription)")
        }
    }

    private var shouldRegisterSupadriveFolderPermission: Bool {
        let appPath = Bundle.main.bundleURL.standardizedFileURL.path
        return appPath == "/Applications/Supadrive.app" || appPath.hasPrefix("/Applications/")
    }

    var autoConnectSignature: String {
        [
            config.deviceID,
            config.workspaceIDValue,
            config.fileSpaceIDValue,
            config.storageSignature,
            config.mountPath
        ].joined(separator: "|")
    }

    var packageReadyForAutoConnect: Bool {
        SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL).ready &&
            SupadrivePreflightStatus.snapshot(config: config).ready
    }

    func requestStartSupadrive() {
        startSupadrive()
    }

    func requestPrepareSupadriveFolderAndStart() {
        prepareSupadriveFolderAndStart()
    }

    func requestContinueSetupStart() {
        continueSetupStartFlow()
    }

    func requestStopSupadrive() {
        stopSupadrive()
    }

    func requestRestartSupadrive() {
        restartSupadrive()
    }

    func requestOpenSupadriveFolder() {
        openSupadriveFolder()
    }

    func prepareSupadriveFolderMountpoint() {
        lastMessage = "Preparing Supadrive Folder..."
        SupadriveAppLog.append("prepare product mountpoint requested")
        let displayName = config.volumeDisplayName
        Task.detached {
            let result = Result { try SupadriveMountpointRepair.prepareProductMountpoint(displayName: displayName) }
            await MainActor.run {
                switch result {
                case .success:
                    self.refreshStatus(silent: true)
                    self.lastMessage = "Supadrive Folder is ready."
                    SupadriveAppLog.append("prepare product mountpoint succeeded")
                case .failure(let error):
                    self.lastMessage = SupadriveRuntime.userFacingMessage(for: error)
                    SupadriveAppLog.append("prepare product mountpoint failed error=\(self.lastMessage)")
                }
                self.rebuildMenu()
            }
        }
    }

    func continueSetupStartFlow() {
        refreshStatus(silent: true)
        if status.supadriveVolumeMounted {
            let path = status.mountPath.isEmpty ? config.mountPath : status.mountPath
            lastMessage = "Supadrive is already running at \(path)"
            rebuildMenu()
            return
        }
        if !SupadriveAppConfig.isUsableMountDirectory(self.config.productMountURL) {
            prepareSupadriveFolderAndStart()
            return
        }
        startSupadrive()
    }

    func prepareSupadriveFolderAndStart() {
        lastMessage = "Preparing Supadrive Folder..."
        SupadriveAppLog.append("prepare product mountpoint and start requested")
        let displayName = config.volumeDisplayName
        Task.detached {
            let result = Result { try SupadriveMountpointRepair.prepareProductMountpoint(displayName: displayName) }
            await MainActor.run {
                switch result {
                case .success:
                    self.refreshStatus(silent: true)
                    SupadriveAppLog.append("prepare product mountpoint and start succeeded; starting Supadrive")
                    self.startSupadrive()
                case .failure(let error):
                    self.lastMessage = SupadriveRuntime.userFacingMessage(for: error)
                    SupadriveAppLog.append("prepare product mountpoint and start failed error=\(self.lastMessage)")
                    self.rebuildMenu()
                }
            }
        }
    }

    func validateStorageFromSetup(startAfterSuccess: Bool) {
        guard config.objectStorageConfigured else {
            lastMessage = config.selectedStorageMode == .supadriveHosted ?
                "Join a Supadrive team before connecting the folder." :
                "Add storage details in Settings before connecting the folder."
            SupadriveAppLog.append("setup validation blocked: storage details missing")
            rebuildMenu()
            return
        }
        guard config.credentialReady else {
            lastMessage = config.selectedStorageMode == .supadriveHosted ?
                "Add this Mac's Supadrive team access before connecting the folder." :
                "Choose an account access method in Settings before connecting the folder."
            SupadriveAppLog.append("setup validation blocked: credentials missing mode=\(config.selectedCredentialMode.rawValue)")
            rebuildMenu()
            return
        }
        lastMessage = startAfterSuccess ? "Preparing Supadrive Folder..." : "Refreshing file list..."
        SupadriveAppLog.append("setup validation started credentialSource=\(config.credentialSource) startAfterSuccess=\(startAfterSuccess)")
        Task.detached { [config] in
            let result = Result { try SupadriveConfigValidator.validate(config: config) }
            await MainActor.run {
                switch result {
                case .success(let output):
                    var updated = config.normalizedForSave()
                    updated.lastValidationAt = ISO8601DateFormatter().string(from: Date())
                    updated.lastValidationSummary = SupadriveConfigValidator.summary(output: output).nilIfEmpty ?? "File list refreshed; file downloads: 0"
                    updated.lastValidationStorageSignature = updated.storageSignature
                    do {
                        try updated.save()
                        self.config = SupadriveAppConfig.load()
                        self.refreshStatus(silent: true)
                        self.lastMessage = startAfterSuccess ? "Supadrive Folder is ready to connect." : "File list refreshed: \(updated.lastValidationSummaryValue)"
                        SupadriveAppLog.append("setup validation succeeded credentialSource=\(updated.credentialSource) \(updated.lastValidationSummaryValue)")
                        if startAfterSuccess {
                            self.continueSetupStartFlow()
                            return
                        }
                    } catch {
                        self.lastMessage = "File list refreshed, but saving refresh status failed: \(error.localizedDescription)"
                        SupadriveAppLog.append("setup validation save failed: \(error.localizedDescription)")
                    }
                case .failure(let error):
                    let message = SupadriveRuntime.userFacingMessage(for: error)
                    self.lastMessage = "File list refresh failed: \(message)"
                    SupadriveAppLog.append("setup validation failed: \(message)")
                }
                self.rebuildMenu()
            }
        }
    }

}
