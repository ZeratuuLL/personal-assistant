import AVFoundation

/// The microphone, recording speech into a file: AAC in m4a, about 0.24 MB a minute.
@MainActor final class Recorder: Microphone {
    private var recorder: AVAudioRecorder?

    /// iOS asks the person the first time only.
    func allowed() async -> Bool { await AVAudioApplication.requestRecordPermission() }

    func start(_ file: URL) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record)
        try session.setActive(true)
        let recorder = try AVAudioRecorder(url: file, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVNumberOfChannelsKey: 1,
            AVSampleRateKey: 16_000, AVEncoderBitRateKey: 32_000])
        recorder.isMeteringEnabled = true
        guard recorder.record() else { throw CocoaError(.fileWriteUnknown) }
        self.recorder = recorder
    }

    var level: Double? {
        guard let recorder, recorder.isRecording else { return nil }
        recorder.updateMeters()
        return Voice.level(decibels: recorder.peakPower(forChannel: 0))
    }

    var input: String? { AVAudioSession.sharedInstance().currentRoute.inputs.first?.portName }

    /// End the recording; its file is complete when this returns.
    func stop() {
        recorder?.stop()
        recorder = nil
        // Music that was playing before may go on.
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
