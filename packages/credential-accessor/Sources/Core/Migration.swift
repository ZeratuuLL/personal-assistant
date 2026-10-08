import Foundation

/// The only production module that knows the retired flight-specific service.
public enum MigrationSupport {
    private static let legacyServicePrefix = "personal-assistant.flight."

    public static func legacyStore(source: String, profile: String) -> KeychainStore {
        KeychainStore(service: legacyServicePrefix + source, account: profile)
    }

    /// Attribute-only discovery. It never asks Keychain for secret data.
    public static func attributeStatus(source: String, profile: String) -> AccessorStatus {
        KeychainStore.disableInteraction()
        let current = KeychainStore(source: source, profile: profile).exists()
        let legacy = legacyStore(source: source, profile: profile).exists()
        let currentExists: Bool = { if case .success = current { return true }; return false }()
        let legacyExists: Bool = { if case .success = legacy { return true }; return false }()
        if currentExists && legacyExists { return .migrationIncomplete }
        if currentExists { return .enrolled }
        if legacyExists { return .migrationRequired }
        if case .notFound = current, case .notFound = legacy { return .notEnrolled }
        return current.failureStatus ?? legacy.failureStatus ?? .failed
    }

    static func readValidated(_ store: CredentialStoreAccess, source: String) -> (AccessorStatus, Data?) {
        let outcome = store.read()
        guard case .success(let payload) = outcome, var data = payload else {
            return (outcome.failureStatus ?? .failed, nil)
        }
        guard (try? Credential.decode(data, source: source)) != nil else {
            data.resetBytes(in: 0..<data.count)
            return (.invalidPayload, nil)
        }
        return (.enrolled, data)
    }

    static func constantTimeEqual(_ left: Data, _ right: Data) -> Bool {
        var difference = UInt8(truncatingIfNeeded: left.count ^ right.count)
        let limit = max(left.count, right.count)
        for index in 0..<limit {
            let l = index < left.count ? left[index] : 0
            let r = index < right.count ? right[index] : 0
            difference |= l ^ r
        }
        return difference == 0
    }

    static func normalizeFreshVerification(_ status: AccessorStatus) -> AccessorStatus {
        status == .accessDenied ? .authorizationIncomplete : status
    }
}

extension Operations {
    /// Explicit, idempotent legacy migration. The old item remains authoritative
    /// until a fresh noninteractive accessor process verifies the new item.
    public static func migrate(source: String, profile: String, context: Context = Context()) -> AccessorStatus {
        run(context) {
            let target = try resolve(source: source, profile: profile, context: context)
            _ = try validatedWorker(for: target.layout.source, context: context)
            var lock = try ProfileLock.acquire(target.layout)
            guard let freshVerify = context.freshVerify else {
                lock.release()
                return .accessorInvalid
            }
            var legacyPayload: Data?
            defer {
                if var data = legacyPayload { data.resetBytes(in: 0..<data.count) }
                lock.release()
            }

            let current: CredentialStoreAccess = context.migrationStore?(target.layout.source, target.layout.profile, false)
                ?? KeychainStore(source: target.layout.source, profile: target.layout.profile)
            let legacy: CredentialStoreAccess = context.migrationStore?(target.layout.source, target.layout.profile, true)
                ?? MigrationSupport.legacyStore(source: target.layout.source, profile: target.layout.profile)
            KeychainStore.disableInteraction()
            let currentExists: Bool = { if case .success = current.exists() { return true }; return false }()
            let legacyPresence = legacy.exists()
            let legacyExists: Bool = { if case .success = legacyPresence { return true }; return false }()

            if !legacyExists {
                guard currentExists else {
                    if case .notFound = legacyPresence { return .notEnrolled }
                    return legacyPresence.failureStatus ?? .failed
                }

                // A deliberate native accessor upgrade can leave the existing
                // shared-service item present while its Keychain ACL still
                // names the previous accessor build. `status` remains
                // attribute-only, and ordinary recovery must stay
                // noninteractive. The explicit migration command is the one
                // place allowed to request access and persist the user's
                // authorization for the replacement accessor.
                var currentRead = MigrationSupport.readValidated(current, source: target.layout.source)
                if currentRead.0 == .accessDenied {
                    KeychainStore.enableInteraction()
                    currentRead = MigrationSupport.readValidated(current, source: target.layout.source)
                    KeychainStore.disableInteraction()
                }
                guard currentRead.0 == .enrolled, var currentPayload = currentRead.1 else {
                    return currentRead.0 == .accessDenied ? .interactionRequired : currentRead.0
                }
                currentPayload.resetBytes(in: 0..<currentPayload.count)
                lock.release()
                let result = freshVerify(target.layout.source, target.layout.profile)
                lock = try ProfileLock.acquire(target.layout)
                try target.layout.validate()
                return MigrationSupport.normalizeFreshVerification(result)
            }

            var legacyRead = MigrationSupport.readValidated(legacy, source: target.layout.source)
            if legacyRead.0 == .accessDenied {
                KeychainStore.enableInteraction()
                legacyRead = MigrationSupport.readValidated(legacy, source: target.layout.source)
                KeychainStore.disableInteraction()
            }
            guard legacyRead.0 == .enrolled, let payload = legacyRead.1 else {
                return legacyRead.0 == .accessDenied ? .interactionRequired : legacyRead.0
            }
            legacyPayload = payload

            if !currentExists {
                switch current.addIfAbsent(payload) {
                case .added, .duplicate: break
                case .failure(let outcome): return outcome.failureStatus ?? .failed
                }
            }

            let currentRead = MigrationSupport.readValidated(current, source: target.layout.source)
            guard currentRead.0 == .enrolled, var persisted = currentRead.1 else { return currentRead.0 }
            defer { persisted.resetBytes(in: 0..<persisted.count) }
            guard MigrationSupport.constantTimeEqual(payload, persisted) else { return .conflict }

            // Release the profile lock so the separate verifier can acquire it.
            lock.release()
            let verified = freshVerify(target.layout.source, target.layout.profile)
            lock = try ProfileLock.acquire(target.layout)
            try target.layout.validate()
            guard verified == .enrolled else {
                return MigrationSupport.normalizeFreshVerification(verified)
            }

            // Re-read under the reacquired lock before the destructive step.
            let finalRead = MigrationSupport.readValidated(current, source: target.layout.source)
            guard finalRead.0 == .enrolled, var finalPayload = finalRead.1 else { return finalRead.0 }
            defer { finalPayload.resetBytes(in: 0..<finalPayload.count) }
            guard MigrationSupport.constantTimeEqual(payload, finalPayload) else { return .conflict }
            guard case .success = legacy.exists() else { return .enrolled }
            guard case .success = legacy.delete() else { return .cleanupPending }
            guard case .success = current.exists(), case .notFound = legacy.exists() else { return .cleanupPending }
            return .enrolled
        }
    }
}
