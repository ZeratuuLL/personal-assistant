"""Fixed-host, bounded HTTPS transport for Google Workspace and OAuth."""

from __future__ import annotations

from importlib.metadata import PackageNotFoundError, version
import ipaddress
import json
import math
import subprocess
import sys
import time
from urllib.parse import parse_qsl, urlsplit

import httpx
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import HttpRequest

from .errors import GoogleError


API_ORIGIN = "https://www.googleapis.com"
GMAIL_ORIGIN = "https://gmail.googleapis.com"
OAUTH_ORIGIN = "https://oauth2.googleapis.com"
_HOSTS = {"gmail.googleapis.com", "www.googleapis.com", "oauth2.googleapis.com"}
MAX_API_RESPONSE = 8 * 1024 * 1024
MAX_OAUTH_RESPONSE = 128 * 1024
MAX_API_REQUEST = 256 * 1024
MAX_API_URL = 64 * 1024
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
        token: str,
        *,
        transport: httpx.BaseTransport | None = None,
        deadline: Deadline | None = None,
    ):
        self.deadline = deadline or Deadline()
        credentials = Credentials(token=_valid_secret(token, "access token", 16384))
        self._adapter = _SdkHttp(credentials, self.deadline, _client(self.deadline, transport))
        try:
            self.gmail = build(
                "gmail", "v1", http=self._adapter, cache_discovery=False,
                static_discovery=True, num_retries=0,
            )
            self.calendar = build(
                "calendar", "v3", http=self._adapter, cache_discovery=False,
                static_discovery=True, num_retries=0,
            )
        except Exception:
            self._adapter.close()
            raise GoogleError(
                "DEPENDENCY_INCOMPATIBLE",
                "Google Workspace needs the repository's locked Google SDK dependencies; run uv sync --frozen and retry.",
            ) from None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        self._adapter.close()

    def read(self, request: HttpRequest) -> dict:
        return self._execute(request, write=False, operation=None)

    def write(self, request: HttpRequest, *, operation: str = "calendar.events.patch") -> dict:
        if operation not in _WRITE_METHODS:
            raise GoogleError("INVALID_REQUEST", "The Google SDK executor does not allow that write operation.")
        return self._execute(request, write=True, operation=operation)

    def _execute(self, request: HttpRequest, *, write: bool, operation: str | None) -> dict:
        if not isinstance(request, HttpRequest) or request.resumable is not None:
            raise GoogleError("INVALID_REQUEST", "The Google SDK executor requires a bounded generated API request.")
        method_id = request.methodId
        allowed = _WRITE_METHODS if write else _READ_METHODS
        if method_id not in allowed or (operation is not None and method_id != operation):
            raise GoogleError("INVALID_REQUEST", "The Google SDK request is not allowed for this operation.")
        self._adapter.begin(method_id, write)
        try:
            result = request.execute(http=self._adapter, num_retries=0)
        except HttpError as failure:
            status = getattr(failure.resp, "status", 0)
            if status == 412 and write:
                raise GoogleError("CONFLICT", "The event changed after it was read; fetch it again before editing.") from None
            if write and 500 <= status <= 599:
                raise _write_unknown(method_id) from None
            try:
                payload = _parse_json(failure.content)
            except (ValueError, UnicodeError, RecursionError, TypeError):
                payload = {}
            raise _http_error(status, payload) from None
        except GoogleError:
            raise
        except (ValueError, UnicodeError, RecursionError, TypeError, AttributeError, KeyError):
            if write:
                raise _write_unknown(method_id) from None
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized data; retry the operation.") from None
        finally:
            self._adapter.end()
        if not isinstance(result, dict):
            if write:
                raise _write_unknown(method_id)
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized data; retry the operation.")
        return result


_READ_METHODS = {
    "gmail.users.getProfile",
    "gmail.users.labels.list",
    "gmail.users.messages.list",
    "gmail.users.messages.get",
    "gmail.users.threads.get",
    "calendar.calendarList.list",
    "calendar.calendarList.get",
    "calendar.events.list",
    "calendar.events.get",
    "calendar.freebusy.query",
}
_WRITE_METHODS = {"calendar.events.patch", "calendar.events.insert"}
_METHOD_HOSTS = {
    **{name: "gmail.googleapis.com" for name in _READ_METHODS if name.startswith("gmail.")},
    **{name: "www.googleapis.com" for name in _READ_METHODS | _WRITE_METHODS if name.startswith("calendar.")},
}
_FORBIDDEN_QUERY = {"access_token", "token", "key", "client_secret"}


def _write_unknown(operation: str) -> GoogleError:
    noun = "event creation" if operation == "calendar.events.insert" else "event edit"
    return GoogleError(
        "WRITE_OUTCOME_UNKNOWN",
        f"Google did not confirm whether the {noun} applied; reconcile it with one read before deciding what to do.",
    )


class _SdkResponse(dict):
    def __init__(self, response: httpx.Response):
        super().__init__(response.headers)
        self.status = response.status_code
        self.reason = response.reason_phrase


class _SdkHttp:
    """Minimal httplib2-compatible adapter used by generated Google resources."""

    def __init__(self, credentials: Credentials, deadline: Deadline, client: httpx.Client):
        self._credentials = credentials
        self._deadline = deadline
        self._client = client
        self._context: tuple[str, bool] | None = None
        self._closed = False

    def begin(self, method_id: str, write: bool) -> None:
        if self._context is not None:
            raise GoogleError("INVALID_REQUEST", "Nested Google SDK requests are not supported.")
        self._context = (method_id, write)

    def end(self) -> None:
        self._context = None

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            self._client.close()

    def request(self, uri, method="GET", body=None, headers=None, **_kwargs):
        if self._closed:
            raise GoogleError("INVALID_REQUEST", "The Google SDK client is closed.")
        if self._context is None:
            raise GoogleError("INVALID_REQUEST", "Google SDK requests must use the bounded executor.")
        method_id, write = self._context
        wire_headers, wire_body = self._validate(uri, method, body, headers, method_id, write)
        # Apply only the frozen access token, and only after all caller-controlled
        # request material has passed validation. These credentials cannot refresh.
        self._credentials.apply(wire_headers)
        self._deadline.reserve()
        dispatched = False
        try:
            timeout = min(15, self._deadline.remaining())
            dispatched = True
            with self._client.stream(
                method, uri, content=wire_body, headers=wire_headers,
                timeout=timeout,
            ) as response:
                if response.is_redirect:
                    raise GoogleError("PROVIDER_ERROR", "Google returned an unexpected redirect; it was not followed.")
                try:
                    content = _read(response, self._deadline, MAX_API_RESPONSE)
                except _InvalidResponse:
                    if write and response.is_success:
                        raise _write_unknown(method_id) from None
                    if response.is_success:
                        raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized data; retry the operation.") from None
                    content = b"{}"
                if response.is_success:
                    try:
                        _parse_json(content)
                    except (ValueError, UnicodeError, RecursionError, TypeError):
                        if write:
                            raise _write_unknown(method_id) from None
                        raise GoogleError(
                            "INVALID_RESPONSE",
                            "Google returned malformed or oversized data; retry the operation.",
                        ) from None
                return _SdkResponse(response), content
        except GoogleError as error:
            if write and dispatched and error.code == "DEADLINE_EXCEEDED":
                raise _write_unknown(method_id) from None
            raise
        except httpx.DecodingError:
            if write and dispatched:
                raise _write_unknown(method_id) from None
            raise GoogleError("INVALID_RESPONSE", "Google returned malformed or oversized data; retry the operation.") from None
        except httpx.TransportError:
            if write and dispatched:
                raise _write_unknown(method_id) from None
            raise GoogleError("NETWORK_ERROR", "Could not complete the bounded Google HTTPS request; check connectivity and retry.") from None

    @staticmethod
    def _validate(uri, method, body, headers, method_id: str, write: bool) -> tuple[dict[str, str], bytes | str | None]:
        if not isinstance(uri, str) or not uri or len(uri) > MAX_API_URL:
            raise GoogleError("INVALID_ENDPOINT", "The Google SDK request URL is malformed or too large.")
        try:
            parsed = urlsplit(uri)
            port = parsed.port
        except ValueError:
            raise GoogleError("INVALID_ENDPOINT", "The Google SDK request URL is malformed.") from None
        expected_host = _METHOD_HOSTS.get(method_id)
        if (parsed.scheme != "https" or parsed.hostname != expected_host or port not in (None, 443)
                or parsed.username or parsed.password or parsed.fragment or "\\" in parsed.path
                or any(char.isspace() or ord(char) < 32 for char in uri)):
            raise GoogleError("INVALID_ENDPOINT", "The Google SDK request is not an allowed fixed Google endpoint.")
        prefix = "/gmail/v1/" if expected_host == "gmail.googleapis.com" else "/calendar/v3/"
        if not parsed.path.startswith(prefix) or "//" in parsed.path:
            raise GoogleError("INVALID_ENDPOINT", "The Google SDK request path is not allowed.")
        try:
            query = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True)
        except ValueError:
            raise GoogleError("INVALID_REQUEST", "The Google SDK query parameters are malformed.") from None
        if len(query) > 200 or any(not key or len(key) > 128 or key.casefold() in _FORBIDDEN_QUERY or len(value) > 16384 for key, value in query):
            raise GoogleError("INVALID_REQUEST", "The Google SDK query parameters are invalid or contain credentials.")
        if not isinstance(method, str) or method not in {"GET", "POST", "PATCH"}:
            raise GoogleError("INVALID_REQUEST", "The generated Google SDK HTTP method is not allowed.")
        if headers is None:
            headers = {}
        if not isinstance(headers, dict) or len(headers) > 40:
            raise GoogleError("INVALID_REQUEST", "The generated Google SDK headers are malformed.")
        clean_headers: dict[str, str] = {}
        for name, value in headers.items():
            if not isinstance(name, str) or not isinstance(value, str) or not name or len(name) > 128 or len(value) > 8192:
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK headers are malformed.")
            if any(ord(char) < 32 or ord(char) == 127 for char in name + value):
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK headers contain invalid characters.")
            if name.casefold() in {"authorization", "proxy-authorization", "x-goog-api-key"}:
                raise GoogleError("INVALID_REQUEST", "Credentials may only be applied by the bounded Google SDK transport.")
            clean_headers[name] = value
        if body is not None and not isinstance(body, (str, bytes)):
            raise GoogleError("INVALID_REQUEST", "The generated Google SDK request body is malformed.")
        if len(body or b"") > MAX_API_REQUEST:
            raise GoogleError("INVALID_REQUEST", "The generated Google SDK request body is too large.")
        override = next((v for k, v in clean_headers.items() if k.casefold() == "x-http-method-override"), None)
        if override is not None:
            if write or method != "POST" or override != "GET" or method_id == "calendar.freebusy.query":
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK method override is not allowed.")
            content_type = next((v for k, v in clean_headers.items() if k.casefold() == "content-type"), "")
            if content_type.casefold() != "application/x-www-form-urlencoded" or not isinstance(body, str):
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK read override is malformed.")
            try:
                form = parse_qsl(body, keep_blank_values=True, strict_parsing=True)
            except ValueError:
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK read override is malformed.") from None
            if len(form) > 200 or any(key.casefold() in _FORBIDDEN_QUERY for key, _ in form):
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK read override contains credentials.")
        elif write or method_id == "calendar.freebusy.query":
            content_type = next((v for k, v in clean_headers.items() if k.casefold() == "content-type"), "")
            if content_type.casefold() != "application/json" or not body:
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK JSON body is malformed.")
            try:
                encoded = body if isinstance(body, bytes) else body.encode("utf-8")
                parsed_body = _parse_json(encoded)
            except (ValueError, UnicodeError, RecursionError):
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK JSON body is malformed.") from None
            if not isinstance(parsed_body, dict):
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK JSON body must be an object.")
        elif body not in (None, "", b""):
            raise GoogleError("INVALID_REQUEST", "Generated Google SDK GET requests cannot include a body.")
        if write:
            expected = "PATCH" if method_id == "calendar.events.patch" else "POST"
            if method != expected or override is not None:
                raise GoogleError("INVALID_REQUEST", "The generated Google SDK write method is invalid.")
            etag = next((v for k, v in clean_headers.items() if k.casefold() == "if-match"), None)
            if method_id == "calendar.events.patch" and (not etag or len(etag) > 1024):
                raise GoogleError("INVALID_REQUEST", "Calendar event edits require the exact If-Match etag.")
            if method_id == "calendar.events.insert" and etag is not None:
                raise GoogleError("INVALID_REQUEST", "Calendar event creation cannot use If-Match.")
        elif method_id == "calendar.freebusy.query":
            if method != "POST" or override is not None:
                raise GoogleError("INVALID_REQUEST", "The generated Calendar free/busy request is malformed.")
        elif override is None and method != "GET":
            raise GoogleError("INVALID_REQUEST", "The generated Google SDK read method is invalid.")
        return clean_headers, body
