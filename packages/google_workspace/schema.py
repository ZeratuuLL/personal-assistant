"""Auth-free schema inspection from the pinned SDK's bundled discovery files."""
from copy import deepcopy
import json
import re

from .common import invalid
from .errors import GoogleError


def definition(name, *, resolve_refs=False):
    if not isinstance(name, str) or not re.fullmatch(r'(?:gmail|calendar)(?:\.[A-Za-z][A-Za-z0-9]*){1,8}', name):
        invalid('Use a Gmail/Calendar method or schema name, e.g. calendar.events.insert or calendar.EventDateTime.')
    from googleapiclient.discovery_cache import get_static_doc
    service, *parts = name.split('.')
    document = json.loads(get_static_doc(service, {'gmail': 'v1', 'calendar': 'v3'}[service]))
    if len(parts) == 1 and parts[0] in document.get('schemas', {}):
        value = document['schemas'][parts[0]]
    else:
        value = document
        for part in parts[:-1]:
            value = value.get('resources', {}).get(part, {})
        value = value.get('methods', {}).get(parts[-1])
        if value is None:
            invalid('No matching definition exists in the pinned Gmail/Calendar discovery; check the complete method or schema name.')
    if resolve_refs:
        value = _resolve(value, document.get('schemas', {}))
    value = deepcopy(value)
    if len(json.dumps(value).encode()) > 2 * 1024 * 1024:
        raise GoogleError('SCHEMA_LIMIT', 'The resolved schema is too large; inspect it without --resolve-refs and follow individual references.')
    return value


def _resolve(value, schemas):
    remaining = 20000

    def visit(item, refs=(), depth=0):
        nonlocal remaining
        remaining -= 1
        if remaining < 0 or depth > 30:
            raise GoogleError('SCHEMA_LIMIT', 'Reference expansion reached its bound; inspect individual schema references instead.')
        if isinstance(item, list):
            return [visit(x, refs, depth + 1) for x in item]
        if not isinstance(item, dict):
            return item
        ref = item.get('$ref')
        if ref:
            if ref in refs:
                return {**item, 'x-reference-cycle': True}
            if ref in schemas:
                return visit({**schemas[ref], **{k: v for k, v in item.items() if k != '$ref'}}, (*refs, ref), depth + 1)
        return {key: visit(child, refs, depth + 1) for key, child in item.items()}

    return visit(value)
