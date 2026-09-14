"""Fixed-host, bounded HTTPS transport for Google Workspace and OAuth."""

from __future__ import annotations

from dataclasses import dataclass, field
from importlib.metadata import PackageNotFoundError, version
import ipaddress
import json
import math
import subprocess
import sys
import time
from urllib.parse import urlsplit

import httpx

from .errors import GoogleError


API_ORIGIN = "https://www.googleapis.com"
OAUTH_ORIGIN = "https://oauth2.googleapis.com"
_HOSTS = {"www.googleapis.com", "oauth2.googleapis.com"}
MAX_API_RESPONSE = 8 * 1024 * 1024
MAX_OAUTH_RESPONSE = 128 * 1024
_DNS_PROGRAM = """import json, socket, sys
addresses = list(dict.fromkeys(row[4][0] for row in socket.getaddrinfo(
    sys.argv[1], int(sys.argv[2]), type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)))[:16]
sys.stdout.write(json.dumps(addresses))
"""

GMAIL_SCOPES = {
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://mail.google.com/",
}
CALENDAR_READ_SCOPES = {
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar",
}
CALENDAR_EDIT_SCOPES = {
    "https://www.googleapis.com/auth/calendar.events",
    "https://www.googleapis.com/auth/calendar",
}
REQUESTED_SCOPES = (
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/calendar.events",
)


class _InvalidResponse(Exception):
    pass


class Deadline:
    """One bounded Google operation; there are deliberately no retries."""

    def __init__(self, seconds: float = 120, *, max_requests: int = 1100, clock=time.monotonic):
        if not 0 < seconds <= 120 or not 1 <= max_requests <= 1100:
            raise ValueError("Google deadlines and request counts may only reduce their standard limits.")
        self.clock = clock
        self.ends = clock() + seconds
        self.max_requests = max_requests
        self.requests = 0

    def check(self) -> None:
        if self.clock() >= self.ends:
            raise GoogleError("DEADLINE_EXCEEDED", "The Google operation reached its 120-second deadline; retry it.")

    def remaining(self) -> float:
        self.check()
        return self.ends - self.clock()

    def reserve(self) -> None:
        self.check()
        if self.requests >= self.max_requests:
            raise GoogleError("REQUEST_LIMIT", "The bounded Google request limit was reached; narrow the request or continue with its page token.")
        self.requests += 1


class _DeadlineNetworkStream:
    def __init__(self, stream, deadline: Deadline):
        self.stream, self.deadline = stream, deadline

    def _timeout(self, value):
        return min(15, self.deadline.remaining(), value if value is not None else 15)

    def read(self, max_bytes, timeout=None):
        data = self.stream.read(max_bytes, timeout=self._timeout(timeout))
        self.deadline.check()
        return data

    def write(self, buffer, timeout=None):
        self.stream.write(buffer, timeout=self._timeout(timeout))
        self.deadline.check()

    def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        stream = self.stream.start_tls(ssl_context, server_hostname=server_hostname, timeout=self._timeout(timeout))
        self.deadline.check()
        return _DeadlineNetworkStream(stream, self.deadline)

    def get_extra_info(self, info):
        return self.stream.get_extra_info(info)

    def close(self):
        self.stream.close()


class _DeadlineNetworkBackend:
    def __init__(self, backend, deadline: Deadline):
        self.backend, self.deadline = backend, deadline
        self._dns_cache: dict[str, list[str]] = {}

    def _connect(self, operation, **kwargs):
        kwargs["timeout"] = min(15, self.deadline.remaining(), kwargs.get("timeout") or 15)
        stream = operation(**kwargs)
        try:
            self.deadline.check()
        except GoogleError:
            stream.close()
            raise
        return _DeadlineNetworkStream(stream, self.deadline)

    def _resolve(self, host: str, port: int, timeout: float) -> list[str]:
        try:
            ipaddress.ip_address(host)
            return [host]
        except ValueError:
            pass
        if host not in _HOSTS:
            raise GoogleError("INVALID_ENDPOINT", "The Google client only connects to its fixed API hosts.")
        if host in self._dns_cache:
            return self._dns_cache[host]
        self.deadline.check()
        try:
            process = subprocess.Popen(
                [sys.executable, "-I", "-c", _DNS_PROGRAM, host, str(port)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                close_fds=True,
            )
        except OSError:
            raise httpx.ConnectError("Bounded DNS resolver unavailable.") from None
        try:
            try:
                raw, _ = process.communicate(timeout=min(timeout, self.deadline.remaining()))
            except (subprocess.TimeoutExpired, GoogleError) as failure:
                process.kill()
                process.communicate()
                self.deadline.check()
                if isinstance(failure, GoogleError):
                    raise failure
                raise httpx.ConnectTimeout("DNS deadline exceeded.") from None
            self.deadline.check()
            if process.returncode != 0 or len(raw) > 4096:
                raise ValueError
            addresses = json.loads(raw)
            if (
                not isinstance(addresses, list)
                or not 0 < len(addresses) <= 16
                or any(not isinstance(value, str) for value in addresses)
            ):
                raise ValueError
            addresses = list(dict.fromkeys(str(ipaddress.ip_address(value)) for value in addresses))
        except (ValueError, UnicodeError, TypeError):
            raise httpx.ConnectError("DNS resolver returned no usable address.") from None
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            if process.stdout:
                process.stdout.close()
        self._dns_cache[host] = addresses
        return addresses

    def connect_tcp(self, **kwargs):
        import httpcore

        expires = min(self.deadline.ends, self.deadline.clock() + min(15, kwargs.get("timeout") or 15))
        addresses = self._resolve(kwargs["host"], kwargs["port"], expires - self.deadline.clock())
        for address in addresses:
            self.deadline.check()
            remaining = expires - self.deadline.clock()
            if remaining <= 0:
                raise httpx.ConnectTimeout("Connection deadline exceeded.")
            try:
                return self._connect(self.backend.connect_tcp, **{**kwargs, "host": address, "timeout": remaining})
            except (httpcore.ConnectError, httpcore.ConnectTimeout):
                continue
        self.deadline.check()
        raise httpx.ConnectError("Could not connect to Google.")

    def connect_unix_socket(self, **kwargs):
        return self._connect(self.backend.connect_unix_socket, **kwargs)

    def sleep(self, seconds):
        if seconds >= self.deadline.remaining():
            raise GoogleError("DEADLINE_EXCEEDED", "The Google operation reached its 120-second deadline; retry it.")
        self.backend.sleep(seconds)
        self.deadline.check()


class _DeadlineTransport(httpx.HTTPTransport):
    def __init__(self, deadline: Deadline):
        try:
            compatible = version("httpx") == "0.28.1" and version("httpcore") == "1.0.9"
        except PackageNotFoundError:
            compatible = False
        if not compatible:
            raise GoogleError(
                "DEPENDENCY_INCOMPATIBLE",
                "Google Workspace needs the repository's locked HTTP dependencies; run uv sync --frozen and retry.",
            )
        super().__init__(trust_env=False, retries=0)
        self._pool._network_backend = _DeadlineNetworkBackend(self._pool._network_backend, deadline)


class _DeadlineByteStream(httpx.SyncByteStream):
    def __init__(self, stream, deadline: Deadline):
        self.stream, self.deadline = stream, deadline

    def __iter__(self):
        iterator = iter(self.stream)
        while True:
            self.deadline.check()
            try:
                chunk = next(iterator)
            except StopIteration:
                return
            self.deadline.check()
            yield chunk

    def close(self):
        self.stream.close()


def _valid_secret(value: object, name: str, limit: int = 8192) -> str:
    if not isinstance(value, str) or not value or len(value) > limit or not value.isascii():
        raise GoogleError("LOGIN_REQUIRED", f"The saved OAuth {name} is unavailable; sign in to this profile again.")
    if any(char.isspace() or ord(char) < 33 or ord(char) == 127 for char in value):
        raise GoogleError("LOGIN_REQUIRED", f"The saved OAuth {name} is unavailable; sign in to this profile again.")
    return value


def _parse_json(raw: bytes) -> object:
    def reject_constant(_):
        raise ValueError

    def finite(value: str):
        result = float(value)
        if not math.isfinite(result):
            raise ValueError
        return result

    return json.loads(raw, parse_constant=reject_constant, parse_float=finite)


def _read(response: httpx.Response, deadline: Deadline, limit: int) -> bytes:
    length = response.headers.get("content-length")
    if length is not None and (not length.isdigit() or len(length) > 10 or int(length) > limit):
        raise _InvalidResponse
    response.stream = _DeadlineByteStream(response.stream, deadline)
    chunks: list[bytes] = []
    size = 0
    for chunk in response.iter_bytes():
        size += len(chunk)
        if size > limit:
            raise _InvalidResponse
        chunks.append(chunk)
    deadline.check()
    return b"".join(chunks)


def _reasons(value: object, depth: int = 0) -> set[str]:
    result: set[str] = set()
    if depth > 20:
        return result
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {"reason", "status"} and isinstance(item, str) and len(item) <= 128:
                result.add(item.upper())
            elif key in {"error", "errors", "details"}:
                result.update(_reasons(item, depth + 1))
    elif isinstance(value, list) and len(value) <= 100:
        for item in value:
            result.update(_reasons(item, depth + 1))
    return result


def _http_error(status: int, payload: object) -> GoogleError:
    reasons = _reasons(payload)
    if status == 401:
        return GoogleError(
            "TOKEN_REJECTED",
            "Google rejected this operation's access token; retry once, then run auth check if it persists. Do not reset the profile from this error alone.",
        )
    if reasons & {"ACCESSNOTCONFIGURED", "SERVICE_DISABLED", "API_DISABLED", "SERVICE_DISABLED_FOR_CONSUMER"}:
        return GoogleError("API_DISABLED", "The requested Gmail or Calendar API is disabled for this OAuth project; enable it and retry.")
    if status == 403 and reasons & {"INSUFFICIENTPERMISSIONS", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"}:
        return GoogleError("SCOPE_REQUIRED", "This profile lacks a required Gmail or Calendar grant; run auth login for it.")
    if status == 403:
        return GoogleError("ACCESS_DENIED", "Google denied this operation; check the account's access to the selected resource.")
    if status == 404:
        return GoogleError("NOT_FOUND", "Google could not find the selected message, thread, calendar, or event.")
    if status == 429:
        return GoogleError("RATE_LIMITED", "Google rate-limited this operation; retry later.")
    return GoogleError("PROVIDER_ERROR", "Google could not complete this operation; retry later.")


def validate_grants(scopes: set[str]) -> None:
    if not isinstance(scopes, set) or any(not isinstance(scope, str) for scope in scopes):
        raise GoogleError("INVALID_RESPONSE", "Google returned malformed OAuth grant information; sign in again.")
    missing = []
    if not scopes & GMAIL_SCOPES:
        missing.append("Gmail read")
    if not scopes & CALENDAR_READ_SCOPES:
        missing.append("Calendar read")
    if not scopes & CALENDAR_EDIT_SCOPES:
        missing.append("Calendar event edit")
    if missing:
        raise GoogleError(
            "SCOPE_REQUIRED",
            "This profile lacks required Gmail or Calendar grants; run auth login for it.",
            {"missing": missing},
        )


def _client(deadline: Deadline, transport: httpx.BaseTransport | None) -> httpx.Client:
    return httpx.Client(
        transport=transport if transport is not None else _DeadlineTransport(deadline),
        follow_redirects=False,
        trust_env=False,
    )


class ApiClient:
    def __init__(
        self,
        access_token: str,
        *,
        transport: httpx.BaseTransport | None = None,
        deadline: Deadline | None = None,
    ):
        self._token = _valid_secret(access_token, "access token", 16384)
        self.deadline = deadline or Deadline()
        self._http = _client(self.deadline, transport)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        self._http.close()

    @staticmethod
    def _path(path: str) -> str:
        if not isinstance(path, str) or len(path) > 8192 or not path.startswith(("/gmail/v1/", "/calendar/v3/")):
            raise GoogleError("INVALID_ENDPOINT", "The Google API path is not an allowed Gmail or Calendar endpoint.")
        try:
            parsed = urlsplit(path)
        except ValueError:
            raise GoogleError("INVALID_ENDPOINT", "The Google API path is malformed.") from None
        if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment or "\\" in path or "//" in path or any(char.isspace() or ord(char) < 32 for char in path):
            raise GoogleError("INVALID_ENDPOINT", "The Google API path is malformed.")
        return path

    @staticmethod
    def _params(params: dict | None) -> dict | None:
        if params is None:
            return None
        if not isinstance(params, dict) or len(params) > 100:
            raise GoogleError("INVALID_REQUEST", "Google query parameters must be a bounded dictionary.")
        forbidden = {"access_token", "token", "key", "client_secret"}
        result = {}
        for key, value in params.items():
            if not isinstance(key, str) or not key or len(key) > 128 or key.casefold() in forbidden:
                raise GoogleError("INVALID_REQUEST", "Google query parameters contain a disallowed name.")
            values = value if isinstance(value, (list, tuple)) else (value,)
            if any(not isinstance(item, (str, int, bool)) or len(str(item)) > 8192 for item in values):
                raise GoogleError("INVALID_REQUEST", "Google query parameters contain an invalid value.")
            result[key] = list(values) if isinstance(value, (list, tuple)) else value
        return result

    @staticmethod
    def _headers(headers: dict | None) -> dict[str, str]:
        if headers is None:
            return {}
        if not isinstance(headers, dict) or len(headers) > 1 or any(not isinstance(name, str) for name in headers):
            raise GoogleError("INVALID_REQUEST", "Only the If-Match conditional header is accepted.")
        if set(name.casefold() for name in headers) - {"if-match"}:
            raise GoogleError("INVALID_REQUEST", "Only the If-Match conditional header is accepted.")
        result = {}
        for name, value in headers.items():
            if not isinstance(name, str) or name.casefold() != "if-match" or not isinstance(value, str) or not value or len(value) > 1024:
                raise GoogleError("INVALID_REQUEST", "If-Match must be a bounded non-empty value.")
            if any(ord(char) < 32 or ord(char) == 127 for char in value):
                raise GoogleError("INVALID_REQUEST", "If-Match contains invalid characters.")
            result["If-Match"] = value
        return result

    def request(self, method, path, *, params=None, json_body=None, headers=None) -> dict | list:
        if method not in {"GET", "PATCH"}:
            raise GoogleError("INVALID_REQUEST", "The typed Google client supports only GET and PATCH.")
        if method == "GET" and json_body is not None:
            raise GoogleError("INVALID_REQUEST", "GET requests cannot include a JSON body.")
        if method == "PATCH" and not isinstance(json_body, dict):
            raise GoogleError("INVALID_REQUEST", "PATCH requests require a JSON object.")
        path = self._path(path)
        params = self._params(params)
        conditional = self._headers(headers)
        if method == "PATCH" and "If-Match" not in conditional:
            raise GoogleError("INVALID_REQUEST", "PATCH requests require the exact event If-Match etag.")
        if method == "GET" and conditional:
            raise GoogleError("INVALID_REQUEST", "If-Match is accepted only for conditional PATCH requests.")
        request_headers = {
            "Authorization": f"Bearer {self._token}",
            "Accept": "application/json",
            **conditional,
        }
        self.deadline.reserve()
        try:
            with self._http.stream(
                method,
                API_ORIGIN + path,
                params=params,
                json=json_body,
                headers=request_headers,
                timeout=min(15, self.deadline.remaining()),
            ) as response:
                if response.is_redirect:
                    raise GoogleError("PROVIDER_ERROR", "Google returned an unexpected redirect; it was not followed.")
                if response.status_code == 412:
                    raise GoogleError("CONFLICT", "The event changed after it was read; fetch it again before editing.")
                if 500 <= response.status_code <= 599 and method == "PATCH":
                    raise GoogleError("WRITE_OUTCOME_UNKNOWN", "Google did not confirm whether the event edit applied; reconcile it with one read before deciding what to do.")
                try:
                    raw = _read(response, self.deadline, MAX_API_RESPONSE)
                except _InvalidResponse:
                    if not response.is_success:
                        raise _http_error(response.status_code, {})
                    raise
                try:
                    payload = _parse_json(raw)
                except (ValueError, UnicodeError, RecursionError):
                    if response.is_success:
                        raise _InvalidResponse
                    payload = {}
                if not response.is_success:
                    raise _http_error(response.status_code, payload)
                if not isinstance(payload, (dict, list)):
                    raise _InvalidResponse
                return payload
        except GoogleError as error:
            if method == "PATCH" and error.code == "DEADLINE_EXCEEDED":
                raise GoogleError("WRITE_OUTCOME_UNKNOWN", "Google did not confirm whether the event edit applied; reconcile it with one read before deciding what to do.") from None
            raise
        except _InvalidResponse:
            if method == "PATCH":
                raise GoogleError("WRITE_OUTCOME_UNKNOWN", "Google did not confirm whether the event edit applied; reconcile it with one read before deciding what to do.") from None
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized data; retry the operation.") from None
        except httpx.DecodingError:
            if method == "PATCH":
                raise GoogleError("WRITE_OUTCOME_UNKNOWN", "Google did not confirm whether the event edit applied; reconcile it with one read before deciding what to do.") from None
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized data; retry the operation.") from None
        except httpx.TransportError:
            if method == "PATCH":
                raise GoogleError("WRITE_OUTCOME_UNKNOWN", "Google did not confirm whether the event edit applied; reconcile it with one read before deciding what to do.") from None
            raise GoogleError("NETWORK_ERROR", "Could not complete the bounded Google HTTPS request; check connectivity and retry.") from None


@dataclass(frozen=True)
class AccessGrant:
    access_token: str = field(repr=False)
    scopes: frozenset[str]


class OAuthClient:
    def __init__(self, *, transport: httpx.BaseTransport | None = None, deadline: Deadline | None = None):
        self.deadline = deadline or Deadline()
        self._http = _client(self.deadline, transport)

    def close(self):
        self._http.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _post(self, path: str, *, data=None, headers=None) -> object:
        if path not in {"/token", "/tokeninfo"}:
            raise GoogleError("INVALID_ENDPOINT", "The OAuth endpoint is not allowed.")
        self.deadline.reserve()
        try:
            with self._http.stream(
                "POST",
                OAUTH_ORIGIN + path,
                data=data,
                content=b"" if data is None else None,
                headers=headers,
                timeout=min(15, self.deadline.remaining()),
            ) as response:
                if response.is_redirect:
                    raise GoogleError("PROVIDER_ERROR", "Google returned an unexpected OAuth redirect; it was not followed.")
                raw = _read(response, self.deadline, MAX_OAUTH_RESPONSE)
                try:
                    payload = _parse_json(raw)
                except (ValueError, UnicodeError, RecursionError):
                    raise GoogleError("INVALID_RESPONSE", "Google returned malformed OAuth data; retry or sign in again.") from None
                if not response.is_success:
                    if path == "/token" and isinstance(payload, dict):
                        if response.status_code == 400 and payload.get("error") == "invalid_grant":
                            raise GoogleError("LOGIN_REQUIRED", "The saved Google login expired or was revoked; run auth login for this profile.")
                        if payload.get("error") == "invalid_client":
                            raise GoogleError("GOOGLE_CLIENT_REQUIRED", "Google rejected the OAuth Desktop client; provide a valid Desktop client JSON and sign in again.")
                    raise _http_error(response.status_code, payload)
                if not isinstance(payload, dict):
                    raise GoogleError("INVALID_RESPONSE", "Google returned malformed OAuth data; retry or sign in again.")
                return payload
        except GoogleError:
            raise
        except _InvalidResponse:
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized OAuth data; retry or sign in again.") from None
        except httpx.DecodingError:
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized OAuth data; retry or sign in again.") from None
        except httpx.TransportError:
            raise GoogleError("NETWORK_ERROR", "Could not reach Google's OAuth service; check connectivity and retry without resetting credentials.") from None

    def refresh(self, credentials: dict[str, str]) -> AccessGrant:
        if not isinstance(credentials, dict):
            raise GoogleError("LOGIN_REQUIRED", "Saved Google OAuth credentials are unavailable; sign in again.")
        client_id = _valid_secret(credentials.get("client_id"), "client ID")
        client_secret = _valid_secret(credentials.get("client_secret"), "client secret")
        refresh_token = _valid_secret(credentials.get("refresh_token"), "refresh token", 16384)
        payload = self._post(
            "/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
            headers={"Accept": "application/json"},
        )
        token = _valid_secret(payload.get("access_token"), "access token", 16384)
        token_type = payload.get("token_type", "Bearer")
        if not isinstance(token_type, str) or token_type.casefold() != "bearer":
            raise GoogleError("INVALID_RESPONSE", "Google returned an unsupported OAuth token type; sign in again.")
        raw_scopes = payload.get("scope")
        if raw_scopes is None:
            info = self._post(
                "/tokeninfo",
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                    "Accept": "application/json",
                },
            )
            raw_scopes = info.get("scope")
        if not isinstance(raw_scopes, str) or len(raw_scopes) > 65536:
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed OAuth grant information; sign in again.")
        scopes = frozenset(scope for scope in raw_scopes.split() if scope)
        validate_grants(set(scopes))
        return AccessGrant(token, scopes)
