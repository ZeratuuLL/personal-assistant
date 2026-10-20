import Foundation
import CoreFoundation

/// Hyatt owns its credential and account state and uses the shared hotels
/// connection like every other hotel source. Its account binding names that
/// neutral connection and the current extension; it is checked while both
/// profile locks are held, before Keychain is read.
public enum HyattAccount {
    static func bindingFile(target: ProfileLayout) -> String {
        target.profileDirectory + "/.hyatt-account-binding.json"
    }

    /// Bound recovery, the default when no mode argument is given. Defense in
    /// depth for direct accessor callers: require the Hyatt-owned account
    /// binding naming the shared connection and its current extension. A
    /// missing binding is never bootstrap permission here.
    public static func validateBinding(target: ProfileLayout, bridge: ProfileLayout, extensionID: String) throws {
        guard target.source == "hyatt" else { throw AccessorFailure(.invalidInput) }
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
              selected["source"] as? String == bridge.source,
              selected["profile"] as? String == bridge.profile,
              selected["extensionId"] as? String == extensionID,
              let salt = binding["salt"] as? String, salt.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let digest = binding["identityDigest"] as? String, digest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let establishedAt = binding["establishedAt"] as? NSNumber,
              CFGetTypeID(establishedAt) != CFBooleanGetTypeID(), establishedAt.int64Value > 0
        else { throw AccessorFailure(.invalidInput) }
    }

    /// Explicit first-login bootstrap (`--hyatt-account bootstrap`). Under both
    /// locks the shared connection must be valid (checked by the caller) and the
    /// binding path must be provably absent (ENOENT). Any entry there, including a
    /// malformed file or a dangling symlink, and any other lstat failure refuses
    /// before Keychain. Only the worker may publish the first binding.
    public static func validateBootstrapState(target: ProfileLayout) throws {
        guard target.source == "hyatt", FileChecks.isAbsent(Self.bindingFile(target: target)) else {
            throw AccessorFailure(.invalidInput)
        }
    }
}
