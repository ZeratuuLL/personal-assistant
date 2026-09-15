import io
import json
from contextlib import redirect_stderr
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from packages.device_state import files
from packages.device_state.archive import archive_legacy
from packages.device_state.cli import main, status
from packages.device_state.files import StateError, checkout_roots, discover_checkouts, outside_checkout, private_directory, write_json
from packages.slack.storage import DeviceStore, snapshot

CONFIG = {'client_id': '123.456', 'redirect_uri': 'http://127.0.0.1:3119/callback/slack'}
TOKENS = {'client_id': CONFIG['client_id'], 'token': {'access_token': 'synthetic', 'token_type': 'Bearer'}}


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.repo = self.base / 'repo'
        self.repo.mkdir()
        self.device = self.base / 'device'

    def git(self, *args):
        subprocess.run(['git', *map(str, args)], check=True, capture_output=True)

    def commit(self, repo):
        self.git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                 'commit', '--allow-empty', '-m', 'fixture')

    def seed(self, directory):
        private_directory(directory)
        write_json(directory / 'config.json', CONFIG)
        write_json(directory / 'tokens.json', TOKENS)

    def test_bare_primary_is_complete_without_main_and_archival_works(self):
        self.git('-C', self.repo, 'init', '-b', 'main')
        self.commit(self.repo)
        bare, worker = self.base / 'bare.git', self.base / 'worker'
        self.git('clone', '--bare', self.repo, bare)
        self.git('--git-dir', bare, 'worktree', 'add', '-b', 'worker', worker)
        discovery = discover_checkouts(worker)
        self.assertIsNone(discovery.warning)
        self.assertIsNone(discovery.primary)
        self.assertEqual(discovery.roots, (worker,))
        self.seed(self.device / 'slack')
        with DeviceStore(worker, self.device).open() as selected:
            self.assertIn('tokens.json', snapshot(selected))
        legacy = worker / '.data/browser-profiles/alaska/synthetic'
        private_directory(legacy)
        write_json(legacy / 'fixture.json', {'synthetic': True})
        self.assertEqual(len(archive_legacy(checkout_roots(worker), self.device)), 1)
        self.assertFalse(legacy.exists())

    def test_separate_primary_is_complete_but_unrecorded_linked_primary_is_honestly_unknown(self):
        self.git('init', '--separate-git-dir', self.base / 'metadata', self.repo)
        self.commit(self.repo)
        worker = self.base / 'worker'
        self.git('-C', self.repo, 'worktree', 'add', '-b', 'worker', worker)
        discovery = discover_checkouts(self.repo)
        self.assertIsNone(discovery.warning)
        self.assertEqual(discovery.primary, self.repo)
        discovery = discover_checkouts(worker)
        self.assertIsNotNone(discovery.warning)
        self.assertEqual(discovery.roots, (worker,))
        self.assertNotIn(self.base / 'metadata', discovery.roots)
        with self.assertRaisesRegex(StateError, 'Archival did not run'):
            checkout_roots(worker)
        self.assertEqual(checkout_roots(worker, self.repo), [worker, self.repo])
        self.assertEqual(archive_legacy(checkout_roots(worker, self.repo), self.device), [])
        self.seed(self.repo / '.data/slack')
        with DeviceStore(worker, self.device, extra=self.repo).open() as directory:
            self.assertIn('tokens.json', snapshot(directory))
        with DeviceStore(worker, self.device).open() as directory:
            self.assertIn('tokens.json', snapshot(directory))

    def test_separate_linked_primary_can_use_verified_core_worktree(self):
        self.git('init', '--separate-git-dir', self.base / 'metadata', self.repo)
        self.commit(self.repo)
        worker = self.base / 'worker'
        self.git('-C', self.repo, 'worktree', 'add', '-b', 'worker', worker)
        self.git('--git-dir', self.base / 'metadata', 'config', 'core.worktree', self.repo)
        discovery = discover_checkouts(worker)
        self.assertIsNone(discovery.warning)
        self.assertEqual(discovery.primary, self.repo)

    def test_unavailable_git_does_not_block_device_or_fresh_setup(self):
        (self.repo / '.git').write_text('gitdir: missing\n')
        failures = [FileNotFoundError('git missing'), subprocess.TimeoutExpired('git', 5),
                    SimpleNamespace(returncode=128, stdout='', stderr='untrusted error')]
        for index, failure in enumerate(failures):
            with self.subTest(failure=index):
                effect = {'side_effect': failure} if isinstance(failure, Exception) else {'return_value': failure}
                with patch.object(files.subprocess, 'run', **effect):
                    device = self.base / f'device-{index}'
                    with DeviceStore(self.repo, device).open() as directory:
                        self.assertEqual(snapshot(directory), {})
                    self.seed(device / 'slack')
                    with DeviceStore(self.repo, device).open() as directory:
                        self.assertIn('tokens.json', snapshot(directory))
                    value = status(self.repo, device)
                    self.assertEqual(value['legacy_discovery']['status'], 'incomplete')
                    self.assertTrue(value['slack_configured'])
                    self.assertNotIn('untrusted error', value['legacy_discovery']['message'])

    def test_current_credentials_can_migrate_when_git_unavailable(self):
        (self.repo / '.git').write_text('gitdir: missing\n')
        self.seed(self.repo / '.data/slack')
        with patch.object(files.subprocess, 'run', side_effect=FileNotFoundError):
            with DeviceStore(self.repo, self.device).open() as directory:
                self.assertIn('tokens.json', snapshot(directory))

    def test_explicit_roots_bound_unavailable_maintenance_but_unsafe_roots_fail(self):
        (self.repo / '.git').write_text('gitdir: missing\n')
        extra = self.base / 'old'
        extra.mkdir()
        with patch.object(files.subprocess, 'run', side_effect=FileNotFoundError):
            with self.assertRaisesRegex(StateError, 'Archival did not run'):
                checkout_roots(self.repo)
            self.assertEqual(checkout_roots(self.repo, extra), [self.repo, extra])
            with self.assertRaises(StateError):
                discover_checkouts(self.repo, self.base / 'absent')
            link = self.base / 'link'
            link.symlink_to(extra, target_is_directory=True)
            with self.assertRaisesRegex(StateError, 'unsafe'):
                discover_checkouts(self.repo, link)

    def test_linked_worker_cannot_be_misidentified_as_primary(self):
        common = self.base / 'common'
        common.mkdir()
        (common / 'worktrees/worker').mkdir(parents=True)
        (self.repo / '.git').write_text(f'gitdir: {common}/worktrees/worker\n')
        responses = [SimpleNamespace(returncode=0, stdout=str(common)+'\n'),
                     SimpleNamespace(returncode=0, stdout=f'worktree {self.repo}\0detached\0\0')]
        with patch.object(files.subprocess, 'run', side_effect=responses):
            discovery = discover_checkouts(self.repo)
        self.assertIsNone(discovery.primary)
        self.assertIsNotNone(discovery.warning)

    def test_home_dotfiles_allowed_nested_checkout_and_symlink_targets_rejected(self):
        home = self.base / 'home'
        home.mkdir()
        (home / '.git').mkdir()
        home_link = self.base / 'home-link'
        home_link.symlink_to(home, target_is_directory=True)
        with patch.object(Path, 'home', return_value=home_link):
            self.assertEqual(outside_checkout(home / 'Library/Application Support/Personal Assistant'),
                             home / 'Library/Application Support/Personal Assistant')
            project = home / 'project'
            project.mkdir()
            (project / '.git').write_text('gitdir: fixture')
            with self.assertRaises(StateError):
                outside_checkout(project / 'private')
            linked = home / 'project-link'
            linked.symlink_to(project, target_is_directory=True)
            with self.assertRaises(StateError):
                outside_checkout(linked / 'private')
            outside = self.base / 'outside'
            outside.mkdir()
            (outside / '.git').mkdir()
            with self.assertRaises(StateError):
                outside_checkout(outside / 'private')

    def test_maintenance_busy_has_typed_nonzero_result(self):
        from filelock import FileLock
        private_directory(self.device / 'slack')
        store = DeviceStore(self.repo, self.device)
        with FileLock(self.device / 'slack/connection.lock'), patch('packages.device_state.cli.DeviceStore', return_value=store):
            output = io.StringIO()
            with redirect_stderr(output):
                self.assertEqual(main(['migrate-slack']), 2)
        result = json.loads(output.getvalue())
        self.assertEqual(result['status'], 'busy')
        self.assertIn(str(self.device), result['message'])
