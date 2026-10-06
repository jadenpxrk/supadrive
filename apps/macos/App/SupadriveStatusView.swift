import AppKit
import SwiftUI

struct SupadriveStatusView: View {
    @ObservedObject var controller: SupadriveAppController

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Help & Support")
                    .font(.title2)
                    .fontWeight(.semibold)
                Spacer()
                Button(controller.isHealthChecking ? "Checking..." : "Run Health Check") {
                    controller.requestRunHealthCheck()
                }
                .disabled(controller.isHealthChecking)
                Button(controller.status.supadriveVolumeMounted ? "Open Supadrive Folder" : "Open Supadrive Home") {
                    controller.status.supadriveVolumeMounted ? controller.requestOpenSupadriveFolder() : controller.requestShowAccount()
                }
                .disabled(false)
                Button("Refresh") {
                    controller.refreshStatus()
                }
            }
            productSummaryView
            if shouldShowBusyStopRecovery {
                busyStopRecoveryView
            }
            Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 8) {
                statusRow("Latest check", controller.healthCheckSummary)
                statusRow("Supadrive Folder", controller.status.supadriveVolumeMounted ? "Mounted" : (controller.status.mountedFilesystemMismatch ? "Wrong filesystem" : "Not mounted"))
                statusRow("File updates", controller.status.syncWatcherAlive ? "Running" : "Stopped")
                statusRow("Status updated", controller.lastStatusRefreshText)
                statusRow("Workspace", controller.config.workspace)
                statusRow("Storage", storageStatusTitle)
                statusRow("Workspace access", storageConnectionSummary)
                statusRow("Account access", credentialStatusSummary)
                statusRow("File list refresh", controller.config.hasCurrentStorageValidation ? controller.config.lastValidationAtValue : "Not current")
                statusRow("Supadrive Spotlight", controller.spotlightShortcutStatus)
                statusRow("Open at login", SupadriveLoginItem.statusText(config: controller.config, appURL: Bundle.main.bundleURL))
                statusRow("Auto-connect", "Automatic after setup")
                statusRow("Plan", controller.config.planNameValue)
                statusRow("Quota", controller.config.quotaText)
                statusRow("Folder path", controller.status.displayMountPath(configuredPath: controller.config.mountPath))
                statusRow("Folder free space", controller.status.displayVolumeSpace)
                statusRow("Files", "\(controller.status.namespaceFileCount)")
                statusRow("Local storage used", controller.status.displayCacheSize)
                statusRow("Pending uploads", controller.status.displayPendingUploads)
                statusRow("Last update", controller.status.displayLastSync)
            }
            DisclosureGroup("Troubleshooting") {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Use these when Supadrive gets stuck or you need to check playback behavior. Support reports are secret-free unless explicitly noted, and the support report checks the Supadrive file list only.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Button("Disconnect Supadrive Folder") {
                                controller.requestStopSupadrive()
                            }
                            .disabled(!controller.status.supadriveVolumeMounted && !controller.status.syncWatcherAlive)
                            Button("Reconnect Supadrive Folder") {
                                controller.requestRestartSupadrive()
                            }
                            .disabled(controller.config.startBlockerMessage != nil)
                            Button("Open Supadrive Folder Help") {
                                controller.requestOpenFilesystemApproval()
                            }
                            .help("Open macOS settings and copy the short Supadrive folder steps.")
                        }
                        HStack {
                            Button("Save Support Report") {
                                controller.requestExportProductCheck()
                            }
                            .help("Reads the Supadrive file list only; does not read file contents.")
                            Button("Save Playback Report") {
                                controller.requestExportStreamingCheck()
                            }
                            .disabled(!controller.status.supadriveVolumeMounted || controller.status.namespaceFileCount == 0)
                            .help("Intentionally reads small beginning, middle, and end ranges through Supadrive.")
                            Button("Copy Playback Steps") {
                                controller.requestCopyMediaValidationChecklist()
                            }
                            .help("Native playback check steps; no file contents are read until you open the file yourself.")
                        }
                        HStack {
                            Button("Copy Support Summary") {
                                controller.requestCopySupportSummary()
                            }
                            .help("Short secret-free summary of this Mac's current Supadrive blocker and next step.")
                            Button("Open Support Folder") {
                                controller.requestOpenSupportFolder()
                            }
                            .help("Open Supadrive support files and exported reports in Finder.")
                            Button("Repair Spotlight Shortcut") {
                                controller.requestRepairSpotlightShortcut()
                            }
                            .help("Register Option+Space again if macOS stops sending Supadrive the shortcut.")
                        }
                    }
                }
            }
            DisclosureGroup("Support Details") {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 8) {
                    statusRow("File updates", controller.status.syncWatcherAlive ? "Running" : "Stopped")
                    statusRow("Supadrive file list", workspaceListingSummary)
                    statusRow("Local storage used", controller.status.displayCacheLocation)
                    statusRow("Pending uploads", controller.status.displayPendingUploads)
                    statusRow("Playback requests", controller.status.displayPlaybackPriority)
                    statusRow("Supadrive folder readiness", supadriveServiceSummary)
                    statusRow("This Mac", currentMacDisplayName)
                    statusRow("This Mac access", workspaceSetupSummary)
                    statusRow("Workspace", workspaceIdentitySummary)
                    statusRow("Installed Supadrive", releaseReadiness.title)
                    statusRow("Package status", releaseReadiness.buyerReady ? "Ready" : "Needs attention")
                    statusRow("Folder type", folderTypeSummary)
                }
            }
            Text(controller.lastMessage)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(.secondary)
                .lineLimit(3)
            Spacer()
        }
        .padding(20)
    }

    private var shouldShowBusyStopRecovery: Bool {
        let message = controller.lastMessage.lowercased()
        return message.contains("could not stop because a file is open") ||
            message.contains("macos still reports the folder as busy")
    }

    private var busyStopRecoveryView: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: "lock.open.trianglebadge.exclamationmark")
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(.orange)
                .frame(width: 36)
            VStack(alignment: .leading, spacing: 6) {
                Text("Close apps using Supadrive files")
                    .font(.headline)
                Text(controller.lastMessage)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                HStack {
                    Button("Try Again") {
                        controller.requestStopSupadrive()
                    }
                    Button("Open Supadrive Folder") {
                        controller.requestOpenSupadriveFolder()
                    }
                    .disabled(!controller.status.supadriveVolumeMounted)
                    Button("Refresh Status") {
                        controller.refreshStatus()
                    }
                }
            }
            Spacer(minLength: 12)
        }
        .padding(14)
        .background(Color.orange.opacity(0.11), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(Color.orange.opacity(0.25), lineWidth: 1)
        )
    }

    private var productSummaryView: some View {
        let summary = productSummary
        return HStack(alignment: .top, spacing: 14) {
            Image(systemName: summary.symbol)
                .font(.system(size: 30, weight: .semibold))
                .foregroundStyle(summary.tint)
                .frame(width: 38)
            VStack(alignment: .leading, spacing: 5) {
                Text(summary.title)
                    .font(.headline)
                Text(summary.detail)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
            Spacer(minLength: 12)
            if let actionTitle = summary.actionTitle {
                Button(actionTitle) {
                    runProductSummaryAction(summary.action)
                }
            }
        }
        .padding(14)
        .background(summary.tint.opacity(0.11), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(summary.tint.opacity(0.22), lineWidth: 1)
        )
    }

    private func statusRow(_ title: String, _ value: String) -> some View {
        GridRow {
            Text(title)
                .foregroundStyle(.secondary)
            Text(value.isEmpty ? "-" : value)
                .font(.system(.body, design: .monospaced))
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
        }
    }

    private var storageStatusTitle: String {
        switch controller.config.selectedStorageMode {
        case .supadriveHosted:
            return controller.config.planNameValue
        case .bringYourOwn:
            return "Custom Storage"
        }
    }

    private var storageConnectionSummary: String {
        let config = controller.config
        switch config.selectedStorageMode {
        case .supadriveHosted:
            if config.objectStorageConfigured {
                return "Connected through Supadrive team"
            }
            return "Join a Supadrive team"
        case .bringYourOwn:
            if config.objectStorageConfigured {
                return ([config.selectedStorageProvider.title, config.bucket, config.region].filter { !$0.isEmpty }).joined(separator: " / ")
            }
            return "Storage needed"
        }
    }

    private var credentialStatusSummary: String {
        let config = controller.config
        switch config.selectedStorageMode {
        case .supadriveHosted:
            return config.credentialReady ? "Saved in Keychain for this Mac" : "Add Supadrive team access"
        case .bringYourOwn:
            switch config.selectedCredentialMode {
            case .accessKeys:
                return config.credentialReady ? "Account access saved in Keychain" : "Account access needed"
            case .localProfile:
                return config.credentialReady ? "Using access source \(config.profileValue)" : "Access source needed"
            case .defaultChain:
                return "Using automatic account access"
            }
        }
    }

    private var currentMacDisplayName: String {
        Host.current().localizedName ?? "This Mac"
    }

    private var workspaceListingSummary: String {
        let status = controller.status
        guard status.namespaceMetadataLoaded else {
            return "Not loaded"
        }
        let size = status.displayNamespaceLogicalSize
        return "\(status.namespaceFileCount) file\(status.namespaceFileCount == 1 ? "" : "s"), \(size)"
    }

    private var supadriveServiceSummary: String {
        if controller.config.engineDisplayPath == "Bundled in Supadrive" {
            return "Included with Supadrive"
        }
        if FileManager.default.isExecutableFile(atPath: controller.config.runtimeBinaryPath) {
            return "Available"
        }
        return "Missing from app bundle"
    }

    private var workspaceSetupSummary: String {
        controller.config.workspaceConfigured ? "Private team settings saved for this Mac" : "Team needed"
    }

    private var workspaceIdentitySummary: String {
        controller.config.workspaceIDValue.isEmpty ? "Managed by Supadrive" : "Workspace ready"
    }

    private var folderTypeSummary: String {
        if controller.status.supadriveVolumeMounted {
            return "Supadrive"
        }
        return controller.status.volumeFileSystemType.isEmpty ? "-" : controller.status.volumeFileSystemType
    }

    private enum ProductSummaryAction {
        case openFolder
        case start
        case restart
        case setup
        case filesystemApproval
        case preferences
        case validateAndStart
        case healthCheck
        case none
    }

    private struct ProductSummary {
        var symbol: String
        var title: String
        var detail: String
        var tint: Color
        var actionTitle: String?
        var action: ProductSummaryAction
    }

    private var productSummary: ProductSummary {
        let status = controller.status
        let config = controller.config
        let mountPath = status.displayMountPath(configuredPath: config.mountPath)
        let preflight = SupadrivePreflightStatus.snapshot(config: config)
        let packageIntegrity = SupadrivePackageIntegrityStatus.snapshot(appURL: Bundle.main.bundleURL)
        let folderAccess = SupadriveFSKitExtensionStatus.detect()

        if status.supadriveVolumeMounted && status.syncWatcherAlive {
            return ProductSummary(
                symbol: "checkmark.circle.fill",
                title: "Supadrive Folder is connected",
                detail: "Files are available at \(mountPath). File updates are active and Supadrive Spotlight searches the local file list without opening files.",
                tint: .green,
                actionTitle: "Open Supadrive Folder",
                action: .openFolder
            )
        }
        if status.supadriveVolumeMounted {
            return ProductSummary(
                symbol: "exclamationmark.triangle.fill",
                title: "Supadrive Folder is connected, but file updates are paused",
                detail: "Refresh Supadrive Folder to resume file updates.",
                tint: .orange,
                actionTitle: "Reconnect Supadrive Folder",
                action: .restart
            )
        }
        if status.mountedFilesystemMismatch {
            return ProductSummary(
                symbol: "exclamationmark.triangle.fill",
                title: "Supadrive Folder needs repair",
                detail: "\(mountPath) is currently \(status.volumeFileSystemType), not a Supadrive folder.",
                tint: .orange,
                actionTitle: "Repair Supadrive Folder",
                action: .restart
            )
        }
        if !packageIntegrity.ready {
            return ProductSummary(
                symbol: "shippingbox.fill",
                title: "Installed Supadrive package needs a signing fix",
                detail: "\(packageIntegrity.summary) Install a fixed Supadrive package before enabling Supadrive Folder access or refreshing Supadrive Folder.",
                tint: .orange,
                    actionTitle: "Run Health Check",
                action: .healthCheck
            )
        }
        if !preflight.ready {
            return ProductSummary(
                symbol: "wrench.and.screwdriver.fill",
                title: "This Mac needs attention",
                detail: preflight.summary,
                tint: .orange,
	                actionTitle: "Open Supadrive Home",
                action: .setup
            )
        }
        if !config.workspaceConfigured {
            let title = config.selectedStorageMode == .supadriveHosted ? "Join your Supadrive team" : "Join or create a Supadrive team"
            let detail = config.selectedStorageMode == .supadriveHosted ?
                "Join with a Supadrive team invite." :
                "Join with a Supadrive team invite, or create a team after storage is connected."
            return ProductSummary(
                symbol: "person.2.badge.plus.fill",
                title: title,
                detail: detail,
                tint: .accentColor,
                actionTitle: "Open Supadrive Home",
                action: .setup
            )
        }
        if config.fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            config.fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return ProductSummary(
                symbol: "externaldrive.badge.plus",
                title: "Create your first filespace",
                detail: "Choose a filespace for this Mac. Supadrive connects \(mountPath) after the filespace is ready.",
                tint: .accentColor,
                actionTitle: "Open Supadrive Home",
                action: .setup
            )
        }
        if !config.objectStorageConfigured || !config.credentialReady {
            if config.selectedStorageMode == .supadriveHosted {
                return ProductSummary(
                    symbol: "key.fill",
                    title: "Join Supadrive team storage",
                    detail: "Join this Mac to the team filespace and save scoped access in Keychain.",
                    tint: .accentColor,
                    actionTitle: "Open Supadrive Home",
                    action: .setup
                )
            }
            return ProductSummary(
                symbol: "key.fill",
                title: "Connect storage",
                detail: "Add provider details and scoped access. Secrets are stored in Keychain, not local settings.",
                tint: .accentColor,
                actionTitle: "Settings",
                action: .preferences
            )
        }
        if !config.hasCurrentStorageValidation {
            return ProductSummary(
                symbol: "bolt.horizontal.circle.fill",
                title: "Connect this filespace",
                detail: "Supadrive prepares the file list, then connects \(mountPath). This does not open files or download contents.",
                tint: .accentColor,
                actionTitle: "Connect Supadrive Folder",
                action: .validateAndStart
            )
        }
        if releaseReadiness.title.localizedCaseInsensitiveContains("Package needs") {
            return ProductSummary(
                symbol: "shippingbox.fill",
                title: "Installed package needs attention",
                detail: releaseReadiness.summary,
                tint: .orange,
                    actionTitle: "Run Health Check",
                action: .healthCheck
            )
        }
        if !folderAccess.ready {
            return ProductSummary(
                symbol: "externaldrive.fill.badge.exclamationmark",
                title: "Enable Supadrive Folder",
                detail: folderAccess.discovered ?
                    "macOS can see Supadrive, but Supadrive Folder access is not enabled yet. Enable Supadrive once, then Supadrive connects \(mountPath) automatically." :
                    "macOS has not registered Supadrive Folder access yet. Open Supadrive Home so Supadrive can refresh the installed folder component.",
                tint: .accentColor,
                actionTitle: "Enable Supadrive Folder",
                action: .filesystemApproval
            )
        }
        return ProductSummary(
            symbol: "play.circle.fill",
            title: "Supadrive is ready",
            detail: "Workspace, filespace, and this Mac's access are ready. Supadrive will connect the folder automatically.",
            tint: .accentColor,
            actionTitle: "Connect Supadrive Folder",
            action: .start
        )
    }

    private func runProductSummaryAction(_ action: ProductSummaryAction) {
        switch action {
        case .openFolder:
            controller.requestOpenSupadriveFolder()
        case .start:
            controller.requestStartSupadrive()
        case .restart:
            controller.requestRestartSupadrive()
        case .setup:
            controller.requestShowAccount()
        case .filesystemApproval:
            controller.requestShowFilesystemApproval()
        case .preferences:
            controller.requestShowPreferences()
        case .validateAndStart:
            controller.validateStorageAndStartFromSetup()
        case .healthCheck:
            controller.requestRunHealthCheck()
        case .none:
            break
        }
    }

    private var releaseReadiness: SupadriveReleaseReadinessStatus {
        SupadriveReleaseReadinessStatus.snapshot()
    }
}

struct SupadriveOnboardingStreamGraphic: View {
    let active: Bool
    let ready: Bool

    private var accent: Color {
        ready ? .green : .accentColor
    }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(accent.opacity(0.12))

            HStack(spacing: 10) {
                endpoint(systemName: "icloud.fill")
                streamTrack
                endpoint(systemName: "folder.fill")
            }
            .padding(.horizontal, 10)
        }
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(accent.opacity(0.22), lineWidth: 1)
        )
        .accessibilityHidden(true)
    }

    private func endpoint(systemName: String) -> some View {
        ZStack {
            Circle()
                .fill(Color(nsColor: .controlBackgroundColor))
                .shadow(color: Color.black.opacity(0.08), radius: 5, y: 2)
            Image(systemName: systemName)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(accent)
        }
        .frame(width: 30, height: 30)
    }

    private var streamTrack: some View {
        ZStack {
            Capsule()
                .fill(accent.opacity(0.18))
                .frame(height: 4)

            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(accent)
                    .frame(width: 6, height: 6)
                    .offset(x: active ? 16 : -16)
                    .opacity(active ? 0.95 : 0.35)
                    .animation(
                        .easeInOut(duration: 1.2)
                            .repeatForever(autoreverses: false)
                            .delay(Double(index) * 0.22),
                        value: active
                    )
            }
        }
        .frame(width: 24)
    }
}

enum SupadriveConfigValidator {
    static func validate(config: SupadriveAppConfig) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: config.ingestHelperPathValue)
        process.arguments = ingestArguments(config: config)
        if let environment = config.runtimeEnvironment() {
            process.environment = environment
        }

        let stdout = Pipe()
        let stderr = Pipe()
        process.standardOutput = stdout
        process.standardError = stderr
        try process.run()
        process.waitUntilExit()

        let out = String(data: stdout.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let err = String(data: stderr.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        guard process.terminationStatus == 0 else {
            throw SupadriveRuntime.RuntimeError(output: [out, err].filter { !$0.isEmpty }.joined(separator: "\n"))
        }
        return out
    }

    static func summary(output: String) -> String {
        output
            .split(separator: "\n")
            .filter { $0.contains("objectsDiscovered=") || $0.contains("backendRequests ") }
            .joined(separator: " ")
    }

    private static func ingestArguments(config: SupadriveAppConfig) -> [String] {
        var args = [
            "--bucket", config.bucket,
            "--region", config.region,
            "--prefix", config.prefixValue,
            "--workspace", config.workspace,
            "--out", config.validationNamespacePathValue,
            "--cache-root", URL(fileURLWithPath: config.validationNamespacePathValue).deletingLastPathComponent().appendingPathComponent("ValidationCache").path,
            "--group-root-objects-by-type"
        ]
        if !config.endpointURLValue.isEmpty {
            args += ["--endpoint-url", config.endpointURLValue]
        }
        if config.shouldUseLocalProfile {
            args += ["--profile", config.profileValue]
        }
        return args
    }
}
