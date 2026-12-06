"""On-demand Notion tools with explicit source/profile selection."""
import argparse
import asyncio
import json
import logging
from pathlib import Path
import sys

import anyio
import httpx
from mcp.shared.exceptions import McpError
from packages.device_state import files
from . import client
from .common import COMMAND_SECONDS, Deadline, MAX_ARGUMENTS, NO_LOGIN_SECONDS, NotionError, parse_json, profile_name, workspace_alias
from .storage import Credentials, Profiles, reject_ambient


def read_arguments(path):
    try:
        raw = sys.stdin.buffer.read(MAX_ARGUMENTS + 1) if path == '-' else files.read_private(Path(path), limit=MAX_ARGUMENTS)
        if len(raw) > MAX_ARGUMENTS:
            raise ValueError
        value = parse_json(raw)
        if not isinstance(value, dict):
            raise ValueError
        return value
    except (OSError, ValueError, TypeError, files.StateError, RecursionError):
        raise NotionError('INVALID_ARGUMENTS', 'Use a JSON object via --arguments-file - (stdin), or a bounded owner-only regular JSON file (0600). No call was made.') from None


# Failures reaching Notion: the network, the transport stream or the MCP session.
NETWORK_ERRORS = (httpx.TransportError, httpx.HTTPStatusError, ConnectionError, McpError,
                  anyio.ClosedResourceError, anyio.BrokenResourceError, anyio.EndOfStream)
INTERNAL_ERROR = 'NOTION_INTERNAL_ERROR'  # the catch-all for anything unclassified


def safe_error(error):
    if isinstance(error, BaseExceptionGroup):
        # Task-group cancellations accompany the real failure; they never decide the code.
        members = [item for item in error.exceptions if not isinstance(item, asyncio.CancelledError)]
        errors = [safe_error(item) for item in members or error.exceptions]
        generic = ('CONNECTION_ERROR', INTERNAL_ERROR)
        return (next((e for e in errors if e.code not in generic), None)
                or next((e for e in errors if e.code == 'CONNECTION_ERROR'), errors[0]))
    if isinstance(error, NotionError):
        return error
    if isinstance(error, files.BusyStateError):
        return NotionError('BUSY', 'Another request is using this Notion profile; retry when it finishes.')
    if isinstance(error, files.StateError):
        return NotionError('STATE_ERROR', 'Notion local state has unsafe permissions, links, ownership or contents; preserve it and repair the device store.')
    if isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        if status == 429:
            return NotionError('RATE_LIMITED', 'Notion rate-limited the request; wait before retrying. No automatic retry was made.')
        if status in {401, 403}:
            return NotionError('ACCESS_DENIED', 'Notion rejected access; check consent and workspace permissions.')
    if isinstance(error, (TimeoutError, httpx.TimeoutException)):
        return NotionError('TIMEOUT', 'Notion did not respond within the request deadline; no automatic retry was made.')
    if isinstance(error, KeyboardInterrupt):
        return NotionError('CANCELLED', 'Notion request was cancelled.')
    if isinstance(error, NETWORK_ERRORS):
        return NotionError('CONNECTION_ERROR', 'Notion request failed. Check network access and profile consent, then retry a read. Details were withheld to protect credentials.')
    return NotionError(INTERNAL_ERROR, 'The Notion tool hit an unexpected internal error; no automatic retry was made. Details were withheld to protect credentials.')


def parser():
    root = argparse.ArgumentParser(prog="./bin/notion", description=__doc__)
    sub = root.add_subparsers(dest='group', required=True)
    selected = []
    for group, commands in [('profile', ['list', 'status']), ('workspace', ['list']), ('auth', ['login', 'check'])]:
        children = sub.add_parser(group).add_subparsers(dest='command', required=True)
        for command in commands:
            p = children.add_parser(command)
            selected.append((p, group != 'profile' or command != 'list'))
            if group == 'auth':
                p.add_argument('--workspace', help='Saved workspace alias; required when a profile has several connections.')
            if command == 'login':
                p.add_argument('--email', required=True)
                p.add_argument('--workspace-id', required=True)
            elif group == 'auth':
                p.add_argument('--no-login', action='store_true', help='Do not open browser consent if credentials need renewal.')
    p = sub.add_parser('tools'); p.add_argument('--tool'); selected.append((p, True))
    p.add_argument('--workspace', help='Saved workspace alias; required when a profile has several connections.')
    p.add_argument('--no-login', action='store_true', help='Do not open browser consent if credentials need renewal.')
    p = sub.add_parser('call'); p.add_argument('tool'); p.add_argument('--intent', choices=['read', 'write'], required=True)
    p.add_argument('--workspace', help='Saved workspace alias; required when a profile has several connections.')
    p.add_argument('--no-login', action='store_true', help='Do not open browser consent if credentials need renewal.')
    p.add_argument('--arguments-file', required=True); selected.append((p, True))
    for p, needs_profile in selected:
        p.add_argument('--source', choices=['notion'], required=True)
        if needs_profile:
            p.add_argument('--profile', required=True)
        p.add_argument('--json', action='store_true')
    return root


def render(value, as_json):
    if as_json:
        print(json.dumps(value, ensure_ascii=False, indent=2))
        return
    workspace = f" | workspace: {value['workspace']}" if value.get('workspace') else ''
    print(f"Notion | profile: {value.get('profile') or '(list)'}{workspace} | {value['status']}")
    if 'error' in value:
        print(f"{value['error']['code']}: {value['error']['message']}")
        return
    if identity := value.get('identity'):
        print(f"{identity['email']} | {identity['workspace_name']} ({identity['workspace_id']})")
    if 'result' in value:
        result = value['result']
        for block in result.get('content', []):
            if block.get('type') == 'text':
                print(block.get('text', ''))
            elif block.get('type') == 'resource_link':
                print(block.get('uri', ''))
        if result.get('structuredContent'):
            print(json.dumps(result['structuredContent'], ensure_ascii=False))
    elif isinstance(value.get('tools'), list):
        for tool in value['tools']:
            print(f"{tool['name']} [{tool['intent']}]: {tool['description']}")
    elif 'tools' in value:
        print(json.dumps(value['tools'], ensure_ascii=False, indent=2))
    elif 'profiles' in value:
        print('\n'.join(value['profiles']) or 'No saved Notion profiles.')
    elif 'workspaces' in value:
        print('Saved workspace connections (local metadata; live access not checked):')
        for entry in value['workspaces']:
            print(f"{entry['alias']}: {entry['name'] or '(name unknown)'} | {entry['id'] or 'ID available after next verified request'}")
        if not value['workspaces']:
            print('No saved workspaces. Run auth login with --workspace ALIAS, --email and --workspace-id.')
    elif 'configured' in value:
        print('Saved profile present; live access not checked.' if value['configured'] else 'No saved profile. Run auth login with the expected email and workspace ID.')
    access = value.get('current_tool_access')
    if access:
        statuses = {name: v.get('status') for name, v in access.items() if isinstance(v, dict)}
        print('Tool access: ' + json.dumps(statuses, ensure_ascii=False))
    if value.get('warning'):
        print(value['warning'])


def main(argv=None):
    logging.disable(logging.CRITICAL)
    args = parser().parse_args(argv)
    profile = getattr(args, 'profile', None)
    workspace = getattr(args, 'workspace', None)
    try:
        reject_ambient()
        if profile is not None:
            profile_name(profile)
        if workspace is not None:
            workspace_alias(workspace)
        arguments = None
        if args.group == 'call':
            arguments = read_arguments(args.arguments_file)
            client.policy(args.tool, args.intent, arguments)
        profiles = Profiles()
        if args.group in {'profile', 'workspace'}:
            output = {'source': 'notion', 'profile': profile, 'status': 'ok'}
            if args.group == 'workspace':
                output['workspaces'] = profiles.workspaces(profile)
            elif args.command == 'list':
                output['profiles'] = profiles.list()
            else:
                output['configured'] = profiles.read(profile) is not None
        else:
            command = args.command if args.group == 'auth' else args.group
            deadline = Deadline(NO_LOGIN_SECONDS if getattr(args, 'no_login', False) else COMMAND_SECONDS)
            with profiles.locked(profile, create=command == 'login'):
                output = asyncio.run(client.execute(profiles, Credentials(), profile, deadline,
                    command=command, expected_email=getattr(args, 'email', None),
                    expected_workspace=getattr(args, 'workspace_id', None), tool_name=getattr(args, 'tool', None),
                    intent=getattr(args, 'intent', None), arguments=arguments,
                    workspace=workspace,
                    auto_login=not getattr(args, 'no_login', False)))
    except BaseException as error:
        if isinstance(error, SystemExit):
            raise
        failure = safe_error(error)
        output = {'source': 'notion', 'profile': profile, 'workspace': workspace, 'status': 'error',
                  'error': {'code': failure.code, 'message': failure.message}}
    render(output, args.json)
    return 0 if output['status'] == 'ok' else 1


if __name__ == '__main__':
    raise SystemExit(main())
