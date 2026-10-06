import Foundation

/// A bounded run of the packaged browser worker. The helper owns the profile
/// lock for the worker's whole life; the worker receives one JSON line on a
/// private stdin pipe and answers on stdout with an optional single progress
/// line (`verification-ready`) followed by exactly one final status line.
public struct WorkerLaunch {
    public var executable: String
    public var entry: String
    public var workingDirectory: String
    public var arguments: [String]
    public var environment: [String: String]
    /// Hard deadline that applies until the worker reports `verification-ready`.
    public var timeout: TimeInterval
    /// Time allowed after SIGTERM before SIGKILL.
    public var grace: TimeInterval
    public var outputLimit: Int
    /// Invoked at most once, only for the constant progress token.
    public var onProgress: (() -> Void)?

    public init(executable: String, entry: String, workingDirectory: String, arguments: [String],
                environment: [String: String], timeout: TimeInterval = 90, grace: TimeInterval = 5,
                outputLimit: Int = 512, onProgress: (() -> Void)? = nil) {
        self.executable = executable
        self.entry = entry
        self.workingDirectory = workingDirectory
        self.arguments = arguments
        self.environment = environment
        self.timeout = timeout
        self.grace = grace
        self.outputLimit = outputLimit
        self.onProgress = onProgress
    }
}

public enum WorkerOutcome: Equatable {
    case status(AccessorStatus)
    case launchFailed
    case timedOut
    case cancelled
    case oversizedOutput
    case malformedOutput
    case inconsistentExit

    /// Statuses pass through; cancellation is reported; everything else is `failed`.
    public var accessorStatus: AccessorStatus {
        switch self {
        case .status(let status): return status
        case .cancelled: return .cancelled
        default: return .failed
        }
    }
}

/// Incremental, pure parser for the worker's stdout protocol.
public struct WorkerProtocol {
    public static let progressToken = "verification-ready"

    public enum Event: Equatable {
        case progress
        case final(AccessorStatus)
        case malformed
    }

    public let limit: Int
    private var pending = Data()
    private var received = 0
    public private(set) var progressed = false
    public private(set) var final: AccessorStatus?
    public private(set) var malformed = false
    public private(set) var oversized = false

    public init(limit: Int) { self.limit = limit }

    /// Feeds bytes and returns the events completed by them, in order.
    public mutating func feed(_ chunk: Data) -> [Event] {
        guard !oversized else { return [] }
        received += chunk.count
        if received > limit {
            oversized = true
            pending = Data()
            return []
        }
        pending.append(chunk)
        var events: [Event] = []
        while let newline = pending.firstIndex(of: 0x0a) {
            let line = pending.subdata(in: pending.startIndex..<newline)
            pending.removeSubrange(pending.startIndex...newline)
            if let event = process(line) { events.append(event) }
        }
        return events
    }

    /// End of stream: a trailing line without a newline still counts as a line.
    public mutating func finish() -> [Event] {
        guard !oversized, !pending.isEmpty else { return [] }
        let line = pending
        pending = Data()
        return process(line).map { [$0] } ?? []
    }

    private mutating func process(_ line: Data) -> Event? {
        guard !malformed else { return nil }
        guard !line.isEmpty, line.allSatisfy({ $0 >= 0x20 && $0 < 0x7f }),
              let text = String(data: line, encoding: .ascii) else {
            malformed = true
            return .malformed
        }
        if text == Self.progressToken {
            guard !progressed, final == nil else {
                malformed = true
                return .malformed
            }
            progressed = true
            return .progress
        }
        guard final == nil, let status = AccessorStatus(rawValue: text),
              AccessorStatus.workerReportable.contains(status) else {
            malformed = true
            return .malformed
        }
        final = status
        return .final(status)
    }

    public func outcome(exitStatus: Int32) -> WorkerOutcome {
        if oversized { return .oversizedOutput }
        if malformed { return .malformedOutput }
        guard let final else { return .malformedOutput }
        if final == .authenticated && exitStatus != 0 { return .inconsistentExit }
        return .status(final)
    }
}

/// Shared, lock-protected state for one worker run.
final class WorkerRunState {
    let condition = NSCondition()
    var exited = false
    var cancelled = false
    var progressed = false
    var abort = false
    var stopThreads = false

    func update(_ body: () -> Void) {
        condition.lock()
        body()
        condition.broadcast()
        condition.unlock()
    }

    func read<T>(_ body: () -> T) -> T {
        condition.lock()
        defer { condition.unlock() }
        return body()
    }

    /// Waits for exit up to `timeout`; returns whether the child has exited.
    func waitForExit(timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        condition.lock()
        defer { condition.unlock() }
        while !exited {
            if !condition.wait(until: deadline) { break }
        }
        return exited
    }
}

public enum WorkerRunner {
    private static let activeLock = NSLock()
    private static var activeState: WorkerRunState?
    private static var cancelRequested = false

    /// Requests cancellation. Returns true when a run is active (or about to
    /// start) and will therefore stop its child and return `.cancelled` itself;
    /// false when nothing is running and the caller may exit immediately.
    public static func requestCancel() -> Bool {
        activeLock.lock()
        defer { activeLock.unlock() }
        cancelRequested = true
        guard let state = activeState else { return false }
        state.update { state.cancelled = true }
        return true
    }

    /// Test support: clears a previous cancellation request.
    public static func resetCancellation() {
        activeLock.lock()
        cancelRequested = false
        activeLock.unlock()
    }

    /// Fixed PATH, canonical HOME, a sane LANG, and the user's own temporary
    /// directory. No DEBUG, NODE_OPTIONS, DYLD, or tracing variables can reach the worker.
    public static func environment(home: String, parent: [String: String] = ProcessInfo.processInfo.environment) -> [String: String] {
        var environment = [
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "HOME": home,
            "LANG": "en_US.UTF-8",
            "TMPDIR": userTemporaryDirectory(),
        ]
        if let lang = parent["LANG"], !lang.isEmpty, lang.utf8.count <= 64,
           lang.allSatisfy({ $0.isLetter || $0.isNumber || "_-.@".contains($0) }) {
            environment["LANG"] = lang
        }
        return environment
    }

    static func userTemporaryDirectory() -> String {
        var buffer = [CChar](repeating: 0, count: Int(PATH_MAX))
        let length = confstr(_CS_DARWIN_USER_TEMP_DIR, &buffer, buffer.count)
        if length > 0, length <= buffer.count {
            let path = String(cString: buffer)
            if path.hasPrefix("/") { return path }
        }
        return "/tmp"
    }

    /// Pure interpretation of a complete output stream.
    public static func interpret(output: Data, exitStatus: Int32, limit: Int = 512) -> (progress: Bool, outcome: WorkerOutcome) {
        var parser = WorkerProtocol(limit: limit)
        _ = parser.feed(output)
        _ = parser.finish()
        return (parser.progressed, parser.outcome(exitStatus: exitStatus))
    }

    private static func setNonBlocking(_ descriptor: Int32) {
        let flags = fcntl(descriptor, F_GETFL)
        if flags >= 0 { _ = fcntl(descriptor, F_SETFL, flags | O_NONBLOCK) }
    }

    /// Polls one descriptor for up to `milliseconds`; returns revents or nil on timeout.
    private static func poll(_ descriptor: Int32, _ events: Int32, milliseconds: Int32) -> Int16? {
        var descriptors = pollfd(fd: descriptor, events: Int16(truncatingIfNeeded: events), revents: 0)
        let ready = Foundation.poll(&descriptors, 1, milliseconds)
        if ready < 0 { return errno == EINTR ? 0 : Int16(truncatingIfNeeded: POLLNVAL) }
        return ready == 0 ? nil : descriptors.revents
    }

    public static func run(_ launch: WorkerLaunch, input: Data) -> WorkerOutcome {
        signal(SIGPIPE, SIG_IGN)
        let state = WorkerRunState()
        activeLock.lock()
        if cancelRequested {
            activeLock.unlock()
            return .cancelled
        }
        activeState = state
        activeLock.unlock()
        defer {
            activeLock.lock()
            activeState = nil
            activeLock.unlock()
        }

        let process = Process()
        let stdinPipe = Pipe()
        let stdoutPipe = Pipe()
        process.executableURL = URL(fileURLWithPath: launch.executable)
        process.arguments = [launch.entry] + launch.arguments
        process.environment = launch.environment
        process.currentDirectoryURL = URL(fileURLWithPath: launch.workingDirectory)
        process.standardInput = stdinPipe
        process.standardOutput = stdoutPipe
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { _ in state.update { state.exited = true } }
        do { try process.run() } catch { return .launchFailed }
        let pid = process.processIdentifier

        // Writer: non-blocking, poll-driven, stops on child exit, cancel, or abort.
        let writer = stdinPipe.fileHandleForWriting
        let writerDone = DispatchSemaphore(value: 0)
        let writerThread = Thread {
            defer { try? writer.close(); writerDone.signal() }
            let descriptor = writer.fileDescriptor
            setNonBlocking(descriptor)
            var offset = 0
            while offset < input.count {
                if state.read({ state.stopThreads || state.exited || state.cancelled || state.abort }) { return }
                guard let revents = poll(descriptor, POLLOUT, milliseconds: 200) else { continue }
                if revents & Int16(truncatingIfNeeded: POLLERR | POLLHUP | POLLNVAL) != 0 { return }
                let written = input.withUnsafeBytes { raw -> Int in
                    guard let base = raw.baseAddress else { return -1 }
                    return write(descriptor, base.advanced(by: offset), input.count - offset)
                }
                if written < 0 {
                    if errno == EAGAIN || errno == EINTR { continue }
                    return
                }
                offset += written
            }
        }
        writerThread.start()

        // Reader: non-blocking, poll-driven, drains after exit, never waits on grandchildren.
        let reader = stdoutPipe.fileHandleForReading
        let readerDone = DispatchSemaphore(value: 0)
        let parserLock = NSLock()
        var parser = WorkerProtocol(limit: launch.outputLimit)
        let readerThread = Thread {
            defer { try? reader.close(); readerDone.signal() }
            let descriptor = reader.fileDescriptor
            setNonBlocking(descriptor)
            var chunk = [UInt8](repeating: 0, count: 4096)
            func handle(_ events: [WorkerProtocol.Event]) {
                for event in events {
                    switch event {
                    case .progress:
                        state.update { state.progressed = true }
                        launch.onProgress?()
                    case .final:
                        break
                    case .malformed:
                        state.update { state.abort = true }
                    }
                }
            }
            while true {
                guard let revents = poll(descriptor, POLLIN, milliseconds: 200) else {
                    if state.read({ state.stopThreads || state.exited }) { break }
                    continue
                }
                if revents & Int16(truncatingIfNeeded: POLLNVAL) != 0 { break }
                let count = read(descriptor, &chunk, chunk.count)
                if count == 0 { break }
                if count < 0 {
                    if errno == EAGAIN || errno == EINTR { continue }
                    break
                }
                parserLock.lock()
                let events = parser.feed(Data(chunk[0..<count]))
                let oversized = parser.oversized
                parserLock.unlock()
                handle(events)
                if oversized {
                    state.update { state.abort = true }
                    break
                }
            }
            parserLock.lock()
            let events = parser.finish()
            parserLock.unlock()
            handle(events)
        }
        readerThread.start()

        // Wait: bounded until progress, unbounded after progress, until exit, cancel, or abort.
        var timedOut = false
        let deadline = Date().addingTimeInterval(launch.timeout)
        state.condition.lock()
        while !state.exited && !state.cancelled && !state.abort {
            if state.progressed {
                state.condition.wait()
            } else if !state.condition.wait(until: deadline), !state.exited, !state.progressed {
                timedOut = true
                break
            }
        }
        let cancelled = state.cancelled
        state.condition.unlock()

        if !state.read({ state.exited }) {
            kill(pid, SIGTERM)
            if !state.waitForExit(timeout: launch.grace) {
                kill(pid, SIGKILL)
                _ = state.waitForExit(timeout: launch.grace)
            }
        }
        state.update { state.stopThreads = true }
        _ = writerDone.wait(timeout: .now() + 3)
        _ = readerDone.wait(timeout: .now() + 3)

        if cancelled { return .cancelled }
        if timedOut { return .timedOut }
        guard state.read({ state.exited }), !process.isRunning else { return .timedOut }
        parserLock.lock()
        defer { parserLock.unlock() }
        return parser.outcome(exitStatus: process.terminationStatus)
    }
}
