"""Official Notion OAuth with an explicit consent and no-replay boundary."""
import asyncio
import secrets
import sys
from urllib.parse import parse_qs, urlsplit
import webbrowser

import httpx
from mcp.client.auth import OAuthClientProvider

from .common import LOGIN_TIMEOUT_MESSAGE, LOGIN_WINDOW, NotionError, login_required, parse_json


def official_url(url):
    parsed = urlsplit(str(url))
    if (parsed.scheme != 'https' or parsed.hostname != 'mcp.notion.com'
            or parsed.port not in (None, 443) or parsed.username or parsed.password or parsed.fragment):
        raise NotionError('AUTH_ENDPOINT', 'Notion returned an unexpected authentication endpoint; no request was sent there.')


async def check_request(request):
    official_url(request.url)


class OAuth(OAuthClientProvider):
    frozen = False

    async def _initialize(self):
        await super()._initialize()
        self.context.token_expiry_time = self.context.storage.expires_at

    async def _refresh_token(self):
        request = await super()._refresh_token()
        request.url = httpx.URL('https://mcp.notion.com/token')
        return request

    async def _handle_refresh_response(self, response):
        if response.status_code == 200:
            if await super()._handle_refresh_response(response):
                return True
            raise NotionError('CREDENTIAL_ERROR', 'Notion returned an invalid refresh response; no consent retry was started.')
        if response.status_code == 400:
            try:
                value = parse_json(await response.aread())
            except (ValueError, TypeError, RecursionError):
                value = None
            if isinstance(value, dict) and value.get('error') == 'invalid_grant':
                raise login_required(self.context.storage.profile)
        if response.status_code == 429:
            raise NotionError('RATE_LIMITED', 'Notion rate-limited credential refresh; wait before retrying.')
        if response.status_code == 403:
            raise NotionError('ACCESS_DENIED', 'Notion denied credential refresh; check workspace permissions.')
        if response.status_code >= 500:
            raise NotionError('CONNECTION_ERROR', 'Notion credential refresh is temporarily unavailable; retry later.')
        raise NotionError('OAUTH_ERROR', 'Notion rejected credential refresh for a reason other than expired consent; check the connection configuration.')

    async def _perform_authorization_code_grant(self):
        if not self.context.storage.login:
            raise login_required(self.context.storage.profile)
        self.context.client_metadata.scope = 'default'
        return await super()._perform_authorization_code_grant()

    async def async_auth_flow(self, request):
        if self.frozen:
            if not self.context.is_token_valid():
                raise login_required(self.context.storage.profile)
            self._add_auth_header(request)
            # Exactly one yield: SDK's 401/403 auth replay is disabled here.
            response = yield request
            if response.status_code == 401:
                raise login_required(self.context.storage.profile)
            if response.status_code == 403:
                raise NotionError('ACCESS_DENIED', 'Notion denied this request. Check permissions; the operation was not replayed.')
            return
        flow = super().async_auth_flow(request)
        try:
            outgoing = await flow.__anext__()
            while True:
                response = yield outgoing
                if outgoing.url.path == '/mcp':
                    if response.status_code == 403:
                        raise NotionError('ACCESS_DENIED', 'Notion denied access; no consent or scope-expansion retry was started.')
                    if response.status_code == 401 and not self.context.storage.login:
                        raise login_required(self.context.storage.profile)
                try:
                    outgoing = await flow.asend(response)
                except StopAsyncIteration:
                    return
        finally:
            await flow.aclose()


def callback_result(method, target, host, expected_host, expected_state):
    parsed = urlsplit(target)
    query = parse_qs(parsed.query, keep_blank_values=True)
    if (method != 'GET' or host != expected_host or parsed.scheme or parsed.netloc
            or parsed.path != '/callback/notion' or parsed.fragment
            or len(query.get('state', [])) != 1 or not expected_state
            or not secrets.compare_digest(query['state'][0], expected_state)):
        return None
    if 'error' in query:
        raise NotionError('CONSENT_DENIED', 'Notion consent was declined; no profile was changed.')
    codes = query.get('code', [])
    return (codes[0], expected_state) if len(codes) == 1 and codes[0] else None


class Callback:
    def __init__(self, profile, workspace=None, deadline=None):
        self.profile, self.server, self.future, self.state = profile, None, None, None
        self.workspace, self.deadline, self.prompted = workspace, deadline, None
        self.started = False
        self.uri = None

    async def bind(self):
        self.future = asyncio.get_running_loop().create_future()
        self.server = await asyncio.start_server(self.handle, '127.0.0.1', 0, limit=8192)
        self.host = f'127.0.0.1:{self.server.sockets[0].getsockname()[1]}'
        self.uri = f'http://{self.host}/callback/notion'
        return self.uri

    async def redirect(self, url):
        official_url(url)
        if not self.server or self.started:
            raise login_required(self.profile)
        state = parse_qs(urlsplit(url).query).get('state', [])
        if len(state) != 1 or not state[0]:
            raise NotionError('OAUTH_ERROR', 'Notion authorization returned no valid state.')
        self.state, self.started = state[0], True
        target = f', workspace {self.workspace}' if self.workspace else ''
        # The command's one window starts at its first prompt; the deadline is
        # extended by it once, so no working limit ends consent early.
        now = asyncio.get_running_loop().time()
        self.prompted = self.deadline.login_window(now) if self.deadline is not None else now
        # A later prompt in the same command only gets what is left of the window.
        when = ('within ten minutes' if self.prompted == now else
                "within what is left of the ten minutes since this attempt's first prompt")
        print(f'Authorize Notion for profile {self.profile}{target} {when}:\n{url}', file=sys.stderr, flush=True)
        # Browser launching is best effort; the printed link always works.
        try:
            webbrowser.open(url)
        except Exception:
            pass

    async def receive(self):
        if not self.future:
            raise login_required(self.profile)
        loop = asyncio.get_running_loop()
        ends = (self.prompted if self.prompted is not None else loop.time()) + LOGIN_WINDOW
        try:
            value = await asyncio.wait_for(self.future, max(ends - loop.time(), 0))
        except asyncio.TimeoutError:
            raise NotionError('LOGIN_TIMEOUT', LOGIN_TIMEOUT_MESSAGE + ' No content operation was performed.') from None
        finally:
            await self.close()
        return value

    async def handle(self, reader, writer):
        status, message = '400 Bad Request', 'Invalid authorization callback.'
        try:
            header = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
            lines = header.decode('ascii').split('\r\n')
            method, target, _ = lines[0].split(' ', 2)
            hosts = [line.split(':', 1)[1].strip() for line in lines[1:] if line.lower().startswith('host:')]
            value = callback_result(method, target, hosts[0] if len(hosts) == 1 else None, self.host, self.state)
            if value and not self.future.done():
                self.future.set_result(value)
                status, message = '200 OK', 'Consent received. Return to the assistant while it verifies your Notion identity.'
        except NotionError as error:
            if not self.future.done():
                self.future.set_exception(error)
            message = 'Consent declined. Return to the assistant.'
        except (ValueError, UnicodeError, asyncio.TimeoutError, asyncio.LimitOverrunError, asyncio.IncompleteReadError):
            pass
        finally:
            try:
                body = message.encode()
                writer.write(f'HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n'.encode() + body)
                await writer.drain()
            except (ConnectionError, OSError):
                pass
            writer.close()

    async def close(self):
        if self.server:
            self.server.close()
            await self.server.wait_closed()
            self.server = None
