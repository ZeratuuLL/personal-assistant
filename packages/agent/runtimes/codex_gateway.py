"""Unregistered Codex model transport: one native request, one pinned origin.

Headers exist only during forwarding. Captures contain provider bodies and owned
context, never authentication. Executable frames wait for durable source capture.
"""
import copy
import gzip
import hmac
import http.client
import http.server
import json
import os
import re
import select
import secrets
import shutil
import socket
import ssl
import subprocess
import threading
import time
import uuid
import zlib
from urllib.parse import urlsplit
from types import MappingProxyType

from ...domain_api import invocation_channel, invoke
from ..api import wire
from ..context import NativeHistoryUnavailable, history_digest, public_entry
from .codex_journal import CodexJournal, response_public
from . import codex_partial
from .native_gateway import NativeGateway, WRITE_TIMEOUT_SECONDS
from .native_protocol import NativeProtocolError

MODEL_TOKEN_ENV = "PA_CODEX_MODEL_TOKEN"
MODEL_HEADER = "x-pa-native"
DISCOVERY_PATHS = frozenset({"/backend-api/wham/accounts/check", "/backend-api/wham/config/bundle"})
DISCOVERY_SECONDS = 15
DISCOVERY_LIMIT = 1024 * 1024
DRAIN_SECONDS = 5
_HOP_HEADERS = frozenset({"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
                          "te", "trailer", "transfer-encoding", "upgrade"})


class CodexDiscovery:
    """Launch-local TLS alias for two native-owned, fixed-origin GET requests.

    HTTP framing is parsed; auth values and response bodies remain transient,
    opaque transport data. There is no model route, retry, or account binding.
    """
    def __init__(self, private_dir):
        self._root = private_dir / ("codex-discovery-" + uuid.uuid4().hex)
        self._root.mkdir(parents=True, mode=0o700)
        self._lock = threading.Lock()
        self._stopped = threading.Event()
        self._closed = False
        self._sockets, self._handlers, self._connectors = set(), set(), set()
        self.admitted_requests = 0
        self._server = self._thread = None
        try:
            self._certificate()
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.minimum_version = ssl.TLSVersion.TLSv1_2
            tls.load_cert_chain(self._root / "server.pem", self._root / "server.key")
            owner = self

            class Handler(http.server.BaseHTTPRequestHandler):
                def log_message(self, *args):
                    pass

                def setup(self):
                    self.deadline = time.monotonic() + DISCOVERY_SECONDS
                    self.expired = threading.Event()
                    self.transport = None
                    self.response_socket = None
                    self.connection = self.request
                    self.connection.settimeout(DISCOVERY_SECONDS)
                    with owner._lock:
                        if owner._closed:
                            self.connection.close()
                            raise OSError("Native discovery closed")
                        owner._sockets.add(self.connection)
                        owner._handlers.add(threading.current_thread())
                    self.timer = threading.Timer(DISCOVERY_SECONDS, self.expire)
                    self.timer.daemon = True
                    self.timer.start()
                    super().setup()

                def expire(self):
                    self.expired.set()
                    owner._shutdown(self.connection)
                    if self.transport is not None and self.transport.sock is not None:
                        owner._shutdown(self.transport.sock)
                    if self.response_socket is not None:
                        owner._shutdown(self.response_socket)

                def handle(self):
                    try:
                        super().handle()
                    except (OSError, ValueError):
                        pass

                def finish(self):
                    try:
                        super().finish()
                    finally:
                        self.expired.set()
                        self.timer.cancel()
                        with owner._lock:
                            owner._sockets.discard(self.connection)
                            owner._handlers.discard(threading.current_thread())

                def send_error(self, code, message=None, explain=None):
                    # Never echo request paths, header values, or exceptions.
                    self.send_response_only(code)
                    self.send_header("Content-Length", "0")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.close_connection = True

                def do_GET(self):
                    self.close_connection = True
                    try:
                        # BaseHTTPRequestHandler collapses leading slashes in
                        # self.path. The contract applies to the original target.
                        original_target = self.requestline.split()[1]
                        if (original_target not in DISCOVERY_PATHS or self.path != original_target
                                or self.headers.defects
                                or any(re.fullmatch(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+", key) is None
                                       for key in self.headers)
                                or self.headers.get_all("Host", []) != [owner.authority]
                                or self.headers.get_all("Content-Length", []) not in ([], ["0"])
                                or any(key in self.headers for key in ("Transfer-Encoding", "Expect", "Trailer", "Upgrade"))):
                            raise NativeProtocolError()
                        owner._forward(self)
                    except Exception:
                        if not getattr(self, "response_started", False):
                            try:
                                self.send_error(403)
                            except OSError:
                                pass

            class Server(http.server.ThreadingHTTPServer):
                daemon_threads = True
                block_on_close = False

                def handle_error(self, request, client_address):
                    pass

            self._server = Server(("127.0.0.1", 0), Handler)
            self._server.socket = tls.wrap_socket(self._server.socket, server_side=True, do_handshake_on_connect=False)
            self.authority = "localhost:" + str(self._server.server_port)
            self.origin = "https://" + self.authority
            self.address = self.origin + "/backend-api/"
            self._thread = threading.Thread(target=lambda: self._server.serve_forever(poll_interval=.05), daemon=True)
            self._thread.start()
        except BaseException:
            if self._server is not None:
                self._server.server_close()
            shutil.rmtree(self._root)
            raise

    def _certificate(self):
        # Separate CA and DNS-SAN leaf: the CA is not used as a server leaf.
        config = self._root / "certificate.cnf"
        config.write_text("[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=Personal Assistant local discovery\n"
                          "[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n"
                          "[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
                          "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n"
                          "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n")
        for name in ("certificate.cnf", "ca.key", "ca.pem", "server.key", "server.csr", "server.pem"):
            path = self._root / name
            if not path.exists():
                path.touch(mode=0o600)
            path.chmod(0o600)
        commands = [
            ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-config", str(config),
             "-extensions", "ca", "-keyout", str(self._root / "ca.key"), "-out", str(self._root / "ca.pem")],
            ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-config", str(config), "-subj", "/CN=localhost",
             "-keyout", str(self._root / "server.key"), "-out", str(self._root / "server.csr")],
            ["x509", "-req", "-days", "1", "-in", str(self._root / "server.csr"),
             "-CA", str(self._root / "ca.pem"), "-CAkey", str(self._root / "ca.key"), "-set_serial", "1",
             "-extfile", str(config), "-extensions", "server", "-out", str(self._root / "server.pem")],
        ]
        deadline = time.monotonic() + DISCOVERY_SECONDS
        for command in commands:
            subprocess.run(["/usr/bin/openssl", *command], check=True, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=max(.01, deadline - time.monotonic()))
        for name in ("ca.key", "server.csr", "certificate.cnf"):
            (self._root / name).unlink()
        self.ca_file = self._root / "ca.pem"

    @staticmethod
    def _shutdown(sock):
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def stop_admission(self):
        self._stopped.set()

    def _connection(self, timeout):
        return http.client.HTTPSConnection("chatgpt.com", 443, timeout=timeout)

    def _connect(self, conn, handler):
        ready, failed = threading.Event(), threading.Event()

        def establish():
            try:
                conn.connect()
            except Exception:
                failed.set()
            finally:
                with self._lock:
                    if self._closed or self._stopped.is_set() or handler.expired.is_set() or failed.is_set():
                        conn.close()
                    self._connectors.discard(threading.current_thread())
                ready.set()

        worker = threading.Thread(target=establish, daemon=True)
        with self._lock:
            if self._closed or self._stopped.is_set():
                raise NativeProtocolError()
            self._connectors.add(worker)
            worker.start()
        while not ready.wait(.02):
            if self._closed or self._stopped.is_set() or handler.expired.is_set():
                raise NativeProtocolError()
        if failed.is_set() or handler.expired.is_set() or self._closed or self._stopped.is_set():
            raise NativeProtocolError()

    def _send(self, conn, data, handler):
        remaining = memoryview(data)
        while remaining:
            readable, writable = [], []
            with self._lock:
                if (self._closed or self._stopped.is_set() or handler.expired.is_set()
                        or time.monotonic() >= handler.deadline or conn.sock is None):
                    raise NativeProtocolError()
                try:
                    sent = conn.sock.send(remaining)
                    if not sent:
                        raise NativeProtocolError()
                    remaining = remaining[sent:]
                    continue
                except ssl.SSLWantReadError:
                    readable = [conn.sock]
                except (BlockingIOError, ssl.SSLWantWriteError):
                    writable = [conn.sock]
            select.select(readable, writable, [], .02)

    @staticmethod
    def _headers(headers):
        excluded = _HOP_HEADERS | {"host", "content-length"}
        for value in headers.get_all("Connection", []):
            excluded |= {name.strip().lower() for name in value.split(",")}
        return [(key, value) for key, value in headers.items() if key.lower() not in excluded]

    def _forward(self, handler):
        with self._lock:
            if self._closed or self._stopped.is_set() or handler.expired.is_set() or self.admitted_requests >= 4:
                raise NativeProtocolError()
            self.admitted_requests += 1  # A failed connection consumes its slot; no retry.
        conn = handler.transport = self._connection(max(.01, handler.deadline - time.monotonic()))
        conn.auto_open = 0
        response = response_socket = None
        try:
            self._connect(conn, handler)
            with self._lock:
                if self._closed or handler.expired.is_set() or conn.sock is None:
                    raise NativeProtocolError()
                self._sockets.add(conn.sock)
                conn.sock.setblocking(False)
                connected = conn.sock
            conn.send = lambda data: self._send(conn, data, handler)
            conn.putrequest("GET", handler.path, skip_host=True, skip_accept_encoding=True)
            conn.putheader("Host", "chatgpt.com")
            for key, value in self._headers(handler.headers):
                conn.putheader(key, value)
            conn.putheader("Connection", "close")
            conn.endheaders()
            conn.sock.settimeout(max(.01, handler.deadline - time.monotonic()))
            response = conn.getresponse()
            response_socket = handler.response_socket = socket.socket(fileno=os.dup(response.fileno()))
            with self._lock:
                if self._closed or handler.expired.is_set():
                    self._shutdown(response_socket)
                    raise NativeProtocolError()
                self._sockets.add(response_socket)
            lengths = response.headers.get_all("Content-Length", [])
            transfer = response.headers.get_all("Transfer-Encoding", [])
            if (300 <= response.status < 400 or len(lengths) > 1
                    or lengths and (not lengths[0].isdigit() or int(lengths[0]) > DISCOVERY_LIMIT)
                    or transfer and (transfer != ["chunked"] or lengths)):
                raise NativeProtocolError()
            payload = response.read(DISCOVERY_LIMIT + 1)
            if (len(payload) > DISCOVERY_LIMIT or handler.expired.is_set()
                    or lengths and len(payload) != int(lengths[0])):
                raise NativeProtocolError()
            handler.send_response_only(response.status)
            for key, value in self._headers(response.headers):
                handler.send_header(key, value)
            handler.send_header("Content-Length", str(len(payload)))
            handler.send_header("Connection", "close")
            handler.end_headers()
            handler.response_started = True
            handler.wfile.write(payload)
        finally:
            if response is not None:
                response.close()
            if response_socket is not None:
                response_socket.close()
            conn.close()
            with self._lock:
                self._sockets.discard(locals().get("connected"))
                self._sockets.discard(response_socket)

    def close(self):
        self.stop_admission()
        with self._lock:
            if self._closed:
                return
            self._closed = True
            sockets = tuple(self._sockets)
        for sock in sockets:
            self._shutdown(sock)
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=1)
        deadline = time.monotonic() + 1
        with self._lock:
            handlers = tuple(self._handlers)
        for handler in handlers:
            handler.join(timeout=max(0, deadline - time.monotonic()))
        shutil.rmtree(self._root)
        if self._thread.is_alive() or any(h.is_alive() for h in self._handlers):
            raise RuntimeError("Native discovery drain unavailable")


def call_item(item, names, *, complete):
    if (not isinstance(item, dict) or item.get("type") != "function_call"
            or set(item)-{"type", "id", "status", "call_id", "name", "arguments", "namespace"}
            or item.get("name") not in names or item.get("namespace") is not None
            or not isinstance(item.get("id"), str) or not item["id"]
            or not isinstance(item.get("call_id"), str) or not item["call_id"]
            or not isinstance(item.get("arguments"), str)):
        raise NativeProtocolError()
    if complete:
        try:
            arguments = wire.decode_json(item["arguments"])
        except (ValueError, wire.ProviderError) as error:
            raise NativeProtocolError() from error
        if item.get("status") != "completed" or not isinstance(arguments, dict):
            raise NativeProtocolError()
        return {"call_id": item["call_id"], "name": item["name"], "arguments": arguments}


def checked_output(output, names):
    if not isinstance(output, list):
        raise NativeProtocolError()
    calls, ids = [], set()
    for item in output:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item['id'] or item["id"] in ids:
            raise NativeProtocolError()
        ids.add(item["id"])
        kind = item.get("type")
        if kind == "function_call":
            calls.append(call_item(item, names, complete=True))
        elif kind == "message":
            if (set(item)-{"type", "id", "status", "role", "content", "phase"}
                    or item.get("role") != "assistant" or item.get("status") != "completed"
                    or not isinstance(item.get("content"), list)):
                raise NativeProtocolError()
            for block in item["content"]:
                field = "text" if block.get("type") == "output_text" else "refusal"
                if (block.get("type") not in ("output_text", "refusal")
                        or set(block)-{"type", field, "annotations", "logprobs"}
                        or not isinstance(block.get(field), str)):
                    raise NativeProtocolError()
        elif kind == "reasoning":
            if (set(item)-{"type", "id", "summary", "content", "encrypted_content", "status"}
                    or not isinstance(item.get("summary"), list)
                    or "encrypted_content" in item and not isinstance(item["encrypted_content"], str)):
                raise NativeProtocolError()
        else:
            raise NativeProtocolError()
    if len({call["call_id"] for call in calls}) != len(calls):
        raise NativeProtocolError()
    return calls


class CodexResponseStream:
    """Pass incremental text; hold every executable frame until capture succeeds."""
    def __init__(self, names, model, capture, admit, check_calls=lambda calls: None):
        self.names, self.model, self.capture, self.admit = names, model, capture, admit
        self.buffer, self.held = b"", []
        self.holding = self.finished = False
        self.started, self.done, self.arguments = {}, {}, {}
        self.response_id = None
        self.check_calls = check_calls

    def feed(self, chunk):
        self.buffer += chunk
        emitted = []
        while boundary := re.search(br"\r?\n\r?\n", self.buffer):
            raw, self.buffer = self.buffer[:boundary.start()], self.buffer[boundary.end():]
            data = b"\n".join(line[5:].lstrip() for line in raw.splitlines() if line.startswith(b"data:"))
            if not data:
                continue
            if data == b"[DONE]" and self.finished:
                continue
            if self.finished:
                raise NativeProtocolError()
            event = json.loads(data)
            kind = event.get("type")
            if kind in ("response.created", "response.in_progress"):
                response = event["response"]
                if response.get("output") != [] or not isinstance(response.get("id"), str):
                    raise NativeProtocolError()
                if self.response_id not in (None, response["id"]):
                    raise NativeProtocolError()
                self.response_id = response["id"]
            elif kind in ("response.output_item.added", "response.output_item.done"):
                index, item = event["output_index"], event["item"]
                if type(index) is not int or index < 0:
                    raise NativeProtocolError()
                if item.get("type") == "function_call":
                    call_item(item, self.names, complete=kind.endswith("done"))
                    self.holding = True
                elif item.get("type") not in ("message", "reasoning"):
                    raise NativeProtocolError()
                else:
                    checked_output([{**item,'status':'completed'}],self.names)
                if kind.endswith("added"):
                    if index in self.started:
                        raise NativeProtocolError()
                    self.started[index] = copy.deepcopy(item)
                    self.arguments[index] = item.get("arguments", "")
                else:
                    initial = self.started.get(index)
                    if not initial or index in self.done or any(item.get(k) != initial.get(k)
                            for k in ("type", "id", "call_id", "name", "namespace", "role")):
                        raise NativeProtocolError()
                    checked_output([item], self.names)
                    if item["type"] == "function_call" and item["arguments"] != self.arguments[index]:
                        raise NativeProtocolError()
                    self.done[index] = copy.deepcopy(item)
            elif kind in ("response.function_call_arguments.delta", "response.function_call_arguments.done"):
                index = event["output_index"]
                item = self.started.get(index, {})
                if item.get("type") != "function_call" or item.get("id") != event["item_id"] or index in self.done:
                    raise NativeProtocolError()
                if kind.endswith("delta"):
                    if not isinstance(event["delta"], str):
                        raise NativeProtocolError()
                    self.arguments[index] += event["delta"]
                elif event["arguments"] != self.arguments[index]:
                    raise NativeProtocolError()
            elif kind in ("response.output_text.delta", "response.output_text.done", "response.refusal.delta",
                          "response.refusal.done", "response.content_part.added", "response.content_part.done",
                          "response.reasoning_summary_part.added", "response.reasoning_summary_part.done",
                          "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done"):
                item = self.started.get(event["output_index"], {})
                expected = "reasoning" if ".reasoning_" in kind else "message"
                if item.get("type") != expected or item.get("id") != event["item_id"]:
                    raise NativeProtocolError()
                if "part" in event and event["part"].get("type") not in ("output_text", "refusal", "summary_text"):
                    raise NativeProtocolError()
            elif kind == "response.completed":
                response = event["response"]
                if (response.get("id") != self.response_id or response.get("model") != self.model
                        or response.get("status") != "completed"
                        or response.get("output") != [self.done[i] for i in sorted(self.done)]
                        or set(self.started) != set(self.done)):
                    raise NativeProtocolError()
                calls = checked_output(response["output"], self.names)
                self.check_calls(calls)
                self.capture(copy.deepcopy(response))
                self.admit(calls)
                self.finished = True
            else:
                # Includes server-hosted exec/computer/custom/collaboration forms.
                raise NativeProtocolError()
            frame = raw + b"\n\n"
            if self.holding:
                self.held.append(frame)
                if self.finished:
                    emitted.extend(self.held); self.held = []
            else:
                emitted.append(frame)
        return emitted

    def finish(self):
        if self.buffer.strip() or not self.finished:
            raise NativeProtocolError()


class CodexGateway(NativeGateway):
    """Reuse only the reviewed socket cancellation/drain implementation."""
    def __init__(self, context, *, routes, selected_model, policy, context_update):
        if context.native_services is None or set(routes) != {"chatgpt", "api"}:
            raise NativeHistoryUnavailable()
        endpoints = {}
        for route, upstream in routes.items():
            endpoint = urlsplit(upstream)
            if (endpoint.scheme not in ("https", "http")
                or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment
                or endpoint.scheme == "http" and endpoint.hostname not in ("127.0.0.1", "localhost")):
                raise NativeHistoryUnavailable()
            endpoints[route] = endpoint
        self.routes = MappingProxyType(endpoints)
        self.endpoint, self.context = None, context
        config = context.native_services.invocation_env
        scope = invocation_channel.checked_scope(json.loads(config[invocation_channel.SCOPE_ENV]))
        if scope["conversation_id"] != context.conversation_id or scope["turn"] != context.turn:
            raise NativeHistoryUnavailable()
        self.client = invocation_channel.Client(config[invocation_channel.ADDRESS_ENV],
            config[invocation_channel.TOKEN_ENV], scope)
        self.registry = invoke.Registry()
        self.names = frozenset((*self.registry.bindings, invoke.EXPAND_SKILL_DETAILS))
        self.journal = CodexJournal(context.native_services, turn=context.turn, selected_model=selected_model,
            policy=policy, context_update=context_update, scope=scope)
        self._token = secrets.token_urlsafe(32)
        self._lock = threading.RLock()
        self._pending, self._seen_calls = {}, set()
        self._calls, self._connections, self._streams = set(), set(), set()
        self._clients, self._connectors = set(), set()
        self._handlers = set()
        self._partial_pending = None
        self._closed_event = threading.Event()
        self._closing = self.failed = self._inflight = False
        self._stopping = False
        self._terminal_confirmed = False
        self.failure_code = None
        self._captured_response_count = self.originated_requests = self.forwarded_requests = 0
        self._root = context.private_dir / ("codex-"+uuid.uuid4().hex)
        self._root.mkdir(parents=True, mode=0o700)
        self._fragments = context.private_dir / "native-captures" / context.conversation_id / str(context.turn)
        self._fragments.mkdir(parents=True, mode=0o700, exist_ok=True)
        owner = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def setup(self):
                super().setup(); self.connection.settimeout(5)
                with owner._lock:
                    owner._clients.add(self.connection)
                    owner._handlers.add(threading.current_thread())

            def finish(self):
                try:
                    super().finish()
                finally:
                    with owner._lock:
                        owner._clients.discard(self.connection)
                        owner._handlers.discard(threading.current_thread())

            def log_message(self, *args):
                pass

            def do_POST(self):
                try:
                    if (self.path != "/v1/responses"
                            or not hmac.compare_digest(self.headers.get(MODEL_HEADER, ""), owner._token)):
                        raise NativeProtocolError()
                    raw = self.rfile.read(int(self.headers["Content-Length"]))
                    encoding = self.headers.get("Content-Encoding", "identity")
                    if encoding == "gzip":
                        raw = gzip.decompress(raw)
                    elif encoding != "identity":
                        raise NativeProtocolError()
                    with owner._lock:
                        if owner.endpoint is None or owner._closing or owner._stopping or owner.failed or owner._inflight:
                            raise NativeProtocolError()
                        owner.originated_requests += 1
                        body = owner.journal.assemble(json.loads(raw))
                        owner._inflight = True
                    try:
                        owner.journal.admit_generation(uuid.uuid4().hex + ".sse")
                        owner._forward(self, wire.encoded(body).encode())
                    finally:
                        with owner._lock:
                            owner._inflight = False
                except Exception as error:
                    owner.failed = True
                    owner.failure_code = 'session_unavailable' if isinstance(error,NativeHistoryUnavailable) else 'runtime_failed'
                    if not getattr(self, "response_started", False):
                        try:
                            payload = b'{"error":{"message":"Assistant request unavailable","type":"permission_error"}}'
                            self.send_response(403); self.send_header("Content-Length", str(len(payload)))
                            self.end_headers(); self.wfile.write(payload)
                        except OSError:
                            pass
                    self.close_connection = True

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self._server.block_on_close = False
        self.address = "http://127.0.0.1:"+str(self._server.server_port)
        self._thread = threading.Thread(target=lambda:self._server.serve_forever(poll_interval=0.05), daemon=True)
        self._thread.start()

    def bind(self, route, account_binding):
        with self._lock:
            if (self.endpoint is not None or self._closing or self._stopping or self.failed
                    or route not in self.routes):
                raise NativeProtocolError()
            endpoint = self.routes[route]
            self.journal.bind_source(origin=endpoint.geturl().rstrip("/"), account_binding=account_binding)
            self.endpoint = endpoint

    def _check_calls(self, calls):
        with self._lock:
            historical = {e["call_id"] for e in self.journal.public if e["type"] == "tool_call"}
            if (historical | self._seen_calls).intersection(c["call_id"] for c in calls):
                raise NativeProtocolError()

    def _admit(self, calls):
        with self._lock:
            if self._closing or self._stopping:
                raise NativeProtocolError()
            self._check_calls(calls)
            for call in calls:
                self._seen_calls.add(call["call_id"])
                self._pending[call["call_id"]] = copy.deepcopy(call)

    def stop_admission(self):
        self._stopping = True

    def confirm_completion(self, segments, emitted):
        """An SDK terminal notification is only a claim about captured source."""
        with self._lock:
            journal = self.journal
            if (self._closing or self._stopping or self.failed or self._calls
                    or not self._captured_response_count
                    or self._captured_response_count != len(journal.sequences)
                    or journal.response is None or journal.turn_id is None):
                raise NativeProtocolError()
            expected = [entry['text'] for entry in response_public(journal.outputs) if entry['type']=='assistant']
            if segments != expected or emitted != ''.join(expected):
                raise NativeProtocolError()
            # Earlier call outcomes were checked before the following model
            # request. A last captured proposal must also have a durable result.
            current = journal.inspect().current_exchange
            for call in journal.pending:
                calls = [public_entry(e) for e in current if e['type']=='tool_call' and e['call_id']==call['call_id']]
                results = [e for e in current if e['type']=='tool_result' and e['call_id']==call['call_id']]
                if (len(calls)!=1 or history_digest(calls[0])!=history_digest({'type':'tool_call',**call})
                        or len(results)!=1):
                    raise NativeProtocolError()
            self._terminal_confirmed = True
            self._stopping = True

    def _invoke(self, request):
        with self._lock:
            if (self._closing or self._stopping or self.failed
                    or history_digest(self._pending.get(request['call_id'])) != history_digest(request)):
                raise NativeProtocolError()
            call = self.client.begin(request['name'],request['arguments'],request['call_id'])
            self._calls.add(call)
        try:
            result = call.wait()
            matches = [e for e in self.journal.inspect().current_exchange
                       if e['type']=='tool_result' and e['call_id']==request['call_id']]
            if len(matches)!=1 or matches[0]['result']!=result:
                raise NativeHistoryUnavailable()
            return {'result':wire.result_text(matches[0])}
        finally:
            with self._lock:self._calls.discard(call)

    def invoke(self, params):
        try:
            return self._invoke_params(params)
        except Exception:
            self.failed = True
            raise

    def _invoke_params(self, params):
        required = {"threadId", "turnId", "callId", "tool", "arguments"}
        if (not isinstance(params, dict) or not required <= set(params)
                or set(params)-required-{"namespace", "supportedResultFormat"}
                or params.get("namespace") is not None
                or params["threadId"] != self.journal.thread_id or params["turnId"] != self.journal.turn_id):
            raise NativeProtocolError()
        answer = self._invoke({"call_id": params["callId"], "name": params["tool"], "arguments": params["arguments"]})
        results = [e for e in self.journal.inspect().current_exchange
                   if e["type"] == "tool_result" and e["call_id"] == params["callId"]]
        if len(results) != 1:
            raise NativeHistoryUnavailable()
        return {"contentItems": [{"type": "inputText", "text": answer["result"]}],
                "success": results[0]["outcome"] == "completed"}

    def _send(self, connection, data, deadline):
        remaining = memoryview(data)
        while remaining:
            if time.monotonic() >= deadline:
                raise TimeoutError("Native request write timed out")
            readable, writable = [], []
            with self._lock:
                if self._closing or self._stopping or connection.sock is None:
                    raise NativeProtocolError()
                sock = connection.sock
                try:
                    sent = sock.send(remaining)
                    if not sent:
                        raise NativeProtocolError()
                    remaining = remaining[sent:]
                    continue
                except ssl.SSLWantReadError:
                    readable = [sock]
                except (BlockingIOError, ssl.SSLWantWriteError):
                    writable = [sock]
            select.select(readable, writable, [], min(.05, max(0, deadline-time.monotonic())))

    def _stopped_prefix(self, raw, fragment_id, encoding):
        # Only a supported transport termination can enter this branch. Parser,
        # capture, invocation and non-200 failures never become partial success.
        stop = self.journal.stop_reference()
        if encoding not in ("identity", "gzip"):
            raise NativeProtocolError()
        codex_partial.decode_prefix(raw, model=self.journal.model)
        with self._lock:
            if (self.failed or self._partial_pending is not None
                    or self.journal.admitted_generations != self._captured_response_count + 1):
                raise NativeProtocolError()
            self._stopping = True
            self._partial_pending = {"raw": raw, "fragment_id": fragment_id, "stop": stop}

    def _forward(self, handler, raw):
        endpoint = self.endpoint
        cls = http.client.HTTPSConnection if endpoint.scheme == "https" else http.client.HTTPConnection
        conn = cls(endpoint.hostname, endpoint.port, timeout=5); conn.auto_open = 0
        with self._lock:
            if self._closing or self._stopping:
                raise NativeProtocolError()
            self._connections.add(conn)
        # Neither native auth nor private gateway authorization is persisted.
        headers = {k:v for k,v in handler.headers.items() if k.lower() not in
            ("host", "content-length", "content-encoding", "connection", MODEL_HEADER)}
        response = response_socket = None
        try:
            self._connect(conn)
            with self._lock:
                if self._closing or self._stopping or conn.sock is None:
                    raise NativeProtocolError()
                conn.sock.setblocking(False)
            deadline = time.monotonic()+WRITE_TIMEOUT_SECONDS
            conn.send = lambda data:self._send(conn, data, deadline)
            conn.request("POST", endpoint.path.rstrip("/")+"/responses", body=raw, headers=headers)
            self.forwarded_requests += 1
            with self._lock:
                if self._closing or conn.sock is None:
                    raise NativeProtocolError()
                conn.sock.settimeout(60)
            response = conn.getresponse()
            response_socket = socket.socket(fileno=os.dup(response.fileno()))
            with self._lock:
                if self._closing:
                    raise NativeProtocolError()
                self._streams.add(response_socket)
            if 300 <= response.status < 400:
                raise NativeProtocolError()
            if response.status != 200:
                payload = response.read()
                handler.send_response(response.status)
                for key,value in response.getheaders():
                    if key.lower() not in ('content-length','connection','transfer-encoding'):
                        handler.send_header(key,value)
                handler.send_header("Content-Length", str(len(payload)))
                handler.end_headers(); handler.response_started = True
                handler.wfile.write(payload); self.failed = True
                return
            if "text/event-stream" not in response.getheader("Content-Type", ""):
                raise NativeProtocolError()
            encoding = response.getheader("Content-Encoding", "identity")
            if encoding not in ("gzip", "identity"):
                raise NativeProtocolError()
            decompressor = zlib.decompressobj(16+zlib.MAX_WBITS) if encoding == "gzip" else None
            stream = CodexResponseStream(self.names, self.journal.model, self.journal.capture, self._admit, self._check_calls)
            handler.send_response(200)
            for key,value in response.getheaders():
                if key.lower() not in ('content-length','content-encoding','connection','transfer-encoding'):
                    handler.send_header(key,value)
            handler.end_headers(); handler.response_started = True
            fragment = self._fragments / self.journal.generation["fragment_id"]
            completed_frames = []
            observed = bytearray()
            interrupted = False
            with os.fdopen(os.open(fragment, os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600), "wb") as saved:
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
                        saved.write(chunk); saved.flush()
                        observed.extend(chunk)
                        frames = stream.feed(chunk) if not stream.finished else []
                        if stream.finished and decompressor is not None:
                            completed_frames.extend(frames)
                            frames = []
                        complete = stream.finished and (decompressor is None or decompressor.eof)
                        if complete:
                            stream.finish()
                            os.fsync(saved.fileno())
                            with self._lock:
                                self._captured_response_count += 1
                        try:
                            for frame in frames:
                                handler.wfile.write(frame); handler.wfile.flush()
                            if complete:
                                for frame in completed_frames:
                                    handler.wfile.write(frame); handler.wfile.flush()
                        except OSError:
                            if stream.finished:
                                raise  # Completed source is not a partial observation.
                            self._stopped_prefix(bytes(observed), fragment.name, encoding)
                            interrupted = True
                            break
                        if complete:
                            break
                    if not interrupted and decompressor is not None and not decompressor.eof:
                        raise NativeProtocolError()
                finally:
                    saved.flush()
                    os.fsync(saved.fileno())
            if interrupted:
                return
            stream.finish()
        finally:
            if response is not None:
                response.close()
            if response_socket is not None:
                response_socket.close()
            conn.close()
            with self._lock:
                self._connections.discard(conn); self._streams.discard(response_socket)

    def close(self):
        with self._lock:
            if self._closing:
                return
            self._closing = True
            self._closed_event.set()
            calls = list(self._calls)
            streams = [*self._streams, *self._clients]
            connections = list(self._connections)
        for call in calls:
            try:
                call.cancel()
            except invocation_channel.ChannelError:
                self.failed = True
        for sock in streams:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        for connection in connections:
            try:
                if connection.sock is not None:
                    connection.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            connection.close()
        self._server.shutdown(); self._server.server_close(); self._thread.join(timeout=1)
        deadline = time.monotonic()+DRAIN_SECONDS
        with self._lock:
            handlers = tuple(self._handlers)
        for handler in handlers:
            handler.join(timeout=max(0, deadline-time.monotonic()))
        while self._calls and time.monotonic() < deadline:
            time.sleep(0.01)
        drained = not self._calls and not self._handlers and not self._thread.is_alive()
        if not drained:
            self.failed = True
        try:
            if drained and not self.failed and self._partial_pending is not None:
                self.journal.capture_partial(**self._partial_pending)
            self.journal.finish(complete=drained and not self.failed and self._captured_response_count > 0)
        except Exception:
            self.failed = True
            raise
        finally:
            shutil.rmtree(self._root)
        if not drained:
            raise RuntimeError("Native invocation drain unavailable")
        if self._terminal_confirmed and self.failed:
            raise NativeProtocolError()
