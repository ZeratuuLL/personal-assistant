import Foundation
import Security

public enum KeychainOutcome {
    case success(Data?)
    case notFound
    case locked
    case denied
    case failure

    public var failureStatus: AccessorStatus? {
        switch self {
        case .success: return nil
        case .notFound: return .notEnrolled
        case .locked: return .vaultLocked
        case .denied: return .accessDenied
        case .failure: return .failed
        }
    }
}

public enum KeychainAddOutcome {
    case added
    case duplicate
    case failure(KeychainOutcome)
}

public protocol CredentialStoreAccess {
    func exists() -> KeychainOutcome
    func read() -> KeychainOutcome
    func store(_ data: Data) -> KeychainOutcome
    func addIfAbsent(_ data: Data) -> KeychainAddOutcome
    func delete() -> KeychainOutcome
}

/// One generic-password item per source/profile in the user's login keychain.
/// The creating application's designated requirement is the only ACL entry
/// (SecItemAdd default); nothing here broadens it, synchronizes it, or deletes it.
public struct KeychainStore {
    public let service: String
    public let account: String

    public init(source: String, profile: String) {
        service = CredentialNamespace.service
        account = CredentialNamespace.account(source: source, profile: profile)
    }

    /// Explicit service/account, used by the acceptance target for its own test items.
    public init(service: String, account: String) {
        self.service = service
        self.account = account
    }

    /// Non-interactive operations must never block on an OS dialog.
    public static func disableInteraction() {
        SecKeychainSetUserInteractionAllowed(false)
    }

    /// Used only by the explicit migration operation for its single legacy read.
    public static func enableInteraction() {
        SecKeychainSetUserInteractionAllowed(true)
    }

    static func defaultKeychainIsLocked() -> Bool {
        var status = SecKeychainStatus()
        guard SecKeychainGetStatus(nil, &status) == errSecSuccess else { return false }
        return status & SecKeychainStatus(kSecUnlockStateStatus) == 0
    }

    var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: false,
        ]
    }

    /// Maps OSStatus to a safe outcome. A blocked interaction on an unlocked
    /// keychain means the ACL did not admit this binary.
    public static func classify(_ status: OSStatus, keychainLocked: Bool) -> KeychainOutcome {
        switch status {
        case errSecItemNotFound:
            return .notFound
        case errSecInteractionNotAllowed:
            return keychainLocked ? .locked : .denied
        case errSecAuthFailed, errSecUserCanceled, errSecNoAccessForItem:
            return .denied
        default:
            return .failure
        }
    }

    static func classify(_ status: OSStatus) -> KeychainOutcome {
        classify(status, keychainLocked: status == errSecInteractionNotAllowed && defaultKeychainIsLocked())
    }

    /// Existence only. Attribute reads never decrypt data, so they never consult the ACL.
    public func exists() -> KeychainOutcome {
        var query = baseQuery
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnAttributes as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return status == errSecSuccess ? .success(nil) : Self.classify(status)
    }

    /// Fetches the secret payload for internal use only. Callers must zero it.
    public func read() -> KeychainOutcome {
        var query = baseQuery
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess else { return Self.classify(status) }
        guard let data = result as? Data else { return .failure }
        return .success(data)
    }

    /// Adds a new item or updates the existing one in place. Never delete-then-add.
    public func store(_ data: Data) -> KeychainOutcome {
        var probe = baseQuery
        probe[kSecMatchLimit as String] = kSecMatchLimitOne
        probe[kSecReturnAttributes as String] = true
        var existing: CFTypeRef?
        let probeStatus = SecItemCopyMatching(probe as CFDictionary, &existing)
        switch probeStatus {
        case errSecSuccess:
            let update = [kSecValueData as String: data] as [String: Any]
            let status = SecItemUpdate(baseQuery as CFDictionary, update as CFDictionary)
            return status == errSecSuccess ? .success(nil) : Self.classify(status)
        case errSecItemNotFound:
            var attributes = baseQuery
            attributes[kSecValueData as String] = data
            attributes[kSecAttrLabel as String] = "Personal Assistant: \(account)"
            attributes[kSecAttrDescription as String] = "Personal Assistant Keychain Accessor"
            let status = SecItemAdd(attributes as CFDictionary, nil)
            return status == errSecSuccess ? .success(nil) : Self.classify(status)
        default:
            return Self.classify(probeStatus)
        }
    }


    /// Migration-only add. A concurrent or pre-existing item is never overwritten.
    public func addIfAbsent(_ data: Data) -> KeychainAddOutcome {
        var attributes = baseQuery
        attributes[kSecValueData as String] = data
        attributes[kSecAttrLabel as String] = "Personal Assistant: \(account)"
        attributes[kSecAttrDescription as String] = "Personal Assistant Keychain Accessor"
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecSuccess { return .added }
        if status == errSecDuplicateItem { return .duplicate }
        return .failure(Self.classify(status))
    }

    /// Migration-only exact deletion after the new item passes fresh verification.
    public func delete() -> KeychainOutcome {
        let status = SecItemDelete(baseQuery as CFDictionary)
        return status == errSecSuccess ? .success(nil) : Self.classify(status)
    }
}

extension KeychainStore: CredentialStoreAccess {}
