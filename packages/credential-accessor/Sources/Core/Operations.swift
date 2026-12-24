import Foundation

/// The public operations. Each returns exactly one status; secrets never leave
/// this process except through the worker's private stdin pipe.
public enum Operations {
    public struct Context {
        public var deviceRoot: String?
        public var accessorBundle: AccessorBundle?
        public var workerBundle: WorkerBundle?
        /// Test support: declared worker sources when no worker bundle is available.
        public var workerSources: Set<String>?
        public var allowAdHocBundle: Bool
        public var workerTimeout: TimeInterval
        public var workerGrace: TimeInterval
        /// Receives the single `verification-ready` progress notification, if any.
        public var onProgress: (() -> Void)?
        /// Receives short diagnostic notes (never values) for stderr.
        public var note: ((String) -> Void)?
        /// Test support only: bypasses the Keychain read during recovery.
        /// The production entry point never sets it.
        public var testCredentialOverride: Credential?
        /// Migration support: a separate installed accessor process verifies the
        /// new item with Keychain interaction disabled and returns only a status.
        public var freshVerify: ((String, String) -> AccessorStatus)?
        /// Test seam for migration state transitions. Production leaves this nil
        /// and always uses the fixed KeychainStore namespaces.
        public var migrationStore: ((String, String, Bool) -> CredentialStoreAccess)?

        public init(deviceRoot: String? = nil, accessorBundle: AccessorBundle? = nil, workerBundle: WorkerBundle? = nil,
                    workerSources: Set<String>? = nil, allowAdHocBundle: Bool = false,
                    workerTimeout: TimeInterval = 100, workerGrace: TimeInterval = 5,
                    onProgress: (() -> Void)? = nil, note: ((String) -> Void)? = nil,
                    testCredentialOverride: Credential? = nil,
                    freshVerify: ((String, String) -> AccessorStatus)? = nil,
                    migrationStore: ((String, String, Bool) -> CredentialStoreAccess)? = nil) {
            self.deviceRoot = deviceRoot
            self.accessorBundle = accessorBundle
            self.workerBundle = workerBundle
            self.workerSources = workerSources
            self.allowAdHocBundle = allowAdHocBundle
            self.workerTimeout = workerTimeout
            self.workerGrace = workerGrace
            self.onProgress = onProgress
            self.note = note
            self.testCredentialOverride = testCredentialOverride
            self.freshVerify = freshVerify
            self.migrationStore = migrationStore
        }

        /// Test support only: runs after the credential read, before the joint
        /// connection is compared again. The production entry point never sets it.
        public var testBeforeRecheck: (() -> Void)?
    }

    struct Target {
        let layout: ProfileLayout
        let home: String
    }

    static func accessor(_ context: Context) throws -> AccessorBundle {
        try context.accessorBundle ?? AccessorBundle.current()
    }

    static func worker(_ context: Context) -> WorkerBundle? {
        context.workerBundle ?? (try? accessor(context))?.siblingWorker
    }

    /// Declared (unvalidated) sources for the early `unsupported` decision.
    static func declaredSources(_ context: Context) -> Set<String>? {
        context.workerSources ?? worker(context)?.declaredSources()
    }

    /// Validates names, early source membership, and the profile directory
    /// before anything else happens.
    static func resolve(source: String, profile: String, context: Context) throws -> Target {
        let source = try Naming.validateSourceSyntax(source)
        if let declared = declaredSources(context) { try Naming.requireSupported(source, in: declared) }
        let profile = try Naming.validateProfile(profile)
        let home = try Account.homeDirectory()
        let layout = context.deviceRoot.map { ProfileLayout(deviceRoot: $0, source: source, profile: profile) }
            ?? ProfileLayout.standard(home: home, source: source, profile: profile)
        try layout.validate()
        return Target(layout: layout, home: home)
    }

    /// Both bundles verified: the helper's own signature, then the sibling
    /// worker's signature, resources, signer, identifier, protocol, and files.
    /// The validated manifest is authoritative for source membership.
    static func validatedWorker(for source: String, context: Context) throws -> (WorkerBundle, WorkerManifest) {
        let accessor = try accessor(context)
        let signer = try accessor.validateSelf(allowAdHoc: context.allowAdHocBundle)
        let worker = context.workerBundle ?? accessor.siblingWorker
        let manifest = try worker.validate(signer: signer, allowAdHoc: context.allowAdHocBundle)
        try Naming.requireSupported(source, in: manifest.sources)
        return (worker, manifest)
    }

    static func run(_ context: Context, _ body: () throws -> AccessorStatus) -> AccessorStatus {
        do { return try body() } catch let failure as AccessorFailure {
            if let note = failure.note { context.note?(note) }
            return failure.status
        } catch { return .failed }
    }

    /// Existence needs no lock and no bundle check. Verifying access decrypts the
    /// item under the profile lock and reports only `enrolled`. No bundle check
    /// here either: this is how a differently signed copy proves the ACL denies it.
    public static func status(source: String, profile: String, verifyAccess: Bool,
                              context: Context = Context()) -> AccessorStatus {
        run(context) {
            let target = try resolve(source: source, profile: profile, context: context)
            KeychainStore.disableInteraction()
            guard verifyAccess else {
                return MigrationSupport.attributeStatus(source: target.layout.source, profile: target.layout.profile)
            }
            let store = KeychainStore(source: target.layout.source, profile: target.layout.profile)
            let lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }
            return try readAndDiscard(store, source: target.layout.source)
        }
    }

    /// Reads the item, validates its shape, zeroes it, and reports `enrolled`.
    static func readAndDiscard(_ store: KeychainStore, source: String) throws -> AccessorStatus {
        let outcome = store.read()
        guard case .success(let payload) = outcome, var data = payload else {
            let status = outcome.failureStatus ?? .failed
            return status == .accessDenied ? .authorizationIncomplete : status
        }
        defer { data.resetBytes(in: 0..<data.count) }
        guard (try? Credential.decode(data, source: source)) != nil else { return .invalidPayload }
        return .enrolled
    }

    public static func enroll(source: String, profile: String, context: Context = Context(),
                              prompt: (String, String) -> Credential?) -> AccessorStatus {
        run(context) {
            let target = try resolve(source: source, profile: profile, context: context)
            // An item created by an unstable identity would only ever prompt later.
            _ = try validatedWorker(for: target.layout.source, context: context)
            var lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }
            guard let freshVerify = context.freshVerify else { return .accessorInvalid }
            KeychainStore.disableInteraction()
            let legacy: CredentialStoreAccess = context.migrationStore?(target.layout.source, target.layout.profile, true)
                ?? MigrationSupport.legacyStore(source: target.layout.source, profile: target.layout.profile)
            if case .success = legacy.exists() {
                return .migrationRequired
            }
            KeychainStore.enableInteraction()
            context.note?("enroll-dialog-shown")
            let prompted = prompt(target.layout.source, target.layout.profile)
            context.note?(prompted == nil ? "enroll-dialog-returned:cancel" : "enroll-dialog-returned:save")
            KeychainStore.disableInteraction()
            guard let credential = prompted else { return .cancelled }
            var data = try Credential.encode(credential, source: target.layout.source, lineTerminated: false)
            defer { data.resetBytes(in: 0..<data.count) }
            let store: CredentialStoreAccess = context.migrationStore?(target.layout.source, target.layout.profile, false)
                ?? KeychainStore(source: target.layout.source, profile: target.layout.profile)
            let outcome = store.store(data)
            guard case .success = outcome else {
                let status = outcome.failureStatus ?? .failed
                context.note?("enroll-store:\(status.rawValue)")
                return status
            }
            context.note?("enroll-store:stored")
            // A separate process proves that the persisted ACL works without a
            // prompt. Release the shared profile lock so that verifier can take
            // it, then reacquire and revalidate before reporting the result.
            lock.release()
            let verified = freshVerify(target.layout.source, target.layout.profile)
            lock = try ProfileLock.acquire(target.layout)
            try target.layout.validate()
            let normalized = MigrationSupport.normalizeFreshVerification(verified)
            context.note?("enroll-verify:\(normalized.rawValue)")
            return normalized
        }
    }

    /// Holds the profile lock from before the credential read until the worker
    /// has exited, including through cancellation. Never interactive.
    /// `hyattBootstrap` is the explicit first-login mode; without it Hyatt
    /// recovery is bound and a missing account binding is refused.
    public static func recover(source: String, profile: String, route: RecoveryRoute? = nil, hyattBootstrap: Bool = false, installation: RecoveryInstallation? = nil,
                               context: Context = Context()) -> AccessorStatus {
        run(context) {
            // Validate again for direct callers, before any credential access.
            _ = try RecoveryRoute.parse(source: source, arguments: route?.arguments ?? [])
            if let installation = installation { _ = try RecoveryInstallation.split(source: source, arguments: installation.arguments) }
            if hyattBootstrap && (source != "hyatt" || route != nil) { throw AccessorFailure(.invalidInput) }
            let target = try resolve(source: source, profile: profile, context: context)
            KeychainStore.disableInteraction()
            let (worker, _) = try validatedWorker(for: target.layout.source, context: context)
            if hyattBootstrap { try worker.requireHyattBootstrapSupport() }
            if installation != nil { try worker.requireJointRecoverySupport() }
            // The pinned prepared route (`--credential prepared`, joint only).
            let prepared = installation?.prepared == true
            if prepared { try worker.requirePreparedRecoverySupport() }
            // The target lock serializes one source and profile on both routes.
            let lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }

            // Hotel credentials remain target-owned. Every hotel source uses the
            // same-name shared hotels connection directly. Legacy route: it must
            // be idle before any credential bytes are read, so its lock is taken
            // after the target lock, the connection is validated under both, and
            // the lock is kept through the worker's run (its one shared credential
            // slot). Prepared route: the worker reaches its own source's lane, so
            // no shared lock is taken and another hotel source is never refused.
            // The joint connection is validated as a byte snapshot here and
            // compared again before delivery below.
            var bridgeLock: ProfileLock?
            var jointBridge: ProfileLayout?, jointBridgeBytes: Data?
            let jointBytes = try installation?.validate(target: target.layout)
            defer { bridgeLock?.release() }
            if HotelBridge.sources.contains(target.layout.source) {
                let bridge = try HotelBridge.layout(target: target.layout)
                if !prepared { bridgeLock = try ProfileLock.acquire(bridge) }
                try bridge.validate()
                let extensionID = try HotelBridge.validate(bridge, installation: installation)
                if let installation = installation {
                    jointBridge = bridge
                    jointBridgeBytes = try HotelBridge.validatedBytes(bridge, installation: installation)
                }
                if target.layout.source == "hyatt" {
                    if hyattBootstrap {
                        try HyattAccount.validateBootstrapState(target: target.layout)
                    } else {
                        try HyattAccount.validateBinding(target: target.layout, bridge: bridge, extensionID: extensionID)
                    }
                }
            }

            let credential: Credential
            if let override = context.testCredentialOverride {
                credential = override
            } else {
                let store = KeychainStore(source: target.layout.source, profile: target.layout.profile)
                let outcome = store.read()
                guard case .success(let payload) = outcome, var stored = payload else {
                    let status = outcome.failureStatus ?? .failed
                    return status == .accessDenied ? .authorizationIncomplete : status
                }
                defer { stored.resetBytes(in: 0..<stored.count) }
                credential = try Credential.decode(stored, source: target.layout.source)
            }
            var line = try Credential.encode(credential, source: target.layout.source, lineTerminated: true)
            defer { line.resetBytes(in: 0..<line.count) }
            if let installation = installation {
                context.testBeforeRecheck?()
                guard try installation.validate(target: target.layout) == jointBytes else { throw AccessorFailure(.invalidInput) }
                if let bridge = jointBridge {
                    guard try HotelBridge.validatedBytes(bridge, installation: installation) == jointBridgeBytes else { throw AccessorFailure(.invalidInput) }
                }
            }
            let launch = WorkerLaunch(
                executable: worker.nodeExecutable, entry: worker.entry, workingDirectory: worker.workerDirectory,
                arguments: [target.layout.source, target.layout.profile] + (route?.arguments ?? [])
                    + (hyattBootstrap ? HyattRecoveryMode.bootstrapArguments : []) + (installation?.arguments ?? []),
                environment: WorkerRunner.environment(home: target.home),
                timeout: context.workerTimeout, grace: context.workerGrace, onProgress: context.onProgress)
            return WorkerRunner.run(launch, input: line).accessorStatus
        }
    }
}
