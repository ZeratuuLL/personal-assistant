// The one recording this app can hold, from Record until its text is in a message box.
// Foundation only, so it also compiles into the macOS checks.
import Foundation
import Observation

@MainActor protocol Microphone {
    func allowed() async -> Bool
    func start(_ file: URL) throws
    func stop()
    /// The peak power now, in decibels: 0 is the most it can record. Nil when it does not record, also
    /// while a call interrupts it.
    var peak: Float? { get }
    /// The name of the microphone in use.
    var input: String? { get }
}

/// How far the level bar is filled, from readings taken 10 times a second. The bar is empty in room noise,
/// which differs by phone and room, so it starts above the quietest reading of the last 3 seconds.
/// The numbers are estimates, not measured on a phone.
struct VoiceMeter {
    private var recent: [Double] = []
    private var shown = false

    /// 0 to 1. More than 0 means sound.
    mutating func level(_ peak: Float) -> Double {
        let peak = Double(peak)
        // Below what 16 bits can hold: the microphone delivers nothing yet, which says nothing about the room.
        guard peak > -90 else { return 0 }
        recent = (recent + [peak]).suffix(30)
        // Speech without a pause must not pass for noise, so noise counts as -40 dB at most.
        let noise = min(-40, max(-55, recent.min() ?? peak))
        // Noise is not quite steady. Of the two limits, one shows the bar and the lower one empties it, so
        // that it does not flicker between them.
        let start = noise + 6
        shown = peak > (shown ? start : noise + 10)
        return shown ? min(1, 1 - peak / start) : 0  // full at 0 dB, the most the phone can record
    }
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
    /// Whether the app is in front, so that a person sees what is on screen.
    @ObservationIgnored var inFront = true {
        didSet {
            guard inFront else { return }
            waiting?.resume()
            waiting = nil
        }
    }
    @ObservationIgnored private var waiting: CheckedContinuation<Void, Never>?
    /// Outside the folders that Files shows, and left out of device backups.
    @ObservationIgnored let file: URL
    @ObservationIgnored private let microphone: Microphone
    @ObservationIgnored private var meter = VoiceMeter()

    static let unplaced = "This recording is not in a message yet."

    init(microphone: Microphone, folder: URL = .applicationSupportDirectory.appending(path: "voice")) {
        self.microphone = microphone
        file = folder.appending(path: "recording.m4a")
        state = FileManager.default.fileExists(atPath: file.path) ? .kept(Self.unplaced) : .idle
    }

    var isRecording: Bool { if case .recording = state { true } else { false } }
    /// Recording, or waiting for the text.
    var isBusy: Bool { isRecording || state == .working }
    /// A new recording would replace the one that is kept.
    var canRecord: Bool {
        switch state {
        case .idle, .blocked: true
        default: false
        }
    }

    /// The level now, to be read 10 times a second. Nil while a call interrupts the recording.
    func readLevel() -> Double? {
        guard let peak = microphone.peak else {
            meter = VoiceMeter()  // it may continue in another room
            return nil
        }
        return meter.level(peak)
    }
    var input: String? { microphone.input }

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
            meter = VoiceMeter()
            state = .recording(since: .now)
        } catch {
            microphone.stop()
            delete()
            state = .blocked("Recording could not start. \(error.localizedDescription)")
        }
    }

    /// Stop, or Try again: ask for the text and put it into `draft`, the box where that was tapped, but
    /// only while a person can see it there: a box nobody sees may never be sent. In another place the
    /// text is dropped and the recording stays; while the app is not in front, the text waits.
    /// The recording is deleted only here, once its text is in the box, and by `delete`.
    @discardableResult
    func write(into draft: Draft, _ transcribe: @escaping (URL) async throws -> String) -> Task<Void, Never>? {
        switch state {
        case .recording: microphone.stop()
        case .kept: break
        default: return nil  // a second tap
        }
        state = .working
        return Task {
            do {
                let text = try await transcribe(file)
                guard !text.allSatisfy(\.isWhitespace) else {
                    throw APIError(status: 200, code: "no_speech", message: "No speech was heard in it.")
                }
                while !inFront { await withCheckedContinuation { waiting = $0 } }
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
