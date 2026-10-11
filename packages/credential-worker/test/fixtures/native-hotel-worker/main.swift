// Test driver compiled against unchanged accessor Core sources. Only the vault
// boundary is replaced with a synthetic credential; no Keychain operation runs.
import Foundation
import Security

do {
    let accessor = try AccessorBundle.current()
    let signer = try accessor.validateSelf(allowAdHoc: true)
    let worker = accessor.siblingWorker
    let manifest = try worker.validate(signer: signer, allowAdHoc: true)
    guard manifest.supportsThisAccessor, manifest.sources.contains("hilton"), CommandLine.arguments.count == 2 else { exit(2) }
    let home = CommandLine.arguments[1]
    var input = try Credential.encode(Credential(username: "native-fixture-user", password: "native-fixture-password"), source: "hilton", lineTerminated: true)
    defer { input.resetBytes(in: 0..<input.count) }
    let launch = WorkerLaunch(executable: worker.nodeExecutable, entry: worker.entry, workingDirectory: worker.workerDirectory,
                              arguments: ["hilton", "fixture"], environment: WorkerRunner.environment(home: home), timeout: 12, grace: 1)
    let outcome = WorkerRunner.run(launch, input: input)
    guard outcome == .status(.failed) else { print("unexpected-native-result"); exit(1) }
    print("signed-worker-native-failed")
} catch { print("accessor-invalid"); exit(2) }
