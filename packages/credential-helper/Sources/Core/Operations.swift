import Foundation

/// The public operations. Each returns exactly one status; secrets never leave
/// this process except through the worker's private stdin pipe.
public enum Operations {
    public struct Context {
        public var deviceRoot: String?
        public var helperBundle: HelperBundle?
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

        public init(deviceRoot: String? = nil, helperBundle: HelperBundle? = nil, workerBundle: WorkerBundle? = nil,
                    workerSources: Set<String>? = nil, allowAdHocBundle: Bool = false,
                    workerTimeout: TimeInterval = 90, workerGrace: TimeInterval = 5,
                    onProgress: (() -> Void)? = nil, note: ((String) -> Void)? = nil,
                    testCredentialOverride: Credential? = nil) {
            self.deviceRoot = deviceRoot
            self.helperBundle = helperBundle
            self.workerBundle = workerBundle
            self.workerSources = workerSources
            self.allowAdHocBundle = allowAdHocBundle
            self.workerTimeout = workerTimeout
            self.workerGrace = workerGrace
            self.onProgress = onProgress
            self.note = note
            self.testCredentialOverride = testCredentialOverride
        }
    }

    struct Target {
        let layout: ProfileLayout
        let home: String
    }

    static func helper(_ context: Context) throws -> HelperBundle {
        try context.helperBundle ?? HelperBundle.current()
    }

    static func worker(_ context: Context) -> WorkerBundle? {
        context.workerBundle ?? (try? helper(context))?.siblingWorker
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
        let helper = try helper(context)
        let signer = try helper.validateSelf(allowAdHoc: context.allowAdHocBundle)
        let worker = context.workerBundle ?? helper.siblingWorker
        let manifest = try worker.validate(signer: signer, allowAdHoc: context.allowAdHocBundle)
        try Naming.requireSupported(source, in: manifest.sources)
        return (worker, manifest)
    }

    static func run(_ context: Context, _ body: () throws -> HelperStatus) -> HelperStatus {
        do { return try body() } catch let failure as HelperFailure {
            if let note = failure.note { context.note?(note) }
            return failure.status
        } catch { return .failed }
    }

    /// Existence needs no lock and no bundle check. Verifying access decrypts the
    /// item under the profile lock and reports only `enrolled`. No bundle check
    /// here either: this is how a differently signed copy proves the ACL denies it.
    public static func status(source: String, profile: String, verifyAccess: Bool,
                              context: Context = Context()) -> HelperStatus {
        run(context) {
            let target = try resolve(source: source, profile: profile, context: context)
            KeychainStore.disableInteraction()
            let store = KeychainStore(source: target.layout.source, profile: target.layout.profile)
            guard verifyAccess else {
                let outcome = store.exists()
                guard case .success = outcome else { return outcome.failureStatus ?? .failed }
                return .enrolled
            }
            let lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }
            return try readAndDiscard(store)
        }
    }

    /// Reads the item, validates its shape, zeroes it, and reports `enrolled`.
    static func readAndDiscard(_ store: KeychainStore) throws -> HelperStatus {
        let outcome = store.read()
        guard case .success(let payload) = outcome, var data = payload else {
            return outcome.failureStatus ?? .failed
        }
        defer { data.resetBytes(in: 0..<data.count) }
        guard (try? Credential.decode(data)) != nil else { return .failed }
        return .enrolled
    }

    public static func enroll(source: String, profile: String, context: Context = Context(),
                              prompt: (String, String) -> Credential?) -> HelperStatus {
        run(context) {
            let target = try resolve(source: source, profile: profile, context: context)
            // An item created by an unstable identity would only ever prompt later.
            _ = try validatedWorker(for: target.layout.source, context: context)
            let lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }
            guard let credential = prompt(target.layout.source, target.layout.profile) else { return .cancelled }
            var data = try Credential.encode(credential, lineTerminated: false)
            defer { data.resetBytes(in: 0..<data.count) }
            let store = KeychainStore(source: target.layout.source, profile: target.layout.profile)
            let outcome = store.store(data)
            guard case .success = outcome else { return outcome.failureStatus ?? .failed }
            return .enrolled
        }
    }

    /// Deliberate maintenance after a native helper upgrade: identical checks and
    /// lock as recovery, but the OS's normal Keychain authorization prompt is
    /// permitted once. Only a status is printed; no value is exposed.
    public static func authorize(source: String, profile: String, context: Context = Context()) -> HelperStatus {
        run(context) {
            let target = try resolve(source: source, profile: profile, context: context)
            _ = try validatedWorker(for: target.layout.source, context: context)
            let lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }
            let store = KeychainStore(source: target.layout.source, profile: target.layout.profile)
            return try readAndDiscard(store)
        }
    }

    /// Holds the profile lock from before the credential read until the worker
    /// has exited, including through cancellation. Never interactive.
    public static func recover(source: String, profile: String, route: RecoveryRoute? = nil, context: Context = Context()) -> HelperStatus {
        run(context) {
            // Validate again for direct callers, before any credential access.
            _ = try RecoveryRoute.parse(source: source, arguments: route?.arguments ?? [])
            let target = try resolve(source: source, profile: profile, context: context)
            KeychainStore.disableInteraction()
            let (worker, _) = try validatedWorker(for: target.layout.source, context: context)
            let lock = try ProfileLock.acquire(target.layout)
            defer { lock.release() }

            let credential: Credential
            if let override = context.testCredentialOverride {
                credential = override
            } else {
                let store = KeychainStore(source: target.layout.source, profile: target.layout.profile)
                let outcome = store.read()
                guard case .success(let payload) = outcome, var stored = payload else {
                    return outcome.failureStatus ?? .failed
                }
                defer { stored.resetBytes(in: 0..<stored.count) }
                credential = try Credential.decode(stored)
            }
            var line = try Credential.encode(credential, lineTerminated: true)
            defer { line.resetBytes(in: 0..<line.count) }
            let launch = WorkerLaunch(
                executable: worker.nodeExecutable, entry: worker.entry, workingDirectory: worker.workerDirectory,
                arguments: [target.layout.source, target.layout.profile] + (route?.arguments ?? []),
                environment: WorkerRunner.environment(home: target.home),
                timeout: context.workerTimeout, grace: context.workerGrace, onProgress: context.onProgress)
            return WorkerRunner.run(launch, input: line).helperStatus
        }
    }
}
