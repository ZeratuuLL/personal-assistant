import Foundation
import Security

// Pure checks only: no Keychain reads or writes, no UI, no processes, no files.
// Fixture credentials are synthetic placeholders, never real secrets.

let alaskaOnly: Set<String> = ["alaska"]

func testNaming() {
    for name in ["a", "lifeng_wei", "abc-123", String(repeating: "a", count: 32)] {
        TestRun.check(Naming.isValidName(name), "valid name \(name)")
    }
    for name in ["", "A", "a.b", "a/b", String(repeating: "a", count: 33), "a b", "ä", "-\n"] {
        TestRun.check(!Naming.isValidName(name), "invalid name \(name.debugDescription)")
    }
    TestRun.check((try? Naming.validateSource("alaska", supported: alaskaOnly)) == "alaska", "declared source accepted")
    TestRun.expectFailure(.unsupported, "undeclared source unsupported") { _ = try Naming.validateSource("delta", supported: alaskaOnly) }
    TestRun.expectFailure(.unsupported, "membership is dynamic") { _ = try Naming.validateSource("alaska", supported: ["united"]) }
    TestRun.check((try? Naming.validateSource("united", supported: ["united"])) == "united", "native accessor is source-agnostic")
    TestRun.expectFailure(.invalidInput, "malformed source") { _ = try Naming.validateSource("Alaska!", supported: alaskaOnly) }
    TestRun.expectFailure(.invalidInput, "malformed source syntax before membership") { _ = try Naming.validateSourceSyntax("Delta") }
    // Profile aliases alone may join name segments with single dots; 32 bytes in all.
    let longest = String(repeating: "a", count: 15) + "." + String(repeating: "b", count: 16)
    for profile in ["a", "lifeng_wei", "abc-123", "lifeng.wei", "a.b-c.d_e", longest] {
        TestRun.check((try? Naming.validateProfile(profile)) == profile, "valid profile \(profile)")
    }
    for profile in ["", ".", "..", ".a", "a.", "a..b", "../x", "a/b", "A.b", "a.ä", "a b", "a\u{0}b", "a\n", "lifeng.wei\n", "a" + longest] {
        TestRun.expectFailure(.invalidInput, "malformed profile \(profile.debugDescription)") { _ = try Naming.validateProfile(profile) }
    }
}

func testParser() {
    TestRun.check((try? CommandParser.parse(["status", "alaska", "p"])) == .status(source: "alaska", profile: "p", verifyAccess: false), "status parse")
    TestRun.check((try? CommandParser.parse(["status", "alaska", "p", "--verify-access"])) == .status(source: "alaska", profile: "p", verifyAccess: true), "status verify parse")
    TestRun.check((try? CommandParser.parse(["enroll", "alaska", "p"])) == .enroll(source: "alaska", profile: "p"), "enroll parse")
    TestRun.check((try? CommandParser.parse(["recover", "alaska", "p"])) == .recover(source: "alaska", profile: "p"), "recover parse")
    TestRun.check((try? CommandParser.parse(["migrate", "alaska", "p"])) == .migrate(source: "alaska", profile: "p"), "migrate parse")
    let rejected: [[String]] = [[], ["help"], ["status"], ["status", "alaska"], ["status", "alaska", "p", "--other"],
                                ["recover", "alaska", "p", "extra"], ["enroll", "alaska", "p", "--verify-access"],
                                ["authorize", "alaska"], ["authorize", "alaska", "p", "--interactive"],
                                ["get-password", "alaska", "p"], ["recover", "alaska", "p", "--cdp", "ws://x"]]
    for arguments in rejected {
        TestRun.expectFailure(.invalidInput, "reject \(arguments)") { _ = try CommandParser.parse(arguments) }
    }
    TestRun.check((try? CommandParser.parse(["recover", "--url", "https://x"])) == .recover(source: "--url", profile: "https://x"), "parser does not validate names")
}

func testRecoveryRoute() {
    for source in ["alaska", "delta", "united", "ihg", "hilton"] {
        do { TestRun.check(try RecoveryRoute.parse(source: source, arguments: []) == nil, "legacy route \(source)") }
        catch { TestRun.check(false, "legacy route rejected") }
    }
    for source in ["delta", "united"] {
        for policy in ["allow", "after-password"] {
            let args = ["--browser", "chrome", "--human-policy", policy]
            do {
                let route = try RecoveryRoute.parse(source: source, arguments: args)
                TestRun.check(route?.arguments == args, "explicit route roundtrip")
                TestRun.check(try CommandParser.parse(["recover", source, "fixture"] + args) == .recover(source: source, profile: "fixture", route: route), "command carries complete route")
                TestRun.check(try RecoveryRoute.parse(source: source, arguments: ["--human-policy", policy, "--browser", "chrome"]) == route, "route flag order")
            } catch { TestRun.check(false, "valid route rejected") }
        }
    }
    for source in ["alaska", "ihg", "hilton", "Delta"] {
        TestRun.expectFailure(.invalidInput, "wrong source route") {
            _ = try RecoveryRoute.parse(source: source, arguments: ["--browser", "chrome", "--human-policy", "allow"])
        }
    }
    for args in [["--browser", "chrome"], ["--human-policy", "allow"],
                 ["--browser", "chrome", "--browser", "chrome"],
                 ["--browser", "chrome", "--human-policy", "allow", "extra"],
                 ["--browser", "webkit", "--human-policy", "allow"],
                 ["--browser", "chrome", "--human-policy", "never"],
                 ["--browser", "chrome", "--profile", "other"]] {
        for source in ["delta", "united"] {
            TestRun.expectFailure(.invalidInput, "invalid route shape or browser") {
                _ = try RecoveryRoute.parse(source: source, arguments: args)
            }
            TestRun.expectFailure(.invalidInput, "invalid command route rejected before operations") {
                _ = try CommandParser.parse(["recover", source, "fixture"] + args)
            }
        }
    }
}

func testKeychainClassification() {
    func kind(_ outcome: KeychainOutcome) -> AccessorStatus? { outcome.failureStatus }
    TestRun.check(kind(KeychainStore.classify(errSecItemNotFound, keychainLocked: false)) == .notEnrolled, "not found")
    TestRun.check(kind(KeychainStore.classify(errSecInteractionNotAllowed, keychainLocked: true)) == .vaultLocked, "interaction blocked on locked keychain")
    TestRun.check(kind(KeychainStore.classify(errSecInteractionNotAllowed, keychainLocked: false)) == .accessDenied, "interaction blocked on unlocked keychain is ACL denial")
    TestRun.check(kind(KeychainStore.classify(errSecAuthFailed, keychainLocked: false)) == .accessDenied, "auth failed")
    TestRun.check(kind(KeychainStore.classify(errSecUserCanceled, keychainLocked: false)) == .accessDenied, "user cancelled")
    TestRun.check(kind(KeychainStore.classify(errSecNoAccessForItem, keychainLocked: false)) == .accessDenied, "no access")
    TestRun.check(kind(KeychainStore.classify(errSecParam, keychainLocked: false)) == .failed, "other errors fail")
    TestRun.check(kind(KeychainStore.classify(errSecDecode, keychainLocked: true)) == .failed, "lock state does not rescue other errors")
    let store = KeychainStore(source: "alaska", profile: "p")
    TestRun.check(store.service == "personal-assistant.credential" && store.account == "alaska/p", "service and account naming")
    TestRun.check((try? CredentialNamespace.decodeAccount("alaska/p"))?.source == "alaska", "account encoding roundtrip")
    TestRun.check(KeychainStore(source: "alaska", profile: "lifeng.wei").account == "alaska/lifeng.wei", "dotted profile account naming")
    let dotted = try? CredentialNamespace.decodeAccount("alaska/lifeng.wei")
    TestRun.check(dotted?.source == "alaska" && dotted?.profile == "lifeng.wei", "dotted profile account roundtrip")
    TestRun.check(MigrationSupport.normalizeFreshVerification(.authorizationIncomplete) == .authorizationIncomplete, "fresh child authorization-incomplete passes through")
    TestRun.check(MigrationSupport.normalizeFreshVerification(.accessDenied) == .authorizationIncomplete, "legacy fresh-child access-denied normalizes")
    TestRun.check(MigrationSupport.normalizeFreshVerification(.enrolled) == .enrolled, "fresh child success passes through")
    for account in ["alaska", "alaska/p/extra", "/p", "alaska/", "Alaska/p", "al.aska/p", "alaska/a..b"] {
        TestRun.expectFailure(.invalidInput, "invalid credential account \(account)") { _ = try CredentialNamespace.decodeAccount(account) }
    }
    let query = store.baseQuery
    TestRun.check(query[kSecAttrSynchronizable as String] as? Bool == false, "never synchronizable")
    TestRun.check(query[kSecUseDataProtectionKeychain as String] as? Bool == false, "file-based login keychain")
    TestRun.check(query[kSecAttrAccessControl as String] == nil && query[kSecAttrAccess as String] == nil, "no explicit ACL or access control")
}

func testCredential() {
    let credential = Credential(username: "user@example.test", password: "p\"a\\s/s 🔑")
    guard let data = try? Credential.encode(credential, source: "alaska", lineTerminated: true) else { TestRun.check(false, "encode"); return }
    TestRun.check(data.last == 0x0a && !data.dropLast().contains(0x0a), "exactly one line with one trailing newline")
    TestRun.check((try? Credential.decode(data, source: "alaska")) == credential, "roundtrip")
    let text = String(decoding: data, as: UTF8.self)
    TestRun.check(text.hasPrefix("{\"password\":") && text.contains("\"username\":"), "two known keys")
    guard let stored = try? Credential.encode(credential, source: "alaska", lineTerminated: false) else { TestRun.check(false, "encode stored"); return }
    TestRun.check(stored.last != 0x0a && (try? Credential.decode(stored, source: "alaska")) == credential, "stored form has no newline")
    let rejected = ["", "{}", "{\"username\":\"u\"}", "{\"username\":\"u\",\"password\":\"\"}", "{\"username\":\"\",\"password\":\"p\"}",
                    "{\"username\":\"u\",\"password\":\"p\",\"extra\":1}", "[\"u\",\"p\"]", "{\"username\":1,\"password\":\"p\"}"]
    for payload in rejected {
        TestRun.expectFailure(.failed, "reject payload \(payload)") { _ = try Credential.decode(Data(payload.utf8), source: "alaska") }
    }
    TestRun.expectFailure(.failed, "reject oversize input") {
        _ = try Credential.decode(Data(repeating: 0x20, count: Credential.maximumEncodedBytes + 1), source: "alaska")
    }
    let longestUser = String(repeating: "u", count: 1024)
    let longestPass = String(repeating: "p", count: 4096)
    TestRun.check(Credential(username: longestUser, password: longestPass).isWithinLimits(source: "alaska"), "maximum lengths accepted")
    TestRun.check(!Credential(username: longestUser + "u", password: "p").isWithinLimits(source: "alaska"), "username 1025 rejected")
    TestRun.check(!Credential(username: "u", password: longestPass + "p").isWithinLimits(source: "alaska"), "password 4097 rejected")
    let surrogatePair = "😀"
    TestRun.check(Credential(username: "u", password: String(repeating: surrogatePair, count: 2048)).isWithinLimits(source: "alaska"), "4096 UTF-16 units via surrogate pairs accepted")
    TestRun.check(!Credential(username: "u", password: String(repeating: surrogatePair, count: 2049)).isWithinLimits(source: "alaska"), "4098 UTF-16 units rejected")
    TestRun.expectFailure(.failed, "encode enforces limits") { _ = try Credential.encode(Credential(username: "u", password: longestPass + "p"), source: "alaska", lineTerminated: false) }
    let tooLong = "{\"password\":\"\(longestPass)p\",\"username\":\"u\"}"
    TestRun.expectFailure(.failed, "decode enforces limits") { _ = try Credential.decode(Data(tooLong.utf8), source: "alaska") }
    if let maximal = try? Credential.encode(Credential(username: longestUser, password: longestPass), source: "alaska", lineTerminated: true) {
        TestRun.check(maximal.count <= Credential.maximumEncodedBytes, "maximal credential fits the encoded limit")
    } else { TestRun.check(false, "maximal credential encodes") }
    TestRun.check(Credential.enrollmentInput(source: "hilton", identifier: " user ", lastName: "ignored", password: "p") == Credential(username: "user", password: "p"),
                  "non-Hyatt enrollment ignores the absent form field")
    TestRun.check(Credential.enrollmentInput(source: "hilton", identifier: " ", lastName: "", password: "p") == nil,
                  "enrollment rejects blank identifier")
}

func testWorkerProtocol() {
    func parse(_ text: String, exit: Int32 = 0, limit: Int = 512) -> (Bool, WorkerOutcome) {
        WorkerRunner.interpret(output: Data(text.utf8), exitStatus: exit, limit: limit)
    }
    TestRun.check(parse("authenticated\n") == (false, .status(.authenticated)), "authenticated ok")
    TestRun.check(parse("authenticated") == (false, .status(.authenticated)), "authenticated without newline")
    TestRun.check(parse("authenticated\n", exit: 1) == (false, .inconsistentExit), "authenticated with failure exit rejected")
    TestRun.check(parse("network-error\n", exit: 11) == (false, .status(.networkError)), "error status with nonzero exit")
    TestRun.check(parse("credential-rejected\n", exit: 9) == (false, .status(.credentialRejected)), "credential-rejected")
    TestRun.check(parse("enrolled\n") == (false, .malformedOutput), "non-worker status rejected")
    TestRun.check(parse("authenticated\nextra\n") == (false, .malformedOutput), "two lines rejected")
    TestRun.check(parse("authenticated\r\n") == (false, .malformedOutput), "carriage return rejected")
    TestRun.check(parse("") == (false, .malformedOutput), "empty rejected")
    TestRun.check(parse("\n") == (false, .malformedOutput), "blank line rejected")
    TestRun.check(parse("Authenticated\n") == (false, .malformedOutput), "case sensitive")
    TestRun.check(WorkerRunner.interpret(output: Data([0xff, 0xfe]), exitStatus: 0) == (false, .malformedOutput), "non-utf8 rejected")
    TestRun.check(parse(String(repeating: "a", count: 600), limit: 512) == (false, .oversizedOutput), "oversized rejected")
    TestRun.check(parse("verification-ready\nauthenticated\n") == (true, .status(.authenticated)), "progress then authenticated")
    TestRun.check(parse("verification-ready\ncredential-rejected\n", exit: 9) == (true, .status(.credentialRejected)), "progress then rejection")
    TestRun.check(parse("verification-ready\n") == (true, .malformedOutput), "progress without final is malformed")
    TestRun.check(parse("verification-ready\nverification-ready\nauthenticated\n") == (true, .malformedOutput), "duplicate progress rejected")
    TestRun.check(parse("authenticated\nverification-ready\n") == (false, .malformedOutput), "progress after final rejected")
    TestRun.check(parse("verification-ready\nauthenticated\nauthenticated\n") == (true, .malformedOutput), "extra final rejected")
    TestRun.check(parse("verification-ready\nbogus\n") == (true, .malformedOutput), "unknown token after progress rejected")
    TestRun.check(parse("verification-ready \nauthenticated\n") == (false, .malformedOutput), "padded progress token rejected")
    TestRun.check(parse("verification-ready\nauthenticated\n", exit: 1) == (true, .inconsistentExit), "progress does not excuse a bad exit")
    var parser = WorkerProtocol(limit: 512)
    TestRun.check(parser.feed(Data("verifica".utf8)) == [], "partial line yields nothing")
    TestRun.check(parser.feed(Data("tion-ready\nauth".utf8)) == [.progress], "progress completes across chunks")
    TestRun.check(parser.feed(Data("enticated".utf8)) == [], "partial final yields nothing")
    TestRun.check(parser.finish() == [.final(.authenticated)], "finish flushes the final line")
    TestRun.check(parser.outcome(exitStatus: 0) == .status(.authenticated), "chunked outcome")
    for outcome in [WorkerOutcome.launchFailed, .timedOut, .oversizedOutput, .malformedOutput, .inconsistentExit] {
        TestRun.check(outcome.accessorStatus == .failed, "\(outcome) maps to failed")
    }
    TestRun.check(WorkerOutcome.cancelled.accessorStatus == .cancelled, "cancelled maps to cancelled")
}

func testJointRecoveryInstallation() {
    let id = String(repeating: "b", count: 32), target = RecoveryInstallation(extensionID: String(repeating: "b", count: 32))
    for source in ["alaska", "delta", "united", "ihg", "hilton", "marriott"] {
        do {
            let parsed = try RecoveryInstallation.split(source: source, arguments: target.arguments)
            TestRun.check(parsed.0 == target && parsed.1.isEmpty, "joint exact selector \(source)")
            TestRun.check(try CommandParser.parse(["recover", source, "fixture"] + target.arguments) == .recover(source: source, profile: "fixture", installation: target), "joint command keeps source/profile")
        } catch { TestRun.check(false, "joint parsing \(source)") }
    }
    for args in [["--installation", "joint"], ["--extension-id", id], target.arguments + target.arguments,
                 ["--installation", "legacy", "--extension-id", id], ["--installation", "joint", "--extension-id", id + "\n"]] {
        TestRun.expectFailure(.invalidInput, "invalid joint pair") { _ = try RecoveryInstallation.split(source: "hilton", arguments: args) }
    }
    for source in ["hyatt", "expedia", "Hilton"] {
        TestRun.expectFailure(.invalidInput, "unsupported joint source") { _ = try RecoveryInstallation.split(source: source, arguments: target.arguments) }
    }
    // The pinned prepared route rides on the joint selector only.
    let prepared = RecoveryInstallation(extensionID: id, prepared: true)
    do {
        let parsed = try RecoveryInstallation.split(source: "ihg", arguments: prepared.arguments)
        TestRun.check(parsed.0 == prepared && parsed.0?.prepared == true && parsed.1.isEmpty, "prepared selector round-trips")
        TestRun.check(try CommandParser.parse(["recover", "delta", "fixture"] + prepared.arguments) == .recover(source: "delta", profile: "fixture", installation: prepared), "prepared command parses")
    } catch { TestRun.check(false, "prepared selector parsing") }
    for args in [["--credential", "prepared"], target.arguments + ["--credential", "legacy"], prepared.arguments + ["--credential", "prepared"], target.arguments + ["--credential"]] {
        TestRun.expectFailure(.invalidInput, "invalid prepared selector") { _ = try RecoveryInstallation.split(source: "hilton", arguments: args) }
    }
    for command in ["enroll", "status", "migrate"] {
        TestRun.expectFailure(.invalidInput, "joint never changes enrollment") { _ = try CommandParser.parse([command, "hilton", "fixture"] + target.arguments) }
    }
    // New joint cases are in-memory only: no HOME-derived fixture or cleanup.
    let connection = "{\"version\":2,\"token\":\"\(String(repeating: "a", count: 64))\",\"port\":12345,\"publicKey\":\"synthetic\",\"extensionId\":\"\(id)\",\"extensionDirectory\":\"extension\"}"
    do {
        try target.validateConnectionData(Data(connection.utf8))
        TestRun.check(true, "valid synthetic joint record")
    } catch { TestRun.check(false, "valid synthetic joint record") }
    for invalid in ["{}", connection.replacingOccurrences(of: "12345", with: "true"), connection.replacingOccurrences(of: "12345", with: "12345.5"), connection.replacingOccurrences(of: id, with: String(repeating: "c", count: 32)), connection.replacingOccurrences(of: "\"version\":2", with: "\"version\":true"), connection.replacingOccurrences(of: "\"extension\"", with: "\"../extension\"")] {
        TestRun.expectFailure(.invalidInput, "invalid joint record refused") { try target.validateConnectionData(Data(invalid.utf8)) }
    }
}

testNaming()
testParser()
testRecoveryRoute()
testJointRecoveryInstallation()
testKeychainClassification()
testCredential()
testWorkerProtocol()
TestRun.finish()
