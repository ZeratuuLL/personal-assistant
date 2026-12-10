"""Expedia Keychain helper checks with synthetic stores; never the OS Keychain.

Working files live under the checkout's ignored .dev/, not a system temporary
directory. `FileBackend` is also the stand-in store of the TypeScript
credential-store tests, which start the helper through `serve`.
"""
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / '.dev' / 'expedia-store-tests'
SERVICE = 'personal-assistant.expedia'
CONTACT = 'person@example.test'
OTHER_CONTACT = 'other@example.test'
TOKEN = 'synthetic-token-7f3a'
ACCESS = {'token': TOKEN, 'tenant_id': 'tenant-synthetic', 'token_kind': 'bearer',
          'expires_at': '2027-01-01T00:00:00.000Z', 'verified_at': '2026-12-07T21:00:00.000Z'}


def record(generation=1, contact=CONTACT, access=None):
    return {'version': 1, 'generation': generation, 'contact_method': 'email', 'contact': contact, 'access': access}


class FileBackend:
    """Synthetic store shared by separate helper processes through plain files.

    Every call writes noise to stdout and stderr and appends its name to
    `calls`. A `fault` file containing `hang`, `locked` or `fail` makes calls
    block, report a locked Keychain or fail with a value-bearing message.
    """

    def __init__(self, directory):
        self.directory = directory
        os.makedirs(directory, exist_ok=True)

    def _call(self, name):
        print('synthetic backend noise')
        os.write(1, b'synthetic native noise\n')
        os.write(2, b'synthetic native noise\n')
        with open(os.path.join(self.directory, 'calls'), 'a') as calls:
            calls.write(name + '\n')
        while True:
            try:
                with open(os.path.join(self.directory, 'fault')) as fault:
                    kind = fault.read().strip()
            except FileNotFoundError:
                return
            if kind == 'locked':
                from keyring.errors import KeyringLocked
                raise KeyringLocked('synthetic locked ' + TOKEN)
            if kind == 'fail':
                raise RuntimeError('synthetic failure ' + TOKEN)
            time.sleep(0.02)

    def get_password(self, service, account):
        self._call('get')
        try:
            with open(os.path.join(self.directory, f'{service}.{account}')) as item:
                return item.read()
        except FileNotFoundError:
            return None

    def _write(self, name, service, account, value, exists):
        self._call(name)
        path = os.path.join(self.directory, f'{service}.{account}')
        if os.path.exists(path) != exists:
            raise RuntimeError('synthetic refusal ' + TOKEN)
        with open(path, 'w') as item:
            item.write(value)

    def add_password(self, service, account, value):
        self._write('add', service, account, value, False)

    def update_password(self, service, account, value):
        self._write('update', service, account, value, True)


class MemoryBackend:
    """In-process stand-in with the helper's three entry points.

    Like the Keychain, `add` refuses an existing item and `update` a missing
    one. `failure` fails every call and `write_failure` only writes; `alter`
    changes what a write stores; `reads` answers the next reads instead of the
    stored value. `set_password` and `delete_password` exist only so that a
    call to either is recorded.
    """

    def __init__(self):
        self.items, self.calls, self.reads = {}, [], []
        self.failure = self.write_failure = self.alter = None

    @property
    def writes(self):
        return [name for name in self.calls if name != 'get']

    def get_password(self, service, account):
        self.calls.append('get')
        if self.failure:
            raise self.failure
        return self.reads.pop(0) if self.reads else self.items.get((service, account))

    def _write(self, name, key, value, exists):
        self.calls.append(name)
        failure = self.failure or self.write_failure
        if failure:
            raise failure
        if (key in self.items) != exists:
            raise RuntimeError('synthetic refusal ' + TOKEN)
        self.items[key] = self.alter(value) if self.alter else value

    def add_password(self, service, account, value):
        self._write('add', (service, account), value, False)

    def update_password(self, service, account, value):
        self._write('update', (service, account), value, True)

    def set_password(self, service, account, value):
        self.calls.append('set')
        self.items[(service, account)] = value

    def delete_password(self, service, account):
        self.calls.append('delete')
        self.items.pop((service, account), None)


class Workspace(unittest.TestCase):
    def setUp(self):
        self.directory = WORK / f'py-{os.getpid()}-{time.monotonic_ns()}'
        self.directory.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.lock_root = str(self.directory / 'profiles')
        self.lock_path = self.directory / 'profiles' / '.locks' / 'expedia' / 'main.lock'


class SessionTests(Workspace):
    def setUp(self):
        super().setUp()
        from packages.expedia import _keychain_helper as helper
        self.helper = helper
        self.store = MemoryBackend()
        self.addCleanup(lambda: self.assertFalse({'set', 'delete'} & set(self.store.calls)))

    def session(self, store=None):
        session = self.helper.Session(self.store if store is None else store)
        self.addCleanup(lambda: session.lock is not None and os.close(session.lock))
        return session

    def opened(self, profile='main'):
        session = self.session()
        self.assertEqual(session.handle({'op': 'open', 'profile': profile, 'lock_root': self.lock_root}),
                         {'status': 'opened'})
        return session

    def stops(self, session, request):
        with self.assertRaises(self.helper._Stop) as caught:
            session.handle(request)
        return caught.exception.reply

    def put(self, value, profile='main'):
        self.store.items[(SERVICE, profile)] = value if isinstance(value, str) else json.dumps(value)

    def stored(self, profile='main'):
        raw = self.store.items.get((SERVICE, profile))
        return None if raw is None else json.loads(raw)

    def test_enrolls_then_saves_access_with_generation_increments_under_the_profile_account(self):
        session = self.opened()
        self.assertEqual(session.handle({'op': 'read'}), {'status': 'missing'})
        self.assertEqual(session.handle({'op': 'enroll', 'contact': CONTACT}),
                         {'status': 'written', 'record': record()})
        self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': record()})
        saved = session.handle({'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT},
                                'access': ACCESS})
        self.assertEqual(saved, {'status': 'written', 'record': record(2, access=ACCESS)})
        self.assertEqual(list(self.store.items), [(SERVICE, 'main')])
        self.assertEqual(self.stored(), record(2, access=ACCESS))
        # The first enrollment adds the item; every later write updates it in place.
        self.assertEqual(self.store.writes, ['add', 'update'])

    def test_save_access_requires_an_access_object_and_leaves_the_saved_access_untouched(self):
        self.put(record(2, access=ACCESS))
        before = self.store.items[(SERVICE, 'main')]
        session = self.opened()
        self.assertEqual(session.handle({'op': 'save_access', 'expected': {'generation': 2, 'contact': CONTACT},
                                         'access': None}), {'status': 'invalid', 'what': 'access-keys'})
        self.assertEqual(self.store.calls, [])
        self.assertEqual(self.store.items[(SERVICE, 'main')], before)
        self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': record(2, access=ACCESS)})

    def test_enrolling_the_same_contact_changes_nothing_and_a_new_contact_drops_access(self):
        self.put(record(4, access=ACCESS))
        session = self.opened()
        self.assertEqual(session.handle({'op': 'enroll', 'contact': CONTACT}),
                         {'status': 'written', 'record': record(4, access=ACCESS)})
        self.assertEqual(self.store.writes, [])
        self.assertEqual(session.handle({'op': 'enroll', 'contact': OTHER_CONTACT}),
                         {'status': 'written', 'record': record(5, OTHER_CONTACT)})
        self.assertEqual(self.stored(), record(5, OTHER_CONTACT))
        self.assertEqual(self.store.writes, ['update'])

    def test_a_failed_replacement_keeps_the_old_record_byte_identical_and_is_not_retried(self):
        from keyring.errors import KeyringLocked
        self.put(record(4, access=ACCESS))
        before = self.store.items[(SERVICE, 'main')]
        session = self.opened()
        newer = {**ACCESS, 'token': 'synthetic-newer-token', 'tenant_id': 'tenant-newer'}
        requests = ({'op': 'save_access', 'expected': {'generation': 4, 'contact': CONTACT}, 'access': newer},
                    {'op': 'enroll', 'contact': OTHER_CONTACT})
        for failure, status in ((KeyringLocked(TOKEN), 'locked'), (RuntimeError(TOKEN), 'error')):
            self.store.write_failure = failure
            for request in requests:
                with self.subTest(status=status, op=request['op']):
                    self.store.calls.clear()
                    self.assertEqual(session.handle(request), {'status': status})
                    self.assertEqual(self.store.calls, ['get', 'update'])
                    self.assertEqual(self.store.items[(SERVICE, 'main')], before)
        self.store.write_failure = None
        self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': record(4, access=ACCESS)})

    def test_a_failed_first_enrollment_stores_nothing(self):
        from keyring.errors import KeyringLocked
        session = self.opened()
        for failure, status in ((KeyringLocked(CONTACT), 'locked'), (RuntimeError(CONTACT), 'error')):
            self.store.write_failure = failure
            self.store.calls.clear()
            self.assertEqual(session.handle({'op': 'enroll', 'contact': CONTACT}), {'status': status})
            self.assertEqual(self.store.calls, ['get', 'add'])
            self.assertEqual(self.store.items, {})

    def test_an_add_over_an_existing_item_and_an_update_of_a_missing_item_change_nothing(self):
        session = self.opened()
        self.put(record(3, access=ACCESS))
        before = self.store.items[(SERVICE, 'main')]
        self.store.reads = [None]  # the item appeared after the helper read it as absent
        self.assertEqual(session.handle({'op': 'enroll', 'contact': OTHER_CONTACT}), {'status': 'error'})
        self.assertEqual(self.store.calls, ['get', 'add'])
        self.assertEqual(self.store.items, {(SERVICE, 'main'): before})
        del self.store.items[(SERVICE, 'main')]
        for request in ({'op': 'save_access', 'expected': {'generation': 3, 'contact': CONTACT}, 'access': ACCESS},
                        {'op': 'enroll', 'contact': OTHER_CONTACT}):
            self.store.calls.clear()
            self.store.reads = [before]  # the item disappeared after the helper read it
            self.assertEqual(session.handle(request), {'status': 'error'})
            self.assertEqual(self.store.calls, ['get', 'update'])
            self.assertEqual(self.store.items, {})

    def test_stale_expected_generation_or_contact_is_a_conflict_without_a_write(self):
        session = self.opened()
        missing = {'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT}, 'access': ACCESS}
        self.assertEqual(session.handle(missing), {'status': 'conflict'})
        self.put(record(2))
        for expected in ({'generation': 1, 'contact': CONTACT}, {'generation': 3, 'contact': CONTACT},
                         {'generation': 2, 'contact': OTHER_CONTACT}):
            self.assertEqual(session.handle({'op': 'save_access', 'expected': expected, 'access': ACCESS}),
                             {'status': 'conflict'})
        self.assertEqual(self.store.writes, [])
        self.assertEqual(self.stored(), record(2))

    def test_a_stored_value_that_is_not_one_exact_record_is_invalid_and_never_repaired(self):
        bad_access = [
            {**ACCESS, 'refresh_token': 'x'}, {k: v for k, v in ACCESS.items() if k != 'expires_at'},
            {**ACCESS, 'token_kind': 'Bearer'}, {**ACCESS, 'token': ''}, {**ACCESS, 'token': 'a' * 4097},
            {**ACCESS, 'token': 'has space'}, {**ACCESS, 'tenant_id': ''}, {**ACCESS, 'tenant_id': 7},
            {**ACCESS, 'expires_at': '2027-01-01'}, {**ACCESS, 'expires_at': '2027-02-30T00:00:00Z'},
            {**ACCESS, 'verified_at': None}, {**ACCESS, 'verified_at': '2026-12-07 21:00:00Z'}, 'token', [],
        ]
        without_contact = {k: v for k, v in record(access=ACCESS).items() if k != 'contact'}
        values = [
            '', '{', '[]', 'null', '"text"', '{"version":1,"version":1}', 'x' * 20000,
            json.dumps(record()) + ' ' * 13000,
            {**record(), 'password': 'never'}, without_contact, {**record(), 'contact': ''},
            {**record(), 'contact': 'no-at-sign'}, {**record(), 'contact': 'a b@example.test'},
            {**record(), 'contact': 'a' * 250 + '@example.test'}, {**record(), 'contact': None},
            {**record(), 'version': 2}, {**record(), 'version': True}, {**record(), 'version': '1'},
            {**record(), 'generation': 0}, {**record(), 'generation': True}, {**record(), 'generation': 1.5},
            {**record(), 'generation': 2 ** 53}, {**record(), 'generation': '1'},
            {**record(), 'contact_method': 'phone'},
            *({**record(), 'access': access} for access in bad_access),
        ]
        session = self.opened()
        for value in values:
            with self.subTest(value=value if isinstance(value, str) else sorted(value)):
                self.put(value)
                before = self.store.items[(SERVICE, 'main')]
                invalid = {'status': 'invalid', 'what': 'record'}
                self.assertEqual(session.handle({'op': 'read'}), invalid)
                self.assertEqual(session.handle({'op': 'enroll', 'contact': CONTACT}), invalid)
                self.assertEqual(session.handle({'op': 'save_access', 'access': ACCESS,
                                                 'expected': {'generation': 1, 'contact': CONTACT}}), invalid)
                self.assertEqual(self.store.items[(SERVICE, 'main')], before)
        self.assertEqual(self.store.writes, [])

    def test_valid_boundary_records_are_found(self):
        session = self.opened()
        for value in (record(2 ** 53 - 1), record(access={**ACCESS, 'expires_at': None}),
                      record(access={**ACCESS, 'token': 'a' * 4096, 'verified_at': '2026-12-07T21:00:00+00:00'})):
            self.put(value)
            self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': value})

    def test_invalid_requested_values_are_rejected_without_a_write(self):
        self.put(record())
        session = self.opened()
        for contact in ('', 'no-at-sign', 'a@b', ' a@example.test', 'a@example.test\n', 7, None, 'a' * 250 + '@e.test'):
            self.assertEqual(session.handle({'op': 'enroll', 'contact': contact}),
                             {'status': 'invalid', 'what': 'contact'})
        good = {'generation': 1, 'contact': CONTACT}
        # A refused offer names its part with a closed word, so it is not mistaken for a corrupt stored record.
        without_kind = {key: value for key, value in ACCESS.items() if key != 'token_kind'}
        for expected, access, what in (
                ({'generation': 1}, ACCESS, 'expected'),
                ({**good, 'extra': 1}, ACCESS, 'expected'),
                ({**good, 'generation': '1'}, ACCESS, 'expected'),
                ({**good, 'contact': 'no-at-sign'}, ACCESS, 'expected'),
                (None, ACCESS, 'expected'),
                (good, {**ACCESS, 'password': 'never'}, 'access-keys'),
                (good, without_kind, 'access-keys'),
                (good, 'token', 'access-keys'),
                (good, None, 'access-keys'),
                (good, {**ACCESS, 'token_kind': 'Bearer'}, 'access-kind'),
                (good, {**ACCESS, 'token_kind': None}, 'access-kind'),
                (good, {**ACCESS, 'token': None}, 'access-token'),
                (good, {**ACCESS, 'token': 'a' * 4097}, 'access-token'),
                (good, {**ACCESS, 'tenant_id': ''}, 'access-tenant'),
                (good, {**ACCESS, 'tenant_id': 'a' * 129}, 'access-tenant'),
                (good, {**ACCESS, 'expires_at': '2027-01-01T00:00:00'}, 'access-expiry'),
                (good, {**ACCESS, 'expires_at': 1798761600}, 'access-expiry'),
                (good, {**ACCESS, 'verified_at': 'yesterday'}, 'access-verified')):
            with self.subTest(what=what):
                self.assertEqual(session.handle({'op': 'save_access', 'expected': expected, 'access': access}),
                                 {'status': 'invalid', 'what': what})
        self.put(record(2 ** 53 - 1))
        self.assertEqual(session.handle({'op': 'enroll', 'contact': OTHER_CONTACT}),
                         {'status': 'invalid', 'what': 'record'})
        self.assertEqual(session.handle({'op': 'save_access', 'access': ACCESS,
                                         'expected': {'generation': 2 ** 53 - 1, 'contact': CONTACT}}),
                         {'status': 'invalid', 'what': 'record'})
        self.assertEqual(self.store.writes, [])

    def test_a_differing_read_back_is_an_error_after_exactly_one_write_and_the_next_read_decides(self):
        session = self.opened()
        self.store.alter = lambda value: value.replace(CONTACT, OTHER_CONTACT)
        self.assertEqual(session.handle({'op': 'enroll', 'contact': CONTACT}), {'status': 'error'})
        self.assertEqual(self.store.calls, ['get', 'add', 'get'])
        self.store.alter = None
        self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': record(1, OTHER_CONTACT)})
        self.put(record())
        self.store.calls.clear()
        self.store.alter = lambda value: value + ' '
        self.assertEqual(session.handle({'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT},
                                         'access': ACCESS}), {'status': 'error'})
        self.assertEqual(self.store.calls, ['get', 'update', 'get'])
        self.store.alter = None
        self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': record(2, access=ACCESS)})

    def test_keychain_failures_become_fixed_statuses_without_values(self):
        from keyring.errors import KeyringLocked
        self.put(record(access=ACCESS))
        session = self.opened()
        requests = ({'op': 'read'}, {'op': 'enroll', 'contact': OTHER_CONTACT},
                    {'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT}, 'access': ACCESS})
        for failure, status in ((KeyringLocked('locked ' + TOKEN), 'locked'), (RuntimeError(TOKEN), 'error'),
                                (OSError(CONTACT), 'error')):
            self.store.failure = failure
            for request in requests:
                self.assertEqual(session.handle(request), {'status': status})
        self.store.failure = None
        self.assertEqual(self.stored(), record(access=ACCESS))

    def test_protocol_violations_stop_the_helper_without_a_reply_or_a_keychain_call(self):
        unopened = ({'op': 'read'}, {'op': 'close'}, {'op': 'enroll', 'contact': CONTACT}, {'op': 'export'},
                    {'op': 'open'}, {'op': 'open', 'profile': 'main', 'lock_root': self.lock_root, 'backend': 'file'},
                    {'profile': 'main', 'lock_root': self.lock_root}, {'op': 7}, [], None, 'open')
        for request in unopened:
            self.assertIsNone(self.stops(self.session(), request))
        self.assertFalse(os.path.exists(self.lock_root))
        self.put(record())
        opened = ({'op': 'open', 'profile': 'main', 'lock_root': self.lock_root}, {'op': 'export'},
                  {'op': 'read', 'profile': 'main'}, {'op': 'enroll'}, {'op': 'enroll', 'contact': CONTACT, 'access': ACCESS},
                  {'op': 'save_access', 'access': ACCESS}, {'op': 'delete'}, {'op': 'close', 'force': True})
        for index, request in enumerate(opened):
            session = self.opened(f'p{index}')
            self.assertIsNone(self.stops(session, request))
        self.assertEqual(self.store.calls, [])

    def test_close_replies_closed_and_stops_successfully(self):
        session = self.opened()
        with self.assertRaises(self.helper._Stop) as caught:
            session.handle({'op': 'close'})
        self.assertEqual((caught.exception.reply, caught.exception.code), ({'status': 'closed'}, 0))

    def test_open_refuses_invalid_profiles_and_lock_roots_without_creating_anything(self):
        for profile in ('', 'Main', '../main', 'a/b', 'a' * 33, 'main\n', '.', '..', '.main', 'main.', 'a..b',
                        'lifeng.wei\n', 'a' * 16 + '.' + 'b' * 16, 7, None):
            self.assertEqual(self.stops(self.session(), {'op': 'open', 'profile': profile, 'lock_root': self.lock_root}),
                             {'status': 'error'})
        for lock_root in ('profiles', '', self.lock_root + '/../profiles', self.lock_root + '/', 7, None,
                          self.lock_root + '\0'):
            self.assertEqual(self.stops(self.session(), {'op': 'open', 'profile': 'main', 'lock_root': lock_root}),
                             {'status': 'error'})
        self.assertFalse(os.path.exists(self.lock_root))
        self.assertEqual(self.store.calls, [])

    def test_lock_uses_the_shared_profile_lock_path_with_private_modes_and_is_never_removed(self):
        session = self.opened()
        for directory in (self.lock_path.parent.parent, self.lock_path.parent):
            self.assertEqual(os.stat(directory).st_mode & 0o777, 0o700)
        self.assertEqual(os.stat(self.lock_path).st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(self.lock_path.read_text()), {'version': 1, 'ownerPid': os.getpid()})
        self.assertFalse(os.get_inheritable(session.lock))
        self.stops(session, {'op': 'close'})
        self.assertTrue(self.lock_path.exists())

    def test_a_dotted_profile_has_its_own_lock_file_and_keychain_account(self):
        session = self.opened('lifeng.wei')
        self.assertTrue(self.lock_path.with_name('lifeng.wei.lock').is_file())
        self.assertFalse(self.lock_path.exists())
        self.assertEqual(session.handle({'op': 'enroll', 'contact': CONTACT})['status'], 'written')
        self.assertEqual(list(self.store.items), [(SERVICE, 'lifeng.wei')])

    def test_existing_loose_lock_directories_and_file_are_made_private(self):
        self.lock_path.parent.mkdir(parents=True)
        self.lock_path.write_text('old')
        for path in (self.lock_path.parent.parent, self.lock_path.parent, self.lock_path):
            os.chmod(path, 0o755)
        self.opened()
        self.assertEqual([os.stat(path).st_mode & 0o777 for path in
                          (self.lock_path.parent.parent, self.lock_path.parent, self.lock_path)], [0o700, 0o700, 0o600])

    def test_a_held_lock_is_busy_immediately_without_a_keychain_call_and_other_profiles_stay_free(self):
        self.opened()
        self.assertEqual(self.stops(self.session(), {'op': 'open', 'profile': 'main', 'lock_root': self.lock_root}),
                         {'status': 'busy'})
        self.assertEqual(self.store.calls, [])
        self.opened('other')

    def test_symlinked_lock_path_components_are_refused(self):
        real = self.directory / 'real'
        real.mkdir()
        os.symlink(real, self.lock_root)
        self.assertEqual(self.stops(self.session(), {'op': 'open', 'profile': 'main', 'lock_root': self.lock_root}),
                         {'status': 'error'})
        os.unlink(self.lock_root)
        for link in (Path(self.lock_root) / '.locks', self.lock_path.parent, self.lock_path):
            with self.subTest(link=link.name):
                shutil.rmtree(self.lock_root, True)
                link.parent.mkdir(parents=True)
                target = self.directory / ('target-' + link.name)
                if link == self.lock_path:
                    target.write_text('')
                else:
                    target.mkdir()
                os.symlink(target, link)
                self.assertEqual(self.stops(self.session(), {'op': 'open', 'profile': 'main', 'lock_root': self.lock_root}),
                                 {'status': 'error'})
        self.assertEqual(os.listdir(real), [])

    def test_a_lock_path_that_no_longer_names_the_held_file_stops_before_any_write(self):
        def replace_file():
            os.rename(self.lock_path, self.lock_path.with_suffix('.moved'))
            self.lock_path.write_text('')

        def remove_file():
            os.unlink(self.lock_path)

        def replace_directory():
            os.rename(self.lock_path.parent, self.lock_path.parent.with_name('moved'))
            self.lock_path.parent.mkdir()
            self.lock_path.write_text('')

        def symlink_directory():
            os.rename(self.lock_path.parent, self.lock_path.parent.with_name('moved'))
            os.symlink(self.lock_path.parent.with_name('moved'), self.lock_path.parent)

        requests = (({'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT}, 'access': ACCESS},
                     {'status': 'lost'}), ({'op': 'enroll', 'contact': OTHER_CONTACT}, None))
        for index, lose in enumerate((replace_file, remove_file, replace_directory, symlink_directory)):
            for request, reply in requests:
                with self.subTest(lose=lose.__name__, op=request['op']):
                    shutil.rmtree(self.lock_root, True)
                    self.put(record())
                    session = self.opened()
                    self.assertEqual(session.handle({'op': 'read'}), {'status': 'found', 'record': record()})
                    lose()
                    self.assertEqual(self.stops(session, request), reply)
                    self.assertEqual(self.stored(), record())
        self.assertEqual(self.store.writes, [])

    def test_only_macos_gets_a_backend_and_it_has_no_set_or_delete_entry_point(self):
        with patch.object(sys, 'platform', 'linux'):
            session = self.helper.Session()
            self.assertEqual(self.stops(session, {'op': 'open', 'profile': 'main', 'lock_root': self.lock_root}),
                             {'status': 'error'})
        self.assertFalse(os.path.exists(self.lock_root))
        if sys.platform == 'darwin':
            # Constructs the backend and binds symbols only; no Keychain item is read or written.
            from keyring.backends.macOS import Keyring
            backend = self.helper._os_backend()
            self.assertIs(type(backend), self.helper._LoginKeychain)
            self.assertIs(type(backend._reader), Keyring)
            self.assertIsNone(backend._reader.keychain)
            self.assertEqual(sorted(name for name in dir(backend) if name.endswith('_password')),
                             ['add_password', 'get_password', 'update_password'])


class FakeSecurity:
    """Stand-ins for the four Security.framework item calls over an in-memory item table.

    They receive the real CoreFoundation dictionaries the backend builds and
    record them decoded, so a test sees exactly which attributes were passed.
    """

    KEYS = ('kSecClass', 'kSecAttrService', 'kSecAttrAccount', 'kSecValueData', 'kSecMatchLimit', 'kSecReturnData')

    def __init__(self, api):
        import ctypes
        self.api, self.ctypes = api, ctypes
        self.items, self.calls, self.status, self.hide_next_read = {}, [], {}, False
        pointer, found = ctypes.c_void_p, api._found
        for name, result, arguments in (
                ('CFDictionaryGetCount', ctypes.c_long, (pointer,)),
                ('CFDictionaryGetValue', pointer, (pointer, pointer)),
                ('CFGetTypeID', ctypes.c_ulong, (pointer,)),
                ('CFDataGetTypeID', ctypes.c_ulong, ()),
                ('CFDataCreate', pointer, (pointer, ctypes.c_char_p, ctypes.c_long)),
                ('CFStringGetCString', ctypes.c_ubyte, (pointer, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32))):
            function = getattr(found, name)
            function.restype, function.argtypes = result, arguments
        self.found = found

    def decode(self, dictionary):
        """{key name: value} of one dictionary; every entry must be a key listed in KEYS."""
        api, found, decoded = self.api, self.found, {}
        for name in self.KEYS:
            value = found.CFDictionaryGetValue(dictionary, api.k_(name))
            if value is None:
                continue
            if name == 'kSecClass':
                assert value == api.k_('kSecClassGenericPassword').value
                decoded[name] = 'kSecClassGenericPassword'
            elif name in ('kSecAttrService', 'kSecAttrAccount'):
                text = self.ctypes.create_string_buffer(1024)
                assert found.CFStringGetCString(value, text, len(text), 0x08000100)
                decoded[name] = text.value.decode()
            elif name == 'kSecValueData':
                assert found.CFGetTypeID(value) == found.CFDataGetTypeID(), 'kSecValueData is not CFData'
                decoded[name] = self.ctypes.string_at(api.CFDataGetBytePtr(value), api.CFDataGetLength(value))
            else:
                decoded[name] = True
        assert found.CFDictionaryGetCount(dictionary) == len(decoded), 'unexpected dictionary entry'
        return decoded

    def _begin(self, name, *dictionaries):
        decoded = [self.decode(dictionary) for dictionary in dictionaries]
        self.calls.append((name, *decoded))
        return (decoded[0]['kSecAttrService'], decoded[0]['kSecAttrAccount']), decoded, self.status.get(name, 0)

    def copy(self, query, result):
        key, _decoded, status = self._begin('copy', query)
        hidden, self.hide_next_read = self.hide_next_read, False
        if status:
            return status
        if hidden or key not in self.items:
            return self.api.error.item_not_found
        result._obj.value = self.found.CFDataCreate(None, self.items[key], len(self.items[key]))
        return 0

    def add(self, attributes, _result):
        key, decoded, status = self._begin('add', attributes)
        if status:
            return status
        if key in self.items:
            return -25299  # errSecDuplicateItem
        self.items[key] = decoded[0]['kSecValueData']
        return 0

    def update(self, query, attributes):
        key, decoded, status = self._begin('update', query, attributes)
        if status:
            return status
        if key not in self.items:
            return self.api.error.item_not_found
        self.items[key] = decoded[1]['kSecValueData']
        return 0

    def delete(self, _query):
        self.calls.append(('delete',))
        return 0


@unittest.skipUnless(sys.platform == 'darwin', 'the Security.framework backend exists on macOS only')
class SecurityCallTests(Workspace):
    """The production backend with every Security item call replaced.

    Real CoreFoundation dictionaries are built and inspected; no Keychain item
    is read, added, updated or deleted. The profile name is one no real profile
    uses.
    """

    PROFILE = 'unit-test-only'

    def setUp(self):
        super().setUp()
        from keyring.backends.macOS import api
        from packages.expedia import _keychain_helper as helper
        self.security = FakeSecurity(api)
        for name, fake in (('SecItemCopyMatching', self.security.copy), ('SecItemAdd', self.security.add),
                           ('SecItemDelete', self.security.delete)):
            patcher = patch.object(api, name, fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        backend = helper._os_backend()
        backend._update = self.security.update
        self.session = helper.Session(backend)
        self.addCleanup(lambda: self.session.lock is not None and os.close(self.session.lock))
        self.addCleanup(lambda: self.assertNotIn(('delete',), self.security.calls))
        self.assertEqual(self.session.handle({'op': 'open', 'profile': self.PROFILE, 'lock_root': self.lock_root}),
                         {'status': 'opened'})
        self.key = (SERVICE, self.PROFILE)
        self.item = {'kSecClass': 'kSecClassGenericPassword', 'kSecAttrService': SERVICE,
                     'kSecAttrAccount': self.PROFILE}

    @staticmethod
    def raw(value):
        return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()

    def names(self):
        return [call[0] for call in self.security.calls]

    def test_a_first_enrollment_adds_one_generic_password_item_with_utf8_data(self):
        self.assertEqual(self.session.handle({'op': 'read'}), {'status': 'missing'})
        self.security.calls.clear()
        self.assertEqual(self.session.handle({'op': 'enroll', 'contact': CONTACT}),
                         {'status': 'written', 'record': record()})
        self.assertEqual(self.names(), ['copy', 'add', 'copy'])
        self.assertEqual(self.security.calls[1], ('add', {**self.item, 'kSecValueData': self.raw(record())}))
        self.assertEqual(self.security.items, {self.key: self.raw(record())})

    def test_later_writes_update_the_existing_item_in_place_with_cfdata(self):
        self.security.items[self.key] = self.raw(record())
        saved = self.session.handle({'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT},
                                     'access': ACCESS})
        self.assertEqual(saved, {'status': 'written', 'record': record(2, access=ACCESS)})
        self.assertEqual(self.names(), ['copy', 'update', 'copy'])
        self.assertEqual(self.security.calls[1],
                         ('update', self.item, {'kSecValueData': self.raw(record(2, access=ACCESS))}))
        self.security.calls.clear()
        self.assertEqual(self.session.handle({'op': 'enroll', 'contact': OTHER_CONTACT}),
                         {'status': 'written', 'record': record(3, OTHER_CONTACT)})
        self.assertEqual(self.names(), ['copy', 'update', 'copy'])
        self.assertEqual(self.security.calls[1], ('update', self.item, {'kSecValueData': self.raw(record(3, OTHER_CONTACT))}))
        self.assertEqual(self.session.handle({'op': 'read'}), {'status': 'found', 'record': record(3, OTHER_CONTACT)})

    def test_a_refused_update_keeps_the_old_bytes_and_never_adds(self):
        before = self.raw(record(4, access=ACCESS))
        self.security.items[self.key] = before
        newer = {**ACCESS, 'token': 'synthetic-newer-token', 'tenant_id': 'tenant-newer'}
        requests = ({'op': 'save_access', 'expected': {'generation': 4, 'contact': CONTACT}, 'access': newer},
                    {'op': 'enroll', 'contact': OTHER_CONTACT})
        # Denied, interaction not allowed, item not found, and an unlisted status.
        for code, status in ((-128, 'locked'), (-25308, 'error'), (-25300, 'error'), (-50, 'error')):
            self.security.status = {'update': code}
            for request in requests:
                with self.subTest(code=code, op=request['op']):
                    self.security.calls.clear()
                    self.assertEqual(self.session.handle(request), {'status': status})
                    self.assertEqual(self.names(), ['copy', 'update'])
                    self.assertEqual(self.security.items, {self.key: before})
        self.security.status = {}
        self.assertEqual(self.session.handle({'op': 'read'}), {'status': 'found', 'record': record(4, access=ACCESS)})

    def test_a_refused_or_duplicate_add_never_overwrites_or_updates(self):
        for code, status in ((-128, 'locked'), (-25308, 'error')):
            self.security.status = {'add': code}
            self.security.calls.clear()
            self.assertEqual(self.session.handle({'op': 'enroll', 'contact': CONTACT}), {'status': status})
            self.assertEqual(self.names(), ['copy', 'add'])
            self.assertEqual(self.security.items, {})
        self.security.status = {}
        before = self.raw(record(3, access=ACCESS))
        self.security.items[self.key] = before
        self.security.hide_next_read = True  # the item appeared after the helper read it as absent
        self.security.calls.clear()
        self.assertEqual(self.session.handle({'op': 'enroll', 'contact': OTHER_CONTACT}), {'status': 'error'})
        self.assertEqual(self.names(), ['copy', 'add'])
        self.assertEqual(self.security.items, {self.key: before})

    def test_a_denied_read_is_locked_and_null_access_reaches_no_security_call(self):
        self.security.items[self.key] = self.raw(record(2, access=ACCESS))
        self.security.status = {'copy': -128}
        self.assertEqual(self.session.handle({'op': 'read'}), {'status': 'locked'})
        self.security.status = {}
        self.security.calls.clear()
        self.assertEqual(self.session.handle({'op': 'save_access', 'expected': {'generation': 2, 'contact': CONTACT},
                                              'access': None}), {'status': 'invalid', 'what': 'access-keys'})
        self.assertEqual(self.security.calls, [])
        self.assertEqual(self.security.items, {self.key: self.raw(record(2, access=ACCESS))})


def helper_command(store, lease=None):
    lease = '' if lease is None else f', {lease!r}'
    program = (f'import sys; sys.path.insert(0, {str(ROOT)!r}); '
               'from packages.expedia.test_keychain_helper import FileBackend; '
               'from packages.expedia._keychain_helper import serve; '
               f'raise SystemExit(serve(FileBackend({str(store)!r}){lease}))')
    return [sys.executable, '-I', '-B', '-X', 'utf8', '-c', program]


class ProcessTests(Workspace):
    def setUp(self):
        super().setUp()
        self.store = self.directory / 'store'
        self.item = self.store / f'{SERVICE}.main'

    def start(self, lease=None):
        process = subprocess.Popen(helper_command(self.store, lease), cwd='/', env={'HOME': str(self.directory)},
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

        def stop():
            process.kill()
            process.wait()
            for stream in (process.stdin, process.stdout, process.stderr):
                stream.close()
        self.addCleanup(stop)
        return process

    def ask(self, process, request):
        frame = request if isinstance(request, bytes) else json.dumps(request).encode() + b'\n'
        process.stdin.write(frame)
        process.stdin.flush()
        line = process.stdout.readline()
        return json.loads(line) if line else None

    def open(self, process):
        return self.ask(process, {'op': 'open', 'profile': 'main', 'lock_root': self.lock_root})

    def calls(self):
        try:
            return (self.store / 'calls').read_text().split()
        except FileNotFoundError:
            return []

    def enrolled(self):
        process = self.start()
        self.assertEqual(self.open(process), {'status': 'opened'})
        self.assertEqual(self.ask(process, {'op': 'enroll', 'contact': CONTACT}), {'status': 'written', 'record': record()})
        return process

    def test_replies_stay_one_clean_json_line_despite_backend_output_and_close_exits_zero(self):
        process = self.enrolled()
        self.assertEqual(self.ask(process, {'op': 'read'}), {'status': 'found', 'record': record()})
        self.assertEqual(self.ask(process, {'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT},
                                            'access': ACCESS}), {'status': 'written', 'record': record(2, access=ACCESS)})
        self.assertEqual(self.ask(process, {'op': 'close'}), {'status': 'closed'})
        self.assertEqual(process.wait(5), 0)
        self.assertEqual((process.stdout.read(), process.stderr.read()), (b'', b''))
        self.assertEqual(json.loads(self.item.read_text()), record(2, access=ACCESS))
        self.assertEqual(self.calls(), ['get', 'add', 'get', 'get', 'get', 'update', 'get'])

    def test_failures_send_no_value_or_traceback_on_either_stream(self):
        process = self.enrolled()
        (self.store / 'fault').write_text('fail')
        self.assertEqual(self.ask(process, {'op': 'read'}), {'status': 'error'})
        (self.store / 'fault').write_text('locked')
        self.assertEqual(self.ask(process, {'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT},
                                            'access': ACCESS}), {'status': 'locked'})
        process.stdin.close()
        self.assertEqual(process.wait(5), 1)
        self.assertEqual((process.stdout.read(), process.stderr.read()), (b'', b''))

    def test_end_of_input_malformed_unknown_and_oversized_frames_exit_without_a_reply_or_write(self):
        save = {'op': 'save_access', 'expected': {'generation': 1, 'contact': CONTACT}, 'access': ACCESS}
        whole = json.dumps(save).encode()
        padded = json.dumps({**save, 'pad': 'x' * 17000}).encode() + b'\n'
        self.assertGreater(len(padded), 16 * 1024)
        frames = (b'', whole, whole[:40], b'not json\n', b'[]\n', b'{"op":"export"}\n', b'\xff\xfe\n',
                  json.dumps({**save, 'extra': 1}).encode() + b'\n', b'{"op":"read","op":"read"}\n',
                  b'{"op":"save_access","expected":NaN,"access":null}\n', padded, b'x' * 20000)
        for frame in frames:
            with self.subTest(frame=frame[:24]):
                shutil.rmtree(self.directory / 'profiles', True)
                shutil.rmtree(self.store, True)
                process = self.enrolled()
                self.assertEqual(self.calls(), ['get', 'add', 'get'])
                process.stdin.write(frame)
                process.stdin.close()
                self.assertEqual(process.wait(5), 1)
                self.assertEqual((process.stdout.read(), process.stderr.read()), (b'', b''))
                self.assertEqual(self.calls(), ['get', 'add', 'get'])
                self.assertEqual(json.loads(self.item.read_text()), record())

    def test_another_process_is_busy_while_the_lock_is_held_and_acquires_after_the_holder_is_killed(self):
        holder = self.enrolled()
        calls = self.calls()
        second = self.start()
        self.assertEqual(self.open(second), {'status': 'busy'})
        self.assertEqual(second.wait(5), 1)
        self.assertEqual(self.calls(), calls)
        self.assertEqual(json.loads(self.lock_path.read_text())['ownerPid'], holder.pid)
        holder.send_signal(signal.SIGKILL)
        holder.wait(5)
        third = self.start()
        self.assertEqual(self.open(third), {'status': 'opened'})
        self.assertEqual(self.ask(third, {'op': 'read'}), {'status': 'found', 'record': record()})
        self.assertEqual(json.loads(self.lock_path.read_text())['ownerPid'], third.pid)

    def test_the_lease_ends_the_helper_and_frees_the_lock_while_the_caller_keeps_the_pipe_open(self):
        process = self.start(0.5)
        self.assertEqual(self.open(process), {'status': 'opened'})
        self.assertEqual(process.wait(5), -signal.SIGALRM)
        self.assertEqual(self.open(self.start()), {'status': 'opened'})

    def test_the_lease_ends_a_helper_blocked_inside_a_store_call(self):
        process = self.enrolled()
        process.kill()
        process.wait()
        (self.store / 'fault').write_text('hang')
        blocked = self.start(0.5)
        self.assertEqual(self.open(blocked), {'status': 'opened'})
        blocked.stdin.write(json.dumps({'op': 'enroll', 'contact': OTHER_CONTACT}).encode() + b'\n')
        blocked.stdin.flush()
        self.assertEqual(blocked.wait(5), -signal.SIGALRM)
        self.assertEqual(json.loads(self.item.read_text()), record())


if __name__ == '__main__':
    unittest.main()
