import SwiftUI

enum SupadriveFirstRunStep: Int, CaseIterable {
    case account = 1
    case filespace
    case folder
    case upload

    var title: String {
        switch self {
        case .account:
            return "Account"
        case .filespace:
            return "Filespace"
        case .folder:
            return "Supadrive Folder"
        case .upload:
            return "Add files"
        }
    }
}

struct SupadriveAccountView: View {
    @ObservedObject var controller: SupadriveAppController
    @State var newFileSpaceName = ""
    @State var accountEmail = ""
    @State var teamName = ""
    @State var accountLoginCode = ""
    @State var isFileDropTarget = false

    var body: some View {
        Group {
            if firstRunStep == nil {
                supadriveHomeShell
            } else {
                firstRunShell
            }
        }
        .frame(minWidth: 1180, minHeight: 720)
        .background(dashboardBackground)
        .preferredColorScheme(.light)
        .onAppear {
            if accountEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                accountEmail = config.accountEmailValue
            }
        }
    }

    var dashboardShell: some View {
        VStack(spacing: 0) {
            dashboardHeader
                .frame(height: 72)
                .padding(.horizontal, 22)
                .background(dashboardTopBar)

            HStack(spacing: 0) {
                dashboardRail
                    .frame(width: 72)
                workspaceSidebar
                    .frame(width: 330)
                fileSpaceDashboard
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    var supadriveHomeShell: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Supadrive Home")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(dashboardAccent)
                        Text(selectedFileSpaceTitle)
                            .font(.system(size: 34, weight: .bold))
                            .foregroundStyle(dashboardPrimaryText)
                        Text(config.productMountPath)
                            .font(.system(size: 15, weight: .bold, design: .monospaced))
                            .foregroundStyle(dashboardSecondaryText)
                    }

                    HStack(spacing: 12) {
                        dashboardMetric(
                            title: "Supadrive Folder",
                            value: supadriveFolderStatusText,
                            icon: supadriveFolderStatusIcon
                        )
                        dashboardMetric(
                            title: "Files",
                            value: "\(status.namespaceFileCount)",
                            icon: "doc.on.doc"
                        )
                        dashboardMetric(
                            title: "Uploads",
                            value: status.displayPendingUploads,
                            icon: status.pendingWriteCount > 0 ? "arrow.up.circle.fill" : "checkmark.circle.fill"
                        )
                    }

                    firstFileUploadPanel

                    if !controller.fileSpaces.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Filespaces")
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(dashboardSecondaryText)
                            ForEach(controller.fileSpaces) { fileSpace in
                                fileSpaceDashboardRow(fileSpace)
                            }
                        }
                    }
                }
                .padding(32)
                .frame(maxWidth: 760, alignment: .leading)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 22, style: .continuous)
                        .stroke(dashboardBorder, lineWidth: 1)
                )
                .padding(.horizontal, 30)
                .padding(.top, 38)
                .padding(.bottom, 48)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(dashboardBackground)
        }
    }

    func focusCreateFileSpace() {
        if newFileSpaceName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            newFileSpaceName = "New filespace"
        }
    }

    var initials: String {
        let source = config.accountEmailValue.isEmpty ? config.workspace : config.accountEmailValue
        let pieces = source
            .split { !$0.isLetter && !$0.isNumber }
            .prefix(2)
            .compactMap { $0.first }
        let value = String(pieces).uppercased()
        return value.isEmpty ? "CV" : value
    }

    var planBadgeText: String {
        let plan = config.planNameValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if plan.localizedCaseInsensitiveContains("starter") {
            return "Trial"
        }
        return plan.isEmpty ? "Trial" : plan
    }

    var firstRunStep: SupadriveFirstRunStep? {
        if !config.workspaceConfigured {
            return .account
        }
        if !selectedFilespaceReady {
            return .filespace
        }
        if !status.supadriveVolumeMounted {
            return .folder
        }
        if !firstFileAddedOnThisMac {
            return .upload
        }
        return nil
    }

    var firstFileAddedOnThisMac: Bool {
        status.pendingWriteCount > 0 || status.publishedWriteCount > 0
    }

    var selectedFilespaceReady: Bool {
        config.workspaceConfigured &&
            !config.fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !config.fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var dashboardBackground: Color { SupadriveDashboardTheme.background }
    var dashboardTopBar: Color { SupadriveDashboardTheme.topBar }
    var dashboardRailBackground: Color { SupadriveDashboardTheme.rail }
    var dashboardSidebarBackground: Color { SupadriveDashboardTheme.sidebar }
    var dashboardContentPanel: Color { SupadriveDashboardTheme.contentPanel }
    var dashboardPanel1: Color { SupadriveDashboardTheme.panel1 }
    var dashboardPanel2: Color { SupadriveDashboardTheme.panel2 }
    var dashboardBorder: Color { SupadriveDashboardTheme.border }
    var dashboardDivider: Color { SupadriveDashboardTheme.divider }
    var dashboardPrimaryText: Color { SupadriveDashboardTheme.primaryText }
    var dashboardSecondaryText: Color { SupadriveDashboardTheme.secondaryText }
    var dashboardMutedText: Color { SupadriveDashboardTheme.mutedText }
    var dashboardAccent: Color { SupadriveDashboardTheme.accent }

    var config: SupadriveAppConfig {
        controller.config
    }

    var status: SupadriveRuntimeStatus {
        controller.status
    }

    var currentMacDisplayName: String {
        Host.current().localizedName ?? "This Mac"
    }

    var accountReady: Bool {
        config.workspaceConfigured &&
            !config.fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            !config.fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            config.objectStorageConfigured &&
            config.credentialReady &&
            config.hasCurrentStorageValidation
    }

    var primaryAccountActionTitle: String {
        if !config.workspaceConfigured {
            return "Create workspace"
        }
        if controller.fileSpaces.isEmpty ||
            config.fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Create filespace"
        }
        if status.supadriveVolumeMounted {
            return "Open Supadrive Folder"
        }
        if supadriveFolderNeedsApproval {
            return "Enable Supadrive Folder"
        }
        if !supadriveFolderPrepared {
            return "Prepare Supadrive Folder"
        }
        return "Connect Supadrive Folder"
    }

    var selectedFileSpaceTitle: String {
        let name = config.fileSpaceValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? "None selected" : name
    }

    var trimmedAccountEmail: String {
        accountEmail.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var trimmedTeamName: String {
        teamName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var trimmedAccountLoginCode: String {
        accountLoginCode.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var accountEmailLooksValid: Bool {
        trimmedAccountEmail.contains("@") && trimmedAccountEmail.contains(".") && !trimmedAccountEmail.contains(" ")
    }

    var canVerifySignInCode: Bool {
        accountEmailLooksValid && !trimmedAccountLoginCode.isEmpty
    }

    var workspaceContinueEnabled: Bool {
        accountEmailLooksValid && !trimmedTeamName.isEmpty
    }

    var canCreateFileSpace: Bool {
        config.workspaceConfigured &&
            !newFileSpaceName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func createFileSpace() {
        controller.requestCreateFileSpace(name: newFileSpaceName)
        newFileSpaceName = ""
    }

    func createWorkspaceFromFirstRun() {
        guard workspaceContinueEnabled else {
            controller.lastMessage = trimmedAccountEmail.isEmpty ?
                "Enter your email to continue." :
                "Name your workspace to continue."
            return
        }
        controller.requestCreateTeam(email: trimmedAccountEmail, teamName: trimmedTeamName)
    }

    func sendSignInCodeFromFirstRun() {
        guard accountEmailLooksValid else {
            controller.lastMessage = "Enter your email to continue."
            return
        }
        controller.requestSendSignInCode(email: trimmedAccountEmail)
    }

    func verifySignInCodeFromFirstRun() {
        guard canVerifySignInCode else {
            controller.lastMessage = trimmedAccountLoginCode.isEmpty ?
                "Enter the sign-in code." :
                "Enter your email to continue."
            return
        }
        controller.requestVerifySignInCode(email: trimmedAccountEmail, code: trimmedAccountLoginCode)
    }

    func isSelected(_ fileSpace: SupadriveAccountFileSpace) -> Bool {
        config.fileSpaceIDValue == fileSpace.id
    }

    var primaryAccountActionDisabled: Bool {
        false
    }

    func performPrimaryAccountAction() {
        if !config.workspaceConfigured {
            accountEmail = accountEmail.isEmpty ? config.accountEmailValue : accountEmail
            controller.lastMessage = "Create a workspace to continue."
        } else if controller.fileSpaces.isEmpty ||
                    config.fileSpaceIDValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            focusCreateFileSpace()
            controller.lastMessage = "Create a filespace to connect Supadrive Folder."
        } else if !accountReady {
            controller.lastMessage = "Connect Supadrive Folder before opening it."
            return
        } else if status.supadriveVolumeMounted {
            controller.requestOpenSupadriveFolder()
        } else if status.mountedFilesystemMismatch {
            controller.requestRestartSupadrive()
        } else if supadriveFolderNeedsApproval {
            controller.requestShowFilesystemApproval()
        } else if !supadriveFolderPrepared {
            controller.requestPrepareSupadriveFolderAndStart()
        } else {
            controller.requestContinueSetupStart()
        }
    }

    var usageFraction: Double {
        guard config.quotaBytesValue > 0 else { return 0 }
        return min(max(Double(status.namespaceLogicalBytes) / Double(config.quotaBytesValue), 0), 1)
    }

    var planUsageText: String {
        guard status.namespaceMetadataLoaded else {
            return "Waiting for file update"
        }
        let percent = usageFraction * 100
        let rounded = percent < 1 && status.namespaceLogicalBytes > 0 ? "<1%" : "\(Int(percent.rounded()))%"
        return "\(status.displayNamespaceLogicalSize) of \(config.quotaText) (\(rounded))"
    }
}

