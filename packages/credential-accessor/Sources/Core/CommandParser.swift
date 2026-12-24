import Foundation

public enum AccessorCommand: Equatable {
    case enroll(source: String, profile: String)
    case status(source: String, profile: String, verifyAccess: Bool)
    case recover(source: String, profile: String, route: RecoveryRoute? = nil, hyattBootstrap: Bool = false, installation: RecoveryInstallation? = nil)
    case migrate(source: String, profile: String)
}

/// Shape-only parsing. Name and profile validation happens in the operation so
/// `unsupported` and `invalid-input` are reported consistently.
public enum CommandParser {
    public static let usage = """
    usage: PersonalAssistantKeychainAccessor enroll SOURCE PROFILE
           PersonalAssistantKeychainAccessor status SOURCE PROFILE [--verify-access]
           PersonalAssistantKeychainAccessor recover SOURCE PROFILE [--browser chrome --human-policy allow|after-password]
           PersonalAssistantKeychainAccessor recover hyatt PROFILE [--hyatt-account bootstrap]
           PersonalAssistantKeychainAccessor migrate SOURCE PROFILE
    Exactly one status line is written to stdout. Supported sources are declared by
    the installed worker bundle. migrate is the only operation that may permit one
    macOS authorization prompt while moving a legacy credential.
    """

    public static func parse(_ arguments: [String]) throws -> AccessorCommand {
        guard let verb = arguments.first else { throw AccessorFailure(.invalidInput) }
        let rest = Array(arguments.dropFirst())
        switch verb {
        case "enroll":
            guard rest.count == 2 else { throw AccessorFailure(.invalidInput) }
            return .enroll(source: rest[0], profile: rest[1])
        case "recover":
            guard rest.count >= 2 else { throw AccessorFailure(.invalidInput) }
            let (installation, extra) = try RecoveryInstallation.split(source: rest[0], arguments: Array(rest.dropFirst(2)))
            // Hyatt has exactly one optional mode pair; no mode means bound.
            if rest[0] == "hyatt" {
                guard extra.isEmpty || extra == HyattRecoveryMode.bootstrapArguments else {
                    throw AccessorFailure(.invalidInput)
                }
                return .recover(source: rest[0], profile: rest[1], hyattBootstrap: !extra.isEmpty)
            }
            let route = try RecoveryRoute.parse(source: rest[0], arguments: extra)
            return .recover(source: rest[0], profile: rest[1], route: route, installation: installation)
        case "migrate":
            guard rest.count == 2 else { throw AccessorFailure(.invalidInput) }
            return .migrate(source: rest[0], profile: rest[1])
        case "status":
            guard rest.count == 2 || (rest.count == 3 && rest[2] == "--verify-access") else {
                throw AccessorFailure(.invalidInput)
            }
            return .status(source: rest[0], profile: rest[1], verifyAccess: rest.count == 3)
        default:
            throw AccessorFailure(.invalidInput)
        }
    }
}
