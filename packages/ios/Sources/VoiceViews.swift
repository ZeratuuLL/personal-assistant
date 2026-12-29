import SwiftUI

/// Record, and Stop while recording. It also tells `Voice` which message box is on screen.
struct VoiceButton: View {
    let draft: Draft
    let replying: Bool
    @Environment(AppModel.self) private var app

    var body: some View {
        let voice = app.voice
        Button { voice.isRecording ? app.writeRecording(into: draft) : record() } label: {
            if voice.state == .working { ProgressView().frame(width: 36, height: 36) } else {
                Image(systemName: voice.isRecording ? "stop.circle.fill" : "mic.circle.fill").font(.system(size: 34))
            }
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
