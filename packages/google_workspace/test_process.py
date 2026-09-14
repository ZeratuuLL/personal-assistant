"""Subprocess regressions; these fixtures are not live Google acceptance."""
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from packages.google_workspace.bridge import _default_runner


class ConsentProcessTests(unittest.TestCase):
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
