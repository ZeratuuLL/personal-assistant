/** Installer-owned, temporary loopback listener for the installation-only
 * pairing ingress (Ruling 5 Q1/Q6/Q11). Node-only; the N9a-5 driver calls it.
 * Never imported by extension entry points or ordinary CLI/transport code.
 *
 * The listener generates a fresh 256-bit single-use capability and returns the
 * two per-installation configuration file contents (`files`). The driver writes
 * them into the extension directory, re-protects them, opens the fixed
 * installation page, and removes or rotates them after the exchange. The
 * capability is never placed in a URL, argument, log, error or frame; `files`
 * is the only place it appears, so callers must never print it.
 *
 * One exchange per listener: exact path, Host and Origin, loopback peer, at most
 * one connection (a second upgrade aborts the exchange), 60 s from creation,
 * never renewed, closed on completion, failure or disconnect. The connector
 * proves the capability and its embedded build; the listener checks the build
 * against the expected artifact and then proves the capability back. */
import http, {type IncomingMessage} from 'node:http';
import {WebSocket, WebSocketServer} from 'ws';
import * as s from '../schema.js';
import {randomHex} from '../transport/wire.js';
import {canonical, validIdentity, verify} from '../credentials/crypto.js';
import type {PairingAcceptance, PairingOffer} from '../pairing.js';
import {installationCapabilityFile, installationExchangeMs, installationFrameBytes, installationListenerFile, installationSocketPath} from '../credentials/installation-constants.js';
import {bodies, connectorHelloSchema, installationMac, installationTranscript, openFrame, pairingAcceptanceSchema, parseInstallationFrame, phaseControl,
    refusedSchema, sealFrame, validControlRequest, validControlResult, verifyInstallationMac, validCapabilityConfig, type CapabilityConfig, type ControlFields, type InstallationContext,
    type InstallationPhase, type MaintenanceControl} from '../credentials/installation-wire.js';

export const ingressErrorCodes = ['invalid-input', 'access-denied', 'build-mismatch', 'identity-mismatch', 'concurrent-attempt', 'refused', 'timeout', 'closed', 'protocol'] as const;
export type IngressErrorCode = typeof ingressErrorCodes[number];
/** Fixed codes only; `connectorCode` is the connector's fixed refusal code. */
export class PairingIngressError extends Error {
    constructor(readonly code: IngressErrorCode, readonly connectorCode?: string) { super(code); }
}
export interface PairingIngressOptions {
    extensionId: string;
    /** The artifact digest the installer expects the loaded connector to embed. */
    expectedBuild: string;
    phase: InstallationPhase;
    installation: 'first-install' | 'upgrade';
    intent: 'pair' | 're-pair' | 'maintenance';
    transactionId?: string;
    targetArtifact: string;
    transitionMarker: string;
    /** Defaults to an ephemeral loopback port. */
    port?: number;
}
export interface IngressExchange {
    /** Connector's public pairing offer; its endpoint carries the authoritative
     * installationId (Q11). `expectedInstallationId` (upgrade) must match exactly. */
    begin(bootstrapId: string, expectedInstallationId?: string): Promise<PairingOffer>;
    sign(workerOffer: PairingOffer): Promise<string>;
    finish(workerSignature: string): Promise<PairingAcceptance>;
    control(name: MaintenanceControl, fields: ControlFields): Promise<ControlFields>;
    abort(): void;
}
export interface PairingIngress {
    readonly port: number;
    readonly transactionId: string;
    /** File name -> contents. Contains the capability: write privately, never log. */
    readonly files: Readonly<Record<string, string>>;
    accept(signal?: AbortSignal): Promise<IngressExchange>;
    close(): Promise<void>;
}
export function validIngressUpgrade(request: Pick<IncomingMessage, 'url' | 'headers' | 'rawHeaders'>, remote: string | undefined, extensionId: string, port: number): boolean {
    const count = (header: string) => request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i]!.toLowerCase() === header).length;
    return remote === '127.0.0.1' && request.url === installationSocketPath && request.headers.host === `127.0.0.1:${port}` &&
        request.headers.origin === `chrome-extension://${extensionId}` && count('host') === 1 && count('origin') === 1;
}
/** Both endpoints persisted the same pairing transcript. Recovery must not be
 * enabled (discovery not published) until this holds for the connector's and
 * the signed worker's acceptances. */
export async function pinsAgree(connector: unknown, worker: unknown): Promise<boolean> {
    if (!pairingAcceptanceSchema.check(connector) || !pairingAcceptanceSchema.check(worker) || canonical(connector) !== canonical(worker)) return false;
    return await validIdentity(connector.connector) && await validIdentity(connector.worker) &&
        connector.connector.role === 'connector' && connector.worker.role === 'signed-worker' &&
        connector.connector.installationId === connector.worker.installationId;
}

export async function openPairingIngress(options: PairingIngressOptions): Promise<PairingIngress> {
    const o = structuredClone(options);
    const transactionId = o.transactionId ?? randomHex();
    if (!/^[a-p]{32}$/.test(o.extensionId) || !s.digest.check(o.expectedBuild) || !s.id.check(transactionId) ||
        !s.digest.check(o.targetArtifact) || !s.digest.check(o.transitionMarker) || (o.port !== undefined && !(Number.isInteger(o.port) && o.port >= 1024 && o.port <= 65535)))
        throw new PairingIngressError('invalid-input');
    const capability = randomHex(32);
    let closed = false, used = false, failure: PairingIngressError | undefined;
    let accepted: {resolve(exchange: IngressExchange): void; reject(error: PairingIngressError): void} | undefined;
    let pendingAccept: Promise<IngressExchange> | undefined;
    let ready: IngressExchange | undefined;
    const server = http.createServer((req, res) => { req.resume(); res.writeHead(404, {'Cache-Control': 'no-store'}); res.end(); });
    server.requestTimeout = 5000; server.headersTimeout = 5000;
    const peers = new WebSocketServer({noServer: true, maxPayload: installationFrameBytes, perMessageDeflate: false});
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(o.port ?? 0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const createdAt = Date.now();
    const config: CapabilityConfig = {version: 1, transactionId, phase: o.phase, installation: o.installation, intent: o.intent, listenerPort: port,
        expiresAt: createdAt + installationExchangeMs, capability, targetArtifact: o.targetArtifact, transitionMarker: o.transitionMarker};
    const context: InstallationContext = {extensionId: o.extensionId, listenerPort: port, transactionId, phase: o.phase, installation: o.installation,
        intent: o.intent, targetArtifact: o.targetArtifact, transitionMarker: o.transitionMarker};
    const shutdown = async (error: PairingIngressError) => {
        if (closed) return;
        closed = true; failure ??= error; clearTimeout(timer);
        accepted?.reject(failure); accepted = undefined;
        for (const waiter of [...waiters]) waiter.reject(failure);
        for (const peer of peers.clients) peer.terminate();
        await new Promise<void>(resolve => peers.close(() => resolve()));
        server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    };
    if (!validCapabilityConfig(config) || port < 1024) { await shutdown(new PairingIngressError('invalid-input')); throw new PairingIngressError('invalid-input'); }
    const timer = setTimeout(() => void shutdown(new PairingIngressError('timeout')), installationExchangeMs);
    // Reply waiters for the authenticated session; at most one outstanding request.
    const waiters = new Set<{resolve(value: unknown): void; reject(error: PairingIngressError): void}>();
    const inboundQueue: unknown[] = [];
    const nextMessage = () => new Promise<unknown>((resolve, reject) => {
        if (failure) { reject(failure); return; }
        const queued = inboundQueue.shift();
        if (queued !== undefined) { resolve(queued); return; }
        const waiter = {resolve: (value: unknown) => { waiters.delete(waiter); resolve(value); }, reject: (error: PairingIngressError) => { waiters.delete(waiter); reject(error); }};
        waiters.add(waiter);
    });
    server.on('upgrade', (req, raw, head) => {
        if (closed || !validIngressUpgrade(req, req.socket.remoteAddress, o.extensionId, port)) { raw.destroy(); return; }
        if (used) { raw.destroy(); void shutdown(new PairingIngressError('concurrent-attempt')); return; }
        used = true;
        peers.handleUpgrade(req, raw, head, ws => peers.emit('connection', ws));
    });
    peers.on('connection', (ws: WebSocket) => {
        ws.on('error', () => {});
        ws.on('close', () => void shutdown(new PairingIngressError('closed')));
        ws.on('message', (data, binary) => {
            let value: unknown;
            try { if (binary) throw Error(); value = parseInstallationFrame(data.toString(), installationFrameBytes); }
            catch { void shutdown(new PairingIngressError('protocol')); return; }
            const waiter = [...waiters][0];
            if (waiter) waiter.resolve(value); else inboundQueue.push(value);
        });
        void handshake(ws).catch(error => void shutdown(error instanceof PairingIngressError ? error : new PairingIngressError('protocol')));
    });
    const refusal = (value: unknown): PairingIngressError | undefined => refusedSchema.check(value) ? new PairingIngressError('refused', value.code) : undefined;
    async function handshake(ws: WebSocket): Promise<void> {
        const nonce = randomHex(32);
        ws.send(JSON.stringify({type: 'listener-hello', version: 1, nonce}));
        const hello = await nextMessage();
        const refused = refusal(hello);
        if (refused) throw refused;
        if (!connectorHelloSchema.check(hello)) throw new PairingIngressError('access-denied');
        // The loaded build must be the expected artifact before any authority is granted.
        if (hello.build !== o.expectedBuild) throw new PairingIngressError('build-mismatch');
        const transcript = installationTranscript(context, o.expectedBuild, nonce, hello.nonce);
        if (!await verifyInstallationMac(capability, 'connector-proof', transcript, hello.proof)) throw new PairingIngressError('access-denied');
        if (closed) throw failure ?? new PairingIngressError('closed');
        ws.send(JSON.stringify({type: 'listener-proof', proof: await installationMac(capability, 'listener-proof', transcript)}));
        let inbound = 0, outbound = 0, step: 'begin' | 'sign' | 'finish' | 'control' | 'done' = phaseControl(o.phase) ? 'control' : 'begin';
        let connectorOffer: PairingOffer | undefined, workerOffer: PairingOffer | undefined, connectorSignature: string | undefined;
        const request = async (body: Record<string, unknown>) => {
            if (closed) throw failure ?? new PairingIngressError('closed');
            ws.send(JSON.stringify(await sealFrame(capability, transcript, 'listener-to-connector', outbound++, body)));
            let reply: Record<string, unknown>;
            try { reply = await openFrame(capability, transcript, 'connector-to-listener', inbound++, await nextMessage()); }
            catch (error) { throw error instanceof PairingIngressError ? error : new PairingIngressError('access-denied'); }
            if (bodies.refused.check(reply)) throw new PairingIngressError('refused', reply.code);
            return reply;
        };
        const guarded = async <T>(expected: typeof step, action: () => Promise<T>): Promise<T> => {
            // Out-of-order use ends the exchange (fail closed), like any other protocol error.
            if (step !== expected) { step = 'done'; const e = new PairingIngressError('protocol'); await shutdown(e); throw e; }
            step = 'done';
            try { return await action(); }
            catch (error) { const e = error instanceof PairingIngressError ? error : new PairingIngressError('protocol'); await shutdown(e); throw e; }
        };
        const exchange: IngressExchange = {
            begin: (bootstrapId, expectedInstallationId) => guarded('begin', async () => {
                if (!s.id.check(bootstrapId) || (expectedInstallationId !== undefined && !s.installationId.check(expectedInstallationId))) throw new PairingIngressError('invalid-input');
                const reply = await request({kind: 'pairing-begin', bootstrapId});
                if (!bodies.offer.check(reply) || reply.offer.bootstrapId !== bootstrapId || reply.offer.endpoint.role !== 'connector' || !await validIdentity(reply.offer.endpoint))
                    throw new PairingIngressError('protocol');
                if (expectedInstallationId !== undefined && reply.offer.endpoint.installationId !== expectedInstallationId) throw new PairingIngressError('identity-mismatch');
                connectorOffer = reply.offer as PairingOffer; step = 'sign';
                return structuredClone(connectorOffer);
            }),
            sign: offer => guarded('sign', async () => {
                if (!bodies.peer.check({kind: 'pairing-peer', offer}) || offer.endpoint.role !== 'signed-worker' || offer.bootstrapId !== connectorOffer!.bootstrapId ||
                    offer.endpoint.installationId !== connectorOffer!.endpoint.installationId) throw new PairingIngressError('identity-mismatch');
                const reply = await request({kind: 'pairing-peer', offer});
                if (!bodies.signature.check(reply)) throw new PairingIngressError('protocol');
                workerOffer = structuredClone(offer); connectorSignature = reply.signature; step = 'finish';
                return reply.signature;
            }),
            finish: workerSignature => guarded('finish', async () => {
                const reply = await request({kind: 'pairing-finish', workerSignature});
                if (!bodies.complete.check(reply)) throw new PairingIngressError('protocol');
                const a = reply.acceptance;
                if (a.connectorSignature !== connectorSignature || a.workerSignature !== workerSignature || canonical(a.connector) !== canonical(connectorOffer!.endpoint) ||
                    canonical(a.worker) !== canonical(workerOffer!.endpoint) || a.bootstrapId !== connectorOffer!.bootstrapId) throw new PairingIngressError('protocol');
                const {connectorSignature: cs, workerSignature: ws2, ...body} = a;
                if (!await verify(a.connector, 'pairing', body, cs) || !await verify(a.worker, 'pairing', body, ws2)) throw new PairingIngressError('access-denied');
                await shutdown(new PairingIngressError('closed'));
                return a as PairingAcceptance;
            }),
            control: (name, fields) => guarded('control', async () => {
                // Exact registry on both ends: unknown fields or generic payloads are never sent or accepted.
                if (name !== phaseControl(o.phase) || !validControlRequest(name, fields)) throw new PairingIngressError('invalid-input');
                const reply = await request({kind: 'maintenance-control', name, fields});
                if (!bodies.result.check(reply) || reply.name !== name || !validControlResult(name, reply.fields)) throw new PairingIngressError('protocol');
                await shutdown(new PairingIngressError('closed'));
                return reply.fields;
            }),
            abort: () => void shutdown(new PairingIngressError('closed')),
        };
        ready = exchange; accepted?.resolve(exchange); accepted = undefined;
    }
    return {
        port, transactionId,
        files: Object.freeze({
            [installationListenerFile]: JSON.stringify({version: 1, port}) + '\n',
            [installationCapabilityFile]: JSON.stringify(config) + '\n',
        }),
        accept: signal => {
            if (pendingAccept) return pendingAccept;
            pendingAccept = new Promise<IngressExchange>((resolve, reject) => {
                if (failure || closed) { reject(failure ?? new PairingIngressError('closed')); return; }
                if (ready) { resolve(ready); return; }
                accepted = {resolve, reject};
                signal?.addEventListener('abort', () => void shutdown(new PairingIngressError('closed')), {once: true});
            });
            return pendingAccept;
        },
        close: () => shutdown(new PairingIngressError('closed')),
    };
}
