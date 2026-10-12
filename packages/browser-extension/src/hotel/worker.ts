import { acceptHotelCommand, type AcceptedHotelCommand } from './operations.js';
import { hotelVersionProbeReply } from './version-probes.js';
import { trackIhgHumanTabCreated } from './providers/ihg/ownership.js';
import { createInstallationReader, type InstallationStorage } from './installation.js';
import { validInstallationProbe, installationProtocolVersion } from './installation-protocol.js';
import { emptyMarriottPublicPrices } from './providers/marriott/protocol.js';
import { performMarriottPublicPriceSearch } from './providers/marriott/search.js';
import { clearRecoveryCredential } from './recovery-protocol.js';
import { performHiltonRecovery } from './providers/hilton/recovery.js';
import { performIhgRecovery } from './providers/ihg/recovery.js';
import { performMarriottRecovery } from './providers/marriott/recovery.js';
import { performHiltonPriceSearch, emptyPriceResult } from './providers/hilton/search.js';
import { emptyIhgPriceResult } from './providers/ihg/protocol.js';
import { performIhgPriceSearch } from './providers/ihg/search.js';
import { emptyMarriottAccountProof } from './providers/marriott/account-protocol.js';
import { performMarriottAccountProof } from './providers/marriott/account.js';
import { exactKeys } from '../protocol.js';
import { validHotelBridgeWake } from './bridge-wakeup-protocol.js';
import { hotelCapabilities, hotelProtocolVersion } from './protocol.js';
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
importScripts('hotel-injections.js'); // C1b-1 lease (Ruling 7 item 5): the packaged, frozen injection set, loaded synchronously before connector initialization.
let socket: WebSocket | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
let ready = false, fastReconnect = 0;
let readInstallation: (() => Promise<string>) | undefined;
type Operation = {
    id: string;
    controller: AbortController;
};

let active: Operation | undefined;
let creatingWakeup: Promise<void> | undefined;
const badge = (text: string) => { void chrome.action.setBadgeText({ text }).catch(() => { }); };
const clearRequestCredential = (request: unknown) => { clearRecoveryCredential(request); };
// Parse the socket frame synchronously elsewhere. This async function never retains
// the raw frame/event string while waiting for a human verification step.
// Browser-only execution registry: contracts above never import page/flow code.
function execute(command: AcceptedHotelCommand, signal: AbortSignal, notify: (event: 'login-required' | 'account-confirmation' | 'verification-ready') => void) {
    switch (command.kind) {
        case 'marriott-account-proof': return performMarriottAccountProof(command.request, chrome, signal).then(result => ({ result, cleanupComplete: result.cleanupComplete }));
        case 'marriott-public-prices': return performMarriottPublicPriceSearch(command.request, chrome, signal);
        case 'prices': return performHiltonPriceSearch(command.request, chrome, signal);
        case 'ihg-prices': return performIhgPriceSearch(command.request, chrome, signal);
        case 'account': return performHotelAccount(command.request, chrome, signal, notify);
        case 'recovery':
            switch (command.request.source) {
                case 'hilton': return performHiltonRecovery(command.request, chrome, signal, notify);
                case 'ihg': return performIhgRecovery(command.request, chrome, signal, notify);
                case 'marriott': return performMarriottRecovery(command.request, chrome, signal, notify);
            }
    }
}
// Busy, unexpected exceptions, and invalid flow results have different wire
// meanings. Keep these branches explicit, including IHG's phase and cleanup.
function failedResult(command: AcceptedHotelCommand, branch: 'busy' | 'catch' | 'invalid', cleanupComplete = false): Awaited<ReturnType<typeof execute>>['result'] {
    switch (command.kind) {
        case 'marriott-account-proof': return emptyMarriottAccountProof(command.request, branch === 'invalid' ? 'invalid-response' : 'cleanup-failed', branch === 'invalid' && cleanupComplete);
        case 'marriott-public-prices': return emptyMarriottPublicPrices(command.request, branch === 'busy' ? 'browser-required' : 'site-changed');
        case 'prices': return emptyPriceResult(command.request, branch === 'busy' ? 'browser-required' : 'site-changed');
        case 'ihg-prices': return emptyIhgPriceResult(command.request, branch === 'busy' ? 'browser-required' : branch === 'catch' ? 'cleanup-failed' : 'site-changed', branch === 'busy' ? 'initialization' : 'cleanup');
        default: return { status: branch === 'busy' ? 'browser-required' : 'site-changed' };
    }
}
async function dispatch(current: WebSocket, operation: Operation, command: AcceptedHotelCommand): Promise<void> {
    const { request } = command, scope = { source: request.source, profile: request.profile };
    const notify = (event: 'login-required' | 'account-confirmation' | 'verification-ready') => {
        if (event === 'verification-ready') clearRequestCredential(request);
        if (socket !== current || current.readyState !== WebSocket.OPEN) throw new Error('disconnected');
        current.send(JSON.stringify({ type: 'hotel-progress', id: operation.id, ...scope, event }));
        badge('USER');
    };
    try {
        const outcome = await execute(command, operation.controller.signal, notify);
        // Account flow retains its existing host-side final validation. Other
        // flows are checked here too using the scope captured before execution.
        if (command.kind !== 'account' && !command.matches(outcome.result)) outcome.result = failedResult(command, 'invalid', outcome.cleanupComplete);
        if (socket === current && current.readyState === WebSocket.OPEN) current.send(JSON.stringify({ type: 'hotel-result', id: operation.id, ...scope, ...outcome }));
    } catch {
        if (socket === current && current.readyState === WebSocket.OPEN) current.send(JSON.stringify({ type: 'hotel-result', id: operation.id, ...scope, result: failedResult(command, 'catch'), cleanupComplete: false }));
    } finally {
        clearRequestCredential(request);
        if (active === operation) { active = undefined; badge(ready ? 'ON' : 'OFF'); }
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
        const command = exactKeys(message, ['type', 'id', 'request']) && message.type === 'hotel-command' && typeof message.id === 'string' && /^[a-f0-9]{32}$/.test(message.id)
            ? acceptHotelCommand(message.request) : null;
        if (!command) {
            if (message && typeof message === 'object') clearRequestCredential((message as { request?: unknown }).request);
            return;
        }
        const id = (message as { id: string }).id, { request } = command;
        const scope = { source: request.source, profile: request.profile };
        // Do not let a second request claim the current operation's cleanup state.
        if (active) {
            current.send(JSON.stringify({ type: 'hotel-result', id, ...scope, result: failedResult(command, 'busy'), cleanupComplete: false }));
            clearRequestCredential(request);
            return;
        }
        const operation = { id, controller: new AbortController() };
        active = operation;
        badge('RUN');
        void dispatch(current, operation, command);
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
