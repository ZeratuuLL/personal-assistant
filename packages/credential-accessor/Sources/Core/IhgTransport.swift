import Foundation
import CoreFoundation
import CryptoKit

/// IHG owns its credential while using one explicitly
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

    /// Profile/route-only transport validation. No account binding is read:
    /// the selected profile chooses the credential, any session is usable.
    /// The selected connection must still match the route's connection digest.
    public func validateTransport(transport: ProfileLayout) throws {
        let connectionRoot = transport.profileDirectory + "/.hotel-browser-bridge"
        let connectionFile = connectionRoot + "/connection.json"
        try FileChecks.requireOwnedDirectory(connectionRoot)
        try FileChecks.requirePrivateOwnedRegularFile(connectionFile)
        guard let connectionData = FileManager.default.contents(atPath: connectionFile), connectionData.count <= 32768,
              let connection = try? JSONSerialization.jsonObject(with: connectionData) as? [String: Any],
              Set(connection.keys) == Set(["version", "token", "port", "publicKey", "extensionId", "extensionDirectory"]),
              connection["version"] as? Int == 2,
              let extensionID = connection["extensionId"] as? String,
              extensionID.range(of: "^[a-p]{32}$", options: .regularExpression) != nil,
              let token = connection["token"] as? String,
              token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let portNumber = connection["port"] as? NSNumber, CFGetTypeID(portNumber) != CFBooleanGetTypeID(),
              let port = connection["port"] as? Int, Double(port) == portNumber.doubleValue, (1024...65535).contains(port),
              Self.connectionDigest(extensionID: extensionID, port: port, token: token) == connectionDigest
        else { throw AccessorFailure(.invalidInput) }
    }

    /// Same tuple and encoding as the TypeScript route fingerprint:
    /// sha256(JSON.stringify([extensionId, port, token])). The validated
    /// character sets need no JSON escaping.
    static func connectionDigest(extensionID: String, port: Int, token: String) -> String {
        let encoded = "[\"" + extensionID + "\"," + String(port) + ",\"" + token + "\"]"
        return SHA256.hash(data: Data(encoded.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
