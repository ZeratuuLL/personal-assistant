import Foundation

/// The same advisory lock the browser harness holds through its Python child:
/// `flock(LOCK_EX | LOCK_NB)` on `browser-profiles/.locks/SOURCE/PROFILE.lock`.
/// The file is stable and never unlinked; an active owner keeps it.
public final class ProfileLock {
    private let descriptor: Int32
    private var released = false

    private init(descriptor: Int32) { self.descriptor = descriptor }

    public static func acquire(_ layout: ProfileLayout) throws -> ProfileLock {
        try FileChecks.ensurePrivateDirectory(layout.locksDirectory)
        try FileChecks.ensurePrivateDirectory(layout.lockSourceDirectory)
        let descriptor = open(layout.lockFile, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else {
            throw AccessorFailure(errno == ELOOP ? .invalidInput : .failed)
        }
        var buffer = stat()
        guard fstat(descriptor, &buffer) == 0, (buffer.st_mode & S_IFMT) == S_IFREG,
              buffer.st_uid == getuid() else {
            close(descriptor)
            throw AccessorFailure(.invalidInput)
        }
        fchmod(descriptor, 0o600)
        if flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            let code = errno
            close(descriptor)
            throw AccessorFailure(code == EWOULDBLOCK ? .profileBusy : .failed)
        }
        // Owner PID is diagnostic metadata in the harness's format, never a busy flag.
        let record = "{\"version\":1,\"ownerPid\":\(getpid())}"
        ftruncate(descriptor, 0)
        lseek(descriptor, 0, SEEK_SET)
        _ = record.withCString { write(descriptor, $0, strlen($0)) }
        return ProfileLock(descriptor: descriptor)
    }

    public func release() {
        guard !released else { return }
        released = true
        flock(descriptor, LOCK_UN)
        close(descriptor)
    }
}
