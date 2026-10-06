import SwiftUI

struct AccountSettingsView: View {
    @ObservedObject var model: AppModel

    @Environment(\.dismiss) private var dismiss
    @State private var confirmingSignOut = false
    @State private var spaceToDelete: FileSpace?
    @State private var deletePhrase = ""
    @State private var deleteCode = ""
    @State private var inviteEmail = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: SupadriveDesign.looseSpacing) {
                accountSection
                planSection
                membersSection
                spacesSection
                aboutSection
            }
            .frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
            .padding(SupadriveDesign.screenPadding)
        }
        .background(SupadriveDesign.pageBackground)
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
            }
        }
        .confirmationDialog(
            "Sign out of Supadrive on this device?",
            isPresented: $confirmingSignOut,
            titleVisibility: .visible
        ) {
            Button("Sign Out", role: .destructive) {
                model.signOut()
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You’ll need to sign in again on this device.")
        }
        .sheet(item: $spaceToDelete) { space in
            NavigationStack {
                Form {
                    Section {
                        Text("This Space stays available for 7 days, then it is removed for everyone.")
                        Text("Type “delete space” and the code sent to \(model.email).")
                    }
                    Section("Confirmation") {
                        TextField("delete space", text: $deletePhrase)
                            .font(.system(.body, design: .monospaced))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    Section("Sign-in code") {
                        TextField("6-digit code", text: $deleteCode)
                            .keyboardType(.numberPad)
                    }
                }
                .navigationTitle("Delete \(space.name)?")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { spaceToDelete = nil }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Schedule") {
                            Task {
                                await model.deleteSpace(
                                    space,
                                    confirmationPhrase: deletePhrase,
                                    code: deleteCode.filter(\.isNumber)
                                )
                                spaceToDelete = nil
                            }
                        }
                        .disabled(deletePhrase != "delete space" || deleteCode.filter(\.isNumber).count != 6)
                    }
                }
                .task {
                    deletePhrase = ""
                    deleteCode = ""
                    await model.requestDeletionCode()
                }
            }
        }
    }

    private var accountSection: some View {
        SettingsSection(
            title: "Account",
            description: "The Supadrive account signed in on this device."
        ) {
            HStack(spacing: SupadriveDesign.standardSpacing) {
                AccountAvatar(initials: AccountName.initials(from: model.email), size: 40)
                VStack(alignment: .leading, spacing: 2) {
                    Text(AccountName.display(from: model.email))
                        .font(.body)
                        .foregroundStyle(SupadriveDesign.primaryText)
                    Text(model.email)
                        .font(.subheadline)
                        .foregroundStyle(SupadriveDesign.secondaryText)
                }
                Spacer(minLength: 0)
            }
            .padding(SupadriveDesign.contentPadding)
            Button("Sign Out", role: .destructive) {
                confirmingSignOut = true
            }
            .font(.body)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(SupadriveDesign.contentPadding)
            .overlay(alignment: .top) {
                Rectangle()
                    .fill(SupadriveDesign.secondaryBorder)
                    .frame(height: SupadriveDesign.hairline)
            }
        }
    }

    @ViewBuilder private var planSection: some View {
        if let usage = model.directory?.usage {
            SettingsSection(
                title: "Plan",
                description: "Seats include pooled storage. Checkout is not connected yet."
            ) {
                SettingsRow(label: "Current plan", value: usage.planName, first: true)
                SettingsRow(label: "Seats", value: "\(usage.memberCount) / \(usage.maxMembers)")
                SettingsRow(
                    label: "Storage",
                    value: "\(ByteCountFormatter.string(fromByteCount: usage.usedBytes, countStyle: .file)) of \(ByteCountFormatter.string(fromByteCount: usage.quotaBytes, countStyle: .file))"
                )
            }
        }
    }

    private var membersSection: some View {
        SettingsSection(
            title: "Members",
            description: "People who can access this workspace."
        ) {
            let members = model.directory?.members ?? []
            if members.isEmpty {
                SettingsRow(label: "Members", value: "Loading…", first: true)
            } else {
                ForEach(Array(members.enumerated()), id: \.element.id) { index, member in
                    SettingsRow(
                        label: member.email,
                        value: member.role == "owner" ? "Owner" : "Member",
                        first: index == 0
                    )
                }
            }
            if model.isOwner {
                HStack(spacing: SupadriveDesign.compactSpacing) {
                    TextField("Invite email", text: $inviteEmail)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.emailAddress)
                        .font(.subheadline)
                    Button("Invite") {
                        let email = inviteEmail
                        inviteEmail = ""
                        Task { await model.inviteMember(email: email) }
                    }
                    .font(.subheadline)
                    .disabled(inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .padding(SupadriveDesign.contentPadding)
                .overlay(alignment: .top) {
                    Rectangle()
                        .fill(SupadriveDesign.secondaryBorder)
                        .frame(height: SupadriveDesign.hairline)
                }
            }
        }
    }

    private var spacesSection: some View {
        SettingsSection(
            title: "Spaces",
            description: "Spaces in this workspace."
        ) {
            if model.selectedSpaces.isEmpty {
                SettingsRow(
                    label: "No Spaces yet",
                    value: "Create a Space from the Spaces screen.",
                    first: true
                )
            } else {
                ForEach(Array(model.selectedSpaces.enumerated()), id: \.element.id) { index, space in
                    SettingsRow(
                        label: space.name,
                        value: space.purgeAt == nil ? "" : "Scheduled for deletion",
                        first: index == 0
                    ) {
                        Menu {
                            if space.purgeAt == nil {
                                Button("Delete Space", role: .destructive) {
                                    spaceToDelete = space
                                }
                            } else {
                                Button("Keep Space") {
                                    Task { await model.cancelSpaceDeletion(space) }
                                }
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                                .font(.body)
                                .foregroundStyle(SupadriveDesign.secondaryText)
                        }
                    }
                }
            }
        }
    }

    private var aboutSection: some View {
        SettingsSection(title: "About") {
            SettingsRow(label: "Version", value: appVersion, first: true)
            SettingsRow(label: "API", value: SupadriveMobileConfiguration.apiBaseURL.absoluteString)
        }
    }

    private var appVersion: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "—"
        return "\(version) (\(build))"
    }
}
