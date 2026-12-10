import Foundation

/// Source names: 1–32 lowercase letters, digits, underscores, or hyphens. A profile
/// alias is one or more such segments joined by single dots, 1–32 bytes in all.
/// The native accessor is source-agnostic: the signed worker declares which sources
/// it supports, so adding a source never requires a native rebuild.
public enum Naming {
    public static func isValidName(_ name: String) -> Bool {
        let bytes = Array(name.utf8)
        guard !bytes.isEmpty, bytes.count <= 32 else { return false }
        return bytes.allSatisfy { byte in
            (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || byte == 0x5f || byte == 0x2d
        }
    }

    /// Profile aliases only; source names take no dots. Splitting on the dot byte
    /// leaves an empty segment for a leading, trailing, or doubled dot.
    public static func isValidProfile(_ profile: String) -> Bool {
        let bytes = Array(profile.utf8)
        guard !bytes.isEmpty, bytes.count <= 32 else { return false }
        return bytes.split(separator: 0x2e, omittingEmptySubsequences: false).allSatisfy { segment in
            isValidName(String(decoding: segment, as: UTF8.self))
        }
    }

    /// Malformed source names are `invalid-input`.
    public static func validateSourceSyntax(_ source: String) throws -> String {
        guard isValidName(source) else { throw AccessorFailure(.invalidInput) }
        return source
    }

    /// Well-formed sources the worker does not declare are `unsupported`.
    public static func requireSupported(_ source: String, in supported: Set<String>) throws {
        guard supported.contains(source) else {
            throw AccessorFailure(.unsupported, note: "source '\(source)' is not declared by the installed worker")
        }
    }

    public static func validateSource(_ source: String, supported: Set<String>) throws -> String {
        let source = try validateSourceSyntax(source)
        try requireSupported(source, in: supported)
        return source
    }

    public static func validateProfile(_ profile: String) throws -> String {
        guard isValidProfile(profile) else { throw AccessorFailure(.invalidInput) }
        return profile
    }
}

public enum Account {
    /// Canonical home from the passwd database, never from caller-controlled environment.
    public static func homeDirectory() throws -> String {
        guard let entry = getpwuid(getuid()), let directory = entry.pointee.pw_dir else {
            throw AccessorFailure(.failed)
        }
        let path = String(cString: directory)
        guard path.hasPrefix("/"), !path.contains("/../") else { throw AccessorFailure(.failed) }
        return path
    }
}

public enum FileChecks {
    public static func status(_ path: String) -> stat? {
        var buffer = stat()
        return lstat(path, &buffer) == 0 ? buffer : nil
    }

    /// True only when lstat proves no entry exists (ENOENT). Any entry, including
    /// a dangling symlink, and any other failure such as EACCES or ENOTDIR is
    /// not absence.
    public static func isAbsent(_ path: String) -> Bool {
        var buffer = stat()
        return lstat(path, &buffer) == -1 && errno == ENOENT
    }

    static func isType(_ buffer: stat, _ type: mode_t) -> Bool { (buffer.st_mode & S_IFMT) == type }

    /// A real directory (not a symlink) owned by the current user.
    public static func requireOwnedDirectory(_ path: String) throws {
        guard let buffer = status(path), isType(buffer, S_IFDIR), buffer.st_uid == getuid() else {
            throw AccessorFailure(.invalidInput)
        }
    }

    /// A real regular file (not a symlink) owned by the current user.
    public static func requireOwnedRegularFile(_ path: String) throws {
        guard let buffer = status(path), isType(buffer, S_IFREG), buffer.st_uid == getuid() else {
            throw AccessorFailure(.invalidInput)
        }
    }

    public static func requirePrivateOwnedRegularFile(_ path: String) throws {
        guard let buffer = status(path), isType(buffer, S_IFREG), buffer.st_uid == getuid(),
              (buffer.st_mode & 0o077) == 0 else { throw AccessorFailure(.invalidInput) }
    }

    /// Any real regular file (not a symlink); ownership is not required (system node builds).
    public static func requireRegularFile(_ path: String) throws {
        guard let buffer = status(path), isType(buffer, S_IFREG) else { throw AccessorFailure(.invalidInput) }
    }

    /// Creates a private directory, or verifies an existing one is a real owned directory.
    public static func ensurePrivateDirectory(_ path: String) throws {
        if status(path) != nil {
            try requireOwnedDirectory(path)
            return
        }
        guard mkdir(path, 0o700) == 0 || errno == EEXIST else { throw AccessorFailure(.failed) }
        chmod(path, 0o700)
        try requireOwnedDirectory(path)
    }
}

/// Device-local layout shared with the browser harness. All paths derive from the
/// canonical home plus validated names; callers never supply paths.
public struct ProfileLayout: Equatable {
    public let deviceRoot: String
    public let source: String
    public let profile: String

    public init(deviceRoot: String, source: String, profile: String) {
        self.deviceRoot = deviceRoot
        self.source = source
        self.profile = profile
    }

    public static func standard(home: String, source: String, profile: String) -> ProfileLayout {
        ProfileLayout(deviceRoot: home + "/Library/Application Support/Personal Assistant/browser-profiles",
                      source: source, profile: profile)
    }

    public var sourceDirectory: String { deviceRoot + "/" + source }
    public var profileDirectory: String { sourceDirectory + "/" + profile }
    public var bindingFile: String { profileDirectory + "/.harness-profile.json" }
    public var locksDirectory: String { deviceRoot + "/.locks" }
    public var lockSourceDirectory: String { locksDirectory + "/" + source }
    public var lockFile: String { lockSourceDirectory + "/" + profile + ".lock" }

    /// The profile must already exist (the harness creates it) with a matching binding.
    public func validate() throws {
        for directory in [deviceRoot, sourceDirectory, profileDirectory] {
            try FileChecks.requireOwnedDirectory(directory)
        }
        try FileChecks.requireOwnedRegularFile(bindingFile)
        guard let data = FileManager.default.contents(atPath: bindingFile), data.count <= 4096,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["version"] as? Int == 1,
              object["source"] as? String == source,
              object["profile"] as? String == profile
        else { throw AccessorFailure(.invalidInput) }
    }
}
