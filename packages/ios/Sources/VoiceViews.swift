import AVFoundation
import SwiftUI

/// Record, and Stop while recording. It also tells `Voice` which message box is on screen.
struct VoiceButton: View {
    let draft: Draft
    let replying: Bool
    @Environment(AppModel.self) private var app

    var body: some View {
        let voice = app.voice
        Button { voice.isRecording ? app.writeRecording(into: draft) : record() } label: {
            RowIcon(name: voice.state == .working ? nil : voice.isRecording ? "stop.circle.fill" : "mic.circle.fill")
        }
        .disabled(!voice.isRecording && (replying || !voice.canRecord))
        .tint(voice.isRecording ? .red : .accent)  // red, unlike the Stop that ends a reply
        .accessibilityLabel(voice.isRecording ? "Stop recording" : voice.state == .working ? "Turning your recording into text" : "Record")
        .onAppear { voice.shown = draft }
        .onDisappear { if voice.shown === draft { voice.shown = nil } }
    }

    private func record() {
        Task {
            await app.voice.record()
            app.streamsChanged()
        }
    }
}

/// What the recording is doing, above the message box. Nothing when there is none.
struct VoiceNotice: View {
    let draft: Draft
    @Environment(AppModel.self) private var app

    var body: some View {
        Group {
            switch app.voice.state {
            case .idle: EmptyView()
            case .recording(let since):
                HStack(spacing: 8) {
                    Circle().fill(.red).frame(width: 10, height: 10)
                    Text("Recording")
                    Text(since, style: .timer).monospacedDigit()
                    VoiceLevel(voice: app.voice)
                }
            case .working:
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Turning your recording into text…")
                }
            case .kept(let reason):
                VStack(alignment: .leading, spacing: 8) {
                    Label("\(reason) Try again puts the text in this chat.", systemImage: "waveform").foregroundStyle(.orange)
                    HStack {
                        Button("Try again") { app.writeRecording(into: draft) }
                        Button("Delete", role: .destructive) { app.voice.delete() }
                    }
                    .buttonStyle(.bordered)
                }
            case .blocked(let reason):
                HStack(alignment: .top) {
                    Label(reason, systemImage: "mic.slash.fill").foregroundStyle(.orange)
                    Spacer(minLength: 8)
                    Button("Close", systemImage: "xmark") { app.voice.delete() }.labelStyle(.iconOnly).foregroundStyle(.secondary)
                }
            }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, app.voice.state == .idle ? 0 : 10)
        .frame(maxWidth: 760)
    }
}

/// How loud the microphone hears the person, and its name.
private struct VoiceLevel: View {
    let voice: Voice
    /// Nil while a call interrupts the recording. It starts at 0, so that "Paused" does not flash first.
    @State private var level: Double? = 0
    @State private var input: String?
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ZStack(alignment: .leading) {
            if let level {
                Capsule().fill(.quaternary)
                    .overlay(alignment: .leading) { Rectangle().fill(Color.accent).frame(width: 72 * level) }
                    .clipShape(Capsule())
                    .frame(width: 72, height: 6)
            } else {
                Text("Paused").fixedSize()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Microphone level")
        .accessibilityValue(level.map { $0 > 1 / 3 ? "sound" : "quiet" } ?? "Paused")  // sound: louder than -40 dB
        .task {
            while !Task.isCancelled {
                level = voice.level
                try? await Task.sleep(for: .milliseconds(level == nil ? 1000 : 100))
            }
        }
        // The name gives way to the rest: shortened, and with very large text left out.
        Text(textSize.isAccessibilitySize ? "" : input ?? "")
            .foregroundStyle(.secondary).lineLimit(1).layoutPriority(-1)
            .onAppear { input = voice.input }
            .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification).receive(on: RunLoop.main)) { _ in
                input = voice.input
            }
    }
}

extension AppModel {
    /// Stop, or Try again, in the message box of `draft`.
    func writeRecording(into draft: Draft) {
        guard let api, let writing = voice.write(into: draft, api.transcribe) else { return }
        streamsChanged()
        Task {
            await writing.value
            if voice.state == .idle { Locator.shared.spoke() }  // its text is in the box
            streamsChanged()
        }
    }
}
