"""Receipt-gated native transport and scoped invocation client.

Headers pass transiently to the pinned original origin, never into model context,
journals, logs or argv. Native authentication remains the native client's concern.
"""
import copy
import gzip
import hashlib
import hmac
import http.client
import http.server
import json
import os
import secrets
import select
import ssl
import shutil
import socket
import threading
import time
import uuid
import zlib
from dataclasses import dataclass
from urllib.parse import urlsplit

from ...domain_api import invocation_channel, invoke
from ..api.wire import result_text
from ..context import NativeHistoryUnavailable
from .. import native_partial
from .native_journal import NativeJournal
from .native_identity import account_binding
from .native_plugin import create_plugin
from .native_protocol import NativeNames, NativeProtocolError, ResponseStream


WRITE_TIMEOUT_SECONDS = 60


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


@dataclass(frozen=True)
class _RequestReceipt:
    canonical: bytes
    snapshot_digest: str
    scope: bytes
    origin: str
    account: str | None
    user_id: str | None
    wire_digest: str


class NativeGateway:
    def __init__(self, context, *, upstream, expected_model, policy, context_update, registry=None):
        if context.native_services is None:
            raise NativeHistoryUnavailable()
        endpoint = urlsplit(upstream)
        if (endpoint.scheme not in ("https", "http") or not endpoint.hostname or endpoint.username
                or endpoint.password or endpoint.query or endpoint.fragment
                or endpoint.scheme == "http" and endpoint.hostname not in ("127.0.0.1", "localhost")):
            raise NativeHistoryUnavailable()
        self.endpoint, self.context = endpoint, context
        self.registry = invoke.Registry() if registry is None else registry
        self.names = NativeNames(self.registry)
        self.journal = NativeJournal(context.native_services, turn=context.turn, expected_model=expected_model, policy=policy,
                                     context_update=context_update, names=self.names)
        config = context.native_services.invocation_env
        try:
            self.scope = invocation_channel.checked_scope(json.loads(config[invocation_channel.SCOPE_ENV]))
            if self.scope["conversation_id"] != context.conversation_id or self.scope["turn"] != context.turn:
                raise NativeHistoryUnavailable()
            self.client = invocation_channel.Client(config[invocation_channel.ADDRESS_ENV],
                config[invocation_channel.TOKEN_ENV], self.scope)
        except (ValueError, TypeError, invocation_channel.ChannelError):
            raise NativeHistoryUnavailable() from None
        self._token = secrets.token_urlsafe(32)
        self._lock = threading.RLock()
        self._receipts, self._pending = {}, {}
        self._calls, self._connections, self._streams = set(), set(), set()
        self._clients, self._connectors = set(), set()
        self._closed_event = threading.Event()
        self._closing, self.failed = False, False
        self._inflight = False
        self._captured_response_count = 0
        self._partial_pending = None
        self._root = context.private_dir / ("native-" + context.conversation_id + "-" + str(context.turn) + "-" + uuid.uuid4().hex)
        self._root.mkdir(parents=True, mode=0o700)
        self._fragments = context.private_dir / "native-captures" / context.conversation_id / str(context.turn)
        self._fragments.mkdir(parents=True, mode=0o700, exist_ok=True)
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def setup(self):
                super().setup()
                self.connection.settimeout(5)
                with parent._lock:
                    if parent._closing:
                        self.connection.close()
                    else:
                        parent._clients.add(self.connection)

            def finish(self):
                try:
                    super().finish()
                finally:
                    with parent._lock:
                        parent._clients.discard(self.connection)

            def log_message(self, *args):
                pass

            def reply(self, status, body):
                payload = _encoded(body)
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def denied(self):
                self.reply(403, {"type": "error", "error": {
                    "type": "permission_error", "message": "Assistant request unavailable."}})

            def do_POST(self):
                try:
                    with parent._lock:
                        if parent._closing or parent._partial_pending is not None:
                            raise NativeProtocolError()
                    size = int(self.headers.get("Content-Length", "0"))
                    if size < 0:
                        raise NativeProtocolError()
                    raw = self.rfile.read(size)
                    if self.path in ("/assemble", "/invoke"):
                        supplied = self.headers.get("x-pa-bridge", "")
                        if not hmac.compare_digest(supplied, parent._token):
                            raise NativeProtocolError()
                        request = json.loads(raw)
                        self.reply(200, parent._assemble(request) if self.path == "/assemble" else parent._invoke(request))
                        return
                    if self.path not in ("/v1/messages", "/v1/messages?beta=true"):
                        raise NativeProtocolError()
                    encoding = self.headers.get("Content-Encoding", "identity")
                    if encoding == "gzip":
                        raw = gzip.decompress(raw)
                    elif encoding != "identity":
                        raise NativeProtocolError()
                    with parent._lock:
                        receipt = parent._receipts.pop(hashlib.sha256(raw).hexdigest(), None)
                        if (parent._inflight or receipt is None
                                or raw != receipt.canonical
                                or raw != _encoded(parent.journal.body)
                                or receipt.scope != _encoded(parent.scope)
                                or receipt.origin != parent.endpoint.geturl()
                                or receipt.account != parent.journal.request_account_binding):
                            raise NativeProtocolError()
                        parent._inflight = True
                    try:
                        parent.journal.admit_generation(receipt.snapshot_digest, parent.scope)
                        # Augment only after the canonical request is durably
                        # admitted. The final guard sees exactly these bytes.
                        parent._forward(self, parent._outbound(receipt))
                    finally:
                        with parent._lock:
                            parent._inflight = False
                except Exception:
                    # Callback/transport failures are private. No operator detail
                    # or executable frame may escape a failed acknowledgment.
                    parent.failed = True
                    if not getattr(self, "response_started", False):
                        try:
                            self.denied()
                        except OSError:
                            pass
                    self.close_connection = True

        class Server(http.server.ThreadingHTTPServer):
            daemon_threads = False
        self._server = Server(("127.0.0.1", 0), Handler)
        self.address = "http://127.0.0.1:" + str(self._server.server_port)
        self._thread = threading.Thread(target=lambda: self._server.serve_forever(poll_interval=0.05), daemon=True)
        self._thread.start()
        try:
            self.plugin = create_plugin(self._root / "plugin", address=self.address, token=self._token, registry=self.registry,
                                        input_binding=self.journal.input_binding)
        except BaseException:
            self.close()
            raise

    def _assemble(self, request):
        if (not isinstance(request, dict) or set(request) != {"source", "raw"}
                or not isinstance(request["source"], dict)
                or set(request["source"]) != {"compose", "context", "input"}
                or request["source"]["compose"] is not True
                or request["source"]["context"] is not True):
            raise NativeProtocolError()
        with self._lock:
            if self._closing or self._partial_pending is not None or self._inflight or self._receipts:
                raise NativeProtocolError()
            native = request["raw"]
            if not isinstance(native, dict):
                raise NativeProtocolError()
            user_id = None
            account = account_binding(native, self.endpoint.geturl())
            if "metadata" in native:
                metadata = native["metadata"]
                if (not isinstance(metadata, dict) or set(metadata) != {"user_id"}
                        or not isinstance(metadata["user_id"], str)
                        or not 1 <= len(metadata["user_id"]) <= 512 or account is None):
                    raise NativeProtocolError()
                user_id = metadata["user_id"]
            body = self.journal.assemble(native, input_receipt=request["source"]["input"],
                account_binding=account)
            raw = _encoded(body)
            # Only this one-use, in-memory receipt holds native attribution.
            # Journal admission and captures continue to hold the projection.
            if user_id is not None:
                body["metadata"] = {"user_id": user_id}
            self._receipts[hashlib.sha256(raw).hexdigest()] = _RequestReceipt(
                canonical=raw, snapshot_digest=self.journal._snapshot().digest,
                scope=_encoded(self.scope), origin=self.endpoint.geturl(), account=account,
                user_id=user_id, wire_digest=hashlib.sha256(_encoded(body)).hexdigest())
        return {"body": raw.decode()}

    def _outbound(self, receipt):
        with self._lock:
            if (self._closing or _encoded(self.scope) != receipt.scope
                    or self.endpoint.geturl() != receipt.origin
                    or self.journal.request_account_binding != receipt.account
                    or _encoded(self.journal.body) != receipt.canonical):
                raise NativeProtocolError()
            body = json.loads(receipt.canonical)
            if receipt.user_id is not None:
                body["metadata"] = {"user_id": receipt.user_id}
                if account_binding(body, receipt.origin) != receipt.account:
                    raise NativeProtocolError()
            raw = _encoded(body)
            if hashlib.sha256(raw).hexdigest() != receipt.wire_digest:
                raise NativeProtocolError()
            return raw

    def _admit(self, calls):
        with self._lock:
            if self._closing:
                raise NativeProtocolError()
            for call in calls:
                old = self._pending.get(call["call_id"])
                if old is not None and old != call:
                    raise NativeProtocolError()
                self._pending[call["call_id"]] = copy.deepcopy(call)

    def _invoke(self, request):
        if not isinstance(request, dict) or set(request) != {"call_id", "name", "arguments"}:
            raise NativeProtocolError()
        with self._lock:
            if self._closing or self._pending.get(request["call_id"]) != request:
                raise NativeProtocolError()
            call = self.client.begin(request["name"], request["arguments"], request["call_id"])
            self._calls.add(call)
        try:
            result = call.wait()
            snapshot = self.journal.inspect()
            matches = [e for e in snapshot.current_exchange if e["type"] == "tool_result" and e["call_id"] == request["call_id"]]
            if len(matches) != 1 or matches[0]["result"] != result:
                raise NativeHistoryUnavailable()
            return {"result": result_text(matches[0])}
        finally:
            with self._lock:
                self._calls.discard(call)

    def _connect(self, connection):
        # DNS/connect/TLS establishment may block without an attached socket.
        # That worker may establish only a transport, never send a request. A
        # cancelled worker closes any late socket before publishing completion.
        ready = threading.Event()
        errors = []

        def establish():
            try:
                connection.connect()
            except Exception:
                errors.append(True)
            finally:
                with self._lock:
                    if self._closing or errors:
                        connection.close()
                    self._connectors.discard(threading.current_thread())
                ready.set()

        worker = threading.Thread(target=establish, daemon=True)
        with self._lock:
            if self._closing:
                raise NativeProtocolError()
            self._connectors.add(worker)
            worker.start()
        while not ready.wait(0.05):
            if self._closed_event.is_set():
                raise NativeProtocolError()
        if errors or self._closed_event.is_set():
            raise NativeProtocolError()

    def _send(self, connection, data, deadline):
        # Nonblocking writes let the close flag and each actual write share one
        # lock without holding cancellation behind a blocked network send.
        remaining = memoryview(data)
        while remaining:
            if time.monotonic() >= deadline:
                raise TimeoutError("Native request write timed out")
            readable, writable = [], []
            with self._lock:
                if self._closing or connection.sock is None:
                    raise NativeProtocolError()
                sock = connection.sock
                try:
                    sent = sock.send(remaining)
                    if sent == 0:
                        raise NativeProtocolError()
                    remaining = remaining[sent:]
                    continue
                except ssl.SSLWantReadError:
                    readable = [sock]
                except (BlockingIOError, ssl.SSLWantWriteError):
                    writable = [sock]
            select.select(readable, writable, [], min(0.05, max(0, deadline - time.monotonic())))

    def _stopped_prefix(self, raw, fragment_id, encoding):
        # This runs at the supported transport termination, never later during
        # settlement. A later Stop cannot reclassify an earlier protocol failure.
        stop = self.journal.stop_reference()
        if encoding != "identity":
            raise NativeProtocolError()
        native_partial.decode_text_prefix(raw, model=self.journal.model)
        with self._lock:
            if (self.failed or self._partial_pending is not None
                    or self.journal.admitted_generations != self._captured_response_count + 1):
                raise NativeProtocolError()
            self._partial_pending = {"raw": raw, "fragment_id": fragment_id, "stop": stop}

    def _forward(self, handler, raw):
        endpoint = self.endpoint
        cls = http.client.HTTPSConnection if endpoint.scheme == "https" else http.client.HTTPConnection
        conn = cls(endpoint.hostname, endpoint.port, timeout=5)
        conn.auto_open = 0
        with self._lock:
            if self._closing:
                raise NativeProtocolError()
            self._connections.add(conn)
        path = endpoint.path.rstrip("/") + handler.path
        headers = {key: value for key, value in handler.headers.items()
                   if key.lower() not in ("host", "content-length", "content-encoding", "connection", "x-pa-bridge")}
        response, response_socket = None, None
        try:
            # No redirect, automatic reconnect, retry or alternative upstream.
            self._connect(conn)
            with self._lock:
                if self._closing or conn.sock is None:
                    raise NativeProtocolError()
                conn.sock.setblocking(False)
            # One deadline covers all header/body writes, including repeated
            # SSL readiness waits and peers accepting only a trickle of bytes.
            write_deadline = time.monotonic() + WRITE_TIMEOUT_SECONDS
            conn.send = lambda data: self._send(conn, data, write_deadline)
            conn.request("POST", path, body=raw, headers=headers)
            with self._lock:
                if self._closing or conn.sock is None:
                    raise NativeProtocolError()
                conn.sock.settimeout(60)
            response = conn.getresponse()
            # HTTP/1.0 responses detach the connection socket. Retain an owned
            # duplicate solely to interrupt a blocked response read on Stop.
            response_socket = socket.socket(fileno=os.dup(response.fileno()))
            with self._lock:
                if self._closing:
                    response_socket.shutdown(socket.SHUT_RDWR)
                    raise NativeProtocolError()
                self._streams.add(response_socket)
            if 300 <= response.status < 400:
                raise NativeProtocolError()
            if response.status != 200:
                payload = response.read()
                handler.send_response(response.status)
                handler.send_header("Content-Type", response.getheader("Content-Type", "application/json"))
                # Error bytes are relayed unchanged; the client needs their
                # original content coding to decode the provider's explanation.
                encoding = response.getheader("Content-Encoding")
                if encoding is not None:
                    handler.send_header("Content-Encoding", encoding)
                handler.send_header("Content-Length", str(len(payload)))
                handler.end_headers()
                handler.response_started = True
                handler.wfile.write(payload)
                self.failed = True
                return
            encoding = response.getheader("Content-Encoding", "identity")
            if encoding not in ("identity", "gzip") or "text/event-stream" not in response.getheader("Content-Type", ""):
                raise NativeProtocolError()
            decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS) if encoding == "gzip" else None
            stream = ResponseStream(self.names, self.journal.capture, self._admit)
            handler.send_response(200)
            for key, value in response.getheaders():
                if key.lower() not in ("content-length", "content-encoding", "connection", "transfer-encoding"):
                    handler.send_header(key, value)
            handler.end_headers()
            handler.response_started = True
            fragment = self._fragments / (uuid.uuid4().hex + ".sse")
            observed = bytearray()
            interrupted = False
            with os.fdopen(os.open(fragment, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as saved:
                try:
                    while True:
                        try:
                            chunk = response.read1(65536)
                        except (OSError, http.client.HTTPException):
                            self._stopped_prefix(bytes(observed), fragment.name, encoding)
                            interrupted = True
                            break
                        if not chunk:
                            if not stream.finished:
                                self._stopped_prefix(bytes(observed), fragment.name, encoding)
                                interrupted = True
                            break
                        if decompressor is not None:
                            chunk = decompressor.decompress(chunk)
                        saved.write(chunk)
                        saved.flush()
                        observed.extend(chunk)
                        # Parser/capture/storage exceptions never enter the
                        # stopped-transport branch, even if Stop already exists.
                        frames = stream.feed(chunk)
                        try:
                            for frame in frames:
                                handler.wfile.write(frame)
                                handler.wfile.flush()
                        except OSError:
                            self._stopped_prefix(bytes(observed), fragment.name, encoding)
                            interrupted = True
                            break
                    if not interrupted and decompressor is not None and not decompressor.eof:
                        raise NativeProtocolError()
                finally:
                    os.fsync(saved.fileno())
            if interrupted:
                return
            stream.finish()
            self._captured_response_count += 1
        finally:
            if response is not None:
                response.close()
            if response_socket is not None:
                response_socket.close()
            conn.close()
            with self._lock:
                self._connections.discard(conn)
                self._streams.discard(response_socket)

    def close(self):
        with self._lock:
            if self._closing:
                return
            self._closing = True
            self._closed_event.set()
            self._receipts.clear()
            calls, connections, streams = list(self._calls), list(self._connections), list(self._streams)
            clients = list(self._clients)
        for call in calls:
            try:
                call.cancel()
            except invocation_channel.ChannelError:
                pass
        for stream in [*streams, *clients]:
            try:
                stream.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        for conn in connections:
            try:
                if conn.sock is not None:
                    conn.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            conn.close()
        self._server.shutdown()
        self._server.server_close()
        self._thread.join()
        try:
            if self._partial_pending is not None and not self.failed:
                self.journal.capture_partial(**self._partial_pending)
            self.journal.finish(complete=not self.failed and self._captured_response_count > 0)
        finally:
            shutil.rmtree(self._root)
