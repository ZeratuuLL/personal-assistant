import Foundation
import CoreFoundation

/// Fixed additive installation selector. It never changes the credential key or
/// accepts a path, endpoint, token, or caller-selected worker.
///
/// `--credential prepared` (joint only) pins the browser-primitives credential
/// route for this invocation: the accessor requires the worker's
/// `preparedRecovery` capability, takes the prepared lock scope and passes the
/// pair to the worker, which then requires the harness's dispatch. Neither side
/// infers the route from files.
public struct RecoveryInstallation: Equatable {
    public let extensionID: String
    public let prepared: Bool
    public init(extensionID: String, prepared: Bool = false) { self.extensionID = extensionID; self.prepared = prepared }
    public var arguments: [String] { ["--installation", "joint", "--extension-id", extensionID] + (prepared ? ["--credential", "prepared"] : []) }
    public static func split(source: String, arguments: [String]) throws -> (RecoveryInstallation?, [String]) {
        var selected: [String: String] = [:], rest: [String] = [], index = 0
        while index < arguments.count {
            let key = arguments[index]
            if key == "--installation" || key == "--extension-id" || key == "--credential" {
                guard selected[key] == nil, index + 1 < arguments.count else { throw AccessorFailure(.invalidInput) }
                selected[key] = arguments[index + 1]; index += 2
            } else { rest.append(key); index += 1 }
        }
        if selected.isEmpty { return (nil, rest) }
        let prepared = selected.removeValue(forKey: "--credential")
        guard prepared == nil || prepared == "prepared",
              selected.count == 2, selected["--installation"] == "joint",
              ["alaska", "delta", "united", "ihg", "hilton", "marriott"].contains(source),
              let id = selected["--extension-id"], id.utf8.count == 32,
              id.utf8.allSatisfy({ $0 >= 97 && $0 <= 112 }) else { throw AccessorFailure(.invalidInput) }
        return (RecoveryInstallation(extensionID: id, prepared: prepared != nil), rest)
    }
    /// Positive joint connection proof before Keychain and again before delivery.
    /// Return the exact validated bytes so replacement cannot silently change an invocation.
    public func validate(target: ProfileLayout) throws -> Data {
        _ = try Self.split(source: target.source, arguments: arguments)
        let app = URL(fileURLWithPath: target.deviceRoot).deletingLastPathComponent().path
        let root = app + "/browser-bridge-joint", file = root + "/connection.json"
        try FileChecks.requireOwnedDirectory(app)
        try FileChecks.requireOwnedDirectory(root)
        try FileChecks.requirePrivateOwnedRegularFile(file)
        guard let data = FileManager.default.contents(atPath: file) else { throw AccessorFailure(.invalidInput) }
        try validateConnectionData(data)
        return data
    }
    /// Pure codec; filesystem ownership and the fixed root remain mandatory in validate.
    public func validateConnectionData(_ data: Data) throws {
        guard data.count <= 32768,
              let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(value.keys) == Set(["version", "token", "port", "publicKey", "extensionId", "extensionDirectory"]),
              let version = value["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version.intValue == 2, version.doubleValue == 2,
              value["extensionId"] as? String == extensionID,
              let token = value["token"] as? String, token.utf8.count == 64,
              token.utf8.allSatisfy({ ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }),
              let port = value["port"] as? NSNumber, CFGetTypeID(port) != CFBooleanGetTypeID(),
              port.doubleValue == Double(port.intValue), (1024...65535).contains(port.intValue),
              let key = value["publicKey"] as? String, !key.isEmpty,
              value["extensionDirectory"] as? String == "extension" else { throw AccessorFailure(.invalidInput) }
    }
}

/// Non-secret per-invocation route. No flag changes the profile or credential
/// payload. Legacy callers have no route and retain their existing behavior.
public struct RecoveryRoute: Equatable {
    public let browser: String
    public let humanPolicy: String

    public static func parse(source: String, arguments: [String]) throws -> RecoveryRoute? {
        if arguments.isEmpty { return nil }
        guard arguments.count == 4 else { throw AccessorFailure(.invalidInput) }
        var flags: [String: String] = [:]
        for index in stride(from: 0, to: arguments.count, by: 2) {
            let key = arguments[index]
            guard ["--browser", "--human-policy"].contains(key), flags[key] == nil else {
                throw AccessorFailure(.invalidInput)
            }
            flags[key] = arguments[index + 1]
        }
        guard source == "delta" || source == "united",
              let browser = flags["--browser"],
              browser == "chrome",
              let policy = flags["--human-policy"], ["allow", "after-password"].contains(policy) else {
            throw AccessorFailure(.invalidInput)
        }
        return RecoveryRoute(browser: browser, humanPolicy: policy)
    }

    public var arguments: [String] { ["--browser", browser, "--human-policy", humanPolicy] }
}

/// Internal Hyatt first-login mode, selected by the harness only after a
/// positively signed-out unbound preflight. Absence always means bound.
public enum HyattRecoveryMode {
    public static let bootstrapArguments = ["--hyatt-account", "bootstrap"]
}
