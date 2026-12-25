/** Explicit deployment selection. Importing this module performs no state reads. */
import path from 'node:path';
import {BridgeError} from './errors.js';
import {defaultStateRoot, readDeviceConnection, type Connection} from './install.js';
import {exactKeys} from './protocol.js';
export {jointExtensionName} from './installation-name.mjs';

export type InstallationKind = 'legacy' | 'joint';
export type InstallationTarget = {kind: 'legacy'} | {kind: 'joint'; extensionId: string};

export function installationRoot(kind: InstallationKind): string {
  if (kind !== 'legacy' && kind !== 'joint') throw new BridgeError('INVALID_INPUT');
  const legacy = defaultStateRoot();
  return kind === 'legacy' ? legacy : path.join(path.dirname(legacy), 'browser-bridge-joint');
}

/** Validate only the closed value shape; callers revalidate disk identity separately. */
export function assertInstallationTarget(value: unknown): asserts value is InstallationTarget {
  if (exactKeys(value, ['kind']) && value.kind === 'legacy') return;
  if (exactKeys(value, ['kind', 'extensionId']) && value.kind === 'joint' &&
      typeof value.extensionId === 'string' && /^[a-p]{32}$/.test(value.extensionId)) return;
  throw new BridgeError('INVALID_INPUT');
}

export function resolveInstallationTarget(kind: InstallationKind): InstallationTarget {
  if (kind === 'legacy') return Object.freeze({kind});
  const connection = readDeviceConnection(installationRoot(kind));
  return Object.freeze({kind, extensionId: connection.extensionId});
}

/** Never fall back or adopt a replaced joint identity during an operation. */
export function readInstallationConnection(target: InstallationTarget): Connection {
  assertInstallationTarget(target);
  const connection = readDeviceConnection(installationRoot(target.kind));
  if (target.kind === 'joint' && connection.extensionId !== target.extensionId)
    throw new BridgeError('BRIDGE_STATE_INVALID');
  return connection;
}

/** Native recovery only. Enrollment/status retain their source/profile arguments. */
export function installationArguments(target: InstallationTarget): string[] {
  assertInstallationTarget(target);
  return target.kind === 'legacy' ? [] : ['--installation', 'joint', '--extension-id', target.extensionId];
}
