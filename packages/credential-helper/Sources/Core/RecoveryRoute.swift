import Foundation

/// Non-secret per-invocation route. No flag changes the profile or credential
/// payload. Legacy callers have no route and retain their existing behavior.
public struct RecoveryRoute: Equatable {
    public let browser: String
    public let humanPolicy: String

    public static func parse(source: String, arguments: [String]) throws -> RecoveryRoute? {
        if arguments.isEmpty { return nil }
        guard arguments.count == 4 else { throw HelperFailure(.invalidInput) }
        var flags: [String: String] = [:]
        for index in stride(from: 0, to: arguments.count, by: 2) {
            let key = arguments[index]
            guard ["--browser", "--human-policy"].contains(key), flags[key] == nil else {
                throw HelperFailure(.invalidInput)
            }
            flags[key] = arguments[index + 1]
        }
        guard source == "delta" || source == "united",
              let browser = flags["--browser"],
              browser == "chrome" || (source == "delta" && browser == "firefox"),
              let policy = flags["--human-policy"], ["allow", "after-password"].contains(policy) else {
            throw HelperFailure(.invalidInput)
        }
        return RecoveryRoute(browser: browser, humanPolicy: policy)
    }

    public var arguments: [String] { ["--browser", browser, "--human-policy", humanPolicy] }
}
