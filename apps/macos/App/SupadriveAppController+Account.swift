import AppKit

@MainActor
extension SupadriveAppController {
    func requestCreateLocalWorkspace() {
        var updated = config.withGeneratedWorkspaceDefaults(workspaceName: config.workspace.isEmpty ? "Workspace" : config.workspace)
        updated.lastValidationAt = nil
        updated.lastValidationSummary = nil
        updated.lastValidationStorageSignature = nil
        do {
            try updated.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            lastMessage = "Workspace created for this Mac."
            SupadriveAppLog.append("workspace created from setup workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) device=\(config.deviceID)")
            rebuildMenu()
        } catch {
            lastMessage = "Workspace creation failed: \(error.localizedDescription)"
            SupadriveAppLog.append("workspace creation from setup failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestPasteWorkspaceInvite() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            lastMessage = "Clipboard does not contain a Supadrive team invite."
            rebuildMenu()
            return
        }
        do {
            let share = try SupadriveWorkspaceShareFile.read(from: text)
            let updated = share.applying(to: config).resolvedForCurrentBundle()
            try updated.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            lastMessage = "Supadrive team invite imported. Choose an account access method, then connect Supadrive Folder."
            SupadriveAppLog.append("workspace setup pasted from setup workspace=\(config.workspace) tenant=\(config.tenantIDValue) workspaceID=\(config.workspaceIDValue) device=\(config.deviceID)")
            rebuildMenu()
        } catch {
            do {
                let setup = try SupadriveStorageSetupPasteParser.parse(text)
                let result = config.applying(storageSetup: setup)
                try result.config.save()
                config = SupadriveAppConfig.load()
                refreshStatus(silent: true)
                lastMessage = result.controllerImportMessage(savedConfig: config)
                SupadriveAppLog.append("storage setup pasted from setup applied=\(result.summary) hasCredentials=\(setup.credentials != nil) hasProfile=\(setup.profile != nil)")
                rebuildMenu()
            } catch {
                lastMessage = "Clipboard import failed. Paste a Supadrive team invite or storage details."
                SupadriveAppLog.append("clipboard setup import failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestPasteSetupAndStart() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            lastMessage = "Clipboard does not contain a Supadrive team invite."
            rebuildMenu()
            return
        }
        do {
            let message = try saveSetupText(text, source: "clipboard")
            lastMessage = "\(message) Refreshing the file list next."
            SupadriveAppLog.append("setup pasted with validate/start requested")
            rebuildMenu()
            validateStorageAfterSetupImport()
        } catch {
            lastMessage = "Clipboard import failed. Paste a Supadrive team invite or storage details."
            SupadriveAppLog.append("paste setup and start failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestApplySetupTextAndStart(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            lastMessage = "Enter a Supadrive team invite first."
            rebuildMenu()
            return
        }
        do {
            let message = try saveSetupText(trimmed, source: "setup text field")
            lastMessage = "\(message) Refreshing the file list next."
            SupadriveAppLog.append("setup text field import requested validate/start")
            rebuildMenu()
            validateStorageAfterSetupImport()
        } catch {
            lastMessage = "Team invite import failed. Enter a Supadrive team invite or storage details."
            SupadriveAppLog.append("setup text field import failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestAcceptTeamInvite(email: String, token: String) {
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedEmail.contains("@"), !trimmedToken.isEmpty else {
            lastMessage = "Enter your email and team invite."
            rebuildMenu()
            return
        }
        lastMessage = "Joining Supadrive team..."
        rebuildMenu()
        let deviceID = config.deviceID
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let response = try await SupadriveAccountBackendClient.acceptInvite(
                    baseURL: config.accountServiceBaseURL,
                    email: trimmedEmail,
                    token: trimmedToken,
                    deviceID: deviceID
                )
                if let token = response.sessionToken, let expiresAt = response.sessionExpiresAt {
                    try SupadriveAccountSessionStore.save(token: token, expiresAt: expiresAt, deviceID: config.deviceID)
                }
                let updated = config.applying(accountInvite: response.appConfig).applyingAccountCredentialDefaults(previous: config)
                try updated.save()
                config = SupadriveAppConfig.load()
                refreshStatus(silent: true)
                lastMessage = "Joined \(config.workspace). Supadrive is preparing the filespace."
                SupadriveAppLog.append("team invite accepted team=\(response.team.id) workspace=\(response.workspace.id) emailSet=\(!config.accountEmailValue.isEmpty)")
                rebuildMenu()
                requestRefreshTeamState(silent: true)
                validateStorageAfterSetupImport()
            } catch {
                lastMessage = "Could not join this Supadrive team. Check the invite and try again."
                SupadriveAppLog.append("team invite accept failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestSignIn(email: String) {
        requestSendSignInCode(email: email)
    }

    func requestSendSignInCode(email: String) {
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedEmail.contains("@") else {
            lastMessage = "Enter your email."
            rebuildMenu()
            return
        }
        lastMessage = "Sending Supadrive sign-in code..."
        rebuildMenu()
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let response = try await SupadriveAccountBackendClient.requestLoginCode(
                    baseURL: config.accountServiceBaseURL,
                    email: trimmedEmail
                )
                if let code = response.devCode?.trimmingCharacters(in: .whitespacesAndNewlines), !code.isEmpty {
                    lastMessage = "Your Supadrive sign-in code is \(code)."
                } else {
                    lastMessage = "Enter the sign-in code sent to \(response.email)."
                }
                SupadriveAppLog.append("account login code requested emailSet=true expiresAt=\(response.expiresAt) devCodeReturned=\(response.devCode == nil ? "no" : "yes")")
                rebuildMenu()
            } catch {
                lastMessage = "Could not send a sign-in code. Create a workspace on this Mac, or try signing in again later."
                SupadriveAppLog.append("account login code request failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestVerifySignInCode(email: String, code: String) {
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedEmail.contains("@"), !trimmedCode.isEmpty else {
            lastMessage = "Enter your email and sign-in code."
            rebuildMenu()
            return
        }
        lastMessage = "Signing in to Supadrive..."
        rebuildMenu()
        let deviceID = config.deviceID
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let response = try await SupadriveAccountBackendClient.verifyLoginCode(
                    baseURL: config.accountServiceBaseURL,
                    email: trimmedEmail,
                    code: trimmedCode,
                    deviceID: deviceID
                )
                try applyAccountLoginResponse(response, email: trimmedEmail)
            } catch {
                lastMessage = "Could not verify that sign-in code."
                SupadriveAppLog.append("account login code verify failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func applyAccountLoginResponse(_ response: SupadriveAccountLoginResponse, email: String) throws {
        guard let appConfig = response.appConfigs.first else {
            throw SupadriveRuntime.RuntimeError(output: "This account has no Supadrive teams.")
        }
        if let token = response.sessionToken, let expiresAt = response.sessionExpiresAt {
            try SupadriveAccountSessionStore.save(token: token, expiresAt: expiresAt, deviceID: config.deviceID)
        }
        let updated = config.applying(accountInvite: appConfig).applyingAccountCredentialDefaults(previous: config)
        try updated.save()
        config = SupadriveAppConfig.load()
        refreshStatus(silent: true)
        lastMessage = "Signed in to \(config.workspace). Supadrive is preparing the filespace."
        SupadriveAppLog.append("account login succeeded teams=\(response.teams.count) workspace=\(config.workspaceIDValue) emailSet=\(!email.isEmpty) sessionSaved=\(response.sessionToken == nil ? "no" : "yes")")
        rebuildMenu()
        requestRefreshTeamState(silent: true)
        validateStorageAfterSetupImport()
    }

    func requestCreateTeam(email: String, teamName: String) {
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedTeamName = teamName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedEmail.contains("@"), !trimmedTeamName.isEmpty else {
            lastMessage = "Enter your email and team name."
            rebuildMenu()
            return
        }
        lastMessage = "Creating Supadrive team..."
        rebuildMenu()
        let storage = config.objectStorageConfigured ? config.accountStorageConfig : nil
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let user = try await SupadriveAccountBackendClient.createUser(
                    baseURL: config.accountServiceBaseURL,
                    email: trimmedEmail
                )
                let response = try await SupadriveAccountBackendClient.createTeam(
                    baseURL: config.accountServiceBaseURL,
                    ownerUserID: user.id,
                    teamName: trimmedTeamName,
                    workspaceName: trimmedTeamName,
                    deviceID: config.deviceID,
                    storage: storage
                )
                if let token = response.sessionToken, let expiresAt = response.sessionExpiresAt {
                    try SupadriveAccountSessionStore.save(token: token, expiresAt: expiresAt, deviceID: config.deviceID)
                }
                var updated = config.applying(accountInvite: response.appConfig).applyingAccountCredentialDefaults(previous: config)
                updated.accountEmail = trimmedEmail
                updated.lastValidationAt = nil
                updated.lastValidationSummary = nil
                updated.lastValidationStorageSignature = nil
                try updated.save()
                config = SupadriveAppConfig.load()
                fileSpaces = []
                refreshStatus(silent: true)
                lastMessage = "Created \(response.team.name). Create your first filespace."
                SupadriveAppLog.append("team created from app team=\(response.team.id) workspace=\(response.workspace.id) emailSet=\(!config.accountEmailValue.isEmpty)")
                rebuildMenu()
                requestRefreshTeamState(silent: true)
            } catch {
                lastMessage = "Could not create this Supadrive workspace. Check your account and try again."
                SupadriveAppLog.append("team create failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestCreateTeamInvite(email: String) {
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedEmail.contains("@") else {
            lastMessage = "Enter a teammate email."
            rebuildMenu()
            return
        }
        guard config.workspaceConfigured else {
            lastMessage = "Create or join a Supadrive team before inviting teammates."
            rebuildMenu()
            return
        }
        lastMessage = "Creating team invite..."
        rebuildMenu()
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let invite = try await SupadriveAccountBackendClient.createInvite(
                    baseURL: config.accountServiceBaseURL,
                    teamID: config.tenantIDValue,
                    workspaceID: config.workspaceIDValue,
                    email: trimmedEmail,
                    createdBy: config.accountEmailValue,
                    sessionToken: SupadriveAccountSessionStore.token(deviceID: config.deviceID)
                )
                teamInvites = [invite] + teamInvites.filter { $0.token != invite.token }
                lastMessage = "Created team invite for \(trimmedEmail). Supadrive sends it automatically when invite delivery is configured."
                SupadriveAppLog.append("team invite created team=\(config.tenantIDValue) workspace=\(config.workspaceIDValue) emailSet=true")
                rebuildMenu()
            } catch {
                lastMessage = "Could not create a team invite."
                SupadriveAppLog.append("team invite create failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestRefreshTeamInvites(silent: Bool = false) {
        guard config.workspaceConfigured else {
            if !silent {
                lastMessage = "Join a Supadrive team before checking invites."
                rebuildMenu()
            }
            return
        }
        if !silent {
            lastMessage = "Checking team invites..."
            rebuildMenu()
        }
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let invites = try await SupadriveAccountBackendClient.listInvites(
                    baseURL: config.accountServiceBaseURL,
                    teamID: config.tenantIDValue,
                    sessionToken: SupadriveAccountSessionStore.token(deviceID: config.deviceID)
                )
                let pending = invites.filter { ($0.acceptedAt ?? "").isEmpty && ($0.revokedAt ?? "").isEmpty }.count
                let accepted = invites.filter { !($0.acceptedAt ?? "").isEmpty }.count
                let revoked = invites.filter { !($0.revokedAt ?? "").isEmpty }.count
                teamInvites = invites
                if !silent {
                    lastMessage = "Team invites: \(pending) pending, \(accepted) accepted, \(revoked) revoked."
                }
                SupadriveAppLog.append("team invites refreshed team=\(config.tenantIDValue) pending=\(pending) accepted=\(accepted) revoked=\(revoked)")
                rebuildMenu()
            } catch {
                if !silent {
                    lastMessage = "Could not check team invites."
                }
                SupadriveAppLog.append("team invite refresh failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestRefreshTeamState(silent: Bool = false) {
        guard config.workspaceConfigured else {
            if !silent {
                lastMessage = "Join a Supadrive team before checking members."
                rebuildMenu()
            }
            return
        }
        if !silent {
            lastMessage = "Checking team members..."
            rebuildMenu()
        }
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let state = try await SupadriveAccountBackendClient.teamState(
                    baseURL: config.accountServiceBaseURL,
                    teamID: config.tenantIDValue,
                    sessionToken: SupadriveAccountSessionStore.token(deviceID: config.deviceID)
                )
                teamMembers = state.members
                teamDevices = state.devices
                fileSpaces = state.fileSpaces
                if !silent {
                    lastMessage = "Team has \(state.members.count) member\(state.members.count == 1 ? "" : "s"), \(state.devices.count) Mac\(state.devices.count == 1 ? "" : "s"), and \(state.fileSpaces.count) filespace\(state.fileSpaces.count == 1 ? "" : "s")."
                }
                SupadriveAppLog.append("team state refreshed team=\(config.tenantIDValue) members=\(state.members.count) devices=\(state.devices.count) workspaces=\(state.workspaces.count) fileSpaces=\(state.fileSpaces.count)")
                rebuildMenu()
            } catch {
                if !silent {
                    lastMessage = "Could not check team members."
                }
                SupadriveAppLog.append("team state refresh failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestCreateFileSpace(name: String) {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard config.workspaceConfigured else {
            lastMessage = "Create or join a Supadrive team first."
            rebuildMenu()
            return
        }
        guard !trimmedName.isEmpty else {
            lastMessage = "Enter a filespace name."
            rebuildMenu()
            return
        }
        guard let sessionToken = SupadriveAccountSessionStore.token(deviceID: config.deviceID) else {
            lastMessage = "Sign in before creating a filespace."
            rebuildMenu()
            return
        }
        lastMessage = "Creating filespace..."
        rebuildMenu()
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let response = try await SupadriveAccountBackendClient.createFileSpace(
                    baseURL: config.accountServiceBaseURL,
                    teamID: config.tenantIDValue,
                    workspaceID: config.workspaceIDValue,
                    name: trimmedName,
                    deviceID: config.deviceID,
                    sessionToken: sessionToken
                )
                var updated = config.applying(accountInvite: response.appConfig).applyingAccountCredentialDefaults(previous: config)
                updated.lastValidationAt = nil
                updated.lastValidationSummary = nil
                updated.lastValidationStorageSignature = nil
                try updated.save()
                config = SupadriveAppConfig.load()
                fileSpaces.append(response.fileSpace)
                fileSpaces.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
                lastMessage = "Created \(response.fileSpace.name). Supadrive is connecting the filespace."
                SupadriveAppLog.append("filespace created team=\(config.tenantIDValue) workspace=\(config.workspaceIDValue) fileSpace=\(response.fileSpace.id) name=\(response.fileSpace.name)")
                rebuildMenu()
                refreshStatus(silent: true)
                validateStorageAfterSetupImport()
            } catch {
                lastMessage = "Could not create that filespace."
                SupadriveAppLog.append("filespace create failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestSelectFileSpace(_ fileSpace: SupadriveAccountFileSpace) {
        guard config.workspaceConfigured else {
            lastMessage = "Create or join a Supadrive team first."
            rebuildMenu()
            return
        }
        do {
            var updated = config
            updated.fileSpaceID = fileSpace.id
            updated.fileSpace = fileSpace.name
            updated.prefix = fileSpace.objectPrefix
            updated.controlKey = fileSpace.controlKey
            updated.priorityKey = fileSpace.priorityKey
            updated.lastValidationAt = nil
            updated.lastValidationSummary = nil
            updated.lastValidationStorageSignature = nil
            try updated.save()
            config = SupadriveAppConfig.load()
            lastMessage = "Selected \(fileSpace.name). Supadrive is connecting the filespace."
            SupadriveAppLog.append("filespace selected team=\(config.tenantIDValue) workspace=\(config.workspaceIDValue) fileSpace=\(fileSpace.id)")
            rebuildMenu()
            refreshStatus(silent: true)
            validateStorageAfterSetupImport()
        } catch {
            lastMessage = "Could not select that filespace."
            SupadriveAppLog.append("filespace select failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestPublishWorkspaceStorage(silent: Bool = false) {
        guard config.workspaceConfigured, config.objectStorageConfigured else {
            if !silent {
                lastMessage = "Create or join a Supadrive team and connect storage first."
                rebuildMenu()
            }
            return
        }
        guard let sessionToken = SupadriveAccountSessionStore.token(deviceID: config.deviceID) else {
            if !silent {
                lastMessage = "Sign in before updating team storage."
                rebuildMenu()
            }
            SupadriveAppLog.append("workspace storage publish skipped: no account session")
            return
        }
        let storage = config.accountStorageConfig
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                let workspace = try await SupadriveAccountBackendClient.updateWorkspaceStorage(
                    baseURL: config.accountServiceBaseURL,
                    teamID: config.tenantIDValue,
                    workspaceID: config.workspaceIDValue,
                    storage: storage,
                    sessionToken: sessionToken
                )
                if !silent {
                    lastMessage = "Team storage updated."
                }
                SupadriveAppLog.append("workspace storage published team=\(config.tenantIDValue) workspace=\(workspace.id) bucket=\(storage.bucket) region=\(storage.region) endpointSet=\((storage.endpointURL ?? "").isEmpty == false) prefix=\(storage.prefix ?? "")")
                rebuildMenu()
            } catch {
                if !silent {
                    lastMessage = "Could not update team storage."
                }
                SupadriveAppLog.append("workspace storage publish failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestRevokeTeamInvite(token: String) {
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedToken.isEmpty else {
            lastMessage = "Enter a team invite token to revoke."
            rebuildMenu()
            return
        }
        lastMessage = "Revoking team invite..."
        rebuildMenu()
        Task {
            do {
                try await SupadriveAccountBackendRuntime.ensureStarted(config: config)
                _ = try await SupadriveAccountBackendClient.revokeInvite(
                    baseURL: config.accountServiceBaseURL,
                    token: trimmedToken,
                    sessionToken: SupadriveAccountSessionStore.token(deviceID: config.deviceID)
                )
                teamInvites = teamInvites.map { invite in
                    guard invite.token == trimmedToken else { return invite }
                    var copy = invite
                    copy.revokedAt = ISO8601DateFormatter().string(from: Date())
                    return copy
                }
                lastMessage = "Team invite revoked."
                SupadriveAppLog.append("team invite revoked team=\(config.tenantIDValue)")
                rebuildMenu()
            } catch {
                lastMessage = "Could not revoke that team invite."
                SupadriveAppLog.append("team invite revoke failed: \(error.localizedDescription)")
                rebuildMenu()
            }
        }
    }

    func requestSaveAccountEmail(_ email: String) {
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            var updated = config
            updated.accountEmail = trimmed.nilIfEmpty
            try updated.save()
            config = SupadriveAppConfig.load()
            SupadriveAppLog.append("account email saved hasEmail=\(!config.accountEmailValue.isEmpty)")
            rebuildMenu()
        } catch {
            lastMessage = "Supadrive could not save the account email."
            SupadriveAppLog.append("account email save failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestPasteStorageSetup() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            lastMessage = "Clipboard does not contain Supadrive storage details."
            rebuildMenu()
            return
        }
        do {
            let setup = try SupadriveStorageSetupPasteParser.parse(text)
            let result = config.applying(storageSetup: setup)
            try result.config.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            lastMessage = result.controllerImportMessage(savedConfig: config)
            SupadriveAppLog.append("storage setup pasted from setup applied=\(result.summary) hasCredentials=\(setup.credentials != nil) hasProfile=\(setup.profile != nil)")
            rebuildMenu()
        } catch {
            lastMessage = "Clipboard does not contain Supadrive storage details."
            SupadriveAppLog.append("storage setup paste failed from setup: \(error.localizedDescription)")
            rebuildMenu()
        }
    }

    func requestPasteAccessKeys() {
        guard let text = NSPasteboard.general.string(forType: .string),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            lastMessage = "Clipboard does not contain account access."
            rebuildMenu()
            return
        }
        do {
            let credentials = try SupadriveAccessKeyPasteParser.parse(text)
            var updated = config
            updated.credentialMode = SupadriveAppConfig.CredentialMode.accessKeys.rawValue
            updated.profile = nil
            updated.accessKeyID = credentials.accessKeyID
            updated.secretAccessKey = credentials.secretAccessKey
            updated.sessionToken = credentials.sessionToken
            updated.lastValidationAt = nil
            updated.lastValidationSummary = nil
            updated.lastValidationStorageSignature = nil
            try updated.save()
            config = SupadriveAppConfig.load()
            refreshStatus(silent: true)
            lastMessage = credentials.sessionToken == nil ?
                "Account access saved to Keychain. Refresh the file list next." :
                "Session access saved to Keychain. Refresh the file list next."
            SupadriveAppLog.append("access key material pasted from setup device=\(config.deviceID) hasSessionToken=\(credentials.sessionToken != nil)")
            rebuildMenu()
        } catch {
            lastMessage = "Could not parse account access from the clipboard."
            SupadriveAppLog.append("access key paste from setup failed: \(error.localizedDescription)")
            rebuildMenu()
        }
    }
}
