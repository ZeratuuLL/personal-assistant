"""Private one-operation keyring protocol; never a public credential CLI."""
from __future__ import annotations

from contextlib import redirect_stderr, redirect_stdout
import json
import logging
import os
import sys

from .credentials import CredentialStore, refresh_material, secure_backend
from .transport import MAX_OAUTH_RESPONSE, _parse_json

VERSION = 1
MAX_PROTOCOL_BYTES = MAX_OAUTH_RESPONSE + 4096


def _error():
    return {"version": VERSION, "status": "error"}


def perform(value, *, backend=None):
    """Exactly one native operation. Injection is only for private tests."""
    try:
        if not isinstance(value, dict) or type(value.get("version")) is not int or value["version"] != VERSION:
            return _error()
        operation = value.get("operation")
        fields = {"version", "operation", "profile", "generation"}
        if operation == "write":
            fields.add("material")
        if operation not in {"read", "write", "delete"} or set(value) != fields:
            return _error()
        reference = CredentialStore._reference(value["profile"], value["generation"])
        if operation == "write":
            material = refresh_material(value["material"])
            # Parent and helper both enforce the persistable whitelist. Extra
            # access/identity/backend fields are a protocol violation here.
            if set(value["material"]) != set(material):
                return _error()
            raw = json.dumps(material, separators=(",", ":"))
        backend = backend if backend is not None else secure_backend()
        if operation == "read":
            raw = backend.get_password(*reference)
            if raw is None:
                return {"version": VERSION, "status": "missing"}
            try:
                if not isinstance(raw, str) or len(raw.encode()) > MAX_OAUTH_RESPONSE:
                    raise ValueError
                material = refresh_material(_parse_json(raw.encode()))
            except Exception:
                return {"version": VERSION, "status": "invalid_material"}
            return {"version": VERSION, "status": "found", "material": material}
        if operation == "write":
            backend.set_password(*reference, raw)
            return {"version": VERSION, "status": "written"}
        backend.delete_password(*reference)
        return {"version": VERSION, "status": "deleted"}
    except BaseException:
        # PasswordDeleteError can mean missing OR locked storage. No retry or
        # follow-up lookup: ambiguous deletion preserves candidate metadata.
        return _error()


def main() -> int:
    logging.disable(logging.CRITICAL)
    try:
        raw = sys.stdin.buffer.read(MAX_PROTOCOL_BYTES + 1)
        if len(raw) > MAX_PROTOCOL_BYTES:
            result = _error()
        else:
            value = _parse_json(raw)
            # Suppress Python-level backend diagnostics. Native fd writes are
            # still bounded and never echoed by the parent; contamination of
            # the private response fails safely as a Keychain protocol error.
            with open(os.devnull, "w") as sink, redirect_stdout(sink), redirect_stderr(sink):
                result = perform(value)
    except BaseException:
        result = _error()
    try:
        raw = json.dumps(result, separators=(",", ":")).encode()
        if len(raw) > MAX_PROTOCOL_BYTES:
            raw = json.dumps(_error()).encode()
        sys.stdout.buffer.write(raw)
        sys.stdout.buffer.flush()
    except BaseException:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
