"""Relocate stopped legacy browser state; never import it into live profiles."""
from contextlib import ExitStack, contextmanager
import hashlib
import os
from pathlib import Path
import shutil
import stat
import tempfile

from .files import StateError, locked, outside_checkout, owned, private_directory, write_json


@contextmanager
def profile_lock(path):
    try:
        import fcntl
    except ImportError:
        raise StateError('Legacy browser archival requires a platform with profile flock support.') from None
    path = Path(path)
    # Keep this inode at the old location, matching the existing flight helper.
    private_directory(path.parent)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0) | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
            raise StateError('Legacy browser lock has an unsafe type or owner.')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise StateError('Legacy browser state is busy. Stop its old browser/tool operation and retry archival.') from None
        yield
    finally:
        os.close(fd)


def walk_error(_error):
    raise StateError('Legacy browser state could not be fully inspected. Repair filesystem access before retrying archival.')


def rebuildable_cache(path, legacy_root):
    relative = path.relative_to(legacy_root)
    return (legacy_root.name == 'cleanup-backups' and len(relative.parts) == 3
            and relative.parts[1:] == ('flight-login-local-data', 'playwright-browsers'))


def inspect_tree(root):
    locks = []
    for directory, children, files in os.walk(root, followlinks=False, onerror=walk_error):
        owned(directory, directory=True)
        for name in children:
            if rebuildable_cache(Path(directory) / name, root):
                owned(Path(directory) / name, directory=True)
        children[:] = [name for name in children if not rebuildable_cache(Path(directory) / name, root)]
        for name in children + files:
            path = Path(directory) / name
            if name in ('SingletonLock', '.harness-lock'):
                raise StateError('Legacy browser state has an active or unresolved browser lock. Preserve it, stop the old browser, and retry archival.')
            if name == '.git':
                raise StateError('Legacy archive contains a checkout. Preserve it and separate the saved browser state before retrying.')
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                owned(path, directory=True)
            else:
                owned(path)
                if '.locks' in path.relative_to(root).parts and path.name.endswith('.lock'):
                    locks.append(path)
    return locks


def movable_parts(root, legacy_root=None):
    """Keep every stable .locks tree in place, even inside a preserved backup."""
    root = Path(root)
    legacy_root = legacy_root if legacy_root is not None else root
    if rebuildable_cache(root, legacy_root):
        return []
    retained = any('.locks' in dirs or any(rebuildable_cache(Path(directory) / name, legacy_root) for name in dirs)
                   for directory, dirs, _ in os.walk(root, onerror=walk_error))
    if not retained:
        return [root]
    result = []
    for child in sorted(root.iterdir()):
        if child.name == '.locks':
            continue
        if child.is_dir():
            result.extend(movable_parts(child, legacy_root))
        else:
            result.append(child)
    return result


def fingerprint(root):
    root = Path(root)
    paths = sorted(root.rglob('*')) if root.is_dir() else [root]
    result = {}
    for path in paths:
        if path.is_dir():
            owned(path, directory=True)
            result[str(path.relative_to(root))] = 'directory'
        else:
            owned(path)
            value = hashlib.sha256()
            with path.open('rb') as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    value.update(chunk)
            result[str(path.relative_to(root))] = value.hexdigest()
    return result


def make_private(root):
    if root.is_dir():
        root.chmod(0o700)
        for path in root.rglob('*'):
            owned(path, directory=path.is_dir())
            path.chmod(0o700 if path.is_dir() else 0o600)
    else:
        root.chmod(0o600)


def move_verified(source, target):
    if os.path.lexists(target):
        raise StateError('Archive destination already exists; no saved state was overwritten.')
    if source.stat().st_dev == target.parent.stat().st_dev:
        os.rename(source, target)
        make_private(target)
        return
    before = fingerprint(source)
    stage = Path(tempfile.mkdtemp(prefix='.copy-', dir=target.parent))
    copied = stage / 'data'
    try:
        if source.is_dir():
            shutil.copytree(source, copied)
        else:
            shutil.copyfile(source, copied)
        make_private(copied)
        if fingerprint(copied) != before or fingerprint(source) != before:
            raise StateError('Legacy state changed during archival. Original files were preserved; stop the old process and retry.')
        os.rename(copied, target)
        if source.is_dir():
            shutil.rmtree(source)
        else:
            source.unlink()
    finally:
        shutil.rmtree(stage)


def archive_legacy(roots, device):
    device = outside_checkout(device)
    archives = outside_checkout(device / 'archives' / 'legacy-browser')
    private_directory(archives, boundary=device)
    with locked(archives / 'archive.lock'):
        return _archive_roots(roots, device, archives)


def _archive_roots(roots, device, archives):
    results = []
    for repository in roots:
        data = repository / '.data'
        if not os.path.lexists(data):
            continue
        owned(data, directory=True)
        for name in ('browser-profiles', 'browser-profile-backups', 'cleanup-backups', 'flight-captures'):
            source = data / name
            if not os.path.lexists(source):
                continue
            owned(source, directory=True)
            lock_paths = inspect_tree(source)
            if name == 'browser-profiles':
                # Also lock stopped profiles that have never created a lock file.
                for provider in source.iterdir():
                    if provider.is_dir() and not provider.name.startswith('.'):
                        for profile in provider.iterdir():
                            if profile.is_dir():
                                private_directory(source / '.locks' / provider.name, boundary=source)
                                lock_paths.append(source / '.locks' / provider.name / (profile.name + '.lock'))
            with ExitStack() as locks:
                for lock in sorted(set(lock_paths)):
                    locks.enter_context(profile_lock(lock))
                inspect_tree(source)
                parts = movable_parts(source)
                if not parts:
                    continue
                archive = Path(tempfile.mkdtemp(prefix='archive-', dir=archives))
                moves = []
                for part in parts:
                    relative = Path(name) if part == source else Path(name) / part.relative_to(source)
                    target = archive / relative
                    private_directory(target.parent, boundary=device)
                    moves.append({'source': str(part), 'destination': str(target), 'complete': False})
                write_json(archive / 'manifest.json', {'version': 1, 'moves': moves})
                for item in moves:
                    move_verified(Path(item['source']), Path(item['destination']))
                    item['complete'] = True
                    write_json(archive / 'manifest.json', {'version': 1, 'moves': moves})
                results.append(str(archive))
    return results
