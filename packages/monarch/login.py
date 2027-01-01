"""The one browser sign-in. Everything else renews without a browser."""
import asyncio
import secrets
import sys
from urllib.parse import parse_qs, urlsplit
import webbrowser

from mcp.client.auth import OAuthClientProvider
from mcp.shared.auth import OAuthClientMetadata

from .common import CLIENT_NAME, ENDPOINT, LOGIN_SECONDS, SCOPE, MonarchError, check_url, refused
from .connection import record_from, token_error


class ReadOnlyMetadata(OAuthClientMetadata):
    """The SDK assigns the server's advertised scopes here before registering,
    before authorizing and in its step-up after a 403. Every assignment keeps ours."""
    def __setattr__(self, name, value):
        super().__setattr__(name, SCOPE if name == 'scope' else value)


def metadata(redirect_uri):
    return ReadOnlyMetadata(client_name=CLIENT_NAME, redirect_uris=[redirect_uri], scope=SCOPE,
                            token_endpoint_auth_method='none')


class NoStorage:
    """A sign-in starts from nothing; OAuth below saves its one result."""
    async def get_tokens(self): return None
    async def get_client_info(self): return None
    async def set_client_info(self, info): pass


class OAuth(OAuthClientProvider):
    def __init__(self, connection, callback):
        super().__init__(server_url=ENDPOINT, client_metadata=metadata(callback.uri), storage=NoStorage(),
                         redirect_handler=callback.redirect, callback_handler=callback.receive)
        self.connection, self.saved = connection, None

    async def _handle_token_response(self, response):
        if response.status_code != 200:
            raise token_error(response)
        context = self.context
        resource = (context.get_resource_url()
                    if context.should_include_resource_param(context.protocol_version) else None)
        record = record_from(await response.aread(), client_id=context.client_info.client_id, resource=resource)
        self.connection.save(record)  # Saved before the SDK uses the new key.
        self.saved = record

    def _add_auth_header(self, request):
        if self.saved:
            request.headers['Authorization'] = f"Bearer {self.saved['access_token']}"

    async def async_auth_flow(self, request):
        if self.saved:  # One consent per login: a later refusal never starts another.
            self._add_auth_header(request)
            yield request
            return
        flow = super().async_auth_flow(request)
        try:
            outgoing = await anext(flow)
            while True:
                response = yield outgoing
                if response.status_code == 403:  # The SDK would ask again or repeat the request.
                    raise refused()
                try:
                    outgoing = await flow.asend(response)
                except StopAsyncIteration:
                    return
        finally:
            await flow.aclose()


def callback_result(request_line, expected_state):
    """The (code, state) of Monarch's answer, or None for any other request."""
    method, target, _ = request_line.split(' ', 2)
    parsed = urlsplit(target)
    query = parse_qs(parsed.query)
    state = query.get('state', [''])[0]
    if method != 'GET' or parsed.path != '/callback' or not expected_state or not secrets.compare_digest(state.encode(), expected_state.encode()):
        return None
    if 'error' in query:
        raise MonarchError('CONSENT_DENIED', 'The sign-in was declined at Monarch. Nothing was saved.')
    return (query['code'][0], state) if 'code' in query else None


class Callback:
    """Listens on this Mac only, for the single answer that carries our state."""
    async def __aenter__(self):
        self.state, self.answer = None, asyncio.get_running_loop().create_future()
        self.server = await asyncio.start_server(self.handle, '127.0.0.1', 0, limit=16384)
        self.uri = f'http://127.0.0.1:{self.server.sockets[0].getsockname()[1]}/callback'
        return self

    async def __aexit__(self, *_):
        self.server.close()

    async def redirect(self, url):
        check_url(url)
        self.state = parse_qs(urlsplit(url).query)['state'][0]
        print('Sign in to Monarch Money within ten minutes to allow read-only access. '
              f'If no browser page opened, open this link on this Mac:\n{url}', file=sys.stderr, flush=True)
        webbrowser.open(url)

    async def receive(self):
        try:
            return await asyncio.wait_for(self.answer, LOGIN_SECONDS)
        except TimeoutError:
            raise MonarchError('LOGIN_TIMEOUT', 'Nobody finished the Monarch sign-in within ten minutes. Nothing was saved; run bin/monarch login when ready.') from None

    async def handle(self, reader, writer):
        status, text = '400 Bad Request', 'This is not the expected Monarch answer.'
        try:
            head = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 5)
            result = callback_result(head.decode('ascii').split('\r\n')[0], self.state)
            if result and not self.answer.done():
                self.answer.set_result(result)
                status, text = '200 OK', 'Monarch answered. Return to the assistant to see whether the connection was saved.'
        except MonarchError as error:
            if not self.answer.done():
                self.answer.set_exception(error)
            status, text = '200 OK', 'The sign-in was declined. Nothing was saved.'
        except (ValueError, TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
            pass
        writer.write(f'HTTP/1.1 {status}\r\nContent-Type: text/plain\r\nContent-Length: {len(text)}\r\nConnection: close\r\n\r\n{text}'.encode())
        writer.close()
