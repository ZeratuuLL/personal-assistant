"""Connect this Mac to Monarch Money, read-only. Prints JSON without credentials."""
import argparse
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime
import json
import logging
from pathlib import Path
import sys
import time

import anyio
import httpx
from mcp import ClientSession
from mcp.client.auth import OAuthFlowError
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import McpError
from mcp.types import Implementation

from packages.device_state import files
from .common import CLIENT_NAME, ENDPOINT, LOGIN_SECONDS, SCOPE, USER_AGENT, MonarchError, check_url, refused, sign_in_again
from .connection import Connection
from .login import Callback, OAuth
from .lookups import LOOKUPS, arguments_for, read_answer, shape

REQUEST_SECONDS = 90
WANTED = ('GetTransactions', 'GetSpendingByCategory', 'GetCashFlow', 'GetRecurring',
          'GetBudget', 'GetMerchants', 'GetCategories', 'GetTags')


async def check_request(request):
    check_url(request.url)
    # Set here because the SDK builds its sign-in requests without the client's headers.
    request.headers['User-Agent'] = USER_AGENT


def http_client(**options):
    """The client for sign-in and MCP requests."""
    return httpx.AsyncClient(timeout=30, follow_redirects=False, trust_env=False,
                             event_hooks={'request': [check_request]}, **options)


@asynccontextmanager
async def session(**credentials):
    async with (http_client(**credentials) as http,
                streamable_http_client(ENDPOINT, http_client=http) as (read, write, _),
                ClientSession(read, write, client_info=Implementation(name=CLIENT_NAME, version='1')) as monarch):
        await monarch.initialize()
        yield monarch


async def login(connection):
    async with Callback() as callback:
        auth = OAuth(connection, callback)
        try:
            async with asyncio.timeout(LOGIN_SECONDS + REQUEST_SECONDS), session(auth=auth):
                pass
        except Exception as error:
            failure = safe_error(error)
            if auth.saved:
                raise MonarchError(failure.code, 'The sign-in was saved, but the first connection with it failed. ' + failure.message) from None
            raise failure from None
    return auth.saved


def signed_in(record):
    return session(headers={'Authorization': f"Bearer {record['access_token']}"})


async def ask(record, tool, arguments):
    """One lookup, asked once."""
    async with asyncio.timeout(REQUEST_SECONDS), signed_in(record) as monarch:
        result = await monarch.call_tool(tool, arguments)
    return read_answer(tool, result)


async def list_tools(record):
    tools, cursor = [], None
    async with asyncio.timeout(REQUEST_SECONDS), signed_in(record) as monarch:
        while True:
            page = await monarch.list_tools(cursor=cursor)
            tools += page.tools
            cursor = page.nextCursor
            if not cursor:
                return tools


def wanted(tools):
    """Name, description and input schema of the eight read tools, and the absent names."""
    found = {tool.name: tool for tool in tools}
    return ([{'name': name, 'description': found[name].description, 'inputSchema': found[name].inputSchema}
             for name in WANTED if name in found], [name for name in WANTED if name not in found])


def safe_error(error):
    """A fixed message for any failure; provider and library text may hold credentials."""
    if isinstance(error, BaseExceptionGroup):
        found = [safe_error(item) for item in error.exceptions if not isinstance(item, asyncio.CancelledError)]
        vague = ('CONNECTION_ERROR', 'INTERNAL_ERROR')
        return min(found or [internal_error()], key=lambda item: vague.index(item.code) + 1 if item.code in vague else 0)
    if isinstance(error, MonarchError):
        return error
    if isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 401:
        return sign_in_again()
    if isinstance(error, OAuthFlowError) or isinstance(error, httpx.HTTPStatusError) and error.response.status_code == 403:
        return refused()
    if isinstance(error, files.StateError):
        return MonarchError('STATE_ERROR', 'The Personal Assistant folder for Monarch has an unsafe owner or type. Repair it and try again.')
    if isinstance(error, (TimeoutError, httpx.TimeoutException)):
        return MonarchError('TIMEOUT', 'Monarch did not answer in time. Try again.')
    if isinstance(error, (httpx.TransportError, httpx.HTTPStatusError, McpError, anyio.ClosedResourceError, anyio.BrokenResourceError)):
        return MonarchError('CONNECTION_ERROR', 'The request to Monarch failed. Try again.')
    if isinstance(error, KeyboardInterrupt):
        return MonarchError('CANCELLED', 'Cancelled.')
    return internal_error()


def internal_error():
    return MonarchError('INTERNAL_ERROR', 'The Monarch tool failed unexpectedly. Details are withheld to protect credentials.')


def describe(record):
    ends = datetime.fromtimestamp(record['expires_at']).astimezone().isoformat(timespec='seconds')
    output = {'status': 'ok', 'connected': True, 'scope': SCOPE, 'key_expires_at': ends,
              'key_expired': record['expires_at'] <= time.time(),
              'renews_itself': bool(record['refresh_token'])}
    if not record['refresh_token']:
        output['message'] = (f'Monarch gave no way to renew this sign-in. It ends at {ends}; '
                             'after that, run bin/monarch login and sign in again.')
    return output


def run(args, connection):
    if args.command == 'login':
        return describe(asyncio.run(login(connection)))
    if args.command == 'status':
        return describe(connection.read())
    if args.command == 'renew':
        return describe(connection.current(renew=True))
    if args.command == 'get':
        fields = json.load(sys.stdin)
        tool, arguments = arguments_for(args.operation, fields)
        return shape(args.operation, fields, asyncio.run(ask(connection.current(), tool, arguments)))
    tools = asyncio.run(list_tools(connection.current()))
    chosen, missing = wanted(tools)
    output = {'status': 'ok', 'tools': [tool.name for tool in tools], 'missing': missing}
    if args.save:
        try:
            args.save.write_text(json.dumps(chosen, indent=2, ensure_ascii=False) + '\n')
        except OSError:
            raise MonarchError('SAVE_FAILED', 'The tool descriptions could not be written to the --save path.') from None
        output['saved'] = [tool['name'] for tool in chosen]
    return output


def main(argv=None, connection=None):
    logging.disable(logging.CRITICAL)  # The SDK logs sign-in failures with provider text.
    parser = argparse.ArgumentParser(prog='bin/monarch', description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('login', help='sign in once in the browser; waits ten minutes')
    commands.add_parser('status', help='show the saved connection without contacting Monarch')
    commands.add_parser('renew', help='renew the key now, without a browser')
    tools = commands.add_parser('tools', help="list Monarch's tool names")
    tools.add_argument('--save', type=Path, metavar='PATH', help='write the eight read tools with their input schemas')
    get = commands.add_parser('get', help='answer one lookup; its fields are a JSON object on standard input')
    get.add_argument('operation', choices=LOOKUPS)
    args = parser.parse_args(argv)
    layout = {'separators': (',', ':')} if args.command == 'get' else {'indent': 2}
    try:
        output, code = run(args, connection or Connection()), 0
    except BaseException as error:
        failure = safe_error(error)
        output, code = {'status': 'error', 'code': failure.code, 'message': failure.message}, 1
        if failure.code == 'NOT_CONNECTED' and args.command != 'get':
            output['connected'] = False
    print(json.dumps(output, ensure_ascii=False, **layout))
    return code


if __name__ == '__main__':
    raise SystemExit(main())
