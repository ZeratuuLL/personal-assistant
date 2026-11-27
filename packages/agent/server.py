"""Loopback HTTP interface and server lifecycle.

Routes (JSON bodies; errors are ``{"error": {"code", "message"}}``):

- ``GET /v1/runtimes`` -> ``{"runtimes": [{name, efforts, installed}]}``
- ``POST /v1/conversations`` ``{runtime, model, effort}`` -> 201 metadata
- ``GET /v1/conversations`` -> ``{"conversations": [metadata]}``
- ``GET /v1/conversations/{id}`` -> metadata plus ``next_actor`` and ``messages``
- ``POST /v1/conversations/{id}/turns`` ``{text}`` -> ``text/event-stream``
- ``POST /v1/conversations/{id}/cancel`` -> 200 once the final record is written

A read returns the saved messages in order and ``next_actor``, the saved owner of
the next turn: ``user`` or ``agent``. Each user message carries its turn's
``status`` and, when the turn did not complete, the ``error_code`` and ``reason``;
an assistant message exists only for a completed turn (see ``store.messages``).

A turn stream carries ``turn_started``, ``text`` events, then one of
``turn_completed``, ``turn_failed`` or ``turn_cancelled``. ``text`` events are the
reply as it arrives and are saved only if the turn completes; the final event
carries the saved ``next_actor`` and, for a failed turn, ``error_code`` and
``reason``. Closing the stream does not cancel the turn. The listener binds
127.0.0.1 only; a request is served only for a loopback ``Host`` name, and a POST
only as ``application/json``, so a web page in a browser on this Mac cannot drive
the service.
"""
import json
import shutil
import signal
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from filelock import FileLock, Timeout

from . import runtimes, store as storage
from .runner import Busy, Turns, recover

HOST = "127.0.0.1"
DEFAULT_PORT = 8377
ALLOWED_HOSTNAMES = ("127.0.0.1", "localhost")
MAX_BODY_BYTES = 1 << 20
# The repository checkout this server runs from; runtimes work here so they find its skills.
SKILL_CHECKOUT = Path(__file__).resolve().parents[2]
CONFIG_FIELDS = ("runtime", "model", "effort")


class _Reply(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _public(meta: dict) -> dict:
    return {key: meta[key] for key in ("id", "runtime", "model", "effort", "created_at")}


class Handler(BaseHTTPRequestHandler):
    server_version = "pa-agent"

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def _handle(self, method: str) -> None:
        try:
            self._route(method)
        except _Reply as reply:
            self._json(reply.status, {"error": {"code": reply.code, "message": reply.message}})

    def _json(self, status: int, body) -> None:
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY_BYTES:
            raise _Reply(400, "invalid_request", "The request body length is not acceptable.")
        if length == 0:
            return {}
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise _Reply(400, "invalid_request", "The request body must be a JSON object.")
        return body

    def _route(self, method: str) -> None:
        hostname = urlsplit("//" + self.headers.get("Host", "")).hostname
        if hostname not in ALLOWED_HOSTNAMES:
            raise _Reply(403, "host_not_allowed", "This service answers only on 127.0.0.1 or localhost.")
        if method == "POST" and self.headers.get_content_type() != "application/json":
            raise _Reply(415, "content_type_invalid", "POST requests must be application/json.")
        parts = [part for part in urlsplit(self.path).path.split("/") if part]
        store, turns = self.server.store, self.server.turns
        if (method, parts) == ("GET", ["v1", "runtimes"]):
            return self._json(200, {"runtimes": [
                {"name": runtime.name, "efforts": list(runtime.efforts),
                 "installed": shutil.which(runtime.executable) is not None}
                for runtime in runtimes.available()]})
        if (method, parts) == ("GET", ["v1", "conversations"]):
            return self._json(200, {"conversations": [_public(meta) for meta in store.all()]})
        if (method, parts) == ("POST", ["v1", "conversations"]):
            return self._create(self._body())
        if parts[:2] == ["v1", "conversations"] and len(parts) in (3, 4):
            try:
                meta = store.meta(parts[2])
            except KeyError:
                raise _Reply(404, "not_found", "No such conversation.") from None
            if method == "GET" and len(parts) == 3:
                records = store.records(meta["id"])
                return self._json(200, {**_public(meta), "next_actor": storage.next_actor(records),
                                        "messages": storage.messages(records)})
            if method == "POST" and parts[3:] == ["turns"]:
                return self._turn(meta["id"], self._body())
            if method == "POST" and parts[3:] == ["cancel"]:
                if not turns.cancel(meta["id"]):
                    raise _Reply(409, "not_running", "This conversation has no turn in progress.")
                return self._json(200, {"cancelled": True})
        raise _Reply(404, "not_found", "No such route.")

    def _create(self, body: dict) -> None:
        runtime = runtimes.get(body.get("runtime")) if isinstance(body.get("runtime"), str) else None
        if runtime is None:
            raise _Reply(400, "runtime_unknown", "Unknown runtime; see GET /v1/runtimes.")
        if body.get("effort") not in runtime.efforts:
            raise _Reply(400, "effort_invalid", f"Effort must be one of: {', '.join(runtime.efforts)}.")
        if not isinstance(body.get("model"), str) or not body["model"].strip():
            raise _Reply(400, "invalid_request", "A model name is required.")
        self._json(201, _public(self.server.store.create(runtime.name, body["model"], body["effort"])))

    def _turn(self, conversation_id: str, body: dict) -> None:
        if any(field in body for field in CONFIG_FIELDS):
            raise _Reply(400, "config_immutable",
                         "Runtime, model and effort are fixed when a conversation is created.")
        if not isinstance(body.get("text"), str) or not body["text"]:
            raise _Reply(400, "invalid_request", "A turn needs non-empty text.")
        try:
            events = self.server.turns.start(conversation_id, body["text"])
        except Busy:
            raise _Reply(409, "turn_in_progress", "This conversation already has a turn in progress.") from None
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        while (event := events.get()) is not None:
            name, data = event
            try:
                self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode("utf-8"))
                self.wfile.flush()
            except OSError:
                return  # the client left; the turn continues and is saved


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port: int, store: storage.Store, turns: Turns):
        self.store, self.turns = store, turns
        super().__init__((HOST, port), Handler)


def serve(port: int = DEFAULT_PORT) -> int:
    store = storage.Store(storage.home())
    lock = FileLock(str(store.lock_path), mode=0o600)
    try:
        lock.acquire(timeout=0)
    except Timeout:
        print(f"Another agent server is already using {store.root}.", file=sys.stderr)
        return 1
    try:
        recover(store)
        turns = Turns(store, str(SKILL_CHECKOUT), runtimes.get)
        try:
            httpd = Server(port, store, turns)
        except OSError as error:
            print(f"Cannot listen on {HOST}:{port}: {error.strerror or error}", file=sys.stderr)
            return 1
        for signum in (signal.SIGTERM, signal.SIGINT):
            signal.signal(signum, lambda *_: threading.Thread(target=httpd.shutdown, daemon=True).start())
        print(f"Agent server listening on http://{HOST}:{httpd.server_address[1]} (storage: {store.root})",
              file=sys.stderr, flush=True)
        httpd.serve_forever()
        turns.shutdown()
        httpd.server_close()
        return 0
    finally:
        lock.release()
