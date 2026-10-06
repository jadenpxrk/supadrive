import SwiftUI

struct SupadriveFilesystemApprovalView: View {
    @ObservedObject var controller: SupadriveAppController
    let fskitStatus: SupadriveFSKitExtensionStatus
    let preflightStatus: SupadrivePreflightStatus
    let packageIntegrity: SupadrivePackageIntegrityStatus
    @State private var liveFSKitStatus: SupadriveFSKitExtensionStatus

    init(
        controller: SupadriveAppController,
        fskitStatus: SupadriveFSKitExtensionStatus,
        preflightStatus: SupadrivePreflightStatus,
        packageIntegrity: SupadrivePackageIntegrityStatus
    ) {
        self.controller = controller
        self.fskitStatus = fskitStatus
        self.preflightStatus = preflightStatus
        self.packageIntegrity = packageIntegrity
        _liveFSKitStatus = State(initialValue: fskitStatus)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Supadrive Folder Access")
                    .font(.system(size: 24, weight: .bold))
                    .foregroundStyle(SupadriveDashboardTheme.primaryText)
                Spacer()
                permissionBadge(approvalStateTitle, tint: approvalColor)
            }
            .padding(.horizontal, 26)
            .padding(.vertical, 20)
            .background(SupadriveDashboardTheme.topBar)

            VStack(alignment: .leading, spacing: 18) {
                HStack(alignment: .center, spacing: 18) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(approvalColor.opacity(0.12))
                        Image(systemName: approvalIcon)
                            .font(.system(size: 36, weight: .bold))
                            .foregroundStyle(approvalColor)
                    }
                    .frame(width: 72, height: 72)

                    VStack(alignment: .leading, spacing: 7) {
                        Text("Enable Supadrive Folder")
                            .font(.system(size: 26, weight: .bold))
                            .foregroundStyle(SupadriveDashboardTheme.primaryText)
                        Text(approvalSummary)
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(SupadriveDashboardTheme.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    Spacer(minLength: 12)
                }
                .padding(20)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(SupadriveDashboardTheme.border, lineWidth: 1)
                )

                HStack(spacing: 12) {
                    permissionStatusCard("Supadrive Folder", value: mountedPath, complete: runtimeStatus.supadriveVolumeMounted)
                    permissionStatusCard("Folder Access", value: filesystemExtensionText, complete: filesystemReady)
                    permissionStatusCard("Installed Supadrive", value: packageIntegrity.ready ? "Ready" : "Needs update", complete: packageIntegrity.ready)
                }

                VStack(alignment: .leading, spacing: 12) {
                    Text("What to do")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(SupadriveDashboardTheme.primaryText)
                    permissionStep("1", "Open System Settings from this screen.")
                    permissionStep("2", "Under File System Extensions, enable Supadrive.")
                    permissionStep("3", "Return to Supadrive. Supadrive watches for approval and connects Supadrive Folder automatically.")
                    permissionStep("4", "If the switch flips off, stop toggling and save a Support Report.")
                }
                .padding(18)
                .background(SupadriveDashboardTheme.panel1, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .stroke(SupadriveDashboardTheme.border, lineWidth: 1)
                )

                HStack(spacing: 12) {
                    Button("Open System Settings") {
                        controller.requestOpenFilesystemApproval()
                    }
                    .buttonStyle(SupadrivePrimaryDashboardButtonStyle())

                    Button("Check Again") {
                        liveFSKitStatus = SupadriveFSKitExtensionStatus.detect()
                        controller.requestCheckFilesystemApproval()
                    }
                    .buttonStyle(SupadriveSecondaryDashboardButtonStyle())

                    Button("Copy Steps") {
                        controller.requestCopyFilesystemApprovalGuide()
                    }
                    .buttonStyle(SupadriveSecondaryDashboardButtonStyle())

                    Spacer()

                    Button("Supadrive Home") {
                        controller.requestShowAccount()
                    }
                    .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                }

                Text("Supadrive does not require macFUSE, kernel extensions, or Recovery/security setting changes. The product folder is /Volumes/<filespace-name>.")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(SupadriveDashboardTheme.mutedText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)

                Text("If macOS also shows Supadrive Extensions, Login Items, or Background Items, leave those alone. They only control whether Supadrive opens at login.")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(SupadriveDashboardTheme.mutedText)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)

                if !controller.lastMessage.isEmpty {
                    Text(controller.lastMessage)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(SupadriveDashboardTheme.secondaryText)
                        .lineLimit(2)
                        .textSelection(.enabled)
                }

                Spacer(minLength: 0)
            }
            .padding(24)
        }
        .frame(minWidth: 760, minHeight: 560)
        .background(SupadriveDashboardTheme.background)
        .preferredColorScheme(.light)
        .onReceive(Timer.publish(every: 1.0, on: .main, in: .common).autoconnect()) { _ in
            liveFSKitStatus = SupadriveFSKitExtensionStatus.detect()
        }
    }

    private var runtimeStatus: SupadriveRuntimeStatus {
        controller.status
    }

    private var mountedPath: String {
        runtimeStatus.mountPath.isEmpty ? controller.config.mountPath : runtimeStatus.mountPath
    }

    private var filesystemReady: Bool {
        runtimeStatus.supadriveVolumeMounted || liveFSKitStatus.ready
    }

    private var registrationReady: Bool {
        runtimeStatus.supadriveVolumeMounted || liveFSKitStatus.electedMatchesBundled || runtimeStatus.fskitElectedMatchesBundled
    }

    private var filesystemExtensionText: String {
        if runtimeStatus.supadriveVolumeMounted {
            return "Working for this session"
        }
        if liveFSKitStatus.ready {
            return "Enabled"
        }
        if liveFSKitStatus.discovered {
            return "Visible but not enabled"
        }
        return "Not discovered"
    }

    private var registrationText: String {
        if runtimeStatus.supadriveVolumeMounted {
            return "Current Supadrive"
        }
        if liveFSKitStatus.electedMatchesBundled || runtimeStatus.fskitElectedMatchesBundled {
            return "Current Supadrive"
        }
        if liveFSKitStatus.staleRegistrationCount > 0 || runtimeStatus.fskitStaleRegistrationCount > 0 {
            return "Refreshing older Supadrive entry"
        }
        if !liveFSKitStatus.electedPath.isEmpty || !runtimeStatus.fskitElectedPath.isEmpty {
            return "Different Supadrive entry selected"
        }
        return "Waiting for macOS"
    }

    private var approvalStateTitle: String {
        if runtimeStatus.supadriveVolumeMounted {
            return "Mounted"
        }
        if filesystemReady {
            return "Ready"
        }
        return "Action needed"
    }

    private var approvalSummary: String {
        if runtimeStatus.supadriveVolumeMounted {
                return "Supadrive is already mounted at \(mountedPath). You do not need to touch the Supadrive Folder switch for this session."
        }
        if !packageIntegrity.ready {
            return "This installed Supadrive package needs a signing fix, so macOS may refuse Supadrive Folder access. Install a fixed Supadrive package before trying the switch again."
        }
        if liveFSKitStatus.ready {
            return "Supadrive permission is enabled. Supadrive can now set up \(mountedPath)."
        }
        if liveFSKitStatus.discovered {
            return "macOS can see Supadrive, but Supadrive Folder permission is not enabled yet. Turn Supadrive on under File System Extensions, then Supadrive will finish \(mountedPath) setup."
        }
        return "Supadrive is not visible to macOS yet. Reinstall Supadrive from the pkg installer, then reopen Supadrive."
    }

    private var approvalIcon: String {
        runtimeStatus.supadriveVolumeMounted || filesystemReady ? "externaldrive.fill.badge.checkmark" : "externaldrive.fill.badge.exclamationmark"
    }

    private var approvalColor: Color {
        runtimeStatus.supadriveVolumeMounted || filesystemReady ? .green : .orange
    }

    private func permissionBadge(_ title: String, tint: Color) -> some View {
        Text(title)
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(tint)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(tint.opacity(0.12), in: Capsule())
    }

    private func permissionStatusCard(_ title: String, value: String, complete: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: complete ? "checkmark.circle.fill" : "circle.dashed")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(complete ? Color.green : SupadriveDashboardTheme.mutedText)
                Text(complete ? "Ready" : "Needed")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(complete ? Color.green : SupadriveDashboardTheme.mutedText)
            }
            Text(title)
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(SupadriveDashboardTheme.primaryText)
            Text(value.isEmpty ? "-" : value)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(SupadriveDashboardTheme.secondaryText)
                .lineLimit(2)
                .truncationMode(.middle)
        }
        .frame(maxWidth: .infinity, minHeight: 104, alignment: .topLeading)
        .padding(14)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(SupadriveDashboardTheme.border, lineWidth: 1)
        )
    }

    private func permissionStep(_ step: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(step)
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 24, height: 24)
                .background(SupadriveDashboardTheme.accent, in: Circle())
            Text(text)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(SupadriveDashboardTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    private func approvalRow(_ title: String, value: String, complete: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(complete ? "Ready" : "Check")
                .font(.caption)
                .fontWeight(.semibold)
                .foregroundStyle(complete ? .secondary : .primary)
                .frame(width: 52, alignment: .leading)
            Text(title)
                .fontWeight(.medium)
            Text(value.isEmpty ? "-" : value)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .truncationMode(.middle)
                .textSelection(.enabled)
        }
        .font(.callout)
    }

    private func instructionLine(_ step: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(step)
                .font(.caption)
                .fontWeight(.bold)
                .frame(width: 20, height: 20)
                .background(Color.secondary.opacity(0.14), in: Circle())
            Text(text)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .font(.callout)
    }
}

