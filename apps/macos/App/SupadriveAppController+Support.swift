import AppKit

@MainActor
extension SupadriveAppController {
    func validateConfigOnLaunch() {
        Task.detached { [config] in
            let result = Result { try SupadriveConfigValidator.validate(config: config) }
            await MainActor.run {
                switch result {
                case .success(let output):
                    SupadriveAppLog.append("config validation succeeded credentialSource=\(config.credentialSource) \(SupadriveConfigValidator.summary(output: output))")
                case .failure(let error):
                    SupadriveAppLog.append("config validation failed: \(SupadriveRuntime.userFacingMessage(for: error))")
                }
            }
        }
    }

    @objc func exportDiagnostics() {
        refreshStatus(silent: true)
        let fskit = SupadriveFSKitExtensionStatus.detect()
        let diagnostics = SupadriveProcessDiagnostics.snapshot(expectedWatcherPID: status.syncWatcherPID)
        do {
            let preflight = SupadrivePreflightStatus.snapshot(config: config)
            let report = SupadriveDiagnosticsReport.make(
                config: config,
                runtimeStatus: status,
                fskitStatus: fskit,
                preflightStatus: preflight,
                processDiagnostics: diagnostics
            )
            let url = try SupadriveDiagnosticsReport.write(report)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(report, forType: .string)
            lastMessage = "Support report copied and saved to \(url.path)"
            SupadriveAppLog.append("diagnostics exported path=\(url.path)")
            NSWorkspace.shared.activateFileViewerSelecting([url])
            rebuildMenu()
        } catch {
            lastMessage = "Support report failed: \(error.localizedDescription)"
            SupadriveAppLog.append("diagnostics export failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    @objc private func copySupportSummary() {
        requestCopySupportSummary()
    }

    @objc func exportProductCheck() {
        refreshStatus(silent: true)
        let fskit = SupadriveFSKitExtensionStatus.detect()
        let diagnostics = SupadriveProcessDiagnostics.snapshot(expectedWatcherPID: status.syncWatcherPID)
        do {
            let preflight = SupadrivePreflightStatus.snapshot(config: config)
            let report = SupadriveProductCheckReport.make(
                config: config,
                runtimeStatus: status,
                fskitStatus: fskit,
                preflightStatus: preflight,
                processDiagnostics: diagnostics
            )
            let url = try SupadriveProductCheckReport.write(report)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(report, forType: .string)
            lastMessage = "Support report copied and saved to \(url.path)"
            SupadriveAppLog.append("support report exported path=\(url.path)")
            NSWorkspace.shared.activateFileViewerSelecting([url])
            rebuildMenu()
        } catch {
            lastMessage = "Support report export failed: \(error.localizedDescription)"
            SupadriveAppLog.append("support report export failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    @objc func exportStreamingCheck() {
        refreshStatus(silent: true)
        guard status.supadriveVolumeMounted else {
            lastMessage = "Supadrive Folder must be ready before saving a playback report."
            rebuildMenu()
            return
        }
        let fskit = SupadriveFSKitExtensionStatus.detect()
        let diagnostics = SupadriveProcessDiagnostics.snapshot(expectedWatcherPID: status.syncWatcherPID)
        do {
            let preflight = SupadrivePreflightStatus.snapshot(config: config)
            let report = SupadriveProductCheckReport.make(
                config: config,
                runtimeStatus: status,
                fskitStatus: fskit,
                preflightStatus: preflight,
                processDiagnostics: diagnostics,
                includeStreamingCheck: true
            )
            let url = try SupadriveProductCheckReport.write(report, prefix: "Supadrive-Playback-Report")
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(report, forType: .string)
            lastMessage = "Streaming report copied and saved to \(url.path)"
            SupadriveAppLog.append("streaming report exported path=\(url.path)")
            NSWorkspace.shared.activateFileViewerSelecting([url])
            rebuildMenu()
        } catch {
            lastMessage = "Streaming report export failed: \(error.localizedDescription)"
            SupadriveAppLog.append("streaming report export failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    @objc private func copyMediaValidationChecklist() {
        requestCopyMediaValidationChecklist()
    }

    @objc private func copySetupRequest() {
        requestCopySetupRequest()
    }

    @objc private func openFilesystemApproval() {
        showFilesystemApproval()
    }

	    @objc func exportPortableSetupFileFromMenu() {
	        do {
	            guard config.objectStorageConfigured else {
	                lastMessage = "Connect Supadrive Storage before creating a trusted-Mac invite."
	                showSetup()
	                rebuildMenu()
	                return
	            }
	            guard config.canExportPortableSetup else {
	                lastMessage = "Save scoped account access to Keychain before creating a trusted-Mac invite."
	                showSetup()
	                rebuildMenu()
	                return
	            }
	            let panel = NSSavePanel()
	            panel.title = "Export Trusted-Mac Invite"
	            panel.prompt = "Export"
	            panel.nameFieldStringValue = "Supadrive-\(SupadriveAppConfig.slugify(config.workspace))-trusted-mac.supadrive-setup"
	            panel.allowedContentTypes = [.supadriveSetup]
	            guard panel.runModal() == .OK, let url = panel.url else {
	                return
	            }
	            let text = try config.portableSetupText(includeCredentials: true)
	            try text.write(to: url, atomically: true, encoding: .utf8)
	            lastMessage = "Exported trusted-Mac invite. It contains scoped account access; delete it after importing on the other Mac."
	            SupadriveAppLog.append("mac setup exported from menu path=\(url.path) workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue)")
	            rebuildMenu()
	        } catch {
	            lastMessage = "Trusted-Mac invite export failed: \(error.localizedDescription)"
	            SupadriveAppLog.append("mac setup export failed error=\(error.localizedDescription)")
	            rebuildMenu()
	        }
	    }

    @objc func copyPortableSetupLinkFromMenu() {
        requestCopyPortableSetupLink()
    }
    func requestOpenSupportFolder() {
        do {
            let supportURL = SupadriveAppConfig.defaultSupportURL
            try FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)
            NSWorkspace.shared.open(supportURL)
            lastMessage = "Opened Supadrive support folder."
            SupadriveAppLog.append("support folder opened path=\(supportURL.path)")
            rebuildMenu()
        } catch {
            lastMessage = "Could not open Supadrive support folder: \(error.localizedDescription)"
            SupadriveAppLog.append("support folder open failed error=\(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestShowPreferences() {
        showPreferences()
    }

	    func requestShowAccount() {
	        showAccount()
	    }

    func requestShowSetup() {
        showAccount()
    }

	    func requestShowStatus() {
	        showStatus()
	    }

	    func requestShowShareSetup() {
	        showShareSetup()
	    }

    func requestShowFilesystemApproval() {
        showFilesystemApproval()
    }

    func requestCheckFilesystemApproval() {
        refreshStatus(silent: true, allowAutoConnect: false)
        let fskitStatus = SupadriveFSKitExtensionStatus.detect()
        if status.supadriveVolumeMounted {
            let path = status.mountPath.isEmpty ? config.mountPath : status.mountPath
            lastMessage = "Supadrive Folder is ready at \(path)."
        } else if fskitStatus.ready {
            lastMessage = "Supadrive Folder access is enabled. Connecting Supadrive Folder..."
            autoConnectSupadriveIfReady(reason: "folder-approval-check")
        } else if fskitStatus.discovered {
            lastMessage = "Supadrive is visible to macOS, but folder access is not enabled yet. Open macOS Settings and enable Supadrive."
            scheduleFilesystemApprovalWatch(reason: "manual-check")
        } else {
            lastMessage = "Supadrive is not visible to macOS yet. Reopen Supadrive from /Applications, then check again."
            registerSupadriveFolderPermissionIfNeeded(reason: "manual-check")
            scheduleFilesystemApprovalWatch(reason: "manual-check")
        }
        rebuildMenu()
    }

    func requestJoinWorkspaceFromFile() {
        joinWorkspace()
    }

    func requestJoinWorkspaceFromFileAndStart() {
        chooseSetupFile(validateAfterImport: true)
    }

    func requestExportWorkspaceFile() {
        exportWorkspaceFileFromMenu()
    }

    func requestExportPortableSetupFile() {
        exportPortableSetupFileFromMenu()
    }

	    func requestCopyPortableSetupCode() {
	        do {
	            guard config.canExportPortableSetup else {
	                lastMessage = "Save scoped account access to Keychain before creating an invite for another Mac."
	                rebuildMenu()
	                return
	            }
	            let code = try config.portableSetupCode(includeCredentials: true)
	            NSPasteboard.general.clearContents()
	            NSPasteboard.general.setString(code, forType: .string)
	            lastMessage = "Copied Supadrive team invite for another Mac. It contains scoped account access; paste it on the other Mac, then clear the clipboard."
	            SupadriveAppLog.append("mac trusted-mac invite copied workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue)")
	            rebuildMenu()
	        } catch {
	            lastMessage = "Team invite copy failed: \(error.localizedDescription)"
	            SupadriveAppLog.append("mac trusted-mac invite copy failed error=\(error.localizedDescription)")
	            rebuildMenu()
	        }
	    }

	    func requestCopyPortableSetupLink() {
	        do {
	            guard config.canExportPortableSetup else {
	                lastMessage = "Save scoped account access to Keychain before copying a trusted-Mac invite link."
	                rebuildMenu()
	                return
	            }
	            let link = try config.portableSetupLink(includeCredentials: true)
	            NSPasteboard.general.clearContents()
	            NSPasteboard.general.setString(link, forType: .string)
	            lastMessage = "Copied trusted-Mac invite link. It contains scoped account access; open it on the other Mac, then clear the clipboard."
	            SupadriveAppLog.append("mac trusted-mac invite link copied workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue)")
	            rebuildMenu()
	        } catch {
	            lastMessage = "Trusted-Mac invite link copy failed: \(error.localizedDescription)"
	            SupadriveAppLog.append("mac trusted-mac invite link copy failed error=\(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestCopyTwoMacValidationChecklist() {
        refreshStatus(silent: true)
        let checklist = SupadriveTwoMacValidationChecklist.make(
            config: config,
            runtimeStatus: status,
            releaseReadiness: SupadriveReleaseReadinessStatus.snapshot()
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(checklist, forType: .string)
        lastMessage = "Copied second-Mac setup steps. It includes no secrets."
        SupadriveAppLog.append("second-mac setup steps copied workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) mounted=\(status.supadriveVolumeMounted) sync=\(status.syncWatcherAlive)")
        rebuildMenu()
    }

    func requestCopyMacInstallInstructions() {
        refreshStatus(silent: true)
        let instructions = SupadriveMacInstallInstructions.make(
            config: config,
            runtimeStatus: status,
            fskitStatus: SupadriveFSKitExtensionStatus.detect(),
            preflightStatus: SupadrivePreflightStatus.snapshot(config: config),
            releaseReadiness: SupadriveReleaseReadinessStatus.snapshot(),
            packageIntegrity: SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(instructions, forType: .string)
        lastMessage = "Copied Mac install instructions. They include no secrets."
        SupadriveAppLog.append("mac install instructions copied workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) mounted=\(status.supadriveVolumeMounted) sync=\(status.syncWatcherAlive)")
        rebuildMenu()
    }

    func requestCopySupportSummary() {
        refreshStatus(silent: true)
        let summary = SupadriveSupportSummary.make(
            config: config,
            runtimeStatus: status,
            fskitStatus: SupadriveFSKitExtensionStatus.detect(),
            preflightStatus: SupadrivePreflightStatus.snapshot(config: config),
            releaseReadiness: SupadriveReleaseReadinessStatus.snapshot(),
            packageIntegrity: SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL),
            healthCheckSummary: healthCheckSummary,
            lastMessage: lastMessage
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(summary, forType: .string)
        lastMessage = "Copied Supadrive support summary. It includes no secrets."
        SupadriveAppLog.append("support summary copied workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) mounted=\(status.supadriveVolumeMounted) sync=\(status.syncWatcherAlive)")
        rebuildMenu()
    }

    func requestCopyMediaValidationChecklist() {
        refreshStatus(silent: true)
        let checklist = SupadriveMediaValidationChecklist.make(
            config: config,
            runtimeStatus: status
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(checklist, forType: .string)
        lastMessage = "Copied media test steps. It does not fetch file contents."
        SupadriveAppLog.append("media validation checklist copied workspace=\(config.workspace) device=\(config.deviceID) mounted=\(status.supadriveVolumeMounted) namespaceFiles=\(status.namespaceFileCount)")
        rebuildMenu()
    }

    func requestCopySetupRequest() {
        refreshStatus(silent: true)
        let request = SupadriveSetupRequest.make(
            config: config,
            runtimeStatus: status,
            fskitStatus: SupadriveFSKitExtensionStatus.detect(),
            preflightStatus: SupadrivePreflightStatus.snapshot(config: config),
            packageIntegrity: SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(request, forType: .string)
        lastMessage = "Copied Supadrive team help request. It includes no secrets."
        SupadriveAppLog.append("setup request copied workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) device=\(config.deviceID)")
        rebuildMenu()
    }

    func requestCopyFilesystemApprovalGuide() {
        refreshStatus(silent: true)
        let guide = SupadriveFilesystemApprovalGuide.make(
            config: config,
            runtimeStatus: status,
            fskitStatus: SupadriveFSKitExtensionStatus.detect(),
            packageIntegrity: SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(guide, forType: .string)
        lastMessage = "Copied Supadrive folder setup steps. It includes no secrets."
        SupadriveAppLog.append("folder setup guide copied workspace=\(config.workspace) device=\(config.deviceID) mounted=\(status.supadriveVolumeMounted) sync=\(status.syncWatcherAlive)")
        rebuildMenu()
    }

    func requestOpenFilesystemApproval() {
        refreshStatus(silent: true)
        let guide = SupadriveFilesystemApprovalGuide.make(
            config: config,
            runtimeStatus: status,
            fskitStatus: SupadriveFSKitExtensionStatus.detect(),
            packageIntegrity: SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        )
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(guide, forType: .string)
        NSWorkspace.shared.open(SupadriveFilesystemApprovalGuide.settingsURL)
        lastMessage = "Opened macOS settings and copied Supadrive folder setup steps."
        SupadriveAppLog.append("folder setup settings opened workspace=\(config.workspace) device=\(config.deviceID) mounted=\(status.supadriveVolumeMounted) sync=\(status.syncWatcherAlive)")
        scheduleFilesystemApprovalWatch(reason: "system-settings")
        rebuildMenu()
    }
    func requestExportDiagnostics() {
        exportDiagnostics()
    }

    func requestExportProductCheck() {
        exportProductCheck()
    }

    func requestExportStreamingCheck() {
        exportStreamingCheck()
    }

    func requestRunHealthCheck() {
        guard !isHealthChecking else { return }
        refreshStatus(silent: true)
        isHealthChecking = true
        healthCheckSummary = "Checking Supadrive..."
        lastMessage = "Checking Supadrive..."
        rebuildMenu()

        let configSnapshot = config
        let statusSnapshot = status
        Task.detached {
            var issues: [String] = []
            var warnings: [String] = []
            var validationSummary = ""

            let preflight = SupadrivePreflightStatus.snapshot(config: configSnapshot)
            if !preflight.ready {
                issues.append(preflight.summary)
            }

            let fskit = SupadriveFSKitExtensionStatus.detect()
            let packageIntegrity = SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
            if !(fskit.ready || statusSnapshot.supadriveVolumeMounted) {
                if !packageIntegrity.ready {
                    issues.append("Installed Supadrive package is missing required folder permission signing: \(packageIntegrity.summary)")
                } else if fskit.discovered {
                    warnings.append("Supadrive Folder is visible to macOS. Let Supadrive finish folder setup first; if macOS rejects it, refresh Supadrive Folder access once, then enable File System Extensions.")
                } else {
                    issues.append("Supadrive Folder access is not registered.")
                }
            }

            if !configSnapshot.workspaceConfigured {
                issues.append("Workspace is not configured.")
            }
            if !configSnapshot.objectStorageConfigured {
                issues.append(configSnapshot.selectedStorageMode == .supadriveHosted ? "Supadrive team invite is not imported." : "Object storage is not configured.")
            }
            if !configSnapshot.credentialReady {
                issues.append("Account access is not ready for this Mac.")
            }

            if configSnapshot.objectStorageConfigured && configSnapshot.credentialReady {
                do {
                    let output = try SupadriveConfigValidator.validate(config: configSnapshot)
                    validationSummary = SupadriveConfigValidator.summary(output: output).nilIfEmpty ?? "File list refreshed; file downloads: 0"
                    var updated = configSnapshot.normalizedForSave()
                    updated.lastValidationAt = ISO8601DateFormatter().string(from: Date())
                    updated.lastValidationSummary = validationSummary
                    updated.lastValidationStorageSignature = updated.storageSignature
                    try updated.save()
                } catch {
                    issues.append("File list refresh failed: \(SupadriveRuntime.userFacingMessage(for: error))")
                }
            }

            if statusSnapshot.supadriveVolumeMounted && !statusSnapshot.syncWatcherAlive {
                issues.append("File updates are stopped.")
            }
            if statusSnapshot.supadriveVolumeMounted && !statusSnapshot.volumeSpaceHealthy {
                warnings.append("Supadrive folder free space could not be confirmed.")
            }
            if statusSnapshot.mountedFilesystemMismatch {
                issues.append("\(statusSnapshot.mountPath) is \(statusSnapshot.volumeFileSystemType), not a Supadrive mount.")
            }

            let release = SupadriveReleaseReadinessStatus.snapshot()
            if !release.buyerReady {
                warnings.append("Installed Supadrive package needs attention: \(release.title).")
            }

            let summary: String
            if issues.isEmpty {
                let validation = validationSummary.isEmpty ? "file list refresh not needed" : validationSummary
                summary = warnings.isEmpty ?
                    "Supadrive looks ready. \(validation)." :
                    "Supadrive can run. \(validation). Attention: \(warnings.joined(separator: " "))"
            } else {
                summary = "Needs attention: \(issues.joined(separator: " "))"
            }

            await MainActor.run {
                self.config = SupadriveAppConfig.load()
                self.refreshStatus(silent: true)
                self.healthCheckSummary = summary
                self.lastMessage = summary
                self.isHealthChecking = false
                self.rebuildMenu()
            }
        }
    }
}
