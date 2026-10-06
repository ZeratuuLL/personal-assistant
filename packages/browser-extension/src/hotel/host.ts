import { hotelVersionProbes, hotelVersionReplyMatches, type HotelVersionProbe } from './version-probes.js';
import { validInstallationId, installationAckMatches, installationReplyMatches } from './installation-protocol.js';
import { marriottPublicPriceLimit, validMarriottPublicPriceRequest, marriottPublicPricesMatch, type MarriottPublicPriceRequest, type MarriottPublicPriceResult } from './providers/marriott/protocol.js';
import { ihgPriceResponseLimit, validIhgPriceRequest, ihgPriceResultMatchesRequest, type IhgPriceRequest, type IhgPriceResult } from './providers/ihg/protocol.js';
import { validHotelRecoveryRequest, validMarriottRecoveryOperation, recoveryResultMatchesRequest, clearRecoveryCredential, recoveryHumanTimeoutMs, type HotelRecoveryRequest, type HiltonRecoveryRequest, type IhgRecoveryRequest, type MarriottRecoveryOperation, type HiltonRecoveryResult, type HotelRecoveryScope, type HiltonRecoveryProgress } from './recovery-protocol.js';
import { validHiltonPriceRequest, priceResultMatchesRequest, priceResponseLimit, type HiltonPriceRequest, type HiltonPriceResult } from './providers/hilton/protocol.js';
import { marriottAccountProofLimit, marriottAccountProofBudgetMs, marriottAccountProofMarginMs, validMarriottAccountProofRequest, validMarriottAccountProofCommand, validMarriottAccountProofResult, type MarriottAccountProofCommand, type MarriottAccountProofRequest, type MarriottAccountProofResult } from './providers/marriott/account-protocol.js';
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { Connection } from '../install.js';
import { exactKeys } from '../protocol.js';
import { hotelProtocolVersion, hotelCapabilities, validHotelRequest, resultMatchesRequest, type HotelAccountRequest, type HotelAccountResult, type HotelProgress } from './protocol.js';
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
    recover(request: HiltonRecoveryRequest, signal: AbortSignal, onVerification?: (event: HiltonRecoveryProgress) => void): Promise<HiltonRecoveryResult>;
    recoverIhg?(request: IhgRecoveryRequest, signal: AbortSignal, onVerification?: (event: HiltonRecoveryProgress) => void): Promise<HiltonRecoveryResult>;
    recoverMarriott?(request: MarriottRecoveryOperation, signal: AbortSignal, onVerification?: (event: HiltonRecoveryProgress) => void): Promise<HiltonRecoveryResult>;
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
    let installationProbe: {
        id: string;
        socket: WebSocket;
        acknowledged: boolean;
        awaitingPong: boolean;
        pong: () => void;
        finish: (reason?: HotelHostError['reason'], installationId?: string) => void;
    } | undefined;
    // The live socket that answered the Hilton v12 probe; cleared on disconnect.
    let hiltonRecoveryReadySocket: WebSocket | undefined;
    type BrowserResult = MarriottAccountProofResult | MarriottPublicPriceResult | IhgPriceResult | HotelAccountResult | HiltonPriceResult | HiltonRecoveryResult;
    type PendingBase = {
        id: string;
        cancelReason?: 'cancelled' | 'timeout' | 'busy';
        cancelTimer?: ReturnType<typeof setTimeout>;
        finish: (error?: HotelHostError, result?: BrowserResult) => void;
        done: Promise<void>;
        renewDeadline: (ms: number) => void;
    };
    type Pending = PendingBase & ({
        kind: 'marriott-account-proof';
        request: MarriottAccountProofRequest;
    } | {
        kind: 'marriott-public-prices';
        request: MarriottPublicPriceRequest;
    } | {
        kind: 'ihg-prices';
        request: IhgPriceRequest;
    } | {
        kind: 'account';
        request: HotelAccountRequest;
        progress?: (event: HotelProgress) => void;
    } | {
        kind: 'prices';
        request: HiltonPriceRequest;
    } | {
        kind: 'recovery';
        request: HotelRecoveryScope;
        progress?: (event: HiltonRecoveryProgress) => void;
        verificationSeen: boolean;
    });
    let pending: Pending | undefined;
    let capabilityProbe: {
        operation: HotelVersionProbe;
        id: string;
        socket: WebSocket;
        awaitingPong: boolean;
        finish: (reason?: HotelHostError['reason']) => void;
    } | undefined;
    const transportBusy = () => !!(pending || installationProbe || capabilityProbe);
    const waiters = new Set<{
        resolve: () => void;
        reject: (error: HotelHostError) => void;
    }>();
    const fail = (reason: HotelHostError['reason'], finishPending = true) => {
        const error = new HotelHostError(reason);
        if (finishPending)
            pending?.finish(error);
        installationProbe?.finish(reason);
        if (capabilityProbe) {
            const policy = hotelVersionProbes[capabilityProbe.operation];
            capabilityProbe.finish(policy.disconnect === 'preserve' || reason === 'cancelled' || reason === 'busy' ? reason : 'update-required');
        }
        for (const waiter of [...waiters])
            waiter.reject(error);
    };
    const listener = http.createServer((request, response) => { request.resume(); response.writeHead(404, { 'Cache-Control': 'no-store' }); response.end(); });
    listener.requestTimeout = 5000;
    listener.headersTimeout = 5000;
    const peers = new WebSocketServer({ noServer: true, maxPayload: Math.max(priceResponseLimit, marriottPublicPriceLimit, ihgPriceResponseLimit) });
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
                fail(pending ? 'cleanup-failed' : terminalReason ?? 'connection-required');
            }
        });
        ws.on('message', raw => {
            let value: unknown;
            try {
                value = JSON.parse(raw.toString());
            }
            catch {
                ws.terminate();
                return;
            }
            // Preserve the old transport ceiling for every unrelated frame/kind.
            const frameBytes = Array.isArray(raw) ? raw.reduce((n, b) => n + b.length, 0) : raw.byteLength;
            if (frameBytes > priceResponseLimit + 8192) {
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
            if (pending?.kind === 'marriott-public-prices' && frameBytes > marriottPublicPriceLimit) {
                fail('invalid-response');
                ws.terminate();
                return;
            }
            if (pending?.kind === 'ihg-prices' && frameBytes > ihgPriceResponseLimit + 4096) {
                fail('invalid-response');
                ws.terminate();
                return;
            }
            if (pending?.kind === 'marriott-account-proof' && frameBytes > marriottAccountProofLimit + 4096) {
                fail('invalid-response');
                ws.terminate();
                return;
            }
            if (exactKeys(value, ['type']) && value.type === 'ping') {
                ws.send(JSON.stringify({ type: 'pong' }));
                return;
            }
            if (exactKeys(value, ['type']) && value.type === 'pong') {
                if (installationProbe?.socket === ws && installationProbe.awaitingPong)
                    installationProbe.pong();
                else if (capabilityProbe?.socket === ws && capabilityProbe.awaitingPong)
                    capabilityProbe.finish('update-required');
                return;
            }
            if (installationProbe?.socket === ws && value && typeof value === 'object' &&
                ((value as {
                    id?: unknown;
                }).id === installationProbe.id || ['hotel-installation', 'hotel-installation-ack'].includes(String((value as {
                    type?: unknown;
                }).type)))) {
                const probe = installationProbe;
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
            if (capabilityProbe?.socket === ws && value && typeof value === 'object' &&
                ((value as {
                    id?: unknown;
                }).id === capabilityProbe.id || (value as {
                    type?: unknown;
                }).type === hotelVersionProbes[capabilityProbe.operation].type)) {
                const probe = capabilityProbe;
                probe.finish(hotelVersionReplyMatches(value, probe.operation, probe.id) ? undefined : 'update-required');
                return;
            }
            const current = pending;
            if (!current)
                return;
            if (!value || typeof value !== 'object' || (value as {
                id?: unknown;
            }).id !== current.id)
                return;
            const message = value as Record<string, unknown>;
            if ((current.kind === 'recovery') && message.type === 'hotel-progress' && exactKeys(message, ['type', 'id', 'source', 'profile', 'event']) &&
                message.source === current.request.source && message.profile === current.request.profile && message.event === 'verification-ready') {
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
                message.source === current.request.source && message.profile === current.request.profile &&
                (message.event === 'login-required' || message.event === 'account-confirmation') && current.kind === 'account' && current.request.action !== 'check') {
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
            const retainedHumanTab = current.kind === 'account' && current.request.source === 'ihg' && message.humanTabRetained === true && message.cleanupComplete === false &&
                message.result && typeof message.result === 'object' && !['authenticated', 'cleanup-failed'].includes(String((message.result as HotelAccountResult).status));
            if (!exactKeys(message, ['type', 'id', 'source', 'profile', 'result', 'cleanupComplete', ...(retainedHumanTab ? ['humanTabRetained'] : [])]) || message.type !== 'hotel-result' ||
                message.source !== current.request.source || message.profile !== current.request.profile ||
                !(current.kind === 'marriott-account-proof' ? validMarriottAccountProofResult(message.result, current.request) : current.kind === 'marriott-public-prices' ? marriottPublicPricesMatch(message.result, current.request) : current.kind === 'ihg-prices' ? ihgPriceResultMatchesRequest(message.result, current.request) : current.kind === 'recovery' ? recoveryResultMatchesRequest(message.result, current.request) : current.kind === 'account' ? resultMatchesRequest(message.result as HotelAccountResult, current.request) : priceResultMatchesRequest(message.result, current.request)) || typeof message.cleanupComplete !== 'boolean' || current.kind === 'marriott-account-proof' && (message.result as MarriottAccountProofResult).cleanupComplete !== message.cleanupComplete) {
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
        const current = pending;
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
        if (pending) {
            const done = pending.done;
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
    const dispatchCommand = (kind: 'marriott-account-proof' | 'marriott-public-prices' | 'ihg-prices' | 'account' | 'prices' | 'recovery', request: MarriottAccountProofRequest | MarriottPublicPriceRequest | IhgPriceRequest | HotelAccountRequest | HiltonPriceRequest | HotelRecoveryRequest | MarriottRecoveryOperation, signal: AbortSignal, timeout?: number, onProgress?: ((event: HotelProgress) => void) | ((event: HiltonRecoveryProgress) => void)) => new Promise<BrowserResult>((resolve, reject) => {
        if (!validRequest(kind, request)) {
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
        const id = randomBytes(16).toString('hex');
        let finishDone!: () => void;
        const done = new Promise<void>(r => { finishDone = r; });
        const abort = () => cancel('cancelled');
        let timer = setTimeout(() => cancel('timeout'), timeout ?? (kind === 'marriott-account-proof' ? 70000 : kind === 'ihg-prices' ? 165000 : kind === 'marriott-public-prices' ? ((request as MarriottPublicPriceRequest).roomPoints ? 130000 : (request as MarriottPublicPriceRequest).rates ? 100000 : 75000) : kind === 'recovery' ? (request as HotelRecoveryRequest).automaticTimeoutMs : kind === 'prices' ? 255000 : request.action === 'check' ? 45000 : 15 * 60000 + 15000));
        const recoveryScope = kind === 'recovery' && (request as HotelRecoveryRequest | MarriottRecoveryOperation).source === 'marriott' ? { source: 'marriott' as const, profile: request.profile, salt: (request as MarriottRecoveryOperation).salt } : kind === 'recovery' ? { source: (request as HiltonRecoveryRequest | IhgRecoveryRequest).source, profile: request.profile, expected: { ...(request as HiltonRecoveryRequest | IhgRecoveryRequest).expected } } : undefined;
        const current: Pending = { id, done, renewDeadline: ms => { clearTimeout(timer); timer = setTimeout(() => cancel('timeout'), ms); }, ...(kind === 'marriott-account-proof' ? { kind, request: request as MarriottAccountProofRequest } : kind === 'marriott-public-prices' ? { kind, request: request as MarriottPublicPriceRequest } : kind === 'ihg-prices' ? { kind, request: request as IhgPriceRequest } : kind === 'recovery' ? { kind, request: recoveryScope!, progress: onProgress as ((event: HiltonRecoveryProgress) => void) | undefined, verificationSeen: false } : kind === 'account' ? { kind, request: request as HotelAccountRequest, progress: onProgress as ((event: HotelProgress) => void) | undefined } : { kind, request: request as HiltonPriceRequest }), finish: (error, result) => {
                if (pending !== current)
                    return;
                pending = undefined;
                clearTimeout(timer);
                clearTimeout(current.cancelTimer);
                signal.removeEventListener('abort', abort);
                finishDone();
                if (error)
                    reject(error);
                else
                    resolve(result!);
            } };
        pending = current;
        signal.addEventListener('abort', abort, { once: true });
        try {
            browser.send(JSON.stringify({ type: 'hotel-command', id, request }), error => { if (error)
                current.finish(new HotelHostError('cleanup-failed')); });
        }
        catch {
            current.finish(new HotelHostError('cleanup-failed'));
        }
    });
    const validRequest = (kind: Parameters<typeof dispatchCommand>[0], request: Parameters<typeof dispatchCommand>[1]): boolean => kind === 'marriott-account-proof' ? validMarriottAccountProofRequest(request) || validMarriottAccountProofCommand(request) : kind === 'marriott-public-prices' ? validMarriottPublicPriceRequest(request) : kind === 'ihg-prices' ? validIhgPriceRequest(request) : kind === 'recovery' ? (request as {
        source?: unknown;
    }).source === 'marriott' ? validMarriottRecoveryOperation(request) : validHotelRecoveryRequest(request) : kind === 'account' ? validHotelRequest(request) : validHiltonPriceRequest(request);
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
            if (installationProbe !== probe)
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
                if (installationProbe !== probe)
                    return;
                installationProbe = undefined;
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
        installationProbe = probe;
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
            if (capabilityProbe !== probe)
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
                if (capabilityProbe !== probe)
                    return;
                capabilityProbe = undefined;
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
        capabilityProbe = probe;
        signal.addEventListener('abort', abort, { once: true });
        try {
            socket.send(JSON.stringify({ type: policy.type, id }), error => { if (error)
                probe.finish(policy.sendFailure); });
        }
        catch {
            probe.finish(policy.sendFailure);
        }
    });
    const ensureIhgAccount = (signal: AbortSignal) => ensureCapability('ihgAccount', signal);
    const ensureMarriottAccountProof = (signal: AbortSignal) => ensureCapability('marriottAccountProof', signal);
    const ensureHiltonRecovery = (signal: AbortSignal) => ensureCapability('hiltonRecovery', signal);
    const ensureMarriottPublicPrices = (signal: AbortSignal) => ensureCapability('marriottPublicPrices', signal);
    const ensureIhgPrices = (signal: AbortSignal) => ensureCapability('ihgPrices', signal);
    const run = async (...args: Parameters<typeof dispatchCommand>): Promise<BrowserResult> => {
        const [kind, request, signal] = args, runStarted = Date.now();
        try {
            // Validate input before either probe can produce transport activity.
            if (!validRequest(kind, request))
                throw new HotelHostError('invalid-response');
            const selected = browser;
            if (options.expectedInstallationId !== undefined)
                await installation(signal, options.expectedInstallationId);
            if ((kind === 'account' || kind === 'recovery') && request.source === 'ihg')
                await ensureIhgAccount(signal);
            // Probe at most once per live socket. A reconnect re-probes, and the probe's
            // elapsed time is subtracted so the extension is never promised stale time.
            if (kind === 'recovery' && (request as {
                source?: unknown;
            }).source === 'hilton' && (hiltonRecoveryReadySocket !== browser || !browser)) {
                const started = Date.now();
                await ensureHiltonRecovery(signal);
                const recovery = request as HiltonRecoveryRequest, left = Math.floor(recovery.automaticTimeoutMs - (Date.now() - started));
                if (left < 1000)
                    throw new HotelHostError('timeout');
                recovery.automaticTimeoutMs = left;
            }
            // Hilton account commands (check, manual, attach) share the same inspection,
            // so they need the same versioned handshake; an older extension is refused before
            // dispatch. Cached per live socket like recovery; the probe's time is taken
            // from the caller's command timeout.
            let accountTimeout = args[3];
            if (kind === 'account' && (request as {
                source?: unknown;
            }).source === 'hilton' && (hiltonRecoveryReadySocket !== browser || !browser)) {
                const started = Date.now();
                await ensureHiltonRecovery(signal);
                const total = accountTimeout ?? ((request as HotelAccountRequest).action === 'check' ? 45000 : 15 * 60000 + 15000), left = Math.floor(total - (Date.now() - started));
                if (left < 1000)
                    throw new HotelHostError('timeout');
                accountTimeout = left;
            }
            if (browser !== selected)
                throw new HotelHostError('connection-required');
            if (kind === 'account' && accountTimeout !== args[3])
                return dispatchCommand(kind, request, signal, accountTimeout, args[4]);
            // Marriott proof: the command budget comes from the caller's timeout still
            // left right before dispatch, minus a transport margin, clamped to the
            // protocol maximum. Too little time is refused without dispatching, and the
            // host timer is exactly that remaining time.
            if (kind === 'marriott-account-proof') {
                const left = Math.floor((args[3] ?? 70000) - (Date.now() - runStarted));
                if (left - marriottAccountProofMarginMs < marriottAccountProofBudgetMs.min)
                    throw new HotelHostError('timeout');
                const command: MarriottAccountProofCommand = { ...(request as MarriottAccountProofRequest), budgetMs: Math.min(marriottAccountProofBudgetMs.max, left - marriottAccountProofMarginMs) };
                return dispatchCommand(kind, command, signal, left);
            }
            return dispatchCommand(...args);
        }
        finally {
            if (kind === 'recovery')
                clearRecoveryCredential(request);
        }
    };
    // A distinct per-operation probe rejects pre-0.1.31 bundles before tab creation.
    return { close, installation,
        prepareHiltonRecovery: signal => ensureHiltonRecovery(signal),
        prepareIhgAccount: signal => ensureIhgAccount(signal),
        marriottAccountProof: async (request, signal, timeout) => {
            if (!validMarriottAccountProofRequest(request))
                throw new HotelHostError('invalid-response');
            // The caller's timeout covers negotiation too: only the time actually left
            // after the version probe is passed on (run() subtracts its own probes).
            const started = Date.now(), total = timeout ?? 70000;
            const selected = browser;
            await ensureMarriottAccountProof(signal);
            if (browser !== selected)
                throw new HotelHostError('connection-required');
            return run('marriott-account-proof', request, signal, Math.floor(total - (Date.now() - started))) as Promise<MarriottAccountProofResult>;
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
            return run('recovery', request, signal, undefined, onVerification) as Promise<HiltonRecoveryResult>;
        },
        recoverIhg: (request, signal, onVerification) => {
            return run('recovery', request, signal, undefined, onVerification) as Promise<HiltonRecoveryResult>;
        },
        recoverMarriott: (request, signal, onVerification) => {
            return run('recovery', request, signal, undefined, onVerification) as Promise<HiltonRecoveryResult>;
        },
        search: (request, signal, timeout) => run('prices', request, signal, timeout) as Promise<HiltonPriceResult>,
        marriottPublicPrices: async (request, signal, timeout) => {
            if (!validMarriottPublicPriceRequest(request))
                throw new HotelHostError('invalid-response');
            const selected = browser;
            await ensureMarriottPublicPrices(signal);
            if (browser !== selected)
                throw new HotelHostError('connection-required');
            return run('marriott-public-prices', request, signal, timeout) as Promise<MarriottPublicPriceResult>;
        },
        ihgPrices: async (request, signal, timeout) => {
            if (!validIhgPriceRequest(request))
                throw new HotelHostError('invalid-response');
            const selected = browser;
            await ensureIhgPrices(signal);
            if (browser !== selected)
                throw new HotelHostError('connection-required');
            return run('ihg-prices', request, signal, timeout) as Promise<IhgPriceResult>;
        },
    };
}
