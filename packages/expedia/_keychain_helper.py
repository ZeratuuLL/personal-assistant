"""Lock-owning Keychain helper for one Expedia profile transaction.

A private line protocol on stdin/stdout, never a credential command. One process
serves one transaction: it takes the profile's flock, performs every Keychain
read and write itself and keeps the lock descriptor until it exits. It never
unlocks, unlinks or starts another process, so ending this process ends all
writes for the transaction.

Each frame is one JSON object on one line of at most MAX_FRAME bytes, strictly
one request then one reply:

    open {profile, lock_root}                 -> opened | busy | error
    read                                      -> missing | found+record | invalid | locked | error
    enroll {contact}                          -> written+record | invalid | locked | error
    save_access {expected: {generation, contact}, access}
                                              -> written+record | conflict | invalid | locked | lost | error
    close                                     -> closed, then exit 0

`invalid` carries `what`, a closed word and never a value: `contact` for a
rejected new contact; for a refused `save_access` request `expected` or
`access-keys`, `-kind`, `-token`, `-tenant`, `-expiry`, `-verified`; otherwise
`record`. `save_access` requires an access object; a null access is `invalid`.
`open` must come first and only once; after `busy` or `error` the
helper exits. An unknown or malformed request, an oversized frame or end of
input ends the helper without a reply and without a write.
"""
from datetime import datetime
import fcntl
import json
import logging
import os
import re
import signal
import stat
import sys
import warnings

SERVICE = 'personal-assistant.expedia'
SOURCE = 'expedia'
MAX_FRAME = 16 * 1024
# A valid record always fits one reply frame with its status.
MAX_RECORD = 12 * 1024
LEASE_SECONDS = 900
# Generations stay exact in the JavaScript caller.
MAX_GENERATION = 2 ** 53 - 1

# 1-32 characters: segments of a-z, 0-9, _ or -, joined by single dots. Always used with fullmatch.
_PROFILE = re.compile(r'(?=.{1,32}\Z)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*')
_CONTACT = re.compile(r'[^\s@]+@[^\s@]+\.[^\s@]+')
_TOKEN = re.compile(r'[\x21-\x7e]{1,4096}')
_TENANT = re.compile(r'[\x21-\x7e]{1,128}')
_ISO = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})')
_RECORD_KEYS = {'version', 'generation', 'contact_method', 'contact', 'access'}
_ACCESS_KEYS = {'token', 'tenant_id', 'token_kind', 'expires_at', 'verified_at'}
_REQUEST_KEYS = {
    'open': {'op', 'profile', 'lock_root'},
    'read': {'op'},
    'enroll': {'op', 'contact'},
    'save_access': {'op', 'expected', 'access'},
    'close': {'op'},
}


class _Stop(Exception):
    """End the helper now, after an optional last reply."""

    def __init__(self, reply=None, code=1):
        super().__init__()
        self.reply, self.code = reply, code


class _Invalid(Exception):
    """`what` is a closed word for the refused part; it never carries a value."""

    def __init__(self, what='record'):
        super().__init__()
        self.what = what


class _Unverified(Exception):
    """The value read back after a write is not the value written."""


def _unique(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError
    return value


def _no_constant(_name):
    raise ValueError


def _parse(raw):
    return json.loads(raw, object_pairs_hook=_unique, parse_constant=_no_constant)


def _text(value, pattern):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise _Invalid
    return value


def _iso(value):
    _text(value, _ISO)
    try:
        datetime.fromisoformat(value)
    except ValueError:
        raise _Invalid from None
    return value


def _contact(value, what='record'):
    if (not isinstance(value, str) or not 3 <= len(value) <= 254 or not value.isprintable()
            or not _CONTACT.fullmatch(value)):
        raise _Invalid(what)
    return value


def _generation(value):
    if type(value) is not int or not 1 <= value <= MAX_GENERATION:
        raise _Invalid
    return value


def _part(what, check, *values):
    """`check(*values)`, with its refusal renamed to the closed word `what`."""
    try:
        return check(*values)
    except _Invalid:
        raise _Invalid(what) from None


def _access(value, offered=False):
    """A stored access, or with `offered` the access a caller asks to save.

    A refused offer names its part, so an issued access this store does not accept
    is told apart from a corrupt stored record without disclosing any of it.
    """
    if value is None:
        return None

    def named(part):
        return 'access-' + part if offered else 'record'

    if not isinstance(value, dict) or set(value) != _ACCESS_KEYS:
        raise _Invalid(named('keys'))
    if value['token_kind'] != 'bearer':
        raise _Invalid(named('kind'))
    return {
        'token': _part(named('token'), _text, value['token'], _TOKEN),
        'tenant_id': _part(named('tenant'), _text, value['tenant_id'], _TENANT),
        'token_kind': 'bearer',
        'expires_at': None if value['expires_at'] is None else _part(named('expiry'), _iso, value['expires_at']),
        'verified_at': _part(named('verified'), _iso, value['verified_at']),
    }


def _record(value):
    if (not isinstance(value, dict) or set(value) != _RECORD_KEYS or type(value['version']) is not int
            or value['version'] != 1 or value['contact_method'] != 'email'):
        raise _Invalid
    return {
        'version': 1,
        'generation': _generation(value['generation']),
        'contact_method': 'email',
        'contact': _contact(value['contact']),
        'access': _access(value['access']),
    }


def _encode(record):
    raw = json.dumps(record, sort_keys=True, separators=(',', ':'))
    if len(raw) > MAX_RECORD:
        raise _Invalid
    return raw


def _decode(raw):
    """A stored value that is not exactly one valid record is invalid, never absent."""
    try:
        if not isinstance(raw, str) or len(raw.encode()) > MAX_RECORD:
            raise ValueError
        value = _parse(raw)
    except (ValueError, RecursionError):
        raise _Invalid from None
    return _record(value)


class _LoginKeychain:
    """One login Keychain item: read it, add it when absent, update it in place.

    There is deliberately no set or delete. keyring's `set_password` deletes the
    item before adding it again, which loses the saved record when the add
    fails; SecItemUpdate replaces only the data of the existing item. Reads are
    keyring's macOS backend, selected explicitly: no backend discovery,
    configuration, plaintext or file fallback. Writes call the Security
    framework that backend has already loaded. keyring is imported only here,
    after the reply channel has been made private.
    """

    def __init__(self):
        import ctypes
        from keyring.backends.macOS import Keyring, api
        reader = Keyring()
        reader.keychain = None
        self._reader, self._api, self._pointer = reader, api, ctypes.c_void_p
        self._update = api._sec.SecItemUpdate
        self._update.restype = api.OS_status
        self._update.argtypes = (ctypes.c_void_p, ctypes.c_void_p)
        self._data = api._found.CFDataCreate
        self._data.restype = ctypes.c_void_p
        self._data.argtypes = (ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long)

    def get_password(self, service, account):
        return self._reader.get_password(service, account)

    def add_password(self, service, account, value):
        """Create the item. An existing item is an error and is not overwritten."""
        item = self._api.create_query(**self._item(service, account), kSecValueData=self._value(value))
        self._check(self._api.SecItemAdd(item, None))

    def update_password(self, service, account, value):
        """Replace the existing item's data. A missing item is an error and is not added."""
        item = self._api.create_query(**self._item(service, account))
        self._check(self._update(item, self._api.create_query(kSecValueData=self._value(value))))

    def _item(self, service, account):
        return {'kSecClass': self._api.k_('kSecClassGenericPassword'), 'kSecAttrService': service,
                'kSecAttrAccount': account}

    def _value(self, value):
        raw = value.encode('utf-8')
        data = self._data(None, raw, len(raw))
        if not data:
            raise OSError
        # A pointer object, so create_query stores the CFData itself.
        return self._pointer(data)

    def _check(self, status):
        """Same locked mapping as keyring's own writes; every other status is one error."""
        if status:
            from keyring.errors import KeyringError, KeyringLocked
            raise KeyringLocked if status == self._api.error.keychain_denied else KeyringError


def _os_backend():
    """The login Keychain, on macOS only; every other platform is refused."""
    if sys.platform != 'darwin':
        raise OSError
    return _LoginKeychain()


def _keychain_locked(error):
    from keyring.errors import KeyringLocked
    return isinstance(error, KeyringLocked)


def _directory(name, parent=None, create=False):
    """Open one real directory owned by this user, never through a symlink."""
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
            raise OSError
        if create:
            os.fchmod(fd, 0o700)
    except BaseException:
        os.close(fd)
        raise
    return fd


def _lock_directory(lock_root, create):
    """Descriptor of <lock_root>/.locks/expedia, walked one real directory at a time."""
    fd = _directory(lock_root)
    for name in ('.locks', SOURCE):
        try:
            child = _directory(name, fd, create)
        finally:
            os.close(fd)
        fd = child
    return fd


def _acquire(lock_root, profile):
    """The exclusively locked descriptor, or None while another process holds the lock.

    Same file as the other sources' profile locks: <lock_root>/.locks/SOURCE/PROFILE.lock
    with the owner-PID diagnostic record. The lock is the flock, never the record.
    """
    os.makedirs(lock_root, 0o700, exist_ok=True)
    directory = _lock_directory(lock_root, create=True)
    try:
        fd = os.open(profile + '.lock',
                     os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, 0o600, dir_fd=directory)
    finally:
        os.close(directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
            raise OSError
        os.fchmod(fd, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(fd)
            return None
    except BaseException:
        os.close(fd)
        raise
    os.ftruncate(fd, 0)
    os.pwrite(fd, json.dumps({'version': 1, 'ownerPid': os.getpid()}).encode(), 0)
    return fd


class Session:
    """Protocol state of one transaction. Only tests supply `store`."""

    def __init__(self, store=None):
        self.store = store
        self.lock = self.lock_root = self.profile = None

    def handle(self, request):
        """The reply to one request, or _Stop when the helper must end."""
        if not isinstance(request, dict) or not isinstance(request.get('op'), str):
            raise _Stop
        op = request['op']
        if set(request) != _REQUEST_KEYS.get(op) or (op == 'open') != (self.lock is None):
            raise _Stop
        return getattr(self, '_' + op)(request)

    def _open(self, request):
        profile, lock_root = request['profile'], request['lock_root']
        try:
            if (not isinstance(profile, str) or not _PROFILE.fullmatch(profile) or not isinstance(lock_root, str)
                    or not 0 < len(lock_root) <= 1024 or not os.path.isabs(lock_root)
                    or os.path.normpath(lock_root) != lock_root):
                raise ValueError
            if self.store is None:
                self.store = _os_backend()
            lock = _acquire(lock_root, profile)
        except Exception:
            raise _Stop({'status': 'error'}) from None
        if lock is None:
            raise _Stop({'status': 'busy'})
        self.lock, self.lock_root, self.profile = lock, lock_root, profile
        return {'status': 'opened'}

    def _read(self, _request):
        def operation():
            record = self._load()
            return {'status': 'missing'} if record is None else {'status': 'found', 'record': record}
        return self._keychain(operation)

    def _enroll(self, request):
        def operation():
            contact = _contact(request['contact'], 'contact')
            current = self._load()
            if current is not None and current['contact'] == contact:
                return {'status': 'written', 'record': current}
            generation = 1 if current is None else _generation(current['generation'] + 1)
            # `enroll` has no `lost` reply: a lost lock ends the helper silently.
            return self._save({'version': 1, 'generation': generation, 'contact_method': 'email',
                               'contact': contact, 'access': None}, current is not None, None)
        return self._keychain(operation)

    def _save_access(self, request):
        def operation():
            expected = request['expected']
            if not isinstance(expected, dict) or set(expected) != {'generation', 'contact'}:
                raise _Invalid('expected')
            generation = _part('expected', _generation, expected['generation'])
            contact = _contact(expected['contact'], 'expected')
            # Only enrollment and a contact change leave a record without access.
            if request['access'] is None:
                raise _Invalid('access-keys')
            access = _access(request['access'], True)
            current = self._load()
            if current is None or current['generation'] != generation or current['contact'] != contact:
                return {'status': 'conflict'}
            return self._save({**current, 'generation': _generation(generation + 1), 'access': access},
                              True, {'status': 'lost'})
        return self._keychain(operation)

    def _close(self, _request):
        raise _Stop({'status': 'closed'}, 0)

    def _keychain(self, operation):
        """Map every failure to a fixed status; no value, message or traceback leaves."""
        try:
            return operation()
        except _Invalid as error:
            return {'status': 'invalid', 'what': error.what}
        except _Stop:
            raise
        except Exception as error:
            return {'status': 'locked' if _keychain_locked(error) else 'error'}

    def _load(self):
        raw = self.store.get_password(SERVICE, self.profile)
        return None if raw is None else _decode(raw)

    def _save(self, record, exists, lost_reply):
        """One write while this process still owns the lock, then compare the read-back.

        An existing item is updated in place, so a failed write leaves the old
        record; only a first enrollment adds. Nothing is retried or repaired:
        after a failure or a differing read-back the next read decides.
        """
        raw = _encode(record)
        if not self._holds_lock():
            raise _Stop(lost_reply)
        if exists:
            self.store.update_password(SERVICE, self.profile, raw)
        else:
            self.store.add_password(SERVICE, self.profile, raw)
        if self.store.get_password(SERVICE, self.profile) != raw:
            raise _Unverified
        return {'status': 'written', 'record': record}

    def _holds_lock(self):
        """True while the lock path still names the file this process has locked."""
        try:
            directory = _lock_directory(self.lock_root, create=False)
            try:
                path = os.stat(self.profile + '.lock', dir_fd=directory, follow_symlinks=False)
            finally:
                os.close(directory)
            held = os.fstat(self.lock)
        except OSError:
            return False
        return stat.S_ISREG(path.st_mode) and (path.st_dev, path.st_ino) == (held.st_dev, held.st_ino)


def _send(fd, reply):
    frame = json.dumps(reply, separators=(',', ':')).encode() + b'\n'
    if len(frame) > MAX_FRAME:
        raise _Stop
    while frame:
        frame = frame[os.write(fd, frame):]


def serve(store=None, lease_seconds=LEASE_SECONDS):
    """Serve one transaction and return the exit code. Only tests pass arguments."""
    # The lease is armed before any lock can be taken. SIGALRM's default action
    # ends the process even inside a Keychain call or when the caller hangs.
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGALRM})
    signal.setitimer(signal.ITIMER_REAL, lease_seconds)
    logging.disable(logging.CRITICAL)
    warnings.simplefilter('ignore')
    # Replies use a private copy of stdout; anything else written to stdout or
    # stderr, including by native code, is discarded.
    replies = os.dup(1)
    sink = os.open(os.devnull, os.O_WRONLY)
    os.dup2(sink, 1)
    os.dup2(sink, 2)
    os.close(sink)
    session = Session(store)
    while True:
        try:
            line = sys.stdin.buffer.readline(MAX_FRAME + 1)
            if len(line) > MAX_FRAME or not line.endswith(b'\n'):
                return 1
            try:
                reply, code = session.handle(_parse(line)), None
            except _Stop as stop:
                reply, code = stop.reply, stop.code
            if reply is not None:
                _send(replies, reply)
            if code is not None:
                return code
        except BaseException:
            return 1


def main():
    return serve()
