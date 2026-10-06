import { hotelVersionProbeReply } from './version-probes.js';
import { trackIhgHumanTabCreated } from './providers/ihg/ownership.js';
import { createInstallationReader, type InstallationStorage } from './installation.js';
import { validInstallationProbe, installationProtocolVersion } from './installation-protocol.js';
import { validMarriottPublicPriceRequest, marriottPublicPricesMatch, emptyMarriottPublicPrices, type MarriottPublicPriceRequest } from './providers/marriott/protocol.js';
import { performMarriottPublicPriceSearch } from './providers/marriott/search.js';
import { validHotelRecoveryRequest, validHiltonRecoveryRequest, validIhgRecoveryRequest, validMarriottRecoveryOperation, recoveryResultMatchesRequest, clearRecoveryCredential, type HotelRecoveryRequest, type MarriottRecoveryOperation } from './recovery-protocol.js';
import { performHiltonRecovery } from './providers/hilton/recovery.js';
import { performIhgRecovery } from './providers/ihg/recovery.js';
import { performMarriottRecovery } from './providers/marriott/recovery.js';
import { validHiltonPriceRequest, priceResultMatchesRequest, type HiltonPriceRequest } from './providers/hilton/protocol.js';
import { performHiltonPriceSearch, emptyPriceResult } from './providers/hilton/search.js';
import { validIhgPriceRequest, ihgPriceResultMatchesRequest, emptyIhgPriceResult, type IhgPriceRequest } from './providers/ihg/protocol.js';
import { performIhgPriceSearch } from './providers/ihg/search.js';
import { validMarriottAccountProofCommand, validMarriottAccountProofResult, emptyMarriottAccountProof, type MarriottAccountProofRequest } from './providers/marriott/account-protocol.js';
import { performMarriottAccountProof } from './providers/marriott/account.js';
import { exactKeys } from '../protocol.js';
import { validHotelBridgeWake } from './bridge-wakeup-protocol.js';
import { hotelCapabilities, hotelProtocolVersion, validHotelRequest, type HotelAccountRequest } from './protocol.js';
import { performHotelAccount } from './flow.js';
import { type HotelBrowserApi } from './runtime.js';
declare function importScripts(...urls: string[]): void;
declare const BRIDGE: {
    url: string;
    token: string;
};
type Event<T> = {
    addListener(callback: T): void;
};
declare const chrome: HotelBrowserApi & {
    storage: {
        local: InstallationStorage;
    };
    runtime: HotelBrowserApi['runtime'] & {
        id: string;
        onInstalled: Event<() => void>;
        onStartup: Event<() => void>;
        getContexts?(filter: {
            contextTypes: [
                'OFFSCREEN_DOCUMENT'
            ];
            documentUrls: [
                string
            ];
        }): Promise<unknown[]>;
    };
    action: {
        setBadgeText(value: {
            text: string;
        }): Promise<void>;
    };
    alarms: {
        get(name: string): Promise<unknown>;
        create(name: string, options: {
            periodInMinutes: number;
        } | {
            when: number;
        }): Promise<void>;
        clear(name: string): Promise<boolean>;
        onAlarm: Event<(alarm: {
            name: string;
        }) => void>;
    };
    offscreen?: {
        createDocument(options: {
            url: string;
            reasons: [
                'WORKERS'
            ];
            justification: string;
        }): Promise<void>;
    };
};
importScripts('config.js');
let socket: WebSocket | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
let ready = false, fastReconnect = 0;
let readInstallation: (() => Promise<string>) | undefined;
type Operation = {
    id: string;
    controller: AbortController;
};
type HotelRequest = MarriottAccountProofRequest | MarriottPublicPriceRequest | HotelAccountRequest | HiltonPriceRequest | IhgPriceRequest | HotelRecoveryRequest | MarriottRecoveryOperation;
let active: Operation | undefined;
let creatingWakeup: Promise<void> | undefined;
const badge = (text: string) => { void chrome.action.setBadgeText({ text }).catch(() => { }); };
const clearRequestCredential = (request: unknown) => { clearRecoveryCredential(request); };
// Parse the socket frame synchronously elsewhere. This async function never retains
// the raw frame/event string while waiting for a human verification step.
async function dispatch(current: WebSocket, operation: Operation, request: HotelRequest): Promise<void> {
    const scope = { source: request.source, profile: request.profile };
    // Classify before the flow clears credential fields, which would invalidate the shape.
    const recoveryScope = validMarriottRecoveryOperation(request) ? { source: 'marriott' as const, profile: request.profile, salt: request.salt } : validHotelRecoveryRequest(request) ? { source: request.source, profile: request.profile, expected: { ...request.expected } } : undefined;
    const notify = (event: 'login-required' | 'account-confirmation' | 'verification-ready') => {
        if (event === 'verification-ready')
            clearRequestCredential(request);
        if (socket !== current || current.readyState !== WebSocket.OPEN)
            throw new Error('disconnected');
        current.send(JSON.stringify({ type: 'hotel-progress', id: operation.id, ...scope, event }));
        badge('USER');
    };
    try {
        const outcome = validMarriottAccountProofCommand(request) ? await performMarriottAccountProof(request, chrome, operation.controller.signal).then(result => ({ result, cleanupComplete: result.cleanupComplete })) : validMarriottPublicPriceRequest(request) ? await performMarriottPublicPriceSearch(request, chrome, operation.controller.signal) : validHiltonRecoveryRequest(request) ? await performHiltonRecovery(request, chrome, operation.controller.signal, notify) : validIhgRecoveryRequest(request) ? await performIhgRecovery(request, chrome, operation.controller.signal, notify) : validMarriottRecoveryOperation(request) ? await performMarriottRecovery(request, chrome, operation.controller.signal, notify) :
            validHiltonPriceRequest(request) ? await performHiltonPriceSearch(request, chrome, operation.controller.signal) :
                validIhgPriceRequest(request) ? await performIhgPriceSearch(request, chrome, operation.controller.signal) :
                    await performHotelAccount(request as HotelAccountRequest, chrome, operation.controller.signal, notify);
        if (validMarriottAccountProofCommand(request) && !validMarriottAccountProofResult(outcome.result, request))
            outcome.result = emptyMarriottAccountProof(request, 'invalid-response', outcome.cleanupComplete);
        if (recoveryScope && !recoveryResultMatchesRequest(outcome.result, recoveryScope))
            outcome.result = { status: 'site-changed' };
        if (validMarriottPublicPriceRequest(request) && !marriottPublicPricesMatch(outcome.result, request))
            outcome.result = emptyMarriottPublicPrices(request, 'site-changed');
        if (validHiltonPriceRequest(request) && !priceResultMatchesRequest(outcome.result, request))
            outcome.result = emptyPriceResult(request, 'site-changed');
        if (validIhgPriceRequest(request) && !ihgPriceResultMatchesRequest(outcome.result, request))
            outcome.result = emptyIhgPriceResult(request, 'site-changed', 'cleanup');
        if (socket === current && current.readyState === WebSocket.OPEN)
            current.send(JSON.stringify({ type: 'hotel-result', id: operation.id, ...scope, ...outcome }));
    }
    catch {
        // Unknown exceptions are never serialized and cannot claim successful cleanup.
        const result = validMarriottAccountProofCommand(request) ? emptyMarriottAccountProof(request, 'cleanup-failed', false) : validMarriottPublicPriceRequest(request) ? emptyMarriottPublicPrices(request, 'site-changed') : validHiltonPriceRequest(request) ? emptyPriceResult(request, 'site-changed') : validIhgPriceRequest(request) ? emptyIhgPriceResult(request, 'cleanup-failed', 'cleanup') : { status: 'site-changed' };
        if (socket === current && current.readyState === WebSocket.OPEN)
            current.send(JSON.stringify({ type: 'hotel-result', id: operation.id, ...scope, result, cleanupComplete: false }));
    }
    finally {
        clearRequestCredential(request);
        if (active === operation) {
            active = undefined;
            badge(ready ? 'ON' : 'OFF');
        }
    }
}
function connect(): void {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING))
        return;
    const endpoint = new URL(BRIDGE.url);
    if (endpoint.protocol !== 'ws:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port || endpoint.username || endpoint.password || endpoint.hash || endpoint.search || endpoint.pathname !== '/browser' || !/^[a-f0-9]{64}$/.test(BRIDGE.token)) {
        badge('ERR');
        return;
    }
    const current = new WebSocket(BRIDGE.url);
    socket = current;
    ready = false;
    current.onopen = () => { current.send(JSON.stringify({ type: 'hello', token: BRIDGE.token, version: hotelProtocolVersion, capabilities: hotelCapabilities })); heartbeat = setInterval(() => { if (current.readyState === WebSocket.OPEN)
        current.send(JSON.stringify({ type: 'ping' })); }, 20000); };
    current.onclose = () => { if (socket !== current)
        return; if (ready)
        fastReconnect = 10; clearInterval(heartbeat); heartbeat = undefined; socket = undefined; ready = false; active?.controller.abort(); badge('OFF'); if (fastReconnect > 0) {
        fastReconnect--;
        setTimeout(connect, 500);
    } };
    current.onerror = () => badge('OFF');
    current.onmessage = event => {
        if (socket !== current || typeof event.data !== 'string' || event.data.length > 40960)
            return;
        let message: unknown;
        try {
            message = JSON.parse(event.data);
        }
        catch {
            return;
        }
        if (exactKeys(message, ['type']) && message.type === 'ready') {
            ready = true;
            badge(active ? 'RUN' : 'ON');
            return;
        }
        if (!ready)
            return;
        // Installation metadata is accessed only on an explicit host challenge. A
        // probe cannot create, inspect, navigate or close provider tabs.
        if (validInstallationProbe(message)) {
            const id = message.id;
            current.send(JSON.stringify({ type: 'hotel-installation-ack', id, version: installationProtocolVersion }));
            void Promise.resolve().then(() => {
                readInstallation ??= createInstallationReader(chrome.storage.local);
                return readInstallation();
            }).then(installationId => {
                if (socket === current && current.readyState === WebSocket.OPEN)
                    current.send(JSON.stringify({ type: 'hotel-installation', id, version: installationProtocolVersion, installationId }));
            }).catch(() => badge('ERR'));
            return;
        }
        const versionReply = hotelVersionProbeReply(message);
        if (versionReply) {
            current.send(JSON.stringify(versionReply));
            return;
        }
        if (exactKeys(message, ['type']) && message.type === 'ping') {
            current.send(JSON.stringify({ type: 'pong' }));
            return;
        }
        if (exactKeys(message, ['type', 'id']) && message.type === 'hotel-cancel' && message.id === active?.id) {
            active?.controller.abort();
            return;
        }
        if (!exactKeys(message, ['type', 'id', 'request']) || message.type !== 'hotel-command' || typeof message.id !== 'string' || !/^[a-f0-9]{32}$/.test(message.id) || (!validMarriottAccountProofCommand(message.request) && !validMarriottPublicPriceRequest(message.request) && !validHotelRequest(message.request) && !validHiltonPriceRequest(message.request) && !validIhgPriceRequest(message.request) && !validHotelRecoveryRequest(message.request) && !validMarriottRecoveryOperation(message.request))) {
            if (message && typeof message === 'object')
                clearRequestCredential((message as {
                    request?: unknown;
                }).request);
            return;
        }
        const { id, request } = message;
        const scope = { source: request.source, profile: request.profile };
        // Do not let a second request claim the current operation's cleanup state.
        if (active) {
            current.send(JSON.stringify({ type: 'hotel-result', id, ...scope, result: validMarriottAccountProofCommand(request) ? emptyMarriottAccountProof(request, 'cleanup-failed', false) : validMarriottPublicPriceRequest(request) ? emptyMarriottPublicPrices(request, 'browser-required') : validHiltonPriceRequest(request) ? emptyPriceResult(request, 'browser-required') : validIhgPriceRequest(request) ? emptyIhgPriceResult(request, 'browser-required', 'initialization') : { status: 'browser-required' }, cleanupComplete: false }));
            clearRequestCredential(request);
            return;
        }
        const operation = { id, controller: new AbortController() };
        active = operation;
        badge('RUN');
        void dispatch(current, operation, request);
    };
}
async function ensureBridgeWakeup(): Promise<void> {
    if (!chrome.offscreen || !chrome.runtime.getContexts)
        return;
    if (creatingWakeup)
        return creatingWakeup;
    creatingWakeup = (async () => {
        const path = 'bridge-wakeup.html', url = chrome.runtime.getURL(path);
        const contexts = await chrome.runtime.getContexts!({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
        if (!contexts.length)
            await chrome.offscreen!.createDocument({ url: path, reasons: ['WORKERS'], justification: 'Run a hidden worker that detects the per-operation localhost hotel bridge without opening a tab.' });
    })();
    try {
        await creatingWakeup;
    }
    finally {
        creatingWakeup = undefined;
    }
}
async function activate() {
    connect();
    if (!await chrome.alarms.get('hotel-reconnect'))
        await chrome.alarms.create('hotel-reconnect', { periodInMinutes: 0.5 });
    await ensureBridgeWakeup();
}
chrome.tabs?.onCreated?.addListener(tab => { void trackIhgHumanTabCreated(chrome, tab).catch(() => { }); });
chrome.runtime.onMessage.addListener((message, sender) => {
    if (validHotelBridgeWake(message) && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('bridge-wakeup.html'))
        connect();
});
chrome.runtime.onInstalled.addListener(() => { void activate().catch(() => badge('ERR')); });
chrome.runtime.onStartup.addListener(() => { void activate().catch(() => badge('ERR')); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'hotel-reconnect')
    void activate().catch(() => { }); });
void activate().catch(() => badge('ERR'));
