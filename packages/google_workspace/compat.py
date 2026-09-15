"""Narrow gws migration shim; no public arbitrary API dispatcher."""
import argparse
import json
import math

from . import operations, schema
from .common import invalid
from .errors import GoogleError
from .profiles import validate_profile, validate_source


VERSION = 'Personal Assistant Google tools GWP-5 (official Google Python SDK)'
HELP = '''Usage: ./bin/gws --source google --profile NAME COMMAND
Supported compatibility commands (successful responses retain Google JSON):
  gmail users labels list --params '{"userId":"me"}'
  calendar freebusy query --json '{"timeMin":"...","timeMax":"...","items":[{"id":"primary"}]}'
  calendar events insert --params '{"calendarId":"primary","sendUpdates":"none"}' --json '{...}'
  auth status|check|login [--client-json PATH for login]
Local, account-free commands:
  schema SERVICE.RESOURCE.METHOD|SERVICE.Schema [--resolve-refs]
  --help, --version
Use ./bin/google gmail labels, calendar freebusy, or calendar create for typed commands.
Other gws operations, credential export, and logout are not supported.'''


def _json_object(value, label):
    if value is None:
        return {}
    if len(value.encode('utf-8')) > 128 * 1024:
        invalid(f'{label} exceeds the 128 KiB JSON input limit.')

    def constant(_):
        raise ValueError()

    def unique(pairs):
        result = {}
        for key, item in pairs:
            if key in result:
                raise ValueError()
            result[key] = item
        return result

    try:
        result = json.loads(value, parse_constant=constant, object_pairs_hook=unique)
    except (ValueError, TypeError, RecursionError):
        invalid(f'{label} must be a JSON object with unique keys and finite values.')
    count = 0

    def inspect(item, depth=0):
        nonlocal count
        count += 1
        if depth > 12 or count > 10000:
            invalid(f'{label} exceeds the JSON nesting or item limit.')
        if isinstance(item, float) and not math.isfinite(item):
            invalid(f'{label} requires finite numeric values.')
        if isinstance(item, dict):
            for child in item.values():
                inspect(child, depth + 1)
        elif isinstance(item, list):
            for child in item:
                inspect(child, depth + 1)

    if not isinstance(result, dict):
        invalid(f'{label} must be a JSON object.')
    inspect(result)
    return result


def _only(value, allowed, label):
    if set(value) - set(allowed):
        invalid(f'{label} contains unsupported fields; use the typed command or its documented compatibility fields.')


def _freebusy(params, body):
    _only(params, set(), '--params')
    _only(body, {'timeMin', 'timeMax', 'timeZone', 'items', 'calendarExpansionMax', 'groupExpansionMax'}, '--json')
    items = body.get('items')
    if not isinstance(items, list) or any(not isinstance(x, dict) or set(x) != {'id'} for x in items):
        invalid('Free/busy items must be a list of objects containing only calendar id.')
    for key, maximum in [('calendarExpansionMax', 50), ('groupExpansionMax', 1)]:
        if key in body and (type(body[key]) is not int or not 1 <= body[key] <= maximum):
            invalid(f'{key} must be between 1 and {maximum}. Group expansion is not supported.')
    options = {'calendar': [x['id'] for x in items], 'after': body.get('timeMin'), 'before': body.get('timeMax'), 'timezone': body.get('timeZone'), 'calendar_expansion_max': body.get('calendarExpansionMax', 50)}
    operations.validate_freebusy(options)
    return options


def run(argv, context):
    selection = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    selection.add_argument('--source'); selection.add_argument('--profile')
    selected, rest = selection.parse_known_args(argv)
    context.update(vars(selected))
    if not rest or '--help' in rest or '-h' in rest:
        if rest and rest[0] == 'schema':
            print('Usage: ./bin/gws schema SERVICE.RESOURCE.METHOD|SERVICE.Schema [--resolve-refs]\nInspect any pinned Gmail/Calendar definition locally without authentication.')
        else:
            print(HELP)
        return 0
    if rest == ['--version']:
        print(VERSION)
        return 0
    if rest[0] == 'schema':
        parser = argparse.ArgumentParser(prog='./bin/gws schema', allow_abbrev=False)
        parser.add_argument('name'); parser.add_argument('--resolve-refs', action='store_true')
        options = parser.parse_args(rest[1:])
        print(json.dumps(schema.definition(options.name, resolve_refs=options.resolve_refs), ensure_ascii=False, indent=2))
        return 0
    if rest[0] == 'auth':
        if len(rest) < 2 or rest[1] not in {'status', 'check', 'login'}:
            raise GoogleError('GWS_REPLACED', 'Credential export/logout and other raw auth actions are retired. Use ./bin/google auth status, check, or login with explicit --source google --profile NAME.')
        from .cli import main
        args = ['auth', rest[1], '--source', selected.source or '', '--profile', selected.profile or '', *rest[2:]]
        return main(args)
    commands = {('gmail', 'users', 'labels', 'list'): 'labels', ('calendar', 'freebusy', 'query'): 'freebusy', ('calendar', 'events', 'insert'): 'create'}
    found = next(((words, action) for words, action in commands.items() if tuple(rest[:len(words)]) == words), None)
    if found is None:
        raise GoogleError('GWS_REPLACED', 'This gws operation is retired. Use ./bin/google gmail search/read/thread/labels or calendar calendars/list/get/edit/freebusy/create; run ./bin/google --help.')
    words, action = found
    parser = argparse.ArgumentParser(prog='./bin/gws ' + ' '.join(words), allow_abbrev=False)
    parser.add_argument('--params'); parser.add_argument('--json')
    args = parser.parse_args(rest[len(words):])
    params, body = _json_object(args.params, '--params'), _json_object(args.json, '--json')
    if action == 'labels':
        _only(params, {'userId'}, '--params'); _only(body, set(), '--json')
        if params.get('userId', 'me') != 'me':
            invalid('Compatibility Gmail operations require userId me for the verified profile.')
        callback = lambda session: operations.labels(session, raw=True)
    elif action == 'freebusy':
        options = _freebusy(params, body)
        callback = lambda session: operations.freebusy(session, options, raw=True)
    else:
        _only(params, {'calendarId', 'sendUpdates', 'conferenceDataVersion'}, '--params')
        if 'sendUpdates' not in params:
            invalid('Compatibility insert requires explicit sendUpdates: all, externalOnly, or none.')
        if 'conferenceDataVersion' in params and (type(params['conferenceDataVersion']) is not int or params['conferenceDataVersion'] != 1):
            invalid('conferenceDataVersion must be 1 when supplied.')
        if 'conferenceDataVersion' in params and 'conferenceData' not in body:
            invalid('conferenceDataVersion requires a conferenceData createRequest.')
        body = operations.validate_create_body(params.get('calendarId'), body, params['sendUpdates'])
        options = {'calendar': params['calendarId'], 'send_updates': params['sendUpdates']}
        callback = lambda session: operations.create(session, options, body=body, raw=True)
    validate_source(selected.source)
    validate_profile(selected.profile)
    from .session import with_session
    result = with_session(selected.source, selected.profile, callback)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0
