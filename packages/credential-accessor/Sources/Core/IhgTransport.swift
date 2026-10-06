import Foundation
import CoreFoundation

/// IHG owns its credential and account binding while using one explicitly
/// selected Hotels extension transport. Both profile locks are held before a
/// Keychain read so recovery cannot race a route or installation change.
public struct IhgTransportRoute: Equatable {
    public let source: String
    public let profile: String
    public let connectionDigest: String

    public static func read(target: ProfileLayout) throws -> IhgTransportRoute {
        guard target.source == "ihg" else { throw AccessorFailure(.invalidInput) }
        let file = target.profileDirectory + "/.ihg-ordinary-route.json"
        try FileChecks.requirePrivateOwnedRegularFile(file)
        guard let data = FileManager.default.contents(atPath: file), data.count <= 4096,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == Set(["version", "source", "profile", "transport", "connectionDigest"]),
              object["version"] as? Int == 1, object["source"] as? String == target.source,
              object["profile"] as? String == target.profile,
              let digest = object["connectionDigest"] as? String,
              digest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let transport = object["transport"] as? [String: Any],
              Set(transport.keys) == Set(["source", "profile"]),
              transport["source"] as? String == "hilton", let profile = transport["profile"] as? String
        else { throw AccessorFailure(.invalidInput) }
        return IhgTransportRoute(source: "hilton", profile: try Naming.validateProfile(profile), connectionDigest: digest)
    }

    public func layout(deviceRoot: String) throws -> ProfileLayout {
        let result = ProfileLayout(deviceRoot: deviceRoot, source: source, profile: profile)
        try result.validate(); return result
    }

    public func validateAccountBinding(target: ProfileLayout, transport: ProfileLayout) throws {
        let bindingFile = target.profileDirectory + "/.ihg-ordinary-account.json"
        let connectionRoot = transport.profileDirectory + "/.hotel-browser-bridge"
        let connectionFile = connectionRoot + "/connection.json"
        try FileChecks.requirePrivateOwnedRegularFile(bindingFile)
        try FileChecks.requireOwnedDirectory(connectionRoot)
        try FileChecks.requirePrivateOwnedRegularFile(connectionFile)
        guard let data = FileManager.default.contents(atPath: bindingFile), data.count <= 4096,
              let binding = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(binding.keys) == Set(["version", "source", "profile", "connectionDigest", "installationId", "establishedAt", "salt", "identityDigest"]),
              binding["version"] as? Int == 1, binding["source"] as? String == target.source,
              binding["profile"] as? String == target.profile,
              binding["connectionDigest"] as? String == connectionDigest,
              let installation = binding["installationId"] as? String,
              installation.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let salt = binding["salt"] as? String, salt.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let identity = binding["identityDigest"] as? String, identity.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let establishedAt = binding["establishedAt"] as? NSNumber,
              CFGetTypeID(establishedAt) != CFBooleanGetTypeID(), establishedAt.int64Value > 0,
              let connectionData = FileManager.default.contents(atPath: connectionFile), connectionData.count <= 32768,
              let connection = try? JSONSerialization.jsonObject(with: connectionData) as? [String: Any],
              Set(connection.keys) == Set(["version", "token", "port", "publicKey", "extensionId", "extensionDirectory"]),
              connection["version"] as? Int == 2
        else { throw AccessorFailure(.invalidInput) }
    }
}
