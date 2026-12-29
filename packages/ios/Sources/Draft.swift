import Foundation
import Observation

/// The unsent text and pictures in a message box. A chat created for a new message takes over the draft it was
/// written in, so there is nothing to copy and each letter typed meanwhile lands in one place.
@Observable final class Draft {
    var text = ""
    var pictures: [Data] = []  // JPEG files, ready to send
    var preparing = 0          // pictures chosen but not in `pictures` yet

    var isBlank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// There is something to send, and every chosen picture is part of it.
    var isReady: Bool { preparing == 0 && !(isBlank && pictures.isEmpty) }

    /// The text to send now, leaving the box empty.
    func take() -> String {
        defer { text = "" }
        return text
    }

    func takePictures() -> [Data] {
        defer { pictures = [] }
        return pictures
    }

    /// Take out the picture shown at that place, unless the place no longer holds it.
    func remove(_ picture: Data, at index: Int) {
        if pictures.indices.contains(index), pictures[index] == picture { pictures.remove(at: index) }
    }

    /// What was not sent goes back in front of anything typed or added since.
    func giveBack(_ unsent: String, pictures unsentPictures: [Data] = []) {
        text = [unsent, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        pictures = unsentPictures + pictures
    }
}
