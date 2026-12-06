"""The private trace store and the maintainer lookup.

The store is pointed at a private test home under the application folder, outside every
checkout and outside the system temporary folders, and removed afterwards.
"""
import datetime
import io
import itertools
import json
import os
import shutil
import stat
import unittest
from pathlib import Path

from packages.domain_api import trace, trace_cli

REPO_ROOT = Path(__file__).resolve().parents[3]
TEST_HOMES = Path.home() / "Library" / "Application Support" / "Personal Assistant" / "test-homes"
MARK = "PA_SECRET_MARK"
_counter = itertools.count()


class TraceCase(unittest.TestCase):
    def setUp(self):
        self.home = TEST_HOMES / f"domain-api-trace-{os.getpid()}-{next(_counter)}" / "traces"
        self.assertIsNone(trace.refused_location(self.home))
        previous = os.environ.get(trace.HOME_ENV)
        os.environ[trace.HOME_ENV] = str(self.home)
        self.addCleanup(self._restore, previous)

    def _restore(self, previous):
        if previous is None:
            os.environ.pop(trace.HOME_ENV, None)
        else:
            os.environ[trace.HOME_ENV] = previous
        shutil.rmtree(self.home.parent, ignore_errors=True)
        try:
            TEST_HOMES.rmdir()                     # only when no other test home is left
        except OSError:
            pass

    def stored_text(self, call_id: str) -> str:
        return (self.home / f"{call_id}.json").read_text(encoding="utf-8")


class RecordTest(TraceCase):
    def test_planted_secrets_are_absent_from_the_stored_record(self):
        planted = {
            "stderr": "\n".join([
                f"GET /v1/items HTTP/1.1\nAuthorization: Bearer {MARK}-header\nCookie: sid={MARK}-cookie; theme=dark",
                f"Set-Cookie: session={MARK}-set-cookie; HttpOnly",
                f"retrying with Bearer {MARK}-bearer and Basic {MARK}basic==",
                f"POST https://example.invalid/token?code={MARK}-authcode&state=ok&refresh_token={MARK}-refresh",
                f'body: {{"password": "{MARK}-password", "client_secret":"{MARK}-client", "note": "kept"}}',
                f"escaped: {{\\\"access_token\\\": \\\"{MARK}-escaped\\\"}}",
                f"password={MARK}-plain otp: 482913 and the verification code is 55120377",
                "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJQQV9TRUNSRVRfTUFSSyJ9.c2lnbmF0dXJlX1BBX1NFQ1JFVA",
                "slack xoxb-PASECRETMARK-12345678 google ya29.PA_SECRET_MARK_abcdefgh",
            ]),
            "request": {"headers": {"Authorization": f"Bearer {MARK}-dict", "Accept": "application/json"},
                        "cookies": [f"{MARK}-list"], "cookie": {"sid": f"{MARK}-nested"},
                        "apiKey": f"{MARK}-api", "id_token": f"{MARK}-id", "code": f"4/0{MARK}-oauth",
                        "verification_code": 482913, "Password": f"{MARK}-cased"},
            "steps": ["open", ("submit", {"passcode": f"{MARK}-tuple"}), b"token=" + MARK.encode()],
        }
        error = RuntimeError(f"upstream refused (code=LOGIN_REQUIRED)\nAuthorization: Bearer {MARK}-message")
        self.assertTrue(trace.record("toolu_01ABC", error, planted))
        text = self.stored_text("toolu_01ABC")
        self.assertNotIn(MARK, text)
        self.assertNotIn("PASECRETMARK", text)
        for digits in ("482913", "55120377"):
            self.assertNotIn(digits, text)
        self.assertNotIn("eyJhbGciOiJIUzI1NiJ9", text)
        self.assertNotIn("basic==", text)
        document = json.loads(text)
        self.assertEqual(document["error"]["type"], "RuntimeError")
        self.assertIn("code=LOGIN_REQUIRED", document["error"]["message"])
        self.assertIn(trace.REDACTED, document["error"]["message"])
        # what is not secret stays readable for the maintainer
        self.assertEqual(document["trace"]["request"]["headers"]["Accept"], "application/json")
        for kept in ("GET /v1/items HTTP/1.1", "state=ok", '"note": "kept"', "retrying with Bearer"):
            self.assertIn(kept, document["trace"]["stderr"])
        self.assertEqual(document["trace"]["steps"][0], "open")

    def test_error_codes_stay_and_secret_codes_go(self):
        data = {"code": "LOGIN_REQUIRED", "exit_code": 2, "status_code": 403, "error_code": "invalid_grant",
                "auth": {"code": "4/0AbCdEf-123456"}, "device_code": "ABCD-EFGH", "pin": 1234}
        text = ("exit code 1; HTTP code 404; code=UNEXPECTED_RESPONSE; code: 918273; "
                "\"code\": \"4/0AbCdEf\"; your code is 0042; error_code=invalid_grant; stage: results-cards")
        self.assertTrue(trace.record("c-1", "failed", {"data": data, "text": text}))
        stored = json.loads(self.stored_text("c-1"))["trace"]
        self.assertEqual({key: stored["data"][key] for key in ("code", "exit_code", "status_code", "error_code")},
                         {"code": "LOGIN_REQUIRED", "exit_code": 2, "status_code": 403, "error_code": "invalid_grant"})
        self.assertEqual((stored["data"]["auth"]["code"], stored["data"]["device_code"], stored["data"]["pin"]),
                         (trace.REDACTED,) * 3)
        for kept in ("exit code 1", "HTTP code 404", "code=UNEXPECTED_RESPONSE", "error_code=invalid_grant",
                     "stage: results-cards"):
            self.assertIn(kept, stored["text"])
        for gone in ("918273", "4/0AbCdEf", "0042"):
            self.assertNotIn(gone, stored["text"])

    def test_exception_without_trace_contributes_its_traceback(self):
        try:
            raise ValueError(f"token={MARK}")
        except ValueError as error:
            self.assertTrue(trace.record("c-2", error))
        document = trace.lookup("c-2")
        self.assertIn("Traceback (most recent call last)", document["trace"])
        self.assertIn("test_trace.py", document["trace"])
        self.assertNotIn(MARK, json.dumps(document))
        self.assertEqual((document["call_id"], document["error"]["type"]), ("c-2", "ValueError"))

    def test_store_is_owner_only_and_a_second_record_replaces_the_first(self):
        self.assertTrue(trace.record("c-3", "first", "one"))
        self.assertTrue(trace.record("c-3", "second", ["two"]))
        self.assertEqual(stat.S_IMODE(self.home.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((self.home / "c-3.json").stat().st_mode), 0o600)
        self.assertEqual([path.name for path in self.home.iterdir()], ["c-3.json"])
        self.assertEqual((trace.lookup("c-3")["error"]["message"], trace.lookup("c-3")["trace"]), ("second", ["two"]))

    def test_records_are_kept_24_hours_after_the_call_settles(self):
        settled = datetime.datetime(2026, 12, 1, 12, 0, 0, tzinfo=datetime.timezone.utc)
        self.assertEqual(trace.RETENTION_SECONDS, 24 * 60 * 60)
        self.assertTrue(trace.record("c-old", "failed", "t", now=settled))
        document = trace.lookup("c-old", now=settled + datetime.timedelta(hours=23, minutes=59))
        self.assertEqual((document["settled_at"], document["expires_at"]),
                         ("2026-12-01T12:00:00Z", "2026-12-02T12:00:00Z"))
        # recording another call after the 24 hours removes the expired one
        later = settled + datetime.timedelta(hours=24, seconds=1)
        self.assertTrue(trace.record("c-new", "failed", "t", now=later))
        self.assertEqual(sorted(path.name for path in self.home.iterdir()), ["c-new.json"])
        self.assertIsNone(trace.lookup("c-old", now=later))
        # lookup alone also drops an expired record
        self.assertIsNone(trace.lookup("c-new", now=later + datetime.timedelta(days=2)))
        self.assertEqual(list(self.home.iterdir()), [])

    def test_call_identifier_is_the_hosts_own_when_usable(self):
        for host_id in ("toolu_01ABCdef", "call_9f2c", "3b7e0c1a-55aa-4c0e-9d1e-0123456789ab", "7"):
            self.assertEqual(trace.call_id_for(host_id), host_id)
        for unusable in (None, "", 7, "../x", "a/b", "a.json", ".hidden", "-lead", "with space", "x" * 129,
                         "/etc/hosts", "c:\\x", "id\n"):
            assigned = trace.call_id_for(unusable)
            self.assertRegex(assigned, r"\Ac-[0-9a-f]{16}\Z")
            self.assertTrue(trace.is_call_id(assigned))
        self.assertNotEqual(trace.call_id_for(), trace.call_id_for())

    def test_record_and_lookup_take_an_identifier_never_a_path(self):
        self.assertTrue(trace.record("c-4", "failed", "t"))
        absolute = str(self.home / "c-4.json")
        for path in (absolute, "../traces/c-4", "c-4.json", "./c-4", "traces/c-4", "", None, "~/c-4"):
            with self.subTest(path=path):
                with self.assertRaises(ValueError) as raised:
                    trace.lookup(path)
                self.assertNotIn("c-4", str(raised.exception))
                with self.assertRaises(ValueError):
                    trace.record(path, "failed", "t")
        self.assertEqual([path.name for path in self.home.iterdir()], ["c-4.json"])

    def test_storage_failure_never_raises(self):
        blocker = self.home.parent / "not-a-folder"
        blocker.parent.mkdir(parents=True)
        blocker.write_text("x", encoding="utf-8")
        os.environ[trace.HOME_ENV] = str(blocker / "traces")
        self.assertFalse(trace.record("c-5", "failed", "t"))
        self.assertIsNone(trace.lookup("c-5"))


class LocationTest(TraceCase):
    def test_default_location_is_the_application_folder(self):
        os.environ.pop(trace.HOME_ENV)
        self.assertEqual(trace.home().parts[-4:], ("Library", "Application Support", "Personal Assistant", "traces"))
        self.assertIsNone(trace.refused_location(trace.home()))

    def test_nothing_is_written_in_a_checkout_or_a_system_temp_folder(self):
        in_checkout = REPO_ROOT / ".dev" / "domain-api-trace-test" / "traces"
        in_temp = Path("/tmp") / f"pa-trace-test-{os.getpid()}" / "traces"
        named_temp = Path(os.environ.get("TMPDIR") or "/var/folders") / f"pa-trace-test-{os.getpid()}"
        self.assertEqual(trace.refused_location(in_checkout), "checkout")
        self.assertEqual(trace.refused_location(REPO_ROOT / "packages"), "checkout")
        self.assertEqual(trace.refused_location(in_temp), "temp")
        self.assertEqual(trace.refused_location(named_temp), "temp")
        for refused in (in_checkout, in_temp, named_temp):
            with self.subTest(refused=refused):
                os.environ[trace.HOME_ENV] = str(refused)
                self.assertFalse(trace.record("c-6", "failed", f"Bearer {MARK}"))
                self.assertFalse(refused.exists())
                self.assertIsNone(trace.lookup("c-6"))
        self.assertFalse(in_checkout.parent.exists() or in_temp.parent.exists())

    def test_the_test_home_itself_is_private(self):
        self.assertNotIn(REPO_ROOT, self.home.parents)
        self.assertEqual(self.home.parts[-5:-2], ("Application Support", "Personal Assistant", "test-homes"))


class LookupCommandTest(TraceCase):
    def run_command(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        code = trace_cli.main(list(argv), stdout=out, stderr=err)
        return code, out.getvalue(), err.getvalue()

    def test_prints_one_record_by_call_identifier(self):
        trace.record("toolu_01ABC", RuntimeError(f"Authorization: Bearer {MARK}"), {"stage": "results-cards"})
        trace.record("c-other", "other failure", "other trace")
        code, out, err = self.run_command("toolu_01ABC")
        document = json.loads(out)
        self.assertEqual((code, err, document["call_id"], document["trace"]), (0, "", "toolu_01ABC",
                                                                              {"stage": "results-cards"}))
        self.assertNotIn(MARK, out)
        self.assertNotIn("other", out)

    def test_unknown_identifier_prints_no_record(self):
        code, out, err = self.run_command("c-missing")
        self.assertEqual((code, out), (1, ""))
        self.assertNotIn("c-missing", err)

    def test_rejects_any_path_and_any_option(self):
        trace.record("c-7", "failed", "kept trace text")
        outside = self.home.parent / "outside.json"
        outside.write_text(json.dumps({"call_id": "outside", "trace": "OUTSIDE_FILE_CONTENT"}), encoding="utf-8")
        refused = [
            [str(self.home / "c-7.json")], [str(outside)], ["../outside"], ["../outside.json"], ["c-7.json"],
            ["./c-7"], ["traces/c-7"], ["/etc/hosts"], ["~/c-7"], [""], [], ["c-7", "c-7"],
            ["--file", str(outside)], ["--home", str(self.home.parent)], ["--path=" + str(outside)], ["-h"],
            ["c-7", "--json"],
        ]
        for argv in refused:
            with self.subTest(argv=argv):
                code, out, err = self.run_command(*argv)
                self.assertEqual((code, out), (2, ""))
                self.assertIn("never a path", err)
                self.assertNotIn("OUTSIDE_FILE_CONTENT", out + err)
                self.assertNotIn("kept trace text", out + err)

    def test_launcher_runs_the_lookup_module(self):
        launcher = REPO_ROOT / "bin" / "pa-trace"
        self.assertTrue(os.access(launcher, os.X_OK))
        self.assertIn("python -m packages.domain_api.trace_cli", launcher.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
