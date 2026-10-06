import AppKit
import SwiftUI

struct SupadrivePreferencesView: View {
    enum SetupPath: String, CaseIterable, Identifiable {
        case guided
        case manual

        var id: String { rawValue }

        var title: String {
            switch self {
            case .guided:
                return "Supadrive Team"
            case .manual:
                return "Custom Storage"
            }
        }

        var detail: String {
            switch self {
            case .guided:
                return "Recommended. Supadrive teams handle membership, storage, this Mac's device identity, and Keychain access."
            case .manual:
                return "Connect storage you already control. Supadrive still saves this Mac's access in Keychain."
            }
        }
    }

    @State var draft: SupadriveAppConfig
    @State var workspaceName: String
    @State var validationStatus = "Supadrive refreshes the file list only. Supadrive does not open files."
    @State var accountSetupText = ""
    @State var isValidating = false
    @State var setupPath: SetupPath
    @State var showSupportStorageSetup: Bool
    @State var showSetupTools = false
    @State var showWorkspaceDetails: Bool
    @State var showManualStorageDetails: Bool
    @State var showManualCredentialDetails: Bool
    let onSave: (SupadriveAppConfig) -> Void
    let onStart: () -> Void

    init(config: SupadriveAppConfig, onSave: @escaping (SupadriveAppConfig) -> Void, onStart: @escaping () -> Void) {
        _draft = State(initialValue: config)
        _workspaceName = State(initialValue: config.workspace.isEmpty ? "Workspace" : config.workspace)
        _setupPath = State(initialValue: config.selectedStorageMode == .bringYourOwn ? .manual : .guided)
        _showSupportStorageSetup = State(initialValue: config.selectedStorageMode == .bringYourOwn)
        _showWorkspaceDetails = State(initialValue: !config.workspaceConfigured && config.selectedStorageMode == .bringYourOwn)
        _showManualStorageDetails = State(initialValue: !config.objectStorageConfigured)
        _showManualCredentialDetails = State(initialValue: config.selectedCredentialMode == .accessKeys && !config.credentialReady)
        self.onSave = onSave
        self.onStart = onStart
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text("Supadrive Settings")
                    .font(.title2)
                    .fontWeight(.semibold)
                Spacer()
                Button("Refresh File List") {
                    validate(startAfterSuccess: false)
                }
                .disabled(isValidating || !canValidateStorage)
                Button(startButtonTitle) {
                    if canStartFromPreferences {
                        onSave(normalizedDraft())
                        onStart()
                    } else {
                        validate(startAfterSuccess: true)
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(isValidating || (!canStartFromPreferences && !canValidateStorage))
                Button("Save") {
                    onSave(normalizedDraft())
                }
                .keyboardShortcut("s", modifiers: [.command])
            }
            Form {
                Section("Account") {
                    preferenceStatusRow(
                        "Account",
                        value: draft.accountEmailValue.isEmpty ? "Not signed in" : draft.accountEmailValue,
                        complete: !draft.accountEmailValue.isEmpty
                    )
                    Text("Supadrive teams manage members, filespaces, storage plans, and this Mac's access.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    if showAdvancedProductControls {
                        DisclosureGroup("Advanced Storage", isExpanded: $showSupportStorageSetup) {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Use this only when Supadrive support asks you to connect storage your organization already controls.")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Picker("Storage Source", selection: setupPathBinding) {
                                    ForEach(SetupPath.allCases) { path in
                                        Text(path.title).tag(path)
                                    }
                                }
                                .pickerStyle(.radioGroup)
                                Text(setupPath.detail)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section("Workspace Access") {
                    preferenceStatusRow("This Mac", value: accountSetupStatusText, complete: canStartFromPreferences)
                    if showAdvancedProductControls {
                        ZStack(alignment: .topLeading) {
                            TextEditor(text: $accountSetupText)
                                .font(.system(.caption, design: .monospaced))
                                .frame(minHeight: 70)
                                .scrollContentBackground(.hidden)
                            if accountSetupText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Text("Paste a Supadrive team invite here.")
                                    .font(.caption)
                                    .foregroundStyle(.tertiary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 8)
                                    .allowsHitTesting(false)
                            }
                        }
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                        .overlay(
                            RoundedRectangle(cornerRadius: 8)
                                .stroke(Color.secondary.opacity(0.18), lineWidth: 1)
                        )
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 8) {
                                Button("Apply & Connect") {
                                    applyAccountSetupText(startAfterSuccess: true)
                                }
                                .disabled(accountSetupText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isValidating)
                                Button("Paste") {
                                    pasteAccountSetupFromClipboard()
                                }
                                Button("Import Invite") {
                                    importAccountSetupFile()
                                }
                                Button(startButtonTitle) {
                                    validate(startAfterSuccess: true)
                                }
                                .disabled(isValidating || !canValidateStorage)
                            }
                            DisclosureGroup("Advanced invite tools", isExpanded: $showSetupTools) {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack(spacing: 8) {
                                        Button("Apply Invite") {
                                            applyAccountSetupText(startAfterSuccess: false)
                                        }
                                        .disabled(accountSetupText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                        Button("Get Help") {
                                            copySetupRequest()
                                        }
                                        Button("Clear") {
                                            accountSetupText = ""
                                        }
                                        .disabled(accountSetupText.isEmpty)
                                    }
                                    Text("Use these only if you need to save an invite before connecting this Mac, request help, or clear pasted invite text.")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                .padding(.top, 4)
                            }
                        }
                        Text("Use a Supadrive team invite from your account or teammate. Supadrive saves scoped access in Keychain and checks which files are available without opening them.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        Text(draft.workspaceConfigured ? "This Mac is connected to \(workspaceName)." : "Open Supadrive Home to sign in or create a workspace.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Workspace Summary") {
                    preferenceStatusRow("Next Step", value: preferencesNextStep, complete: canStartFromPreferences)
                    preferenceStatusRow("Team", value: workspaceStatusText, complete: draft.workspaceConfigured)
                    preferenceStatusRow("Storage", value: storageStatusText, complete: draft.objectStorageConfigured)
                    preferenceStatusRow("Account access", value: credentialStatusText, complete: hasCredentialSource)
                    preferenceStatusRow("File list refresh", value: draft.hasCurrentStorageValidation ? draft.lastValidationSummaryValue : "Not current", complete: draft.hasCurrentStorageValidation)
                    Text("Supadrive checks which files are available without opening or downloading them.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                if showManualConfiguration {
                    Section("Supadrive Team") {
                    preferenceStatusRow("Team", value: draft.workspaceConfigured ? "\(workspaceName) / \(draft.planNameValue)" : "Create or join a Supadrive team", complete: draft.workspaceConfigured)
                    preferenceStatusRow("This Mac", value: currentMacDisplayName, complete: !draft.deviceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    DisclosureGroup("Workspace Details", isExpanded: $showWorkspaceDetails) {
                        optionalTextField("Email", text: $draft.accountEmail)
                        textField("Team Name", text: $workspaceName)
                        LabeledContent("Plan") {
                            Text(draft.planNameValue)
                                .foregroundStyle(.secondary)
                        }
                        LabeledContent("Storage Quota") {
                            Text(draft.quotaText)
                                .foregroundStyle(.secondary)
                        }
                        HStack {
                            Button("Create Supadrive Team") {
                                draft = draft.withGeneratedWorkspaceDefaults(workspaceName: workspaceName)
                                validationStatus = "Created a Supadrive team. Save, then connect Supadrive Folder."
                            }
                            Button("Refresh This Mac") {
                                draft.deviceID = SupadriveAppConfig.generatedDeviceID()
                                validationStatus = "Prepared a fresh Supadrive device identity for this Mac."
                            }
                        }
                        HStack {
                            Button("Share Team") {
                                exportWorkspaceFile()
                            }
                            Button("Join Team") {
                                importWorkspaceFile()
                            }
                            Button("Copy Invite") {
                                copyWorkspaceInvite()
                            }
                            Button("Join From Clipboard") {
                                importWorkspaceFromClipboard()
                            }
                        }
                    }
                    Text("Most users should join a Supadrive team. Team invites share no file contents; each Mac receives its own device identity and hidden cache.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                } else {
                    Section("Workspace") {
                        preferenceStatusRow("Team", value: draft.workspaceConfigured ? "\(workspaceName) / \(draft.planNameValue)" : "Join a Supadrive team", complete: draft.workspaceConfigured)
                        preferenceStatusRow("This Mac", value: currentMacDisplayName, complete: !draft.deviceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
	                        Text("Supadrive keeps this Mac connected to the workspace without filling local storage.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if showManualConfiguration {
                    Section("Storage") {
                    Picker("Storage Plan", selection: storageModeBinding) {
                        ForEach(SupadriveAppConfig.StorageMode.allCases) { mode in
                            Text(mode.title).tag(mode)
                        }
                    }
                    Text(draft.selectedStorageMode.subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    preferenceStatusRow("Storage", value: storageStatusText, complete: draft.objectStorageConfigured)
                    HStack {
                        Button("Paste Team Storage") {
                            pasteStorageSetupFromClipboard()
                        }
                        Button("Import Team Storage") {
                            importStorageSetupFile()
                        }
                            Button("Export Storage Details") {
                                exportStorageSetupFile(includeCredentials: false)
                            }
                            .disabled(!draft.objectStorageConfigured)
	                        Button("Export Trusted-Mac Storage...") {
	                            exportStorageSetupFile(includeCredentials: true)
	                        }
                        .disabled(!canExportSetupWithCredentials)
	                        Button("Copy Trusted-Mac Link") {
	                            copySetupLink(includeCredentials: true)
	                        }
                        .disabled(!canExportSetupWithCredentials)
	                        Button("Copy Trusted-Mac Invite") {
	                            copySetupCode(includeCredentials: true)
	                        }
                        .disabled(!canExportSetupWithCredentials)
                    }
                    Text(draft.selectedStorageMode == .supadriveHosted ? "Use the storage assigned to your Supadrive team. Supadrive checks which files are available without opening them." : "Paste or import accepts provider setup text and scoped access.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
	                    Text("Trusted-Mac options contain scoped account access; use only for devices you control, then delete the file or clear the clipboard.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    if draft.selectedStorageMode == .supadriveHosted {
                        Text(draft.objectStorageConfigured ? "\(draft.planNameValue) is connected. Storage details are hidden from the normal team flow." : "Connect the Supadrive team storage plan. Supadrive will save scoped access in Keychain and hide provider details.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        DisclosureGroup("Enter Storage Details", isExpanded: $showManualStorageDetails) {
                            Picker("Storage Provider", selection: storageProviderBinding) {
                                ForEach(SupadriveAppConfig.StorageProvider.allCases) { provider in
                                    Text(provider.title).tag(provider)
                                }
                            }
                            Text(draft.selectedStorageProvider.subtitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            textField("Bucket", text: $draft.bucket)
                            textField("Region", text: $draft.region)
                            Text(draft.selectedStorageProvider.regionHint)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            optionalTextField("Endpoint URL", text: $draft.endpointURL)
                            Text(draft.selectedStorageProvider.endpointHint)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            optionalTextField("Root Prefix", text: $draft.prefix)
                            Text("Root Prefix lets Supadrive use a folder-like area inside the bucket. Leave it blank to use the whole bucket.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                } else if showAdvancedProductControls && draft.objectStorageConfigured {
                    Section("Invite Teammate") {
                        preferenceStatusRow("Storage", value: storageStatusText, complete: draft.objectStorageConfigured)
                        preferenceStatusRow("Account access", value: credentialStatusText, complete: hasCredentialSource)
                        HStack {
                            Button("Export Trusted-Mac Invite") {
                                exportStorageSetupFile(includeCredentials: true)
                            }
                            .disabled(!canExportSetupWithCredentials)
	                            Button("Copy Trusted-Mac Link") {
	                                copySetupLink(includeCredentials: true)
	                            }
                            .disabled(!canExportSetupWithCredentials)
	                            Button("Copy Trusted-Mac Invite") {
	                                copySetupCode(includeCredentials: true)
	                            }
                            .disabled(!canExportSetupWithCredentials)
                        }
                        Text("Use trusted-Mac storage only for a Mac you control. It contains scoped account access; delete the file or clear the clipboard after import.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if showManualConfiguration && draft.selectedStorageMode == .bringYourOwn {
                    Section("Account Access") {
                        Picker("Access Source", selection: credentialModeBinding) {
                            ForEach(SupadriveAppConfig.CredentialMode.allCases) { mode in
                                Text(mode.title).tag(mode)
                            }
                        }
                        Text(draft.selectedCredentialMode.subtitle)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        LabeledContent("Account access") {
                            Text(credentialStatusText)
                                .foregroundStyle(.secondary)
                        }
                        switch draft.selectedCredentialMode {
                        case .accessKeys:
                            HStack {
                                Button("Paste Account Access") {
                                    pasteAccessKeysFromClipboard()
                                }
                                Button("Forget Saved Keys") {
                                    forgetSavedAccessKeys()
                                }
                                .disabled(!SupadriveCredentialStore.hasAccessKeyPair(deviceID: draft.deviceID))
                            }
                            Text("Paste accepts provider access or session text. Save writes it to Keychain and removes it from local settings.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            DisclosureGroup("Enter Account Access", isExpanded: $showManualCredentialDetails) {
                                optionalTextField("Access Key ID", text: $draft.accessKeyID)
                                optionalSecureField("Secret Access Key", text: $draft.secretAccessKey)
                                optionalSecureField("Session Token", text: $draft.sessionToken)
                                Text("Supadrive saves this access in Keychain for this Mac and removes it from local settings after Save.")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        case .localProfile:
                            optionalTextField("Access Source Name", text: $draft.profile)
                            Text("Use this only on Macs where that named access source already exists.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        case .defaultChain:
                            Text("Supadrive will not pass explicit account access. Supadrive uses access already available to this Mac when refreshing the file list.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Text("Secrets are never written to local settings or workspace invites.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } else if showManualConfiguration {
                    Section("Account Access") {
                        LabeledContent("Account access") {
                            Text(credentialStatusText)
                                .foregroundStyle(.secondary)
                        }
                        HStack {
                            Button("Paste Team Storage") {
                                pasteStorageSetupFromClipboard()
                            }
                            Button("Import Team Storage") {
                                importStorageSetupFile()
                            }
                            Button("Forget Saved Keys") {
                                forgetSavedAccessKeys()
                            }
                            .disabled(!SupadriveCredentialStore.hasAccessKeyPair(deviceID: draft.deviceID))
                        }
                        Text("Supadrive team storage saves scoped access in Keychain for this Mac. Secrets are never written to local settings or team invites.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Supadrive Folder") {
                    LabeledContent("This Mac") {
                        Text(currentMacDisplayName)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    LabeledContent("Supadrive Folder") {
                        Text(draft.productMountPath)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    Text(mountPathHelp)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("Opening Supadrive") {
                    Toggle("Open Supadrive at Login", isOn: openAtLoginBinding)
                    Toggle("Open Supadrive Home when Supadrive opens", isOn: openHomeOnLaunchBinding)
                    Text("Open at Login uses macOS Login Items when available. Supadrive connects the folder automatically after your workspace is ready. Supadrive Home opens by default so Supadrive does not disappear into the menu bar.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                if showAdvancedProductControls {
                    DisclosureGroup("Support Details") {
                            Text("These values are for Supadrive support. Normal use does not require them.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        optionalTextField("Account Service", text: $draft.accountServiceURL)
                        Text("Leave this as Supadrive's default account service unless Supadrive support gives you a private endpoint.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        textField("Team Name", text: $draft.workspace)
                        textField("This Mac Reference", text: $draft.deviceID)
                        optionalTextField("Account Reference", text: $draft.tenantID)
                        optionalTextField("Team Reference", text: $draft.workspaceID)
                        LabeledContent("File Update Setting") {
                            Text(draft.workspaceKeySummary)
                                .foregroundStyle(.secondary)
                        }
                        Button("Use Supadrive Defaults") {
                            draft = draft.withDefaultWorkspaceKeys()
                            validationStatus = "Using Supadrive's default file update location."
                        }
                        DisclosureGroup("Advanced file update settings") {
                            textField("File Updates", text: $draft.controlKey)
                            textField("Playback Priority", text: $draft.priorityKey)
                        }
                        Text("Supadrive creates this automatically. Change it only if Supadrive support gives you exact values.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .formStyle(.grouped)
            Text(validationStatus)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(.secondary)
                .lineLimit(4)
                .textSelection(.enabled)
            Spacer()
        }
        .padding(20)
    }
}

