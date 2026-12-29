// The turn this device shows live, across every stream that carries it.
// Foundation only, so it also compiles into the macOS checks.
import Foundation

/// A turn runs on the server whether or not anyone listens. One stream at a time feeds what is
/// shown here; joining again starts another one, and whatever the old one still delivers is ignored.
struct LiveTurn: Equatable {
    /// A tool call still open, with the latest thing it asked the person to do.
    struct Call: Equatable, Identifiable {
        let id: String
        var message: String?
    }

    let userText: String
    let pictures: Int  // how many the message has
    let model: String?
    let effort: String?
    let after: Int  // the last saved turn when this was sent
    private(set) var turn: Int?  // nil until the server acknowledged the message
    private(set) var stream = UUID()
    private(set) var text = ""
    private(set) var calls: [Call] = []
    private(set) var bubbles: [ToolCall] = []  // every call so far, in its place in the text
    private(set) var started = false   // this stream has said which turn it carries
    private(set) var finished = false  // the final event arrived
    private(set) var ended = false     // no stream; the saved record decides what is shown next
    private var arrived = ""           // text of this stream not shown yet
    private var replaces = false       // this stream repeats the reply from its start

    init(userText: String, pictures: Int = 0, model: String?, effort: String?, after: Int = 0, turn: Int? = nil) {
        self.userText = userText
        self.pictures = pictures
        self.model = model
        self.effort = effort
        self.after = after
        self.turn = turn
    }

    /// Everything open calls are asking for now, in the order the calls started.
    var prompts: [Call] { calls.filter { $0.message != nil } }

    /// Whether a saved message may be this one, sent without an answer so far.
    func mayBe(_ message: Message) -> Bool {
        turn == nil && message.role == "user" && message.turn > after
            && message.text == userText && (message.pictures ?? []).count == pictures
    }

    /// Retire the stream and expect another one. The text shown stays until that one has text.
    mutating func join() -> UUID {
        stream = UUID()
        arrived = ""
        replaces = false
        (started, finished, ended) = (false, false, false)
        return stream
    }

    /// Apply an event of the given stream. False when that stream carries another turn.
    mutating func apply(_ event: TurnEvent, from source: UUID) -> Bool {
        guard source == stream, !ended else { return true }
        switch event {
        case .started(let number):
            guard turn == nil || turn == number else { return false }
            turn = number
            started = true
            calls = []
            bubbles = []
            arrived = ""
            replaces = true
        case .text(let piece): arrived += piece
        case .toolStarted(let call): if !calls.contains(where: { $0.id == call }) { calls.append(Call(id: call)) }
        case .readiness(let call, let message):
            if let at = calls.firstIndex(where: { $0.id == call }) { calls[at].message = message } else {
                calls.append(Call(id: call, message: message))
            }
        case .toolEnded(let call): calls.removeAll { $0.id == call }
        case .callStarted, .callEnded:
            show()  // what came before the call is shown before it
            bubbles.apply(event)
        case .finished: finished = true
        }
        return true
    }

    /// Show the text that has arrived. It comes in batches, because a whole reply is parsed again as it grows.
    mutating func show() {
        guard !arrived.isEmpty else { return }
        text = replaces ? arrived : text + arrived
        arrived = ""
        replaces = false
    }

    /// The stream is over, with or without the turn's final event.
    mutating func end(_ source: UUID) {
        guard source == stream else { return }
        show()
        ended = true
    }
}
