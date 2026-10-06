import Foundation
import Security

public final class SecureStore: @unchecked Sendable {
    private let service = "app.supadrive.mobile.credentials"
    private let accessGroup: String?
    private let simulatorCredentialStore: UserDefaults?

    public init() {
        self.accessGroup = SecureStore.defaultAccessGroup
        self.simulatorCredentialStore = SecureStore.defaultSimulatorCredentialStore
    }

    init(accessGroup: String?, simulatorCredentialStore: UserDefaults?) {
        self.accessGroup = accessGroup
        self.simulatorCredentialStore = simulatorCredentialStore
    }

    public func save(_ credential: MobileCredential, for domainID: String) throws {
        let data = try JSONEncoder().encode(credential)
        if let simulatorCredentialStore {
            simulatorCredentialStore.set(data, forKey: credentialKey(domainID: domainID))
            return
        }
        var query = baseQuery(account: domainID)
        SecItemDelete(query as CFDictionary)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    public func load(domainID: String) throws -> MobileCredential {
        if let simulatorCredentialStore {
            guard let data = simulatorCredentialStore.data(forKey: credentialKey(domainID: domainID)) else {
                throw SupadriveMobileError.missingSession
            }
            return try JSONDecoder().decode(MobileCredential.self, from: data)
        }
        var query = baseQuery(account: domainID)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { throw SupadriveMobileError.missingSession }
        return try JSONDecoder().decode(MobileCredential.self, from: data)
    }

    public func delete(domainID: String) {
        if let simulatorCredentialStore {
            simulatorCredentialStore.removeObject(forKey: credentialKey(domainID: domainID))
            return
        }
        SecItemDelete(baseQuery(account: domainID) as CFDictionary)
    }

    public func saveSession(_ session: AccountSession) throws {
        try saveData(JSONEncoder().encode(session), account: "account-session")
    }

    public func loadSession() throws -> AccountSession {
        try JSONDecoder().decode(AccountSession.self, from: loadData(account: "account-session"))
    }

    public func deleteSession() {
        SecItemDelete(baseQuery(account: "account-session") as CFDictionary)
    }

    private func baseQuery(account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if let accessGroup, !accessGroup.isEmpty { query[kSecAttrAccessGroup as String] = accessGroup }
        return query
    }

    private func credentialKey(domainID: String) -> String {
        "credential:\(Data(domainID.utf8).base64EncodedString())"
    }

    private func saveData(_ data: Data, account: String) throws {
        var query = baseQuery(account: account)
        SecItemDelete(query as CFDictionary)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private func loadData(account: String) throws -> Data {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { throw SupadriveMobileError.missingSession }
        return data
    }

    private static var defaultAccessGroup: String? {
#if targetEnvironment(simulator)
        nil
#else
        Bundle.main.object(forInfoDictionaryKey: "SupadriveKeychainAccessGroup") as? String
#endif
    }

    private static var defaultSimulatorCredentialStore: UserDefaults? {
#if targetEnvironment(simulator)
        UserDefaults(suiteName: SupadriveMobileConfiguration.appGroup)
#else
        nil
#endif
    }
}
