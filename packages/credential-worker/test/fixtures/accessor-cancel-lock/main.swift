// LW-2 (A1 T24 below the harness): test driver compiled together with the
// unchanged accessor Core sources. A recovery whose synthetic worker has
// reported the verification prompt and then waits is cancelled the way the
// accessor's entry does on a termination signal. The profile lock must stay
// held through the human wait and the termination grace, and be free only
// once the worker is dead. No Keychain, interface, browser or provider is used;
// the credential is a synthetic placeholder. Argument: a private scratch folder.
import Foundation
import Security

var passes = 0, failures = 0
let skips = 0

func check(_ condition: Bool, _ message: String, line: Int = #line) {
    if condition { passes += 1 } else { failures += 1; print("FAIL main.swift:\(line): \(message)") }
}

guard CommandLine.arguments.count == 2, CommandLine.arguments[1].hasPrefix("/") else {
    print("usage: accessor-cancel-lock ABSOLUTE_SCRATCH_DIRECTORY"); exit(2)
}
let scratch = CommandLine.arguments[1]
let fixtureCredential = Credential(username: "fixture-user", password: "fixture-pass")

func makeDirectory(_ path: String) {
    try? FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
}

func write(_ path: String, _ contents: String, mode: Int = 0o600) {
    makeDirectory((path as NSString).deletingLastPathComponent)
    FileManager.default.createFile(atPath: path, contents: Data(contents.utf8), attributes: [.posixPermissions: mode])
}

func run(_ executable: String, _ arguments: [String]) -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return -1 }
    process.waitUntilExit()
    return process.terminationStatus
}

/// A device root with one profile and its harness marker.
func profileLayout(_ profile: String) -> ProfileLayout {
    let layout = ProfileLayout(deviceRoot: scratch + "/device-" + profile + "/browser-profiles", source: "alaska", profile: profile)
    makeDirectory(layout.profileDirectory)
    write(layout.bindingFile, "{\"version\":1,\"source\":\"alaska\",\"profile\":\"\(profile)\"}")
    return layout
}

func accessorPlist(executable: String) -> String {
    """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>\(executable)</string>
    <key>CFBundleIdentifier</key><string>\(CodeSigning.accessorIdentifier)</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleName</key><string>\(executable)</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>PAAccessorProtocolVersion</key><integer>\(AccessorProtocol.version)</integer>
    </dict></plist>
    """
}

func workerPlist() -> String {
    """
    <?xml version="1.0" encoding="UTF-8"?>
    <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
    <plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>node</string>
    <key>CFBundleIdentifier</key><string>\(CodeSigning.workerIdentifier)</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleName</key><string>Worker</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>PAWorkerAccessorProtocolMinimum</key><integer>\(AccessorProtocol.version)</integer>
    <key>PAWorkerAccessorProtocolMaximum</key><integer>\(AccessorProtocol.version)</integer>
    <key>PAWorkerSources</key><array><string>alaska</string></array>
    </dict></plist>
    """
}

/// An ad-hoc signed accessor app around this driver and a sibling worker app
/// whose "node" is a copy of /bin/sh running the sealed entry.js as a script.
func signedPair(name: String, entry: String) -> (AccessorBundle, WorkerBundle)? {
    guard let selfExecutable = Bundle.main.executableURL?.resolvingSymlinksInPath() else { return nil }
    let root = scratch + "/pair-" + name
    let accessorApp = root + "/\(name).app", workerApp = root + "/" + WorkerBundle.bundleName
    makeDirectory(accessorApp + "/Contents/MacOS")
    guard (try? FileManager.default.copyItem(at: selfExecutable, to: URL(fileURLWithPath: accessorApp + "/Contents/MacOS/" + name))) != nil else { return nil }
    write(accessorApp + "/Contents/Info.plist", accessorPlist(executable: name))
    makeDirectory(workerApp + "/Contents/MacOS")
    makeDirectory(workerApp + "/Contents/Resources/worker")
    guard (try? FileManager.default.copyItem(atPath: "/bin/sh", toPath: workerApp + "/Contents/MacOS/node")) != nil else { return nil }
    write(workerApp + "/Contents/Resources/worker/entry.js", entry)
    write(workerApp + "/Contents/Info.plist", workerPlist())
    for (app, identifier) in [(accessorApp, CodeSigning.accessorIdentifier), (workerApp, CodeSigning.workerIdentifier)] {
        guard run("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, app]) == 0 else { return nil }
    }
    // The first exec of a freshly signed binary waits on the system's code
    // assessment (measured 0.27 s idle, 0.6-0.7 s under CPU load, versus 0.02 s
    // afterwards). Pay it here, outside the recovery's pre-prompt deadline, so
    // that deadline measures only the run under test. Nothing in the bundle changes.
    guard run(workerApp + "/Contents/MacOS/node", ["-c", "exit 0"]) == 0 else { return nil }
    return (AccessorBundle(bundleURL: URL(fileURLWithPath: accessorApp)), WorkerBundle(bundleURL: URL(fileURLWithPath: workerApp)))
}

func pid(at path: String) -> Int32? {
    FileManager.default.contents(atPath: path)
        .flatMap { String(data: $0, encoding: .utf8) }
        .flatMap { Int32($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
}

func waitForPath(_ path: String, seconds: TimeInterval = 20) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
        if FileManager.default.fileExists(atPath: path) { return true }
        Thread.sleep(forTimeInterval: 0.05)
    }
    return FileManager.default.fileExists(atPath: path)
}

/// True while someone else holds the profile lock (acquisition reports busy).
func lockBusy(_ layout: ProfileLayout) -> Bool {
    do {
        let lock = try ProfileLock.acquire(layout)
        lock.release()
        return false
    } catch let failure as AccessorFailure {
        return failure.status == .profileBusy
    } catch { return false }
}

let variants: [(label: String, body: String)] = [
    // Ignores SIGTERM: only SIGKILL after the grace period ends it.
    ("stubborn", "trap '' TERM; exec sleep 30"),
    // Ends on SIGTERM after reporting its own failure, as the node worker does.
    ("cooperative", "sleep 30 & s=$!; trap 'kill $s; echo failed; exit 1' TERM; wait $s"),
]
for variant in variants {
    let label = "LW-2 \(variant.label)"
    let layout = profileLayout("cancel-" + variant.label)
    let marker = layout.deviceRoot + "/worker-waiting"
    let entry = "echo $$ > \"\(marker).pid\"; read -r line; case \"$line\" in *fixture-user*) ;; *) echo failed; exit 1 ;; esac; "
        + "echo verification-ready; touch \"\(marker)\"; " + variant.body + "\n"
    guard let (accessor, worker) = signedPair(name: "Cancel" + variant.label, entry: entry) else {
        check(false, "\(label): synthetic accessor and worker built and ad-hoc signed"); continue
    }
    // Fixture limits, not the behaviour under test: a short pre-prompt deadline the
    // human wait must outlast, and a grace long enough to observe the stubborn
    // worker inside it even on a loaded machine.
    let prePromptDeadline: TimeInterval = 2, grace: TimeInterval = 2
    var context = Operations.Context(deviceRoot: layout.deviceRoot, accessorBundle: accessor, workerBundle: worker,
                                     allowAdHocBundle: true, workerTimeout: prePromptDeadline, workerGrace: grace)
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

    // Bounds for failure only; a passing run continues as soon as each is observed.
    let prompted = progressed.wait(timeout: .now() + 20) == .success
    let progressAt = Date()
    let earlyResult = prompted ? "" : " (recover " + (finished.wait(timeout: .now()) == .success ? "returned \(result?.rawValue ?? "nothing")" : "still running") + ")"
    check(prompted, "\(label): worker reported the verification prompt" + earlyResult)
    check(waitForPath(marker), "\(label): worker is waiting after the prompt")
    guard let workerPid = pid(at: marker + ".pid") else {
        check(false, "\(label): worker pid recorded")
        _ = WorkerRunner.requestCancel(); _ = finished.wait(timeout: .now() + 10); WorkerRunner.resetCancellation(); continue
    }
    // Wait past the pre-prompt deadline: the human step is not cut off. The worker
    // launched before it reported progress, so its deadline ends by progressAt + deadline.
    let pastDeadline = progressAt.addingTimeInterval(prePromptDeadline + 0.5).timeIntervalSinceNow
    if pastDeadline > 0 { Thread.sleep(forTimeInterval: pastDeadline) }
    check(finished.wait(timeout: .now()) == .timedOut, "\(label): recovery still waiting past the pre-prompt deadline")
    check(kill(workerPid, 0) == 0, "\(label): worker alive while waiting")
    check(lockBusy(layout), "\(label): profile lock cannot be acquired while the worker waits")

    let cancelledAt = Date()
    check(WorkerRunner.requestCancel(), "\(label): cancel reaches the active recovery")
    if variant.label == "stubborn" {
        Thread.sleep(forTimeInterval: 0.3)
        check(kill(workerPid, 0) == 0, "\(label): worker still alive inside the termination grace")
        check(finished.wait(timeout: .now()) == .timedOut, "\(label): recover has not returned while the worker lives")
        check(lockBusy(layout), "\(label): profile lock still held while the worker lives")
    }
    check(finished.wait(timeout: .now() + 20) == .success, "\(label): cancelled recovery returns")
    check(result == .cancelled, "\(label): recovery reports cancelled")
    check(kill(workerPid, 0) != 0, "\(label): worker is dead when recover returns")
    if variant.label == "stubborn" {
        check((returnedAt?.timeIntervalSince(cancelledAt) ?? 0) >= grace, "\(label): recover returned only after the grace and SIGKILL")
    }
    check(!lockBusy(layout), "\(label): profile lock can be acquired after recover returns")
    check(progressCalls == 1, "\(label): prompt forwarded exactly once")
    WorkerRunner.resetCancellation()
}

print("accessor cancel lock: \(passes) passed, \(failures) failed, \(skips) skipped")
exit(failures == 0 ? 0 : 1)
