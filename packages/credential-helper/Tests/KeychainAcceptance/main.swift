import Foundation
import Security

// Keychain ACL acceptance tool for the split-bundle (K2) packaging. NOT a
// production command. It operates only on a uniquely named test item under the
// `personal-assistant.acceptance.` service prefix, never on flight credentials,
// and never locks or reconfigures the user's keychain.
//
// It runs from an acceptance helper bundle next to a real PersonalAssistantWorker.app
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

let acceptanceIdentifier = "com.personal-assistant.credential-helper.acceptance"
let servicePrefix = "personal-assistant.acceptance."
let accountName = "acceptance"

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
        let helper = try HelperBundle.current(expectedIdentifier: acceptanceIdentifier)
        let signer = try helper.validateSelf()
        let manifest = try helper.siblingWorker.validate(signer: signer)
        note("acceptance: worker declares \(manifest.sources.sorted().joined(separator: ",")) protocol \(manifest.minimumProtocol)...\(manifest.maximumProtocol)")
    } catch let failure as HelperFailure {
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
        guard let data, (try? Credential.decode(data)) != nil else { emit("failed", exit: 1) }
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
default:
    usage()
}
