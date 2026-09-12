import Foundation

/// Every user-visible outcome. The single stdout line is exactly `rawValue`.
/// Exit code 0 is reserved for `enrolled` and `authenticated`; every other
/// status has its own non-zero code so a caller can never mistake an error for success.
public enum HelperStatus: String, CaseIterable {
    case enrolled
    case notEnrolled = "not-enrolled"
    case authenticated
    case vaultLocked = "vault-locked"
    case accessDenied = "access-denied"
    case invalidInput = "invalid-input"
    case unsupported
    case profileBusy = "profile-busy"
    case verificationRequired = "verification-required"
    case credentialRejected = "credential-rejected"
    case unknownPage = "unknown-page"
    case networkError = "network-error"
    case helperInvalid = "helper-invalid"
    case cancelled
    case failed

    public var exitCode: Int32 {
        switch self {
        case .enrolled, .authenticated: return 0
        case .failed: return 1
        case .invalidInput: return 2
        case .notEnrolled: return 3
        case .vaultLocked: return 4
        case .accessDenied: return 5
        case .unsupported: return 6
        case .profileBusy: return 7
        case .verificationRequired: return 8
        case .credentialRejected: return 9
        case .unknownPage: return 10
        case .networkError: return 11
        case .helperInvalid: return 12
        case .cancelled: return 13
        }
    }

    /// The only statuses a browser worker may report. Anything else is `failed`.
    public static let workerReportable: Set<HelperStatus> = [
        .authenticated, .verificationRequired, .credentialRejected, .unknownPage, .networkError, .failed,
    ]
}

/// Carries a status out of any operation, with an optional short diagnostic
/// note for stderr. Never carries secrets or raw OS errors.
public struct HelperFailure: Error, Equatable {
    public let status: HelperStatus
    public let note: String?
    public init(_ status: HelperStatus, note: String? = nil) {
        self.status = status
        self.note = note
    }
}
