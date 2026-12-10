"""Opaque, per-launch CONNECT transport for native-owned authentication.

Only one of the two approved authentication authority sets is reachable. The tunnel
does not terminate TLS, interpret bytes inside it, or retain traffic.
"""
import select
import socket
import socketserver
import threading
from urllib.parse import urlsplit

from ..context import NativeHistoryUnavailable

AUTH_AUTHORITIES = frozenset({"platform.claude.com:443", "claude.ai:443"})


class NativeAuthProxy:
    def __init__(self, *, model_origin, connector=socket.create_connection,
                 authorities=AUTH_AUTHORITIES):
        try:
            self._authorities = frozenset(authorities)
        except TypeError as error:
            raise NativeHistoryUnavailable() from error
        if self._authorities not in (AUTH_AUTHORITIES, frozenset({"auth.openai.com:443"})):
            raise NativeHistoryUnavailable()
        if (urlsplit(model_origin).hostname or "").lower() + ":443" in self._authorities:
            raise NativeHistoryUnavailable()
        self._connector = connector
        self._lock = threading.Lock()
        self._sockets = set()
        self._closed = False
        owner = self

        class Handler(socketserver.BaseRequestHandler):
            def handle(self):
                client = self.request
                client.settimeout(5)
                with owner._lock:
                    if owner._closed:
                        return
                    owner._sockets.add(client)
                remote = None
                established = False
                try:
                    # Consume only CONNECT framing. Header values are discarded
                    # without parsing, logging, persisting or forwarding them.
                    line = bytearray()
                    while len(line) < 8192 and not line.endswith(b"\r\n"):
                        part = client.recv(1)
                        if not part:
                            return
                        line.extend(part)
                    pieces = bytes(line).split()
                    line.clear()
                    if (len(pieces) != 3 or pieces[0] != b"CONNECT"
                            or pieces[2] not in (b"HTTP/1.0", b"HTTP/1.1")):
                        raise ValueError
                    authority = pieces[1].decode("ascii").lower()
                    if authority not in owner._authorities:
                        raise ValueError
                    header_bytes = 0
                    while True:
                        length, ending = 0, bytearray()
                        while length < 8192 and not ending.endswith(b"\r\n"):
                            part = client.recv(1)
                            if not part:
                                return
                            length += 1
                            ending.extend(part)
                            if len(ending) > 2:
                                del ending[:-2]
                        header_bytes += length
                        if header_bytes > 32768 or bytes(ending) != b"\r\n":
                            raise ValueError
                        if length == 2:
                            break
                    host = authority.rsplit(":", 1)[0]
                    remote = owner._connector((host, 443), timeout=5)
                    with owner._lock:
                        if owner._closed:
                            return
                        owner._sockets.add(remote)
                    client.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    established = True
                    client.settimeout(None)
                    remote.settimeout(None)
                    while True:
                        readable, _, _ = select.select([client, remote], [], [], 1)
                        with owner._lock:
                            if owner._closed:
                                return
                        for source in readable:
                            data = source.recv(65536)
                            if not data:
                                return
                            (remote if source is client else client).sendall(data)
                except (OSError, ValueError):
                    try:
                        if established:
                            return
                        client.sendall(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                    except OSError:
                        pass
                finally:
                    with owner._lock:
                        owner._sockets.discard(client)
                        owner._sockets.discard(remote)
                    if remote is not None:
                        remote.close()

        class Server(socketserver.ThreadingTCPServer):
            daemon_threads = False
            allow_reuse_address = False

        self._server = Server(("127.0.0.1", 0), Handler)
        self.address = "http://127.0.0.1:" + str(self._server.server_address[1])
        self._thread = threading.Thread(target=lambda: self._server.serve_forever(poll_interval=0.05), daemon=True)
        self._thread.start()

    def environment(self, model_address):
        # Both cases override inherited proxies; only the owned model listener
        # bypasses this tunnel. No environment value is inspected for credentials.
        hostport = model_address.removeprefix("http://")
        return {**{key: self.address for key in (
            "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")},
            "NO_PROXY": hostport, "no_proxy": hostport}

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            sockets = tuple(self._sockets)
        for sock in sockets:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        self._server.shutdown()
        self._server.server_close()
        self._thread.join()
