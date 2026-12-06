"""Staged steps around one Notion content call: the data-key check before a write, and
awaiting provider background work after it.

Audience: ``client.execute``, which runs both on its verified session, and their tests.

**Data-key check.** Property names in a write (``properties`` of create-pages and of
update-page) are task data chosen by the caller. Before the write is dispatched, they are
compared with the selected resource's current schema, read on the same session:

- a page created in a data source: that data source's properties;
- an existing page: its data source's properties when it is a database page, otherwise
  only ``title``;
- a page created privately, under a page or in a teamspace: only ``title``.

Notion's split names count as their property (``date:Due:start`` is ``Due``,
``place:Office:name`` is ``Office``, ``userDefined:URL`` is ``URL``). A name that is not
in the schema raises ``PROPERTY_NOT_IN_SCHEMA``; a schema that cannot be read raises
``SCHEMA_UNAVAILABLE``. Neither echoes a key, and in both cases nothing was written. The
keys only ever fill the ``properties`` object of the fixed tool and target the request
already selected; they never choose a tool, an operation or a target.

**Awaiting background work.** The fixed requests ask for synchronous results
(``allow_async: false``). Notion may still queue the work and answer with an
``async_task``. ``settle`` then waits on that one task with ``get-async-task`` at the
provider's suggested pace and returns its final result, all inside the same call and the
command deadline. A failed task comes back as a tool error. The waiting is not public: no
operation exposes a task identifier.
"""
import asyncio
import re

from mcp.types import CallToolResult

from .common import NotionError, parse_json

_TITLE_ONLY = frozenset({'title'})
_SPLIT = re.compile(r'(?:date|place):(.+):[a-z_]+')
_DEFAULT_BACKOFF = 2.0
_FINAL = {'succeeded', 'failed'}


def _canonical(name):
    return name[len('notion-'):] if name.startswith('notion-') else name


def _tool(tools, name):
    found = [candidate for candidate in ('notion-' + name, name) if candidate in tools]
    if not found:
        raise NotionError('TOOL_UNAVAILABLE', 'Notion did not advertise a tool this step needs. Run tools for current names.')
    return found[0]


def property_name(key):
    """The schema property a Notion property key refers to."""
    match = _SPLIT.fullmatch(key)
    if match:
        return match.group(1)
    return key[len('userDefined:'):] if key.startswith('userDefined:') else key


def data_keys(tool_name, arguments):
    """(target, keys) of a write's caller-chosen property names, or (None, empty) when none.

    ``target`` is ``('data_source', id)``, ``('page', id)``, or ``None`` for title-only."""
    canonical = _canonical(tool_name)
    if canonical == 'create-pages':
        keys = set()
        for page in arguments.get('pages') or ():
            if isinstance(page, dict) and isinstance(page.get('properties'), dict):
                keys.update(page['properties'])
        parent = arguments.get('parent')
        if isinstance(parent, dict) and parent.get('data_source_id'):
            return ('data_source', parent['data_source_id']), keys
        if isinstance(parent, dict) and parent.get('database_id'):
            return ('database', parent['database_id']), keys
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
        text = await _fetch_text(session, fetch, identifier)
        source = _ancestor_data_source(text)
        if source is None:
            return _TITLE_ONLY
        identifier = source
    elif kind == 'database':
        text = await _fetch_text(session, fetch, identifier)
        sources = sorted(set(re.findall(r'collection://[0-9A-Za-z-]+', text)))
        if len(sources) != 1:
            raise _unavailable()
        identifier = sources[0]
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
    """Property names of a fetched data source: its state's schema, else its SQLite columns."""
    names = set()
    for block in re.findall(r'<data-source-state>(.*?)</data-source-state>', text, re.S):
        try:
            state = parse_json(block.strip())
        except (ValueError, TypeError, RecursionError):
            continue
        if isinstance(state, dict) and isinstance(state.get('schema'), dict):
            names.update(name for name in state['schema'] if isinstance(name, str))
    if names:
        return frozenset(names)
    for block in re.findall(r'<sqlite-table>(.*?)</sqlite-table>', text, re.S):
        columns = re.search(r'\((.*)\)', block, re.S)
        for name in re.findall(r'"([^"]+)"', columns.group(1) if columns else ''):
            if not name.startswith('collection://'):
                names.add(property_name(name))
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


def _task(result):
    """The ``async_task`` a result announces, as a dict with ``task_id``, or None."""
    for payload in _payloads(result):
        task = payload.get('async_task')
        if isinstance(task, dict) and isinstance(task.get('task_id'), str) and task['task_id']:
            return task
    return None


def _status(result):
    for payload in _payloads(result):
        for value in (payload, payload.get('async_task'), payload.get('task')):
            if isinstance(value, dict) and isinstance(value.get('status'), str):
                return value['status']
    return None


def _backoff(task):
    for key, scale in (('suggested_backoff_ms', .001), ('backoff_ms', .001), ('retry_after_ms', .001),
                       ('suggested_backoff_seconds', 1), ('retry_after_seconds', 1)):
        value = task.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return min(max(value * scale, .5), 30)
    return _DEFAULT_BACKOFF


async def settle(session, tools, result, *, sleep=None):
    """Return ``result``, or the final result of the background task it announces."""
    task = _task(result)
    if task is None:
        return result
    get_task = _tool(tools, 'get-async-task')
    sleep = sleep or asyncio.sleep
    while True:
        await sleep(_backoff(task))
        current = await session.call_tool(get_task, {'task_id': task['task_id']})
        status = _status(current)
        if current.isError or status in _FINAL:
            if status == 'failed' and not current.isError:
                return CallToolResult(content=current.content, structuredContent=current.structuredContent, isError=True)
            return current
        # Keep waiting on the same task, at the pace this answer suggests.
        answer = next(_payloads(current), {})
        task = {**(answer.get('async_task') if isinstance(answer.get('async_task'), dict) else answer),
                'task_id': task['task_id']}
