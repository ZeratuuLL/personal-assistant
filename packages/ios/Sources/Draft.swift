import Foundation
import Observation

/// The unsent text in a message box. A chat created for a new message takes over the draft it was
/// written in, so there is nothing to copy and each letter typed meanwhile lands in one place.
@Observable final class Draft {
    var text = ""

    var isBlank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The text to send now, leaving the box empty.
    func take() -> String {
        defer { text = "" }
        return text
    }

    /// Text that was not sent goes back in front of anything typed since.
    func giveBack(_ unsent: String) {
        text = text.isEmpty ? unsent : unsent + "\n\n" + text
    }
}
