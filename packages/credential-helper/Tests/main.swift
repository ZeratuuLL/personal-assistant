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
    TestRun.check((try? Naming.validateSource("united", supported: ["united"])) == "united", "native helper is source-agnostic")
    TestRun.expectFailure(.invalidInput, "malformed source") { _ = try Naming.validateSource("Alaska!", supported: alaskaOnly) }
    TestRun.expectFailure(.invalidInput, "malformed source syntax before membership") { _ = try Naming.validateSourceSyntax("Delta") }
    TestRun.expectFailure(.invalidInput, "malformed profile") { _ = try Naming.validateProfile("../x") }
}

func testParser() {
    TestRun.check((try? CommandParser.parse(["status", "alaska", "p"])) == .status(source: "alaska", profile: "p", verifyAccess: false), "status parse")
    TestRun.check((try? CommandParser.parse(["status", "alaska", "p", "--verify-access"])) == .status(source: "alaska", profile: "p", verifyAccess: true), "status verify parse")
    TestRun.check((try? CommandParser.parse(["enroll", "alaska", "p"])) == .enroll(source: "alaska", profile: "p"), "enroll parse")
    TestRun.check((try? CommandParser.parse(["recover", "alaska", "p"])) == .recover(source: "alaska", profile: "p"), "recover parse")
    TestRun.check((try? CommandParser.parse(["authorize", "alaska", "p"])) == .authorize(source: "alaska", profile: "p"), "authorize parse")
    let rejected: [[String]] = [[], ["help"], ["status"], ["status", "alaska"], ["status", "alaska", "p", "--other"],
                                ["recover", "alaska", "p", "extra"], ["enroll", "alaska", "p", "--verify-access"],
                                ["authorize", "alaska"], ["authorize", "alaska", "p", "--interactive"],
                                ["get-password", "alaska", "p"], ["recover", "alaska", "p", "--cdp", "ws://x"]]
    for arguments in rejected {
        TestRun.expectFailure(.invalidInput, "reject \(arguments)") { _ = try CommandParser.parse(arguments) }
    }
    TestRun.check((try? CommandParser.parse(["recover", "--url", "https://x"])) == .recover(source: "--url", profile: "https://x"), "parser does not validate names")
}

func testStatusCodes() {
    var seen = Set<Int32>()
    for status in HelperStatus.allCases {
        let success = status == .enrolled || status == .authenticated
        TestRun.check(success || !seen.contains(status.exitCode), "distinct exit code for \(status.rawValue)")
        seen.insert(status.exitCode)
        TestRun.check((status.exitCode == 0) == success, "exit 0 only for success: \(status.rawValue)")
        TestRun.check(status.rawValue.allSatisfy { $0.isLetter || $0 == "-" }, "plain status text \(status.rawValue)")
    }
    TestRun.check(HelperStatus.workerReportable.count == 6 && !HelperStatus.workerReportable.contains(.enrolled), "worker allowlist")
    TestRun.check(HelperStatus(rawValue: WorkerProtocol.progressToken) == nil, "progress token is not a status")
    TestRun.check(HelperFailure(.helperInvalid, note: "why").note == "why" && HelperFailure(.failed).note == nil, "failure notes are optional")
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
    func kind(_ outcome: KeychainOutcome) -> HelperStatus? { outcome.failureStatus }
    TestRun.check(kind(KeychainStore.classify(errSecItemNotFound, keychainLocked: false)) == .notEnrolled, "not found")
    TestRun.check(kind(KeychainStore.classify(errSecInteractionNotAllowed, keychainLocked: true)) == .vaultLocked, "interaction blocked on locked keychain")
    TestRun.check(kind(KeychainStore.classify(errSecInteractionNotAllowed, keychainLocked: false)) == .accessDenied, "interaction blocked on unlocked keychain is ACL denial")
    TestRun.check(kind(KeychainStore.classify(errSecAuthFailed, keychainLocked: false)) == .accessDenied, "auth failed")
    TestRun.check(kind(KeychainStore.classify(errSecUserCanceled, keychainLocked: false)) == .accessDenied, "user cancelled")
    TestRun.check(kind(KeychainStore.classify(errSecNoAccessForItem, keychainLocked: false)) == .accessDenied, "no access")
    TestRun.check(kind(KeychainStore.classify(errSecParam, keychainLocked: false)) == .failed, "other errors fail")
    TestRun.check(kind(KeychainStore.classify(errSecDecode, keychainLocked: true)) == .failed, "lock state does not rescue other errors")
    let store = KeychainStore(source: "alaska", profile: "p")
    TestRun.check(store.service == "personal-assistant.flight.alaska" && store.account == "p", "service and account naming")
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
    guard let data = try? Credential.encode(credential, lineTerminated: true) else { TestRun.check(false, "encode"); return }
    TestRun.check(data.last == 0x0a && !data.dropLast().contains(0x0a), "exactly one line with one trailing newline")
    TestRun.check((try? Credential.decode(data)) == credential, "roundtrip")
    let text = String(decoding: data, as: UTF8.self)
    TestRun.check(text.hasPrefix("{\"password\":") && text.contains("\"username\":"), "two known keys")
    guard let stored = try? Credential.encode(credential, lineTerminated: false) else { TestRun.check(false, "encode stored"); return }
    TestRun.check(stored.last != 0x0a && (try? Credential.decode(stored)) == credential, "stored form has no newline")
    let rejected = ["", "{}", "{\"username\":\"u\"}", "{\"username\":\"u\",\"password\":\"\"}", "{\"username\":\"\",\"password\":\"p\"}",
                    "{\"username\":\"u\",\"password\":\"p\",\"extra\":1}", "[\"u\",\"p\"]", "{\"username\":1,\"password\":\"p\"}"]
    for payload in rejected {
        TestRun.expectFailure(.failed, "reject payload \(payload)") { _ = try Credential.decode(Data(payload.utf8)) }
    }
    TestRun.expectFailure(.failed, "reject oversize input") {
        _ = try Credential.decode(Data(repeating: 0x20, count: Credential.maximumEncodedBytes + 1))
    }
    let longestUser = String(repeating: "u", count: 1024)
    let longestPass = String(repeating: "p", count: 4096)
    TestRun.check(Credential(username: longestUser, password: longestPass).isWithinLimits, "maximum lengths accepted")
    TestRun.check(!Credential(username: longestUser + "u", password: "p").isWithinLimits, "username 1025 rejected")
    TestRun.check(!Credential(username: "u", password: longestPass + "p").isWithinLimits, "password 4097 rejected")
    let surrogatePair = "😀"
    TestRun.check(Credential(username: "u", password: String(repeating: surrogatePair, count: 2048)).isWithinLimits, "4096 UTF-16 units via surrogate pairs accepted")
    TestRun.check(!Credential(username: "u", password: String(repeating: surrogatePair, count: 2049)).isWithinLimits, "4098 UTF-16 units rejected")
    TestRun.expectFailure(.failed, "encode enforces limits") { _ = try Credential.encode(Credential(username: "u", password: longestPass + "p"), lineTerminated: false) }
    let tooLong = "{\"password\":\"\(longestPass)p\",\"username\":\"u\"}"
    TestRun.expectFailure(.failed, "decode enforces limits") { _ = try Credential.decode(Data(tooLong.utf8)) }
    if let maximal = try? Credential.encode(Credential(username: longestUser, password: longestPass), lineTerminated: true) {
        TestRun.check(maximal.count <= Credential.maximumEncodedBytes, "maximal credential fits the encoded limit")
    } else { TestRun.check(false, "maximal credential encodes") }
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
        TestRun.check(outcome.helperStatus == .failed, "\(outcome) maps to failed")
    }
    TestRun.check(WorkerOutcome.cancelled.helperStatus == .cancelled, "cancelled maps to cancelled")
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

func helperPlist(executable: String, identifier: String = CodeSigning.helperIdentifier) -> String {
    """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>\(executable)</string>
    <key>CFBundleIdentifier</key><string>\(identifier)</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleName</key><string>\(executable)</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>PAHelperProtocolVersion</key><integer>2</integer>
    </dict></plist>
    """
}

func workerPlist(executable: String = "node", sources: [String] = ["alaska"], minimum: Int = 2, maximum: Int = 2) -> String {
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
    <key>PAWorkerProtocolMinimum</key><integer>\(minimum)</integer>
    <key>PAWorkerProtocolMaximum</key><integer>\(maximum)</integer>
    <key>PAWorkerSources</key><array>\(list)</array>
    </dict></plist>
    """
}

struct SyntheticPair {
    let root: String
    let helperApp: String
    let workerApp: String
    var helper: HelperBundle { HelperBundle(bundleURL: URL(fileURLWithPath: helperApp)) }
    var worker: WorkerBundle { WorkerBundle(bundleURL: URL(fileURLWithPath: workerApp)) }

    func signHelper(identifier: String = CodeSigning.helperIdentifier) -> Bool { adHocSign(helperApp, identifier: identifier) }
    func signWorker(identifier: String = CodeSigning.workerIdentifier) -> Bool { adHocSign(workerApp, identifier: identifier) }
    func signBoth() -> Bool { signHelper() && signWorker() }
    func writeWorkerPlist(_ contents: String) { Scratch.write(workerApp + "/Contents/Info.plist", contents) }
    func writeEntry(_ contents: String) { Scratch.write(worker.entry, contents) }
    func context(deviceRoot: String, note: ((String) -> Void)? = nil) -> Operations.Context {
        Operations.Context(deviceRoot: deviceRoot, helperBundle: helper, workerBundle: worker, allowAdHocBundle: true,
                           workerTimeout: 5, workerGrace: 0.5, note: note)
    }
}

/// Unsigned pair; callers sign what they need.
func syntheticPair(name: String, entry: String = "echo failed\n") -> SyntheticPair? {
    guard let selfExecutable = Bundle.main.executableURL?.resolvingSymlinksInPath() else { return nil }
    let root = Scratch.directory("pair-" + name)
    let helperApp = root + "/\(name).app"
    let workerApp = root + "/" + WorkerBundle.bundleName
    try? FileManager.default.createDirectory(atPath: helperApp + "/Contents/MacOS", withIntermediateDirectories: true)
    try? FileManager.default.copyItem(at: selfExecutable, to: URL(fileURLWithPath: helperApp + "/Contents/MacOS/" + name))
    Scratch.write(helperApp + "/Contents/Info.plist", helperPlist(executable: name))
    try? FileManager.default.createDirectory(atPath: workerApp + "/Contents/MacOS", withIntermediateDirectories: true)
    try? FileManager.default.createDirectory(atPath: workerApp + "/Contents/Resources/worker", withIntermediateDirectories: true)
    try? FileManager.default.copyItem(atPath: "/bin/sh", toPath: workerApp + "/Contents/MacOS/node")
    Scratch.write(workerApp + "/Contents/Resources/worker/entry.js", entry)
    Scratch.write(workerApp + "/Contents/Info.plist", workerPlist())
    return SyntheticPair(root: root, helperApp: helperApp, workerApp: workerApp)
}

func adHocSign(_ app: String, identifier: String) -> Bool {
    Scratch.run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, app]) == 0
}

func testSignerComparison() {
    let a = Data([0x30, 0x82, 0x01]), b = Data([0x30, 0x82, 0x02])
    TestRun.check(CodeSigning.sameSigner(a, a, allowAdHoc: false), "identical leaf DER matches")
    TestRun.check(!CodeSigning.sameSigner(a, b, allowAdHoc: false), "different leaf DER rejected")
    TestRun.check(!CodeSigning.sameSigner(a, b, allowAdHoc: true), "different leaf DER rejected even in ad-hoc test mode")
    TestRun.check(!CodeSigning.sameSigner(a, nil, allowAdHoc: true), "certificate helper with ad-hoc worker rejected")
    TestRun.check(!CodeSigning.sameSigner(nil, b, allowAdHoc: true), "ad-hoc helper with certificate worker rejected")
    TestRun.check(!CodeSigning.sameSigner(nil, nil, allowAdHoc: false), "two ad-hoc signatures rejected in production")
    TestRun.check(CodeSigning.sameSigner(nil, nil, allowAdHoc: true), "two ad-hoc signatures accepted only in test mode")
    TestRun.check(WorkerManifest(sources: alaskaOnly, minimumProtocol: 2, maximumProtocol: 2).supportsThisHelper, "protocol 2 supported")
    TestRun.check(!WorkerManifest(sources: alaskaOnly, minimumProtocol: 1, maximumProtocol: 1).supportsThisHelper, "old worker cannot receive route flags")
    TestRun.check(!WorkerManifest(sources: alaskaOnly, minimumProtocol: 3, maximumProtocol: 3).supportsThisHelper, "future protocol range rejected")
    TestRun.check(HelperProtocol.version == 2, "helper protocol is 2")
}

func testHelperBundle() {
    guard let pair = syntheticPair(name: "Helper") else { TestRun.check(false, "own executable"); return }
    TestRun.check(CodeSigning.inspect(bundleAt: pair.helper.bundleURL) == .unsigned, "unsigned helper detected")
    TestRun.expectFailure(.helperInvalid, "unsigned helper refused even in test mode") { _ = try pair.helper.validateSelf(allowAdHoc: true) }
    guard pair.signHelper() else { TestRun.skip("codesign unavailable; helper bundle checks not run"); return }
    TestRun.check(CodeSigning.inspect(bundleAt: pair.helper.bundleURL) == .adHoc, "ad-hoc helper identified")
    TestRun.expectFailure(.helperInvalid, "ad-hoc helper refused by default") { _ = try pair.helper.validateSelf() }
    TestRun.check((try? pair.helper.validateSelf(allowAdHoc: true)) == .some(nil), "ad-hoc helper yields no leaf certificate")
    TestRun.check(pair.helper.siblingWorker.bundleURL.path == pair.workerApp, "sibling worker is the fixed neighbour bundle")
    _ = pair.signHelper(identifier: "com.example.other")
    TestRun.check(CodeSigning.inspect(bundleAt: pair.helper.bundleURL) == .wrongIdentifier, "wrong helper identifier rejected")
    TestRun.expectFailure(.helperInvalid, "wrong helper identifier refused") { _ = try pair.helper.validateSelf(allowAdHoc: true) }
    _ = pair.signHelper()
    Scratch.write(pair.helperApp + "/Contents/Info.plist", helperPlist(executable: "Helper") + "\n")
    TestRun.check(CodeSigning.inspect(bundleAt: pair.helper.bundleURL) == .invalid, "modified helper plist breaks its seal")
    TestRun.expectFailure(.helperInvalid, "bare executable has no bundle") { _ = try HelperBundle.current() }
}

func testWorkerBundle() {
    guard let pair = syntheticPair(name: "Split") else { TestRun.check(false, "own executable"); return }
    let worker = pair.worker
    TestRun.check((try? worker.manifest()) == WorkerManifest(sources: alaskaOnly, minimumProtocol: 2, maximumProtocol: 2), "manifest parsed")
    TestRun.check(worker.declaredSources() == alaskaOnly, "declared sources readable without a signature")
    TestRun.expectFailure(.helperInvalid, "unsigned worker refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    guard pair.signBoth() else { TestRun.skip("codesign unavailable; worker bundle checks not run"); return }
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true)) == WorkerManifest(sources: alaskaOnly, minimumProtocol: 2, maximumProtocol: 2), "valid worker accepted in test mode")
    TestRun.expectFailure(.helperInvalid, "ad-hoc worker refused in production") { _ = try worker.validate(signer: nil) }
    TestRun.expectFailure(.helperInvalid, "certificate helper rejects ad-hoc worker") { _ = try worker.validate(signer: Data([1, 2, 3]), allowAdHoc: true) }

    _ = pair.signWorker(identifier: "com.personal-assistant.credential-helper")
    TestRun.expectFailure(.helperInvalid, "worker with helper identifier refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    _ = pair.signWorker()

    pair.writeEntry("echo authenticated\n")
    TestRun.expectFailure(.helperInvalid, "tampered entry.js breaks the worker seal") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    _ = pair.signWorker()
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true)) != nil, "re-sealed worker accepted")

    pair.writeWorkerPlist(workerPlist(minimum: 3, maximum: 3))
    _ = pair.signWorker()
    var notes: [String] = []
    do { _ = try worker.validate(signer: nil, allowAdHoc: true); TestRun.check(false, "future protocol accepted") }
    catch let failure as HelperFailure { notes.append(failure.note ?? ""); TestRun.check(failure.status == .helperInvalid, "future protocol refused") }
    catch { TestRun.check(false, "unexpected error") }
    TestRun.check(notes.first?.contains("protocol") == true, "protocol note explains the mismatch")

    pair.writeWorkerPlist(workerPlist(executable: "runner"))
    _ = pair.signWorker()
    TestRun.expectFailure(.helperInvalid, "CFBundleExecutable other than node refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    pair.writeWorkerPlist(workerPlist(sources: []))
    _ = pair.signWorker()
    TestRun.expectFailure(.helperInvalid, "empty source list refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    pair.writeWorkerPlist(workerPlist(sources: ["Alaska"]))
    _ = pair.signWorker()
    TestRun.expectFailure(.helperInvalid, "malformed source name refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    pair.writeWorkerPlist(workerPlist(sources: ["alaska", "united"]))
    _ = pair.signWorker()
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true))?.sources == ["alaska", "united"], "worker may declare more sources without a native change")
    pair.writeWorkerPlist(workerPlist())
    _ = pair.signWorker()

    try? FileManager.default.removeItem(atPath: worker.nodeExecutable)
    try? FileManager.default.createSymbolicLink(atPath: worker.nodeExecutable, withDestinationPath: "/bin/sh")
    _ = pair.signWorker()
    TestRun.expectFailure(.helperInvalid, "symlinked node refused") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
    try? FileManager.default.removeItem(atPath: worker.nodeExecutable)
    try? FileManager.default.copyItem(atPath: "/bin/sh", toPath: worker.nodeExecutable)
    _ = pair.signWorker()
    TestRun.check((try? worker.validate(signer: nil, allowAdHoc: true)) != nil, "restored worker accepted")

    try? FileManager.default.removeItem(atPath: worker.entry)
    Scratch.write(pair.root + "/outside.js", "")
    try? FileManager.default.createSymbolicLink(atPath: worker.entry, withDestinationPath: pair.root + "/outside.js")
    _ = pair.signWorker()
    TestRun.expectFailure(.helperInvalid, "symlinked entry refused even when sealed") { _ = try worker.validate(signer: nil, allowAdHoc: true) }
}

func testOperationPreflight() {
    let layout = Scratch.profileLayout()
    let declared = Operations.Context(deviceRoot: layout.deviceRoot, workerSources: alaskaOnly)
    let noPrompt: (String, String) -> Credential? = { _, _ in TestRun.check(false, "prompt must not run"); return nil }
    for (label, status) in [("recover", Operations.recover(source: "delta", profile: "fixture", context: declared)),
                            ("authorize", Operations.authorize(source: "delta", profile: "fixture", context: declared)),
                            ("status", Operations.status(source: "united", profile: "fixture", verifyAccess: false, context: declared)),
                            ("enroll", Operations.enroll(source: "delta", profile: "fixture", context: declared, prompt: noPrompt))] {
        TestRun.check(status == .unsupported, "\(label): undeclared source unsupported before anything else")
    }
    for (label, status) in [("recover", Operations.recover(source: "Bad", profile: "fixture", context: declared)),
                            ("authorize", Operations.authorize(source: "alaska", profile: "Bad Name", context: declared)),
                            ("recover profile", Operations.recover(source: "alaska", profile: "https://x", context: declared))] {
        TestRun.check(status == .invalidInput, "\(label): malformed names are invalid input")
    }
    TestRun.check(Operations.recover(source: "--url", profile: "https://x", context: declared) == .unsupported, "option-looking source is merely unsupported")
    TestRun.check(Operations.recover(source: "alaska", profile: "missing", context: declared) == .invalidInput, "missing profile")
    TestRun.check(Operations.authorize(source: "alaska", profile: "missing", context: declared) == .invalidInput, "authorize requires profile")
    TestRun.check(Operations.status(source: "alaska", profile: "missing", verifyAccess: true, context: declared) == .invalidInput, "status requires profile")
    TestRun.check(Operations.enroll(source: "alaska", profile: "missing", context: declared, prompt: noPrompt) == .invalidInput, "enroll requires profile")
    var notes: [String] = []
    var unbundled = declared
    unbundled.note = { notes.append($0) }
    TestRun.check(Operations.enroll(source: "alaska", profile: "fixture", context: unbundled, prompt: noPrompt) == .helperInvalid, "enroll refuses an unbundled helper before prompting")
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: unbundled) == .helperInvalid, "recover refuses an unbundled helper before Keychain")
    TestRun.check(Operations.authorize(source: "alaska", profile: "fixture", context: unbundled) == .helperInvalid, "authorize refuses an unbundled helper before Keychain")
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
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: context) == .helperInvalid, "incompatible worker protocol refused at runtime")
    TestRun.check(notes.contains { $0.contains("protocol") }, "protocol mismatch reported on stderr note")
    pair.writeWorkerPlist(workerPlist())
    _ = pair.signWorker()

    guard let held = try? ProfileLock.acquire(layout) else { TestRun.check(false, "hold lock"); return }
    context.note = nil
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: context) == .profileBusy, "busy profile reported before credential read")
    TestRun.check(Operations.authorize(source: "alaska", profile: "fixture", context: context) == .profileBusy, "authorize takes the lock before its interactive read")
    TestRun.check(Operations.enroll(source: "alaska", profile: "fixture", context: context, prompt: noPrompt) == .profileBusy, "busy profile blocks enrollment before prompting")
    TestRun.check(Operations.status(source: "alaska", profile: "fixture", verifyAccess: true, context: context) == .profileBusy, "verify-access takes the profile lock before reading")
    held.release()
    _ = pair.signWorker(identifier: "com.example.other")
    TestRun.check(Operations.recover(source: "alaska", profile: "fixture", context: context) == .helperInvalid, "wrong worker identifier refused before the lock")
    TestRun.check(Operations.authorize(source: "alaska", profile: "fixture", context: context) == .helperInvalid, "authorize refuses an invalid worker")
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
    TestRun.check(Operations.recover(source: "alaska", profile: "recover", context: context) == .helperInvalid, "edited worker refused until re-sealed")

    // Cancellation keeps the lock until the worker is gone.
    try? FileManager.default.removeItem(atPath: marker)
    try? FileManager.default.removeItem(atPath: marker + ".pid")
    pair.writeEntry("trap '' TERM; echo $$ > \"\(marker).pid\"; touch \"\(marker)\"; sleep 30\n")
    guard pair.signWorker() else { TestRun.skip("codesign unavailable; cancellation lifetime not run"); return }
    WorkerRunner.resetCancellation()
    context.onProgress = nil
    var result: HelperStatus?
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

testNaming()
testParser()
testRecoveryRoute()
testStatusCodes()
testKeychainClassification()
testLayout()
testLock()
testCredential()
testWorkerProtocol()
testWorkerRunner()
testWorkerProgressAndCancellation()
testSignerComparison()
testHelperBundle()
testWorkerBundle()
testOperationPreflight()
testOperationRecovery()
testRoutedOperationRecovery()
TestRun.finish()
