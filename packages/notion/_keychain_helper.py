"""Private one-operation secure-store protocol. No plaintext fallback."""
from contextlib import redirect_stderr, redirect_stdout
import json
import logging
import os
import re
import sys

from .common import MAX_SECRET, parse_json, profile_name
from .storage import material


def backend():
    if sys.platform == 'darwin':
        from keyring.backends.macOS import Keyring
        result = Keyring()
        result.keychain = None
    elif sys.platform == 'win32':
        from keyring.backends.Windows import WinVaultKeyring
        result = WinVaultKeyring()
    elif sys.platform.startswith('linux'):
        from keyring.backends.SecretService import Keyring
        result = Keyring()
    else:
        raise ValueError('unsupported secure store')
    return result


def perform(value, *, store=None):
    try:
        fields = {'version', 'operation', 'profile', 'generation'}
        if value.get('operation') == 'write':
            fields.add('material')
        if set(value) != fields or value['version'] != 1 or value['operation'] not in {'read', 'write'}:
            raise ValueError
        profile = profile_name(value['profile'])
        generation = value['generation']
        if not isinstance(generation, str) or not re.fullmatch('[0-9a-f]{32}', generation):
            raise ValueError
        payload = material(value['material']) if value['operation'] == 'write' else None
        store = store if store is not None else backend()
        reference = (f'personal-assistant.notion.{profile}', generation)
        if payload is not None:
            store.set_password(*reference, json.dumps(payload))
            return {'version': 1, 'status': 'written'}
        raw = store.get_password(*reference)
        if raw is None:
            return {'version': 1, 'status': 'missing'}
        if not isinstance(raw, str) or len(raw.encode()) > MAX_SECRET:
            raise ValueError
        return {'version': 1, 'status': 'found', 'material': material(parse_json(raw))}
    except BaseException:
        return {'version': 1, 'status': 'error'}


def main():
    logging.disable(logging.CRITICAL)
    try:
        raw = sys.stdin.buffer.read(MAX_SECRET + 4097)
        if len(raw) > MAX_SECRET + 4096:
            raise ValueError
        with open(os.devnull, 'w') as sink, redirect_stdout(sink), redirect_stderr(sink):
            result = perform(parse_json(raw))
    except BaseException:
        result = {'version': 1, 'status': 'error'}
    sys.stdout.write(json.dumps(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
