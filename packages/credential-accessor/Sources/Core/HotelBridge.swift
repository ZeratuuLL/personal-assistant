import Foundation
import CoreFoundation

/// The one provider-neutral Hotels extension connection that every hotel
/// source's same-name profile uses directly:
/// `browser-profiles/hotels/PROFILE/.hotel-browser-bridge`. Hotel credentials
/// stay target-owned. Recovery holds the target lock, then this shared lock, and
/// validates the connection before any Keychain read. No source is privileged
/// and no route selects the connection.
public enum HotelBridge {
    public static let namespace = "hotels"
    public static let sources: Set<String> = ["hilton", "ihg", "marriott", "hyatt"]

    /// The shared layout for the target's profile name. It must already exist
    /// with a `.harness-profile.json` naming the `hotels` namespace.
    public static func layout(target: ProfileLayout) throws -> ProfileLayout {
        let result = ProfileLayout(deviceRoot: target.deviceRoot, source: namespace, profile: target.profile)
        try result.validate()
        return result
    }

    /// Under both locks: the owned bridge directory, a private bounded
    /// `hotel.json` naming this neutral profile, and a private bounded v2
    /// `connection.json`. No account binding is read. Returns the extension ID.
    @discardableResult
    public static func validate(_ bridge: ProfileLayout, installation: RecoveryInstallation? = nil) throws -> String {
        try connection(bridge, installation: installation).0
    }
    public static func validatedBytes(_ bridge: ProfileLayout, installation: RecoveryInstallation) throws -> Data {
        try connection(bridge, installation: installation).1
    }
    private static func connection(_ bridge: ProfileLayout, installation: RecoveryInstallation?) throws -> (String, Data) {
        guard bridge.source == namespace else { throw AccessorFailure(.invalidInput) }
        let connectionRoot = bridge.profileDirectory + (installation == nil ? "/.hotel-browser-bridge" : "/.hotel-browser-bridge-joint")
        let settingsFile = connectionRoot + "/hotel.json"
        let connectionFile = connectionRoot + "/connection.json"
        try FileChecks.requireOwnedDirectory(connectionRoot)
        try FileChecks.requirePrivateOwnedRegularFile(settingsFile)
        try FileChecks.requirePrivateOwnedRegularFile(connectionFile)
        guard let settingsData = FileManager.default.contents(atPath: settingsFile), settingsData.count <= 4096,
              let settings = try? JSONSerialization.jsonObject(with: settingsData) as? [String: Any],
              Set(settings.keys) == Set(["version", "source", "profile"]),
              settings["version"] as? Int == 2,
              settings["source"] as? String == namespace,
              settings["profile"] as? String == bridge.profile,
              let connectionData = FileManager.default.contents(atPath: connectionFile), connectionData.count <= 32768,
              let connection = try? JSONSerialization.jsonObject(with: connectionData) as? [String: Any],
              Set(connection.keys) == Set(["version", "token", "port", "publicKey", "extensionId", "extensionDirectory"]),
              connection["version"] as? Int == 2,
              let extensionID = connection["extensionId"] as? String,
              extensionID.range(of: "^[a-p]{32}$", options: .regularExpression) != nil,
              let token = connection["token"] as? String,
              token.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let portNumber = connection["port"] as? NSNumber, CFGetTypeID(portNumber) != CFBooleanGetTypeID(),
              let port = connection["port"] as? Int, Double(port) == portNumber.doubleValue, (1024...65535).contains(port)
        else { throw AccessorFailure(.invalidInput) }
        if let installation = installation, extensionID != installation.extensionID { throw AccessorFailure(.invalidInput) }
        return (extensionID, connectionData)
    }
}
