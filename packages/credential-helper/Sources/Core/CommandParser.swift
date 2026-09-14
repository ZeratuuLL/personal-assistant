import Foundation

public enum HelperCommand: Equatable {
    case enroll(source: String, profile: String)
    case status(source: String, profile: String, verifyAccess: Bool)
    case recover(source: String, profile: String, route: RecoveryRoute? = nil)
    case authorize(source: String, profile: String)
}

/// Shape-only parsing. Name and profile validation happens in the operation so
/// `unsupported` and `invalid-input` are reported consistently.
public enum CommandParser {
    public static let usage = """
    usage: PersonalAssistantHelper enroll SOURCE PROFILE
           PersonalAssistantHelper status SOURCE PROFILE [--verify-access]
           PersonalAssistantHelper recover SOURCE PROFILE [--browser chrome|firefox --human-policy allow|after-password]
           PersonalAssistantHelper authorize SOURCE PROFILE
    Exactly one status line is written to stdout. Supported sources are declared by
    the installed worker bundle. authorize is a maintenance step after a native
    helper upgrade: it permits the OS's normal Keychain authorization prompt once.
    """

    public static func parse(_ arguments: [String]) throws -> HelperCommand {
        guard let verb = arguments.first else { throw HelperFailure(.invalidInput) }
        let rest = Array(arguments.dropFirst())
        switch verb {
        case "enroll":
            guard rest.count == 2 else { throw HelperFailure(.invalidInput) }
            return .enroll(source: rest[0], profile: rest[1])
        case "recover":
            guard rest.count >= 2 else { throw HelperFailure(.invalidInput) }
            let route = try RecoveryRoute.parse(source: rest[0], arguments: Array(rest.dropFirst(2)))
            return .recover(source: rest[0], profile: rest[1], route: route)
        case "authorize":
            guard rest.count == 2 else { throw HelperFailure(.invalidInput) }
            return .authorize(source: rest[0], profile: rest[1])
        case "status":
            guard rest.count == 2 || (rest.count == 3 && rest[2] == "--verify-access") else {
                throw HelperFailure(.invalidInput)
            }
            return .status(source: rest[0], profile: rest[1], verifyAccess: rest.count == 3)
        default:
            throw HelperFailure(.invalidInput)
        }
    }
}
