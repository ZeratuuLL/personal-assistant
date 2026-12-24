"""Private one-request reader of the Expedia sign-in code email; never a public tool.

The access wrapper writes one newline-terminated JSON object of at most 4 KiB to stdin and keeps
stdin open; this process writes one JSON line of at most 1 KiB to stdout and exits. Closing stdin
before the reply cancels the request. Replies are a closed set of statuses: no provider message,
error text, mailbox address, message identifier or timestamp is ever written.
"""
from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
from email.policy import default as _MAIL
import json
import logging
import os
import re
import signal
import sys
import threading

from .common import email_address, page_items, text_input
from .errors import GoogleError
from .gmail import headers, normalize_message
from .session import with_session
from .transport import _parse_json

MAX_REQUEST_BYTES = 4096
MAX_REPLY_BYTES = 1024
MAX_BUDGET_MS = 20_000
# A renewal includes the person's Google sign-in.
MAX_RENEW_MS = 120_000
MAX_CANDIDATES = 5
WATCHER_NAME = "expedia-code-stdin"
# The parsed sender of the owner's real verification email. Any other address is not this sender.
EXPEDIA_SENDER = "expedia@eg.expedia.com"
CODE_DIGITS = 6

_MAX_TIME_MS = 10**13
_MAX_RUNS = 16
_MAX_RUN_LENGTH = 32
_MAX_SUBJECT_LENGTH = 255
_MAX_SENDER_LENGTH = 64
_DISCLOSED_DOMAINS = ("expedia.com", "expediagroup.com")
_MIME_LABELS = frozenset({"multipart/alternative", "multipart/mixed", "multipart/related", "text/html", "text/plain"})
_DIGITS = re.compile(r"[0-9]+")
_TIME_FIELDS = {"prove": (), "renew": (), "describe": ("window_start_ms", "window_end_ms"), "find": ("not_before_ms",)}
_SESSION_STATUS = {
    "PROFILE_NOT_FOUND": "no-mailbox",
    "PROFILE_REQUIRED": "ambiguous-mailbox",
    "ACCOUNT_MISMATCH": "mailbox-mismatch",
    "LOGIN_REQUIRED": "login-required",
    "REAUTHORIZATION_REQUIRED": "login-required",
    "SCOPE_REQUIRED": "login-required",
}


class _Unavailable(Exception):
    """The request or its reply is outside the protocol's bounds."""


class _Cancellation:
    """One KeyboardInterrupt in the main thread for the first of: budget timer, SIGTERM/SIGINT, stdin closed.

    Later triggers are ignored, so the Google session's own unwinding (device lock, API client, DNS and
    Keychain child processes) is never interrupted a second time. ``expired`` records that the one
    interrupt was this helper's own budget timer rather than the caller ending the request.
    """

    def __init__(self):
        self.fired = False
        self.expired = False
        self._closed = False

    def install(self):
        for number in (signal.SIGALRM, signal.SIGTERM, signal.SIGINT):
            signal.signal(number, self._deliver)

    def _deliver(self, number, _frame):
        if not (self.fired or self._closed):
            self.fired = True
            self.expired = number == signal.SIGALRM
            raise KeyboardInterrupt

    def limit(self, milliseconds):
        signal.setitimer(signal.ITIMER_REAL, milliseconds / 1000)

    def watch(self, descriptor):
        """After the request line, end of input (or any further byte) on stdin is the caller cancelling."""
        main = threading.main_thread().ident

        def wait():
            try:
                os.read(descriptor, 1)
            except OSError:
                pass
            # A real signal to the main thread also ends the blocking call it is waiting in.
            signal.pthread_kill(main, signal.SIGTERM)

        threading.Thread(target=wait, name=WATCHER_NAME, daemon=True).start()

    def checkpoint(self):
        # Keychain pipe teardown can absorb the one interrupt; the work still stops at its next step.
        if self.fired:
            raise KeyboardInterrupt

    def close(self):
        self._closed = True
        signal.setitimer(signal.ITIMER_REAL, 0)


def _frame(descriptor):
    """The request line; None when the caller closed stdin before completing it."""
    data = b""
    while b"\n" not in data:
        if len(data) >= MAX_REQUEST_BYTES:
            raise _Unavailable
        chunk = os.read(descriptor, MAX_REQUEST_BYTES - len(data))
        if not chunk:
            return None
        data += chunk
    if data.index(b"\n") != len(data) - 1:
        raise _Unavailable
    return data


def _request(raw):
    try:
        value = _parse_json(raw)
    except (ValueError, UnicodeError, RecursionError):
        raise _Unavailable from None
    operation = value.get("op") if isinstance(value, dict) else None
    if not isinstance(operation, str) or operation not in _TIME_FIELDS:
        raise _Unavailable
    times = _TIME_FIELDS[operation]
    if set(value) != {"op", "contact", "budget_ms", *times}:
        raise _Unavailable
    limits = {"budget_ms": MAX_RENEW_MS if operation == "renew" else MAX_BUDGET_MS, **dict.fromkeys(times, _MAX_TIME_MS)}
    if any(type(value[name]) is not int or not 1 <= value[name] <= limit for name, limit in limits.items()):
        raise _Unavailable
    if operation == "describe" and value["window_start_ms"] > value["window_end_ms"]:
        raise _Unavailable
    try:
        # Only a complete address selects a mailbox: a profile alias is never accepted or inferred.
        value["contact"] = email_address(value["contact"])
    except GoogleError:
        raise _Unavailable from None
    return value


def _fetch(session, cancellation, request):
    cancellation.checkpoint()
    return session.executor.read(request)


def _listed(session, cancellation, query):
    """One bounded page of candidate message IDs and whether Gmail reports more."""
    response = _fetch(session, cancellation, session.gmail.users().messages().list(
        userId="me", maxResults=MAX_CANDIDATES, q=query))
    identifiers = [text_input(item.get("id"), "Returned message ID", limit=256)
                   for item in page_items(response, "messages", MAX_CANDIDATES)]
    return identifiers, bool(response.get("nextPageToken"))


def _candidate(session, cancellation, identifier):
    """The message's payload and normalized form, or None when it cannot be read as a whole."""
    try:
        raw = _fetch(session, cancellation, session.gmail.users().messages().get(
            userId="me", id=identifier, format="full"))
        message = normalize_message(raw, full=True)
    except GoogleError as error:
        if error.code not in {"NOT_FOUND", "INVALID_RESPONSE"}:
            raise
        return None
    return (raw["payload"], message) if message["messageId"] == identifier else None


def _sole_address(payload, name):
    """The one address of the one ``name`` header, lowercased; None unless both are exactly one.

    The header is parsed before any encoded-word decoding, so a display name cannot supply an address.
    """
    values = [item["value"] for item in payload.get("headers", []) if item["name"].lower() == name]
    if len(values) != 1:
        return None
    try:
        addresses = _MAIL.header_factory(name, values[0]).addresses
    except Exception:  # The standard parser reports malformed input in several ways; none proves an address.
        return None
    if len(addresses) != 1 or not addresses[0].addr_spec.isascii():
        return None
    return addresses[0].addr_spec.lower()


def _disclosed_sender(address, contact):
    """The parsed sender when it is plainly a fixed Expedia system mailbox; otherwise only 'other'."""
    if address is None or len(address) > _MAX_SENDER_LENGTH:
        return "other"
    local, _, domain = address.rpartition("@")
    expedia = any(domain == allowed or domain.endswith("." + allowed) for allowed in _DISCLOSED_DOMAINS)
    fixed = bool(local) and all(character.isalpha() or character in "_.-" for character in local)
    return address if expedia and fixed and contact.partition("@")[0] not in local else "other"


def _digit_runs(text):
    """Lengths of the ASCII digit runs, never the digits themselves."""
    runs = _DIGITS.findall(text)
    if len(runs) > _MAX_RUNS:
        raise _Unavailable
    return [min(len(run), _MAX_RUN_LENGTH) for run in runs]


def _mime_labels(payload):
    found, pending = set(), [payload]
    while pending:
        part = pending.pop()
        mime = part.get("mimeType")
        found.add(mime.lower() if isinstance(mime, str) and mime.lower() in _MIME_LABELS else "other")
        children = part.get("parts")
        if isinstance(children, list):
            pending.extend(child for child in children if isinstance(child, dict))
    return sorted(found)


def _describe(session, cancellation, request):
    """Structure only. A counted candidate without an entry could not be read completely."""
    contact, start, end = request["contact"], request["window_start_ms"], request["window_end_ms"]
    # The query only gathers candidates; nothing it matched is trusted without the parsed checks below.
    identifiers, more = _listed(
        session, cancellation, f"to:{contact} after:{max(0, start // 1000 - 1)} before:{end // 1000 + 2} expedia")
    count, candidates = len(identifiers), []
    for identifier in identifiers:
        read = _candidate(session, cancellation, identifier)
        if read is None:
            continue
        payload, message = read
        if not start <= message["internalDateMs"] <= end:
            count -= 1
            continue
        if message["warnings"] or message["truncated"]:
            continue
        subject = headers(payload).get("subject", "")
        candidates.append({
            "recipient_matches": _sole_address(payload, "to") == contact,
            "sender": _disclosed_sender(_sole_address(payload, "from"), contact),
            "mime_types": _mime_labels(payload),
            "subject_length": min(len(subject), _MAX_SUBJECT_LENGTH),
            "subject_digit_runs": _digit_runs(subject),
            "body_digit_runs": _digit_runs(message["body"]),
        })
    return {"status": "described", "candidate_count": count, "has_more": more, "candidates": candidates}


def _find(session, cancellation, request):
    """The code only when one complete listing holds exactly one eligible message with exactly one code."""
    contact, earliest = request["contact"], request["not_before_ms"]
    identifiers, more = _listed(
        session, cancellation, f"from:{EXPEDIA_SENDER} to:{contact} after:{max(0, earliest // 1000 - 1)}")
    if more:
        return {"status": "ambiguous-message"}
    eligible = []
    for identifier in identifiers:
        read = _candidate(session, cancellation, identifier)
        if read is None:
            return {"status": "unreadable"}
        payload, message = read
        if (message["internalDateMs"] >= earliest and _sole_address(payload, "from") == EXPEDIA_SENDER
                and _sole_address(payload, "to") == contact):
            eligible.append(message)
    if len(eligible) != 1:
        return {"status": "ambiguous-message" if eligible else "not-yet"}
    message = eligible[0]
    if message["warnings"] or message["truncated"]:
        return {"status": "unreadable"}
    codes = [run for run in _DIGITS.findall(message["body"]) if len(run) == CODE_DIGITS]
    if len(codes) != 1:
        return {"status": "ambiguous-message" if codes else "unreadable"}
    return {"status": "found", "code": codes[0]}


def _mailbox(session, cancellation, request):
    """Runs only after one saved binding matched the address and Gmail's live primary identity matched it."""
    cancellation.checkpoint()
    if request["op"] in ("prove", "renew"):
        return {"status": "bound"}
    return (_describe if request["op"] == "describe" else _find)(session, cancellation, request)


def _answer(descriptor, cancellation, session):
    raw = _frame(descriptor)
    if raw is None:
        return {"status": "cancelled"}
    request = _request(raw)
    cancellation.limit(request["budget_ms"])
    cancellation.watch(descriptor)
    # Only `renew` renews an expired login, through the matched profile's own login, exactly as an
    # ordinary Gmail call does; the signed-in account must still be the bound one (ACCOUNT_MISMATCH
    # otherwise). Lookups never sign in: their 20-second budget has no room for a person.
    return with_session("google", request["contact"], lambda active: _mailbox(active, cancellation, request),
                        recover=request["op"] == "renew", **session)


def run(descriptor, output, **session):
    """Serve one request as this process's only work; it installs signal handlers and leaves them.

    ``session`` injects ``with_session`` collaborators for private synthetic tests only.
    """
    cancellation = _Cancellation()
    reply = None
    try:
        try:
            cancellation.install()
            reply = _answer(descriptor, cancellation, session)
        except GoogleError as error:
            reply = {"status": _SESSION_STATUS.get(error.code, "unavailable")}
        except Exception:
            reply = {"status": "unavailable"}
        finally:
            cancellation.close()
    except KeyboardInterrupt:
        # Arrives here only after with_session has released its lock, client and child processes.
        cancellation.close()
    if reply is None or cancellation.fired:
        # Running out of this helper's own budget is a lookup that could not finish, not the caller cancelling.
        reply = {"status": "unavailable" if cancellation.expired else "cancelled"}
    line = json.dumps(reply, separators=(",", ":")).encode() + b"\n"
    if len(line) > MAX_REPLY_BYTES:
        line = b'{"status":"unavailable"}\n'
    try:
        output.write(line)
        output.flush()
    except OSError:
        return 1
    return 0


def main():
    logging.disable(logging.CRITICAL)
    output = sys.stdout.buffer
    # Library diagnostics must reach neither the reply stream nor the caller's stderr.
    with open(os.devnull, "w") as sink, redirect_stdout(sink), redirect_stderr(sink):
        return run(sys.stdin.fileno(), output)


if __name__ == "__main__":
    raise SystemExit(main())
