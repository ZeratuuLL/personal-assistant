"""Device-scoped Slack files and resumable promotion of checkout-local state."""
from contextlib import contextmanager, ExitStack
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
from urllib.parse import urlsplit

from mcp.shared.auth import OAuthToken

from packages.device_state.files import (
    StateError, atomic_write, discover_checkouts, device_root, digest, locked, outside_checkout,
    owned, private_directory, read_json, read_private, sync_directory, write_json,
)

SlackError = StateError
ROOT = Path(__file__).resolve().parents[2]
DATA = device_root() / 'slack'
CONNECTION_FILES = ('config.json', 'tokens.json')
NOTICE = 'MIGRATED'
NOTICE_DATA = b'Slack saved state moved to device storage. Use the updated tools; do not recreate a checkout-local login.\n'


def validate_config(config):
    if not isinstance(config, dict) or not isinstance(config.get('client_id'), str) or not re.fullmatch(r'[0-9]+\.[0-9]+', config['client_id']):
        raise SlackError('A Slack client ID is required, not a client secret or token.')
    try:
        callback = urlsplit(config.get('redirect_uri', ''))
        valid = (callback.scheme == 'http' and callback.hostname == '127.0.0.1'
                 and callback.port and callback.path.startswith('/callback/')
                 and not any((callback.query, callback.fragment, callback.username, callback.password)))
    except (TypeError, ValueError):
        valid = False
    if not valid:
        raise SlackError('Use a fixed loopback callback: http://127.0.0.1:PORT/callback/NAME.')
    return config


def connection(data, location=None):
    where = f' at {location}' if location is not None else ''
    if 'config.json' not in data:
        if 'tokens.json' in data:
            raise SlackError(f'Slack migration conflict: tokens have no app settings{where}. Preserve the saved files and resolve the intended connection.')
        return None
    try:
        config = validate_config(json.loads(data['config.json']))
        token = json.loads(data['tokens.json']) if 'tokens.json' in data else None
        if token is not None:
            if not isinstance(token, dict) or token.get('client_id') != config['client_id']:
                raise ValueError()
            OAuthToken.model_validate(token['token'])
            expiry = token.get('expires_at')
            if expiry is not None and (isinstance(expiry, bool) or not isinstance(expiry, (float, int)) or not math.isfinite(expiry)):
                raise ValueError()
        return config, token
    except (StateError, ValueError, TypeError, KeyError, UnicodeError):
        raise SlackError(f'Slack saved connection{where} is malformed or belongs to another app. Preserve it and resolve the connection before retrying.') from None


def snapshot(directory, *, extras=False, legacy=False):
    directory = Path(directory)
    if not os.path.lexists(directory):
        return {}
    owned(directory, directory=True)
    names = [p.name for p in directory.iterdir()] if extras else CONNECTION_FILES
    result = {}
    for name in sorted(names):
        if name == 'connection.lock':
            continue
        path = directory / name
        if os.path.lexists(path):
            try:
                value = read_private(path, require_private=not legacy or name in CONNECTION_FILES)
            except StateError as error:
                if legacy and name not in CONNECTION_FILES:
                    raise SlackError(f'Cannot preserve legacy artifact at {path}. Move this file out of the legacy Slack folder, then retry. {error}') from None
                raise
            if name == NOTICE and value == NOTICE_DATA:
                continue
            result[name] = value
            if sum(len(value) for value in result.values()) > 64 * 1024 * 1024:
                raise SlackError(f'Legacy Slack state at {directory} exceeds the migration size limit. Preserve it and move unrelated large files out before retrying.')
    return result


def conflict(*locations):
    paths = ', '.join(str(path) for path in locations)
    raise SlackError(f'Slack migration conflict: different saved connections exist at {paths or "the selected device/legacy stores"}. '
                     'Preserve them and resolve the intended app/account before retrying; no connection was selected by timestamp. '
                     'Use bin/device-state status to inspect storage locations.')


class DeviceStore:
    def __init__(self, repository=ROOT, root=None, extra=None, *, migrate_extras=False):
        self.root = outside_checkout(root if root is not None else device_root())
        self.directory = self.root / 'slack'
        self.archives = self.root / 'archives' / 'slack'
        self.receipts = self.directory / 'receipts'
        self.journal = self.directory / 'migration.json'
        self.discovery = discover_checkouts(repository, extra)
        self.roots = self.discovery.roots
        self.migrate_extras = migrate_extras

    def source(self, root):
        source = root / '.data' / 'slack'
        if os.path.lexists(root / '.data'):
            owned(root / '.data', directory=True)
        if os.path.lexists(source):
            owned(source, directory=True)
        return source

    def receipt_path(self, source):
        return self.receipts / (digest(str(source).encode()) + '.json')

    def archive_files(self, source, files):
        private_directory(self.archives, boundary=self.root)
        archive = Path(tempfile.mkdtemp(prefix='migration-', dir=self.archives))
        for name, data in files.items():
            atomic_write(archive / name, data)
        if snapshot(archive, extras=True) != files:
            raise SlackError('Slack archive verification failed. Original files were preserved; retry migration.')
        return archive

    def validated_record(self, record, sources):
        if not isinstance(record, dict) or record.get('version') != 1:
            raise SlackError('Slack migration record is invalid. Preserve the archive and resolve migration before using the connection.')
        if not isinstance(record.get('source'), str) or not isinstance(record.get('archive'), str):
            raise SlackError('Slack migration record contains an invalid location. Preserve it and resolve migration before retrying.')
        source = Path(record['source'])
        archive = Path(record['archive'])
        private_directory(self.archives, boundary=self.root)
        hashes = record.get('hashes')
        if (source not in sources or archive.parent != self.archives or not archive.name.startswith('migration-')
                or not isinstance(hashes, dict) or not hashes):
            raise SlackError('Slack migration needs its original checkout. Retry bin/device-state migrate-slack --from OLD_CHECKOUT; preserve the saved archive.')
        for name, value in hashes.items():
            if (not isinstance(name, str) or Path(name).name != name or name == 'connection.lock'
                    or not re.fullmatch(r'[0-9a-f]{64}', value if isinstance(value, str) else '')):
                raise SlackError('Slack migration record is invalid. Preserve the archive before retrying.')
        files = snapshot(archive, extras=True)
        if {name: digest(data) for name, data in files.items()} != hashes:
            raise SlackError('Slack migration archive changed. Preserve all saved state and resolve the archive before retrying.')
        connection(files, archive)
        return source, files

    def cleanup(self, record, sources, *, credentials_only=False):
        source, files = self.validated_record(record, sources)
        if not source.exists():
            return
        current = snapshot(source)
        if any(name not in files or data != files[name] for name, data in current.items()):
            conflict(source, self.directory)
        # A pending first migration can clean only its unchanged original extras.
        # Receipt cleanup during ordinary use does not inspect later artifacts.
        selected = {name: data for name, data in files.items()
                    if not credentials_only or name in CONNECTION_FILES}
        self.remove_archived(source, selected)
        sync_directory(source)

    def remove_archived(self, source, files):
        preserved = []
        for name, expected in files.items():
            path = source / name
            if not os.path.lexists(path):
                continue
            try:
                current = read_private(path, require_private=name in CONNECTION_FILES)
            except (StateError, OSError):
                if name in CONNECTION_FILES:
                    raise
                preserved.append(path)
                continue  # A changed artifact is not permission to remove it.
            if current != expected:
                if name in CONNECTION_FILES:
                    conflict(source, self.directory)
                preserved.append(path)
                continue
            # Cooperating writers hold connection.lock. A non-cooperating writer
            # can still race this final check/unlink; never include new names.
            path.unlink()
        notice = source / NOTICE
        if not os.path.lexists(notice):
            atomic_write(notice, NOTICE_DATA)
        return preserved

    def archive_later_extras(self, source):
        files = snapshot(source, extras=True, legacy=True)
        files = {name: value for name, value in files.items() if name not in CONNECTION_FILES}
        if files:
            # New immutable archive; never modify the credential archive/receipt.
            self.archive_files(source, files)
            preserved = self.remove_archived(source, files)
            sync_directory(source)
            if preserved:
                raise SlackError(f'Legacy artifacts changed during archival at {source} and were preserved. Stop other writers and retry bin/device-state migrate-slack.')

    def recover(self, sources):
        if not os.path.lexists(self.journal):
            return
        record = read_json(self.journal)
        source, files = self.validated_record(record, sources)
        before = record.get('before')
        if not isinstance(before, dict) or set(before) != set(CONNECTION_FILES):
            raise SlackError('Slack migration journal is invalid. Preserve it and resolve the saved state.')
        if any(value is not None and not re.fullmatch(r'[0-9a-f]{64}', value if isinstance(value, str) else '') for value in before.values()):
            raise SlackError('Slack migration journal is invalid. Preserve it and resolve the saved state.')
        # Do all validation before any target writes, including a changed source.
        if source.exists():
            current = snapshot(source)
            if any(name not in files or value != files[name] for name, value in current.items()):
                conflict(source, self.directory)
        target = snapshot(self.directory)
        for name in CONNECTION_FILES:
            actual = digest(target[name]) if name in target else None
            expected = digest(files[name]) if name in files else before[name]
            if actual not in (before[name], expected):
                conflict(source, self.directory)
        for name in CONNECTION_FILES:
            if name in files:
                atomic_write(self.directory / name, files[name])
        target = snapshot(self.directory)
        if any(target.get(name) != files[name] for name in CONNECTION_FILES if name in files):
            raise SlackError('Slack migration verification failed; original files and archive were preserved.')
        connection(target, self.directory)
        private_directory(self.receipts, boundary=self.root)
        write_json(self.receipt_path(source), {key: value for key, value in record.items() if key != 'before'})
        self.cleanup(record, sources)
        self.journal.unlink()
        sync_directory(self.directory)

    def migrate(self, sources):
        self.recover(sources)
        # Receipts use migration-time hashes, so cleanup never restores a stale token.
        for source in sources:
            receipt = self.receipt_path(source)
            if os.path.lexists(receipt) and source.exists():
                if snapshot(source):
                    self.cleanup(read_json(receipt), sources, credentials_only=True)
                if self.migrate_extras:
                    # Validate the original receipt before deliberate maintenance.
                    self.validated_record(read_json(receipt), sources)
                    self.archive_later_extras(source)
        target = snapshot(self.directory)
        device = connection(target, self.directory)
        candidates = [(source, snapshot(source, extras=not os.path.lexists(self.receipt_path(source)), legacy=True))
                      for source in sources]
        candidates = [(source, files) for source, files in candidates if files]
        choices = [connection(files, source) for source, files in candidates]
        bound = [value for value in [device, *choices] if value]
        if bound:
            configs = [value[0] for value in bound]
            tokens = [value[1] for value in bound if value[1] is not None]
            if any(config != configs[0] for config in configs) or any(token != tokens[0] for token in tokens):
                conflict(self.directory, *(source for source, _ in candidates))
        # All candidates classified before the first mutation. A later candidate
        # cannot overwrite the now-authoritative device record with different bytes.
        for source, files in candidates:
            archive = self.archive_files(source, files)
            current = snapshot(self.directory)
            record = {'version': 1, 'source': str(source), 'archive': str(archive),
                      'hashes': {name: digest(value) for name, value in files.items()},
                      'before': {name: digest(current[name]) if name in current else None for name in CONNECTION_FILES}}
            write_json(self.journal, record)
            self.recover(sources)

    @contextmanager
    def open(self):
        outside_checkout(self.directory)
        outside_checkout(self.archives)
        private_directory(self.directory, boundary=self.root)
        private_directory(self.receipts, boundary=self.root)
        with locked(self.directory / 'connection.lock'):
            sources = {self.source(root) for root in self.roots}
            # A different clone can finish a transaction started by an old one,
            # even after that old checkout was deleted. This follows only our
            # private journal, never an unbounded search for credentials.
            if os.path.lexists(self.journal):
                record = read_json(self.journal)
                value = record.get('source') if isinstance(record, dict) else None
                if not isinstance(value, str):
                    raise SlackError('Slack migration journal has an invalid source. Preserve it and resolve migration.')
                source = Path(value)
                if not source.is_absolute() or source.name != 'slack' or source.parent.name != '.data' or source.resolve() != source:
                    raise SlackError('Slack migration journal has an invalid source. Preserve it and resolve migration.')
                sources.add(self.source(source.parent.parent))
            sources = sorted(sources)
            with ExitStack() as locks:
                for source in sources:
                    if source.exists():
                        locks.enter_context(locked(source / 'connection.lock'))
                self.migrate(sources)
                yield self.directory


@contextmanager
def connection_directory(directory=DATA, *, info=None):
    if Path(directory) == DATA:
        store = DeviceStore()
        if info is not None:
            info['legacy_discovery'] = store.discovery.report()
        if store.discovery.warning:
            print(store.discovery.warning, file=sys.stderr)
        with store.open() as selected:
            yield selected
    else:
        # Explicit directory injection is for tests, never a production CLI flag.
        if info is not None:
            info['legacy_discovery'] = {'status': 'complete', 'primary_checkout': None}
        private_directory(directory)
        with locked(Path(directory) / 'connection.lock'):
            yield Path(directory)
