import http, {type IncomingMessage} from 'node:http';
import {WebSocket, WebSocketServer} from 'ws';
import {bounds, commandSchema, inputSchemas, methods, negotiate, replyMatchesCommand, replySchema,
    type CapturedObservationPolicy, type Command, type Reply} from '../contract.js';
import {ConnectorError, challengeSchema, connectorProofSchema, heartbeatSchema, handshakeMs, parseFrame, prove,
    randomHex, slotPort, socketPath, transcript, transportErrorSchema, validDiscovery, verify,
    type Challenge, type ClientHello, type ClientProof, type Discovery} from './wire.js';

export function validConnectorUpgrade(request: Pick<IncomingMessage, 'url' | 'headers' | 'rawHeaders'>, remote: string | undefined, discovery: Discovery, slot: number): boolean {
    const count = (header: string) => request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i]!.toLowerCase() === header).length;
    return remote === '127.0.0.1' && request.url === socketPath && request.headers.host === `127.0.0.1:${slotPort(discovery, slot)}` &&
        request.headers.origin === `chrome-extension://${discovery.extensionId}` && count('host') === 1 && count('origin') === 1;
}
export interface ConnectorHost {
    slot: number;
    ready(deadline: number, signal?: AbortSignal): Promise<Challenge>;
    request(command: Command, capture?: CapturedObservationPolicy): Promise<Reply>;
    /** Reserved lane only; N5 adds its pinned handshake above bridge auth. */
    credentialExchange(value: unknown, deadline: number, signal?: AbortSignal): Promise<unknown>;
    disconnect(): void;
    close(): Promise<void>;
}
/** A CLI owns only its listener. All admission/operation authority is in the
 * connector; possession of this port or a request ID grants no operation access. */
export async function createConnectorHost(options: {discovery: Discovery; token: string; slot: number; hello: ClientHello}): Promise<ConnectorHost> {
    const {discovery, token, slot, hello} = structuredClone(options);
    if (!validDiscovery(discovery) || !/^[a-f0-9]{64}$/.test(token)) throw new ConnectorError('invalid-input');
    const compatibility = negotiate(hello, discovery.connector);
    if (!compatibility.ok) throw new ConnectorError(compatibility.code);
    const port = slotPort(discovery, slot);
    let browser: WebSocket | undefined, challenge: Challenge | undefined, closed = false;
    const waiters = new Set<{resolve(c: Challenge): void; reject(error: ConnectorError): void}>();
    const pending = new Map<string, {command: Command; capture?: CapturedObservationPolicy; finish(reply?: Reply, error?: ConnectorError): void}>();
    let credentialPending: {finish(value?: unknown, error?: ConnectorError): void} | undefined;
    const failPending = () => {
        credentialPending?.finish(undefined, new ConnectorError('effect-unknown'));
        for (const value of pending.values()) value.finish(undefined, new ConnectorError(methods[value.command.method].cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'network-error'));
    };
    const listener = http.createServer((req, res) => { req.resume(); res.writeHead(404, {'Cache-Control': 'no-store'}); res.end(); });
    listener.requestTimeout = 5000; listener.headersTimeout = 5000;
    const peers = new WebSocketServer({noServer: true, maxPayload: bounds.outboundBytes, perMessageDeflate: false});
    listener.on('upgrade', (req, socket, head) => {
        if (closed || peers.clients.size >= 4 || !validConnectorUpgrade(req, req.socket.remoteAddress, discovery, slot)) { socket.destroy(); return; }
        peers.handleUpgrade(req, socket, head, ws => peers.emit('connection', ws));
    });
    peers.on('connection', (socket: WebSocket) => {
        let phase: 'challenge' | 'verifying' | 'proof' | 'ready' = 'challenge';
        let offered: Challenge | undefined, client: ClientProof | undefined;
        const timer = setTimeout(() => socket.terminate(), handshakeMs);
        socket.on('error', () => {});
        socket.on('close', () => {
            clearTimeout(timer);
            if (browser === socket) { browser = undefined; challenge = undefined; failPending(); }
        });
        const live = () => !closed && socket.readyState === WebSocket.OPEN;
        socket.on('message', (raw, binary) => {
            void (async () => {
                if (!live() || binary) throw new ConnectorError('invalid-input');
                const value = parseFrame(raw.toString(), phase === 'ready' ? bounds.outboundBytes : bounds.commandBytes);
                if (phase === 'challenge') {
                    if (browser || !challengeSchema.check(value) || value.generation !== discovery.generation || value.slot !== slot ||
                        JSON.stringify(value.hello) !== JSON.stringify(discovery.connector)) throw new ConnectorError('access-denied');
                    phase = 'verifying'; offered = value;
                    const partial = {nonce: randomHex(32), hello};
                    client = {type: 'client-proof', ...partial, proof: await prove(token, 'client', transcript(discovery, offered, partial))};
                    if (!live()) return;
                    phase = 'proof'; socket.send(JSON.stringify(client)); return;
                }
                if (phase === 'proof') {
                    if (!connectorProofSchema.check(value) || !offered || !client) throw new ConnectorError('access-denied');
                    phase = 'verifying';
                    if (!await verify(token, 'connector', transcript(discovery, offered, client), value.proof) || browser) throw new ConnectorError('access-denied');
                    if (!live()) return;
                    browser = socket; challenge = offered; phase = 'ready'; clearTimeout(timer);
                    for (const waiter of [...waiters]) waiter.resolve(offered); return;
                }
                if (phase !== 'ready' || browser !== socket) throw new ConnectorError('access-denied');
                if (heartbeatSchema.check(value)) { if (value.type === 'ping') socket.send(JSON.stringify({type: 'pong'})); return; }
                if (transportErrorSchema.check(value)) {
                    for (const valuePending of pending.values()) valuePending.finish(undefined, new ConnectorError(methods[valuePending.command.method].cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : value.code));
                    socket.terminate(); return;
                }
                if (slot === bounds.ordinarySlots && credentialPending) { credentialPending.finish(value); return; }
                if (!replySchema.check(value)) throw new ConnectorError('invalid-result');
                const request = pending.get(value.requestId);
                if (!request) return; // Late/cancelled replies never match another request.
                if (!replyMatchesCommand(value, request.command, request.capture)) {
                    request.finish(undefined, new ConnectorError(methods[request.command.method].cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'invalid-result')); socket.terminate(); return;
                }
                request.finish(value as Reply);
            })().catch(() => socket.terminate());
        });
    });
    const close = async () => {
        if (closed) return;
        closed = true; failPending();
        for (const waiter of [...waiters]) waiter.reject(new ConnectorError('cancelled'));
        for (const peer of peers.clients) peer.terminate();
        await new Promise<void>(resolve => peers.close(() => resolve()));
        listener.closeAllConnections(); await new Promise<void>(resolve => listener.close(() => resolve()));
    };
    try {
        await new Promise<void>((resolve, reject) => {
            listener.once('error', reject);
            listener.listen(port, '127.0.0.1', () => { listener.off('error', reject); resolve(); });
        });
    } catch (error) { await close(); throw error; } // Preserve EPERM for narrow environment approval.
    return {
        slot, close, disconnect: () => browser?.terminate(),
        ready: (deadline, signal) => new Promise((resolve, reject) => {
            if (closed || signal?.aborted) { reject(new ConnectorError('cancelled')); return; }
            if (deadline <= Date.now()) { reject(new ConnectorError('admission-timeout')); return; }
            if (challenge && browser?.readyState === WebSocket.OPEN) { resolve(structuredClone(challenge)); return; }
            const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); waiters.delete(waiter); };
            const waiter = {resolve: (c: Challenge) => { cleanup(); resolve(structuredClone(c)); }, reject: (e: ConnectorError) => { cleanup(); reject(e); }};
            const abort = () => waiter.reject(new ConnectorError('cancelled'));
            const timer = setTimeout(() => waiter.reject(new ConnectorError('admission-timeout')), Math.max(1, deadline - Date.now()));
            signal?.addEventListener('abort', abort, {once: true}); waiters.add(waiter);
        }),
        credentialExchange: (value, deadline, signal) => new Promise((resolve, reject) => {
            if (slot !== bounds.ordinarySlots || credentialPending || pending.size) { reject(new ConnectorError('unauthorized-action')); return; }
            if (signal?.aborted || closed) { reject(new ConnectorError('cancelled')); return; }
            if (!browser || browser.readyState !== WebSocket.OPEN) { reject(new ConnectorError('network-error')); return; }
            const text = JSON.stringify(value);
            if (Buffer.byteLength(text) > bounds.commandBytes) { reject(new ConnectorError('oversized')); return; }
            if (deadline <= Date.now()) { reject(new ConnectorError('timeout')); return; }
            const abort = () => entry.finish(undefined, new ConnectorError('effect-unknown'));
            const timer = setTimeout(abort, deadline - Date.now());
            const entry = {finish: (reply?: unknown, error?: ConnectorError) => {
                if (credentialPending !== entry) return;
                credentialPending = undefined; clearTimeout(timer); signal?.removeEventListener('abort', abort);
                if (error) { browser?.terminate(); reject(error); } else resolve(reply);
            }};
            credentialPending = entry; signal?.addEventListener('abort', abort, {once: true});
            browser.send(text, error => { if (error) abort(); });
        }),
        request: (original, capture) => new Promise<Reply>((resolve, reject) => {
            if (!commandSchema.check(original) || !inputSchemas[original.method].check(original.params)) { reject(new ConnectorError('invalid-input')); return; }
            const command = structuredClone(original);
            if (command.owner.clientId !== hello.clientId) { reject(new ConnectorError('ownership-mismatch')); return; }
            if (pending.has(command.requestId) || pending.size >= 64) { reject(new ConnectorError('buffer-exhausted')); return; }
            if (closed || !browser || browser.readyState !== WebSocket.OPEN) { reject(new ConnectorError('network-error')); return; }
            const end = Math.min(command.deadline, Date.now() + (command.timeoutMs ?? methods[command.method].defaultTimeoutMs));
            if (end <= Date.now()) { reject(new ConnectorError('timeout')); return; }
            const timer = setTimeout(() => entry.finish(undefined, new ConnectorError(methods[command.method].cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : command.method === 'operation.open' ? 'admission-timeout' : 'timeout')), Math.max(1, end - Date.now()));
            const entry = {command, capture: capture && structuredClone(capture), finish: (reply?: Reply, error?: ConnectorError) => {
                if (pending.get(command.requestId) !== entry) return;
                clearTimeout(timer); pending.delete(command.requestId); if (error) reject(error); else resolve(reply!);
            }};
            pending.set(command.requestId, entry);
            browser.send(JSON.stringify(command), error => { if (error) entry.finish(undefined, new ConnectorError(methods[command.method].cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'network-error')); });
        }),
    };
}
