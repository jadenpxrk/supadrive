import SwiftUI

extension SupadriveAccountView {
    var dashboardHeader: some View {
        HStack(spacing: 18) {
            Image(systemName: "sidebar.left")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(dashboardMutedText)
                .frame(width: 26)
            Text("Workspace dashboard")
                .font(.system(size: 24, weight: .bold))
                .foregroundStyle(dashboardPrimaryText)
            if config.workspaceConfigured {
                Text(config.workspace)
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(dashboardSecondaryText)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 7)
                    .background(dashboardPanel2, in: Capsule())
            }
            Spacer()
            Button {
                controller.requestOpenSpotlight()
            } label: {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(dashboardPrimaryText)
                    .frame(width: 36, height: 36)
                    .background(dashboardPanel2, in: Circle())
                    .overlay(Circle().stroke(dashboardBorder, lineWidth: 1))
            }
            .buttonStyle(SupadriveDashboardPlainButtonStyle())
            .disabled(!status.supadriveVolumeMounted && !config.workspaceConfigured)
            userAvatar
        }
    }

    var dashboardRail: some View {
        VStack(spacing: 18) {
            userAvatarLarge
                .padding(.top, 30)
            Spacer()
            Button {
                performPrimaryAccountAction()
            } label: {
                Image(systemName: status.supadriveVolumeMounted ? "folder.fill" : supadriveFolderStatusIcon)
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(accountReady ? .white : dashboardMutedText)
                    .frame(width: 44, height: 44)
                    .background(accountReady ? dashboardAccent : dashboardPanel2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(dashboardBorder, lineWidth: 1))
            }
            .buttonStyle(SupadriveDashboardPlainButtonStyle())
            .disabled(primaryAccountActionDisabled)
            .padding(.bottom, 24)
        }
        .background(dashboardRailBackground)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(dashboardBorder)
                .frame(width: 1)
        }
    }

    var workspaceSidebar: some View {
        VStack(alignment: .leading, spacing: 22) {
            workspaceIdentityPanel
            Rectangle()
                .fill(dashboardDivider)
                .frame(height: 2)
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Filespaces (\(controller.fileSpaces.count))")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(dashboardSecondaryText)
                    Spacer()
                    Button {
                        focusCreateFileSpace()
                    } label: {
                        Image(systemName: "plus.circle")
                            .font(.system(size: 22, weight: .bold))
                            .foregroundStyle(dashboardSecondaryText)
                    }
                    .buttonStyle(.plain)
                    .disabled(!config.workspaceConfigured)
                }
                if controller.fileSpaces.isEmpty {
                    Spacer(minLength: 120)
                    VStack(spacing: 12) {
                        Image(systemName: "shippingbox.and.arrow.backward")
                            .font(.system(size: 40, weight: .semibold))
                            .foregroundStyle(dashboardMutedText)
                        Text("No filespaces yet.")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(dashboardPrimaryText)
                    }
                    .frame(maxWidth: .infinity)
                } else {
                    ForEach(controller.fileSpaces) { fileSpace in
                        Button {
                            controller.requestSelectFileSpace(fileSpace)
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: isSelected(fileSpace) ? "externaldrive.fill" : "externaldrive")
                                    .frame(width: 18)
                                Text(fileSpace.name)
                                    .lineLimit(1)
                                    .font(.system(size: 15, weight: .semibold))
                                Spacer()
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(isSelected(fileSpace) ? dashboardPrimaryText : dashboardSecondaryText)
                        .padding(.vertical, 10)
                        .padding(.horizontal, 12)
                        .background(isSelected(fileSpace) ? dashboardPanel2 : Color.clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
            }
            Spacer(minLength: 12)
            Button {
                performPrimaryAccountAction()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "link")
                        .font(.system(size: 16, weight: .bold))
                    Text(primaryAccountActionTitle)
                        .font(.system(size: 15, weight: .bold))
                    Spacer(minLength: 6)
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: 46)
                .background(dashboardAccent, in: Capsule())
            }
            .buttonStyle(SupadriveDashboardPlainButtonStyle())
            .padding(.bottom, 26)
        }
        .padding(.horizontal, 24)
        .padding(.top, 42)
        .background(dashboardSidebarBackground)
        .overlay(alignment: .trailing) {
            Rectangle()
                .fill(dashboardBorder)
                .frame(width: 1)
        }
    }

    var workspaceIdentityPanel: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 14) {
                Image(systemName: "house")
                    .font(.system(size: 25, weight: .semibold))
                    .foregroundStyle(dashboardPrimaryText)
                    .frame(width: 40, height: 40)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Workspace")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(dashboardMutedText)
                    Text(config.workspaceConfigured ? config.workspace : "No workspace")
                        .font(.system(size: 20, weight: .bold))
                        .foregroundStyle(dashboardPrimaryText)
                        .lineLimit(2)
                }
                Spacer()
                Text(planBadgeText)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(dashboardAccent)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(dashboardPanel2, in: Capsule())
            }
        }
    }

    var fileSpaceDashboard: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center) {
                Text(config.workspaceConfigured ? "Filespaces (\(controller.fileSpaces.count))" : "Welcome to Supadrive")
                    .font(.system(size: 24, weight: .bold))
                    .foregroundStyle(dashboardPrimaryText)
                Spacer()
                if config.workspaceConfigured {
                    Button {
                        controller.requestShowShareSetup()
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "person.badge.plus")
                                .font(.system(size: 18, weight: .bold))
                            Text("Invite members")
                                .font(.system(size: 17, weight: .bold))
                        }
                        .foregroundStyle(dashboardPrimaryText)
                        .padding(.horizontal, 22)
                        .frame(height: 44)
                        .background(Color.clear, in: Capsule())
                        .overlay(
                            Capsule()
                                .stroke(dashboardPrimaryText.opacity(0.86), lineWidth: 1.4)
                        )
                    }
                    .buttonStyle(SupadriveDashboardPlainButtonStyle())
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 26)

            if config.workspaceConfigured {
                filespaceStatusStrip
                    .padding(.horizontal, 24)
                    .padding(.top, 18)
            }

            ZStack {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(dashboardContentPanel)
                    .overlay(
                        RoundedRectangle(cornerRadius: 22, style: .continuous)
                            .stroke(dashboardBorder, lineWidth: 1)
                    )

                if !config.workspaceConfigured {
                    accountSetupDashboard
                        .padding(.horizontal, 48)
                } else if controller.fileSpaces.isEmpty {
                    fileSpaceEmptyState
                        .padding(.horizontal, 48)
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        selectedFilespacePanel
                        firstFileUploadPanel
                        ForEach(controller.fileSpaces) { fileSpace in
                            fileSpaceDashboardRow(fileSpace)
                        }
                        Spacer()
                    }
                    .padding(24)
                }
            }
            .padding(24)
        }
        .background(dashboardBackground)
        .onAppear {
            if accountEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                accountEmail = config.accountEmailValue
            }
        }
    }

    var filespaceStatusStrip: some View {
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
                title: "Usage",
                value: planUsageText,
                icon: "chart.pie"
            )
            dashboardMetric(
                title: "Uploads",
                value: status.displayPendingUploads,
                icon: status.pendingWriteCount > 0 ? "arrow.up.circle.fill" : "checkmark.circle.fill"
            )
            Spacer(minLength: 0)
            Button {
                runSupadriveFolderPrimaryAction()
            } label: {
                Text(supadriveFolderPrimaryActionTitle)
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .frame(height: 38)
                    .background(dashboardAccent, in: Capsule())
            }
            .buttonStyle(SupadriveDashboardPlainButtonStyle())
            .disabled(supadriveFolderPrimaryActionDisabled)
        }
        .padding(14)
        .background(dashboardPanel1, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(dashboardBorder, lineWidth: 1)
        )
    }

    func dashboardMetric(title: String, value: String, icon: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(dashboardAccent)
                .frame(width: 28, height: 28)
                .background(dashboardPanel2, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(dashboardMutedText)
                Text(value)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(dashboardPrimaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .frame(maxWidth: 170, alignment: .leading)
    }

    var selectedFilespacePanel: some View {
        HStack(alignment: .center, spacing: 18) {
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(dashboardAccent.opacity(0.10))
                Image(systemName: "externaldrive.fill")
                    .font(.system(size: 34, weight: .bold))
                    .foregroundStyle(dashboardAccent)
            }
            .frame(width: 72, height: 72)

            VStack(alignment: .leading, spacing: 6) {
                Text(selectedFileSpaceTitle == "None selected" ? "Choose a filespace" : selectedFileSpaceTitle)
                    .font(.system(size: 22, weight: .bold))
                    .foregroundStyle(dashboardPrimaryText)
                Text(selectedFilespaceDetail)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(dashboardSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    filespaceBadge(supadriveFolderStatusText)
                    filespaceBadge(status.displayPendingUploads == "None" ? "Ready for files" : status.displayPendingUploads)
                    filespaceBadge("Streams on demand")
                }
            }

            Spacer(minLength: 12)

            VStack(alignment: .trailing, spacing: 10) {
                Button {
                    runSupadriveFolderPrimaryAction()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: status.supadriveVolumeMounted ? "folder" : "bolt.horizontal.circle")
                        Text(supadriveFolderPrimaryActionTitle)
                    }
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .frame(height: 38)
                    .background(dashboardAccent, in: Capsule())
                }
                .buttonStyle(SupadriveDashboardPlainButtonStyle())
                .disabled(supadriveFolderPrimaryActionDisabled)

                Text(config.productMountPath)
                    .font(.system(size: 12, weight: .bold, design: .monospaced))
                    .foregroundStyle(dashboardMutedText)
            }
        }
        .padding(18)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(dashboardBorder, lineWidth: 1)
        )
    }

    var selectedFilespaceDetail: String {
        if supadriveFolderNeedsApproval {
            return "macOS needs Supadrive Folder access enabled before this filespace can appear in Finder. Supadrive connects Supadrive Folder automatically after approval."
        }
        if !status.supadriveVolumeMounted {
            return "Supadrive will prepare this filespace under /Volumes/<filespace-name>. Once ready, drag files into Finder to upload them."
        }
        if status.pendingWriteCount > 0 {
            return "Supadrive is uploading files you added in Finder. You can keep using the folder while uploads finish."
        }
        return "Drag files into Supadrive Folder from Finder or any Mac app. Supadrive uploads them in the background and keeps the folder ready for local apps."
    }

}
