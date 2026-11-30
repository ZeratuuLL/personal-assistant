import Foundation

/// Minimal assertion harness: no XCTest dependency, one binary, non-zero exit on failure.
enum TestRun {
    static var passes = 0
    static var failures = 0
    static var skips = 0

    static func check(_ condition: Bool, _ message: String, file: String = #file, line: Int = #line) {
        if condition {
            passes += 1
        } else {
            failures += 1
            print("FAIL \(URL(fileURLWithPath: file).lastPathComponent):\(line): \(message)")
        }
    }

    static func expectFailure(_ expected: AccessorStatus, _ message: String, file: String = #file,
                              line: Int = #line, _ body: () throws -> Void) {
        do {
            try body()
            check(false, "\(message): expected \(expected.rawValue), no error thrown", file: file, line: line)
        } catch let failure as AccessorFailure {
            check(failure.status == expected, "\(message): expected \(expected.rawValue), got \(failure.status.rawValue)",
                  file: file, line: line)
        } catch {
            check(false, "\(message): unexpected error type", file: file, line: line)
        }
    }

    static func skip(_ message: String) {
        skips += 1
        print("SKIP \(message)")
    }

    static func finish() -> Never {
        print("native tests: \(passes) passed, \(failures) failed, \(skips) skipped")
        exit(failures == 0 ? 0 : 1)
    }
}

enum Scratch {
    /// Prefers PA_NATIVE_TEST_DIR, then /tmp/pa-keychain-native-tests, then a
    /// scratch directory beside the test binary when /tmp is not writable.
    static let root: String = {
        let executableDirectory = (Bundle.main.executableURL?.resolvingSymlinksInPath().deletingLastPathComponent().path) ?? "."
        let candidates = [ProcessInfo.processInfo.environment["PA_NATIVE_TEST_DIR"], "/tmp/pa-keychain-native-tests",
                          executableDirectory + "/native-tests"].compactMap { $0 }
        for candidate in candidates {
            let base = candidate + "/scratch"
            try? FileManager.default.createDirectory(atPath: base, withIntermediateDirectories: true,
                                                     attributes: [.posixPermissions: 0o700])
            if FileManager.default.isWritableFile(atPath: base) { return base }
        }
        return executableDirectory + "/scratch"
    }()

    static func directory(_ name: String) -> String {
        let path = root + "/" + name + "-" + String(UInt32.random(in: 0...UInt32.max), radix: 16)
        try? FileManager.default.removeItem(atPath: path)
        try? FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        return path
    }

    static func write(_ path: String, _ contents: String, mode: Int = 0o600) {
        let parent = (path as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        FileManager.default.createFile(atPath: path, contents: Data(contents.utf8),
                                       attributes: [.posixPermissions: mode])
    }

    /// Creates a valid device root with one bound profile and returns its layout.
    static func profileLayout(source: String = "alaska", profile: String = "fixture") -> ProfileLayout {
        let layout = ProfileLayout(deviceRoot: directory("device") + "/browser-profiles", source: source, profile: profile)
        try? FileManager.default.createDirectory(atPath: layout.profileDirectory, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        write(layout.bindingFile, "{\"version\":1,\"source\":\"\(source)\",\"profile\":\"\(profile)\"}")
        return layout
    }

    /// Reads a pid a synthetic worker wrote with `echo $$ > path`.
    static func pid(at path: String) -> Int32? {
        FileManager.default.contents(atPath: path)
            .flatMap { String(data: $0, encoding: .utf8) }
            .flatMap { Int32($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    static func waitForPath(_ path: String, seconds: TimeInterval = 5) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: path) { return true }
            Thread.sleep(forTimeInterval: 0.05)
        }
        return FileManager.default.fileExists(atPath: path)
    }

    /// True while the profile lock is held by someone else (acquisition reports busy).
    static func lockBusy(_ layout: ProfileLayout) -> Bool {
        do {
            let lock = try ProfileLock.acquire(layout)
            lock.release()
            return false
        } catch let failure as AccessorFailure {
            return failure.status == .profileBusy
        } catch { return false }
    }

    static func run(_ executable: String, _ arguments: [String]) -> Int32 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return -1 }
        process.waitUntilExit()
        return process.terminationStatus
    }
}
