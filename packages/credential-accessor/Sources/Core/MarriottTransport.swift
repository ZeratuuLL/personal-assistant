import Foundation
import CoreFoundation

/// Marriott owns its credential and account binding while using one explicitly
/// selected Hotels extension transport. Both profile locks are held before a
/// Keychain read so recovery cannot race a route or installation change.
public struct MarriottTransportRoute: Equatable {
    public let source: String
    public let profile: String

    public static func read(target: ProfileLayout) throws -> MarriottTransportRoute {
        guard target.source == "marriott" else { throw AccessorFailure(.invalidInput) }
        let file = target.profileDirectory + "/.marriott-public-route.json"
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
        return MarriottTransportRoute(source: "hilton", profile: try Naming.validateProfile(profileValue))
    }

    public func layout(deviceRoot: String) throws -> ProfileLayout {
        let result = ProfileLayout(deviceRoot: deviceRoot, source: source, profile: profile)
        try result.validate()
        return result
    }

    public func validateState(target: ProfileLayout, transport: ProfileLayout) throws {
        let bindingFile = target.profileDirectory + "/.marriott-account-binding.json"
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
        guard FileChecks.status(bindingFile) != nil else { return }
        try FileChecks.requirePrivateOwnedRegularFile(bindingFile)
        guard let bindingData = FileManager.default.contents(atPath: bindingFile), bindingData.count <= 4096,
              let binding = try? JSONSerialization.jsonObject(with: bindingData) as? [String: Any],
              Set(binding.keys) == Set(["version", "source", "profile", "transport", "salt", "identityDigest", "establishedAt"]),
              binding["version"] as? Int == 1, binding["source"] as? String == target.source,
              binding["profile"] as? String == target.profile,
              let selected = binding["transport"] as? [String: Any],
              Set(selected.keys) == Set(["source", "profile", "extensionId"]),
              selected["source"] as? String == source, selected["profile"] as? String == profile,
              selected["extensionId"] as? String == extensionID,
              let salt = binding["salt"] as? String, salt.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let digest = binding["identityDigest"] as? String, digest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let establishedAt = binding["establishedAt"] as? NSNumber,
              CFGetTypeID(establishedAt) != CFBooleanGetTypeID(), establishedAt.int64Value > 0
        else { throw AccessorFailure(.invalidInput) }
    }
}
