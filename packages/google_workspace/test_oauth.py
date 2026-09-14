"""Official SDK OAuth tests against synthetic bounded HTTP responses."""
import io
import json
import logging
import os
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
import httpx

from packages.google_workspace.errors import GoogleError
from packages.google_workspace.oauth import BoundedAuthRequest, OAuthClient, TOKEN_URI
from packages.google_workspace.test_infrastructure import material
from packages.google_workspace.transport import Deadline, MAX_OAUTH_RESPONSE, REQUESTED_SCOPES


class OAuthTests(unittest.TestCase):
    def test_real_sdk_refresh_and_tokeninfo_use_body_and_header_once(self):
        seen = []
        def handler(request):
            seen.append(request)
            self.assertEqual(request.url.query, b"")
            if request.url.path == "/token":
                body = parse_qs(request.content.decode())
                self.assertEqual(body["refresh_token"], ["alpha"])
                self.assertEqual(body["client_secret"], ["secret"])
                self.assertNotIn("scope", body)
                return httpx.Response(200, json={"access_token": "fresh-private", "token_type": "Bearer", "expires_in": 3600})
            self.assertEqual(request.url.path, "/tokeninfo")
            self.assertEqual(request.headers["authorization"], "Bearer fresh-private")
            self.assertEqual(request.headers["content-type"], "application/x-www-form-urlencoded;charset=UTF-8")
            self.assertEqual(request.content, b"")
            return httpx.Response(200, json={"scope": " ".join(REQUESTED_SCOPES)})
        with OAuthClient(transport=httpx.MockTransport(handler)) as oauth:
            grant = oauth.refresh(material())
        self.assertEqual(grant.access_token, "fresh-private")
        self.assertEqual(len(seen), 2)
        self.assertNotIn("fresh-private", json.dumps(grant.material))

    def test_actual_fresh_scopes_and_rotation_are_used_not_saved_claims(self):
        response = {"access_token": "fresh", "refresh_token": "rotated", "token_type": "Bearer", "expires_in": 3600,
                    "scope": "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar"}
        seen = []
        def handler(request):
            seen.append(request)
            return httpx.Response(200, json=response)
        with OAuthClient(transport=httpx.MockTransport(handler)) as oauth:
            grant = oauth.refresh(material())
        self.assertEqual(grant.material["refresh_token"], "rotated")
        self.assertEqual(grant.scopes, frozenset(response["scope"].split()))
        self.assertEqual(len(seen), 1)
        response["scope"] = REQUESTED_SCOPES[0]
        with OAuthClient(transport=httpx.MockTransport(handler)) as oauth, self.assertRaises(GoogleError) as caught:
            oauth.refresh(material())
        self.assertEqual(caught.exception.code, "SCOPE_REQUIRED")

    def test_token_endpoint_request_budget_is_one_even_if_sdk_retries(self):
        seen = []
        def handler(request):
            seen.append(request)
            return httpx.Response(200, json={"access_token": "private", "expires_in": 3600})
        def retry(credentials, request):
            request(TOKEN_URI, method="POST", body=b"grant_type=refresh_token")
            request(TOKEN_URI, method="POST", body=b"grant_type=refresh_token")
        with patch.object(Credentials, "refresh", retry), OAuthClient(transport=httpx.MockTransport(handler)) as oauth:
            with self.assertRaises(GoogleError) as caught:
                oauth.refresh(material())
        self.assertEqual(caught.exception.code, "OAUTH_RETRY_BLOCKED")
        self.assertEqual(len(seen), 1)

    def test_invalid_grant_network_redirect_and_oversize_are_safe_single_attempt(self):
        cases = [
            (lambda r: httpx.Response(400, json={"error": "invalid_grant", "error_description": "private-token"}), "LOGIN_REQUIRED"),
            (lambda r: httpx.Response(503, json={"error": "server_error", "error_description": "private-token"}), "PROVIDER_ERROR"),
            (lambda r: httpx.Response(302, headers={"location": "https://evil.example/private-token"}), "PROVIDER_ERROR"),
            (lambda r: httpx.Response(200, headers={"content-length": str(MAX_OAUTH_RESPONSE + 1)}, content=b"{}"), "INVALID_RESPONSE"),
            (lambda r: httpx.Response(200, content=b'{"scope":NaN}'), "INVALID_RESPONSE"),
            (lambda r: (_ for _ in ()).throw(httpx.ConnectError("private-token")), "NETWORK_ERROR"),
        ]
        for handler, code in cases:
            handler = Mock(side_effect=handler)
            with OAuthClient(transport=httpx.MockTransport(handler)) as oauth, self.assertRaises(GoogleError) as caught:
                oauth.refresh(material())
            self.assertEqual(caught.exception.code, code)
            self.assertNotIn("private-token", str(caught.exception))
            handler.assert_called_once()

    def test_real_flow_fetch_token_credentials_pkce_and_fresh_verification_budget(self):
        flows, seen, openings = [], [], []
        class Listener:
            redirect_uri = "http://127.0.0.1:54321/oauth2/callback"
            clock = staticmethod(lambda: 1199.9)
            ends = 1200
            closed = False
            def wait(self, state):
                self.assert_state = state
                self.close()
                return "authorization-private"
            def close(self):
                self.closed = True
        listener = Listener()
        def flow_factory(*args, **kwargs):
            self.assertTrue(kwargs["autogenerate_code_verifier"])
            flow = InstalledAppFlow.from_client_config(*args, **kwargs)
            flows.append(flow)
            return flow
        def handler(request):
            seen.append(request)
            body = parse_qs(request.content.decode())
            self.assertEqual(body["code"], ["authorization-private"])
            self.assertEqual(body["redirect_uri"], [listener.redirect_uri])
            self.assertEqual(body["code_verifier"], [flows[0].code_verifier])
            self.assertTrue(listener.closed)
            self.assertGreater(oauth.deadline.remaining(), 115)
            return httpx.Response(200, json={"access_token": "fresh-private", "refresh_token": "refresh-private", "token_type": "Bearer", "expires_in": 3600,
                                             "scope": "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar"})
        client = {"installed": {"client_id": "client", "client_secret": "client-private", "auth_uri": "https://accounts.google.com/o/oauth2/auth", "token_uri": TOKEN_URI}}
        with patch("sys.stderr", io.StringIO()) as output, OAuthClient(
                deadline=Deadline(.01), transport=httpx.MockTransport(handler), opener=openings.append,
                listener_factory=lambda: listener, flow_factory=flow_factory) as oauth:
            grant = oauth.login(client)
        self.assertEqual(grant.material["refresh_token"], "refresh-private")
        self.assertEqual(len(seen), 1)
        self.assertTrue(listener.closed)
        self.assertIn("expires", output.getvalue())
        query = parse_qs(urlsplit(output.getvalue().strip().splitlines()[-1]).query)
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertEqual(query["state"], [listener.assert_state])
        self.assertEqual(query["access_type"], ["offline"])
        self.assertNotIn("client-private", output.getvalue())
        self.assertNotIn("authorization-private", output.getvalue())
        self.assertNotIn("OAUTHLIB_INSECURE_TRANSPORT", os.environ)
        self.assertFalse(flows[0].oauth2session.trust_env)

    def test_real_flow_denied_grants_close_listener_without_secret(self):
        class Listener:
            redirect_uri = "http://127.0.0.1:54321/oauth2/callback"
            clock = staticmethod(lambda: 0)
            ends = 1200
            closed = False
            def wait(self, state):
                return "code"
            def close(self):
                self.closed = True
        listener = Listener()
        response = {"access_token": "fresh", "refresh_token": "refresh", "token_type": "Bearer", "expires_in": 3600, "scope": REQUESTED_SCOPES[0]}
        client = {"installed": {"client_id": "client", "client_secret": "secret", "auth_uri": "https://accounts.google.com/o/oauth2/auth", "token_uri": TOKEN_URI}}
        with patch("sys.stderr", io.StringIO()), OAuthClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=response)),
                  opener=lambda url: None, listener_factory=lambda: listener) as oauth:
            with self.assertRaises(GoogleError) as caught:
                oauth.login(client)
        self.assertEqual(caught.exception.code, "SCOPE_REQUIRED")
        self.assertTrue(listener.closed)

    def test_auth_logs_never_emit_secret_bodies(self):
        output = io.StringIO()
        handler = logging.StreamHandler(output)
        logger = logging.getLogger("httpx")
        previous = logger.level
        logger.setLevel(logging.DEBUG)
        logger.addHandler(handler)
        try:
            def reply(request):
                logger.error("private-access-secret")
                return httpx.Response(400, json={"error": "invalid_grant", "error_description": "private-access-secret"})
            with OAuthClient(transport=httpx.MockTransport(reply)) as oauth, self.assertRaises(GoogleError):
                oauth.refresh(material())
        finally:
            logger.removeHandler(handler)
            logger.setLevel(previous)
        self.assertEqual(output.getvalue(), "")
        self.assertFalse(logger.disabled)

    def test_adapter_rejects_arbitrary_urls_before_http(self):
        handler = Mock()
        adapter = BoundedAuthRequest(Deadline(), httpx.MockTransport(handler))
        try:
            for url in ("https://evil.example/token", TOKEN_URI + "?access_token=private", "http://oauth2.googleapis.com/token"):
                with self.assertRaises(GoogleError):
                    adapter(url, method="POST")
        finally:
            adapter.close()
        handler.assert_not_called()


if __name__ == "__main__":
    unittest.main()
