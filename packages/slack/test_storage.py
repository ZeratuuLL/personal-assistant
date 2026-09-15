import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from filelock import FileLock

from packages.device_state.files import StateError, atomic_write, private_directory, read_json, write_json
from packages.slack.storage import DeviceStore, snapshot
import packages.slack.storage as storage

CONFIG = {'client_id': '123.456', 'redirect_uri': 'http://127.0.0.1:3119/callback/slack'}


def tokens(value='synthetic-access'):
    return {'client_id': CONFIG['client_id'], 'expires_at': 1234567890,
            'token': {'access_token': value, 'refresh_token': 'synthetic-refresh', 'token_type': 'Bearer'}}


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.repo = self.base / 'checkout'
        self.repo.mkdir()
        self.device = self.base / 'device'
        self.legacy = self.repo / '.data' / 'slack'

    def store(self, repo=None, extra=None):
        return DeviceStore(repo or self.repo, self.device, extra)

    def seed(self, directory=None, value='synthetic-access'):
        directory = directory or self.legacy
        private_directory(directory)
        write_json(directory / 'config.json', CONFIG)
        write_json(directory / 'tokens.json', tokens(value))
        return directory

    def test_migrates_once_and_preserves_legacy_lock_inode(self):
        self.seed()
        with FileLock(self.legacy / 'connection.lock'):
            inode = (self.legacy / 'connection.lock').stat().st_ino
        write_json(self.legacy / 'arguments.json', {'query': 'synthetic private query'})
        with self.store().open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
            self.assertEqual(directory.stat().st_mode & 0o777, 0o700)
            self.assertEqual((directory / 'tokens.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.legacy / 'connection.lock').stat().st_ino, inode)
        self.assertEqual(set(p.name for p in self.legacy.iterdir()), {'connection.lock', 'MIGRATED'})
        archives = list((self.device / 'archives' / 'slack').iterdir())
        self.assertEqual(len(archives), 1)
        self.assertEqual(read_json(archives[0] / 'arguments.json'), {'query': 'synthetic private query'})
        with self.store().open():
            pass
        self.assertEqual(list((self.device / 'archives' / 'slack').iterdir()), archives)

    def test_new_linked_worktree_finds_main_and_state_survives_checkout_removal(self):
        def git(*args):
            subprocess.run(['git', '-C', str(self.repo), *args], check=True, capture_output=True)
        git('init', '-b', 'main')
        git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture')
        linked = self.base / 'linked'
        git('worktree', 'add', '-b', 'fixture-worker', str(linked))
        self.seed()
        with self.store(linked).open() as first:
            expected = snapshot(first)
        git('worktree', 'remove', str(linked))
        unrelated = self.base / 'unrelated-clone'
        unrelated.mkdir()
        with self.store(unrelated).open() as second:
            self.assertEqual(snapshot(second), expected)
        with self.store().open() as third:
            self.assertEqual(third, first)

    def test_conflicts_classified_before_any_source_is_removed(self):
        self.seed()
        other = self.base / 'other'
        self.seed(other / '.data' / 'slack', 'different-access')
        with self.assertRaisesRegex(StateError, 'migration conflict'):
            with self.store(extra=other).open():
                self.fail('must stop')
        self.assertTrue((self.legacy / 'tokens.json').exists())
        self.assertTrue((other / '.data' / 'slack' / 'tokens.json').exists())
        self.assertFalse((self.device / 'slack' / 'config.json').exists())

    def test_device_app_conflict_is_not_bypassed_by_existing_config(self):
        self.seed()
        current = self.seed(self.device / 'slack')
        write_json(current / 'config.json', {**CONFIG, 'redirect_uri': 'http://127.0.0.1:4123/callback/other'})
        with self.assertRaisesRegex(StateError, 'migration conflict'):
            with self.store().open():
                pass
        self.assertTrue((self.legacy / 'config.json').exists())

    def test_identical_candidates_and_config_only_source_are_consolidated(self):
        self.seed()
        other = self.base / 'other'
        self.seed(other / '.data' / 'slack')
        (other / '.data' / 'slack' / 'tokens.json').unlink()
        with self.store(extra=other).open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
        self.assertFalse((other / '.data' / 'slack' / 'config.json').exists())

    def test_busy_legacy_and_device_connections_do_not_migrate(self):
        self.seed()
        for lock_path in (self.legacy / 'connection.lock', self.device / 'slack' / 'connection.lock'):
            private_directory(lock_path.parent)
            with FileLock(lock_path):
                with self.assertRaisesRegex(StateError, 'busy'):
                    with self.store().open():
                        pass
            self.assertTrue((self.legacy / 'tokens.json').exists())

    def test_file_publication_failure_recovers_on_next_ordinary_open(self):
        self.seed()
        real_write = storage.atomic_write
        failed = False
        def fail_token(path, data):
            nonlocal failed
            if path == self.device / 'slack' / 'tokens.json' and not failed:
                failed = True
                raise OSError('synthetic disk failure')
            return real_write(path, data)
        with patch.object(storage, 'atomic_write', side_effect=fail_token):
            with self.assertRaises(OSError):
                with self.store().open():
                    pass
        self.assertTrue((self.device / 'slack' / 'migration.json').exists())
        self.assertTrue((self.legacy / 'tokens.json').exists())
        with self.store().open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
        self.assertFalse((self.device / 'slack' / 'migration.json').exists())

    def test_journal_archive_and_receipt_write_failures_preserve_recovery(self):
        # Crash at each durable metadata boundary, then retry the ordinary path.
        for phase in ('archive', 'journal', 'receipt'):
            with self.subTest(phase=phase):
                root = self.base / phase
                repository = root / 'repo'
                legacy = self.seed(repository / '.data' / 'slack')
                device = root / 'device'
                real_write = storage.atomic_write
                real_json = storage.write_json
                def fail_archive(path, data):
                    if phase == 'archive' and 'archives' in path.parts:
                        raise OSError('synthetic archive failure')
                    return real_write(path, data)
                def fail_metadata(path, data):
                    if ((phase == 'journal' and path.name == 'migration.json')
                            or (phase == 'receipt' and path.parent.name == 'receipts')):
                        raise OSError('synthetic metadata failure')
                    return real_json(path, data)
                with patch.object(storage, 'atomic_write', side_effect=fail_archive), patch.object(storage, 'write_json', side_effect=fail_metadata):
                    with self.assertRaises(OSError):
                        with DeviceStore(repository, device).open():
                            pass
                self.assertTrue((legacy / 'tokens.json').exists())
                with DeviceStore(repository, device).open() as directory:
                    self.assertEqual(read_json(directory / 'tokens.json'), tokens())
                self.assertFalse((legacy / 'tokens.json').exists())

    def test_partial_source_cleanup_and_receipt_failure_are_recoverable(self):
        self.seed()
        real_unlink = Path.unlink
        failed = False
        def fail_once(path, *args, **kwargs):
            nonlocal failed
            if path == self.legacy / 'tokens.json' and not failed:
                failed = True
                raise OSError('synthetic interruption')
            return real_unlink(path, *args, **kwargs)
        with patch.object(Path, 'unlink', fail_once):
            with self.assertRaises(OSError):
                with self.store().open():
                    pass
        self.assertFalse((self.legacy / 'config.json').exists())
        self.assertTrue((self.legacy / 'tokens.json').exists())
        with self.store().open():
            pass
        self.assertFalse((self.legacy / 'tokens.json').exists())

    def test_stale_leftover_receipt_preserves_rotated_device_token(self):
        self.seed()
        original = snapshot(self.legacy)
        with self.store().open() as directory:
            write_json(directory / 'tokens.json', tokens('rotated-device-token'))
        for name, data in original.items():
            atomic_write(self.legacy / name, data)
        with self.store().open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens('rotated-device-token'))
        self.assertFalse((self.legacy / 'tokens.json').exists())

    def test_reused_store_rechecks_legacy_contents_after_each_request(self):
        self.seed()
        store = self.store()
        with store.open():
            pass
        self.seed(value='new-conflicting-token')
        with self.assertRaisesRegex(StateError, 'migration conflict'):
            with store.open():
                pass

    def test_recovery_does_not_overwrite_changed_device_or_source(self):
        self.seed()
        with patch.object(storage.DeviceStore, 'cleanup', side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                with self.store().open():
                    pass
        write_json(self.device / 'slack' / 'tokens.json', tokens('unexpected-new-token'))
        with self.assertRaisesRegex(StateError, 'migration conflict'):
            with self.store().open():
                pass
        self.assertEqual(read_json(self.device / 'slack' / 'tokens.json'), tokens('unexpected-new-token'))
        self.assertTrue((self.legacy / 'tokens.json').exists())

    def test_other_clone_finishes_pending_migration_after_old_checkout_is_deleted(self):
        self.seed()
        with patch.object(storage.DeviceStore, 'cleanup', side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                with self.store().open():
                    pass
        shutil.rmtree(self.repo)
        other = self.base / 'another-clone'
        other.mkdir()
        with self.store(other).open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
            self.assertFalse((directory / 'migration.json').exists())

    def test_invalid_source_and_unsafe_paths_preserve_files(self):
        self.seed()
        atomic_write(self.legacy / 'tokens.json', b'{broken-secret-data')
        with self.assertRaises(StateError) as caught:
            with self.store().open():
                pass
        self.assertNotIn('broken-secret-data', str(caught.exception))
        self.assertTrue((self.legacy / 'tokens.json').exists())
        (self.repo / '.git').mkdir()
        with self.assertRaisesRegex(StateError, 'checkout'):
            DeviceStore(self.repo, self.repo / 'unsafe-state')
        link = self.base / 'repo-link'
        link.symlink_to(self.repo, target_is_directory=True)
        with self.assertRaisesRegex(StateError, 'checkout'):
            DeviceStore(self.repo, link / 'unsafe-state')

    def test_symlinked_device_or_legacy_files_are_rejected(self):
        self.seed()
        target = self.base / 'other-private'
        target.mkdir()
        self.device.symlink_to(target, target_is_directory=True)
        with self.assertRaises(StateError):
            with self.store().open():
                pass
        self.device.unlink()
        (self.legacy / 'tokens.json').unlink()
        (self.legacy / 'tokens.json').symlink_to(target / 'tokens.json')
        with self.assertRaises(StateError):
            with self.store().open():
                pass

    def test_missing_state_is_not_an_implicit_login(self):
        with self.store().open() as directory:
            self.assertEqual(snapshot(directory), {})

    def test_arguments_only_source_does_not_block_main_connection(self):
        private_directory(self.legacy)
        write_json(self.legacy / 'arguments.json', {'query': 'synthetic query'})
        old_main = self.base / 'main'
        self.seed(old_main / '.data' / 'slack')
        with self.store(extra=old_main).open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
        self.assertFalse((self.legacy / 'arguments.json').exists())
        self.assertEqual(len(list((self.device / 'archives' / 'slack').glob('*/arguments.json'))), 1)

    def test_arguments_only_source_keeps_unconfigured_status_and_is_preserved(self):
        private_directory(self.legacy)
        write_json(self.legacy / 'arguments.json', {'query': 'synthetic query'})
        with self.store().open() as directory:
            self.assertFalse((directory / 'config.json').exists())
            self.assertFalse((directory / 'tokens.json').exists())
        self.assertFalse((self.legacy / 'arguments.json').exists())

    def test_token_without_config_remains_a_real_conflict(self):
        self.seed()
        (self.legacy / 'config.json').unlink()
        with self.assertRaisesRegex(StateError, 'tokens have no app settings'):
            with self.store().open():
                pass
        self.assertTrue((self.legacy / 'tokens.json').exists())

    def test_unrelated_file_named_migrated_is_archived_before_notice_replacement(self):
        self.seed()
        atomic_write(self.legacy / 'MIGRATED', b'unrelated original note')
        with self.store().open():
            pass
        notes = list((self.device / 'archives' / 'slack').glob('*/MIGRATED'))
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0].read_bytes(), b'unrelated original note')

    def test_source_permissions_and_foreign_owner_fail_without_deleting(self):
        self.seed()
        (self.legacy / 'tokens.json').chmod(0o644)
        with self.assertRaisesRegex(StateError, 'owner-only'):
            with self.store().open():
                pass
        (self.legacy / 'tokens.json').chmod(0o600)
        uid = os.getuid()
        with patch('packages.device_state.files.os.getuid', return_value=uid + 1):
            with self.assertRaisesRegex(StateError, 'owner'):
                with self.store().open():
                    pass
        self.assertTrue((self.legacy / 'tokens.json').exists())

    def test_ordinary_permissions_on_initial_extras_are_archived_privately(self):
        self.seed()
        argument = self.legacy / 'arguments.json'
        argument.write_bytes(b'{"synthetic":true}')
        argument.chmod(0o644)
        with self.store().open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
        archived = next((self.device / 'archives/slack').glob('*/arguments.json'))
        self.assertEqual(archived.read_bytes(), b'{"synthetic":true}')
        self.assertEqual(archived.stat().st_mode & 0o777, 0o600)
        self.assertFalse(argument.exists())

    def test_later_extras_do_not_affect_ordinary_reuse_or_grow_archives(self):
        self.seed()
        with self.store().open():
            pass
        archives = list((self.device / 'archives/slack').iterdir())
        argument = self.legacy / 'arguments.json'
        argument.write_bytes(b'new artifact after migration')
        argument.chmod(0o644)
        # Ordinary calls do not even read oversized or symlinked later artifacts.
        large = self.legacy / 'large-extra'
        with large.open('wb') as stream:
            stream.truncate(17 * 1024 * 1024)
        (self.legacy / 'extra-link').symlink_to(large)
        for _ in range(2):
            with self.store().open() as directory:
                self.assertEqual(read_json(directory / 'tokens.json'), tokens())
        self.assertEqual(argument.read_bytes(), b'new artifact after migration')
        self.assertTrue((self.legacy / 'extra-link').is_symlink())
        self.assertEqual(list((self.device / 'archives/slack').iterdir()), archives)

    def test_explicit_extras_maintenance_preserves_credential_receipt_and_rotation(self):
        self.seed()
        original = snapshot(self.legacy)
        argument = self.legacy / 'arguments.json'
        atomic_write(argument, b'first version')
        store = self.store()
        with store.open() as directory:
            write_json(directory / 'tokens.json', tokens('rotated'))
        receipt_path = store.receipt_path(self.legacy)
        receipt_bytes = receipt_path.read_bytes()
        original_archive = Path(read_json(receipt_path)['archive'])
        original_bytes = snapshot(original_archive, extras=True)
        argument.write_bytes(b'new version')
        argument.chmod(0o644)
        atomic_write(self.legacy / 'MIGRATED', b'unrelated new marker contents')
        with self.store().open():
            pass
        self.assertEqual(argument.read_bytes(), b'new version')
        with DeviceStore(self.repo, self.device, migrate_extras=True).open():
            pass
        self.assertEqual(receipt_path.read_bytes(), receipt_bytes)
        self.assertEqual(snapshot(original_archive, extras=True), original_bytes)
        self.assertFalse(argument.exists())
        self.assertEqual((self.legacy / 'MIGRATED').read_bytes(), storage.NOTICE_DATA)
        self.assertTrue(any(p.read_bytes() == b'new version' for p in (self.device / 'archives/slack').glob('*/arguments.json')))
        for name, value in original.items():
            atomic_write(self.legacy / name, value)
        with self.store().open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens('rotated'))

    def test_changed_extra_during_pending_recovery_is_left_for_explicit_maintenance(self):
        self.seed()
        argument = self.legacy / 'arguments.json'
        atomic_write(argument, b'old artifact')
        with patch.object(storage.DeviceStore, 'cleanup', side_effect=OSError('interrupted')):
            with self.assertRaises(OSError):
                with self.store().open():
                    pass
        atomic_write(argument, b'new artifact')
        atomic_write(self.legacy / 'later.json', b'later artifact')
        with self.store().open() as directory:
            self.assertEqual(read_json(directory / 'tokens.json'), tokens())
        self.assertEqual(argument.read_bytes(), b'new artifact')
        self.assertTrue((self.legacy / 'later.json').exists())
        self.assertFalse((self.device / 'slack/migration.json').exists())

    def test_extra_archive_failure_preserves_source_and_ordinary_access(self):
        self.seed()
        with self.store().open():
            pass
        argument = self.legacy / 'arguments.json'
        atomic_write(argument, b'later artifact')
        with patch.object(storage.DeviceStore, 'archive_files', side_effect=OSError('archive failed')):
            with self.assertRaises(OSError):
                with DeviceStore(self.repo, self.device, migrate_extras=True).open():
                    pass
        self.assertEqual(argument.read_bytes(), b'later artifact')
        with self.store().open():
            pass
        with DeviceStore(self.repo, self.device, migrate_extras=True).open():
            pass
        self.assertFalse(argument.exists())

    def test_extra_changed_after_archive_verification_is_not_deleted(self):
        self.seed()
        with self.store().open():
            pass
        argument = self.legacy / 'arguments.json'
        atomic_write(argument, b'before')
        original_archive = storage.DeviceStore.archive_files
        def change_after_archive(store, source, files):
            result = original_archive(store, source, files)
            atomic_write(argument, b'after')
            return result
        with patch.object(storage.DeviceStore, 'archive_files', change_after_archive):
            with self.assertRaisesRegex(StateError, 'changed during archival'):
                with DeviceStore(self.repo, self.device, migrate_extras=True).open():
                    pass
        self.assertEqual(argument.read_bytes(), b'after')
        self.assertTrue(any(p.read_bytes() == b'before' for p in (self.device / 'archives/slack').glob('*/arguments.json')))

    def test_archive_permissions_remain_strict_after_extra_permission_relaxation(self):
        self.seed()
        atomic_write(self.legacy / 'arguments.json', b'original')
        store = self.store()
        with store.open():
            pass
        archive = Path(read_json(store.receipt_path(self.legacy))['archive'])
        (archive / 'arguments.json').chmod(0o644)
        with self.assertRaisesRegex(StateError, 'owner-only'):
            with DeviceStore(self.repo, self.device, migrate_extras=True).open():
                pass


if __name__ == '__main__':
    unittest.main()
