"""Codex-only opaque auth transport; no native login or upstream traffic."""
import socket
import threading
import time
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.codex_app_server import CODEX_AUTH_AUTHORITIES
from packages.agent.runtimes.native_auth_proxy import AUTH_AUTHORITIES, NativeAuthProxy
from packages.agent.tests import test_native_auth_proxy as fixture


class CodexAuthProxyTests(unittest.TestCase):
    connect = fixture.NativeAuthProxyTests.connect

    def setUp(self):
        self.calls, self.peers = [], []

        def connector(address, timeout):
            self.calls.append(address)
            remote, peer = socket.socketpair()
            self.peers.append(peer)
            return remote

        self.proxy = NativeAuthProxy(model_origin="https://chatgpt.com/backend-api/codex",
                                     authorities=CODEX_AUTH_AUTHORITIES, connector=connector)
        self.addCleanup(self.proxy.close)
        self.addCleanup(lambda: [peer.close() for peer in self.peers])

    def test_exact_auth_host_relays_opaque_bytes_and_close_releases_port(self):
        client, response = self.connect("auth.openai.com:443")
        self.assertTrue(response.startswith(b"HTTP/1.1 200 "))
        outgoing, incoming = b"\x16\x03\x01dummy-opaque\x00\xff", b"\x17\x03\x03dummy-reply"
        client.sendall(outgoing)
        self.assertEqual(self.peers[0].recv(100), outgoing)
        self.peers[0].sendall(incoming)
        self.assertEqual(client.recv(100), incoming)
        self.assertEqual(self.calls, [("auth.openai.com", 443)])
        address = urlsplit(self.proxy.address)
        self.proxy.close()
        self.assertEqual(client.recv(1), b"")
        self.assertEqual(self.peers[0].recv(1), b"")
        self.assertFalse(self.proxy._thread.is_alive())
        self.assertEqual(self.proxy._sockets, set())
        with socket.socket() as probe:
            self.assertNotEqual(probe.connect_ex((address.hostname, address.port)), 0)

    def test_model_origins_other_native_hosts_and_unapproved_routes_never_connect(self):
        for target in ("chatgpt.com:443", "api.openai.com:443", "claude.ai:443",
                       "platform.claude.com:443", "example.com:443", "auth.openai.com:80",
                       "127.0.0.1:443", "[::1]:443", "auth.openai.com.attacker:443"):
            with self.subTest(target=target):
                _, response = self.connect(target)
                self.assertTrue(response.startswith(b"HTTP/1.1 403 "))
        self.assertEqual(self.calls, [])

    def test_default_claude_proxy_still_refuses_codex_auth(self):
        self.proxy.close()
        self.proxy = NativeAuthProxy(model_origin="https://api.anthropic.com",
                                    connector=lambda *a, **k: self.fail("Unexpected connection"))
        _, response = self.connect("auth.openai.com:443")
        self.assertTrue(response.startswith(b"HTTP/1.1 403 "))
        self.proxy.close()

    def test_constructor_accepts_only_two_fixed_sets_and_rejects_model_overlap(self):
        for authorities in (None, (), {"example.com:443"}, AUTH_AUTHORITIES | CODEX_AUTH_AUTHORITIES,
                            CODEX_AUTH_AUTHORITIES | {"chatgpt.com:443"}, {"auth.openai.com:80"}):
            with self.subTest(authorities=authorities), patch(
                    'socketserver.TCPServer.__init__', side_effect=AssertionError('Listener must not start')
                    ), self.assertRaises(NativeHistoryUnavailable):
                NativeAuthProxy(model_origin="https://api.openai.com", authorities=authorities)
        with self.assertRaises(NativeHistoryUnavailable):
            NativeAuthProxy(model_origin="https://auth.openai.com/model", authorities=CODEX_AUTH_AUTHORITIES)

    def paused_connector(self):
        self.proxy.close()
        started, release, ended = threading.Event(), threading.Event(), threading.Event()
        def connect(address, timeout):
            started.set()
            release.wait(5)
            remote, peer = socket.socketpair()
            self.peers.append(peer)
            ended.set()
            return remote
        self.proxy = NativeAuthProxy(model_origin="https://api.openai.com",
                                     authorities=CODEX_AUTH_AUTHORITIES, connector=connect)
        self.addCleanup(self.proxy.close)
        self.addCleanup(release.set)
        address = urlsplit(self.proxy.address)
        client = socket.create_connection((address.hostname, address.port), timeout=2)
        self.addCleanup(client.close)
        client.sendall(b"CONNECT auth.openai.com:443 HTTP/1.1\r\n\r\nsynthetic-pending-bytes")
        self.assertTrue(started.wait(1))
        return client, release, ended

    def test_close_does_not_join_paused_connector_and_late_socket_carries_zero_bytes(self):
        client, release, ended = self.paused_connector()
        start = time.monotonic()
        self.proxy.close()
        self.assertLess(time.monotonic()-start,1)
        self.assertEqual(client.recv(1),b"")
        self.assertFalse(ended.is_set())  # The resolver was not killed or claimed drained.
        self.assertEqual(len(self.proxy._connectors),1)
        self.assertFalse(self.proxy._thread.is_alive())
        release.set();self.assertTrue(ended.wait(1))
        self.peers[-1].settimeout(1)
        self.assertEqual(self.peers[-1].recv(100),b"")
        deadline=time.monotonic()+1
        while self.proxy._connectors and time.monotonic()<deadline:time.sleep(.01)
        self.assertEqual(self.proxy._connectors,set())

    def test_connection_deadline_rejects_without_close_and_disposes_late_socket(self):
        with patch('packages.agent.runtimes.native_auth_proxy.CONNECT_TIMEOUT_SECONDS',.1):
            client, release, ended = self.paused_connector()
            start=time.monotonic();response=client.recv(4096)
            self.assertLess(time.monotonic()-start,1)
            self.assertTrue(response.startswith(b'HTTP/1.1 403 '))
            self.assertFalse(ended.is_set())
            release.set();self.assertTrue(ended.wait(1))
            self.peers[-1].settimeout(1)
            self.assertEqual(self.peers[-1].recv(100),b'')


if __name__ == "__main__":
    unittest.main()
