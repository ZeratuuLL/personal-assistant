import Foundation

/// Marriott owns its credential while using one explicitly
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

    /// Profile/route-only validation. Any account binding file is ignored.
    public func validateState(target: ProfileLayout, transport: ProfileLayout) throws {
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
    }
}
