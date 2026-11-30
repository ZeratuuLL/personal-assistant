"""Inspect device storage, reuse legacy Slack authorization, or archive old browser copies."""
import argparse
import json
import os
from pathlib import Path
import sys

from .archive import archive_legacy, rebuildable_cache, walk_error
from .files import BusyStateError, StateError, checkout_roots, discover_checkouts, device_root, outside_checkout, owned
from packages.slack.storage import DeviceStore

ROOT = Path(__file__).resolve().parents[2]


def has_legacy_data(path):
    for directory, children, files in os.walk(path, followlinks=False, onerror=walk_error):
        children[:] = [name for name in children if name != '.locks' and not rebuildable_cache(Path(directory) / name, path)]
        if any(name not in ('connection.lock', 'MIGRATED') for name in files):
            return True
    return False


def status(repository=ROOT, root=None):
    root = outside_checkout(root if root is not None else device_root())
    for path in (root, root / 'slack', root / 'archives'):
        outside_checkout(path)
        if path.exists():
            owned(path, directory=True)
    legacy = []
    discovery = discover_checkouts(repository)
    for checkout in discovery.roots:
        data = checkout / '.data'
        if data.exists():
            owned(data, directory=True)
        for name in ('slack', 'browser-profiles', 'browser-profile-backups', 'cleanup-backups', 'flight-captures'):
            path = data / name
            if path.exists():
                owned(path, directory=True)
            if path.is_dir() and has_legacy_data(path):
                legacy.append(str(path))
    return {'status': 'ok', 'device_directory': str(root), 'slack_directory': str(root / 'slack'),
            'slack_configured': (root / 'slack' / 'config.json').is_file(),
            'legacy_locations': legacy, 'legacy_discovery': discovery.report(), 'live_access_verified': False}


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['status', 'migrate-slack', 'archive-legacy'])
    parser.add_argument('--from', dest='old_checkout', type=Path)
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.action == 'status':
            if args.old_checkout:
                parser.error('--from applies only to migration/archive actions')
            value = status()
        elif args.action == 'migrate-slack':
            store = DeviceStore(extra=args.old_checkout, migrate_extras=True)
            with store.open() as directory:
                value = {'status': 'complete', 'storage': 'device', 'directory': str(directory),
                         'configured': (directory / 'config.json').exists(), 'legacy_discovery': store.discovery.report(),
                         'live_access_verified': False}
        else:
            paths = archive_legacy(checkout_roots(ROOT, args.old_checkout), device_root())
            value = {'status': 'complete', 'archives_created': len(paths), 'archives': paths}
        print(json.dumps(value))
        return 0
    except BusyStateError as error:
        print(json.dumps({'status': 'busy', 'message': str(error)}), file=sys.stderr)
        return 2
    except StateError as error:
        print(json.dumps({'status': 'error', 'message': str(error)}), file=sys.stderr)
        return 1
    except OSError:
        print(json.dumps({'status': 'error', 'message': 'Device storage could not be read or updated. Check filesystem permissions and space, preserve saved state, and retry.'}), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
