import Foundation

/// Keychain payload and worker stdin line: a JSON object with exactly the keys
/// `username` and `password`. Never logged, printed, or placed in arguments.
/// Limits match the worker: username 1...1024 and password 1...4096 UTF-16
/// units; encoded JSON at most 32768 bytes.
public struct Credential: Codable, Equatable {
    public var username: String
    public var password: String

    public init(username: String, password: String) {
        self.username = username
        self.password = password
    }

    public static let usernameLength = 1...1024
    public static let passwordLength = 1...4096
    public static let maximumEncodedBytes = 32768

    public var isWithinLimits: Bool {
        Self.usernameLength.contains(username.utf16.count) && Self.passwordLength.contains(password.utf16.count)
    }

    /// Deterministic single-line JSON, optionally newline-terminated for a pipe.
    public static func encode(_ credential: Credential, lineTerminated: Bool) throws -> Data {
        guard credential.isWithinLimits else { throw HelperFailure(.failed) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var data = try encoder.encode(credential)
        guard data.count <= maximumEncodedBytes else { throw HelperFailure(.failed) }
        if lineTerminated { data.append(0x0a) }
        return data
    }

    public static func decode(_ data: Data) throws -> Credential {
        guard !data.isEmpty, data.count <= maximumEncodedBytes,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object.count == 2,
              let username = object["username"] as? String,
              let password = object["password"] as? String
        else { throw HelperFailure(.failed) }
        let credential = Credential(username: username, password: password)
        guard credential.isWithinLimits else { throw HelperFailure(.failed) }
        return credential
    }
}
