"""Offline discovery relay: fake TLS clients and a separate loopback consumer."""
import http.client
import http.server
from pathlib import Path
import shutil
import socket
import ssl
import threading
import time
import unittest
import uuid
from unittest.mock import Mock, patch

from packages.agent.runtimes import codex_gateway as gateway
from packages.agent.runtimes import codex_app_server as controller

ROOT = Path(__file__).resolve().parents[3] / '.dev' / 'codex-discovery-tests'
AUTH = 'synthetic-auth-canary-74f0'
BODY = b'opaque-config-body-canary-39b2\x00\xff'
PATH = '/backend-api/wham/accounts/check'


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.root = ROOT / uuid.uuid4().hex
        self.root.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, self.root)
        self.relay = gateway.CodexDiscovery(self.root)
        self.addCleanup(self.relay.close)
        self.context = ssl.create_default_context(cafile=self.relay.ca_file)
        owner = self
        self.seen, self.status, self.payload, self.extra = [], 200, BODY, []
        self.entered, self.release = threading.Event(), threading.Event()
        self.mode = None

        class Consumer(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                owner.seen.append({'path': self.path, 'host': self.headers['Host'],
                                   'auth_matches': self.headers.get('Authorization') == AUTH,
                                   'hop_absent': self.headers.get('X-Hop') is None})
                owner.entered.set()
                if owner.mode == 'headers_stall':
                    owner.release.wait(3)
                    return
                self.send_response_only(owner.status)
                self.send_header('Content-Length', str(len(owner.payload)))
                self.send_header('X-Response', 'opaque-response-value')
                for key, value in owner.extra:
                    self.send_header(key, value)
                self.end_headers()
                try:
                    if owner.mode == 'trickle':
                        for value in owner.payload:
                            self.wfile.write(bytes([value])); self.wfile.flush()
                            if owner.release.wait(.04):
                                break
                    elif owner.mode == 'body_stall':
                        owner.release.wait(3)
                    else:
                        self.wfile.write(owner.payload)
                except OSError:
                    pass

        self.consumer = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Consumer)
        self.consumer.daemon_threads = True
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(self.relay._root / 'server.pem', self.relay._root / 'server.key')
        self.consumer.socket = tls.wrap_socket(self.consumer.socket, server_side=True)
        self.consumer_thread = threading.Thread(target=self.consumer.serve_forever, daemon=True)
        self.consumer_thread.start()
        self.addCleanup(self.close_consumer)
        self.connection_patch = patch.object(self.relay, '_connection', side_effect=lambda timeout:
            http.client.HTTPSConnection('localhost', self.consumer.server_port, timeout=timeout, context=self.context))
        self.connection_patch.start()
        self.addCleanup(self.connection_patch.stop)

    def close_consumer(self):
        self.release.set()
        self.consumer.shutdown(); self.consumer.server_close(); self.consumer_thread.join(1)

    def get(self, path=PATH, *, method='GET', headers=None, body=None):
        client = http.client.HTTPSConnection('localhost', self.relay._server.server_port,
                                            timeout=3, context=self.context)
        try:
            client.request(method, path, body=body, headers=headers or {})
            response = client.getresponse()
            return response.status, response.read(), response.getheaders()
        finally:
            client.close()

    def raw(self, data):
        with socket.create_connection(('127.0.0.1', self.relay._server.server_port), timeout=2) as tcp:
            with self.context.wrap_socket(tcp, server_hostname='localhost') as client:
                client.sendall(data)
                chunks = []
                while chunk := client.recv(65536):
                    chunks.append(chunk)
                return b''.join(chunks)

    def test_both_paths_preserve_opaque_auth_status_and_bytes_without_files(self):
        for path, status in ((PATH, 200), ('/backend-api/wham/config/bundle', 403)):
            self.status = status
            actual, payload, headers = self.get(path, headers={'Authorization': AUTH, 'Connection': 'X-Hop', 'X-Hop': 'discard'})
            self.assertEqual((actual, payload), (status, BODY))
            self.assertIn(('X-Response', 'opaque-response-value'), headers)
        self.assertEqual(self.seen, [{'path': p, 'host': 'chatgpt.com', 'auth_matches': True, 'hop_absent': True}
                                    for p in (PATH, '/backend-api/wham/config/bundle')])
        self.assertEqual(self.relay.admitted_requests, 2)
        for file in self.root.rglob('*'):
            if file.is_file():
                self.assertNotIn(AUTH.encode(), file.read_bytes())
                self.assertNotIn(BODY, file.read_bytes())
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)

    def test_production_connection_is_fixed_and_not_a_configurable_upstream(self):
        with patch.object(gateway.http.client, 'HTTPSConnection') as factory:
            gateway.CodexDiscovery._connection(self.relay, 3)
        factory.assert_called_once_with('chatgpt.com', 443, timeout=3)

    def test_method_path_query_body_host_and_framing_fail_before_forward(self):
        for method in ('POST', 'PUT', 'DELETE', 'CONNECT', 'HEAD', 'OPTIONS'):
            with self.subTest(method=method):
                self.assertNotEqual(self.get(method=method)[0], 200)
        for path in (PATH+'?x=1', PATH+'/', '/v1/responses', '/backend-api/codex/responses',
                     'https://chatgpt.com'+PATH, PATH+'#fragment', '/backend-api/wham/%61ccounts/check'):
            with self.subTest(path=path):
                self.assertNotEqual(self.get(path)[0], 200)
        self.assertEqual(self.get(body=b'body')[0], 403)
        headers = [f'Host: {self.relay.authority}\r\nHost: other', 'Host: chatgpt.com',
                   f'Host: {self.relay.authority}\r\nContent-Length: 0\r\nContent-Length: 0',
                   f'Host: {self.relay.authority}\r\nContent-Length: 0\r\nTransfer-Encoding: chunked',
                   f'Host: {self.relay.authority}\r\nmalformed header\r\nContent-Length: 4',
                   f'Host: {self.relay.authority}\r\nExpect: 100-continue',
                   f'Host: {self.relay.authority}\r\nUpgrade: websocket']
        for value in headers:
            with self.subTest(header=value):
                response = self.raw(('GET '+PATH+' HTTP/1.1\r\n'+value+'\r\n\r\n').encode())
                self.assertIn(b' 403 ', response.split(b'\r\n', 1)[0])
        self.assertEqual(self.seen, [])
        self.assertEqual(self.relay.admitted_requests, 0)

    def test_cap_four_and_stop_refuse_without_additional_upstream(self):
        for _ in range(4):
            self.assertEqual(self.get()[0], 200)
        self.assertEqual(self.get()[0], 403)
        self.relay.stop_admission()
        self.assertEqual(self.get()[0], 403)
        self.assertEqual(len(self.seen), 4)

    def test_raw_leading_slashes_are_rejected_before_normalized_path_forwarding(self):
        for target in ('//backend-api/wham/accounts/check', '///backend-api/wham/config/bundle'):
            response = self.raw(('GET '+target+' HTTP/1.1\r\nHost: '+self.relay.authority+'\r\n\r\n').encode())
            self.assertIn(b' 403 ', response.split(b'\r\n', 1)[0])
        self.assertEqual(self.seen, [])
        self.assertEqual(self.relay.admitted_requests, 0)

    def test_stop_before_first_request_is_independent_of_traffic_cap(self):
        self.relay.stop_admission()
        self.assertEqual(self.get()[0], 403)
        self.assertEqual(self.relay.admitted_requests, 0)
        self.assertEqual(self.seen, [])

    def test_redirect_oversize_and_ambiguous_response_never_relay_payload(self):
        for kind in ('redirect', 'size', 'lengths', 'mixed'):
            self.status, self.payload, self.extra = 200, BODY, []
            if kind == 'redirect':
                self.status, self.extra = 302, [('Location', 'https://elsewhere.invalid/')]
            elif kind == 'size':
                self.payload = b'x' * (gateway.DISCOVERY_LIMIT+1)
            elif kind == 'lengths':
                self.extra = [('Content-Length', str(len(BODY)))]
            else:
                self.extra = [('Transfer-Encoding', 'chunked')]
            with self.subTest(kind=kind):
                status, payload, _ = self.get()
                self.assertEqual((status, payload), (403, b''))
        self.assertEqual(len(self.seen), 4)

    def test_complete_operation_deadline_covers_headers_and_trickled_body(self):
        for mode in ('headers_stall', 'body_stall', 'trickle'):
            self.mode = mode
            before = len(self.seen)
            started = time.monotonic()
            with patch.object(gateway, 'DISCOVERY_SECONDS', .25):
                try:
                    status, payload, _ = self.get()
                    self.assertNotEqual(status, 200)
                    self.assertEqual(payload, b'')
                except (OSError, http.client.HTTPException):
                    pass
            self.assertLess(time.monotonic()-started, 1.5)
            self.assertEqual(len(self.seen), before+1)

    def test_certificate_requires_scoped_trust_and_dns_localhost(self):
        for context, hostname in ((ssl.create_default_context(), 'localhost'), (self.context, '127.0.0.1')):
            with socket.create_connection(('127.0.0.1', self.relay._server.server_port), timeout=2) as client:
                with self.assertRaises(ssl.SSLCertVerificationError):
                    context.wrap_socket(client, server_hostname=hostname)
        self.assertEqual(self.seen, [])

    def test_tls_handshake_stall_and_close_release_listener_and_private_files(self):
        port, root = self.relay._server.server_port, self.relay._root
        with patch.object(gateway, 'DISCOVERY_SECONDS', .2):
            with socket.create_connection(('127.0.0.1', port), timeout=2) as client:
                self.assertEqual(client.recv(1), b'')
        self.relay.close()
        self.assertFalse(root.exists())
        self.assertFalse(self.relay._thread.is_alive())
        self.assertFalse(self.relay._handlers)
        with self.assertRaises(OSError):
            socket.create_connection(('127.0.0.1', port), timeout=.2)
        self.assertEqual(self.seen, [])

    def test_paused_connector_is_disposed_late_without_http_after_close(self):
        entered, release, disposed = threading.Event(), threading.Event(), threading.Event()
        real = http.client.HTTPSConnection('localhost', self.consumer.server_port, timeout=1, context=self.context)
        original_connect, original_close = real.connect, real.close
        def connect():
            entered.set(); release.wait(2); original_connect()
        def close():
            original_close()
            if release.is_set():
                disposed.set()
        real.connect, real.close = connect, close
        def request():
            try:
                self.get()
            except (OSError, http.client.HTTPException):
                pass
        with patch.object(self.relay, '_connection', return_value=real):
            worker = threading.Thread(target=request); worker.start()
            self.assertTrue(entered.wait(1))
            started = time.monotonic(); self.relay.close()
            self.assertLess(time.monotonic()-started, 1.5)
            release.set(); worker.join(1)
            self.assertTrue(disposed.wait(1))
        self.assertEqual(self.seen, [])
        self.assertFalse(worker.is_alive())

    def test_close_interrupts_actual_response_body_and_drains_owned_sockets(self):
        self.mode = 'body_stall'
        def request():
            try:
                self.get()
            except (OSError, http.client.HTTPException):
                pass
        worker = threading.Thread(target=request); worker.start()
        self.assertTrue(self.entered.wait(1))
        started = time.monotonic(); self.relay.close(); worker.join(1)
        self.assertLess(time.monotonic()-started, 1.5)
        self.assertFalse(worker.is_alive())
        self.assertFalse(self.relay._sockets)
        self.assertFalse(self.relay._handlers)
        self.assertFalse(self.relay._connectors)
        self.assertEqual(len(self.seen), 1)

    def test_certificate_failure_removes_material_before_listener(self):
        with patch.object(gateway.subprocess, 'run', side_effect=OSError), patch.object(gateway.http.server, 'ThreadingHTTPServer') as listener:
            with self.assertRaises(OSError):
                gateway.CodexDiscovery(self.root)
        listener.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.relay._root])

    def test_certificate_failure_closes_controller_transports_before_spawn(self):
        context = Mock(private_dir=self.root)
        with patch.object(controller, 'CodexGateway') as model, \
                patch.object(controller, 'NativeAuthProxy') as auth, \
                patch.object(gateway.subprocess, 'run', side_effect=OSError), \
                patch.object(gateway.subprocess, 'Popen') as spawn:
            with self.assertRaises(OSError):
                controller.CodexAppServer(context, routes=controller.PRODUCTION_ROUTES,
                    model='synthetic-model', effort='high', policy='synthetic policy', context_update='synthetic clock')
        model.return_value.close.assert_called_once_with()
        auth.return_value.close.assert_called_once_with()
        spawn.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.relay._root])


if __name__ == '__main__':
    unittest.main()
