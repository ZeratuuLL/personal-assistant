import Foundation

/// Source-bound Keychain payload and worker stdin line. Existing sources retain
/// exactly `username` and `password`; Hyatt requires the additional `lastName`.
/// Values are never logged, printed, or placed in arguments.
public struct Credential: Equatable {
    public var username: String
    public var lastName: String?
    public var password: String

    public init(username: String, password: String) {
        self.username = username; self.lastName = nil; self.password = password
    }
    public init(username: String, lastName: String, password: String) {
        self.username = username; self.lastName = lastName; self.password = password
    }

    public static let usernameLength = 1...1024
    public static let lastNameLength = 1...1024
    public static let passwordLength = 1...4096
    public static let maximumEncodedBytes = 32768

    public func isWithinLimits(source: String) -> Bool {
        Self.usernameLength.contains(username.utf16.count) && Self.passwordLength.contains(password.utf16.count) &&
        (source == "hyatt" ? lastName.map { Self.lastNameLength.contains($0.utf16.count) } == true : lastName == nil)
    }

    /// Builds the exact source-shaped credential used by the enrollment form.
    /// Trimming happens here so UI validation and the value eventually encoded
    /// for Keychain cannot disagree.
    public static func enrollmentInput(source: String, identifier: String, lastName: String, password: String) -> Credential? {
        let username = identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        let surname = lastName.trimmingCharacters(in: .whitespacesAndNewlines)
        let credential = source == "hyatt"
            ? Credential(username: username, lastName: surname, password: password)
            : Credential(username: username, password: password)
        return credential.isWithinLimits(source: source) ? credential : nil
    }

    /// Deterministic single-line JSON, optionally newline-terminated for a pipe.
    public static func encode(_ credential: Credential, source: String, lineTerminated: Bool) throws -> Data {
        guard credential.isWithinLimits(source: source) else { throw AccessorFailure(.failed) }
        var object: [String: Any] = ["username": credential.username, "password": credential.password]
        if source == "hyatt" { object["lastName"] = credential.lastName! }
        var data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        guard data.count <= maximumEncodedBytes else { throw AccessorFailure(.failed) }
        if lineTerminated { data.append(0x0a) }
        return data
    }

    public static func decode(_ data: Data, source: String) throws -> Credential {
        guard !data.isEmpty, data.count <= maximumEncodedBytes,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == (source == "hyatt" ? Set(["username", "lastName", "password"]) : Set(["username", "password"])),
              let username = object["username"] as? String,
              let password = object["password"] as? String
        else { throw AccessorFailure(.failed) }
        let credential: Credential
        if source == "hyatt", let lastName = object["lastName"] as? String { credential = Credential(username: username, lastName: lastName, password: password) }
        else if source != "hyatt" { credential = Credential(username: username, password: password) }
        else { throw AccessorFailure(.failed) }
        guard credential.isWithinLimits(source: source) else { throw AccessorFailure(.failed) }
        return credential
    }
}
