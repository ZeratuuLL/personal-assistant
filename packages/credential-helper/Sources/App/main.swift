import Foundation

// Entry point. One optional constant progress line, then exactly one status
// line on stdout; short notes on stderr; never a crash dialog.
signal(SIGPIPE, SIG_IGN)

let outputQueue = DispatchQueue(label: "com.personal-assistant.credential-helper.output")

/// Writes the final status and exits. A second caller blocks behind the exiting one.
func emit(_ status: HelperStatus) -> Never {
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
let signalQueue = DispatchQueue(label: "com.personal-assistant.credential-helper.signals")
let signalSources: [DispatchSourceSignal] = [SIGINT, SIGTERM].map { number in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: signalQueue)
    source.setEventHandler {
        if !WorkerRunner.requestCancel() { emit(.cancelled) }
    }
    source.resume()
    return source
}

let command: HelperCommand
do {
    command = try CommandParser.parse(Array(CommandLine.arguments.dropFirst()))
} catch {
    note(CommandParser.usage)
    emit(.invalidInput)
}

let context = Operations.Context(onProgress: reportProgress, note: note)
switch command {
case .status(let source, let profile, let verifyAccess):
    emit(Operations.status(source: source, profile: profile, verifyAccess: verifyAccess, context: context))
case .recover(let source, let profile, let route):
    emit(Operations.recover(source: source, profile: profile, route: route, context: context))
case .authorize(let source, let profile):
    emit(Operations.authorize(source: source, profile: profile, context: context))
case .enroll(let source, let profile):
    emit(Operations.enroll(source: source, profile: profile, context: context, prompt: EnrollmentDialog.prompt))
}
