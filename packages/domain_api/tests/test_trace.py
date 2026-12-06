"""The private trace store: private storage, trusted correlation, redaction and what is kept.

The store is pointed at a private test home under the application folder, outside every
checkout and outside the system temporary folders, and removed afterwards.
"""
import json
import os
import shutil
import stat
import unittest
from pathlib import Path

from packages.domain_api import trace

REPO_ROOT = Path(__file__).resolve().parents[3]
TEST_HOME = (Path.home() / "Library" / "Application Support" / "Personal Assistant" / "test-homes"
             / f"domain-api-trace-{os.getpid()}")
MARK = "PA_SECRET_MARK"


class TraceTest(unittest.TestCase):
    def setUp(self):
        self.home = TEST_HOME / "traces"
        previous = os.environ.get(trace.HOME_ENV)
        os.environ[trace.HOME_ENV] = str(self.home)
        self.addCleanup(lambda: os.environ.update({trace.HOME_ENV: previous}) if previous is not None
                        else os.environ.pop(trace.HOME_ENV, None))
        self.addCleanup(shutil.rmtree, TEST_HOME, True)

    def test_unknown_failures_are_kept_redacted_under_the_call_identifier(self):
        # an unknown section failure inside an otherwise successful call, as the dispatcher files it
        section_failure = {
            "code": "SOMETHING_NEW", "exit_code": 0, "unclassified_failures": [{"source": "hilton", "code": "SOMETHING_NEW"}],
            "stdout": f"## Hilton\nSOMETHING_NEW: step results-cards\nAuthorization: Bearer {MARK}-header\n"
                      f"Cookie: sid={MARK}-cookie\nGET https://example.invalid/cb?code=4/0{MARK}&state=ok\n"
                      f'{{"password": "{MARK}-json", "note": "kept"}} token={MARK}-pair; your code is 482913',
            "request": {"headers": {"Authorization": f"Basic {MARK}", "Accept": "application/json"},
                        "cookies": [f"{MARK}-list"], "refresh_token": f"{MARK}-key", "verification_code": 482913},
        }
        self.assertTrue(trace.record("host-call-1", "A part of a successful result failed with an unclassified code.",
                                     section_failure))
        try:
            raise ValueError(f"boom password={MARK}-message")
        except ValueError as error:
            self.assertTrue(trace.record("c-2", error))           # the tool's generic catch-all
        text = "".join(path.read_text(encoding="utf-8") for path in self.home.iterdir())
        self.assertNotIn(MARK, text)
        self.assertNotIn("482913", text)
        kept = trace.lookup("host-call-1")
        self.assertEqual((kept["call_id"], kept["trace"]["code"], kept["trace"]["exit_code"]),
                         ("host-call-1", "SOMETHING_NEW", 0))
        self.assertEqual(kept["trace"]["unclassified_failures"], [{"source": "hilton", "code": "SOMETHING_NEW"}])
        self.assertEqual(kept["trace"]["request"]["headers"], {"Authorization": trace.REDACTED, "Accept": "application/json"})
        for readable in ("SOMETHING_NEW: step results-cards", "state=ok", '"note": "kept"'):
            self.assertIn(readable, kept["trace"]["stdout"])
        caught = trace.lookup("c-2")
        self.assertEqual((caught["error"]["type"], caught["error"]["message"]), ("ValueError", "boom password=[redacted]"))
        self.assertIn("Traceback (most recent call last)", caught["trace"])

    def test_storage_is_private_and_never_in_a_checkout_or_temp_folder(self):
        self.assertTrue(trace.record("c-3", "failed", "t"))
        self.assertEqual((stat.S_IMODE(self.home.stat().st_mode), stat.S_IMODE((self.home / "c-3.json").stat().st_mode)),
                         (0o700, 0o600))
        self.assertIsNone(trace.refused_location(self.home))
        os.environ.pop(trace.HOME_ENV)
        self.assertEqual(trace.home().parts[-4:], ("Library", "Application Support", "Personal Assistant", "traces"))
        refused = {REPO_ROOT / ".dev" / "trace-test" / "traces": "checkout", Path("/tmp") / f"pa-trace-{os.getpid()}": "temp",
                   Path(os.environ.get("TMPDIR") or "/var/folders") / f"pa-trace-{os.getpid()}": "temp"}
        for folder, reason in refused.items():
            os.environ[trace.HOME_ENV] = str(folder)
            self.assertEqual(trace.refused_location(folder), reason)
            self.assertFalse(trace.record("c-4", "failed", f"Bearer {MARK}"))
            self.assertFalse(folder.exists())

    def test_correlation_uses_a_trusted_identifier_never_a_path(self):
        for host_id in ("toolu_01ABCdef", "call_9f2c", "3b7e0c1a-55aa-4c0e-9d1e-0123456789ab"):
            self.assertEqual(trace.call_id_for(host_id), host_id)
        for unusable in (None, "", 7, "../x", "a/b", "a.json", ".hidden", "with space", "x" * 129, "/etc/hosts"):
            self.assertRegex(trace.call_id_for(unusable), r"\Ac-[0-9a-f]{16}\Z")
        self.assertTrue(trace.record("c-5", "first", "one", now=1000.0))
        self.assertTrue(trace.record("c-5", "second", ["two"], now=1000.0))       # one record per call
        for path in (str(self.home / "c-5.json"), "../traces/c-5", "c-5.json", "./c-5", "", None):
            with self.assertRaises(ValueError):
                trace.lookup(path)
            with self.assertRaises(ValueError):
                trace.record(path, "failed", "t")
        self.assertEqual([path.name for path in self.home.iterdir()], ["c-5.json"])
        self.assertEqual(trace.lookup("c-5", now=1000.0 + trace.RETENTION_SECONDS - 1)["error"]["message"], "second")
        self.assertIsNone(trace.lookup("c-5", now=1000.0 + trace.RETENTION_SECONDS))   # 24 hours after it settled
        self.assertEqual(list(self.home.iterdir()), [])
        self.assertEqual(json.loads(json.dumps(trace.redact({"code": "LOGIN_REQUIRED", "pin": 1234}))),
                         {"code": "LOGIN_REQUIRED", "pin": trace.REDACTED})


if __name__ == "__main__":
    unittest.main()
