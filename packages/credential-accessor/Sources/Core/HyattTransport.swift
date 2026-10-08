import Foundation
import CoreFoundation

/// Hyatt owns its credential and account state, but its extension connection
/// is an explicitly selected Hilton browser profile. The native accessor reads
/// this fixed, device-local route only to acquire the same transport lock as
/// the browser harness before it touches Keychain.
public struct HyattTransportRoute: Equatable {
    public let source: String
    public let profile: String

    public static func read(target: ProfileLayout) throws -> HyattTransportRoute {
        guard target.source == "hyatt" else { throw AccessorFailure(.invalidInput) }
        let file = target.profileDirectory + "/.hyatt-public-route.json"
        try FileChecks.requirePrivateOwnedRegularFile(file)
        guard let data = FileManager.default.contents(atPath: file), data.count <= 4096,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == Set(["version", "source", "profile", "transport"]),
              object["version"] as? Int == 1,
              object["source"] as? String == target.source,
              object["profile"] as? String == target.profile,
              let transport = object["transport"] as? [String: Any],
              Set(transport.keys) == Set(["source", "profile"]),
              transport["source"] as? String == "hilton",
              let profileValue = transport["profile"] as? String
        else { throw AccessorFailure(.invalidInput) }
        return HyattTransportRoute(source: "hilton", profile: try Naming.validateProfile(profileValue))
    }

    public func layout(deviceRoot: String) throws -> ProfileLayout {
        let result = ProfileLayout(deviceRoot: deviceRoot, source: source, profile: profile)
        try result.validate()
        return result
    }

    static func bindingFile(target: ProfileLayout) -> String {
        target.profileDirectory + "/.hyatt-account-binding.json"
    }

    /// Bound recovery, the default when no mode argument is given. Defense in
    /// depth for direct accessor callers: while both profile locks are held,
    /// require the selected transport and the Hyatt-owned account binding naming
    /// this route and the current extension before Keychain is read. A missing
    /// binding is never bootstrap permission here.
    public func validateAccountBinding(target: ProfileLayout, transport: ProfileLayout) throws {
        let extensionID = try validatedTransportExtension(transport)
        let bindingFile = Self.bindingFile(target: target)
        try FileChecks.requirePrivateOwnedRegularFile(bindingFile)
        guard let bindingData = FileManager.default.contents(atPath: bindingFile), bindingData.count <= 4096,
              let binding = try? JSONSerialization.jsonObject(with: bindingData) as? [String: Any],
              Set(binding.keys) == Set(["version", "source", "profile", "transport", "salt", "identityDigest", "establishedAt"]),
              binding["version"] as? Int == 1,
              binding["source"] as? String == target.source,
              binding["profile"] as? String == target.profile,
              let selected = binding["transport"] as? [String: Any],
              Set(selected.keys) == Set(["source", "profile", "extensionId"]),
              selected["source"] as? String == source,
              selected["profile"] as? String == profile,
              selected["extensionId"] as? String == extensionID,
              let salt = binding["salt"] as? String, salt.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let digest = binding["identityDigest"] as? String, digest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let establishedAt = binding["establishedAt"] as? NSNumber,
              CFGetTypeID(establishedAt) != CFBooleanGetTypeID(), establishedAt.int64Value > 0
        else { throw AccessorFailure(.invalidInput) }
    }

    /// Explicit first-login bootstrap (`--hyatt-account bootstrap`). Under both
    /// locks the selected transport must be valid and the binding path must be
    /// provably absent (ENOENT). Any entry there, including a malformed file or a
    /// dangling symlink, and any other lstat failure refuses before Keychain.
    /// Only the worker may publish the first binding.
    public func validateBootstrapState(target: ProfileLayout, transport: ProfileLayout) throws {
        _ = try validatedTransportExtension(transport)
        guard FileChecks.isAbsent(Self.bindingFile(target: target)) else { throw AccessorFailure(.invalidInput) }
    }

    /// The selected Hotels extension settings and connection; returns its extension ID.
    func validatedTransportExtension(_ transport: ProfileLayout) throws -> String {
        let connectionRoot = transport.profileDirectory + "/.hotel-browser-bridge"
        let settingsFile = connectionRoot + "/hotel.json"
        let connectionFile = connectionRoot + "/connection.json"
        try FileChecks.requireOwnedDirectory(connectionRoot)
        try FileChecks.requirePrivateOwnedRegularFile(settingsFile)
        try FileChecks.requirePrivateOwnedRegularFile(connectionFile)
        guard let settingsData = FileManager.default.contents(atPath: settingsFile), settingsData.count <= 4096,
              let settings = try? JSONSerialization.jsonObject(with: settingsData) as? [String: Any],
              Set(settings.keys) == Set(["version", "source", "profile"]),
              settings["version"] as? Int == 2,
              settings["source"] as? String == source,
              settings["profile"] as? String == profile,
              let connectionData = FileManager.default.contents(atPath: connectionFile), connectionData.count <= 32768,
              let connection = try? JSONSerialization.jsonObject(with: connectionData) as? [String: Any],
              Set(connection.keys) == Set(["version", "token", "port", "publicKey", "extensionId", "extensionDirectory"]),
              connection["version"] as? Int == 2,
              let extensionID = connection["extensionId"] as? String,
              extensionID.range(of: "^[a-p]{32}$", options: .regularExpression) != nil
        else { throw AccessorFailure(.invalidInput) }
        return extensionID
    }
}
