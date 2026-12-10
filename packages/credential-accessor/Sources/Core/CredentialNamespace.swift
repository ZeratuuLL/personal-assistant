import Foundation

public enum CredentialNamespace {
    public static let service = "personal-assistant.credential"

    public static func account(source: String, profile: String) -> String {
        precondition(Naming.isValidName(source) && Naming.isValidProfile(profile))
        return source + "/" + profile
    }

    public static func decodeAccount(_ value: String) throws -> (source: String, profile: String) {
        let parts = value.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2 else { throw AccessorFailure(.invalidInput) }
        let source = String(parts[0]), profile = String(parts[1])
        _ = try Naming.validateSourceSyntax(source)
        _ = try Naming.validateProfile(profile)
        guard account(source: source, profile: profile) == value else { throw AccessorFailure(.invalidInput) }
        return (source, profile)
    }
}
