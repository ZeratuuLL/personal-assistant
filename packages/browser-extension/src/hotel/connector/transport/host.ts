import http, {type IncomingMessage} from 'node:http';
import {WebSocket, WebSocketServer} from 'ws';
import {acceptsPresentationObservation, bounds, cleanupObservationCapability, cleanupTabsObservationCapability, coreContract, humanPresentationEventSchema, negotiate, presentationEventsCapability,
    type CapturedPolicy, type ContractSet, type HumanPresentationEvent, type WireCommand as Command, type WireReply as Reply} from '../core-contract.js';
/** A captured-result policy of the contract set (opaque here). */
type CapturedObservationPolicy = CapturedPolicy;
import {ConnectorError, admissionEventsCapability, challengeSchema, connectorProofSchema, heartbeatSchema, handshakeMs, parseFrame, prove,
    randomHex, slotLane, slotPort, socketPath, transcript, transportErrorSchema, validDiscovery, verify,
    type Challenge, type ClientHello, type ClientProof, type Discovery} from './wire.js';
import {primitiveCapability} from '../../../primitives/wire.js';
import type {CommandFrame} from '../../../primitives/wire.js';
import type {PolicyEnvelope} from '../../../primitives/policy.js';
import type {AdmissionEvent} from './scheduler.js';
import type {PrimitivePush} from './primitive.js';

/** Local-only provenance of an uncertain scroll. Never serialized on the wire; it
 * does not say whether Chrome performed the effect. The first observed cause wins. */
export const scrollEffectCauses = ['local-timeout', 'send-failed', 'disconnected', 'invalid-reply', 'remote-refusal'] as const;
export type ScrollEffectCause = typeof scrollEffectCauses[number];
const scrollFailures = new WeakMap<ConnectorError, ScrollEffectCause>();
export function markScrollEffectFailure(error: unknown, method: unknown, cause: unknown): void {
    if (method === 'dom.scroll' && error instanceof ConnectorError && error.code === 'effect-unknown' &&
        typeof cause === 'string' && (scrollEffectCauses as readonly string[]).includes(cause) && !scrollFailures.has(error))
        scrollFailures.set(error, cause as ScrollEffectCause);
}
export function scrollEffectCause(error: unknown): ScrollEffectCause | undefined {
    return error instanceof ConnectorError ? scrollFailures.get(error) : undefined;
}

export function validConnectorUpgrade(request: Pick<IncomingMessage, 'url' | 'headers' | 'rawHeaders'>, remote: string | undefined, discovery: Discovery, slot: number): boolean {
    const count = (header: string) => request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i]!.toLowerCase() === header).length;
    return remote === '127.0.0.1' && request.url === socketPath && request.headers.host === `127.0.0.1:${slotPort(discovery, slot)}` &&
        request.headers.origin === `chrome-extension://${discovery.extensionId}` && count('host') === 1 && count('origin') === 1;
}
export interface ConnectorHost {
    slot: number;
    ready(deadline: number, signal?: AbortSignal): Promise<Challenge>;
    /** Validated by the host's contract set. */
    request(command: Command, capture?: CapturedObservationPolicy, present?: (stage: HumanPresentationEvent['stage']) => void): Promise<Reply>;
    /** Reserved lane only; N5 adds its pinned handshake above bridge auth. */
    credentialExchange(value: unknown, deadline: number, signal?: AbortSignal): Promise<unknown>;
    /** Ordinary listeners only (createConnectorHost always provides them; a credential-lane
     * stand-in may omit them). Extension-tier admission spans of operations on this listener
     * (negotiated `hotels.admission-events.v1`). */
    onAdmission?(listener: (event: AdmissionEvent) => void): () => void;
    /** The `primitive` method (negotiated `browser-primitives.v1`): the lane's one policy delivery. */
    primitivePolicy?(envelope: PolicyEnvelope, deadline: number): Promise<{accepted: boolean; code?: string}>;
    /** One primitive command frame; resolves with the raw reply frame, or `{lost: true}` when the browser connection ends first. */
    primitiveSend?(frame: CommandFrame): Promise<unknown>;
    onPrimitivePush?(listener: (push: PrimitivePush) => void): () => void;
    disconnect(): void;
    close(): Promise<void>;
}
/** What reached this listener while it waited for the extension, for the caller's connect trace.
 * `listen` once the port is bound; then every plain HTTP request (the extension's offscreen
 * availability probe), every accepted and every refused WebSocket upgrade, and every first frame
 * of an accepted socket (the extension transport's challenge). `ms` is the time since `listen`. */
export type ConnectorDial = {kind: 'listen'} | {kind: 'probe' | 'upgrade' | 'refused' | 'challenge'; ms: number};
/** A CLI owns only its listener. All admission/operation authority is in the
 * connector; possession of this port or a request ID grants no operation access. */
/** `contract`: the method table this host's requests are validated with. The default is the core
 * (`operation.*` only); a client of the incumbent build passes its compatibility set. */
export async function createConnectorHost(options: {discovery: Discovery; token: string; slot: number; hello: ClientHello; contract?: ContractSet; observe?(dial: ConnectorDial): void}): Promise<ConnectorHost> {
    const contract = options.contract ?? coreContract, {commandSchema, inputSchemas, methods, replyMatchesCommand, replySchema} = contract;
    const {discovery, token, slot, hello} = structuredClone({discovery: options.discovery, token: options.token, slot: options.slot, hello: options.hello});
    if (!validDiscovery(discovery) || !/^[a-f0-9]{64}$/.test(token)) throw new ConnectorError('invalid-input');
    const compatibility = negotiate(hello, discovery.connector);
    if (!compatibility.ok) throw new ConnectorError(compatibility.code);
    const port = slotPort(discovery, slot);
    let browser: WebSocket | undefined, challenge: Challenge | undefined, closed = false;
    const waiters = new Set<{resolve(c: Challenge): void; reject(error: ConnectorError): void}>();
    const pending = new Map<string, {command: Command; end: number; socket: WebSocket; presentation?: HumanPresentationEvent['stage']; present?: (stage: HumanPresentationEvent['stage']) => void; capture?: CapturedObservationPolicy; failureCause?: ScrollEffectCause; finish(reply?: Reply, error?: ConnectorError, cause?: ScrollEffectCause): void}>();
    let credentialPending: {finish(value?: unknown, error?: ConnectorError): void} | undefined;
    const credentialSlot = slotLane(slot) === 'credential';
    const admissionListeners = new Set<(event: AdmissionEvent) => void>(), pushListeners = new Set<(push: PrimitivePush) => void>();
    const primitivePending = new Map<string, (reply: unknown) => void>();
    let policyPending: ((result: {accepted: boolean; code?: string}) => void) | undefined;
    const primitives = !credentialSlot && hello.requiredCapabilities.includes(primitiveCapability);
    const failPending = (cause?: ScrollEffectCause) => {
        credentialPending?.finish(undefined, new ConnectorError('effect-unknown'));
        for (const finish of primitivePending.values()) finish({lost: true});
        primitivePending.clear();
        policyPending?.({accepted: false, code: 'epoch-lost'});
        for (const value of pending.values()) value.finish(undefined, new ConnectorError(methods[value.command.method]!.cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'network-error'), cause);
    };
    // Evidence only: an observer never fails, delays or changes the listener.
    let listening: number | undefined;
    const dial = (kind: 'probe' | 'upgrade' | 'refused' | 'challenge') => {
        if (listening === undefined) return;
        try { options.observe?.({kind, ms: Math.max(0, Math.round(performance.now() - listening))}); } catch { /* evidence only */ }
    };
    const listener = http.createServer((req, res) => { dial('probe'); req.resume(); res.writeHead(404, {'Cache-Control': 'no-store'}); res.end(); });
    listener.requestTimeout = 5000; listener.headersTimeout = 5000;
    const peers = new WebSocketServer({noServer: true, maxPayload: bounds.outboundBytes, perMessageDeflate: false});
    listener.on('upgrade', (req, socket, head) => {
        if (closed || peers.clients.size >= 4 || !validConnectorUpgrade(req, req.socket.remoteAddress, discovery, slot)) { dial('refused'); socket.destroy(); return; }
        dial('upgrade');
        peers.handleUpgrade(req, socket, head, ws => peers.emit('connection', ws));
    });
    peers.on('connection', (socket: WebSocket) => {
        let phase: 'challenge' | 'verifying' | 'proof' | 'ready' = 'challenge';
        let offered: Challenge | undefined, client: ClientProof | undefined;
        const timer = setTimeout(() => socket.terminate(), handshakeMs);
        socket.on('error', () => {});
        socket.on('close', () => {
            clearTimeout(timer);
            if (browser === socket) { browser = undefined; challenge = undefined; failPending('disconnected'); }
        });
        const live = () => !closed && socket.readyState === WebSocket.OPEN;
        const invalidReply = () => {
            if (phase !== 'ready' || browser !== socket) return;
            for (const entry of pending.values()) if (entry.command.method === 'dom.scroll') entry.failureCause ??= 'invalid-reply';
        };
        let framed = false;
        socket.on('message', (raw, binary) => {
            if (!framed) { framed = true; dial('challenge'); }
            void (async () => {
                if (!live() || binary) { if (binary) invalidReply(); throw new ConnectorError('invalid-input'); }
                let value: unknown;
                try { value = parseFrame(raw.toString(), phase === 'ready' ? bounds.outboundBytes : bounds.commandBytes); }
                catch (error) { invalidReply(); throw error; }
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
                const type = value && typeof value === 'object' && 'type' in value ? value.type : undefined;
                if (type === 'connector-admission') {
                    // Evidence only: never settles a request; ignored unless negotiated.
                    if (credentialSlot || !hello.requiredCapabilities.includes(admissionEventsCapability)) return;
                    const event = (value as {event?: unknown}).event as AdmissionEvent;
                    for (const listener of admissionListeners) try { listener(event); } catch { /* evidence only */ }
                    return;
                }
                if (primitives && (type === 'primitive-reply' || type === 'primitive-push' || type === 'primitive-policy-result')) {
                    const frame = value as {frame?: {id?: unknown}; push?: PrimitivePush; accepted?: unknown; code?: unknown};
                    if (type === 'primitive-push') { for (const listener of pushListeners) try { listener(frame.push!); } catch { /* listener isolation */ } return; }
                    if (type === 'primitive-policy-result') {
                        const finish = policyPending; policyPending = undefined;
                        finish?.({accepted: frame.accepted === true, ...typeof frame.code === 'string' ? {code: frame.code} : {}}); return;
                    }
                    // The client validates the reply against its command (primitives/wire.ts validReply).
                    const id = frame.frame?.id, finish = typeof id === 'string' ? primitivePending.get(id) : undefined;
                    if (finish) { primitivePending.delete(id as string); finish(frame.frame); }
                    return;
                }
                if (type === 'human-presentation') {
                    if (credentialSlot ||!hello.requiredCapabilities.includes(presentationEventsCapability) || !humanPresentationEventSchema.check(value)) return;
                    const request = pending.get(value.requestId), command = request?.command;
                    if (!request || !command || request.socket !== socket || Date.now() >= request.end || command.method !== 'human.wait' ||
                        value.owner.clientId !== command.owner.clientId || value.owner.operationId !== command.owner.operationId || value.owner.epoch !== command.owner.epoch) return;
                    if (value.stage === 'attempted' ? request.presentation !== undefined : request.presentation !== 'attempted') return;
                    request.presentation = value.stage;
                    try { request.present?.(value.stage); } catch { /* evidence cannot settle the request */ }
                    return;
                }
                if (heartbeatSchema.check(value)) { if (value.type === 'ping') socket.send(JSON.stringify({type: 'pong'})); return; }
                if (transportErrorSchema.check(value)) {
                    for (const valuePending of pending.values()) valuePending.finish(undefined, new ConnectorError(methods[valuePending.command.method]!.cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : value.code));
                    socket.terminate(); return;
                }
                if (credentialSlot && credentialPending) { credentialPending.finish(value); return; }
                if (!replySchema.check(value)) { invalidReply(); throw new ConnectorError('invalid-result'); }
                const request = pending.get(value.requestId);
                if (!request) return; // Late/cancelled replies never match another request.
                if (!replyMatchesCommand(value, request.command, request.capture) || value.observation !== undefined && !acceptsPresentationObservation(hello, discovery.connector.capabilities) ||
                    value.ok && value.cleanupObservation !== undefined && (credentialSlot || request.socket !== socket || Date.now() >= request.end || !hello.requiredCapabilities.includes(cleanupObservationCapability) || value.cleanupObservation.tabs !== undefined && !hello.requiredCapabilities.includes(cleanupTabsObservationCapability))) {
                    request.finish(undefined, new ConnectorError(methods[request.command.method]!.cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'invalid-result'), 'invalid-reply'); socket.terminate(); return;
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
        listening = performance.now();
        try { options.observe?.({kind: 'listen'}); } catch { /* evidence only */ }
    } catch (error) { await close(); throw error; } // Preserve EPERM for narrow environment approval.
    return {
        slot, close, disconnect: () => browser?.terminate(),
        onAdmission: listener => { admissionListeners.add(listener); return () => { admissionListeners.delete(listener); }; },
        onPrimitivePush: listener => { pushListeners.add(listener); return () => { pushListeners.delete(listener); }; },
        primitivePolicy: (envelope, deadline) => new Promise(resolve => {
            if (!primitives || policyPending || closed || !browser || browser.readyState !== WebSocket.OPEN) { resolve({accepted: false, code: primitives ? 'epoch-lost' : 'policy-invalid'}); return; }
            const timer = setTimeout(() => finish({accepted: false, code: 'epoch-lost'}), Math.max(1, deadline - Date.now()));
            const finish = (result: {accepted: boolean; code?: string}) => { clearTimeout(timer); if (policyPending === finish) policyPending = undefined; resolve(result); };
            policyPending = finish;
            browser.send(JSON.stringify({type: 'primitive-policy', envelope}), error => { if (error) finish({accepted: false, code: 'epoch-lost'}); });
        }),
        primitiveSend: frame => new Promise(resolve => {
            if (!primitives || closed || !browser || browser.readyState !== WebSocket.OPEN || primitivePending.has(frame.id) || primitivePending.size >= 64) { resolve({lost: true}); return; }
            // A frame's own timeout bounds the wait; the extension retires the command itself by then.
            const timer = setTimeout(() => finish({lost: true}), frame.timeoutMs + 5000);
            const finish = (reply: unknown) => { clearTimeout(timer); if (primitivePending.get(frame.id) === finish) primitivePending.delete(frame.id); resolve(reply); };
            primitivePending.set(frame.id, finish);
            browser.send(JSON.stringify({type: 'primitive-command', frame}), error => { if (error) finish({lost: true}); });
        }),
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
            if (!credentialSlot || credentialPending || pending.size) { reject(new ConnectorError('unauthorized-action')); return; }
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
        request: (original, capture, present) => new Promise<Reply>((resolve, reject) => {
            if (!commandSchema.check(original) || !inputSchemas[original.method]!.check(original.params)) { reject(new ConnectorError('invalid-input')); return; }
            const command = structuredClone(original);
            if (command.owner.clientId !== hello.clientId) { reject(new ConnectorError('ownership-mismatch')); return; }
            if (pending.has(command.requestId) || pending.size >= 64) { reject(new ConnectorError('buffer-exhausted')); return; }
            if (closed || !browser || browser.readyState !== WebSocket.OPEN) { reject(new ConnectorError('network-error')); return; }
            const end = Math.min(command.deadline, Date.now() + (command.timeoutMs ?? methods[command.method]!.defaultTimeoutMs));
            if (end <= Date.now()) { reject(new ConnectorError('timeout')); return; }
            const timer = setTimeout(() => entry.finish(undefined, new ConnectorError(methods[command.method]!.cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : command.method === 'operation.open' ? 'admission-timeout' : 'timeout'), 'local-timeout'), Math.max(1, end - Date.now()));
            const entry = {command, end, socket: browser, present, presentation: undefined as HumanPresentationEvent['stage'] | undefined, capture: capture && structuredClone(capture), failureCause: undefined as ScrollEffectCause | undefined, finish: (reply?: Reply, error?: ConnectorError, cause?: ScrollEffectCause) => {
                if (pending.get(command.requestId) !== entry) return;
                clearTimeout(timer); pending.delete(command.requestId);
                if (error) { markScrollEffectFailure(error, command.method, entry.failureCause ?? cause); reject(error); } else resolve(reply!);
            }};
            pending.set(command.requestId, entry);
            browser.send(JSON.stringify(command), error => { if (error) entry.finish(undefined, new ConnectorError(methods[command.method]!.cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'network-error'), 'send-failed'); });
        }),
    };
}
