import path from 'node:path';
import {privateRead, readDeviceConnection, type Connection} from '../../../browser-extension/src/install.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {ConnectorError, discoverySchema, prove, validDiscovery, verify, type Discovery} from '../../../browser-extension/src/hotel/connector/transport/wire.js';

export const connectorSidecarName = 'hotels-connector-v1.json';
const sidecarSchema = s.object({discovery: discoverySchema, proof: s.digest});
/** Called only by a deliberate installer/fixture. Does not write or select ports.
 * The v2 record, token, port and native accessor ABI remain unchanged. */
export async function signConnectorDiscovery(discovery: Discovery, connection: Pick<Connection, 'token' | 'extensionId' | 'port'>) {
    if (!validDiscovery(discovery) || discovery.extensionId !== connection.extensionId || discovery.legacyPort !== connection.port) throw new ConnectorError('invalid-input');
    const snapshot = structuredClone(discovery);
    return {discovery: snapshot, proof: await prove(connection.token, 'discovery', JSON.stringify(snapshot))};
}
/** Read-only discovery. No installation, rotation, repair, file lock or fallback. */
export async function readConnectorDiscovery(root: string): Promise<{connection: Connection; discovery: Discovery}> {
    try {
        const connection = readDeviceConnection(root);
        const value: unknown = JSON.parse(privateRead(path.join(root, connectorSidecarName), 32768));
        if (!sidecarSchema.check(value) || !validDiscovery(value.discovery) || value.discovery.extensionId !== connection.extensionId ||
            value.discovery.legacyPort !== connection.port || !await verify(connection.token, 'discovery', JSON.stringify(value.discovery), value.proof)) throw new ConnectorError('access-denied');
        return {connection, discovery: value.discovery};
    } catch (error) {
        if (error instanceof ConnectorError) throw error;
        throw new ConnectorError('update-required');
    }
}
