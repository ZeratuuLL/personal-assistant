import Foundation
import CoreFoundation
import Security

/// Protocol between the immutable native accessor and the replaceable worker bundle.
public enum AccessorProtocol {
    public static let version = 4
}

public enum BundleVerdict: Equatable {
    case signed
    case adHoc
    case unsigned
    case invalid
    case wrongIdentifier
}

public struct SignatureReport {
    public let verdict: BundleVerdict
    /// DER of the leaf certificate; nil for ad-hoc, unsigned, or invalid code.
    public let leafCertificate: Data?
}

public enum CodeSigning {
    public static let accessorIdentifier = "com.personal-assistant.keychain-accessor"
    public static let workerIdentifier = "com.personal-assistant.credential-worker"

    /// Validates a bundle's signature and sealed resources with the OS, then
    /// requires the expected identifier. Reports the signer's leaf certificate.
    public static func report(bundleAt url: URL, expectedIdentifier: String) -> SignatureReport {
        var staticCode: SecStaticCode?
        guard SecStaticCodeCreateWithPath(url as CFURL, SecCSFlags(), &staticCode) == errSecSuccess,
              let code = staticCode else { return SignatureReport(verdict: .invalid, leafCertificate: nil) }
        let checkFlags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate)
        let validity = SecStaticCodeCheckValidityWithErrors(code, checkFlags, nil, nil)
        if validity == errSecCSUnsigned { return SignatureReport(verdict: .unsigned, leafCertificate: nil) }
        guard validity == errSecSuccess else { return SignatureReport(verdict: .invalid, leafCertificate: nil) }

        var informationRef: CFDictionary?
        let infoFlags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard SecCodeCopySigningInformation(code, infoFlags, &informationRef) == errSecSuccess,
              let information = informationRef as? [String: Any] else {
            return SignatureReport(verdict: .invalid, leafCertificate: nil)
        }
        guard information[kSecCodeInfoIdentifier as String] as? String == expectedIdentifier else {
            return SignatureReport(verdict: .wrongIdentifier, leafCertificate: nil)
        }
        let flagBits = (information[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        let certificates = information[kSecCodeInfoCertificates as String] as? [SecCertificate] ?? []
        if flagBits & SecCodeSignatureFlags.adhoc.rawValue != 0 || certificates.isEmpty {
            return SignatureReport(verdict: .adHoc, leafCertificate: nil)
        }
        let leaf = SecCertificateCopyData(certificates[0]) as Data
        return SignatureReport(verdict: .signed, leafCertificate: leaf)
    }

    public static func inspect(bundleAt url: URL, expectedIdentifier: String = accessorIdentifier) -> BundleVerdict {
        report(bundleAt: url, expectedIdentifier: expectedIdentifier).verdict
    }

    /// Same signer means byte-identical leaf certificate DER on both sides. Two
    /// ad-hoc signatures match only when a test explicitly allows ad-hoc bundles.
    public static func sameSigner(_ first: Data?, _ second: Data?, allowAdHoc: Bool) -> Bool {
        switch (first, second) {
        case let (left?, right?): return left == right
        case (nil, nil): return allowAdHoc
        default: return false
        }
    }
}

enum PropertyList {
    static func read(_ path: String) throws -> [String: Any] {
        guard let data = FileManager.default.contents(atPath: path), data.count <= 65536,
              let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
        else { throw AccessorFailure(.accessorInvalid, note: "unreadable Info.plist") }
        return plist
    }
}

/// The immutable native application: `Contents/MacOS/PersonalAssistantKeychainAccessor`
/// and a static `Contents/Info.plist`. It contains no worker files, so routine
/// worker updates never change its code directory hash.
public struct AccessorBundle {
    public static let protocolVersionKey = "PAAccessorProtocolVersion"

    public let bundleURL: URL
    public let expectedIdentifier: String

    public init(bundleURL: URL, expectedIdentifier: String = CodeSigning.accessorIdentifier) {
        self.bundleURL = bundleURL
        self.expectedIdentifier = expectedIdentifier
    }

    public var infoPlistPath: String { bundleURL.path + "/Contents/Info.plist" }

    /// Locates the `.app` containing the running executable; a bare binary is invalid.
    public static func current(expectedIdentifier: String = CodeSigning.accessorIdentifier) throws -> AccessorBundle {
        guard let executable = Bundle.main.executableURL?.resolvingSymlinksInPath() else {
            throw AccessorFailure(.accessorInvalid, note: "accessor executable path unavailable")
        }
        let macOS = executable.deletingLastPathComponent()
        let contents = macOS.deletingLastPathComponent()
        let bundle = contents.deletingLastPathComponent()
        guard macOS.lastPathComponent == "MacOS", contents.lastPathComponent == "Contents",
              bundle.pathExtension == "app" else {
            throw AccessorFailure(.accessorInvalid, note: "helper is not running from an application bundle")
        }
        return AccessorBundle(bundleURL: bundle, expectedIdentifier: expectedIdentifier)
    }

    /// The fixed sibling worker bundle next to this accessor. Never caller-selected.
    public var siblingWorker: WorkerBundle {
        WorkerBundle(bundleURL: bundleURL.deletingLastPathComponent().appendingPathComponent(WorkerBundle.bundleName))
    }

    /// Validates this bundle's own signature and identifier. Returns the leaf
    /// certificate, which is nil only for an explicitly permitted ad-hoc build.
    public func validateSelf(allowAdHoc: Bool = false) throws -> Data? {
        let report = CodeSigning.report(bundleAt: bundleURL, expectedIdentifier: expectedIdentifier)
        switch report.verdict {
        case .signed: break
        case .adHoc where allowAdHoc: break
        default: throw AccessorFailure(.accessorInvalid, note: "accessor bundle signature: \(report.verdict)")
        }
        return report.leafCertificate
    }
}

/// What the signed worker declares about itself in `Contents/Info.plist`.
public struct WorkerManifest: Equatable {
    public let sources: Set<String>
    public let minimumProtocol: Int
    public let maximumProtocol: Int

    public var supportsThisAccessor: Bool {
        minimumProtocol <= AccessorProtocol.version && AccessorProtocol.version <= maximumProtocol
    }
}

/// The replaceable worker bundle: `Contents/MacOS/node` (its own sealed Node
/// binary), `Contents/Resources/worker/entry.js` with dependencies, and a plist
/// declaring `PAWorkerSources` plus the accessor protocol range it supports.
public struct WorkerBundle {
    public static let bundleName = "PersonalAssistantWorker.app"
    public static let executableName = "node"
    public static let sourcesKey = "PAWorkerSources"
    public static let minimumProtocolKey = "PAWorkerAccessorProtocolMinimum"
    public static let maximumProtocolKey = "PAWorkerAccessorProtocolMaximum"

    public let bundleURL: URL

    public init(bundleURL: URL) { self.bundleURL = bundleURL }

    public var infoPlistPath: String { bundleURL.path + "/Contents/Info.plist" }
    public var nodeExecutable: String { bundleURL.path + "/Contents/MacOS/" + Self.executableName }
    public var workerDirectory: String { bundleURL.path + "/Contents/Resources/worker" }
    public var entry: String { workerDirectory + "/entry.js" }

    /// Reads the declared manifest. No signature check; names only.
    public func manifest() throws -> WorkerManifest {
        let plist = try PropertyList.read(infoPlistPath)
        guard plist["CFBundleExecutable"] as? String == Self.executableName else {
            throw AccessorFailure(.accessorInvalid, note: "worker CFBundleExecutable must be \(Self.executableName)")
        }
        guard let minimum = (plist[Self.minimumProtocolKey] as? NSNumber)?.intValue,
              let maximum = (plist[Self.maximumProtocolKey] as? NSNumber)?.intValue,
              minimum >= 1, maximum >= minimum else {
            throw AccessorFailure(.accessorInvalid, note: "worker protocol range missing or malformed")
        }
        guard let names = plist[Self.sourcesKey] as? [String], !names.isEmpty, names.count <= 32,
              names.allSatisfy(Naming.isValidName) else {
            throw AccessorFailure(.accessorInvalid, note: "worker source list missing or malformed")
        }
        return WorkerManifest(sources: Set(names), minimumProtocol: minimum, maximumProtocol: maximum)
    }

    /// Worker capability for explicit Hyatt bootstrap, declared in the sealed
    /// `worker/manifest.json`. Call only after `validate`. Older workers infer
    /// bootstrap from files, so they must never receive bootstrap credentials.
    public static let hyattBootstrapRecovery = "ordinary-extension-v3"
    public func requireHyattBootstrapSupport() throws {
        let file = workerDirectory + "/manifest.json"
        do { try FileChecks.requireOwnedRegularFile(file) } catch {
            throw AccessorFailure(.accessorInvalid, note: "worker lacks Hyatt bootstrap capability")
        }
        guard let data = FileManager.default.contents(atPath: file), data.count <= 4096,
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              manifest["hotelHyattRecovery"] as? String == Self.hyattBootstrapRecovery
        else { throw AccessorFailure(.accessorInvalid, note: "worker lacks Hyatt bootstrap capability") }
    }

    /// Additive capability, checked only for explicitly routed joint recovery.
    /// This manifest is covered by the worker seal already verified by validate().
    public func requireJointRecoverySupport() throws {
        let file = workerDirectory + "/manifest.json"
        try FileChecks.requireOwnedRegularFile(file)
        guard let data = FileManager.default.contents(atPath: file), data.count <= 4096,
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = manifest["jointRecovery"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1 else {
            throw AccessorFailure(.accessorInvalid, note: "worker lacks joint recovery capability")
        }
    }

    /// Additive capability for the pinned prepared credential route
    /// (`--credential prepared`), checked before any lock or Keychain read. A
    /// worker without it never receives a prepared invocation and never falls
    /// back to a legacy delivery: `accessor-update-required`.
    public func requirePreparedRecoverySupport() throws {
        let file = workerDirectory + "/manifest.json"
        let missing = AccessorFailure(.accessorUpdateRequired, note: "worker lacks prepared recovery capability")
        do { try FileChecks.requireOwnedRegularFile(file) } catch { throw missing }
        guard let data = FileManager.default.contents(atPath: file), data.count <= 4096,
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = manifest["preparedRecovery"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1 else { throw missing }
    }

    /// Cheap, unvalidated source list for an early `unsupported` decision.
    public func declaredSources() -> Set<String>? {
        (try? manifest())?.sources
    }

    /// Full validation before any credential use: OS signature and sealed
    /// resources, fixed identifier, same signer as the accessor, declared protocol
    /// range containing this accessor's version, and a safe owned Node executable.
    public func validate(signer: Data?, allowAdHoc: Bool = false) throws -> WorkerManifest {
        let report = CodeSigning.report(bundleAt: bundleURL, expectedIdentifier: CodeSigning.workerIdentifier)
        switch report.verdict {
        case .signed: break
        case .adHoc where allowAdHoc: break
        default: throw AccessorFailure(.accessorInvalid, note: "worker bundle signature: \(report.verdict)")
        }
        guard CodeSigning.sameSigner(signer, report.leafCertificate, allowAdHoc: allowAdHoc) else {
            throw AccessorFailure(.accessorInvalid, note: "worker signer differs from accessor signer")
        }
        let manifest = try manifest()
        guard manifest.supportsThisAccessor else {
            throw AccessorFailure(.accessorInvalid, note: "worker supports accessor protocol \(manifest.minimumProtocol)...\(manifest.maximumProtocol); this accessor is \(AccessorProtocol.version)")
        }
        do {
            try FileChecks.requireOwnedDirectory(bundleURL.path)
            try FileChecks.requireOwnedDirectory(bundleURL.path + "/Contents")
            try FileChecks.requireOwnedDirectory(bundleURL.path + "/Contents/MacOS")
            try FileChecks.requireOwnedDirectory(bundleURL.path + "/Contents/Resources")
            try FileChecks.requireOwnedDirectory(workerDirectory)
            try FileChecks.requireOwnedRegularFile(entry)
            try FileChecks.requireOwnedRegularFile(nodeExecutable)
        } catch { throw AccessorFailure(.accessorInvalid, note: "worker files missing, symlinked, or not owned") }
        guard access(nodeExecutable, X_OK) == 0 else {
            throw AccessorFailure(.accessorInvalid, note: "worker node executable is not executable")
        }
        return manifest
    }
}
