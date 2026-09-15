"""Small filesystem boundary for device state. Never include file contents in errors."""
from contextlib import contextmanager
from dataclasses import dataclass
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


class BusyStateError(StateError):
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
    home = Path.home().resolve()
    for parent in (resolved, *resolved.parents):
        if parent == home:
            break  # A home/dotfiles repository does not own device application data.
        if os.path.lexists(parent / '.git'):
            raise StateError('Device storage cannot be inside a Git checkout. Choose a device directory outside repositories.')
    return path


def owned(path, directory=False):
    info = Path(path).lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if not expected(info.st_mode) or (hasattr(os, 'getuid') and info.st_uid != os.getuid()):
        raise StateError(f'Saved state at {path} has an unsafe type, link, or owner. Preserve it and repair its location/ownership before retrying.')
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


def read_private(path, limit=16 * 1024 * 1024, *, require_private=True):
    path = Path(path)
    owned(path)
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0)
    fd = os.open(path, flags)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_size > limit
                or (hasattr(os, 'getuid') and info.st_uid != os.getuid())
                or (require_private and os.name != 'nt' and info.st_mode & 0o077)):
            raise StateError(f'Saved state at {path} must be an owned regular file of bounded size; credentials must be owner-only. Repair permissions or move unrelated oversized data aside before retrying.')
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise StateError(f'Saved state at {path} exceeds the supported size; preserve it and move unrelated data aside before retrying.')
        return data


def read_json(path):
    try:
        return json.loads(read_private(path))
    except (ValueError, UnicodeError):
        raise StateError(f'Saved state at {path} is malformed. Preserve it and resolve the file before retrying.') from None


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
        raise BusyStateError(f'Saved state is busy in another process at {path}. Retry after that operation finishes.') from None
    try:
        yield
    finally:
        lock.release()


@dataclass(frozen=True)
class CheckoutDiscovery:
    roots: tuple
    primary: Path | None = None
    warning: str | None = None

    def report(self):
        value = {'status': 'incomplete' if self.warning else 'complete',
                 'primary_checkout': str(self.primary) if self.primary else None}
        if self.warning:
            value['message'] = self.warning
        return value


def _checkout_git_target(checkout):
    marker = checkout / '.git'
    if marker.is_symlink():
        return None
    if marker.is_dir():
        return marker.resolve()
    if marker.is_file() and marker.stat().st_size <= 16384:
        value = marker.read_text().strip()
        if value.startswith('gitdir: ') and '\n' not in value:
            return (checkout / value[8:]).resolve()
    return None


def discover_checkouts(repository, extra=None):
    repository = Path(repository).resolve()
    roots = [repository]
    if extra is not None:
        extra = Path(extra)
        if not extra.is_absolute() or not extra.is_dir():
            raise StateError('The old checkout must be an existing absolute directory.')
        owned(extra, directory=True)
        roots.append(extra.resolve())

    def unavailable():
        return CheckoutDiscovery(tuple(dict.fromkeys(roots)), warning=(
            f'Legacy checkout discovery is unavailable for {repository}. Current and explicitly selected roots are still checked. '
            'Repair Git access or use bin/device-state migrate-slack --from OLD_CHECKOUT to select known old state; '
            'do not repeat consent just because checkout discovery failed.'))

    # Source archives/non-Git fixtures have no primary checkout to discover.
    if not os.path.lexists(repository / '.git'):
        return CheckoutDiscovery(tuple(dict.fromkeys(roots)))
    try:
        result = subprocess.run(['git', '-C', str(repository), 'rev-parse',
                                 '--path-format=absolute', '--git-common-dir'],
                                capture_output=True, text=True, timeout=5, check=False)
        if result.returncode:
            return unavailable()
        common = Path(result.stdout.rstrip('\n'))
        if not common.is_absolute() or not common.is_dir() or common.is_symlink():
            return unavailable()
        common = common.resolve()
        if _checkout_git_target(repository) == common:
            return CheckoutDiscovery(tuple(dict.fromkeys(roots)), primary=repository)
        result = subprocess.run(['git', '-C', str(repository), 'worktree', 'list', '--porcelain', '-z'],
                                capture_output=True, text=True, timeout=5, check=False)
        if result.returncode or '\0' not in result.stdout:
            return unavailable()
        entry = result.stdout.split('\0\0', 1)[0].split('\0')
        if not entry[0].startswith('worktree ') or any(value.startswith('prunable') for value in entry):
            return unavailable()
        primary = Path(entry[0][9:])
        if not primary.is_absolute() or not primary.is_dir() or primary.is_symlink():
            return unavailable()
        primary = primary.resolve()
        if 'bare' in entry:
            return CheckoutDiscovery(tuple(dict.fromkeys(roots))) if primary == common else unavailable()
        if primary == common:
            # Separate Git metadata does not necessarily remember its primary
            # working tree. Never use the metadata directory as a checkout.
            result = subprocess.run(['git', '--git-dir', str(common), 'config', '--path', '--get', 'core.worktree'],
                                    capture_output=True, text=True, timeout=5, check=False)
            if result.returncode:
                return unavailable()
            primary = Path(result.stdout.rstrip('\n'))
            if not primary.is_absolute() or not primary.is_dir() or primary.is_symlink():
                return unavailable()
            primary = primary.resolve()
        if _checkout_git_target(primary) != common:
            return unavailable()  # A linked worker points to common/worktrees/NAME.
        roots.insert(1, primary)
        return CheckoutDiscovery(tuple(dict.fromkeys(roots)), primary=primary)
    except (OSError, UnicodeError, subprocess.TimeoutExpired):
        return unavailable()


def checkout_roots(repository, extra=None):
    discovery = discover_checkouts(repository, extra)
    if discovery.warning and extra is None:
        raise StateError(discovery.warning + ' Archival did not run; select an explicit old checkout to bound maintenance.')
    return list(discovery.roots)
