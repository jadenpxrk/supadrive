import FileProvider
import Foundation

@MainActor
final class AppModel: ObservableObject {
    @Published var email = ""
    @Published var code = ""
    @Published var codeRequested = false
    @Published var spaces: [FileSpace] = []
    @Published var status = ""
    @Published var loading = false
    @Published var signedIn = false
    @Published private(set) var sessionReady = false
    @Published private(set) var directory: TeamDirectory?
    @Published private(set) var selectedTeamID: String?
    @Published private(set) var selectedWorkspaceID: String?

    var canCreateSpace: Bool { createScope != nil }
    var isOwner: Bool { directory?.currentUserRole == "owner" }
    var workspaceChoices: [LoginTeam] { memberships }
    var selectedSpaces: [FileSpace] {
        guard let selectedTeamID, let selectedWorkspaceID else { return [] }
        return spaces.filter { $0.teamID == selectedTeamID && $0.workspaceID == selectedWorkspaceID }
    }
    var selectedWorkspaceName: String {
        memberships.first {
            $0.team.id == selectedTeamID && $0.workspace.id == selectedWorkspaceID
        }?.workspace.name ?? "Select workspace"
    }

    private let api = SupadriveAPIClient()
    private let secureStore = SecureStore()
    private let selectionDefaults = UserDefaults.standard
    private var session: AccountSession?
    private var memberships: [LoginTeam] = []
    private(set) var userID: String?
    private var sessionGeneration = 0
    private var selectionGeneration = 0

    init() {
#if DEBUG
        if SupadrivePreviewMode.isActive {
            email = SupadrivePreviewMode.accountEmail
            spaces = SupadrivePreviewMode.spaces
            if let firstSpace = spaces.first {
                selectedTeamID = firstSpace.teamID
                selectedWorkspaceID = firstSpace.workspaceID
            }
            status = SupadrivePreviewMode.status
            signedIn = SupadrivePreviewMode.screen != .login
            sessionReady = true
            return
        }
#endif
        Task { await restore() }
    }

    func requestCode() async {
        await run {
            try await self.api.requestLoginCode(email: self.email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
            self.codeRequested = true
            self.status = "Check your email for the six-digit code."
        }
    }

    func verifyCode() async {
        sessionGeneration &+= 1
        let generation = sessionGeneration
        await run {
            let deviceID = self.session?.deviceID ?? "ios-\(UUID().uuidString.lowercased())"
            let response = try await self.api.verifyLoginCode(email: self.email, code: self.code, deviceID: deviceID)
            guard generation == self.sessionGeneration else { return }
            guard let token = response.sessionToken, let expiresAt = response.sessionExpiresAt else { throw SupadriveMobileError.invalidResponse }
            let session = AccountSession(token: token, expiresAt: expiresAt, deviceID: deviceID)
            try self.secureStore.saveSession(session)
            self.session = session
            self.signedIn = true
            try await self.loadSpaces(from: response, generation: generation)
        }
    }

    func createSpace(named name: String) async {
        await run {
            let generation = self.sessionGeneration
            guard let scope = self.createScope else {
                throw SupadriveMobileError.invalidConfiguration("Sign in to a workspace before creating a Space.")
            }
            let created = try await self.api.createFileSpace(
                teamID: scope.teamID,
                workspaceID: scope.workspaceID,
                name: name,
                deviceID: scope.deviceID,
                token: scope.token
            )
            guard generation == self.sessionGeneration, self.session?.token == scope.token else { return }
            let space = created.resolvedSpace
            if !self.spaces.contains(where: { $0.id == space.id }) {
                self.spaces.append(space)
                self.spaces.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            }
            await self.reloadDirectory()
        }
    }

    func deleteSpace(_ space: FileSpace, confirmationPhrase: String, code: String) async {
        await run {
            guard let session = self.session else { throw SupadriveMobileError.missingSession }
            try await self.api.deleteFileSpace(
                teamID: space.teamID,
                workspaceID: space.workspaceID,
                fileSpaceID: space.id,
                confirmationPhrase: confirmationPhrase,
                code: code,
                token: session.token
            )
            await self.reloadDirectory()
        }
    }

    func cancelSpaceDeletion(_ space: FileSpace) async {
        await run {
            guard let session = self.session else { throw SupadriveMobileError.missingSession }
            try await self.api.cancelFileSpaceDeletion(
                teamID: space.teamID,
                workspaceID: space.workspaceID,
                fileSpaceID: space.id,
                token: session.token
            )
            await self.reloadDirectory()
        }
    }

    func requestDeletionCode() async {
        await run {
            try await self.api.requestLoginCode(email: self.email)
        }
    }

    func inviteMember(email: String) async {
        await run {
            guard let session = self.session, let teamID = self.createScope?.teamID else {
                throw SupadriveMobileError.missingSession
            }
            _ = try await self.api.createInvite(
                teamID: teamID,
                email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                defaultAccess: "write",
                token: session.token
            )
            await self.reloadDirectory()
        }
    }

    func selectWorkspace(teamID: String, workspaceID: String) {
        guard memberships.contains(where: { $0.team.id == teamID && $0.workspace.id == workspaceID }) else { return }
        selectedTeamID = teamID
        selectedWorkspaceID = workspaceID
        selectionGeneration &+= 1
        let generation = selectionGeneration
        let token = session?.token
        if let userID {
            saveSelection(teamID: teamID, workspaceID: workspaceID, for: userID)
        }
        directory = nil
        guard let token else { return }
        Task { await reloadDirectory(teamID: teamID, workspaceID: workspaceID, token: token, generation: generation) }
    }

    func selectWorkspace(for space: FileSpace) {
        selectWorkspace(teamID: space.teamID, workspaceID: space.workspaceID)
    }

    func credential(for space: FileSpace) -> MobileCredential? {
#if DEBUG
        if SupadrivePreviewMode.isActive { return SupadrivePreviewMode.credential }
#endif
        guard let session,
              let objectPrefix = space.appConfig.objectPrefix,
              !objectPrefix.isEmpty else { return nil }
        return MobileCredential(
            sessionToken: session.token,
            deviceID: session.deviceID,
            teamID: space.teamID,
            workspaceID: space.workspaceID,
            fileSpaceID: space.id,
            objectPrefix: objectPrefix
        )
    }

    func signOut() {
        let token = session?.token
        sessionGeneration &+= 1
        selectionGeneration &+= 1
        secureStore.deleteSession()
        session = nil
        signedIn = false
        email = ""
        code = ""
        codeRequested = false
        spaces = []
        directory = nil
        memberships = []
        userID = nil
        selectedTeamID = nil
        selectedWorkspaceID = nil
        status = ""
        loading = false
        try? FileManager.default.removeItem(at: FileThumbnailCache.rootDirectory)
        URLCache.shared.removeAllCachedResponses()
        Task {
            if let token { try? await api.revokeSession(token: token) }
            await Self.removeLeftoverFileProviderDomains()
        }
    }

    private func restore() async {
        let generation = sessionGeneration
        defer { sessionReady = true }
        await Self.removeLeftoverFileProviderDomains()
        guard generation == sessionGeneration else { return }
        do {
            let restoredSession = try secureStore.loadSession()
            let response = try await api.restoreSession(token: restoredSession.token, deviceID: restoredSession.deviceID)
            guard generation == self.sessionGeneration else { return }
            self.session = restoredSession
            signedIn = true
            email = response.user.email
            try await loadSpaces(from: response, generation: generation)
        } catch {
            if generation == sessionGeneration { signedIn = false }
        }
    }

    private var createScope: (teamID: String, workspaceID: String, deviceID: String, token: String)? {
        guard let session, let selectedTeamID, let selectedWorkspaceID,
              memberships.contains(where: {
                  $0.team.id == selectedTeamID && $0.workspace.id == selectedWorkspaceID
              }) else { return nil }
        return (selectedTeamID, selectedWorkspaceID, session.deviceID, session.token)
    }

    private func loadSpaces(from response: LoginResponse, generation: Int) async throws {
        guard generation == sessionGeneration, let session else { return }
        let sessionToken = session.token
        userID = response.user.id
        memberships = response.teams
        applySelection(for: response.user.id)
        var loaded: [FileSpace] = []
        for membership in response.teams {
            try Task.checkCancellation()
            loaded.append(contentsOf: try await api.teamState(teamID: membership.team.id, token: sessionToken).fileSpaces)
            guard generation == sessionGeneration, self.session?.token == sessionToken else { return }
        }
        guard generation == sessionGeneration, self.session?.token == sessionToken else { return }
        spaces = loaded.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        status = ""
        await reloadDirectory()
    }

    private func reloadDirectory() async {
        guard let teamID = selectedTeamID, let workspaceID = selectedWorkspaceID, let token = session?.token else {
            directory = nil
            return
        }
        selectionGeneration &+= 1
        await reloadDirectory(teamID: teamID, workspaceID: workspaceID, token: token, generation: selectionGeneration)
    }

    private func reloadDirectory(teamID: String, workspaceID: String, token: String, generation: Int) async {
        guard generation == selectionGeneration,
              selectedTeamID == teamID,
              selectedWorkspaceID == workspaceID,
              session?.token == token else { return }
        guard let loaded = try? await api.teamDirectory(teamID: teamID, token: token) else { return }
        guard generation == selectionGeneration,
              selectedTeamID == teamID,
              selectedWorkspaceID == workspaceID,
              session?.token == token else { return }
        directory = loaded
    }

    private func applySelection(for userID: String) {
        let valid: (String, String) -> Bool = { teamID, workspaceID in
            self.memberships.contains { $0.team.id == teamID && $0.workspace.id == workspaceID }
        }
        if let stored = loadSelection(for: userID), valid(stored.teamID, stored.workspaceID) {
            selectedTeamID = stored.teamID
            selectedWorkspaceID = stored.workspaceID
        } else if memberships.count == 1, let membership = memberships.first {
            selectedTeamID = membership.team.id
            selectedWorkspaceID = membership.workspace.id
            saveSelection(teamID: membership.team.id, workspaceID: membership.workspace.id, for: userID)
        } else {
            selectedTeamID = nil
            selectedWorkspaceID = nil
        }
        selectionGeneration &+= 1
        directory = nil
    }

    private func loadSelection(for userID: String) -> (teamID: String, workspaceID: String)? {
        guard let stored = selectionDefaults.dictionary(forKey: selectionKey(for: userID)),
              let teamID = stored["teamID"] as? String,
              let workspaceID = stored["workspaceID"] as? String else { return nil }
        return (teamID, workspaceID)
    }

    private func saveSelection(teamID: String, workspaceID: String, for userID: String) {
        selectionDefaults.set(["teamID": teamID, "workspaceID": workspaceID], forKey: selectionKey(for: userID))
    }

    private func selectionKey(for userID: String) -> String {
        "supadrive.selected-workspace.\(userID)"
    }

    private func run(_ operation: () async throws -> Void) async {
        let generation = sessionGeneration
        loading = true
        defer { loading = false }
        do { try await operation() }
        catch {
            if generation == sessionGeneration { status = error.localizedDescription }
        }
    }

    /// Drops File Provider domains left by earlier builds so Files no longer lists Supadrive.
    private static func removeLeftoverFileProviderDomains() async {
        let domains: [NSFileProviderDomain]
        do {
            domains = try await withCheckedThrowingContinuation { continuation in
                NSFileProviderManager.getDomainsWithCompletionHandler { domains, error in
                    if let error { continuation.resume(throwing: error) }
                    else { continuation.resume(returning: domains) }
                }
            }
        } catch {
            return
        }
        for domain in domains {
            try? await NSFileProviderManager.remove(domain)
        }
    }
}
