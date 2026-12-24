import Foundation

// Entry point. One optional constant progress line, then exactly one status
// line on stdout; short notes on stderr; never a crash dialog.
signal(SIGPIPE, SIG_IGN)

let outputQueue = DispatchQueue(label: "com.personal-assistant.keychain-accessor.output")

/// Writes the final status and exits. A second caller blocks behind the exiting one.
func emit(_ status: AccessorStatus) -> Never {
    outputQueue.sync {
        FileHandle.standardOutput.write(Data((status.rawValue + "\n").utf8))
        exit(status.exitCode)
    }
    exit(status.exitCode)
}

func note(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

/// Only the constant token is ever forwarded; raw worker output never reaches stdout.
func reportProgress() {
    outputQueue.sync {
        FileHandle.standardOutput.write(Data((WorkerProtocol.progressToken + "\n").utf8))
    }
}

// SIGINT/SIGTERM: a running worker is stopped (TERM, grace, KILL) while the
// profile lock stays held, then `cancelled` is reported. Without a worker,
// for example in the enrollment dialog, exit promptly.
let signalQueue = DispatchQueue(label: "com.personal-assistant.keychain-accessor.signals")
let signalSources: [DispatchSourceSignal] = [SIGINT, SIGTERM].map { number in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: signalQueue)
    source.setEventHandler {
        if !WorkerRunner.requestCancel() { emit(.cancelled) }
    }
    source.resume()
    return source
}

func freshVerify(_ source: String, _ profile: String) -> AccessorStatus {
    guard let executable = Bundle.main.executableURL else { return .accessorInvalid }
    let process = Process(), output = Pipe()
    process.executableURL = executable
    process.arguments = ["status", source, profile, "--verify-access"]
    process.environment = [
        "PATH": "/usr/bin:/bin",
        "HOME": (try? Account.homeDirectory()) ?? "",
        "LANG": "en_US.UTF-8",
        "TMPDIR": NSTemporaryDirectory(),
    ]
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return .accessorInvalid }
    process.waitUntilExit()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    guard data.count <= 64, let text = String(data: data, encoding: .utf8),
          text.last == "\n", text.filter({ $0 == "\n" }).count == 1,
          let status = AccessorStatus(rawValue: String(text.dropLast())),
          status.exitCode == process.terminationStatus,
          [AccessorStatus.enrolled, .accessDenied, .authorizationIncomplete, .notEnrolled, .invalidPayload,
           .vaultLocked, .profileBusy, .failed].contains(status)
    else { return .accessorInvalid }
    return status
}

let command: AccessorCommand
do {
    command = try CommandParser.parse(Array(CommandLine.arguments.dropFirst()))
} catch {
    note(CommandParser.usage)
    emit(.invalidInput)
}

let context = Operations.Context(onProgress: reportProgress, note: note, freshVerify: freshVerify)
switch command {
case .status(let source, let profile, let verifyAccess):
    emit(Operations.status(source: source, profile: profile, verifyAccess: verifyAccess, context: context))
case .recover(let source, let profile, let route, let hyattBootstrap, let installation):
    emit(Operations.recover(source: source, profile: profile, route: route, hyattBootstrap: hyattBootstrap, installation: installation, context: context))
case .migrate(let source, let profile):
    emit(Operations.migrate(source: source, profile: profile, context: context))
case .enroll(let source, let profile):
    emit(Operations.enroll(source: source, profile: profile, context: context, prompt: EnrollmentDialog.prompt))
}
