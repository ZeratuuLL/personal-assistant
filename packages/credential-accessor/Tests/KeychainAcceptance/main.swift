import Foundation
import Security

// Keychain ACL acceptance tool for the split-bundle (K2) packaging. NOT a
// production command. It operates only on a uniquely named test item under the
// `personal-assistant.acceptance.` service prefix, never on flight credentials,
// and never locks or reconfigures the user's keychain.
//
// It runs from an acceptance accessor bundle next to a real PersonalAssistantWorker.app
// shaped bundle. `read` performs the same gate as production recovery: validate
// its own signature, then the sibling worker's signature, sealed resources,
// identifier, signer, protocol range, and files, then decrypt the test item with
// OS interaction disabled. Build B (compiled with -DACCEPTANCE_BUILD_B, same
// identity and identifier) must be denied at the same path; build A must keep
// reading after independently signed worker updates; invalid workers must be
// refused before any Keychain access. `cleanup` deletes only the test item.

#if ACCEPTANCE_BUILD_B
let buildMarker = "B"
#else
let buildMarker = "A"
#endif

let acceptanceIdentifier = "com.personal-assistant.keychain-accessor.acceptance"
let servicePrefix = "personal-assistant.acceptance."
let accountName = "acceptance"
let migrationSource = "alaska"

func migrationRoot(_ token: String) -> String {
    NSTemporaryDirectory() + "personal-assistant-keychain-acceptance-" + token
}

func prepareMigrationProfile(_ token: String) -> String {
    let root = migrationRoot(token)
    let layout = ProfileLayout(deviceRoot: root, source: migrationSource, profile: token)
    try? FileManager.default.createDirectory(atPath: layout.profileDirectory, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
    let binding = "{\"version\":1,\"source\":\"\(migrationSource)\",\"profile\":\"\(token)\"}"
    FileManager.default.createFile(atPath: layout.bindingFile, contents: Data(binding.utf8),
                                   attributes: [.posixPermissions: 0o600])
    return root
}

func migrationPayload(_ variant: String = "legacy") -> Data {
    Data("{\"password\":\"acceptance-\(variant)\",\"username\":\"acceptance-\(variant)\"}".utf8)
}

func migrationVerify(_ token: String) -> AccessorStatus {
    KeychainStore.disableInteraction()
    return (try? Operations.readAndDiscard(
        KeychainStore(source: migrationSource, profile: token),
        source: migrationSource
    )) ?? .failed
}

func runMigration(_ token: String) -> AccessorStatus {
    validateBundles()
    let root = prepareMigrationProfile(token)
    var context = Operations.Context(deviceRoot: root, freshVerify: { source, profile in
        guard source == migrationSource, profile == token,
              let executable = Bundle.main.executableURL else { return .accessorInvalid }
        let child = Process(), output = Pipe()
        child.executableURL = executable
        child.arguments = ["migration-verify", token]
        child.standardInput = FileHandle.nullDevice
        child.standardOutput = output
        child.standardError = FileHandle.nullDevice
        child.environment = ["PATH":"/usr/bin:/bin", "HOME":(try? Account.homeDirectory()) ?? "", "LANG":"en_US.UTF-8", "TMPDIR":NSTemporaryDirectory()]
        do { try child.run() } catch { return .accessorInvalid }
        child.waitUntilExit()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        guard data.count <= 64, let text = String(data: data, encoding: .utf8), text.last == "\n",
              let status = AccessorStatus(rawValue: String(text.dropLast())), status.exitCode == child.terminationStatus
        else { return .accessorInvalid }
        return status
    })
    do {
        let accessor = try AccessorBundle.current(expectedIdentifier: acceptanceIdentifier)
        context.accessorBundle = accessor
        context.workerBundle = accessor.siblingWorker
    } catch { return .accessorInvalid }
    return Operations.migrate(source: migrationSource, profile: token, context: context)
}

func emit(_ line: String, exit code: Int32) -> Never {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
    exit(code)
}

func note(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

func usage() -> Never {
    note("""
    usage: keychain-acceptance seed TOKEN | read TOKEN | cleanup TOKEN | inspect
           keychain-acceptance migration-seed|migration-conflict-seed|migration-run|migration-verify|migration-cleanup TOKEN
    TOKEN: 8-64 lowercase letters, digits, or hyphens. Build marker: \(buildMarker)
    read validates this bundle and its sibling worker before touching the test item.
    """)
    emit("invalid-input", exit: 2)
}

func validToken(_ token: String) -> Bool {
    let bytes = Array(token.utf8)
    guard bytes.count >= 8, bytes.count <= 64 else { return false }
    return bytes.allSatisfy { ($0 >= 0x61 && $0 <= 0x7a) || ($0 >= 0x30 && $0 <= 0x39) || $0 == 0x2d }
}

func report(_ outcome: KeychainOutcome, success: String) -> Never {
    switch outcome {
    case .success: emit(success, exit: 0)
    case .notFound: emit("not-found", exit: 3)
    case .locked: emit("vault-locked", exit: 4)
    case .denied: emit("access-denied", exit: 5)
    case .failure: emit("failed", exit: 1)
    }
}

/// The production gate: own bundle, then the sibling worker, before any read.
func validateBundles() {
    do {
        let accessor = try AccessorBundle.current(expectedIdentifier: acceptanceIdentifier)
        let signer = try accessor.validateSelf()
        let manifest = try accessor.siblingWorker.validate(signer: signer)
        note("acceptance: worker declares \(manifest.sources.sorted().joined(separator: ",")) protocol \(manifest.minimumProtocol)...\(manifest.maximumProtocol)")
    } catch let failure as AccessorFailure {
        if let reason = failure.note { note("acceptance: " + reason) }
        emit(failure.status.rawValue, exit: failure.status.exitCode)
    } catch {
        emit("failed", exit: 1)
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
note("keychain-acceptance build \(buildMarker)")

if arguments == ["inspect"] {
    validateBundles()
    emit("helper-valid", exit: 0)
}
guard arguments.count == 2, validToken(arguments[1]) else { usage() }
let store = KeychainStore(service: servicePrefix + arguments[1], account: accountName)
let token = arguments[1]

switch arguments[0] {
case "seed":
    // Creator build; interaction stays enabled so an unlock dialog is acceptable.
    let payload = Data("{\"password\":\"acceptance-fixture\",\"username\":\"acceptance-fixture\"}".utf8)
    report(store.store(payload), success: "seeded")
case "read":
    KeychainStore.disableInteraction()
    validateBundles()
    let outcome = store.read()
    if case .success(let data) = outcome {
        guard let data, (try? Credential.decode(data, source: "alaska")) != nil else { emit("failed", exit: 1) }
        emit("readable", exit: 0)
    }
    report(outcome, success: "readable")
case "cleanup":
    KeychainStore.disableInteraction()
    // The only delete in this package: exact service/account under the test prefix.
    guard store.service.hasPrefix(servicePrefix) else { emit("invalid-input", exit: 2) }
    let status = SecItemDelete(store.baseQuery as CFDictionary)
    switch status {
    case errSecSuccess: emit("cleaned", exit: 0)
    case errSecItemNotFound: emit("not-found", exit: 3)
    default: report(KeychainStore.classify(status, keychainLocked: false), success: "cleaned")
    }
case "migration-seed":
    guard Naming.isValidName(token) else { emit("invalid-input", exit: 2) }
    let legacyMigrationStore = MigrationSupport.legacyStore(source: migrationSource, profile: token)
    _ = prepareMigrationProfile(token)
    report(legacyMigrationStore.store(migrationPayload()), success: "seeded")
case "migration-conflict-seed":
    guard Naming.isValidName(token) else { emit("invalid-input", exit: 2) }
    let legacyMigrationStore = MigrationSupport.legacyStore(source: migrationSource, profile: token)
    let currentMigrationStore = KeychainStore(source: migrationSource, profile: token)
    _ = prepareMigrationProfile(token)
    guard case .success = legacyMigrationStore.store(migrationPayload()) else { emit("failed", exit: 1) }
    report(currentMigrationStore.store(migrationPayload("conflict")), success: "seeded")
case "migration-run":
    guard Naming.isValidName(token) else { emit("invalid-input", exit: 2) }
    let status = runMigration(token)
    emit(status.rawValue, exit: status.exitCode)
case "migration-verify":
    guard Naming.isValidName(token) else { emit("invalid-input", exit: 2) }
    let status = migrationVerify(token)
    emit(status.rawValue, exit: status.exitCode)
case "migration-cleanup":
    guard Naming.isValidName(token) else { emit("invalid-input", exit: 2) }
    let legacyMigrationStore = MigrationSupport.legacyStore(source: migrationSource, profile: token)
    let currentMigrationStore = KeychainStore(source: migrationSource, profile: token)
    KeychainStore.disableInteraction()
    let outcomes = [legacyMigrationStore.delete(), currentMigrationStore.delete()]
    try? FileManager.default.removeItem(atPath: migrationRoot(token))
    if outcomes.allSatisfy({ if case .success = $0 { return true }; if case .notFound = $0 { return true }; return false }) {
        emit("cleaned", exit: 0)
    }
    emit("failed", exit: 1)
default:
    usage()
}
