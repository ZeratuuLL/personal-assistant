"""Official Google OAuth with bounded transport and a local consent listener."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
import logging
import secrets
import socket
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlsplit
import webbrowser

from google.auth.transport import Request, Response
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
import httpx
import requests
from requests.adapters import BaseAdapter

from .credentials import refresh_material, reject_ambient
from .errors import GoogleError
from .transport import (
    Deadline, MAX_OAUTH_RESPONSE, REQUESTED_SCOPES, _InvalidResponse,
    _client, _http_error, _parse_json, _read, _valid_secret, validate_grants,
)

TOKEN_URI = "https://oauth2.googleapis.com/token"
TOKENINFO_URI = "https://oauth2.googleapis.com/tokeninfo"
AUTH_URI = "https://accounts.google.com/o/oauth2/auth"
CALLBACK_PATH = "/oauth2/callback"
CONSENT_SECONDS = 10 * 60
LOGIN_TIMEOUT_MESSAGE = (
    "Human login is still needed. This attempt timed out after 10 minutes. "
    "Make sure the person is available to sign in before calling this tool again."
)
MAX_HEADERS = 16384


@contextmanager
def _quiet_auth():
    # SDK debug logs may contain the token body. Never forward those records,
    # even when a host application configured verbose logging before this call.
    prefixes = ("google.auth", "google.oauth2", "google_auth_oauthlib", "oauthlib", "requests_oauthlib", "httpx", "httpcore", "urllib3")
    entries = [(logger, logger.disabled) for name, logger in logging.Logger.manager.loggerDict.items()
               if isinstance(logger, logging.Logger) and name.startswith(prefixes)]
    try:
        for logger, _ in entries:
            logger.disabled = True
        yield
    finally:
        for logger, disabled in entries:
            logger.disabled = disabled


@dataclass(frozen=True)
class AccessGrant:
    access_token: str = field(repr=False)
    scopes: frozenset[str]
    material: dict = field(repr=False)


class _AuthResponse(Response):
    def __init__(self, status, headers, data):
        self._status, self._headers, self._data = status, headers, data

    @property
    def status(self):
        return self._status

    @property
    def headers(self):
        return self._headers

    @property
    def data(self):
        return self._data


class BoundedAuthRequest(Request):
    """One token exchange only, including attempts made inside Google auth."""
    def __init__(self, deadline: Deadline, transport=None):
        self.deadline = deadline
        self.http = _client(deadline, transport)
        self.token_requests = 0
        self.token_payload = None

    def close(self):
        self.http.close()

    def __call__(self, url, method="GET", body=None, headers=None, timeout=None, **kwargs):
        if url not in {TOKEN_URI, TOKENINFO_URI} or method != "POST":
            raise GoogleError("INVALID_ENDPOINT", "OAuth only permits the fixed Google token endpoints.")
        body = body.encode() if isinstance(body, str) else body
        if body is not None and (not isinstance(body, bytes) or len(body) > MAX_OAUTH_RESPONSE):
            raise GoogleError("INVALID_REQUEST", "OAuth request exceeds its supported size.")
        if url == TOKENINFO_URI and body not in {None, b""}:
            raise GoogleError("INVALID_REQUEST", "Token verification accepts only an empty form body.")
        if url == TOKEN_URI:
            if self.token_requests:
                raise GoogleError("OAUTH_RETRY_BLOCKED", "Google OAuth requested a second token exchange; retry the explicit operation if needed.")
            self.token_requests += 1
        self.deadline.reserve()
        try:
            with _quiet_auth(), self.http.stream(
                "POST", url, content=body, headers=headers,
                timeout=min(15, self.deadline.remaining()),
            ) as response:
                if response.is_redirect:
                    raise GoogleError("PROVIDER_ERROR", "Google returned an unexpected OAuth redirect; it was not followed.")
                raw = _read(response, self.deadline, MAX_OAUTH_RESPONSE)
                payload = _parse_json(raw)
                if not isinstance(payload, dict):
                    raise _InvalidResponse
                if not response.is_success:
                    if payload.get("error") in {"invalid_grant", "invalid_rapt", "rapt_required"}:
                        raise GoogleError("LOGIN_REQUIRED", "The saved Google login expired, was revoked, or needs reauthorization; run auth login for this profile.")
                    if payload.get("error") == "invalid_client":
                        raise GoogleError("GOOGLE_CLIENT_REQUIRED", "Google rejected the OAuth Desktop client; provide a valid Desktop client JSON and sign in again.")
                    raise _http_error(response.status_code, payload)
                if url == TOKEN_URI:
                    self.token_payload = payload
                return _AuthResponse(response.status_code, dict(response.headers), raw)
        except GoogleError:
            raise
        except (ValueError, UnicodeError, RecursionError, _InvalidResponse, httpx.DecodingError):
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized OAuth data; retry or sign in again.") from None
        except httpx.TransportError:
            raise GoogleError("NETWORK_ERROR", "Could not reach Google's OAuth service; check connectivity and retry without resetting credentials.") from None


class _FlowAdapter(BaseAdapter):
    def __init__(self, request: BoundedAuthRequest):
        self.request = request

    def send(self, request, **kwargs):
        reply = self.request(request.url, method=request.method, body=request.body, headers=request.headers)
        response = requests.Response()
        response.status_code = reply.status
        response.headers.update(reply.headers)
        response._content = reply.data
        response.encoding = "utf-8"
        response.request = request
        response.url = request.url
        return response

    def close(self):
        pass  # OAuthClient owns the bounded request's lifetime.


def launch_browser(url: str) -> None:
    """Best effort only; the printed URL always provides the manual fallback."""
    if sys.platform == "darwin":
        try:
            if subprocess.run(["open", "-a", "Google Chrome", url], stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=5, check=False).returncode == 0:
                return
        except (OSError, subprocess.TimeoutExpired):
            pass
    try:
        webbrowser.open(url, new=1)
    except Exception:
        pass


class ConsentListener:
    """Small exact-path IPv4 listener, with an absolute human-consent window.

    The window is created immediately before the consent prompt is printed and
    is never extended by stray callbacks or by the surrounding operation.
    """
    def __init__(self, *, seconds=CONSENT_SECONDS, clock=time.monotonic):
        if not 0 < seconds <= CONSENT_SECONDS:
            raise ValueError("Consent may only reduce its ten-minute limit.")
        self.clock, self.ends = clock, clock() + seconds
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            self.socket.bind(("127.0.0.1", 0))
            self.socket.listen(16)
        except OSError:
            self.socket.close()
            raise GoogleError("LOGIN_UNAVAILABLE", "Could not start the local Google consent callback; retry auth login.") from None
        self.host = f"127.0.0.1:{self.socket.getsockname()[1]}"
        self.redirect_uri = "http://" + self.host + CALLBACK_PATH

    def close(self):
        self.socket.close()

    @staticmethod
    def _reply(client, status, message):
        body = message.encode("ascii")
        try:
            client.sendall(f"HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {len(body)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n".encode() + body)
        except OSError:
            pass

    def _callback(self, client, state):
        # A single slow local sender can consume at most one second. Neither
        # stray requests nor fragments extend the absolute consent deadline.
        expires = min(self.ends, self.clock() + 1)
        raw = bytearray()
        while b"\r\n\r\n" not in raw:
            remaining = expires - self.clock()
            if remaining <= 0:
                return None
            client.settimeout(remaining)
            try:
                chunk = client.recv(min(2048, MAX_HEADERS + 1 - len(raw)))
            except (OSError, TimeoutError):
                return None
            if not chunk:
                return None
            raw.extend(chunk)
            if len(raw) > MAX_HEADERS:
                self._reply(client, "431 Request Header Fields Too Large", "Invalid callback.")
                return None
        try:
            lines = bytes(raw).split(b"\r\n\r\n", 1)[0].decode("ascii").split("\r\n")
            method, target, protocol = lines[0].split(" ")
            if method != "GET" or protocol not in {"HTTP/1.0", "HTTP/1.1"} or len(target) > 8192 or len(lines) > 65:
                raise ValueError
            headers = {}
            for line in lines[1:]:
                name, value = line.split(":", 1)
                name = name.lower()
                if name in headers or not name or any(c.isspace() for c in name):
                    raise ValueError
                headers[name] = value.strip()
            if headers.get("host") != self.host or headers.get("content-length", "0") != "0" or "transfer-encoding" in headers:
                raise ValueError
            parsed = urlsplit(target)
            if parsed.scheme or parsed.netloc or parsed.path != CALLBACK_PATH or parsed.fragment:
                raise ValueError
            query = parse_qs(parsed.query, keep_blank_values=True, strict_parsing=True, max_num_fields=16)
            if any(len(values) != 1 for values in query.values()):
                raise ValueError
            actual_state = query.get("state", [""])[0]
            if not actual_state or not actual_state.isascii() or not secrets.compare_digest(actual_state, state):
                raise ValueError
            code, denial = query.get("code", [""])[0], query.get("error", [""])[0]
            if bool(code) == bool(denial):
                raise ValueError
            if code:
                _valid_secret(code, "authorization code", 8192)
            if self.clock() >= self.ends:
                return None
        except (ValueError, UnicodeError, GoogleError):
            self._reply(client, "400 Bad Request", "Invalid callback; continue the original Google consent page.")
            return None
        self._reply(client, "200 OK", "Callback received. Return to the terminal while account verification finishes.")
        return (code, bool(denial))

    def wait(self, state: str) -> str:
        try:
            while self.clock() < self.ends:
                self.socket.settimeout(min(0.25, self.ends - self.clock()))
                try:
                    client, _ = self.socket.accept()
                except socket.timeout:
                    continue
                with client:
                    result = self._callback(client, state)
                if result is not None:
                    code, denial = result
                    if denial:
                        raise GoogleError("LOGIN_DENIED", "Google consent was declined; run auth login when ready to grant access.")
                    return code
            raise GoogleError("LOGIN_TIMEOUT", LOGIN_TIMEOUT_MESSAGE)
        except KeyboardInterrupt:
            raise GoogleError("LOGIN_CANCELLED", "Google login was cancelled; run auth login when ready.") from None
        finally:
            self.close()


class OAuthClient:
    def __init__(self, *, deadline=None, transport=None, opener=launch_browser, listener_factory=ConsentListener, flow_factory=InstalledAppFlow.from_client_config):
        self.deadline = deadline or Deadline()
        self.transport = transport
        self.opener, self.listener_factory, self.flow_factory = opener, listener_factory, flow_factory
        self.request = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        if self.request is not None:
            self.request.close()
            self.request = None

    def _begin(self):
        self.close()
        self.request = BoundedAuthRequest(self.deadline, self.transport)
        return self.request

    def _grant(self, credentials: Credentials, client: dict) -> AccessGrant:
        token = _valid_secret(credentials.token, "access token", 16384)
        payload = self.request.token_payload
        if not isinstance(payload, dict):
            raise GoogleError("INVALID_RESPONSE", "Google returned no fresh OAuth token response; retry auth login.")
        token_type = payload.get("token_type", "Bearer")
        if not isinstance(token_type, str) or token_type.casefold() != "bearer":
            raise GoogleError("INVALID_RESPONSE", "Google returned an unsupported OAuth token type; sign in again.")
        raw_scopes = payload.get("scope")
        if raw_scopes is None:
            info = self.request(TOKENINFO_URI, method="POST", headers={
                "Authorization": f"Bearer {token}", "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "Accept": "application/json",
            })
            raw_scopes = _parse_json(info.data).get("scope")
        if not isinstance(raw_scopes, str) or len(raw_scopes) > 65536:
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed OAuth grant information; sign in again.")
        scopes = frozenset(raw_scopes.split())
        validate_grants(set(scopes))
        material = refresh_material({
            **client, "refresh_token": credentials.refresh_token, "rapt_token": credentials.rapt_token, "scopes": sorted(scopes),
        })
        return AccessGrant(token, scopes, material)

    def refresh(self, values: dict) -> AccessGrant:
        reject_ambient()
        material = refresh_material(values)
        # Saved scopes are metadata, never fresh proof; avoid requesting stale
        # scopes and verify the actual token response (or tokeninfo) below.
        credentials = Credentials(None, token_uri=TOKEN_URI, refresh_token=material["refresh_token"],
                                  client_id=material["client_id"], client_secret=material["client_secret"],
                                  rapt_token=material.get("rapt_token"))
        request = self._begin()
        try:
            with _quiet_auth():
                credentials.refresh(request)
                return self._grant(credentials, material)
        except GoogleError:
            raise
        except Exception:
            raise GoogleError("LOGIN_REQUIRED", "Google could not refresh this profile safely; run auth login if retrying does not help.") from None

    def login(self, client_config: dict) -> AccessGrant:
        reject_ambient()
        listener = None
        flow = None
        try:
            installed = client_config.get("installed") if isinstance(client_config, dict) else None
            if not isinstance(installed, dict) or installed.get("auth_uri") != AUTH_URI or installed.get("token_uri") != TOKEN_URI:
                raise GoogleError("GOOGLE_CLIENT_REQUIRED", "Provide a valid Google OAuth Desktop client JSON and retry.")
            with _quiet_auth():
                flow = self.flow_factory(client_config, scopes=REQUESTED_SCOPES, autogenerate_code_verifier=True)
                flow.oauth2session.trust_env = False
                flow.oauth2session.adapters.clear()
                listener = self.listener_factory()
                flow.redirect_uri = listener.redirect_uri
                url, state = flow.authorization_url(prompt="consent", access_type="offline")
            parsed = urlsplit(url)
            if parsed.scheme != "https" or parsed.netloc != "accounts.google.com" or parsed.path != "/o/oauth2/auth":
                raise GoogleError("INVALID_ENDPOINT", "Google consent returned an unexpected authorization endpoint.")
            expires = datetime.fromtimestamp(time.time() + max(0, listener.ends - listener.clock()), timezone.utc).isoformat(timespec="seconds")
            print(f"Open Google consent (expires {expires}):\n{url}", file=sys.stderr, flush=True)
            threading.Thread(target=self.opener, args=(url,), daemon=True).start()
            code = listener.wait(state)
            # Human consent has its own clock. A valid late callback always has
            # the full operation budget for verification and secure promotion.
            self.deadline = Deadline()
            request = self._begin()
            flow.oauth2session.mount("https://", _FlowAdapter(request))
            # No requested-scope fallback: accept the token's actual grant set,
            # then enforce our capability equivalents explicitly in _grant.
            flow.oauth2session.scope = None
            with _quiet_auth():
                flow.fetch_token(code=code, include_client_id=True)
                return self._grant(flow.credentials, installed)
        except GoogleError:
            raise
        except KeyboardInterrupt:
            raise GoogleError("LOGIN_CANCELLED", "Google login was cancelled; run auth login when ready.") from None
        except Exception:
            raise GoogleError("LOGIN_FAILED", "Google consent could not be completed safely; retry auth login and complete the original consent page.") from None
        finally:
            if listener is not None:
                listener.close()
            if flow is not None:
                flow.oauth2session.close()
