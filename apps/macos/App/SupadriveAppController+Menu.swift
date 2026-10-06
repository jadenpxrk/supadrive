import AppKit

@MainActor
extension SupadriveAppController {
    func installMenuBarItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "Supadrive"
        item.button?.toolTip = "Supadrive"
        statusItem = item
        installSpotlightHotKey()
        startStatusRefreshTimer()
        rebuildMenu()
    }

    func performProductLaunchFlow() {
        if config.openHomeOnLaunchValue || config.openSetupOnLaunch == true {
            SupadriveAppLog.append("opening Supadrive Home immediately on launch openHome=\(config.openHomeOnLaunchValue) openSetup=\(config.openSetupOnLaunch == true)")
            showAccount()
            didShowSetupOnLaunch = true
        }
        Task {
            await restoreAccountSessionOnLaunchIfPossible()
            refreshStatus(silent: true)
            autoConnectSupadriveIfReady(reason: "launch")
            performConfiguredLaunchAction()
        }
    }

    func closeWindows() {
        statusRefreshTimer?.invalidate()
        statusRefreshTimer = nil
        uploadProgressRefreshTask?.cancel()
        uploadProgressRefreshTask = nil
        filesystemApprovalWatchTask?.cancel()
        filesystemApprovalWatchTask = nil
        uninstallSpotlightHotKey()
        closeSpotlightWindow(restorePreviousApplication: false)
        statusWindow?.close()
        accountWindow?.close()
        preferencesWindow?.close()
        shareSetupWindow?.close()
    }

    func persistResolvedConfigIfNeeded() {
        do {
            let resolved = config.normalizedForSave()
            let resolvedData = try JSONEncoder.supadrive.encode(resolved)
            let currentData = try? Data(contentsOf: SupadriveAppConfig.defaultConfigURL)
            guard currentData != resolvedData else {
                return
            }
            try resolved.save()
            config = SupadriveAppConfig.load()
            SupadriveAppLog.append("persisted resolved config defaults mount=\(config.mountPath) engine=\(config.engineDisplayPath) metadataHelper=\(config.metadataHelperDisplayPath)")
        } catch {
            SupadriveAppLog.append("resolved config persistence skipped: \(error.localizedDescription)")
        }
    }

    func performConfiguredLaunchAction() {
        SupadriveAppLog.append("perform launch action=\(config.launchAction ?? "none") openHome=\(config.openHomeOnLaunchValue) openSpotlight=\(config.openSpotlightOnLaunch == true) openSetup=\(config.openSetupOnLaunch == true) startSupadriveOnLaunch=\(config.startSupadriveOnLaunchValue) openAtLogin=\(config.openAtLoginValue)")
        var openedExplicitLaunchSurface = false
        if shouldOpenFilesystemApprovalOnLaunch() {
            showFilesystemApproval()
            openedExplicitLaunchSurface = true
        }
        switch config.launchAction {
        case "start":
            continueSetupStartFlow()
        case "stop":
            stopSupadrive()
        case "restart":
            restartSupadrive()
        default:
            autoConnectSupadriveIfReady(reason: "configured-launch")
        }
        if config.openSpotlightOnLaunch == true {
            openSpotlight()
            openedExplicitLaunchSurface = true
        }
        if config.openSetupOnLaunch == true || (!didShowSetupOnLaunch && shouldOpenSetupOnLaunch()) {
            showAccount()
            didShowSetupOnLaunch = true
            openedExplicitLaunchSurface = true
        }
        if config.openFirstSpotlightResultOnLaunch == true {
            openFirstSpotlightResult()
            openedExplicitLaunchSurface = true
        }
        if config.validateConfigOnLaunch == true {
            validateConfigOnLaunch()
        }
        if config.openHomeOnLaunchValue && !didShowSetupOnLaunch && !openedExplicitLaunchSurface {
            showAccount()
        }
    }

    private func shouldOpenFilesystemApprovalOnLaunch() -> Bool {
        refreshStatus(silent: true, allowAutoConnect: false)
        guard config.workspaceConfigured,
              config.objectStorageConfigured,
              config.credentialReady,
              config.hasCurrentStorageValidation,
              SupadriveAppConfig.isUsableMountDirectory(self.config.productMountURL),
              !status.supadriveVolumeMounted,
              !status.mountedFilesystemMismatch else {
            return false
        }
        registerSupadriveFolderPermissionIfNeeded(reason: "launch-approval-check")
        let fskit = SupadriveFSKitExtensionStatus.detect()
        let shouldOpen = fskit.discovered && !fskit.ready
        if shouldOpen {
            SupadriveAppLog.append("opening Supadrive Folder approval on launch because Supadrive is discovered but not enabled electedMatchesBundled=\(fskit.electedMatchesBundled)")
        }
        return shouldOpen
    }

    private func shouldOpenSetupOnLaunch() -> Bool {
        registerSupadriveFolderPermissionIfNeeded(reason: "launch-check")
        let fskitReady = SupadriveFSKitExtensionStatus.detect().ready
        let needsAttention = config.needsSetupAttention(
            fskitReady: fskitReady,
            runtimeMounted: status.supadriveVolumeMounted,
            syncRunning: status.syncWatcherAlive
        )
        if needsAttention {
            SupadriveAppLog.append("opening Supadrive Home on launch because Supadrive needs attention fskitReady=\(fskitReady) mounted=\(status.mounted) sync=\(status.syncWatcherAlive)")
        }
        return needsAttention
    }

    func rebuildMenu() {
        let menu = NSMenu()
        menu.delegate = self
        menu.addItem(menuItem("Supadrive Home", #selector(showAccount)))
        let openFolderItem = menuItem("Open Supadrive Folder", #selector(openSupadriveFolder))
        openFolderItem.isEnabled = status.supadriveVolumeMounted
        menu.addItem(openFolderItem)
        let spotlight = menuItem("Supadrive Spotlight", #selector(openSpotlight))
        spotlight.keyEquivalent = " "
        spotlight.keyEquivalentModifierMask = [.option]
        spotlight.isEnabled = status.supadriveVolumeMounted || config.workspaceConfigured
        menu.addItem(spotlight)
        menu.addItem(menuItem("Settings", #selector(showPreferences)))
        menu.addItem(menuItem("Help & Support", #selector(showStatus)))
        menu.addItem(menuItem("Quit Supadrive", #selector(quit)))
        statusItem?.menu = menu
    }

    private var menuStatusTitle: String {
        if status.supadriveVolumeMounted && status.syncWatcherAlive {
            return "Supadrive Folder is connected"
        }
        if status.supadriveVolumeMounted {
            return "Supadrive Folder is connected"
        }
        if status.mountedFilesystemMismatch {
            return "Supadrive Folder needs repair"
        }
        if config.startBlockerMessage != nil {
            return "Open Supadrive Home"
        }
        return "Supadrive Folder is disconnected"
    }

    func menuItem(_ title: String, _ action: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        return item
    }

    @objc func openSupadriveFolder() {
        let path = status.mountPath.isEmpty ? config.mountPath : status.mountPath
        guard status.supadriveVolumeMounted else {
            lastMessage = status.mountedFilesystemMismatch ?
                "\(path) is \(status.volumeFileSystemType), not a Supadrive mount. Reconnect Supadrive Folder." :
                "Supadrive Folder is not connected yet. Open Supadrive Home to finish onboarding."
            showAccount()
            rebuildMenu()
            return
        }
        NSWorkspace.shared.open(URL(fileURLWithPath: path, isDirectory: true))
    }

    @objc private func openSupportFolder() {
        requestOpenSupportFolder()
    }

    @objc func showStatus() {
        refreshStatus()
        let view = SupadriveStatusView(controller: self)
        showWindow(
            existing: &statusWindow,
            title: "Help & Support",
            size: NSSize(width: 760, height: 560),
            view: view
        )
    }

    @objc func showAccount() {
        SupadriveAppLog.append("show Supadrive Home requested existingWindow=\(accountWindow != nil)")
        refreshStatus()
        requestRefreshTeamState(silent: true)
        let view = SupadriveAccountView(controller: self)
        showWindow(
            existing: &accountWindow,
            title: "Supadrive",
            size: NSSize(width: 1280, height: 780),
            view: view
        )
    }

    @objc func showFilesystemApproval() {
        refreshStatus(silent: true)
        scheduleFilesystemApprovalWatch(reason: "approval-window")
        let view = SupadriveFilesystemApprovalView(
            controller: self,
            fskitStatus: SupadriveFSKitExtensionStatus.detect(),
            preflightStatus: SupadrivePreflightStatus.snapshot(config: config),
            packageIntegrity: SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        )
        showWindow(
            existing: &filesystemApprovalWindow,
            title: "Enable Supadrive Folder",
            size: NSSize(width: 680, height: 560),
            view: view
        )
    }

    @objc func runHealthCheckFromMenu() {
        showStatus()
        requestRunHealthCheck()
    }

    @objc func showSetup() {
        SupadriveAppLog.append("show onboarding requested; routing to Supadrive Home")
        showAccount()
    }

    @objc func showShareSetup() {
        refreshStatus(silent: true)
        requestRefreshTeamState(silent: true)
        requestRefreshTeamInvites(silent: true)
        let view = SupadriveShareSetupView(controller: self)
        showWindow(
            existing: &shareSetupWindow,
            title: "Invite Teammate",
            size: NSSize(width: 640, height: 520),
            view: view
        )
    }

    func showFirstRunSetupIfNeeded() {
        let fskit = SupadriveFSKitExtensionStatus.detect()
        guard config.needsSetupAttention(fskitReady: fskit.ready, runtimeMounted: status.supadriveVolumeMounted, syncRunning: status.syncWatcherAlive) else {
            return
        }
        didShowSetupOnLaunch = true
        showAccount()
    }

    private func restoreAccountSessionOnLaunchIfPossible() async {
        guard let token = SupadriveAccountSessionStore.token(deviceID: config.deviceID) else {
            SupadriveAppLog.append("account session restore skipped: no saved session")
            return
        }
        do {
            try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
            let response = try await SupadriveAccountBackendClient.restoreSession(
                baseURL: config.accountServiceBaseURL,
                deviceID: config.deviceID,
                sessionToken: token
            )
            guard let appConfig = response.appConfigs.first else {
                SupadriveAppLog.append("account session restore returned no app config")
                return
            }
            let updated = config.applying(accountInvite: appConfig).applyingAccountCredentialDefaults(previous: config)
            try updated.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            SupadriveAppLog.append("account session restored teams=\(response.teams.count) workspace=\(config.workspaceIDValue)")
            rebuildMenu()
            requestRefreshTeamState(silent: true)
        } catch {
            SupadriveAppLog.append("account session restore failed: \(error.localizedDescription)")
        }
    }

    @objc func showPreferences() {
        let view = SupadrivePreferencesView(config: config) { [weak self] updated in
            guard let self else { return }
            do {
                try updated.save()
                self.config = SupadriveAppConfig.load()
                let loginItemSynced = self.syncLoginItemPreference(silent: false)
                self.refreshStatus(silent: true)
                if loginItemSynced {
                    self.lastMessage = "Settings saved"
                }
                SupadriveAppLog.append("preferences saved bucket=\(updated.bucket) region=\(updated.region) endpointSet=\(!updated.endpointURLValue.isEmpty) prefix=\(updated.prefixValue) device=\(updated.deviceID) controlKey=\(updated.controlKey) credentialSource=\(updated.credentialSource) openAtLogin=\(updated.openAtLoginValue) startSupadriveOnLaunch=\(updated.startSupadriveOnLaunchValue) openHomeOnLaunch=\(updated.openHomeOnLaunchValue)")
                self.requestPublishWorkspaceStorage(silent: true)
            } catch {
                self.lastMessage = "Settings save failed: \(error.localizedDescription)"
                SupadriveAppLog.append("preferences save failed: \(error.localizedDescription)")
            }
        } onStart: { [weak self] in
            self?.requestContinueSetupStart()
        }
        showWindow(
            existing: &preferencesWindow,
            title: "Supadrive Settings",
            size: NSSize(width: 760, height: 640),
            view: view
        )
    }

    @objc func joinWorkspace() {
        chooseSetupFile(validateAfterImport: false)
    }

    @objc func pasteSupadriveSetup() {
        requestPasteSetupAndStart()
    }

    func chooseSetupFile(validateAfterImport: Bool) {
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
        importWorkspaceFile(url, validateAfterImport: validateAfterImport)
    }

    @objc func exportWorkspaceFileFromMenu() {
        do {
            guard config.workspaceConfigured && config.objectStorageConfigured else {
                lastMessage = "Create or join a Supadrive team before exporting a team invite."
                showAccount()
                rebuildMenu()
                return
            }
            let share = SupadriveWorkspaceShareFile(config: config)
            let panel = NSSavePanel()
            panel.title = "Export Supadrive Team Invite"
            panel.prompt = "Export"
            panel.nameFieldStringValue = share.defaultFilename
            panel.allowedContentTypes = [.supadriveSetup, .supadriveWorkspace]
            guard panel.runModal() == .OK, let url = panel.url else {
                return
            }
            try share.write(to: url)
            lastMessage = "Exported Supadrive team invite. It does not include secrets."
            SupadriveAppLog.append("supadrive setup exported from menu path=\(url.path) workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue)")
            rebuildMenu()
        } catch {
            lastMessage = "Supadrive team invite export failed: \(error.localizedDescription)"
            SupadriveAppLog.append("supadrive setup export from menu failed error=\(error.localizedDescription)")
            rebuildMenu()
        }
    }
    @objc func quit() {
        NSApplication.shared.terminate(nil)
    }

}
