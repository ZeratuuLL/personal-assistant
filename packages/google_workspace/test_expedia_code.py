"""Synthetic protocol, privacy, freshness and cancellation checks for the private Expedia code helper.

Every mailbox, credential and message here is fabricated in memory; none of this is live acceptance.
"""
from __future__ import annotations

import base64
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

from packages.google_workspace import profiles
from packages.google_workspace._expedia_code import (
    EXPEDIA_SENDER, MAX_CANDIDATES, MAX_REPLY_BYTES, MAX_REQUEST_BYTES, WATCHER_NAME, run,
)
from packages.google_workspace.credentials import CredentialStore
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.profiles import ProfileStore
from packages.google_workspace.test_infrastructure import FakeBackend, FakeOAuth, desktop_client, material

OWNER = "owner@example.com"
NOW = 1_800_000_000_000
CODE = "482913"
GENUINE = f"Expedia <{EXPEDIA_SENDER}>"
SPOOFED = "=?utf-8?q?Expedia_=3Cexpedia=40eg.expedia.com=3E?= <intruder@example.net>"
SIGNALS = (signal.SIGALRM, signal.SIGTERM, signal.SIGINT)


def message(identifier, *, sender=GENUINE, to=OWNER, subject="Sign in", body=f"Use {CODE} to sign in.",
            stamp=NOW, data=None, extra_headers=()):
    encoded = base64.urlsafe_b64encode(body.encode()).decode()
    return {"id": identifier, "threadId": identifier, "internalDate": str(stamp), "payload": {
        "mimeType": "text/plain",
        "headers": [{"name": "From", "value": sender}, {"name": "To", "value": to},
                    {"name": "Subject", "value": subject}, *extra_headers],
        "body": {"data": encoded if data is None else data, "size": len(body)}}}


class FakeMailbox:
    """Synthetic Gmail surface that records the name of every request it serves."""

    def __init__(self, messages=(), *, account=OWNER, next_page=None, on_read=None, on_close=None):
        self.account, self.next_page, self.on_read, self.on_close = account, next_page, on_read, on_close
        self.messages = dict(item if isinstance(item, tuple) else (item["id"], item) for item in messages)
        self.names, self.requests, self.closed = [], [], False
        mail = SimpleNamespace(list=lambda **arguments: ("list", arguments), get=lambda **arguments: ("get", arguments))
        self.gmail = SimpleNamespace(users=lambda: SimpleNamespace(
            getProfile=lambda **arguments: ("getProfile", arguments), messages=lambda: mail))
        self.calendar = object()

    def read(self, request):
        name, arguments = request
        self.names.append(name)
        self.requests.append(request)
        if self.on_read:
            self.on_read(name)
        if name == "getProfile":
            return {"emailAddress": self.account}
        if name == "list":
            page = {"messages": [{"id": identifier} for identifier in self.messages]}
            if self.next_page:
                page["nextPageToken"] = self.next_page
            return page
        value = self.messages[arguments["id"]]
        if isinstance(value, GoogleError):
            raise value
        return value

    def close(self):
        if self.on_close:
            self.on_close()
        self.closed = True


class HelperTest(unittest.TestCase):
    def setUp(self):
        # An ordinary working folder under this checkout's ignored .dev/; it only ever holds fabricated state.
        self.folder = Path(__file__).resolve().parents[2] / ".dev" / "test-expedia-code" / uuid.uuid4().hex
        self.folder.mkdir(parents=True, mode=0o700)
        self.addCleanup(shutil.rmtree, self.folder)
        # Production refuses device state inside a checkout. Only this test's own folder is exempted here.
        outside_checkout = profiles._outside_checkout
        seam = patch.object(profiles, "_outside_checkout", side_effect=lambda path: (
            Path(path) if Path(path).is_relative_to(self.folder) else outside_checkout(path)))
        seam.start()
        self.addCleanup(seam.stop)
        legacy = self.folder / "legacy"
        legacy.mkdir(mode=0o700)
        self.backend = FakeBackend()
        self.credentials = CredentialStore(backend=self.backend)
        self.store = ProfileStore(self.folder / "device" / "google-workspace", legacy_root=legacy)
        self.write_fd = None
        self.raw = b""

    def establish(self, profile="alpha", account=OWNER):
        self.store.reserve(profile, account)
        candidate = self.store.create_candidate(profile)
        desktop_client(candidate.path / "client_secret.json")
        self.credentials.write(profile, candidate.identifier, material(profile))
        return self.store.promote(profile, candidate, account)

    def session(self, mailbox, oauth=None):
        oauth = oauth or FakeOAuth()
        return {"store": self.store, "credentials": self.credentials,
                "oauth_factory": lambda deadline: oauth, "api_factory": lambda token, deadline: mailbox}

    def close_input(self):
        if self.write_fd is not None:
            os.close(self.write_fd)
            self.write_fd = None

    def exchange(self, request, *, close_first=False, **session):
        """One request through the real entry boundary; the single reply line, parsed."""
        frame = request if isinstance(request, bytes) else json.dumps(request).encode() + b"\n"
        previous = {number: signal.getsignal(number) for number in SIGNALS}
        read_fd, self.write_fd = os.pipe()
        output = io.BytesIO()
        try:
            os.write(self.write_fd, frame)
            if close_first:
                self.close_input()
            self.assertEqual(run(read_fd, output, **session), 0)
        finally:
            self.close_input()
            # The watcher signals this thread when it sees the close; it must finish before handlers are restored.
            for thread in threading.enumerate():
                if thread.name == WATCHER_NAME:
                    thread.join()
            signal.setitimer(signal.ITIMER_REAL, 0)
            for number, handler in previous.items():
                if handler is not None:
                    signal.signal(number, handler)
            os.close(read_fd)
        self.raw = output.getvalue()
        self.assertLessEqual(len(self.raw), MAX_REPLY_BYTES)
        self.assertEqual((self.raw.count(b"\n"), self.raw[-1:]), (1, b"\n"))
        return json.loads(self.raw)

    def prove(self, contact=OWNER, **changes):
        return {"op": "prove", "contact": contact, "budget_ms": 20000, **changes}

    def find(self, mailbox, **changes):
        request = {"op": "find", "contact": OWNER, "budget_ms": 20000, "not_before_ms": NOW, **changes}
        return self.exchange(request, **self.session(mailbox))

    def describe(self, mailbox):
        request = {"op": "describe", "contact": OWNER, "budget_ms": 20000,
                   "window_start_ms": NOW - 1000, "window_end_ms": NOW + 1000}
        return self.exchange(request, **self.session(mailbox))

    def assert_session_released(self):
        with self.store.locked():
            pass


class ProtocolTests(HelperTest):
    def test_requests_outside_the_protocol_are_unavailable_before_any_credential_or_mail_use(self):
        self.establish()
        mailbox = FakeMailbox([message("m1")])
        valid = self.prove()
        window = {"window_start_ms": NOW, "window_end_ms": NOW + 1}
        frames = [
            b"[]\n", b"{not json\n", json.dumps(valid).encode() + b"\n" + json.dumps(valid).encode() + b"\n",
            b"x" * (MAX_REQUEST_BYTES + 1),
            {**valid, "op": "export"}, {**valid, "profile": "alpha"}, {"op": "prove", "contact": OWNER},
            {**valid, "budget_ms": 0}, {**valid, "budget_ms": 20001}, {**valid, "budget_ms": True},
            {**valid, "budget_ms": "5"},
            {**valid, "op": "describe"}, {**valid, "op": "describe", "window_start_ms": NOW, "window_end_ms": NOW - 1},
            {**valid, "op": "find", **window}, {**valid, "op": "find", "not_before_ms": 1.5},
            # The saved profile's alias, a display-name form and a non-string never select a mailbox.
            self.prove("alpha"), self.prove(f"Owner <{OWNER}>"), self.prove(["alpha"]),
        ]
        for frame in frames:
            with self.subTest(frame=frame[:40] if isinstance(frame, bytes) else frame):
                self.assertEqual(self.exchange(frame, **self.session(mailbox)), {"status": "unavailable"})
        self.assertEqual((self.backend.reads, mailbox.names), ([], []))

    def test_stdin_closed_before_a_complete_request_is_cancelled(self):
        self.establish()
        mailbox = FakeMailbox()
        for frame in (b"", json.dumps(self.prove()).encode()):
            with self.subTest(frame=frame):
                reply = self.exchange(frame, close_first=True, **self.session(mailbox))
                self.assertEqual(reply, {"status": "cancelled"})
        self.assertEqual((self.backend.reads, mailbox.names), ([], []))

    def test_entry_command_writes_one_closed_line_and_nothing_else(self):
        done = subprocess.run(
            [sys.executable, "-m", "packages.google_workspace._expedia_code"], input=b'{"op":"export"}\n',
            cwd=Path(__file__).resolve().parents[2], capture_output=True, timeout=60)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, b'{"status":"unavailable"}\n', b""))

    def test_exact_address_selects_zero_one_or_several_saved_bindings(self):
        self.establish("spare", "spare@example.com")
        mailbox = FakeMailbox()
        self.assertEqual(self.exchange(self.prove(), **self.session(mailbox)), {"status": "no-mailbox"})
        self.store.reserve("alpha", OWNER)
        self.assertEqual(self.exchange(self.prove(), **self.session(mailbox)), {"status": "login-required"})
        self.assertEqual((self.backend.reads, mailbox.names), ([], []))
        self.establish("alpha")
        self.assertEqual(self.exchange(self.prove(), **self.session(mailbox)), {"status": "bound"})
        self.assertEqual((len(self.backend.reads), mailbox.names, mailbox.closed), (1, ["getProfile"], True))
        self.establish("bravo")
        self.assertEqual(self.exchange(self.prove(), **self.session(mailbox)), {"status": "ambiguous-mailbox"})
        self.assertEqual((len(self.backend.reads), mailbox.names), (1, ["getProfile"]))

    def test_live_identity_mismatch_reads_no_mail_for_any_operation(self):
        self.establish()
        mailbox = FakeMailbox([message("m1")], account="intruder@example.com")
        self.assertEqual(self.exchange(self.prove(), **self.session(mailbox)), {"status": "mailbox-mismatch"})
        self.assertEqual(self.describe(mailbox), {"status": "mailbox-mismatch"})
        self.assertEqual(self.find(mailbox), {"status": "mailbox-mismatch"})
        self.assertEqual((mailbox.names, mailbox.closed), (["getProfile"] * 3, True))


class DescribeTests(HelperTest):
    def setUp(self):
        super().setUp()
        self.establish()

    def test_description_is_structural_and_discloses_only_fixed_expedia_senders(self):
        mailbox = FakeMailbox([
            message("msgSecretId1", subject="Subject-Secret 77 marker", body=f"Code {CODE} ref 2031"),
            message("msgSecretId2", sender="Expedia <noreply@badexpedia.com>", to="someone-else@example.com"),
            message("msgSecretId3", sender="booking4821@expedia.com", to=f"{OWNER}, second@example.com"),
            message("msgSecretId4", sender="owner@mail.expediagroup.com"),
            message("msgSecretId5", sender=SPOOFED),
        ])
        reply = self.describe(mailbox)
        self.assertEqual({name: reply[name] for name in ("status", "candidate_count", "has_more")},
                         {"status": "described", "candidate_count": 5, "has_more": False})
        self.assertEqual(set(reply), {"status", "candidate_count", "has_more", "candidates"})
        self.assertEqual(reply["candidates"][0], {
            "recipient_matches": True, "sender": EXPEDIA_SENDER, "mime_types": ["text/plain"],
            "subject_length": len("Subject-Secret 77 marker"), "subject_digit_runs": [2], "body_digit_runs": [6, 4]})
        self.assertEqual([item["sender"] for item in reply["candidates"]], [EXPEDIA_SENDER] + ["other"] * 4)
        self.assertEqual([item["recipient_matches"] for item in reply["candidates"]], [True, False, False, True, True])
        for private in (CODE, "2031", "4821", "Subject-Secret", "msgSecret", "owner", "intruder", str(NOW)):
            self.assertNotIn(private.encode(), self.raw)
        self.assertEqual(mailbox.requests[1][1]["maxResults"], MAX_CANDIDATES)

    def test_description_never_implies_a_complete_or_unique_reading(self):
        mailbox = FakeMailbox([
            message("m1"), ("m2", GoogleError("NOT_FOUND", "Synthetic missing message.")),
            message("m3", stamp=NOW - 5000), message("m4", data="!!!"),
        ], next_page="synthetic-page")
        reply = self.describe(mailbox)
        self.assertEqual((reply["candidate_count"], reply["has_more"], len(reply["candidates"])), (3, True, 1))

    def test_description_beyond_its_bounds_is_unavailable_instead_of_truncated(self):
        many = " ".join(str(number) for number in range(10, 27))
        full = " ".join(str(number) for number in range(10, 26))
        for name, messages in (("too many digit runs", [message("m1", body=many)]),
                               ("reply over one KiB", [message(f"m{n}", subject=full, body=full) for n in range(5)])):
            with self.subTest(name=name):
                self.assertEqual(self.describe(FakeMailbox(messages)), {"status": "unavailable"})


class FindTests(HelperTest):
    def setUp(self):
        super().setUp()
        self.establish()

    def test_code_is_returned_only_for_the_one_fresh_message_from_the_exact_sender(self):
        mailbox = FakeMailbox([
            message("stale", stamp=NOW - 1, body="Use 111111 to sign in."),
            message("lookalike", sender="Expedia <expedia@eg.expedia.com.example.net>", body="Use 222222 to sign in."),
            message("fresh"),
        ])
        self.assertEqual(self.find(mailbox), {"status": "found", "code": CODE})
        self.assertEqual(mailbox.requests[1][1]["maxResults"], MAX_CANDIDATES)

    def test_every_uncertain_reading_is_a_closed_status_without_a_code(self):
        missing = ("gone", GoogleError("NOT_FOUND", "Synthetic missing message."))
        second_from = [{"name": "from", "value": "Other <other@example.net>"}]
        cases = [
            ("no message", [], None, "not-yet"),
            ("older than the request", [message("m1", stamp=NOW - 1)], None, "not-yet"),
            ("other expedia address", [message("m1", sender="Expedia <expedia@expedia.com>")], None, "not-yet"),
            ("address only in display name", [message("m1", sender=SPOOFED)], None, "not-yet"),
            ("two from headers", [message("m1", extra_headers=second_from)], None, "not-yet"),
            ("other recipient", [message("m1", to="someone-else@example.com")], None, "not-yet"),
            ("several recipients", [message("m1", to=f"{OWNER}, second@example.com")], None, "not-yet"),
            ("two fresh messages", [message("m1"), message("m2")], None, "ambiguous-message"),
            ("further page", [message("m1")], "synthetic-page", "ambiguous-message"),
            ("code appears twice", [message("m1", body=f"{CODE} again {CODE}")], None, "ambiguous-message"),
            ("no six-digit run", [message("m1", body=f"Use {CODE}7 to sign in.")], None, "unreadable"),
            ("candidate disappeared", [message("m1"), missing], None, "unreadable"),
            ("undecodable body", [message("m1", data="!!!")], None, "unreadable"),
            ("truncated body", [message("m1", body=CODE + " " + "x" * 40001)], None, "unreadable"),
        ]
        for name, messages, next_page, status in cases:
            with self.subTest(name=name):
                self.assertEqual(self.find(FakeMailbox(messages, next_page=next_page)), {"status": status})
                self.assertNotIn(CODE.encode(), self.raw)


class CancellationTests(HelperTest):
    def setUp(self):
        super().setUp()
        self.establish()

    def blocked(self, before=None):
        def on_read(name):
            if name == "list":
                if before:
                    before()
                time.sleep(5)
        return FakeMailbox([message("m1")], on_read=on_read)

    def test_budget_expiry_interrupts_a_blocked_read_and_is_unavailable_not_cancelled(self):
        mailbox = self.blocked()
        started = time.monotonic()
        self.assertEqual(self.find(mailbox, budget_ms=200), {"status": "unavailable"})
        self.assertLess(time.monotonic() - started, 4)
        self.assertNotIn("get", mailbox.names)
        self.assert_session_released()

    def test_closing_stdin_after_the_request_cancels_it(self):
        mailbox = self.blocked(before=self.close_input)
        started = time.monotonic()
        self.assertEqual(self.find(mailbox), {"status": "cancelled"})
        self.assertLess(time.monotonic() - started, 4)
        self.assertEqual((mailbox.names, mailbox.closed), (["getProfile", "list"], True))
        self.assert_session_released()

    def test_a_second_signal_does_not_interrupt_the_session_cleanup(self):
        def on_read(name):
            if name == "list":
                signal.raise_signal(signal.SIGTERM)
        mailbox = FakeMailbox([message("m1")], on_read=on_read, on_close=lambda: signal.raise_signal(signal.SIGTERM))
        self.assertEqual(self.find(mailbox), {"status": "cancelled"})
        self.assertEqual((mailbox.names, mailbox.closed), (["getProfile", "list"], True))
        self.assert_session_released()

    def test_an_interrupt_absorbed_before_the_mailbox_still_stops_before_mail_is_read(self):
        class AbsorbingOAuth(FakeOAuth):
            def refresh(self, values):
                try:
                    signal.raise_signal(signal.SIGTERM)
                except KeyboardInterrupt:
                    pass
                return super().refresh(values)

        mailbox = FakeMailbox([message("m1")])
        self.assertEqual(self.exchange(
            {"op": "find", "contact": OWNER, "budget_ms": 20000, "not_before_ms": NOW},
            **self.session(mailbox, AbsorbingOAuth())), {"status": "cancelled"})
        self.assertEqual((mailbox.names, mailbox.closed), (["getProfile"], True))
        self.assert_session_released()


if __name__ == "__main__":
    unittest.main()
