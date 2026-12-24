/** Authenticated 1.0 discovery sidecar writer for the deliberate installer.
 *
 * `<root>/hotels-connector-v1.json` = `{discovery, proof}` with `proof` = the
 * existing discovery HMAC under the v2 device token, exactly what
 * `H/src/connector/client-discovery.ts` `readConnectorDiscovery` verifies. The v2
 * record, token, legacy port and native accessor ABI are unchanged: the credential
 * port equals the legacy port, and eight distinct ordinary ports are added, plus (a new
 * installation) one credential port per source: twelve distinct ports in total, nine for an
 * earlier publication. The installation identity is supplied by the caller from
 * the connector (Ruling 5 Q11); it is never invented here. */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import * as s from '../schema.js';
import {bounds, connectorHelloSchema} from '../core-contract.js';
import {connectorSites, discoverySchema, prove, validDiscovery, verify, type ConnectorHello, type Discovery} from '../transport/wire.js';
import {privateRead, type Connection} from '../../../install.js';
import {ReleaseError} from './errors.js';

export const connectorSidecarName = 'hotels-connector-v1.json';
export const sidecarLimit = 32768;
const sidecarSchema = s.object({discovery: discoverySchema, proof: s.digest});
export type SignedDiscovery = s.Infer<typeof sidecarSchema>;
const tempPattern = /^\.hotels-connector-v1\.json\.[a-f0-9]{16}$/;

/** Bind `count` loopback listeners at once so the kernel hands out distinct free
 * ports, excluding the legacy/credential port, then release them. */
export async function selectOrdinaryPorts(legacyPort: number, count: number = bounds.ordinarySlots, attempts = 8, excluded:readonly number[]=[]): Promise<number[]> {
    for (let attempt = 0; attempt < attempts; attempt++) {
        const servers: net.Server[] = [];
        try {
            for (let i = 0; i < count; i++) {
                const server = net.createServer(); servers.push(server);
                await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
            }
            const ports = servers.map(server => (server.address() as net.AddressInfo).port);
            if (new Set([...ports, legacyPort]).size === count + 1 && ports.every(port => port >= 1024 && port <= 65535&&!excluded.includes(port))) return ports;
        } finally {
            await Promise.all(servers.map(server => new Promise<void>(resolve => server.listening ? server.close(() => resolve()) : resolve())));
        }
    }
    throw new ReleaseError('busy');
}

/** Every listener port a new installation allocates: the ordinary slots, then one credential
 * listener per source. */
export const listenerPortCount = bounds.ordinarySlots + connectorSites.length;
/** A discovery's listener ports in allocation order (`DiscoveryInput.ordinaryPorts`). */
export const listenerPorts = (discovery: Pick<Discovery, 'ordinaryPorts' | 'sourceCredentialPorts'>): number[] =>
    [...discovery.ordinaryPorts, ...discovery.sourceCredentialPorts ? connectorSites.map(site => discovery.sourceCredentialPorts![site]) : []];
export interface DiscoveryInput {
    installationId: string;
    connector: ConnectorHello;
    /** The listener ports: the eight ordinary ones, then (a new installation) one credential port
     * per source in `connectorSites` order. An earlier publication has only the eight. */
    ordinaryPorts: readonly number[];
    generation?: string;
}
/** Build and sign the discovery for the existing v2 identity. */
export async function signDiscovery(connection: Pick<Connection, 'token' | 'extensionId' | 'port'>, input: DiscoveryInput): Promise<SignedDiscovery> {
    if (input.ordinaryPorts.length !== bounds.ordinarySlots && input.ordinaryPorts.length !== listenerPortCount) throw new ReleaseError('invalid-input');
    const sources = input.ordinaryPorts.slice(bounds.ordinarySlots);
    const discovery: Discovery = {
        version: 1, generation: input.generation ?? randomBytes(16).toString('hex'), installationId: input.installationId,
        extensionId: connection.extensionId, legacyPort: connection.port, ordinaryPorts: input.ordinaryPorts.slice(0, bounds.ordinarySlots),
        credentialPort: connection.port, ...sources.length ? {sourceCredentialPorts: Object.fromEntries(connectorSites.map((site, i) => [site, sources[i]!])) as NonNullable<Discovery["sourceCredentialPorts"]>} : {},
        connector: structuredClone(input.connector),
    };
    if (!connectorHelloSchema.check(input.connector) || !validDiscovery(discovery)) throw new ReleaseError('invalid-input');
    return {discovery, proof: await prove(connection.token, 'discovery', JSON.stringify(discovery))};
}

/** Atomic, fsynced 0600 publication inside the connection root. */
export function writeSidecar(root: string, signed: SignedDiscovery): void {
    if (!sidecarSchema.check(signed) || !validDiscovery(signed.discovery)) throw new ReleaseError('invalid-input');
    const file = path.join(root, connectorSidecarName);
    const existing = fs.lstatSync(file, {throwIfNoEntry: false});
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new ReleaseError('state-invalid');
    const temp = path.join(root, '.' + connectorSidecarName + '.' + randomBytes(8).toString('hex'));
    let fd: number | undefined;
    try {
        fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
        fs.writeFileSync(fd, JSON.stringify(signed)); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
        fs.renameSync(temp, file);
        const directory = fs.openSync(root, fs.constants.O_RDONLY);
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
        fs.rmSync(temp, {force: true});
    }
}
export function removeSidecarTemps(root: string): void {
    for (const name of fs.readdirSync(root)) if (tempPattern.test(name)) {
        const stat = fs.lstatSync(path.join(root, name));
        if (stat.isFile() && !stat.isSymbolicLink()) fs.unlinkSync(path.join(root, name));
    }
}

/** Note: the sidecar is read with the shared `privateRead` (exact 0600 under its `0o777`
 * convention), exactly as `readConnectorDiscovery` reads it.
 *
 * The same checks as `readConnectorDiscovery`, against an already validated connection:
 * exact-0600 private read, schema, nine distinct ports with credential = legacy,
 * extension ID and legacy port binding, and the HMAC proof. */
export async function verifySidecar(root: string, connection: Pick<Connection, 'token' | 'extensionId' | 'port'>): Promise<Discovery> {
    let value: unknown;
    try { value = JSON.parse(privateRead(path.join(root, connectorSidecarName), sidecarLimit)); } catch { throw new ReleaseError('verification-failed'); }
    if (!sidecarSchema.check(value) || !validDiscovery(value.discovery) || value.discovery.extensionId !== connection.extensionId ||
        value.discovery.legacyPort !== connection.port || value.discovery.credentialPort !== connection.port ||
        !await verify(connection.token, 'discovery', JSON.stringify(value.discovery), value.proof)) throw new ReleaseError('verification-failed');
    return value.discovery;
}
