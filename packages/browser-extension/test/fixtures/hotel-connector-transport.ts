import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {generateKeyPairSync} from 'node:crypto';
import {WebSocket} from 'ws';
import {extensionId, type Connection} from '../../src/install.js';
import {connectorProtocol, methods, type Method, type Command, type OperationOwner, type Params, type Results} from '../../src/hotel/connector/contract.js';
import {ConnectorScheduler, type LeaseStore, type LeaseJournal} from '../../src/hotel/connector/transport/scheduler.js';
import {ConnectorSessions, type Peer, type PrimitiveExecutor, sessionCapabilities} from '../../src/hotel/connector/transport/session.js';
import {ConnectorTransport} from '../../src/hotel/connector/transport/worker.js';
import {randomHex, type Discovery, type ClientHello} from '../../src/hotel/connector/transport/wire.js';
import {connectorSidecarName, signConnectorDiscovery} from '../../../hotel-harness/src/connector/client-discovery.js';
import {installationStorageKey} from '../../src/hotel/installation.js';
export const fixtureToken = 'a'.repeat(64);
/** Synthetic chrome.storage.local holding only `hotelInstallationIdV1` (0.3 format:
 * 64 lowercase hex). Absent keys are omitted like Chrome; `fail` simulates unreadable storage. */
export function installationStore(value: unknown = randomHex(32)) {
    const store = {values: {[installationStorageKey]: value} as Record<string, unknown>, reads: 0, fail: false,
        async get(key: string): Promise<Record<string, unknown>> {
            store.reads++;
            if (store.fail) throw Error('storage unavailable');
            return Object.hasOwn(store.values, key) ? structuredClone({[key]: store.values[key]}) : {};
        }};
    return store;
}
export function memoryStore(): LeaseStore & {value: LeaseJournal | undefined} {
    return {value: undefined, async read() {return structuredClone(this.value);}, async write(value) {this.value = structuredClone(value);}};
}
export const hello = (logicVersion = '1.0.0'): ClientHello => ({clientId: randomHex(), logicVersion, protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: sessionCapabilities});
export const emptyExecutor: PrimitiveExecutor = {capabilities: [], async execute() {throw Error('not implemented');}, async settle() {return true;}};
export const peer = (clientId = randomHex()): Peer => ({id: randomHex(), clientId, lane: 'ordinary'});
export const owner = (sessions: ConnectorSessions, p: Peer): OperationOwner => ({clientId: p.clientId, operationId: randomHex(), epoch: sessions.epoch});
export const command = (owner: OperationOwner, method: Method, params: unknown = {}, extra: Partial<Command> = {}): Command => ({protocol: 1, requestId: randomHex(), owner, method, params, deadline: Date.now() + 30000, ...extra});
export async function open(sessions: ConnectorSessions, p: Peer, options: Partial<Params<'operation.open'>> = {}) {
    const o = owner(sessions, p), c = command(o, 'operation.open', {provider: 'marriott', purpose: 'search', ...options});
    const reply = await sessions.dispatch(p, c);
    if (!reply.ok) throw Error(reply.error.code);
    return reply.result as Results<'operation.open'>;
}
export async function ports(): Promise<number[]> {
    const servers: net.Server[] = [];
    try {
        const result: number[] = [];
        for (let i = 0; i < 9; i++) {
            const server = net.createServer(); servers.push(server);
            await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
            result.push((server.address() as net.AddressInfo).port);
        }
        return result;
    } finally {await Promise.all(servers.map(s => new Promise<void>(resolve => s.close(() => resolve()))));}
}
export async function fixture(executor: PrimitiveExecutor = emptyExecutor) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-n1-'));
    fs.chmodSync(root, 0o700); fs.mkdirSync(path.join(root, 'extension'), {mode: 0o700});
    const publicKey = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
    const allPorts = await ports();
    const connection: Connection = {version: 2, port: allPorts[8]!, token: fixtureToken, publicKey, extensionId: extensionId(publicKey), extensionDirectory: 'extension'};
    const store = memoryStore(), scheduler = await ConnectorScheduler.create(store, 0), sessions = new ConnectorSessions(scheduler, executor);
    const installation = installationStore();
    const discovery: Discovery = {version: 1, generation: randomHex(), installationId: installation.values[installationStorageKey] as string, extensionId: connection.extensionId, legacyPort: connection.port,
        ordinaryPorts: allPorts.slice(0, 8), credentialPort: connection.port,
        connector: {release: '1.0.0', build: 'b'.repeat(64), protocol: connectorProtocol, capabilities: sessions.capabilities, registryVersion: 1}};
    const original = JSON.stringify(connection) + '\n';
    fs.writeFileSync(path.join(root, 'connection.json'), original, {mode: 0o600});
    fs.writeFileSync(path.join(root, connectorSidecarName), JSON.stringify(await signConnectorDiscovery(discovery, connection)), {mode: 0o600});
    const frames: string[] = [];
    const sockets: WebSocket[] = [];
    const factory = (url: string) => {
        const ws = new WebSocket(url, {origin: 'chrome-extension://' + connection.extensionId}); sockets.push(ws);
        const send = ws.send.bind(ws);
        ws.send = ((data: string) => {frames.push(String(data)); send(data);}) as typeof ws.send;
        ws.on('message', data => frames.push(data.toString()));
        return ws as unknown as globalThis.WebSocket;
    };
    const transport = new ConnectorTransport({enabled: true, discovery, token: connection.token}, sessions, installation, factory);
    return {root, original, connection, discovery, installation, store, scheduler, sessions, transport, factory, frames, sockets,
        async close() {transport.stop(); for (const socket of sockets) {if(socket.readyState === WebSocket.OPEN) socket.terminate();} fs.rmSync(root, {recursive: true, force: true});}};
}
export function deferred<T>() {let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject};}
export function capability(method: Method) {return methods[method].capability;}
