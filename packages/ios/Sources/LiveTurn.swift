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

    /// The reply so far: its text, and every call and block of thinking with its place in it.
    private struct Content: Equatable {
        var text = ""
        var calls: [ToolCall] = []
        var thinking: [Thinking] = []

        /// Whether nothing of the other one is missing here.
        func covers(_ other: Content) -> Bool {
            text.utf16.count >= other.text.utf16.count && thinking.count >= other.thinking.count && calls.count >= other.calls.count
                && calls.filter { $0.outcome != nil }.count >= other.calls.filter { $0.outcome != nil }.count
        }
    }

    let userText: String
    let pictures: Int  // how many the message has
    let model: String?
    let effort: String?
    let after: Int  // the last saved turn when this was sent
    private(set) var turn: Int?  // nil until the server acknowledged the message
    private(set) var stream = UUID()
    private(set) var calls: [Call] = []
    private(set) var started = false   // this stream has said which turn it carries
    private(set) var finished = false  // the final event arrived
    private(set) var ended = false     // no stream; the saved record decides what is shown next
    private var shown = Content()
    private var arrived = Content()    // all that this stream has delivered, which starts from the reply's start

    init(userText: String, pictures: Int = 0, model: String?, effort: String?, after: Int = 0, turn: Int? = nil) {
        self.userText = userText
        self.pictures = pictures
        self.model = model
        self.effort = effort
        self.after = after
        self.turn = turn
    }

    var text: String { shown.text }
    var bubbles: [ToolCall] { shown.calls }
    var thinking: [Thinking] { shown.thinking }

    /// Everything open calls are asking for now, in the order the calls started.
    var prompts: [Call] { calls.filter { $0.message != nil } }

    /// Whether a saved message may be this one, sent without an answer so far.
    func mayBe(_ message: Message) -> Bool {
        turn == nil && message.role == "user" && message.turn > after
            && message.text == userText && (message.pictures ?? []).count == pictures
    }

    /// Retire the stream and expect another one. What is shown stays until that one has caught up with it.
    mutating func join() -> UUID {
        stream = UUID()
        arrived = Content()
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
            arrived = Content()
        case .text(let piece): arrived.text += piece
        case .thinking(let piece):
            if let at = arrived.thinking.firstIndex(where: { $0.index == piece.index }) { arrived.thinking[at].text += piece.text } else {
                arrived.thinking.append(piece)
            }
        case .toolStarted(let call): if !calls.contains(where: { $0.id == call }) { calls.append(Call(id: call)) }
        case .readiness(let call, let message):
            if let at = calls.firstIndex(where: { $0.id == call }) { calls[at].message = message } else {
                calls.append(Call(id: call, message: message))
            }
        case .toolEnded(let call): calls.removeAll { $0.id == call }
        case .callStarted, .callEnded:
            arrived.calls.apply(event)
            show()
        case .finished: finished = true
        }
        return true
    }

    /// Show what has arrived. Text and thinking come in batches, because a whole reply is parsed again as it
    /// grows. A joined stream first repeats the reply. Until all that is shown is there again, that stays as
    /// it is: its parts are placed by each other, so they are replaced together. If the reply ends or the
    /// stream breaks before that, nothing waits for it: the saved record or the next stream goes on.
    mutating func show() {
        if arrived.covers(shown) { shown = arrived }
    }

    /// The stream is over, with or without the turn's final event.
    mutating func end(_ source: UUID) {
        guard source == stream else { return }
        show()
        ended = true
    }
}
