"""Authentication tunnel framing, byte preservation and bounded cleanup."""
import socket
import threading
import time
import unittest
from urllib.parse import urlsplit
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.native_auth_proxy import NativeAuthProxy

class NativeAuthProxyTests(unittest.TestCase):
    def setUp(self):
        self.calls=[]
        self.peers=[]
        def connect(address,timeout):
            self.calls.append(address)
            remote,peer=socket.socketpair()
            self.peers.append(peer)
            return remote
        self.proxy=NativeAuthProxy(model_origin="https://api.anthropic.com",connector=connect)
        self.addCleanup(self.proxy.close)
        self.addCleanup(lambda:[s.close() for s in self.peers])

    def connect(self,target,method="CONNECT"):
        address=urlsplit(self.proxy.address)
        client=socket.create_connection((address.hostname,address.port),timeout=2)
        self.addCleanup(client.close)
        client.sendall((method+" "+target+" HTTP/1.1\r\nHost: ignored\r\nProxy-Authorization: synthetic-discarded\r\n\r\n").encode())
        response=b""
        while b"\r\n\r\n" not in response:
            part=client.recv(1)
            if not part:break
            response+=part
        return client,response

    def test_allowed_authorities_preserve_opaque_bytes_both_directions(self):
        for host in ("platform.claude.com","claude.ai"):
            client,response=self.connect(host+":443")
            self.assertTrue(response.startswith(b"HTTP/1.1 200 "))
            peer=self.peers[-1]
            outgoing=b"\x16\x03\x01\x00\x09opaque\x00\xff"
            incoming=b"\x17\x03\x03\x00\x05reply"
            client.sendall(outgoing)
            self.assertEqual(peer.recv(100),outgoing)
            peer.sendall(incoming)
            self.assertEqual(client.recv(100),incoming)
            client.close()
        self.assertEqual(self.calls,[("platform.claude.com",443),("claude.ai",443)])

    def test_arbitrary_model_ip_ports_and_plain_forwarding_never_connect(self):
        for target,method in (("api.anthropic.com:443","CONNECT"),("example.com:443","CONNECT"),
                ("127.0.0.1:443","CONNECT"),("claude.ai:80","CONNECT"),("user@claude.ai:443","CONNECT"),
                ("https://claude.ai/","GET"),("claude.ai:443.attacker","CONNECT")):
            with self.subTest(target=target):
                _,response=self.connect(target,method)
                self.assertTrue(response.startswith(b"HTTP/1.1 403 "))
        self.assertEqual(self.calls,[])

    def test_close_interrupts_tunnel_and_is_idempotent(self):
        client,_=self.connect("claude.ai:443")
        before=time.monotonic()
        self.proxy.close();self.proxy.close()
        self.assertLess(time.monotonic()-before,2)
        self.assertEqual(client.recv(1),b"")
        self.assertEqual(self.peers[0].recv(1),b"")

    def test_model_origin_overlap_refuses_and_proxy_env_only_bypasses_owned_listener(self):
        with self.assertRaises(NativeHistoryUnavailable):
            NativeAuthProxy(model_origin="https://claude.ai/model")
        env=self.proxy.environment("http://127.0.0.1:41234")
        for name in ("HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","http_proxy","https_proxy","all_proxy"):
            self.assertEqual(env[name],self.proxy.address)
        self.assertEqual(env["NO_PROXY"],"127.0.0.1:41234")
        self.assertEqual(env["no_proxy"],env["NO_PROXY"])
