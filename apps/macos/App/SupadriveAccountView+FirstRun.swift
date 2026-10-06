import SwiftUI

extension SupadriveAccountView {
    var firstRunShell: some View {
        VStack(spacing: 0) {
            ScrollView {
                currentFirstRunPanel
                    .padding(.horizontal, 30)
                    .padding(.top, 38)
                    .padding(.bottom, 48)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(dashboardBackground)
        }
    }

    @ViewBuilder
    var currentFirstRunPanel: some View {
        switch firstRunStep {
        case .some(.account):
            accountGatePanel
        case .some(.filespace):
            filespaceGatePanel
        case .some(.folder):
            supadriveFolderGatePanel
        case .some(.upload):
            uploadGatePanel
        case .none:
            EmptyView()
        }
    }

    func firstRunPanel<Content: View>(
        title: String,
        detail: String? = nil,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 26) {
            VStack(alignment: .leading, spacing: 10) {
                Text(title)
                    .font(.system(size: 34, weight: .medium))
                    .foregroundStyle(dashboardPrimaryText)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    Text(detail)
                        .font(.system(size: 18, weight: .regular))
                        .foregroundStyle(dashboardSecondaryText)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: 660, alignment: .leading)
                }
            }

            content()
        }
        .padding(32)
        .frame(maxWidth: 860, alignment: .leading)
    }

    var accountGatePanel: some View {
        firstRunPanel(
            title: "Get started",
            detail: "Use one email for Supadrive. Create a new workspace, or sign in if you already have one."
        ) {
            VStack(alignment: .leading, spacing: 22) {
                accountSetupForm
                firstRunMessage
            }
        }
    }

    var filespaceGatePanel: some View {
        firstRunPanel(
            title: "Create your first filespace",
            detail: "A filespace is the place where files appear in the Supadrive Folder."
        ) {
            VStack(alignment: .leading, spacing: 18) {
                createFileSpaceBar
                    .frame(maxWidth: 560, alignment: .leading)

                if !controller.fileSpaces.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Choose a filespace")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(dashboardSecondaryText)
                        ForEach(controller.fileSpaces) { fileSpace in
                            fileSpaceDashboardRow(fileSpace)
                        }
                    }
                }

                firstRunMessage
            }
        }
    }

    var supadriveFolderGatePanel: some View {
        firstRunPanel(
            title: supadriveFolderNeedsApproval ? "Enable Supadrive Folder" : "Connect Supadrive Folder",
            detail: supadriveFolderNeedsApproval ?
                "macOS needs one permission before Supadrive can connect Supadrive Folder." :
                "Supadrive prepares /Volumes/<filespace> automatically after your filespace is ready."
        ) {
            VStack(alignment: .leading, spacing: 18) {
                HStack(spacing: 16) {
                    Image(systemName: supadriveFolderStatusIcon)
                        .font(.system(size: 26, weight: .bold))
                        .foregroundStyle(dashboardAccent)
                        .frame(width: 56, height: 56)
                        .background(dashboardPanel2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(selectedFileSpaceTitle)
                            .font(.system(size: 20, weight: .bold))
                            .foregroundStyle(dashboardPrimaryText)
                        Text(config.productMountPath)
                            .font(.system(size: 14, weight: .bold, design: .monospaced))
                            .foregroundStyle(dashboardSecondaryText)
                    }
                }

                Button {
                    runSupadriveFolderPrimaryAction()
                } label: {
                    firstRunPrimaryButtonLabel(supadriveFolderPrimaryActionTitle, icon: supadriveFolderNeedsApproval ? "checkmark.shield" : "externaldrive.fill")
                }
                .buttonStyle(SupadriveDashboardPlainButtonStyle())
                .disabled(supadriveFolderPrimaryActionDisabled)
                .opacity(supadriveFolderPrimaryActionDisabled ? 0.45 : 1)
                .accessibilityLabel(supadriveFolderPrimaryActionTitle)

                firstRunMessage
            }
        }
    }

    var uploadGatePanel: some View {
        firstRunPanel(
            title: "Add your first file",
            detail: "Drop a file into Supadrive, choose Add Files, or copy a file into Supadrive Folder."
        ) {
            VStack(alignment: .leading, spacing: 18) {
                firstFileUploadPanel
                firstRunMessage
            }
        }
    }

    func firstRunPrimaryButtonLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 10) {
            Text(title)
                .font(.system(size: 16, weight: .medium))
            Image(systemName: icon)
                .font(.system(size: 14, weight: .medium))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 22)
        .frame(height: 50)
        .background(dashboardAccent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    func firstRunSecondaryButtonLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
            Text(title)
                .font(.system(size: 15, weight: .medium))
        }
        .foregroundStyle(dashboardAccent)
        .padding(.horizontal, 16)
        .frame(height: 44)
        .background(dashboardPanel2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(dashboardBorder, lineWidth: 1)
        )
    }

    var accountSetupForm: some View {
        VStack(alignment: .leading, spacing: 22) {
            dashboardField(title: "Email", placeholder: "Email address", text: $accountEmail)
                .frame(maxWidth: 420)

            HStack(alignment: .top, spacing: 28) {
                accountSetupSection(
                    title: "Create workspace",
                    detail: "New to Supadrive? Name the workspace for this team.",
                    icon: "plus.circle"
                ) {
                    dashboardField(title: "Workspace name", placeholder: "Workspace name", text: $teamName)

                    Button {
                        createWorkspaceFromFirstRun()
                    } label: {
                        firstRunPrimaryButtonLabel("Create workspace", icon: "arrow.right")
                    }
                    .buttonStyle(SupadriveDashboardPlainButtonStyle())
                    .disabled(!workspaceContinueEnabled)
                    .opacity(workspaceContinueEnabled ? 1 : 0.45)
                    .accessibilityLabel("Create workspace")
                }

                Divider()
                    .frame(height: 222)

                accountSetupSection(
                    title: "Sign in",
                    detail: "Already have a workspace? Send a code, then enter it here.",
                    icon: "person.crop.circle"
                ) {
                    dashboardField(title: "Code", placeholder: "Sign-in code", text: $accountLoginCode)

                    HStack(spacing: 12) {
                        Button {
                            sendSignInCodeFromFirstRun()
                        } label: {
                            firstRunSecondaryButtonLabel("Send code", icon: "paperplane")
                        }
                        .buttonStyle(SupadriveDashboardPlainButtonStyle())
                        .disabled(!accountEmailLooksValid)
                        .opacity(accountEmailLooksValid ? 1 : 0.45)
                        .accessibilityLabel("Send code")

                        Button {
                            verifySignInCodeFromFirstRun()
                        } label: {
                            firstRunPrimaryButtonLabel("Sign in", icon: "arrow.right")
                        }
                        .buttonStyle(SupadriveDashboardPlainButtonStyle())
                        .disabled(!canVerifySignInCode)
                        .opacity(canVerifySignInCode ? 1 : 0.45)
                        .accessibilityLabel("Sign in")
                    }
                }
            }
            .frame(maxWidth: 760, alignment: .leading)
        }
    }

    func accountSetupSection<Content: View>(
        title: String,
        detail: String,
        icon: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(dashboardAccent)
                    .frame(width: 28, height: 28)
                Text(title)
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(dashboardPrimaryText)
            }

            Text(detail)
                .font(.system(size: 14, weight: .regular))
                .foregroundStyle(dashboardSecondaryText)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)

            content()
        }
        .frame(maxWidth: 320, alignment: .leading)
    }

    @ViewBuilder
    var firstRunMessage: some View {
        if let message = firstRunVisibleMessage {
            Text(message)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(dashboardSecondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 560, alignment: .leading)
        }
    }

    var firstRunVisibleMessage: String? {
        let message = controller.lastMessage.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty, message != "Status refreshed" else {
            return nil
        }
        return message
    }

}
