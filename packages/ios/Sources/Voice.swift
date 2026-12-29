// The one recording this app can hold, from Record until its text is in a message box.
// Foundation only, so it also compiles into the macOS checks.
import Foundation
import Observation

@MainActor protocol Microphone {
    func allowed() async -> Bool
    func start(_ file: URL) throws
    func stop()
}

@MainActor @Observable final class Voice {
    enum State: Equatable {
        case idle
        case recording(since: Date)
        case working          // its text is asked for
        case kept(String)     // it waits for Try again or Delete, and this says why
        case blocked(String)  // no recording was made, and this says why
    }

    private(set) var state: State
    /// The text of the message box on screen now.
    @ObservationIgnored weak var shown: Draft?
    /// Outside the folders that Files shows, and left out of device backups.
    @ObservationIgnored let file: URL
    @ObservationIgnored private let microphone: Microphone

    static let unplaced = "This recording is not in a message yet."

    init(microphone: Microphone, folder: URL = .applicationSupportDirectory.appending(path: "voice")) {
        self.microphone = microphone
        file = folder.appending(path: "recording.m4a")
        state = FileManager.default.fileExists(atPath: file.path) ? .kept(Self.unplaced) : .idle
    }

    var isRecording: Bool { if case .recording = state { true } else { false } }
    /// A new recording would replace the one that is kept.
    var canRecord: Bool {
        switch state {
        case .idle, .blocked: true
        default: false
        }
    }

    func record() async {
        let allowed = await microphone.allowed()
        guard canRecord else { return }
        guard allowed else {
            state = .blocked("This app may not use the microphone. Allow it in the Settings app, under Privacy & Security, Microphone.")
            return
        }
        do {
            var folder = file.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            try microphone.start(file)
            state = .recording(since: .now)
        } catch {
            microphone.stop()
            delete()
            state = .blocked("Recording could not start. \(error.localizedDescription)")
        }
    }

    func stop() {
        microphone.stop()
        state = .working
    }

    /// Ask for the text and put it into `draft`, the box where Stop or Try again was tapped, but only
    /// while that box is on screen: a box nobody sees may never be sent. Otherwise the text is dropped
    /// and the recording stays. It is deleted only here, once its text is in the box, and by `delete`.
    func write(into draft: Draft, _ transcribe: (URL) async throws -> String) async {
        state = .working
        do {
            let text = try await transcribe(file)
            guard shown === draft else {
                state = .kept(Self.unplaced)
                return
            }
            draft.add(spoken: text)
            delete()
        } catch {
            state = .kept("Your recording was not turned into text. \((error as? APIError)?.message ?? error.localizedDescription)")
        }
    }

    /// Delete the recording, or close the note that there is none.
    func delete() {
        try? FileManager.default.removeItem(at: file)
        state = .idle
    }
}

extension Draft {
    /// Spoken text goes on a new line after what is in the box.
    func add(spoken: String) {
        text += (text.isEmpty || text.hasSuffix("\n") ? "" : "\n") + spoken
    }
}
