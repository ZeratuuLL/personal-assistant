import Foundation
import Security

// Pure and native checks only: no Keychain reads or writes, no UI, no browsers.
// Fixture credentials are synthetic placeholders, never real secrets.

let fixtureCredential = Credential(username: "fixture-user", password: "fixture-pass")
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
    TestRun.expectFailure(.invalidInput, "malformed profile") { _ = try Naming.validateProfile("../x") }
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

    // Hyatt: no mode is bound; the only mode argument is explicit bootstrap.
    TestRun.check((try? CommandParser.parse(["recover", "hyatt", "p"])) == .recover(source: "hyatt", profile: "p", hyattBootstrap: false), "Hyatt no-mode recovery is bound")
    TestRun.check((try? CommandParser.parse(["recover", "hyatt", "p", "--hyatt-account", "bootstrap"])) == .recover(source: "hyatt", profile: "p", hyattBootstrap: true), "Hyatt explicit bootstrap parse")
    let hyattRejected: [[String]] = [["--hyatt-account"], ["--hyatt-account", "bound"], ["--hyatt-account", "Bootstrap"],
                                     ["bootstrap", "--hyatt-account"], ["--hyatt-account", "bootstrap", "--hyatt-account", "bootstrap"],
                                     ["--hyatt-account", "bootstrap", "extra"], ["--browser", "chrome", "--human-policy", "allow"],
                                     ["--browser", "chrome", "--human-policy", "allow", "--hyatt-account", "bootstrap"]]
    for extra in hyattRejected {
        TestRun.expectFailure(.invalidInput, "Hyatt rejects mode arguments \(extra)") { _ = try CommandParser.parse(["recover", "hyatt", "p"] + extra) }
    }
    for source in ["alaska", "delta", "united", "hilton", "ihg", "marriott"] {
        TestRun.expectFailure(.invalidInput, "\(source) rejects the Hyatt mode") {
            _ = try CommandParser.parse(["recover", source, "p", "--hyatt-account", "bootstrap"])
        }
    }
    TestRun.expectFailure(.invalidInput, "flight route cannot carry the Hyatt mode") {
        _ = try CommandParser.parse(["recover", "delta", "p", "--browser", "chrome", "--human-policy", "allow", "--hyatt-account", "bootstrap"])
    }
}

func testStatusCodes() {
    var seen = Set<Int32>()
    for status in AccessorStatus.allCases {
        let success = status == .enrolled || status == .authenticated
        TestRun.check(success || !seen.contains(status.exitCode), "distinct exit code for \(status.rawValue)")
        seen.insert(status.exitCode)
        TestRun.check((status.exitCode == 0) == success, "exit 0 only for success: \(status.rawValue)")
        TestRun.check(status.rawValue.allSatisfy { $0.isLetter || $0 == "-" }, "plain status text \(status.rawValue)")
    }
    TestRun.check(AccessorStatus.workerReportable.count == 6 && !AccessorStatus.workerReportable.contains(.enrolled), "worker allowlist")
    TestRun.check(AccessorStatus(rawValue: WorkerProtocol.progressToken) == nil, "progress token is not a status")
    TestRun.check(AccessorFailure(.accessorInvalid, note: "why").note == "why" && AccessorFailure(.failed).note == nil, "failure notes are optional")
}

func testRecoveryRoute() {
    for source in ["alaska", "delta", "united", "ihg", "hilton"] {
        do { TestRun.check(try RecoveryRoute.parse(source: source, arguments: []) == nil, "legacy route \(source)") }
        catch { TestRun.check(false, "legacy route rejected") }
    }
    for (source, browser) in [("delta", "firefox"), ("delta", "chrome"), ("united", "chrome")] {
        for policy in ["allow", "after-password"] {
            let args = ["--browser", browser, "--human-policy", policy]
            do {
                let route = try RecoveryRoute.parse(source: source, arguments: args)
                TestRun.check(route?.arguments == args, "explicit route roundtrip")
                TestRun.check(try CommandParser.parse(["recover", source, "fixture"] + args) == .recover(source: source, profile: "fixture", route: route), "command carries complete route")
                TestRun.check(try RecoveryRoute.parse(source: source, arguments: ["--human-policy", policy, "--browser", browser]) == route, "route flag order")
            } catch { TestRun.check(false, "valid route rejected") }
        }
    }
    for source in ["alaska", "ihg", "hilton", "Delta"] {
        TestRun.expectFailure(.invalidInput, "wrong source route") {
            _ = try RecoveryRoute.parse(source: source, arguments: ["--browser", "chrome", "--human-policy", "allow"])
        }
    }
    for args in [["--browser", "firefox", "--human-policy", "allow"], ["--browser", "chrome"],
                 ["--human-policy", "allow"], ["--browser", "chrome", "--browser", "chrome"],
                 ["--browser", "chrome", "--human-policy", "allow", "extra"],
                 ["--browser", "webkit", "--human-policy", "allow"],
                 ["--browser", "chrome", "--human-policy", "never"],
                 ["--browser", "chrome", "--profile", "other"]] {
        TestRun.expectFailure(.invalidInput, "invalid route shape or United browser") {
            _ = try RecoveryRoute.parse(source: "united", arguments: args)
        }
        TestRun.expectFailure(.invalidInput, "invalid command route rejected before operations") {
            _ = try CommandParser.parse(["recover", "united", "fixture"] + args)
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
    TestRun.check(MigrationSupport.normalizeFreshVerification(.authorizationIncomplete) == .authorizationIncomplete, "fresh child authorization-incomplete passes through")
    TestRun.check(MigrationSupport.normalizeFreshVerification(.accessDenied) == .authorizationIncomplete, "legacy fresh-child access-denied normalizes")
    TestRun.check(MigrationSupport.normalizeFreshVerification(.enrolled) == .enrolled, "fresh child success passes through")
    for account in ["alaska", "alaska/p/extra", "/p", "alaska/", "Alaska/p"] {
        TestRun.expectFailure(.invalidInput, "invalid credential account \(account)") { _ = try CredentialNamespace.decodeAccount(account) }
    }
    let query = store.baseQuery
    TestRun.check(query[kSecAttrSynchronizable as String] as? Bool == false, "never synchronizable")
    TestRun.check(query[kSecUseDataProtectionKeychain as String] as? Bool == false, "file-based login keychain")
    TestRun.check(query[kSecAttrAccessControl as String] == nil && query[kSecAttrAccess as String] == nil, "no explicit ACL or access control")
}

func testLayout() {
    let layout = Scratch.profileLayout()
    TestRun.check((try? layout.validate()) != nil, "valid layout accepted")
    Scratch.write(layout.bindingFile, "{\"version\":1,\"source\":\"delta\",\"profile\":\"fixture\"}")
    TestRun.expectFailure(.invalidInput, "binding source mismatch") { try layout.validate() }
    Scratch.write(layout.bindingFile, "{\"version\":2,\"source\":\"alaska\",\"profile\":\"fixture\"}")
    TestRun.expectFailure(.invalidInput, "binding version mismatch") { try layout.validate() }
    Scratch.write(layout.bindingFile, "not json")
    TestRun.expectFailure(.invalidInput, "binding not json") { try layout.validate() }
    try? FileManager.default.removeItem(atPath: layout.bindingFile)
    TestRun.expectFailure(.invalidInput, "binding missing") { try layout.validate() }

    let real = Scratch.profileLayout(profile: "real")
    try? FileManager.default.createSymbolicLink(atPath: layout.bindingFile, withDestinationPath: real.bindingFile)
    TestRun.expectFailure(.invalidInput, "binding symlink refused") { try layout.validate() }
    let linked = ProfileLayout(deviceRoot: real.deviceRoot, source: "alaska", profile: "linked")
    try? FileManager.default.createSymbolicLink(atPath: linked.profileDirectory, withDestinationPath: real.profileDirectory)
    TestRun.expectFailure(.invalidInput, "profile symlink refused") { try linked.validate() }
    let missing = ProfileLayout(deviceRoot: real.deviceRoot, source: "alaska", profile: "missing")
    TestRun.expectFailure(.invalidInput, "missing profile") { try missing.validate() }

    let standard = ProfileLayout.standard(home: "/Users/x", source: "alaska", profile: "p")
    TestRun.check(standard.profileDirectory == "/Users/x/Library/Application Support/Personal Assistant/browser-profiles/alaska/p", "standard profile path")
    TestRun.check(standard.lockFile == "/Users/x/Library/Application Support/Personal Assistant/browser-profiles/.locks/alaska/p.lock", "standard lock path")
    TestRun.check((try? Account.homeDirectory())?.hasPrefix("/") == true, "passwd home is absolute")
}

func testLock() {
    let layout = Scratch.profileLayout()
    guard let first = try? ProfileLock.acquire(layout) else { TestRun.check(false, "first lock acquired"); return }
    TestRun.expectFailure(.profileBusy, "second acquisition busy") { _ = try ProfileLock.acquire(layout) }
    let contents = FileManager.default.contents(atPath: layout.lockFile).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    TestRun.check(contents.contains("\"ownerPid\":\(getpid())"), "lock records owner pid")
    first.release()
    TestRun.check(FileManager.default.fileExists(atPath: layout.lockFile), "lock file never unlinked")
    guard let second = try? ProfileLock.acquire(layout) else { TestRun.check(false, "reacquire after release"); return }
    second.release()

    let other = Scratch.profileLayout(profile: "other")
    try? FileManager.default.createDirectory(atPath: other.lockSourceDirectory, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
    try? FileManager.default.createSymbolicLink(atPath: other.lockFile, withDestinationPath: layout.lockFile)
    TestRun.expectFailure(.invalidInput, "symlinked lock refused") { _ = try ProfileLock.acquire(other) }
    let third = Scratch.profileLayout(profile: "third")
    try? FileManager.default.createSymbolicLink(atPath: third.locksDirectory, withDestinationPath: layout.locksDirectory)
    TestRun.expectFailure(.invalidInput, "symlinked locks directory refused") { _ = try ProfileLock.acquire(third) }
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
    let hyatt = Credential(username: "123456789", lastName: "Fixture", password: "fixture-pass")
    guard let hyattData = try? Credential.encode(hyatt, source: "hyatt", lineTerminated: false) else { TestRun.check(false, "Hyatt encode"); return }
    TestRun.check((try? Credential.decode(hyattData, source: "hyatt")) == hyatt, "Hyatt exact three-field roundtrip")
    TestRun.expectFailure(.failed, "Hyatt shape rejected for non-Hyatt") { _ = try Credential.encode(hyatt, source: "hilton", lineTerminated: false) }
    TestRun.expectFailure(.failed, "two-field shape rejected for Hyatt") { _ = try Credential.encode(credential, source: "hyatt", lineTerminated: false) }
    for payload in ["{\"password\":\"p\",\"username\":\"u\"}", "{\"lastName\":\"\",\"password\":\"p\",\"username\":\"u\"}", "{\"extra\":1,\"lastName\":\"n\",\"password\":\"p\",\"username\":\"u\"}"] {
        TestRun.expectFailure(.failed, "reject malformed Hyatt payload") { _ = try Credential.decode(Data(payload.utf8), source: "hyatt") }
    }
    TestRun.check(Credential.enrollmentInput(source: "hyatt", identifier: " 123456789 ", lastName: " Fixture ", password: "fixture-pass") == hyatt,
                  "Hyatt enrollment trims public fields and preserves password")
    TestRun.check(Credential.enrollmentInput(source: "hyatt", identifier: "123", lastName: "   ", password: "p") == nil,
                  "Hyatt enrollment requires last name")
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
    let hostile = ["NODE_OPTIONS": "--inspect", "DEBUG": "pw:*", "PATH": "/evil", "LANG": "en_US.UTF-8",
                   "HOME": "/elsewhere", "TMPDIR": "/evil/tmp", "PLAYWRIGHT_DEBUG": "1", "DYLD_INSERT_LIBRARIES": "/evil.dylib"]
    let environment = WorkerRunner.environment(home: "/Users/x", parent: hostile)
    TestRun.check(Set(environment.keys) == ["PATH", "HOME", "LANG", "TMPDIR"], "environment keys fixed")
    TestRun.check(environment["PATH"] == "/usr/bin:/bin:/usr/sbin:/sbin" && environment["HOME"] == "/Users/x", "fixed PATH and canonical HOME")
    TestRun.check(environment["TMPDIR"]?.hasPrefix("/") == true && environment["TMPDIR"] != "/evil/tmp", "TMPDIR from confstr")
    TestRun.check(WorkerRunner.environment(home: "/Users/x", parent: ["LANG": "$(rm -rf)"])["LANG"] == "en_US.UTF-8", "unsafe LANG replaced")
}

struct ShellWorker {
    let directory = Scratch.directory("worker")
    let environment = WorkerRunner.environment(home: NSHomeDirectory())
    let input = Data("{\"password\":\"fixture-pass\",\"username\":\"fixture-user\"}\n".utf8)

    func script(_ name: String, _ body: String) -> String {
        let path = directory + "/" + name + ".sh"
        Scratch.write(path, "#!/bin/sh\n" + body + "\n", mode: 0o700)
        return path
    }

    func launch(_ entry: String, timeout: TimeInterval = 10, grace: TimeInterval = 1, limit: Int = 512,
                onProgress: (() -> Void)? = nil) -> WorkerLaunch {
        WorkerLaunch(executable: "/bin/sh", entry: entry, workingDirectory: directory, arguments: ["alaska", "fixture"],
                     environment: environment, timeout: timeout, grace: grace, outputLimit: limit, onProgress: onProgress)
    }

    func pid(_ name: String) -> Int32? {
        FileManager.default.contents(atPath: directory + "/" + name + ".pid")
            .flatMap { String(data: $0, encoding: .utf8) }
            .flatMap { Int32($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    func waitForFile(_ name: String, seconds: TimeInterval = 5) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: directory + "/" + name) { return true }
            Thread.sleep(forTimeInterval: 0.05)
        }
        return false
    }
}

func testWorkerRunner() {
    let shell = ShellWorker()
    let echo = shell.script("ok", "read -r line; case \"$line\" in *'\"username\":\"fixture-user\"'*) [ \"$1\" = alaska ] && [ \"$2\" = fixture ] && [ -z \"$NODE_OPTIONS\" ] && echo authenticated ;; *) echo failed ;; esac")
    var progressCalls = 0
    TestRun.check(WorkerRunner.run(shell.launch(echo, onProgress: { progressCalls += 1 }), input: shell.input) == .status(.authenticated), "stdin line, arguments and clean environment reach the worker")
    TestRun.check(progressCalls == 0, "no progress callback on ordinary recovery")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("nonzero", "echo authenticated; exit 1")), input: shell.input) == .inconsistentExit, "authenticated with nonzero exit rejected")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("multi", "echo authenticated; echo extra")), input: shell.input) == .malformedOutput, "two lines rejected")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("garbage", "echo password-is-fixture")), input: shell.input) == .malformedOutput, "unknown line rejected")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("quiet", "exit 0")), input: shell.input) == .malformedOutput, "silent worker rejected")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("stderr", "echo leak 1>&2; echo verification-required")), input: shell.input) == .status(.verificationRequired), "stderr discarded, status accepted")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("flood", "yes authenticated | head -c 100000; exit 0"), limit: 512), input: shell.input) == .oversizedOutput, "oversized output rejected")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("ignore-stdin", "echo unknown-page")), input: shell.input) == .status(.unknownPage), "worker that ignores stdin still completes")

    let slow = shell.script("slow", "echo $$ > \"\(shell.directory)/slow.pid\"; sleep 30; echo authenticated")
    var started = Date()
    TestRun.check(WorkerRunner.run(shell.launch(slow, timeout: 1), input: shell.input) == .timedOut, "slow worker times out")
    TestRun.check(Date().timeIntervalSince(started) < 8, "timeout bounded")
    if let pid = shell.pid("slow") {
        Thread.sleep(forTimeInterval: 0.2)
        TestRun.check(kill(pid, 0) != 0, "timed-out worker was terminated")
    } else { TestRun.check(false, "slow worker recorded its pid") }

    let missing = WorkerLaunch(executable: shell.directory + "/no-such-node", entry: echo, workingDirectory: shell.directory,
                               arguments: [], environment: shell.environment, timeout: 2, grace: 1, outputLimit: 512)
    TestRun.check(WorkerRunner.run(missing, input: shell.input) == .launchFailed, "missing executable is launch failure")

    let large = Data(("{\"password\":\"" + String(repeating: "p", count: 200_000) + "\",\"username\":\"u\"}\n").utf8)
    let deaf = shell.script("deaf", "echo $$ > \"\(shell.directory)/deaf.pid\"; sleep 30")
    started = Date()
    TestRun.check(WorkerRunner.run(shell.launch(deaf, timeout: 1), input: large) == .timedOut, "deaf child with oversized input times out instead of blocking the writer")
    TestRun.check(Date().timeIntervalSince(started) < 8, "backpressure timeout bounded")
    if let pid = shell.pid("deaf") {
        Thread.sleep(forTimeInterval: 0.2)
        TestRun.check(kill(pid, 0) != 0, "deaf child terminated")
    } else { TestRun.check(false, "deaf child recorded its pid") }
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("deaf-exit", "echo unknown-page")), input: large) == .status(.unknownPage), "child that exits without reading a large input still yields its status")
}

func testWorkerProgressAndCancellation() {
    let shell = ShellWorker()
    let verifying = shell.script("verify", "echo verification-ready; sleep 2; echo authenticated")
    var progressCalls = 0
    var started = Date()
    TestRun.check(WorkerRunner.run(shell.launch(verifying, timeout: 1, onProgress: { progressCalls += 1 }), input: shell.input) == .status(.authenticated), "progress lifts the pre-progress deadline")
    TestRun.check(progressCalls == 1, "progress callback exactly once")
    TestRun.check(Date().timeIntervalSince(started) >= 1.9, "waited through the human step")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("dup", "echo verification-ready; echo verification-ready; echo authenticated")), input: shell.input) == .malformedOutput, "duplicate progress rejected live")
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("late", "echo authenticated; echo verification-ready")), input: shell.input) == .malformedOutput, "progress after final rejected live")
    let stuckAfterProgress = shell.script("stuck", "echo $$ > \"\(shell.directory)/stuck.pid\"; echo verification-ready; echo bogus; sleep 30")
    started = Date()
    TestRun.check(WorkerRunner.run(shell.launch(stuckAfterProgress, timeout: 1), input: shell.input) == .malformedOutput, "malformed line after progress aborts the unbounded wait")
    TestRun.check(Date().timeIntervalSince(started) < 8, "abort after progress is bounded")
    if let pid = shell.pid("stuck") { Thread.sleep(forTimeInterval: 0.2); TestRun.check(kill(pid, 0) != 0, "aborted child terminated") }

    WorkerRunner.resetCancellation()
    let stubborn = shell.script("stubborn", "trap '' TERM; echo $$ > \"\(shell.directory)/stubborn.pid\"; echo verification-ready; sleep 30")
    var outcome: WorkerOutcome?
    let finished = DispatchSemaphore(value: 0)
    started = Date()
    Thread {
        outcome = WorkerRunner.run(shell.launch(stubborn, timeout: 10, grace: 0.5), input: shell.input)
        finished.signal()
    }.start()
    TestRun.check(shell.waitForFile("stubborn.pid"), "stubborn child started")
    Thread.sleep(forTimeInterval: 0.2)
    TestRun.check(WorkerRunner.requestCancel(), "cancel is handled by the active run")
    TestRun.check(finished.wait(timeout: .now() + 10) == .success, "cancelled run returns")
    TestRun.check(outcome == .cancelled, "cancellation reported")
    TestRun.check(Date().timeIntervalSince(started) >= 0.5, "cancellation waited for the grace period before KILL")
    if let pid = shell.pid("stubborn") { TestRun.check(kill(pid, 0) != 0, "cancelled child is dead when run returns") } else { TestRun.check(false, "stubborn pid recorded") }
    TestRun.check(WorkerRunner.run(shell.launch(shell.script("never", "echo authenticated")), input: shell.input) == .cancelled, "pending cancellation blocks a later launch")
    WorkerRunner.resetCancellation()
    TestRun.check(!WorkerRunner.requestCancel(), "cancel with no active run tells the caller to exit itself")
    WorkerRunner.resetCancellation()
}

// MARK: Synthetic split bundles: a helper app around this test binary and a
// sibling worker app whose "node" is a copy of /bin/sh, both ad-hoc signed.

func accessorPlist(executable: String, identifier: String = CodeSigning.accessorIdentifier) -> String {
    """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>\(executable)</string>
    <key>CFBundleIdentifier</key><string>\(identifier)</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleName</key><string>\(executable)</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>PAAccessorProtocolVersion</key><integer>4</integer>
    </dict></plist>
    """
}

func workerPlist(executable: String = "node", sources: [String] = ["alaska"], minimum: Int = 4, maximum: Int = 4) -> String {
    let list = sources.map { "<string>\($0)</string>" }.joined()
    return """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>\(executable)</string>
    <key>CFBundleIdentifier</key><string>\(CodeSigning.workerIdentifier)</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleName</key><string>Worker</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>PAWorkerAccessorProtocolMinimum</key><integer>\(minimum)</integer>
    <key>PAWorkerAccessorProtocolMaximum</key><integer>\(maximum)</integer>
    <key>PAWorkerSources</key><array>\(list)</array>
    </dict></plist>
    """
}

struct SyntheticPair {
    let root: String
    let accessorApp: String
    let workerApp: String
    var accessor: AccessorBundle { AccessorBundle(bundleURL: URL(fileURLWithPath: accessorApp)) }
    var worker: WorkerBundle { WorkerBundle(bundleURL: URL(fileURLWithPath: workerApp)) }

    func signAccessor(identifier: String = CodeSigning.accessorIdentifier) -> Bool { adHocSign(accessorApp, identifier: identifier) }
    func signWorker(identifier: String = CodeSigning.workerIdentifier) -> Bool { adHocSign(workerApp, identifier: identifier) }
    func signBoth() -> Bool { signAccessor() && signWorker() }
    func writeWorkerPlist(_ contents: String) { Scratch.write(workerApp + "/Contents/Info.plist", contents) }
    func writeEntry(_ contents: String) { Scratch.write(worker.entry, contents) }
    func context(deviceRoot: String, note: ((String) -> Void)? = nil) -> Operations.Context {
        Operations.Context(deviceRoot: deviceRoot, accessorBundle: accessor, workerBundle: worker, allowAdHocBundle: true,
                           workerTimeout: 5, workerGrace: 0.5, note: note)
    }
}

/// Unsigned pair; callers sign what they need.
func syntheticPair(name: String, entry: String = "echo failed\n") -> SyntheticPair? {
    guard let selfExecutable = Bundle.main.executableURL?.resolvingSymlinksInPath() else { return nil }
    let root = Scratch.directory("pair-" + name)
    let accessorApp = root + "/\(name).app"
    let workerApp = root + "/" + WorkerBundle.bundleName
    try? FileManager.default.createDirectory(atPath: accessorApp + "/Contents/MacOS", withIntermediateDirectories: true)
    try? FileManager.default.copyItem(at: selfExecutable, to: URL(fileURLWithPath: accessorApp + "/Contents/MacOS/" + name))
    Scratch.write(accessorApp + "/Contents/Info.plist", accessorPlist(executable: name))
    try? FileManager.default.createDirectory(atPath: workerApp + "/Contents/MacOS", withIntermediateDirectories: true)
    try? FileManager.default.createDirectory(atPath: workerApp + "/Contents/Resources/worker", withIntermediateDirectories: true)
    try? FileManager.default.copyItem(atPath: "/bin/sh", toPath: workerApp + "/Contents/MacOS/node")
    Scratch.write(workerApp + "/Contents/Resources/worker/entry.js", entry)
    Scratch.write(workerApp + "/Contents/Info.plist", workerPlist())
    return SyntheticPair(root: root, accessorApp: accessorApp, workerApp: workerApp)
}

func adHocSign(_ app: String, identifier: String) -> Bool {
    Scratch.run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, app]) == 0
}

func testSignerComparison() {
    let a = Data([0x30, 0x82, 0x01]), b = Data([0x30, 0x82, 0x02])
    TestRun.check(CodeSigning.sameSigner(a, a, allowAdHoc: false), "identical leaf DER matches")
    TestRun.check(!CodeSigning.sameSigner(a, b, allowAdHoc: false), "different leaf DER rejected")
    TestRun.check(!CodeSigning.sameSigner(a, b, allowAdHoc: true), "different leaf DER rejected even in ad-hoc test mode")
    TestRun.check(!CodeSigning.sameSigner(a, nil, allowAdHoc: true), "certificate accessor with ad-hoc worker rejected")
    TestRun.check(!CodeSigning.sameSigner(nil, b, allowAdHoc: true), "ad-hoc accessor with certificate worker rejected")
    TestRun.check(!CodeSigning.sameSigner(nil, nil, allowAdHoc: false), "two ad-hoc signatures rejected in production")
    TestRun.check(CodeSigning.sameSigner(nil, nil, allowAdHoc: true), "two ad-hoc signatures accepted only in test mode")
    TestRun.check(WorkerManifest(sources: alaskaOnly, minimumProtocol: 4, maximumProtocol: 4).supportsThisAccessor, "protocol 4 supported")
    TestRun.check(!WorkerManifest(sources: alaskaOnly, minimumProtocol: 3, maximumProtocol: 3).supportsThisAccessor, "legacy protocol 3 rejected")
    TestRun.check(!WorkerManifest(sources: alaskaOnly, minimumProtocol: 5, maximumProtocol: 5).supportsThisAccessor, "future protocol range rejected")
    TestRun.check(AccessorProtocol.version == 4, "accessor protocol is 4")
}

func testAccessorBundle() {
    guard let pair = syntheticPair(name: "Helper") else { TestRun.check(false, "own executable"); return }
    TestRun.check(CodeSigning.inspect(bundleAt: pair.accessor.bundleURL) == .unsigned, "unsigned accessor detected")
    TestRun.expectFailure(.accessorInvalid, "unsigned accessor refused even in test mode") { _ = try pair.accessor.validateSelf(allowAdHoc: true) }
    guard pair.signAccessor() else { TestRun.skip("codesign unavailable; accessor bundle checks not run"); return }
    TestRun.check(CodeSigning.inspect(bundleAt: pair.accessor.bundleURL) == .adHoc, "ad-hoc accessor identified")
    TestRun.expectFailure(.accessorInvalid, "ad-hoc accessor refused by default") { _ = try pair.accessor.validateSelf() }
    TestRun.check((try? pair.accessor.validateSelf(allowAdHoc: true)) == .some(nil), "ad-hoc accessor yields no leaf certificate")
    TestRun.check(pair.accessor.siblingWorker.bundleURL.path == pair.workerApp, "sibling worker is the fixed neighbour bundle")
    _ = pair.signAccessor(identifier: "com.example.other")
    TestRun.check(CodeSigning.inspect(bundleAt: pair.accessor.bundleURL) == .wrongIdentifier, "wrong accessor identifier rejected")
    TestRun.expectFailure(.accessorInvalid, "wrong accessor identifier refused") { _ = try pair.accessor.validateSelf(allowAdHoc: true) }
    _ = pair.signAccessor()
    Scratch.write(pair.accessorApp + "/Contents/Info.plist", accessorPlist(executable: "Helper") + "\n")
    TestRun.check(CodeSigning.inspect(bundleAt: pair.accessor.bundleURL) == .invalid, "modified helper plist breaks its seal")
    TestRun.expectFailure(.accessorInvalid, "bare executable has no bundle") { _ = try AccessorBundle.current() }
}

func testWorkerBundle() {
    guard let pair = syntheticPair(name: "Split") else { TestRun.check(false, "own executable"); return }
    let worker = pair.worker
    TestRun.check((try? worker.manifest()) == WorkerManifest(sources: alaskaOnly, minimumProtocol: 4, maximumProtocol: 4), "manifest parsed")
    TestRun.check(worker.declaredSources() == alaskaOnly, "declared sources readable without a signature")
    TestRun.expectFailure(.accessorInvalid, "unsigned worker refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    guard pair.signBoth() else { TestRun.skip("codesign unavailable; worker bundle checks not run"); return }
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true)) == WorkerManifest(sources: alaskaOnly, minimumProtocol: 4, maximumProtocol: 4), "valid worker accepted in test mode")
    TestRun.expectFailure(.accessorInvalid, "ad-hoc worker refused in production") { _ = try worker.validate(signer: nil) }
    TestRun.expectFailure(.accessorInvalid, "certificate accessor rejects ad-hoc worker") { _ = try worker.validate(signer: Data([1, 2, 3]), allowAdHoc: true) }

    _ = pair.signWorker(identifier: "com.personal-assistant.keychain-accessor")
    TestRun.expectFailure(.accessorInvalid, "worker with helper identifier refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    _ = pair.signWorker()

    pair.writeEntry("echo authenticated\n")
    TestRun.expectFailure(.accessorInvalid, "tampered entry.js breaks the worker seal") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    _ = pair.signWorker()
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true)) != nil, "re-sealed worker accepted")

    pair.writeWorkerPlist(workerPlist(minimum: 5, maximum: 5))
    _ = pair.signWorker()
    var notes: [String] = []
    do { _ = try worker.validate(signer: nil, allowAdHoc: true); TestRun.check(false, "future protocol accepted") }
    catch let failure as AccessorFailure { notes.append(failure.note ?? ""); TestRun.check(failure.status == .accessorInvalid, "future protocol refused") }
    catch { TestRun.check(false, "unexpected error") }
    TestRun.check(notes.first?.contains("protocol") == true, "protocol note explains the mismatch")

    pair.writeWorkerPlist(workerPlist(executable: "runner"))
    _ = pair.signWorker()
    TestRun.expectFailure(.accessorInvalid, "CFBundleExecutable other than node refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    pair.writeWorkerPlist(workerPlist(sources: []))
    _ = pair.signWorker()
    TestRun.expectFailure(.accessorInvalid, "empty source list refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    pair.writeWorkerPlist(workerPlist(sources: ["Alaska"]))
    _ = pair.signWorker()
    TestRun.expectFailure(.accessorInvalid, "malformed source name refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    pair.writeWorkerPlist(workerPlist(sources: ["alaska", "united"]))
    _ = pair.signWorker()
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true))?.sources == ["alaska", "united"], "worker may declare more sources without a native change")
    pair.writeWorkerPlist(workerPlist())
    _ = pair.signWorker()

    try? FileManager.default.removeItem(atPath: worker.nodeExecutable)
    try? FileManager.default.createSymbolicLink(atPath: worker.nodeExecutable, withDestinationPath: "/bin/sh")
    _ = pair.signWorker()
    TestRun.expectFailure(.accessorInvalid, "symlinked node refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    try? FileManager.default.removeItem(atPath: worker.nodeExecutable)
    try? FileManager.default.copyItem(atPath: "/bin/sh", toPath: worker.nodeExecutable)
    _ = pair.signWorker()
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true)) != nil, "restored worker accepted")

    try? FileManager.default.removeItem(atPath: worker.entry)
    Scratch.write(pair.root + "/outside.js", "")
    try? FileManager.default.createSymbolicLink(atPath: worker.entry, withDestinationPath: pair.root + "/outside.js")
    _ = pair.signWorker()
    TestRun.expectFailure(.accessorInvalid, "symlinked entry refused even when sealed") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
}

final class FakeCredentialStore: CredentialStoreAccess {
    var payload: Data?
    var readOutcomes: [KeychainOutcome] = []
    var addOutcome: KeychainAddOutcome?
    var deleteOutcome: KeychainOutcome?
    var reads = 0
    var stores = 0
    var adds = 0
    var deletes = 0

    init(_ credential: Credential? = nil) {
        payload = credential.flatMap { try? Credential.encode($0, source: "alaska", lineTerminated: false) }
    }

    func exists() -> KeychainOutcome { payload == nil ? .notFound : .success(nil) }
    func read() -> KeychainOutcome {
        reads += 1
        if !readOutcomes.isEmpty { return readOutcomes.removeFirst() }
        return payload.map { .success($0) } ?? .notFound
    }
    func store(_ data: Data) -> KeychainOutcome {
        stores += 1
        payload = data
        return .success(nil)
    }
    func addIfAbsent(_ data: Data) -> KeychainAddOutcome {
        adds += 1
        if let addOutcome { return addOutcome }
        if payload != nil { return .duplicate }
        payload = data
        return .added
    }
    func delete() -> KeychainOutcome {
        deletes += 1
        if let deleteOutcome { return deleteOutcome }
        guard payload != nil else { return .notFound }
        payload = nil
        return .success(nil)
    }
}

func testMigrationTransaction() {
    let layout = Scratch.profileLayout(profile: "migration")
    guard let pair = syntheticPair(name: "Migration"), pair.signBoth() else {
        TestRun.skip("codesign unavailable; migration transaction tests not run"); return
    }
    let oldCredential = Credential(username: "legacy-user", password: "legacy-pass")
    let otherCredential = Credential(username: "other-user", password: "other-pass")

    func migrate(current: FakeCredentialStore, legacy: FakeCredentialStore,
                 verify: AccessorStatus = .enrolled) -> AccessorStatus {
        var context = pair.context(deviceRoot: layout.deviceRoot)
        context.freshVerify = { source, profile in
            TestRun.check(source == "alaska" && profile == "migration", "fresh verifier receives the exact pair")
            return verify
        }
        context.migrationStore = { source, profile, isLegacy in
            TestRun.check(source == "alaska" && profile == "migration", "migration store receives the exact pair")
            return isLegacy ? legacy : current
        }
        return Operations.migrate(source: "alaska", profile: "migration", context: context)
    }

    do {
        let current = FakeCredentialStore(), legacy = FakeCredentialStore()
        TestRun.check(migrate(current: current, legacy: legacy) == .notEnrolled, "absent migration remains absent")
        TestRun.check(current.adds == 0 && legacy.deletes == 0, "absent migration does not mutate")
    }
    do {
        let current = FakeCredentialStore(oldCredential), legacy = FakeCredentialStore()
        let payload = current.payload!
        current.readOutcomes = [.denied, .success(payload)]
        TestRun.check(migrate(current: current, legacy: legacy) == .enrolled, "current item retries once with explicit interaction after accessor replacement")
        TestRun.check(current.reads == 2 && current.adds == 0 && legacy.deletes == 0, "current-item reauthorization preserves the record")
    }
    let currentReadFailures: [(label: String, outcomes: [KeychainOutcome], expected: AccessorStatus, reads: Int)] = [
        ("refused interactive authorization", [.denied, .denied], .interactionRequired, 2),
        ("invalid payload", [.success(Data("not-json".utf8))], .invalidPayload, 1),
        ("locked item", [.locked], .vaultLocked, 1),
        ("read failure", [.failure], .failed, 1),
    ]
    for failure in currentReadFailures {
        let current = FakeCredentialStore(oldCredential), legacy = FakeCredentialStore()
        current.readOutcomes = failure.outcomes
        TestRun.check(migrate(current: current, legacy: legacy) == failure.expected, "current-only \(failure.label) is classified")
        TestRun.check(current.reads == failure.reads && current.adds == 0 && legacy.deletes == 0, "current-only \(failure.label) does not mutate")
    }
    do {
        let current = FakeCredentialStore(oldCredential), legacy = FakeCredentialStore()
        TestRun.check(migrate(current: current, legacy: legacy, verify: .authorizationIncomplete) == .authorizationIncomplete, "current-only migration requires a fresh prompt-free verification")
        TestRun.check(current.reads == 1 && current.adds == 0 && legacy.deletes == 0, "fresh current-only verification failure preserves the record")
    }
    do {
        let current = FakeCredentialStore(), legacy = FakeCredentialStore(oldCredential)
        TestRun.check(migrate(current: current, legacy: legacy) == .enrolled, "legacy item migrates")
        TestRun.check(current.payload != nil && legacy.payload == nil && current.adds == 1 && legacy.deletes == 1, "verified migration adds new and deletes legacy")
        TestRun.check(migrate(current: current, legacy: legacy) == .enrolled, "completed migration is idempotent")
    }
    do {
        let current = FakeCredentialStore(otherCredential), legacy = FakeCredentialStore(oldCredential)
        TestRun.check(migrate(current: current, legacy: legacy) == .conflict, "unequal dual records conflict")
        TestRun.check(current.payload != nil && legacy.payload != nil && legacy.deletes == 0, "conflict preserves both records")
    }
    do {
        let current = FakeCredentialStore(oldCredential), legacy = FakeCredentialStore(oldCredential)
        TestRun.check(migrate(current: current, legacy: legacy) == .enrolled, "equal dual records resume and finish")
        TestRun.check(current.adds == 0 && current.payload != nil && legacy.payload == nil && legacy.deletes == 1, "equal resume skips add and removes verified legacy")
    }
    do {
        let current = FakeCredentialStore(), legacy = FakeCredentialStore(oldCredential)
        TestRun.check(migrate(current: current, legacy: legacy, verify: .authorizationIncomplete) == .authorizationIncomplete, "fresh child denial is preserved")
        TestRun.check(current.payload != nil && legacy.payload != nil && legacy.deletes == 0, "fresh child failure preserves legacy")
    }
    do {
        let current = FakeCredentialStore(), legacy = FakeCredentialStore(oldCredential)
        legacy.deleteOutcome = .denied
        TestRun.check(migrate(current: current, legacy: legacy) == .cleanupPending, "delete failure reports cleanup pending")
        TestRun.check(current.payload != nil && legacy.payload != nil, "cleanup failure preserves both records")
    }
    let legacyReadFailures: [(label: String, outcomes: [KeychainOutcome], expected: AccessorStatus, reads: Int)] = [
        ("refused interactive authorization", [.denied, .denied], .interactionRequired, 2),
        ("locked item", [.locked], .vaultLocked, 1),
        ("invalid payload", [.success(Data("not-json".utf8))], .invalidPayload, 1),
    ]
    for failure in legacyReadFailures {
        let current = FakeCredentialStore(), legacy = FakeCredentialStore(oldCredential)
        legacy.readOutcomes = failure.outcomes
        TestRun.check(migrate(current: current, legacy: legacy) == failure.expected, "legacy \(failure.label) is classified")
        TestRun.check(legacy.reads == failure.reads && current.adds == 0 && legacy.deletes == 0, "legacy \(failure.label) does not mutate")
    }
}

func testOperationPreflight() {
    let layout = Scratch.profileLayout()
    let declared = Operations.Context(deviceRoot: layout.deviceRoot, workerSources: alaskaOnly)
    let noPrompt: (String, String) -> Credential? = { _, _ in TestRun.check(false, "prompt must not run"); return nil }
    for (label, status) in [("recover", Operations.recover(source: "delta", profile: "fixture", context: declared)),
                            ("migrate", Operations.migrate(source: "delta", profile: "fixture", context: declared)),
                            ("status", Operations.status(source: "united", profile: "fixture", verifyAccess: false, context: declared)),
                            ("enroll", Operations.enroll(source: "delta", profile: "fixture", context: declared, prompt: noPrompt))] {
        TestRun.check(status == .unsupported, "\(label): undeclared source unsupported before anything else")
    }
    for (label, status) in [("recover", Operations.recover(source: "Bad", profile: "fixture", context: declared)),
                            ("migrate", Operations.migrate(source: "alaska", profile: "Bad Name", context: declared)),
                            ("recover profile", Operations.recover(source: "alaska", profile: "https://x", context: declared))] {
        TestRun.check(status == .invalidInput, "\(label): malformed names are invalid input")
    }
    TestRun.check(Operations.recover(source: "--url", profile: "https://x", context: declared) == .unsupported, "option-looking source is merely unsupported")
    TestRun.check(Operations.recover(source: "alaska", profile: "missing", context: declared) == .invalidInput, "missing profile")
    TestRun.check(Operations.migrate(source: "alaska", profile: "missing", context: declared) == .invalidInput, "migrate requires profile")
    TestRun.check(Operations.status(source: "alaska", profile: "missing", verifyAccess: true, context: declared) == .invalidInput, "status requires profile")
    TestRun.check(Operations.enroll(source: "alaska", profile: "missing", context: declared, prompt: noPrompt) == .invalidInput, "enroll requires profile")
    var notes: [String] = []
    var unbundled = declared
    unbundled.note = { notes.append($0) }
    TestRun.check(Operations.enroll(source: "alaska", profile: "fixture", context: unbundled, prompt: noPrompt) == .accessorInvalid, "enroll refuses an unbundled helper before prompting")
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: unbundled) == .accessorInvalid, "recover refuses an unbundled helper before Keychain")
    TestRun.check(Operations.migrate(source: "alaska", profile: "fixture", context: unbundled) == .accessorInvalid, "migrate refuses an unbundled helper before Keychain")
    TestRun.check(!notes.isEmpty && notes.allSatisfy { !$0.contains("fixture-pass") }, "notes explain without values")

    guard let pair = syntheticPair(name: "Busy"), pair.signBoth() else { TestRun.skip("codesign unavailable; bundle preflight not run"); return }
    var context = pair.context(deviceRoot: layout.deviceRoot, note: { notes.append($0) })
    // Membership comes from the sibling worker's declaration, not from native code.
    TestRun.check(Operations.recover(source: "united", profile: "fixture", context: context) == .unsupported, "sibling worker declaration decides membership")
    pair.writeWorkerPlist(workerPlist(sources: ["alaska", "united"]))
    _ = pair.signWorker()
    let united = Scratch.profileLayout(source: "united", profile: "fixture")
    var unitedContext = pair.context(deviceRoot: united.deviceRoot)
    unitedContext.testCredentialOverride = fixtureCredential
    guard let unitedHeld = try? ProfileLock.acquire(united) else { TestRun.check(false, "hold united lock"); return }
    TestRun.check(Operations.recover(source: "united", profile: "fixture", context: unitedContext) == .profileBusy, "newly declared source reaches the lock without a native change")
    unitedHeld.release()
    pair.writeWorkerPlist(workerPlist(minimum: 1, maximum: 1))
    _ = pair.signWorker()
    notes.removeAll()
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: context) == .accessorInvalid, "incompatible worker protocol refused at runtime")
    TestRun.check(notes.contains { $0.contains("protocol") }, "protocol mismatch reported on stderr note")
    pair.writeWorkerPlist(workerPlist())
    _ = pair.signWorker()

    guard let held = try? ProfileLock.acquire(layout) else { TestRun.check(false, "hold lock"); return }
    context.note = nil
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: context) == .profileBusy, "busy profile reported before credential read")
    TestRun.check(Operations.migrate(source: "alaska", profile: "fixture", context: context) == .profileBusy, "migrate takes the lock before its interactive read")
    TestRun.check(Operations.enroll(source: "alaska", profile: "fixture", context: context, prompt: noPrompt) == .profileBusy, "busy profile blocks enrollment before prompting")
    TestRun.check(Operations.status(source: "alaska", profile: "fixture", verifyAccess: true, context: context) == .profileBusy, "verify-access takes the profile lock before reading")
    held.release()
    _ = pair.signWorker(identifier: "com.example.other")
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: context) == .accessorInvalid, "wrong worker identifier refused before the lock")
    TestRun.check(Operations.migrate(source: "alaska", profile: "fixture", context: context) == .accessorInvalid, "migrate refuses an invalid worker")
}

func testOperationEnrollmentVerification() {
    let layout = Scratch.profileLayout(profile: "enroll")
    guard let pair = syntheticPair(name: "Enroll"), pair.signBoth() else {
        TestRun.skip("codesign unavailable; enrollment verification tests not run"); return
    }
    let current = FakeCredentialStore(), legacy = FakeCredentialStore()
    var promptCount = 0, verifyCount = 0
    var context = pair.context(deviceRoot: layout.deviceRoot)
    context.migrationStore = { _, _, isLegacy in isLegacy ? legacy : current }
    context.freshVerify = { _, _ in
        verifyCount += 1
        do { let held = try ProfileLock.acquire(layout); held.release() }
        catch { TestRun.check(false, "fresh enrollment verifier receives the released lock") }
        return .enrolled
    }
    let result = Operations.enroll(source: "alaska", profile: "enroll", context: context) { _, _ in
        promptCount += 1
        return Credential(username: "fixture-user", password: "fixture-pass")
    }
    TestRun.check(result == .enrolled, "enrollment reports only fresh prompt-free verification")
    TestRun.check(promptCount == 1 && current.stores == 1 && verifyCount == 1, "enrollment prompts, stores and verifies once")
    TestRun.check(current.payload.flatMap { try? Credential.decode($0, source: "alaska") } == Credential(username: "fixture-user", password: "fixture-pass"), "enrollment stores the exact validated shape")

    context.freshVerify = { _, _ in .accessDenied }
    TestRun.check(Operations.enroll(source: "alaska", profile: "enroll", context: context) { _, _ in Credential(username: "u", password: "p") } == .authorizationIncomplete,
                  "fresh enrollment denial becomes authorization-incomplete")
    context.freshVerify = nil
    promptCount = 0
    TestRun.check(Operations.enroll(source: "alaska", profile: "enroll", context: context) { _, _ in promptCount += 1; return nil } == .accessorInvalid,
                  "enrollment requires a fresh verifier before prompting")
    TestRun.check(promptCount == 0, "missing verifier never opens the enrollment form")
}

/// End-to-end recovery through Operations with the sibling worker bundle's own
/// "node" (a sealed copy of /bin/sh) running the sealed entry.js as a shell
/// script, and a test credential override so no Keychain access happens.
func testOperationRecovery() {
    let layout = Scratch.profileLayout(profile: "recover")
    let marker = layout.deviceRoot + "/worker-started"
    // The cwd must be the sealed worker directory: entry.js is visible relatively.
    let entry = "echo $$ > \"\(marker).pid\"; touch \"\(marker)\"; read -r line; case \"$line\" in *fixture-user*) [ -f ./entry.js ] && echo verification-ready; sleep 1; echo authenticated ;; *) echo failed ;; esac\n"
    guard let pair = syntheticPair(name: "Recover", entry: entry), pair.signBoth() else {
        TestRun.skip("codesign unavailable; operation recovery not run"); return
    }
    var progress = 0
    var context = pair.context(deviceRoot: layout.deviceRoot)
    context.onProgress = { progress += 1 }
    context.testCredentialOverride = fixtureCredential
    TestRun.check(Operations.recover(source: "alaska", profile: "recover", context: context) == .authenticated, "recovery through the sealed worker bundle")
    TestRun.check(progress == 1, "progress forwarded exactly once through Operations")
    TestRun.check(FileManager.default.fileExists(atPath: marker), "worker ran from the sealed entry")
    if let held = try? ProfileLock.acquire(layout) { held.release(); TestRun.check(true, "lock released after recovery") } else { TestRun.check(false, "lock released after recovery") }

    // A worker replaced by an unsealed edit never runs.
    pair.writeEntry("echo authenticated\n")
    TestRun.check(Operations.recover(source: "alaska", profile: "recover", context: context) == .accessorInvalid, "edited worker refused until re-sealed")

    // Cancellation keeps the lock until the worker is gone.
    try? FileManager.default.removeItem(atPath: marker)
    try? FileManager.default.removeItem(atPath: marker + ".pid")
    pair.writeEntry("trap '' TERM; echo $$ > \"\(marker).pid\"; touch \"\(marker)\"; sleep 30\n")
    guard pair.signWorker() else { TestRun.skip("codesign unavailable; cancellation lifetime not run"); return }
    WorkerRunner.resetCancellation()
    context.onProgress = nil
    var result: AccessorStatus?
    let finished = DispatchSemaphore(value: 0)
    Thread {
        result = Operations.recover(source: "alaska", profile: "recover", context: context)
        finished.signal()
    }.start()
    let deadline = Date().addingTimeInterval(5)
    while !FileManager.default.fileExists(atPath: marker), Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
    TestRun.check(FileManager.default.fileExists(atPath: marker), "stubborn worker started")
    TestRun.expectFailure(.profileBusy, "lock held while the worker runs") { _ = try ProfileLock.acquire(layout) }
    TestRun.check(WorkerRunner.requestCancel(), "cancel reaches the active recovery")
    TestRun.check(finished.wait(timeout: .now() + 10) == .success, "cancelled recovery returns")
    TestRun.check(result == .cancelled, "recovery reports cancelled")
    if let text = FileManager.default.contents(atPath: marker + ".pid").flatMap({ String(data: $0, encoding: .utf8) }),
       let pid = Int32(text.trimmingCharacters(in: .whitespacesAndNewlines)) {
        TestRun.check(kill(pid, 0) != 0, "worker is dead before the lock is released")
    } else { TestRun.check(false, "stubborn worker pid recorded") }
    if let held = try? ProfileLock.acquire(layout) { held.release(); TestRun.check(true, "lock released after cancellation") } else { TestRun.check(false, "lock released after cancellation") }
    WorkerRunner.resetCancellation()
}

/// LW-2 (A1 T24 below the harness): a recovery whose worker has reported the
/// verification prompt and then waits is cancelled the way the accessor's entry
/// does on a termination signal. The profile lock stays held through the human
/// wait and the termination grace, and is free only once the worker is dead.
func testOperationRecoveryCancelAfterProgress() {
    let variants: [(label: String, body: String)] = [
        // Ignores SIGTERM: only SIGKILL after the grace period ends it.
        ("stubborn", "trap '' TERM; exec sleep 30"),
        // Ends on SIGTERM after reporting its own failure, as the node worker does.
        ("cooperative", "sleep 30 & s=$!; trap 'kill $s; echo failed; exit 1' TERM; wait $s"),
    ]
    for variant in variants {
        let layout = Scratch.profileLayout(profile: "cancel-" + variant.label)
        let marker = layout.deviceRoot + "/worker-waiting"
        let entry = "echo $$ > \"\(marker).pid\"; read -r line; case \"$line\" in *fixture-user*) ;; *) echo failed; exit 1 ;; esac; "
            + "echo verification-ready; touch \"\(marker)\"; " + variant.body + "\n"
        guard let pair = syntheticPair(name: "Cancel" + variant.label, entry: entry), pair.signBoth() else {
            TestRun.check(false, "\(variant.label): codesign available for the synthetic worker"); continue
        }
        let label = "LW-2 \(variant.label)"
        var context = pair.context(deviceRoot: layout.deviceRoot)
        context.workerTimeout = 1
        context.workerGrace = 1
        context.testCredentialOverride = fixtureCredential
        let progressed = DispatchSemaphore(value: 0)
        var progressCalls = 0
        context.onProgress = { progressCalls += 1; progressed.signal() }

        WorkerRunner.resetCancellation()
        var result: AccessorStatus?
        var returnedAt: Date?
        let finished = DispatchSemaphore(value: 0)
        Thread {
            result = Operations.recover(source: "alaska", profile: layout.profile, context: context)
            returnedAt = Date()
            finished.signal()
        }.start()

        TestRun.check(progressed.wait(timeout: .now() + 5) == .success, "\(label): worker reported the verification prompt")
        TestRun.check(Scratch.waitForPath(marker), "\(label): worker is waiting after the prompt")
        guard let pid = Scratch.pid(at: marker + ".pid") else {
            TestRun.check(false, "\(label): worker pid recorded")
            _ = WorkerRunner.requestCancel(); _ = finished.wait(timeout: .now() + 10); WorkerRunner.resetCancellation(); continue
        }
        // Wait past the pre-prompt deadline: the human step is not cut off.
        Thread.sleep(forTimeInterval: 1.5)
        TestRun.check(finished.wait(timeout: .now()) == .timedOut, "\(label): recovery still waiting past the pre-prompt deadline")
        TestRun.check(kill(pid, 0) == 0, "\(label): worker alive while waiting")
        TestRun.check(Scratch.lockBusy(layout), "\(label): profile lock cannot be acquired while the worker waits")

        let cancelledAt = Date()
        TestRun.check(WorkerRunner.requestCancel(), "\(label): cancel reaches the active recovery")
        if variant.label == "stubborn" {
            Thread.sleep(forTimeInterval: 0.3)
            TestRun.check(kill(pid, 0) == 0, "\(label): worker still alive inside the termination grace")
            TestRun.check(finished.wait(timeout: .now()) == .timedOut, "\(label): recover has not returned while the worker lives")
            TestRun.check(Scratch.lockBusy(layout), "\(label): profile lock still held while the worker lives")
        }
        TestRun.check(finished.wait(timeout: .now() + 10) == .success, "\(label): cancelled recovery returns")
        TestRun.check(result == .cancelled, "\(label): recovery reports cancelled")
        TestRun.check(kill(pid, 0) != 0, "\(label): worker is dead when recover returns")
        if variant.label == "stubborn", let returnedAt {
            TestRun.check(returnedAt.timeIntervalSince(cancelledAt) >= 1, "\(label): recover returned only after the grace and SIGKILL")
        }
        TestRun.check(!Scratch.lockBusy(layout), "\(label): profile lock can be acquired after recover returns")
        TestRun.check(progressCalls == 1, "\(label): prompt forwarded exactly once")
        WorkerRunner.resetCancellation()
    }
}

func testRoutedOperationRecovery() {
    let layout = Scratch.profileLayout(source: "delta", profile: "routed")
    // A synthetic sealed worker checks the actual argument vector. No real
    // credential, website or browser is involved.
    let entry = "read -r line; if [ \"$#\" = 6 ] && [ \"$1\" = delta ] && [ \"$2\" = routed ] && [ \"$3\" = --browser ] && [ \"$4\" = firefox ] && [ \"$5\" = --human-policy ] && [ \"$6\" = after-password ]; then echo authenticated; else echo failed; fi\n"
    guard let pair = syntheticPair(name: "Routed", entry: entry) else { TestRun.check(false, "synthetic routed pair"); return }
    pair.writeWorkerPlist(workerPlist(sources: ["delta"]))
    guard pair.signBoth() else { TestRun.skip("codesign unavailable; routed recovery not run"); return }
    var context = pair.context(deviceRoot: layout.deviceRoot)
    context.testCredentialOverride = fixtureCredential
    let route = RecoveryRoute(browser: "firefox", humanPolicy: "after-password")
    TestRun.check(Operations.recover(source: "delta", profile: "routed", route: route, context: context) == .authenticated, "explicit route reaches sealed worker intact")
    TestRun.check(Operations.recover(source: "alaska", profile: "routed", route: route, context: context) == .invalidInput, "direct illegal route rejected before bundle or Keychain")
}

/// One shared hotels connection for the target's profile name, as the harness
/// writes it: `hotels/PROFILE/.harness-profile.json`, then `.hotel-browser-bridge/`
/// with neutral `hotel.json` and a v2 `connection.json`.
struct BridgeFixture {
    let layout: ProfileLayout
    let directory: String
    let extensionID: String
    var settingsFile: String { directory + "/hotel.json" }
    var connectionFile: String { directory + "/connection.json" }
    var settings: String { "{\"version\":2,\"source\":\"hotels\",\"profile\":\"\(layout.profile)\"}" }
    var connection: String {
        "{\"version\":2,\"token\":\"\(String(repeating: "d", count: 64))\",\"port\":12345,\"publicKey\":\"public\",\"extensionId\":\"\(extensionID)\",\"extensionDirectory\":\"extension\"}"
    }

    @discardableResult
    static func create(target: ProfileLayout, extensionID: String = String(repeating: "a", count: 32)) -> BridgeFixture {
        let layout = ProfileLayout(deviceRoot: target.deviceRoot, source: "hotels", profile: target.profile)
        try? FileManager.default.createDirectory(atPath: layout.profileDirectory, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        Scratch.write(layout.bindingFile, "{\"version\":1,\"source\":\"hotels\",\"profile\":\"\(layout.profile)\"}")
        let fixture = BridgeFixture(layout: layout, directory: layout.profileDirectory + "/.hotel-browser-bridge", extensionID: extensionID)
        try? FileManager.default.createDirectory(atPath: fixture.directory, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        Scratch.write(fixture.settingsFile, fixture.settings)
        Scratch.write(fixture.connectionFile, fixture.connection)
        return fixture
    }
}

func replaceFile(_ file: String, _ contents: String) {
    try? FileManager.default.removeItem(atPath: file)
    Scratch.write(file, contents)
}

func testHotelBridgeValidation() {
    let target = Scratch.profileLayout(source: "ihg", profile: "personal")
    TestRun.expectFailure(.invalidInput, "a missing shared hotels profile is refused") { _ = try HotelBridge.layout(target: target) }
    let bridge = BridgeFixture.create(target: target)
    do {
        let layout = try HotelBridge.layout(target: target)
        TestRun.check(layout == bridge.layout, "every hotel source resolves the same-name hotels profile")
        TestRun.check(try HotelBridge.validate(layout) == bridge.extensionID, "a valid neutral connection returns its extension")
    } catch { TestRun.check(false, "valid neutral connection") }
    TestRun.expectFailure(.invalidInput, "a provider layout is never a bridge") { _ = try HotelBridge.validate(target) }

    // The hotels profile metadata must name the neutral namespace.
    replaceFile(bridge.layout.bindingFile, "{\"version\":1,\"source\":\"hilton\",\"profile\":\"personal\"}")
    TestRun.expectFailure(.invalidInput, "hotels profile metadata naming a provider is refused") { _ = try HotelBridge.layout(target: target) }
    replaceFile(bridge.layout.bindingFile, "{\"version\":1,\"source\":\"hotels\",\"profile\":\"personal\"}")

    let validate: () throws -> Void = { _ = try HotelBridge.validate(try HotelBridge.layout(target: target)) }
    for (label, file, contents) in [
        ("settings for another profile", bridge.settingsFile, bridge.settings.replacingOccurrences(of: "personal", with: "other")),
        ("provider settings", bridge.settingsFile, "{\"version\":2,\"source\":\"hilton\",\"profile\":\"personal\"}"),
        ("legacy browser-directory settings", bridge.settingsFile, "{\"version\":1,\"source\":\"hilton\",\"profile\":\"personal\",\"browserSubdir\":\"browser\"}"),
        ("settings with an extra key", bridge.settingsFile, "{\"version\":2,\"source\":\"hotels\",\"profile\":\"personal\",\"extra\":true}"),
        ("settings with another version", bridge.settingsFile, bridge.settings.replacingOccurrences(of: "\"version\":2", with: "\"version\":3")),
        ("malformed settings", bridge.settingsFile, "{not json"),
        ("oversized settings", bridge.settingsFile, bridge.settings + String(repeating: " ", count: 4096)),
        ("connection with malformed extension", bridge.connectionFile, bridge.connection.replacingOccurrences(of: bridge.extensionID, with: "not-an-extension")),
        ("connection with old version", bridge.connectionFile, bridge.connection.replacingOccurrences(of: "\"version\":2", with: "\"version\":1")),
        ("connection with malformed token", bridge.connectionFile, bridge.connection.replacingOccurrences(of: String(repeating: "d", count: 64), with: "short")),
        ("connection with a privileged port", bridge.connectionFile, bridge.connection.replacingOccurrences(of: "12345", with: "80")),
        ("connection with a boolean port", bridge.connectionFile, bridge.connection.replacingOccurrences(of: "12345", with: "true")),
        ("connection with an extra key", bridge.connectionFile, bridge.connection.replacingOccurrences(of: "\"version\":2,", with: "\"version\":2,\"extra\":1,")),
        ("oversized connection", bridge.connectionFile, bridge.connection + String(repeating: " ", count: 32768))
    ] {
        replaceFile(file, contents)
        TestRun.expectFailure(.invalidInput, "shared connection rejects \(label)") { try validate() }
        replaceFile(file, file == bridge.settingsFile ? bridge.settings : bridge.connection)
    }
    for file in [bridge.settingsFile, bridge.connectionFile] {
        let name = (file as NSString).lastPathComponent
        chmod(file, 0o644)
        TestRun.expectFailure(.invalidInput, "shared connection rejects a group/world-readable \(name)") { try validate() }
        chmod(file, 0o600)
        try? FileManager.default.removeItem(atPath: file)
        TestRun.expectFailure(.invalidInput, "shared connection rejects a missing \(name)") { try validate() }
        let elsewhere = target.deviceRoot + "/elsewhere-" + name
        Scratch.write(elsewhere, file == bridge.settingsFile ? bridge.settings : bridge.connection)
        try? FileManager.default.createSymbolicLink(atPath: file, withDestinationPath: elsewhere)
        TestRun.expectFailure(.invalidInput, "shared connection rejects a symlinked \(name)") { try validate() }
        replaceFile(file, file == bridge.settingsFile ? bridge.settings : bridge.connection)
    }
    // A symlinked bridge directory is never followed.
    let moved = target.deviceRoot + "/bridge-elsewhere"
    try? FileManager.default.moveItem(atPath: bridge.directory, toPath: moved)
    try? FileManager.default.createSymbolicLink(atPath: bridge.directory, withDestinationPath: moved)
    TestRun.expectFailure(.invalidInput, "shared connection rejects a symlinked bridge directory") { try validate() }
    try? FileManager.default.removeItem(atPath: bridge.directory)
    try? FileManager.default.moveItem(atPath: moved, toPath: bridge.directory)
    do { try validate(); TestRun.check(true, "shared connection restored") } catch { TestRun.check(false, "shared connection restored") }
}

func testHyattAccountAndLock() {
    let target = Scratch.profileLayout(source: "hyatt", profile: "personal")
    let bridge = BridgeFixture.create(target: target)
    let extensionID = bridge.extensionID
    let account = "{\"version\":1,\"source\":\"hyatt\",\"profile\":\"personal\",\"transport\":{\"source\":\"hotels\",\"profile\":\"personal\",\"extensionId\":\"\(extensionID)\"},\"salt\":\"\(String(repeating: "b", count: 64))\",\"identityDigest\":\"\(String(repeating: "c", count: 64))\",\"establishedAt\":1}"
    let bindingFile = target.profileDirectory + "/.hyatt-account-binding.json"
    Scratch.write(bindingFile, account)
    let validateBound: () throws -> Void = {
        let layout = try HotelBridge.layout(target: target)
        try HyattAccount.validateBinding(target: target, bridge: layout, extensionID: try HotelBridge.validate(layout))
    }
    let validateBootstrap: () throws -> Void = {
        _ = try HotelBridge.validate(try HotelBridge.layout(target: target))
        try HyattAccount.validateBootstrapState(target: target)
    }
    do { try validateBound(); TestRun.check(true, "Hyatt binding matches the shared connection and current extension") }
    catch { TestRun.check(false, "valid Hyatt binding continuity") }
    TestRun.expectFailure(.invalidInput, "Hyatt bootstrap refuses a valid existing binding") { try validateBootstrap() }

    // Present but contradictory or unsafe bindings are refused in both modes.
    let elsewhere = target.deviceRoot + "/hyatt-elsewhere"
    Scratch.write(elsewhere, account)
    let unsafeBindings: [(String, () -> Void)] = [
        ("extension mismatch", { replaceFile(bindingFile, account.replacingOccurrences(of: extensionID, with: String(repeating: "e", count: 32))) }),
        ("other connection profile", { replaceFile(bindingFile, account.replacingOccurrences(of: "\"source\":\"hotels\",\"profile\":\"personal\"", with: "\"source\":\"hotels\",\"profile\":\"other\"")) }),
        ("old Hilton transport", { replaceFile(bindingFile, account.replacingOccurrences(of: "\"source\":\"hotels\"", with: "\"source\":\"hilton\"")) }),
        ("malformed JSON", { replaceFile(bindingFile, "{not json") }),
        ("missing field", { replaceFile(bindingFile, account.replacingOccurrences(of: ",\"establishedAt\":1", with: "")) }),
        ("wrong mode", { replaceFile(bindingFile, account); chmod(bindingFile, 0o644) }),
        ("symlink to valid binding", { try? FileManager.default.removeItem(atPath: bindingFile); try? FileManager.default.createSymbolicLink(atPath: bindingFile, withDestinationPath: elsewhere) }),
        ("dangling symlink", { try? FileManager.default.removeItem(atPath: bindingFile); try? FileManager.default.createSymbolicLink(atPath: bindingFile, withDestinationPath: target.deviceRoot + "/hyatt-missing") }),
        ("directory", { try? FileManager.default.removeItem(atPath: bindingFile); try? FileManager.default.createDirectory(atPath: bindingFile, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]) })
    ]
    for (label, install) in unsafeBindings {
        install()
        TestRun.expectFailure(.invalidInput, "Hyatt bound binding \(label) refused before Keychain") { try validateBound() }
        TestRun.expectFailure(.invalidInput, "Hyatt bootstrap binding \(label) refused before Keychain") { try validateBootstrap() }
    }
    try? FileManager.default.removeItem(atPath: bindingFile)
    do { try validateBootstrap(); TestRun.check(true, "Hyatt explicit bootstrap accepts a truly absent binding") }
    catch { TestRun.check(false, "valid Hyatt explicit bootstrap state") }
    TestRun.expectFailure(.invalidInput, "Hyatt bound mode never treats a missing binding as bootstrap") { try validateBound() }

    // The shared connection must be valid in both modes.
    for bound in [false, true] {
        if bound { replaceFile(bindingFile, account) } else { try? FileManager.default.removeItem(atPath: bindingFile) }
        let state = bound ? "bound" : "bootstrap"
        let validate = bound ? validateBound : validateBootstrap
        try? FileManager.default.removeItem(atPath: bridge.settingsFile)
        TestRun.expectFailure(.invalidInput, "Hyatt \(state) state rejects missing shared settings") { try validate() }
        replaceFile(bridge.settingsFile, bridge.settings)
        replaceFile(bridge.connectionFile, bridge.connection.replacingOccurrences(of: "\"version\":2", with: "\"version\":1"))
        TestRun.expectFailure(.invalidInput, "Hyatt \(state) state rejects an invalid shared connection") { try validate() }
        replaceFile(bridge.connectionFile, bridge.connection)
        do { try validate(); TestRun.check(true, "Hyatt \(state) state restored") }
        catch { TestRun.check(false, "Hyatt \(state) state restored") }
    }

    let marker = target.deviceRoot + "/hyatt-worker-started"
    let argumentsFile = target.deviceRoot + "/hyatt-worker-arguments"
    // The synthetic worker records exactly the arguments the accessor passed.
    let entry = "printf '%s\\n' \"$@\" > \"\(argumentsFile)\"; touch \"\(marker)\"; read -r line; sleep 1; echo authenticated\n"
    guard let pair = syntheticPair(name: "HyattAccount", entry: entry) else { TestRun.check(false, "synthetic Hyatt pair"); return }
    pair.writeWorkerPlist(workerPlist(sources: ["hyatt"]))
    let workerManifest = pair.worker.workerDirectory + "/manifest.json"
    Scratch.write(workerManifest, "{\"hotelHyattRecovery\":\"\(WorkerBundle.hyattBootstrapRecovery)\"}")
    guard pair.signBoth() else { TestRun.skip("codesign unavailable; Hyatt recovery not run"); return }
    var context = pair.context(deviceRoot: target.deviceRoot)
    context.testCredentialOverride = Credential(username: "fixture-user", lastName: "Fixture", password: "fixture-pass")
    let boundArguments = "hyatt\npersonal\n", bootstrapArguments = "hyatt\npersonal\n--hyatt-account\nbootstrap\n"
    let recoverUnderLocks: (Bool) -> Void = { bootstrap in
        let state = bootstrap ? "bootstrap" : "bound"
        try? FileManager.default.removeItem(atPath: marker)
        try? FileManager.default.removeItem(atPath: argumentsFile)
        var result: AccessorStatus?
        let finished = DispatchSemaphore(value: 0)
        Thread {
            result = Operations.recover(source: "hyatt", profile: "personal", hyattBootstrap: bootstrap, context: context)
            finished.signal()
        }.start()
        let deadline = Date().addingTimeInterval(5)
        while !FileManager.default.fileExists(atPath: marker), Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
        TestRun.check(FileManager.default.fileExists(atPath: marker), "Hyatt \(state) worker starts under both locks")
        TestRun.expectFailure(.profileBusy, "Hyatt \(state) target lock held while worker runs") { _ = try ProfileLock.acquire(target) }
        TestRun.expectFailure(.profileBusy, "Hyatt \(state) shared hotels lock held while worker runs") { _ = try ProfileLock.acquire(bridge.layout) }
        TestRun.check(finished.wait(timeout: .now() + 5) == .success, "Hyatt \(state) recovery finishes")
        TestRun.check(result == .authenticated, "Hyatt \(state) recovery holds the target and shared hotels locks")
        let received = (try? String(contentsOfFile: argumentsFile, encoding: .utf8)) ?? ""
        TestRun.check(received == (bootstrap ? bootstrapArguments : boundArguments), "Hyatt \(state) mode reaches the worker exactly")
    }
    let refusedBeforeWorker: (String, Bool, AccessorStatus) -> Void = { label, bootstrap, expected in
        try? FileManager.default.removeItem(atPath: marker)
        TestRun.check(Operations.recover(source: "hyatt", profile: "personal", hyattBootstrap: bootstrap, context: context) == expected,
                      "Hyatt \(label) refused before worker launch")
        TestRun.check(!FileManager.default.fileExists(atPath: marker), "Hyatt \(label) never starts worker")
    }
    let busyLocks: (Bool) -> Void = { bootstrap in
        let state = bootstrap ? "bootstrap" : "bound"
        for (label, layout) in [("shared hotels", bridge.layout), ("target", target)] {
            if let held = try? ProfileLock.acquire(layout) {
                TestRun.check(Operations.recover(source: "hyatt", profile: "personal", hyattBootstrap: bootstrap, context: context) == .profileBusy,
                              "busy Hyatt \(label) lock is refused before \(state) credential recovery")
                held.release()
            } else { TestRun.check(false, "hold Hyatt \(label) lock") }
        }
    }

    // Bound (no mode) recovery keeps its exact behavior.
    replaceFile(bindingFile, account)
    busyLocks(false)
    recoverUnderLocks(false)

    // No mode never bootstraps: a missing binding is refused before credentials.
    try? FileManager.default.removeItem(atPath: bindingFile)
    refusedBeforeWorker("no-mode recovery with missing binding", false, .invalidInput)

    // Explicit bootstrap reaches the worker under both locks with its mode.
    busyLocks(true)
    recoverUnderLocks(true)
    TestRun.check(FileChecks.isAbsent(bindingFile), "Hyatt accessor never fabricates an account binding")

    // Explicit bootstrap refuses any existing binding entry or invalid connection.
    replaceFile(bindingFile, account)
    refusedBeforeWorker("bootstrap with existing valid binding", true, .invalidInput)
    replaceFile(bindingFile, "{not json")
    refusedBeforeWorker("bootstrap with corrupt binding", true, .invalidInput)
    try? FileManager.default.removeItem(atPath: bindingFile)
    try? FileManager.default.createSymbolicLink(atPath: bindingFile, withDestinationPath: target.deviceRoot + "/hyatt-missing")
    refusedBeforeWorker("bootstrap with dangling binding symlink", true, .invalidInput)
    refusedBeforeWorker("bound recovery with dangling binding symlink", false, .invalidInput)
    try? FileManager.default.removeItem(atPath: bindingFile)
    replaceFile(bridge.connectionFile, bridge.connection.replacingOccurrences(of: "\"version\":2", with: "\"version\":1"))
    refusedBeforeWorker("bootstrap with invalid shared connection", true, .invalidInput)
    replaceFile(bridge.connectionFile, bridge.connection)

    // Direct callers cannot attach the Hyatt mode to another source or route.
    TestRun.check(Operations.recover(source: "marriott", profile: "personal", hyattBootstrap: true, context: context) == .invalidInput,
                  "bootstrap mode rejected for another source")
    TestRun.check(Operations.recover(source: "hyatt", profile: "personal", route: RecoveryRoute(browser: "chrome", humanPolicy: "allow"),
                                     hyattBootstrap: true, context: context) == .invalidInput,
                  "bootstrap mode rejected with a flight route")

    // A worker without the v3 capability never receives bootstrap credentials;
    // bound recovery remains compatible with it.
    for (label, contents) in [("v2 worker", "{\"hotelHyattRecovery\":\"ordinary-extension-v2\"}"), ("worker without manifest", nil)] as [(String, String?)] {
        try? FileManager.default.removeItem(atPath: workerManifest)
        if let contents { Scratch.write(workerManifest, contents) }
        guard pair.signWorker() else { TestRun.check(false, "re-sign Hyatt \(label)"); return }
        refusedBeforeWorker("bootstrap with \(label)", true, .accessorInvalid)
        replaceFile(bindingFile, account)
        recoverUnderLocks(false)
        try? FileManager.default.removeItem(atPath: bindingFile)
    }
    replaceFile(bindingFile, account)
}

/// Hilton, IHG and Marriott recover alike: the target lock, then the shared
/// same-name hotels lock, both held for the worker's lifetime. Obsolete route and
/// account files in the target profile are neither required nor read.
func testHotelRecoveryLocks(source: String) {
    let label = source.uppercased()
    let target = Scratch.profileLayout(source: source, profile: "personal")
    let bridge = BridgeFixture.create(target: target)
    let elsewhere = target.deviceRoot + "/obsolete-elsewhere"
    Scratch.write(elsewhere, "{\"obsolete\":true}")
    for name in [".ihg-ordinary-route.json", ".marriott-public-route.json", ".ihg-ordinary-account.json", ".marriott-account-binding.json"] {
        try? FileManager.default.createSymbolicLink(atPath: target.profileDirectory + "/" + name, withDestinationPath: elsewhere)
    }
    let marker = target.deviceRoot + "/\(source)-worker-started"
    let entry = "touch \"" + marker + "\"; read -r line; sleep 1; echo authenticated\n"
    guard let pair = syntheticPair(name: "Hotel" + label, entry: entry) else { TestRun.check(false, "synthetic \(label) pair"); return }
    pair.writeWorkerPlist(workerPlist(sources: [source]))
    guard pair.signBoth() else { TestRun.skip("codesign unavailable; \(label) recovery not run"); return }
    var context = pair.context(deviceRoot: target.deviceRoot)
    context.testCredentialOverride = fixtureCredential
    guard let held = try? ProfileLock.acquire(bridge.layout) else { TestRun.check(false, "hold \(label) shared hotels lock"); return }
    TestRun.check(Operations.recover(source: source, profile: "personal", context: context) == .profileBusy,
                  "busy shared hotels lock is refused before \(label) credential recovery")
    held.release()
    TestRun.check(!FileManager.default.fileExists(atPath: marker), "\(label) worker never starts while the shared lock is busy")
    var result: AccessorStatus?; let finished = DispatchSemaphore(value: 0)
    Thread { result = Operations.recover(source: source, profile: "personal", context: context); finished.signal() }.start()
    let deadline = Date().addingTimeInterval(5)
    while !FileManager.default.fileExists(atPath: marker), Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
    TestRun.check(FileManager.default.fileExists(atPath: marker), "\(label) worker starts under both locks")
    TestRun.expectFailure(.profileBusy, "\(label) target lock held while worker runs") { _ = try ProfileLock.acquire(target) }
    TestRun.expectFailure(.profileBusy, "\(label) shared hotels lock held while worker runs") { _ = try ProfileLock.acquire(bridge.layout) }
    TestRun.check(finished.wait(timeout: .now() + 5) == .success, "\(label) recovery finishes")
    TestRun.check(result == .authenticated, "\(label) recovery holds the target and shared hotels locks")

    try? FileManager.default.removeItem(atPath: marker)
    replaceFile(bridge.settingsFile, bridge.settings.replacingOccurrences(of: "personal", with: "other"))
    TestRun.check(Operations.recover(source: source, profile: "personal", context: context) == .invalidInput,
                  "\(label) refuses an invalid shared connection before Keychain")
    TestRun.check(!FileManager.default.fileExists(atPath: marker), "\(label) never starts its worker with an invalid shared connection")
    replaceFile(bridge.settingsFile, bridge.settings)
}

/// The one real installation is moved by hand; the accessor never looks for, uses
/// or moves the old provider-owned layout. Simulated entirely in a scratch root.
func testOldLayoutIgnored() {
    let target = Scratch.profileLayout(source: "marriott", profile: "personal")
    let hilton = ProfileLayout(deviceRoot: target.deviceRoot, source: "hilton", profile: "personal")
    try? FileManager.default.createDirectory(atPath: hilton.profileDirectory, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
    Scratch.write(hilton.bindingFile, "{\"version\":1,\"source\":\"hilton\",\"profile\":\"personal\"}")
    let old = hilton.profileDirectory + "/.hotel-browser-bridge"
    let extensionID = String(repeating: "a", count: 32)
    let connection = "{\"version\":2,\"token\":\"\(String(repeating: "d", count: 64))\",\"port\":12345,\"publicKey\":\"public\",\"extensionId\":\"\(extensionID)\",\"extensionDirectory\":\"extension\"}"
    Scratch.write(old + "/connection.json", connection)
    Scratch.write(old + "/hotel.json", "{\"version\":2,\"source\":\"hilton\",\"profile\":\"personal\"}")
    Scratch.write(target.profileDirectory + "/.marriott-public-route.json", "{\"version\":1,\"source\":\"marriott\",\"profile\":\"personal\",\"transport\":{\"source\":\"hilton\",\"profile\":\"personal\"}}")
    let marker = target.deviceRoot + "/old-layout-worker-started"
    guard let pair = syntheticPair(name: "OldLayout", entry: "touch \"" + marker + "\"; read -r line; echo authenticated\n") else {
        TestRun.check(false, "synthetic old-layout pair"); return
    }
    pair.writeWorkerPlist(workerPlist(sources: ["marriott", "hilton"]))
    guard pair.signBoth() else { TestRun.skip("codesign unavailable; old-layout recovery not run"); return }
    var context = pair.context(deviceRoot: target.deviceRoot)
    context.testCredentialOverride = fixtureCredential
    let neutral = target.deviceRoot + "/hotels/personal"
    for source in ["marriott", "hilton"] {
        TestRun.check(Operations.recover(source: source, profile: "personal", context: context) == .invalidInput,
                      "\(source) refuses before Keychain while only the old provider-owned layout exists")
    }
    TestRun.check(!FileManager.default.fileExists(atPath: marker), "the old layout never reaches a worker")
    TestRun.check(FileChecks.isAbsent(neutral), "the accessor never creates or moves into the neutral layout")
    TestRun.check(FileManager.default.fileExists(atPath: old + "/connection.json"), "the old installation is left untouched")

    // Manual relocation, as the coordinator does it after merge, followed by the
    // harness setup's neutral metadata. Only then does recovery proceed.
    try? FileManager.default.createDirectory(atPath: neutral, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    try? FileManager.default.moveItem(atPath: old, toPath: neutral + "/.hotel-browser-bridge")
    TestRun.check(Operations.recover(source: "marriott", profile: "personal", context: context) == .invalidInput,
                  "a moved bridge without neutral metadata is refused")
    Scratch.write(neutral + "/.harness-profile.json", "{\"version\":1,\"source\":\"hotels\",\"profile\":\"personal\"}")
    TestRun.check(Operations.recover(source: "marriott", profile: "personal", context: context) == .invalidInput,
                  "moved provider-owned settings are never accepted as neutral")
    replaceFile(neutral + "/.hotel-browser-bridge/hotel.json", "{\"version\":2,\"source\":\"hotels\",\"profile\":\"personal\"}")
    TestRun.check(Operations.recover(source: "marriott", profile: "personal", context: context) == .authenticated,
                  "the manually moved connection serves Marriott after neutral setup")
    TestRun.check(Operations.recover(source: "hilton", profile: "personal", context: context) == .authenticated,
                  "the same connection serves Hilton directly")
    TestRun.check(FileChecks.isAbsent(old), "nothing recreates the old bridge")
    TestRun.check((try? String(contentsOfFile: neutral + "/.hotel-browser-bridge/connection.json", encoding: .utf8)) == connection,
                  "the moved connection identity is unchanged")
}

func testFileAbsence() {
    let root = Scratch.directory("absence")
    TestRun.check(FileChecks.isAbsent(root + "/missing"), "ENOENT is absence")
    Scratch.write(root + "/file", "x")
    TestRun.check(!FileChecks.isAbsent(root + "/file"), "existing file is not absence")
    try? FileManager.default.createSymbolicLink(atPath: root + "/dangling", withDestinationPath: root + "/missing")
    TestRun.check(!FileChecks.isAbsent(root + "/dangling"), "dangling symlink is not absence")
    TestRun.check(!FileChecks.isAbsent(root + "/file/child"), "ENOTDIR is not absence")
    let closed = root + "/closed"
    try? FileManager.default.createDirectory(atPath: closed, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    chmod(closed, 0o600)
    if getuid() != 0 { TestRun.check(!FileChecks.isAbsent(closed + "/missing"), "EACCES is not absence") }
    chmod(closed, 0o700)
}

testNaming()
testParser()
testRecoveryRoute()
testStatusCodes()
testKeychainClassification()
testLayout()
testLock()
testFileAbsence()
testCredential()
testWorkerProtocol()
testWorkerRunner()
testWorkerProgressAndCancellation()
testSignerComparison()
testAccessorBundle()
testWorkerBundle()
testMigrationTransaction()
testOperationPreflight()
testOperationEnrollmentVerification()
testOperationRecovery()
testOperationRecoveryCancelAfterProgress()
testRoutedOperationRecovery()
testHotelBridgeValidation()
testHyattAccountAndLock()
testHotelRecoveryLocks(source: "hilton")
testHotelRecoveryLocks(source: "ihg")
testHotelRecoveryLocks(source: "marriott")
testOldLayoutIgnored()
TestRun.finish()
