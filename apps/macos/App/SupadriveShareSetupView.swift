import AppKit
import SwiftUI

struct SupadriveShareSetupView: View {
    @ObservedObject var controller: SupadriveAppController
    @State private var teammateEmail = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .center, spacing: 16) {
                ZStack {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(Color.white)
                        .shadow(color: .black.opacity(0.08), radius: 12, y: 5)
                    Image(systemName: "person.badge.plus")
                        .font(.system(size: 24, weight: .bold))
                        .foregroundStyle(Color.accentColor)
                }
                .frame(width: 58, height: 58)

                VStack(alignment: .leading, spacing: 5) {
                    Text("Invite members")
                        .font(.system(size: 28, weight: .bold))
                    Text("Bring a teammate into this workspace. Their Mac gets its own Supadrive Folder and hidden cache.")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Text(readinessTitle)
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(config.workspaceConfigured ? .green : .orange)
                    .padding(.horizontal, 12)
                    .frame(height: 32)
                    .background((config.workspaceConfigured ? Color.green : Color.orange).opacity(0.12), in: Capsule())
            }

            shareCard(title: "Workspace readiness") {
                VStack(alignment: .leading, spacing: 8) {
                    shareRow("Team", value: config.workspaceConfigured ? config.workspace : workspaceSetupNeededText, complete: config.workspaceConfigured)
                    shareRow("Storage", value: config.objectStorageConfigured ? storageSummary : "Connect storage", complete: config.objectStorageConfigured)
                    shareRow("File list", value: config.hasCurrentStorageValidation ? config.lastValidationSummaryValue : "Refresh the file list before inviting teammates", complete: config.hasCurrentStorageValidation)
                    shareRow("File updates", value: controller.status.syncWatcherAlive ? "Running" : "Starts after Supadrive Folder is ready", complete: controller.status.syncWatcherAlive)
                }
            }

            shareCard(title: "Create team invite") {
                VStack(alignment: .leading, spacing: 10) {
                    TextField("teammate@example.com", text: $teammateEmail)
                        .textFieldStyle(.plain)
                        .font(.system(size: 15, weight: .semibold))
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.black.opacity(0.10), lineWidth: 1))
                    HStack {
                        Button("Send Team Invite") {
                            controller.requestCreateTeamInvite(email: teammateEmail)
                        }
                        .buttonStyle(SupadrivePrimaryDashboardButtonStyle())
                        .disabled(!canCreateInvite)
                        Button("Refresh Invites") {
                            controller.requestRefreshTeamInvites()
                        }
                        .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                        .disabled(!config.workspaceConfigured)
                        Button("Copy Install Instructions") {
                            controller.requestCopyMacInstallInstructions()
                        }
                        .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                        Spacer()
                    }
                    Text(canCreateInvite ? "Supadrive creates an account invite for this teammate. If invite delivery is configured, Supadrive sends it automatically." : "Connect this Mac to a Supadrive workspace and enter a teammate email before creating an invite.")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("The invite does not copy file contents or open Supadrive files.")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
            }

            shareCard(title: "Team members") {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(teamMembersSummary)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Button("Refresh Members") {
                            controller.requestRefreshTeamState()
                        }
                        .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                        .disabled(!config.workspaceConfigured)
                    }
                    if controller.teamMembers.isEmpty {
                        Text(config.workspaceConfigured ? "No team members loaded yet. Refresh members to see who can access this filespace." : "Join a team before viewing members.")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(controller.teamMembers, id: \.membership.id) { member in
                            teamMemberRow(member)
                        }
                    }
                }
            }

            shareCard(title: "Team invites") {
                VStack(alignment: .leading, spacing: 8) {
                    if controller.teamInvites.isEmpty {
                        Text("No team invites loaded. Refresh invites to see pending, accepted, and revoked invites.")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(controller.teamInvites, id: \.token) { invite in
                            teamInviteRow(invite)
                        }
                    }
                }
            }

            shareCard(title: "On the new Mac") {
                VStack(alignment: .leading, spacing: 6) {
                    checklistStep("Install and open Supadrive on the new Mac.")
                    checklistStep("Join with the Supadrive team invite.")
                    checklistStep("Let Supadrive prepare the folder. The new Mac gets its own \(config.mountPath).")
                    checklistStep("Supadrive Spotlight should find files before they are opened.")
                    checklistStep("Opening media should use sparse range reads; Finder/Get Info should stay at 0 bytes on disk.")
                    HStack {
                        Button("Copy Team Invite Steps") {
                            controller.requestCopyTwoMacValidationChecklist()
                        }
                        .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                    }
                    .padding(.top, 6)
                    Text("The copied steps include no passwords and keep the other Mac on the normal Supadrive team path.")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
            }

            HStack {
                Button("Open Supadrive Home") {
                    controller.requestShowSetup()
                }
                .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                .disabled(config.workspaceConfigured)
                Button("Settings") {
                    controller.requestShowPreferences()
                }
                .buttonStyle(SupadriveSecondaryDashboardButtonStyle())
                Spacer()
                Text(controller.lastMessage)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .truncationMode(.middle)
            }
            Spacer()
        }
        .padding(22)
        .frame(minWidth: 760, minHeight: 700)
        .background(Color(red: 0.965, green: 0.967, blue: 0.972))
        .preferredColorScheme(.light)
    }

    private var config: SupadriveAppConfig {
        controller.config
    }

    private var canCreateInvite: Bool {
        config.workspaceConfigured &&
            config.objectStorageConfigured &&
            teammateEmail.trimmingCharacters(in: .whitespacesAndNewlines).contains("@")
    }

    private var readinessTitle: String {
        config.workspaceConfigured ? "Team ready" : "Team needed"
    }

    private var workspaceSetupNeededText: String {
        config.selectedStorageMode == .supadriveHosted ? "Join a Supadrive team first" : "Create or join a Supadrive team"
    }

    private var storageSummary: String {
        if config.selectedStorageMode == .supadriveHosted {
            return "\(config.planNameValue) / \(config.quotaText)"
        }
        return ([config.selectedStorageProvider.title, config.bucket, config.region].filter { !$0.isEmpty }).joined(separator: " / ")
    }

    private var credentialSummary: String {
        config.credentialReady ? "Ready on this Mac" : "Account access needed"
    }

    private var teamMembersSummary: String {
        let memberCount = controller.teamMembers.count
        let deviceCount = controller.teamDevices.count
        return "\(memberCount) member\(memberCount == 1 ? "" : "s"), \(deviceCount) Mac\(deviceCount == 1 ? "" : "s")"
    }

    private func shareCard<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title)
                .font(.system(size: 15, weight: .bold))
            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(Color.black.opacity(0.08), lineWidth: 1)
        )
    }

    private func teamMemberRow(_ member: SupadriveAccountTeamMember) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(member.user.email)
                    .font(.callout)
                    .fontWeight(.medium)
                Text("\(member.membership.role.capitalized) - \(member.devices.count) Mac\(member.devices.count == 1 ? "" : "s")")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.vertical, 4)
    }

    private func teamInviteRow(_ invite: SupadriveAccountTeamInvite) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(invite.email?.nilIfEmpty ?? "Open invite")
                    .font(.callout)
                    .fontWeight(.medium)
                Text("\(inviteStatus(invite)) - \(invite.role)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button("Copy") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(invite.token, forType: .string)
            }
            .buttonStyle(.borderless)
            if inviteIsPending(invite) {
                Button("Revoke") {
                    controller.requestRevokeTeamInvite(token: invite.token)
                }
                .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 4)
    }

    private func inviteStatus(_ invite: SupadriveAccountTeamInvite) -> String {
        if !(invite.revokedAt ?? "").isEmpty {
            return "Revoked"
        }
        if !(invite.acceptedAt ?? "").isEmpty {
            return "Accepted"
        }
        return "Pending"
    }

    private func inviteIsPending(_ invite: SupadriveAccountTeamInvite) -> Bool {
        (invite.acceptedAt ?? "").isEmpty && (invite.revokedAt ?? "").isEmpty
    }

    private func shareRow(_ title: String, value: String, complete: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: complete ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(complete ? .green : .secondary)
                .frame(width: 18)
            Text(title)
                .fontWeight(.medium)
                .frame(width: 130, alignment: .leading)
            Text(value.isEmpty ? "-" : value)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .textSelection(.enabled)
        }
        .font(.callout)
    }

    private func checklistStep(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "arrow.right.circle")
                .foregroundStyle(.secondary)
            Text(text)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.callout)
    }
}

