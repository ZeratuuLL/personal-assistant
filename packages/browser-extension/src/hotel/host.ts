import { hotelOperations, hotelFrameLimit, hotelPayloadLimit, type AcceptedHotelOperation, type HotelOperationKind, type HotelOperationRequest } from './operations.js';
import { hotelVersionProbes, hotelVersionReplyMatches, type HotelVersionProbe } from './version-probes.js';
import { validInstallationId, installationAckMatches, installationReplyMatches } from './installation-protocol.js';
import { type MarriottPublicPriceRequest, type MarriottPublicPriceResult } from './providers/marriott/protocol.js';
import { type IhgPriceRequest, type IhgPriceResult } from './providers/ihg/protocol.js';
import { clearRecoveryCredential, recoveryHumanTimeoutMs, type HiltonRecoveryRequest, type IhgRecoveryRequest, type MarriottRecoveryOperation, type HotelRecoveryResult, type HotelRecoveryProgress } from './recovery-protocol.js';
import { type HiltonPriceRequest, type HiltonPriceResult } from './providers/hilton/protocol.js';
import { marriottAccountProofBudgetMs, marriottAccountProofMarginMs, validMarriottAccountProofRequest, type MarriottAccountProofCommand, type MarriottAccountProofRequest, type MarriottAccountProofResult } from './providers/marriott/account-protocol.js';
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { Connection } from '../install.js';
import { exactKeys } from '../protocol.js';
import { hotelProtocolVersion, hotelCapabilities, type HotelAccountRequest, type HotelAccountResult, type HotelProgress } from './protocol.js';
export class HotelHostError extends Error {
    constructor(readonly reason: 'busy' | 'connection-required' | 'update-required' | 'invalid-response' | 'cancelled' | 'timeout' | 'cleanup-failed', readonly stage: 'installation-probe' | 'ihg-price-probe' | null = null) { super(reason); }
}
export interface HotelHost {
    installation?(signal: AbortSignal, expectedId?: string): Promise<string>;
    marriottPublicPrices(request: MarriottPublicPriceRequest, signal: AbortSignal, timeout?: number): Promise<MarriottPublicPriceResult>;
    ihgPrices?(request: IhgPriceRequest, signal: AbortSignal, timeout?: number): Promise<IhgPriceResult>;
    marriottAccountProof?(request: MarriottAccountProofRequest, signal: AbortSignal, timeout?: number): Promise<MarriottAccountProofResult>;
    wait(signal: AbortSignal, timeout?: number): Promise<void>;
    run(request: HotelAccountRequest, signal: AbortSignal, timeout?: number, onProgress?: (event: HotelProgress) => void): Promise<HotelAccountResult>;
    search(request: HiltonPriceRequest, signal: AbortSignal, timeout?: number): Promise<HiltonPriceResult>;
    recover(request: HiltonRecoveryRequest | IhgRecoveryRequest | MarriottRecoveryOperation, signal: AbortSignal, onVerification?: (event: HotelRecoveryProgress) => void): Promise<HotelRecoveryResult>;
    // Credential-free version probe; callers run it before arming suppression.
    // Credential-free Hilton recovery v12 probe; callers run it before dispatch.
    prepareHiltonRecovery?(signal: AbortSignal): Promise<void>;
    // Credential-free IHG account v12 probe; the credential worker runs it before
    // arming its single-attempt suppression, so a stale extension costs nothing.
    prepareIhgAccount?(signal: AbortSignal): Promise<void>;
    close(): Promise<void>;
}
export async function createHotelHost(connection: Pick<Connection, 'port' | 'token' | 'extensionId'>, options: {
    cleanupTimeoutMs?: number;
    expectedInstallationId?: string;
    probeTimeoutMs?: number;
    probeLivenessTimeoutMs?: number;
} = {}): Promise<HotelHost> {
    if (!Number.isInteger(connection.port) || connection.port < 1024 || connection.port > 65535 ||
        !/^[a-f0-9]{64}$/.test(connection.token) || !/^[a-p]{32}$/.test(connection.extensionId))
        throw new HotelHostError('invalid-response');
    if (options.expectedInstallationId !== undefined && !validInstallationId(options.expectedInstallationId))
        throw new HotelHostError('invalid-response');
    let browser: WebSocket | undefined, closed = false, closing: Promise<void> | undefined;
    let terminalReason: 'busy' | undefined;
    type InstallationProbe = {
        id: string;
        socket: WebSocket;
        acknowledged: boolean;
        awaitingPong: boolean;
        pong: () => void;
        finish: (reason?: HotelHostError['reason'], installationId?: string) => void;
    };
    // The live socket that answered the Hilton v12 probe; cleared on disconnect.
    let hiltonRecoveryReadySocket: WebSocket | undefined;
    type BrowserResult = MarriottAccountProofResult | MarriottPublicPriceResult | IhgPriceResult | HotelAccountResult | HiltonPriceResult | HotelRecoveryResult;
    type PendingBase = {
        matches(value: unknown): boolean;
        frameLimit: number;
        id: string;
        cancelReason?: 'cancelled' | 'timeout' | 'busy';
        cancelTimer?: ReturnType<typeof setTimeout>;
        finish: (error?: HotelHostError, result?: BrowserResult) => void;
        done: Promise<void>;
        renewDeadline: (ms: number) => void;
    };
    type Pending = PendingBase & { scope: { source: HotelOperationRequest['source']; profile: string } } & (
        { kind: 'account'; action: HotelAccountRequest['action']; progress?: (event: HotelProgress) => void } |
        { kind: 'recovery'; progress?: (event: HotelRecoveryProgress) => void; verificationSeen: boolean } |
        { kind: Exclude<HotelOperationKind, 'account' | 'recovery'> }
    );
    type CapabilityProbe = {
        operation: HotelVersionProbe;
        id: string;
        socket: WebSocket;
        awaitingPong: boolean;
        finish: (reason?: HotelHostError['reason']) => void;
    };
    type TransportSlot = { kind: 'operation'; value: Pending } | { kind: 'installation'; value: InstallationProbe } | { kind: 'capability'; value: CapabilityProbe };
    let slot: TransportSlot | undefined;
    const transportBusy = () => slot !== undefined;
    const waiters = new Set<{
        resolve: () => void;
        reject: (error: HotelHostError) => void;
    }>();
    const fail = (reason: HotelHostError['reason'], finishPending = true) => {
        const error = new HotelHostError(reason);
        const current = slot;
        if (current?.kind === 'operation') {
            if (finishPending) current.value.finish(error);
        } else if (current?.kind === 'installation') current.value.finish(reason);
        else if (current?.kind === 'capability') {
            const policy = hotelVersionProbes[current.value.operation];
            current.value.finish(policy.disconnect === 'preserve' || reason === 'cancelled' || reason === 'busy' ? reason : 'update-required');
        }
        for (const waiter of [...waiters])
            waiter.reject(error);
    };
    const listener = http.createServer((request, response) => { request.resume(); response.writeHead(404, { 'Cache-Control': 'no-store' }); response.end(); });
    listener.requestTimeout = 5000;
    listener.headersTimeout = 5000;
    const peers = new WebSocketServer({ noServer: true, maxPayload: hotelPayloadLimit });
    listener.on('upgrade', (request, socket, head) => {
        if (closed || request.url !== '/browser' || request.headers.host !== '127.0.0.1:' + connection.port ||
            request.headers.origin !== 'chrome-extension://' + connection.extensionId) {
            socket.destroy();
            return;
        }
        peers.handleUpgrade(request, socket, head, ws => peers.emit('connection', ws));
    });
    peers.on('connection', (ws: WebSocket) => {
        let authenticated = false;
        const helloTimer = setTimeout(() => ws.terminate(), 3000);
        helloTimer.unref();
        ws.on('error', () => { });
        ws.on('close', () => {
            clearTimeout(helloTimer);
            if (hiltonRecoveryReadySocket === ws)
                hiltonRecoveryReadySocket = undefined;
            if (browser === ws) {
                browser = undefined;
                fail(slot?.kind === 'operation' ? 'cleanup-failed' : terminalReason ?? 'connection-required');
            }
        });
        ws.on('message', raw => {
            const frameBytes = Array.isArray(raw) ? raw.reduce((n, b) => n + b.length, 0) : raw.byteLength;
            // Reject oversized pre-authentication input before parsing it. The
            // WebSocket parser's larger hard cap exists only so an authenticated
            // IHG aggregate result can reach the operation-specific check below.
            if (!authenticated && frameBytes > hotelFrameLimit) {
                ws.terminate();
                return;
            }
            let value: unknown;
            try {
                value = JSON.parse(raw.toString());
            }
            catch {
                ws.terminate();
                return;
            }
            const active = slot?.kind === 'operation' ? slot.value : undefined;
            // The larger parser ceiling is not a general transport allowance. Only the
            // final result envelope for the matching authenticated IHG price operation
            // may exceed the ordinary ceiling; hello, probes, progress, pings and every
            // Hilton/Marriott/account/recovery frame retain the old bound.
            const largeIhgResult = authenticated && browser === ws && active?.kind === 'ihg-prices' &&
                value && typeof value === 'object' && !Array.isArray(value) &&
                exactKeys(value as Record<string, unknown>, ['type', 'id', 'source', 'profile', 'result', 'cleanupComplete']) &&
                (value as { type?: unknown }).type === 'hotel-result' && (value as { id?: unknown }).id === active.id &&
                (value as { source?: unknown }).source === active.scope.source && (value as { profile?: unknown }).profile === active.scope.profile &&
                typeof (value as { cleanupComplete?: unknown }).cleanupComplete === 'boolean';
            if (frameBytes > (largeIhgResult ? active.frameLimit : hotelFrameLimit)) {
                if (browser === ws)
                    fail('invalid-response');
                ws.terminate();
                return;
            }
            if (!authenticated) {
                if (!value || typeof value !== 'object' || Array.isArray(value)) {
                    ws.terminate();
                    return;
                }
                const hello = value as Record<string, unknown>;
                if (hello.type !== 'hello' || typeof hello.token !== 'string' || !/^[a-f0-9]{64}$/.test(hello.token) ||
                    !timingSafeEqual(Buffer.from(hello.token), Buffer.from(connection.token))) {
                    ws.terminate();
                    return;
                }
                if (terminalReason) {
                    ws.terminate();
                    return;
                }
                if (browser) {
                    // A second token-authenticated installation makes selection ambiguous. Never
                    // adopt either peer again on this host; first await owned-operation cleanup.
                    terminalReason = 'busy';
                    fail('busy', false);
                    cancel('busy');
                    ws.terminate();
                    return;
                }
                if (!exactKeys(hello, ['type', 'token', 'version', 'capabilities']) || hello.version !== hotelProtocolVersion ||
                    JSON.stringify(hello.capabilities) !== JSON.stringify(hotelCapabilities)) {
                    fail('update-required');
                    ws.terminate();
                    return;
                }
                authenticated = true;
                clearTimeout(helloTimer);
                browser = ws;
                ws.send(JSON.stringify({ type: 'ready' }));
                for (const waiter of [...waiters])
                    waiter.resolve();
                return;
            }
            if (browser !== ws)
                return;
            if (active && frameBytes > active.frameLimit) {
                fail('invalid-response');
                ws.terminate();
                return;
            }
            if (exactKeys(value, ['type']) && value.type === 'ping') {
                ws.send(JSON.stringify({ type: 'pong' }));
                return;
            }
            if (exactKeys(value, ['type']) && value.type === 'pong') {
                if (slot?.kind === 'installation' && slot.value.socket === ws && slot.value.awaitingPong)
                    slot.value.pong();
                else if (slot?.kind === 'capability' && slot.value.socket === ws && slot.value.awaitingPong)
                    slot.value.finish('update-required');
                return;
            }
            if (slot?.kind === 'installation' && slot.value.socket === ws && value && typeof value === 'object' &&
                ((value as {
                    id?: unknown;
                }).id === slot.value.id || ['hotel-installation', 'hotel-installation-ack'].includes(String((value as {
                    type?: unknown;
                }).type)))) {
                const probe = slot.value;
                if (installationAckMatches(value, probe.id)) {
                    probe.acknowledged = true;
                    return;
                }
                if (installationReplyMatches(value, probe.id))
                    probe.finish(undefined, value.installationId);
                else
                    probe.finish('update-required');
                return;
            }
            if (slot?.kind === 'capability' && slot.value.socket === ws && value && typeof value === 'object' &&
                ((value as {
                    id?: unknown;
                }).id === slot.value.id || (value as {
                    type?: unknown;
                }).type === hotelVersionProbes[slot.value.operation].type)) {
                const probe = slot.value;
                probe.finish(hotelVersionReplyMatches(value, probe.operation, probe.id) ? undefined : 'update-required');
                return;
            }
            const current = slot?.kind === 'operation' ? slot.value : undefined;
            if (!current)
                return;
            if (!value || typeof value !== 'object' || (value as {
                id?: unknown;
            }).id !== current.id)
                return;
            const message = value as Record<string, unknown>;
            if ((current.kind === 'recovery') && message.type === 'hotel-progress' && exactKeys(message, ['type', 'id', 'source', 'profile', 'event']) &&
                message.source === current.scope.source && message.profile === current.scope.profile && message.event === 'verification-ready') {
                if (!current.cancelReason && !current.verificationSeen) {
                    current.verificationSeen = true;
                    current.renewDeadline((recoveryHumanTimeoutMs) + 10000);
                    try {
                        current.progress?.('verification-ready');
                    }
                    catch {
                        cancel('cancelled');
                    }
                }
                return;
            }
            if (message.type === 'hotel-progress' && exactKeys(message, ['type', 'id', 'source', 'profile', 'event']) &&
                message.source === current.scope.source && message.profile === current.scope.profile &&
                (message.event === 'login-required' || message.event === 'account-confirmation') && current.kind === 'account' && current.action !== 'check') {
                if (!current.cancelReason) {
                    try {
                        current.progress?.(message.event);
                    }
                    catch {
                        cancel('cancelled');
                    }
                }
                return;
            }
            const retainedHumanTab = current.kind === 'account' && current.scope.source === 'ihg' && message.humanTabRetained === true && message.cleanupComplete === false &&
                message.result && typeof message.result === 'object' && !['authenticated', 'cleanup-failed'].includes(String((message.result as HotelAccountResult).status));
            if (!exactKeys(message, ['type', 'id', 'source', 'profile', 'result', 'cleanupComplete', ...(retainedHumanTab ? ['humanTabRetained'] : [])]) || message.type !== 'hotel-result' ||
                message.source !== current.scope.source || message.profile !== current.scope.profile ||
                !current.matches(message.result) || typeof message.cleanupComplete !== 'boolean' || current.kind === 'marriott-account-proof' && (message.result as MarriottAccountProofResult).cleanupComplete !== message.cleanupComplete) {
                current.finish(new HotelHostError('invalid-response'));
                ws.terminate();
                return;
            }
            if (!message.cleanupComplete && !retainedHumanTab) {
                current.finish(new HotelHostError('cleanup-failed'));
                ws.terminate();
                return;
            }
            current.finish(current.cancelReason ? new HotelHostError(current.cancelReason) : undefined, message.result as BrowserResult);
        });
    });
    const cancel = (reason: 'cancelled' | 'timeout' | 'busy') => {
        const current = slot?.kind === 'operation' ? slot.value : undefined;
        if (!current || current.cancelReason)
            return;
        current.cancelReason = reason;
        if (browser?.readyState !== WebSocket.OPEN) {
            current.finish(new HotelHostError('cleanup-failed'));
            return;
        }
        browser.send(JSON.stringify({ type: 'hotel-cancel', id: current.id }));
        current.cancelTimer = setTimeout(() => { current.finish(new HotelHostError('cleanup-failed')); browser?.terminate(); }, options.cleanupTimeoutMs ?? 15000);
    };
    const close = () => closing ??= (async () => {
        if (closed)
            return;
        if (slot?.kind === 'operation') {
            const done = slot.value.done;
            cancel('cancelled');
            await done;
        }
        closed = true;
        fail('cancelled');
        for (const peer of peers.clients)
            peer.terminate();
        await new Promise<void>(resolve => peers.close(() => resolve()));
        listener.closeAllConnections();
        await new Promise<void>(resolve => listener.close(() => resolve()));
    })();
    try {
        await new Promise<void>((resolve, reject) => { listener.once('error', reject); listener.listen(connection.port, '127.0.0.1', () => { listener.off('error', reject); resolve(); }); });
    }
    catch {
        await close();
        throw new HotelHostError('busy');
    }
    const dispatchCommand = (accepted: AcceptedHotelOperation, signal: AbortSignal, timeout?: number, onProgress?: ((event: HotelProgress) => void) | ((event: HotelRecoveryProgress) => void)) => new Promise<BrowserResult>((resolve, reject) => {
        const { kind, request } = accepted;
        if (terminalReason) {
            reject(new HotelHostError(terminalReason));
            return;
        }
        if (signal.aborted || closed || closing) {
            reject(new HotelHostError('cancelled'));
            return;
        }
        if (transportBusy()) {
            reject(new HotelHostError('busy'));
            return;
        }
        if (browser?.readyState !== WebSocket.OPEN) {
            reject(new HotelHostError('connection-required'));
            return;
        }
        const id = randomBytes(16).toString('hex');
        let finishDone!: () => void;
        const done = new Promise<void>(r => { finishDone = r; });
        const abort = () => cancel('cancelled');
        let timer = setTimeout(() => cancel('timeout'), timeout ?? accepted.timeout);
        const current: Pending = { id, done, matches: accepted.matches, frameLimit: accepted.frameLimit, renewDeadline: ms => { clearTimeout(timer); timer = setTimeout(() => cancel('timeout'), ms); }, scope: { source: request.source, profile: request.profile }, ...(kind === 'recovery' ? { kind, progress: onProgress as ((event: HotelRecoveryProgress) => void) | undefined, verificationSeen: false } : kind === 'account' ? { kind, action: (request as HotelAccountRequest).action, progress: onProgress as ((event: HotelProgress) => void) | undefined } : { kind }), finish: (error, result) => {
                if (slot?.kind !== 'operation' || slot.value !== current)
                    return;
                slot = undefined;
                clearTimeout(timer);
                clearTimeout(current.cancelTimer);
                signal.removeEventListener('abort', abort);
                finishDone();
                if (error)
                    reject(error);
                else
                    resolve(result!);
            } };
        slot = { kind: 'operation', value: current };
        signal.addEventListener('abort', abort, { once: true });
        try {
            browser.send(JSON.stringify({ type: 'hotel-command', id, request }), error => { if (error)
                current.finish(new HotelHostError('cleanup-failed')); });
        }
        catch {
            current.finish(new HotelHostError('cleanup-failed'));
        }
    });
    const snapshot = <R extends HotelOperationRequest>(kind: HotelOperationKind, request: R): R => {
        if (!hotelOperations[kind].valid(request)) throw new HotelHostError('invalid-response');
        return structuredClone(request);
    };
    // Probes are transport-only, socket-bound and never infer a device-side pin.
    const installation = (signal: AbortSignal, expectedId?: string) => new Promise<string>((resolve, reject) => {
        if (expectedId !== undefined && !validInstallationId(expectedId)) {
            reject(new HotelHostError('invalid-response'));
            return;
        }
        if (terminalReason) {
            reject(new HotelHostError(terminalReason));
            return;
        }
        if (signal.aborted || closed || closing) {
            reject(new HotelHostError('cancelled'));
            return;
        }
        if (transportBusy()) {
            reject(new HotelHostError('busy'));
            return;
        }
        if (browser?.readyState !== WebSocket.OPEN) {
            reject(new HotelHostError('connection-required'));
            return;
        }
        const socket = browser, id = randomBytes(16).toString('hex');
        let livenessTimer: ReturnType<typeof setTimeout> | undefined;
        const abort = () => probe.finish('cancelled');
        const timer = setTimeout(() => {
            if (slot?.kind !== 'installation' || slot.value !== probe)
                return;
            probe.awaitingPong = true;
            livenessTimer = setTimeout(() => probe.finish('timeout'), options.probeLivenessTimeoutMs ?? 1000);
            try {
                socket.send(JSON.stringify({ type: 'ping' }), error => { if (error)
                    probe.finish('connection-required'); });
            }
            catch {
                probe.finish('connection-required');
            }
        }, options.probeTimeoutMs ?? 3000);
        const probe = { id, socket, finish: (reason?: HotelHostError['reason'], installationId?: string) => {
                if (slot?.kind !== 'installation' || slot.value !== probe)
                    return;
                slot = undefined;
                clearTimeout(timer);
                clearTimeout(livenessTimer);
                signal.removeEventListener('abort', abort);
                if (reason)
                    reject(new HotelHostError(reason, 'installation-probe'));
                else if (!validInstallationId(installationId))
                    reject(new HotelHostError('invalid-response', 'installation-probe'));
                else if ((expectedId !== undefined && installationId !== expectedId) || (options.expectedInstallationId !== undefined && installationId !== options.expectedInstallationId))
                    reject(new HotelHostError('connection-required'));
                else
                    resolve(installationId);
            }, acknowledged: false, awaitingPong: false, pong: () => { if (!probe.acknowledged)
                probe.finish('update-required'); } };
        slot = { kind: 'installation', value: probe };
        signal.addEventListener('abort', abort, { once: true });
        try {
            socket.send(JSON.stringify({ type: 'hotel-installation', id }), error => { if (error)
                probe.finish('connection-required'); });
        }
        catch {
            probe.finish('connection-required');
        }
    });
    // One active capability challenge shares the operation slot. Its closed policy
    // preserves the IHG liveness distinction and each operation's failure mapping.
    const ensureCapability = (operation: HotelVersionProbe, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
        if (terminalReason) {
            reject(new HotelHostError(terminalReason));
            return;
        }
        if (signal.aborted || closed || closing) {
            reject(new HotelHostError('cancelled'));
            return;
        }
        if (transportBusy()) {
            reject(new HotelHostError('busy'));
            return;
        }
        if (browser?.readyState !== WebSocket.OPEN) {
            reject(new HotelHostError('connection-required'));
            return;
        }
        const policy = hotelVersionProbes[operation], socket = browser, id = randomBytes(16).toString('hex');
        let livenessTimer: ReturnType<typeof setTimeout> | undefined;
        const abort = () => probe.finish('cancelled');
        const timer = setTimeout(() => {
            if (slot?.kind !== 'capability' || slot.value !== probe)
                return;
            if (!policy.liveness) {
                probe.finish('update-required');
                return;
            }
            probe.awaitingPong = true;
            livenessTimer = setTimeout(() => probe.finish('timeout'), options.probeLivenessTimeoutMs ?? 1000);
            try {
                socket.send(JSON.stringify({ type: 'ping' }), error => { if (error)
                    probe.finish('connection-required'); });
            }
            catch {
                probe.finish('connection-required');
            }
        }, policy.liveness ? (options.probeTimeoutMs ?? 3000) : 3000);
        const probe = { operation, id, socket, awaitingPong: false, finish: (reason?: HotelHostError['reason']) => {
                if (slot?.kind !== 'capability' || slot.value !== probe)
                    return;
                slot = undefined;
                clearTimeout(timer);
                clearTimeout(livenessTimer);
                signal.removeEventListener('abort', abort);
                if (reason) {
                    reject(new HotelHostError(reason, policy.stage));
                    return;
                }
                // Only Hilton caches readiness, and only on the exact still-live socket.
                if (operation === 'hiltonRecovery' && browser === socket && socket.readyState === WebSocket.OPEN)
                    hiltonRecoveryReadySocket = socket;
                resolve();
            } };
        slot = { kind: 'capability', value: probe };
        signal.addEventListener('abort', abort, { once: true });
        try {
            socket.send(JSON.stringify({ type: policy.type, id }), error => { if (error)
                probe.finish(policy.sendFailure); });
        }
        catch {
            probe.finish(policy.sendFailure);
        }
    });
    const run = async (kind: HotelOperationKind, original: HotelOperationRequest, signal: AbortSignal, timeout?: number, onProgress?: Parameters<typeof dispatchCommand>[3]): Promise<BrowserResult> => {
        const probeFirst = kind === 'marriott-account-proof' || kind === 'marriott-public-prices' || kind === 'ihg-prices';
        let runStarted = probeFirst ? 0 : Date.now();
        // Snapshot before any await. A caller cannot change the account, query,
        // credentials or requested budget while a capability probe is pending.
        let request = original;
        const credential = !probeFirst && original && typeof original === 'object' && 'credential' in original ? original.credential : undefined;
        try {
            // Validate input before either probe can produce transport activity.
            request = snapshot(kind, original);
            let command = hotelOperations[kind].accept(request);
            if (!command) throw new HotelHostError('invalid-response');
            if (probeFirst) {
                const started = Date.now(), selected = browser;
                await ensureCapability(command.probe!, signal);
                if (browser !== selected) throw new HotelHostError('connection-required');
                // Only proof charges this first version probe to the caller's timeout.
                // Price methods keep their independent negotiation allowance.
                if (command.kind === 'marriott-account-proof') timeout = Math.floor((timeout ?? command.timeout) - (Date.now() - started));
                runStarted = Date.now();
            }
            const selected = browser;
            if (options.expectedInstallationId !== undefined) await installation(signal, options.expectedInstallationId);
            let accountTimeout = timeout;
            if (command.probe === 'ihgAccount') await ensureCapability(command.probe, signal);
            // Account and recovery share the socket-cached probe but charge its
            // elapsed time to different budgets. The descriptor selects by source.
            if (command.probe === 'hiltonRecovery' && (hiltonRecoveryReadySocket !== browser || !browser)) {
                const started = Date.now();
                await ensureCapability(command.probe, signal);
                const total = command.kind === 'recovery' ? command.request.automaticTimeoutMs : accountTimeout ?? command.timeout;
                const left = Math.floor(total - (Date.now() - started));
                if (left < 1000) throw new HotelHostError('timeout');
                if (command.kind === 'recovery') command.request.automaticTimeoutMs = left;
                else accountTimeout = left;
            }
            if (browser !== selected)
                throw new HotelHostError('connection-required');
            if (command.kind === 'recovery' && command.timeout !== command.request.automaticTimeoutMs) {
                // The probe changed the request budget: validate it and refresh the
                // dispatch timeout while keeping the matching scope credential-free.
                command = hotelOperations.recovery.accept(command.request);
                if (!command) throw new HotelHostError('invalid-response');
            }
            if (kind === 'account' && accountTimeout !== timeout)
                return dispatchCommand(command, signal, accountTimeout, onProgress);
            // Marriott proof: the command budget comes from the caller's timeout still
            // left right before dispatch, minus a transport margin, clamped to the
            // protocol maximum. Too little time is refused without dispatching, and the
            // host timer is exactly that remaining time.
            if (command.kind === 'marriott-account-proof') {
                const left = Math.floor((timeout ?? command.timeout) - (Date.now() - runStarted));
                if (left - marriottAccountProofMarginMs < marriottAccountProofBudgetMs.min)
                    throw new HotelHostError('timeout');
                const proofCommand: MarriottAccountProofCommand = { ...command.request, budgetMs: Math.min(marriottAccountProofBudgetMs.max, left - marriottAccountProofMarginMs) };
                const derived = hotelOperations['marriott-account-proof'].accept(proofCommand);
                if (!derived) throw new HotelHostError('invalid-response');
                return dispatchCommand(derived, signal, left);
            }
            return dispatchCommand(command, signal, timeout, onProgress);
        }
        finally {
            if (kind === 'recovery') {
                clearRecoveryCredential(request);
                clearRecoveryCredential(original);
                clearRecoveryCredential({ credential });
            }
        }
    };
    // A distinct per-operation probe rejects pre-0.1.31 bundles before tab creation.
    return { close, installation,
        prepareHiltonRecovery: signal => ensureCapability('hiltonRecovery', signal),
        prepareIhgAccount: signal => ensureCapability('ihgAccount', signal),
        marriottAccountProof: async (request, signal, timeout) => {
            if (!validMarriottAccountProofRequest(request))
                throw new HotelHostError('invalid-response');
            return run('marriott-account-proof', request, signal, timeout) as Promise<MarriottAccountProofResult>;
        },
        wait: (signal, timeout = 35000) => new Promise<void>((resolve, reject) => {
            if (terminalReason) {
                reject(new HotelHostError(terminalReason));
                return;
            }
            if (signal.aborted || closed || closing) {
                reject(new HotelHostError('cancelled'));
                return;
            }
            if (browser?.readyState === WebSocket.OPEN) {
                resolve();
                return;
            }
            const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); waiters.delete(waiter); };
            const waiter = { resolve: () => { cleanup(); resolve(); }, reject: (error: HotelHostError) => { cleanup(); reject(error); } };
            const abort = () => waiter.reject(new HotelHostError('cancelled'));
            const timer = setTimeout(() => waiter.reject(new HotelHostError('connection-required')), timeout);
            waiters.add(waiter);
            signal.addEventListener('abort', abort, { once: true });
        }),
        run: (request, signal, timeout, onProgress) => run('account', request, signal, timeout, onProgress) as Promise<HotelAccountResult>,
        recover: (request, signal, onVerification) => {
            // The synchronous dispatcher serializes once; pending state contains scope only.
            // Scrub even validation/connection failures and never include requests in errors.
            return run('recovery', request, signal, undefined, onVerification) as Promise<HotelRecoveryResult>;
        },
        search: (request, signal, timeout) => run('prices', request, signal, timeout) as Promise<HiltonPriceResult>,
        marriottPublicPrices: (request, signal, timeout) => run('marriott-public-prices', request, signal, timeout) as Promise<MarriottPublicPriceResult>,
        ihgPrices: (request, signal, timeout) => run('ihg-prices', request, signal, timeout) as Promise<IhgPriceResult>,
    };
}
