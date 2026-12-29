import SwiftUI

/// Records with the microphone and stops. For now it only shows how long the recording is.
struct VoiceButton: View {
    @State private var recorder = Recorder()
    @State private var since: Date?
    @State private var note = ""

    private var file: URL { URL.temporaryDirectory.appending(path: "recording.m4a") }

    var body: some View {
        HStack(spacing: 4) {
            if let since { Text(since, style: .timer).monospacedDigit() } else { Text(note) }
            Button { since == nil ? record() : stop() } label: {
                Image(systemName: since == nil ? "mic.circle.fill" : "stop.circle.fill").font(.system(size: 34))
                    .foregroundStyle(since == nil ? AnyShapeStyle(.tint) : AnyShapeStyle(.red))
            }
            .accessibilityLabel(since == nil ? "Record" : "Stop recording")
        }
        .font(.footnote)
    }

    private func record() {
        Task {
            guard await Recorder.allowed() else { note = "Not allowed"; return }
            do {
                try recorder.start(file)
                since = .now
            } catch { note = "\(error)" }
        }
    }

    private func stop() {
        let seconds = since.map { -$0.timeIntervalSinceNow } ?? 0
        recorder.stop()
        since = nil
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
        note = "Recorded \(Int(seconds)) s, \(size) bytes"
    }
}
