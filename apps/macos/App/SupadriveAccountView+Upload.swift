import SwiftUI

extension SupadriveAccountView {
    var firstFileUploadPanel: some View {
        HStack(alignment: .center, spacing: 16) {
            ZStack {
                Circle()
                    .fill(firstFileUploadTint.opacity(0.12))
                Image(systemName: firstFileUploadIcon)
                    .font(.system(size: 22, weight: .bold))
                    .foregroundStyle(firstFileUploadTint)
            }
            .frame(width: 52, height: 52)

            VStack(alignment: .leading, spacing: 6) {
                Text(firstFileUploadTitle)
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(dashboardPrimaryText)
                Text(firstFileUploadDetail)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(dashboardSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if status.pendingWriteCount > 0 {
                    ProgressView(value: firstFileUploadProgress)
                        .progressViewStyle(.linear)
                        .tint(dashboardAccent)
                        .frame(maxWidth: 360)
                    Text(firstFileUploadProgressText)
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(dashboardMutedText)
                }
            }

            Spacer(minLength: 12)

            VStack(alignment: .trailing, spacing: 8) {
                Button {
                    firstFileUploadAction()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: firstFileUploadActionIcon)
                        Text(firstFileUploadActionTitle)
                    }
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(firstFileUploadActionEnabled ? .white : dashboardMutedText)
                    .padding(.horizontal, 16)
                    .frame(height: 38)
                    .background(firstFileUploadActionEnabled ? dashboardAccent : dashboardPanel2, in: Capsule())
                }
                .buttonStyle(SupadriveDashboardPlainButtonStyle())
                .disabled(!firstFileUploadActionEnabled)

                if status.supadriveVolumeMounted {
                    Button {
                        controller.requestOpenSupadriveFolder()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "folder")
                            Text("Open Supadrive Folder")
                        }
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(dashboardSecondaryText)
                    }
                    .buttonStyle(SupadriveDashboardPlainButtonStyle())
                }
            }
        }
        .padding(16)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(isFileDropTarget ? dashboardAccent : firstFileUploadTint.opacity(0.22), lineWidth: isFileDropTarget ? 2 : 1)
        )
        .scaleEffect(isFileDropTarget ? 1.01 : 1)
        .animation(.easeOut(duration: 0.12), value: isFileDropTarget)
        .dropDestination(for: URL.self) { urls, _ in
            guard status.supadriveVolumeMounted else {
                firstFileUploadAction()
                return false
            }
            controller.requestAddDroppedFilesToSupadriveFolder(urls)
            return true
        } isTargeted: { targeted in
            isFileDropTarget = targeted
        }
    }

    var firstFileUploadTitle: String {
        if !status.supadriveVolumeMounted && !supadriveFolderPrepared {
            return "Prepare Supadrive Folder"
        }
        if supadriveFolderNeedsApproval {
            return "Enable Supadrive Folder"
        }
        if !status.supadriveVolumeMounted {
            return "Preparing Supadrive Folder"
        }
        if status.pendingWriteCount > 0 {
            return "Uploading files"
        }
        if firstFileAddedOnThisMac {
            return "Files are ready in Supadrive"
        }
        return "Add your first file"
    }

    var firstFileUploadDetail: String {
        if !status.supadriveVolumeMounted && !supadriveFolderPrepared {
            return "Supadrive needs Supadrive Folder prepared once. macOS may ask for administrator approval before Finder can show the Supadrive folder."
        }
        if supadriveFolderNeedsApproval {
            return "Supadrive is installed, but macOS has not approved Supadrive Folder access yet. Enable Supadrive once, then Supadrive connects Supadrive Folder without terminal commands."
        }
        if !status.supadriveVolumeMounted {
            return "Supadrive is connecting this filespace under /Volumes/<filespace-name>. After that, drag files into Finder and Supadrive uploads them in the background."
        }
        if status.pendingWriteCount > 0 {
            return "Supadrive is uploading the files you added. You can keep working while uploads finish."
        }
        if firstFileAddedOnThisMac {
            return "Add more files from Supadrive Home, open Supadrive Folder to browse, or use Supadrive Spotlight to find files instantly."
        }
        return "Drop a file here, choose Add Files, or drag an image, video, or project file into Supadrive Folder. Supadrive uploads it from this Mac and makes it available to your workspace."
    }

    var firstFileUploadIcon: String {
        if supadriveFolderNeedsApproval {
            return "externaldrive.fill.badge.exclamationmark"
        }
        if !status.supadriveVolumeMounted {
            return "externaldrive.badge.plus"
        }
        if status.pendingWriteCount > 0 {
            return "arrow.up.circle.fill"
        }
        if firstFileAddedOnThisMac {
            return "checkmark.circle.fill"
        }
        return "plus.circle.fill"
    }

    var firstFileUploadTint: Color {
        if status.pendingWriteCount > 0 {
            return .orange
        }
        if status.supadriveVolumeMounted && firstFileAddedOnThisMac {
            return .green
        }
        return dashboardAccent
    }

    var firstFileUploadActionTitle: String {
        if status.supadriveVolumeMounted {
            return "Add files"
        }
        if supadriveFolderNeedsApproval {
            return "Enable Supadrive Folder"
        }
        return supadriveFolderPrepared ? "Connect Supadrive Folder" : "Prepare Supadrive Folder"
    }

    var firstFileUploadActionIcon: String {
        status.supadriveVolumeMounted ? "plus.circle" : "bolt.horizontal.circle"
    }

    var firstFileUploadActionEnabled: Bool {
        status.supadriveVolumeMounted || supadriveFolderNeedsApproval || !supadriveFolderPrepared || config.startBlockerMessage == nil
    }

    var firstFileUploadProgress: Double {
        guard status.pendingWriteBytes > 0 else {
            return status.pendingWriteCount > 0 ? 0.05 : 0
        }
        return min(1, max(0.05, Double(status.pendingWriteUploadedBytes) / Double(status.pendingWriteBytes)))
    }

    var firstFileUploadProgressText: String {
        let uploaded = ByteCountFormatter.string(fromByteCount: status.pendingWriteUploadedBytes, countStyle: .file)
        let total = ByteCountFormatter.string(fromByteCount: status.pendingWriteBytes, countStyle: .file)
        return "\(uploaded) of \(total) uploaded"
    }

    func firstFileUploadAction() {
        if status.supadriveVolumeMounted {
            controller.requestAddFilesToSupadriveFolder()
        } else if supadriveFolderNeedsApproval {
            controller.requestShowFilesystemApproval()
        } else if !supadriveFolderPrepared {
            controller.requestPrepareSupadriveFolderAndStart()
        } else {
            controller.requestContinueSetupStart()
        }
    }

    var supadriveFolderPrepared: Bool {
        SupadriveAppConfig.isUsableMountDirectory(self.config.productMountURL)
    }

    var supadriveFolderAccessReady: Bool {
        status.supadriveVolumeMounted || SupadriveFSKitExtensionStatus.detect().ready
    }

    var supadriveFolderNeedsApproval: Bool {
        accountReady && supadriveFolderPrepared && !status.supadriveVolumeMounted && !supadriveFolderAccessReady
    }

    var supadriveFolderStatusText: String {
        if status.supadriveVolumeMounted {
            return config.productMountPath
        }
        if !supadriveFolderPrepared {
            return "Needs folder"
        }
        if supadriveFolderNeedsApproval {
            return "Needs approval"
        }
            return "Preparing"
    }

    var supadriveFolderStatusIcon: String {
        if status.supadriveVolumeMounted {
            return "externaldrive.fill.badge.checkmark"
        }
        if supadriveFolderNeedsApproval {
            return "externaldrive.fill.badge.exclamationmark"
        }
        return "externaldrive.fill"
    }

    var supadriveFolderPrimaryActionTitle: String {
        if status.supadriveVolumeMounted {
            return "Open Supadrive Folder"
        }
        if supadriveFolderNeedsApproval {
            return "Enable Supadrive Folder"
        }
        return supadriveFolderPrepared ? "Connect Supadrive Folder" : "Prepare Supadrive Folder"
    }

    var supadriveFolderPrimaryActionDisabled: Bool {
        if status.supadriveVolumeMounted {
            return false
        }
        if supadriveFolderNeedsApproval {
            return false
        }
        return supadriveFolderPrepared && config.startBlockerMessage != nil
    }

    func runSupadriveFolderPrimaryAction() {
        if status.supadriveVolumeMounted {
            controller.requestOpenSupadriveFolder()
        } else if supadriveFolderNeedsApproval {
            controller.requestShowFilesystemApproval()
        } else if !supadriveFolderPrepared {
            controller.requestPrepareSupadriveFolderAndStart()
        } else {
            controller.requestContinueSetupStart()
        }
    }

}
