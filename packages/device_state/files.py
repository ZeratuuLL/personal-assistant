"""Small filesystem boundary for device state. Never include file contents in errors."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile

from filelock import FileLock, Timeout


class StateError(Exception):
    pass


def device_root():
    home = Path.home()
    if sys.platform == 'darwin':
        base = home / 'Library' / 'Application Support'
    elif sys.platform == 'win32':
        base = Path(os.environ.get('LOCALAPPDATA', home / 'AppData' / 'Local'))
    else:
        base = Path(os.environ.get('XDG_DATA_HOME', home / '.local' / 'share'))
    return base / 'Personal Assistant'


def outside_checkout(path):
    path = Path(path)
    if not path.is_absolute():
        raise StateError('Device storage must use an absolute path outside Git checkouts.')
    resolved = path.resolve()
    for parent in (resolved, *resolved.parents):
        if os.path.lexists(parent / '.git'):
            raise StateError('Device storage cannot be inside a Git checkout. Choose a device directory outside repositories.')
    return path


def owned(path, directory=False):
    info = Path(path).lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if not expected(info.st_mode) or (hasattr(os, 'getuid') and info.st_uid != os.getuid()):
        raise StateError('Saved state has an unsafe type, link, or owner. Preserve it and repair its location/ownership before retrying.')
    return info


def private_directory(path, *, boundary=None):
    path = Path(path)
    boundary = Path(boundary) if boundary else path
    if not path.is_relative_to(boundary):
        raise StateError('Invalid private storage path.')
    # Check existing ancestors for links before mkdir can follow one.
    current = boundary
    parts = [boundary]
    for part in path.relative_to(boundary).parts:
        current /= part
        parts.append(current)
    for entry in parts:
        if os.path.lexists(entry):
            owned(entry, directory=True)
        else:
            entry.mkdir(parents=True, exist_ok=True, mode=0o700)
            owned(entry, directory=True)
        entry.chmod(0o700)
    return path


def read_private(path, limit=16 * 1024 * 1024):
    path = Path(path)
    owned(path)
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    fd = os.open(path, flags)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_size > limit
                or (hasattr(os, 'getuid') and info.st_uid != os.getuid())
                or (os.name != 'nt' and info.st_mode & 0o077)):
            raise StateError('Saved state must be an owner-only regular file of bounded size. Repair permissions before retrying.')
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise StateError('Saved state exceeds the supported size; preserve it and inspect its location.')
        return data


def read_json(path):
    try:
        return json.loads(read_private(path))
    except (ValueError, UnicodeError):
        raise StateError('Saved state is malformed. Preserve it and resolve the file before retrying.') from None


def sync_directory(path):
    if os.name == 'nt':
        return
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_write(path, data):
    path = Path(path)
    owned(path.parent, directory=True)
    if os.path.lexists(path):
        owned(path)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix='.pending-')
    try:
        with os.fdopen(fd, 'wb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        if os.path.lexists(temporary):
            os.unlink(temporary)


def write_json(path, value):
    atomic_write(path, (json.dumps(value, indent=2) + '\n').encode())


def digest(data):
    return hashlib.sha256(data).hexdigest()


@contextmanager
def locked(path):
    path = Path(path)
    owned(path.parent, directory=True)
    if os.path.lexists(path):
        owned(path)
    lock = FileLock(path, timeout=0, mode=0o600)
    try:
        lock.acquire()
    except Timeout:
        raise StateError('Saved state is busy in another process. Retry after that operation finishes.') from None
    try:
        yield
    finally:
        lock.release()


def checkout_roots(repository, extra=None):
    repository = Path(repository).resolve()
    roots = [repository]
    try:
        result = subprocess.run(['git', '-C', str(repository), 'rev-parse',
                                 '--path-format=absolute', '--git-common-dir'],
                                capture_output=True, text=True, timeout=5, check=False)
        if result.returncode == 0:
            common = Path(result.stdout.strip())
            if common.is_absolute() and common.name == '.git' and common.is_dir() and not common.is_symlink():
                roots.append(common.parent.resolve())
            elif not extra:
                raise StateError('This repository has an unsupported Git layout. Run bin/device-state migrate-slack --from OLD_CHECKOUT to select the old state explicitly.')
        elif os.path.lexists(repository / '.git'):
            raise StateError('Cannot resolve this checkout’s Git metadata. Repair Git access before migrating saved state.')
    except (OSError, subprocess.TimeoutExpired):
        raise StateError('Cannot resolve the repository storage location. Check Git availability and retry.') from None
    if extra:
        extra = Path(extra)
        if not extra.is_absolute() or not extra.is_dir():
            raise StateError('The old checkout must be an existing absolute directory.')
        roots.append(extra.resolve())
    return list(dict.fromkeys(roots))
