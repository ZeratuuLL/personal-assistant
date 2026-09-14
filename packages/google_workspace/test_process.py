"""Subprocess regressions; these fixtures are not live Google acceptance."""
import io
import os
from pathlib import Path
import signal
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from packages.google_workspace.bridge import _default_runner


class ConsentProcessTests(unittest.TestCase):
    @unittest.skipIf(os.name == 'nt', 'POSIX inherited-pipe and file-lock fixture')
    def test_timeout_stops_launcher_and_child_with_inherited_pipes(self):
        import fcntl

        for capture in (True, False):
            with self.subTest(capture=capture), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                marker = root / 'child-pid'
                held_lock = root / 'child-lock'
                grandchild = root / 'grandchild.py'
                grandchild.write_text(
                    'import fcntl, os, time\nfrom pathlib import Path\n'
                    f'lock = open({str(held_lock)!r}, "w")\n'
                    'fcntl.flock(lock, fcntl.LOCK_EX)\n'
                    f'Path({str(marker)!r}).write_text(str(os.getpid()))\n'
                    'time.sleep(8)\n'
                )
                launcher = root / 'launcher.py'
                launcher.write_text(
                    'import subprocess, sys\n'
                    f'subprocess.run([sys.executable, {str(grandchild)!r}])\n'
                )
                started = time.monotonic()
                result = _default_runner([sys.executable, str(launcher)], {}, root, 2, capture)
                elapsed = time.monotonic() - started
                self.assertTrue(marker.exists(), 'Fixture child must have started before timeout')
                # Unlike a PID existence check, the lock also handles a terminated
                # child waiting for PID 1 to reap it on Linux.
                with held_lock.open('a') as descriptor:
                    try:
                        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        os.kill(int(marker.read_text()), signal.SIGKILL)
                        self.fail('Timed-out native child is still alive and holds its lock')
                self.assertEqual(result.returncode, 124)
                self.assertLess(elapsed, 4, 'Inherited pipes must not extend the command timeout')

    @unittest.skipIf(os.name == 'nt', 'Executable shebang fixture uses POSIX')
    def test_consent_url_is_visible_while_child_waits(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            marker = root / 'url-shown'
            child = root / 'gws-fixture'
            child.write_text(
                f'#!{sys.executable}\n'
                'import sys, time\nfrom pathlib import Path\n'
                'print("private diagnostic must stay hidden", file=sys.stderr, flush=True)\n'
                'print("https://accounts.google.com/o/oauth2/auth?client_id=fixture", file=sys.stderr, flush=True)\n'
                'for attempt in range(200):\n'
                f' if Path({str(marker)!r}).exists(): sys.exit(0)\n'
                ' time.sleep(.01)\n'
                'sys.exit(3)\n'
            )
            child.chmod(0o700)

            class Display(io.StringIO):
                def write(self, value):
                    if 'accounts.google.com' in value:
                        marker.touch()
                    return super().write(value)

            display = Display()
            with patch('sys.stderr', display):
                result = _default_runner([str(child), 'auth', 'login'], {}, root, 4, True)
            self.assertEqual(result.returncode, 0, 'Consent URL must be displayed before the waiting child exits')
            self.assertIn('accounts.google.com', display.getvalue())
            self.assertNotIn('private diagnostic', display.getvalue())


if __name__ == '__main__':
    unittest.main()
