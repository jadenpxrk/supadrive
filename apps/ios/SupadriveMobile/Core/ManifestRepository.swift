import Foundation

public actor ManifestRepository {
    private let api: SupadriveAPIClient
    private let credentialLoader: @Sendable () throws -> MobileCredential
    private var cached: RemoteManifest?
    private var cachedCredential: MobileCredential?

    public init(
        domainID: String,
        secureStore: SecureStore = SecureStore(),
        api: SupadriveAPIClient = SupadriveAPIClient(),
        credentialLoader: (@Sendable () throws -> MobileCredential)? = nil
    ) {
        self.api = api
        self.credentialLoader = credentialLoader ?? { try secureStore.load(domainID: domainID) }
    }

    public func snapshot(refresh: Bool = true) async throws -> (RemoteManifest, NamespaceTree) {
        let credential = try credentialLoader()
        if cachedCredential != credential {
            cached = nil
            cachedCredential = credential
        }
        if !refresh, let cached { return (cached, NamespaceTree(manifest: cached)) }
        if let cached, let revision = cached.revision {
            do {
                let changes = try await api.changes(credential: credential, after: revision, limit: 1)
                if changes.snapshotRequired != true, changes.revision <= revision, changes.changes.isEmpty {
                    return (cached, NamespaceTree(manifest: cached))
                }
            } catch SupadriveMobileError.http(let status, _) where status == 404 {
                // Staging deployments predating writable items use control manifests only.
            }
        }
        do {
            let snapshot = try await api.listItems(credential: credential)
            let manifest = accept(RemoteManifest(snapshot: snapshot, workspace: credential.fileSpaceID))
            return (manifest, NamespaceTree(manifest: manifest))
        } catch SupadriveMobileError.http(let status, _) where status == 404 {
            // Staging deployments predating the items snapshot still publish a control object.
        }
        let grant = try await api.downloadGrant(credential: credential, target: "control")
        let data = try await api.download(grant)
        let decoded: RemoteManifest
        do { decoded = try JSONDecoder().decode(RemoteManifest.self, from: data) }
        catch { throw SupadriveMobileError.invalidResponse }
        let manifest = accept(decoded)
        return (manifest, NamespaceTree(manifest: manifest))
    }

    /// Concurrent snapshots can finish out of order; an older revision never replaces a newer one.
    private func accept(_ manifest: RemoteManifest) -> RemoteManifest {
        if let cached, let current = cached.revision, (manifest.revision ?? .min) < current { return cached }
        cached = manifest
        return manifest
    }

    public func invalidate() {
        cached = nil
    }
}
