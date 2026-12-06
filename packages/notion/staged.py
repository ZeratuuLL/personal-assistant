"""Staged steps around one Notion content call, run by ``client.execute`` on its session.

``check_data_keys``: before a write, caller-chosen property names must be in the target's
current schema (a data-source parent's, an existing database page's data source's, else only
``title``). ``settle``: if Notion still answers a write with an ``async_task``, wait on it
inside the call and return its final result.
"""
import asyncio
import re

from mcp.types import CallToolResult

from .common import NotionError, parse_json

_TITLE_ONLY = frozenset({'title'})
_SPLIT = re.compile(r'(?:date|place):(.+):[a-z_]+')
_BACKOFF = 2.0
_FINAL = {'succeeded', 'failed'}


def _canonical(name):
    return name[len('notion-'):] if name.startswith('notion-') else name


def _tool(tools, name):
    found = [candidate for candidate in ('notion-' + name, name) if candidate in tools]
    if not found:
        raise NotionError('TOOL_UNAVAILABLE', 'Notion did not advertise a tool this step needs. Run tools for current names.')
    return found[0]


def property_name(key):
    """The schema property a Notion property key refers to (``date:Due:start`` is ``Due``)."""
    match = _SPLIT.fullmatch(key)
    if match:
        return match.group(1)
    return key[len('userDefined:'):] if key.startswith('userDefined:') else key


def data_keys(tool_name, arguments):
    """(target, keys): target is ``('data_source', id)``, ``('page', id)`` or ``None`` for title-only."""
    canonical = _canonical(tool_name)
    if canonical == 'create-pages':
        keys = set()
        for page in arguments.get('pages') or ():
            if isinstance(page, dict) and isinstance(page.get('properties'), dict):
                keys.update(page['properties'])
        parent = arguments.get('parent')
        if isinstance(parent, dict) and parent.get('data_source_id'):
            return ('data_source', parent['data_source_id']), keys
        return None, keys
    if canonical == 'update-page' and isinstance(arguments.get('properties'), dict):
        return ('page', arguments['page_id']), set(arguments['properties'])
    return None, set()


async def check_data_keys(session, tools, tool_name, arguments):
    """Raise unless every caller-chosen property name is in the target's current schema."""
    target, keys = data_keys(tool_name, arguments)
    if not keys:
        return
    allowed = _TITLE_ONLY if target is None else await _schema(session, tools, *target)
    if not {property_name(key) for key in keys} <= allowed:
        raise NotionError('PROPERTY_NOT_IN_SCHEMA', 'A property name is not in the target\'s current Notion schema. '
                          'Read the target\'s schema and use its exact names; nothing was changed.')


async def _schema(session, tools, kind, identifier):
    fetch = _tool(tools, 'fetch')
    if kind == 'page':
        source = _ancestor_data_source(await _fetch_text(session, fetch, identifier))
        if source is None:
            return _TITLE_ONLY
        identifier = source
    if not str(identifier).startswith('collection://'):
        identifier = 'collection://' + str(identifier)
    names = schema_names(await _fetch_text(session, fetch, identifier))
    if not names:
        raise _unavailable()
    return names


def _unavailable():
    return NotionError('SCHEMA_UNAVAILABLE', 'The target\'s current Notion schema could not be read, so its property names '
                       'were not checked; nothing was changed.')


async def _fetch_text(session, fetch, identifier):
    result = await session.call_tool(fetch, {'id': identifier})
    if result.isError:
        raise _unavailable()
    return '\n'.join(_texts(result))


def _texts(result):
    for block in result.content or ():
        text = getattr(block, 'text', None)
        if not isinstance(text, str):
            continue
        try:
            value = parse_json(text)
        except (ValueError, TypeError, RecursionError):
            value = None
        yield value['text'] if isinstance(value, dict) and isinstance(value.get('text'), str) else text


def _ancestor_data_source(text):
    match = re.search(r'<ancestor-path>(.*?)</ancestor-path>', text, re.S)
    sources = re.findall(r'collection://[0-9A-Za-z-]+', match.group(1)) if match else []
    return sources[0] if sources else None


def schema_names(text):
    """Property names in a fetched data source's ``<data-source-state>`` schema."""
    names = set()
    for block in re.findall(r'<data-source-state>(.*?)</data-source-state>', text, re.S):
        try:
            state = parse_json(block.strip())
        except (ValueError, TypeError, RecursionError):
            continue
        if isinstance(state, dict) and isinstance(state.get('schema'), dict):
            names.update(name for name in state['schema'] if isinstance(name, str))
    return frozenset(names)


def _payloads(result):
    if isinstance(result.structuredContent, dict):
        yield result.structuredContent
    for block in result.content or ():
        text = getattr(block, 'text', None)
        if isinstance(text, str):
            try:
                value = parse_json(text)
            except (ValueError, TypeError, RecursionError):
                continue
            if isinstance(value, dict):
                yield value


def _task_id(result):
    for payload in _payloads(result):
        task = payload.get('async_task')
        if isinstance(task, dict) and isinstance(task.get('task_id'), str) and task['task_id']:
            return task['task_id']
    return None


def _status(result):
    for payload in _payloads(result):
        for value in (payload, payload.get('async_task'), payload.get('task')):
            if isinstance(value, dict) and isinstance(value.get('status'), str):
                return value['status']
    return None


async def settle(session, tools, result, *, sleep=None):
    """Return ``result``, or the final result of the background task it announces."""
    task_id = _task_id(result)
    if task_id is None:
        return result
    get_task = _tool(tools, 'get-async-task')
    sleep = sleep or asyncio.sleep
    while True:
        await sleep(_BACKOFF)
        current = await session.call_tool(get_task, {'task_id': task_id})
        status = _status(current)
        if current.isError or status in _FINAL:
            if status == 'failed' and not current.isError:
                return CallToolResult(content=current.content, structuredContent=current.structuredContent, isError=True)
            return current
