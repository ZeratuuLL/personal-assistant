import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from .archive import archive_legacy, move_verified, profile_lock
from .files import StateError, private_directory, read_json
from .cli import status


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.repo = self.base / 'repo'
        self.profile_root = self.repo / '.data' / 'browser-profiles'
        self.profile = self.profile_root / 'alaska' / 'fixture'
        private_directory(self.profile / 'Default')
        (self.profile / '.harness-profile.json').write_text('{"version":1}')
        (self.profile / 'Default' / 'synthetic-cookie-db').write_bytes(b'synthetic retained state')
        self.device = self.base / 'device'
        self.lock = self.profile_root / '.locks' / 'alaska' / 'fixture.lock'

    def test_moves_private_state_but_preserves_lock_inode_and_live_device_profiles(self):
        live = self.device / 'browser-profiles' / 'alaska' / 'fixture'
        private_directory(live)
        (live / 'current-session').write_bytes(b'current device fixture')
        with profile_lock(self.lock):
            inode = self.lock.stat().st_ino
        archives = archive_legacy([self.repo], self.device)
        self.assertEqual(len(archives), 1)
        self.assertEqual(self.lock.stat().st_ino, inode)
        self.assertFalse(self.profile.exists())
        copied = Path(archives[0]) / 'browser-profiles' / 'alaska' / 'fixture' / 'Default' / 'synthetic-cookie-db'
        self.assertEqual(copied.read_bytes(), b'synthetic retained state')
        self.assertEqual(copied.stat().st_mode & 0o777, 0o600)
        self.assertEqual((live / 'current-session').read_bytes(), b'current device fixture')
        self.assertEqual(archive_legacy([self.repo], self.device), [])
        self.assertEqual(status(self.repo, self.device)['legacy_locations'], [])

    def test_busy_and_unresolved_browser_locks_preserve_original(self):
        with profile_lock(self.lock):
            with self.assertRaisesRegex(StateError, 'busy'):
                archive_legacy([self.repo], self.device)
        for name in ('SingletonLock', '.harness-lock'):
            marker = self.profile / name
            marker.mkdir()
            with self.assertRaisesRegex(StateError, 'browser lock'):
                archive_legacy([self.repo], self.device)
            self.assertTrue(self.profile.exists())
            marker.rmdir()

    def test_backups_keep_nested_lock_inodes(self):
        backup = self.repo / '.data' / 'cleanup-backups' / 'old-preserved' / 'flight-login-local-data'
        old_lock = backup / 'browser-profiles' / '.locks' / 'united' / 'fixture.lock'
        with profile_lock(old_lock):
            inode = old_lock.stat().st_ino
        private_directory(backup / 'browser-profiles' / 'united' / 'fixture')
        (backup / 'browser-profiles' / 'united' / 'fixture' / 'synthetic-state').write_bytes(b'backup bytes')
        cache = backup / 'playwright-browsers'
        cache.mkdir()
        (cache / 'binary').write_bytes(b'synthetic downloaded executable')
        (cache / 'binary-link').symlink_to('binary')
        archives = archive_legacy([self.repo], self.device)
        self.assertEqual(old_lock.stat().st_ino, inode)
        self.assertFalse((backup / 'browser-profiles' / 'united').exists())
        retained = list(Path(archives[-1]).rglob('synthetic-state'))
        self.assertEqual(len(retained), 1)
        self.assertEqual(retained[0].read_bytes(), b'backup bytes')
        self.assertTrue((cache / 'binary-link').is_symlink())
        self.assertEqual((cache / 'binary').read_bytes(), b'synthetic downloaded executable')
        self.assertEqual(archive_legacy([self.repo], self.device), [])
        self.assertEqual(status(self.repo, self.device)['legacy_locations'], [])

    def test_link_or_checkout_inside_backup_is_rejected_before_moving(self):
        link = self.profile / 'unsafe-link'
        link.symlink_to(self.base / 'outside')
        with self.assertRaises(StateError):
            archive_legacy([self.repo], self.device)
        self.assertTrue(self.profile.exists())
        link.unlink()
        (self.profile / '.git').mkdir()
        with self.assertRaisesRegex(StateError, 'checkout'):
            archive_legacy([self.repo], self.device)

    def test_cross_filesystem_copy_verifies_and_removes_only_after_success(self):
        target = self.base / 'archive'
        real_stat = Path.stat
        def different_device(path, *args, **kwargs):
            info = real_stat(path, *args, **kwargs)
            if path == self.profile:
                fields = list(info)
                fields[2] += 1
                return os.stat_result(fields)
            return info
        with patch.object(Path, 'stat', different_device):
            move_verified(self.profile, target)
        self.assertFalse(self.profile.exists())
        self.assertEqual((target / 'Default' / 'synthetic-cookie-db').read_bytes(), b'synthetic retained state')

    def test_cross_filesystem_copy_failure_preserves_original(self):
        target = self.base / 'archive'
        real_stat = Path.stat
        def different_device(path, *args, **kwargs):
            info = real_stat(path, *args, **kwargs)
            if path == self.profile:
                fields = list(info)
                fields[2] += 1
                return os.stat_result(fields)
            return info
        with patch.object(Path, 'stat', different_device), patch('packages.device_state.archive.shutil.copytree', side_effect=OSError('fixture disk failure')):
            with self.assertRaises(OSError):
                move_verified(self.profile, target)
        self.assertTrue(self.profile.exists())
        self.assertFalse(target.exists())


if __name__ == '__main__':
    unittest.main()
