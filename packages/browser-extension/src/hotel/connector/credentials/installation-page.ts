/** Fixed, non-web-accessible installation page (Ruling 5 Q1). A relay only:
 * it reads the listener port from the per-installation listener file, opens the
 * installer-owned loopback socket and forwards opaque string frames between it
 * and the connector service worker (`runtime.connect`, fixed port name).
 *
 * It imports nothing but page-safe constants: it never reads the capability
 * file, identity, pins or `hotelInstallationIdV1`, and never touches storage, so
 * first installation runs only in the one service-worker module instance. No
 * URL parameters are read; nothing is logged. */
import {installationFrameBytes, installationListenerFile, installationPortName, installationSocketPath} from './installation-constants.js';

export interface PagePort {
    postMessage(message: unknown): void;
    disconnect(): void;
    onMessage: {addListener(listener: (message: unknown) => void): void};
    onDisconnect: {addListener(listener: () => void): void};
}
export interface PageSocket {
    readonly readyState: number;
    send(data: string): void;
    close(): void;
    addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: {data?: unknown}) => void): void;
}
export interface PageEnvironment {
    runtime: {getURL(path: string): string; connect(info: {name: string}): PagePort};
    fetch(url: string, init: {cache: 'no-store'; credentials: 'omit'; redirect: 'error'}): Promise<{ok: boolean; text(): Promise<string>}>;
    openSocket(url: string): PageSocket;
    topLevel: boolean;
    status(text: 'Installing…' | 'Installation step ended. Return to the installer.' | 'Installation step failed. Return to the installer.'): void;
    /** Closes this page's own tab; a failed step stays open so the human sees it. */
    close(): void;
}
const bounded = (value: unknown): value is string => typeof value === 'string' && new TextEncoder().encode(value).byteLength <= installationFrameBytes;
export async function runInstallationPage(env: PageEnvironment): Promise<'relaying' | 'refused'> {
    const fail = () => { env.status('Installation step failed. Return to the installer.'); return 'refused' as const; };
    if (!env.topLevel) return fail();
    let port: number;
    try {
        const response = await env.fetch(env.runtime.getURL(installationListenerFile), {cache: 'no-store', credentials: 'omit', redirect: 'error'});
        const text = await response.text();
        if (!response.ok || text.length > 256) return fail();
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== 'port,version' ||
            (value as {version: unknown}).version !== 1) return fail();
        port = (value as {port: number}).port;
        if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) return fail();
    } catch { return fail(); }
    env.status('Installing…');
    const worker = env.runtime.connect({name: installationPortName});
    const socket = env.openSocket(`ws://127.0.0.1:${port}${installationSocketPath}`);
    let ended = false, opened = false;
    const pending: string[] = [];
    const end = (ok: boolean) => {
        if (ended) return;
        ended = true;
        try { socket.close(); } catch { /* closed */ }
        try { worker.disconnect(); } catch { /* closed */ }
        if (!ok) { fail(); return; }
        env.status('Installation step ended. Return to the installer.');
        env.close();
    };
    let completed = false;
    worker.onMessage.addListener(message => {
        if (ended) return;
        if (!bounded(message)) { end(false); return; }
        if (opened) { try { socket.send(message); } catch { end(false); } } else if (pending.length < 8) pending.push(message); else end(false);
    });
    worker.onDisconnect.addListener(() => { completed = true; setTimeout(() => end(true), 0); });
    socket.addEventListener('open', () => { opened = true; for (const message of pending.splice(0)) socket.send(message); });
    socket.addEventListener('message', event => {
        if (ended) return;
        if (!bounded(event.data)) { end(false); return; }
        // Chrome throws on a disconnected port; the exchange is over either way.
        try { worker.postMessage(event.data); } catch { end(false); }
    });
    socket.addEventListener('error', () => end(false));
    socket.addEventListener('close', () => end(completed));
    return 'relaying';
}
declare const chrome: {runtime?: {id?: string; getURL(path: string): string; connect(info: {name: string}): PagePort};
    tabs?: {getCurrent(callback: (tab?: {id?: number}) => void): void; remove(tabId: number): Promise<void>}} | undefined;
if (typeof chrome !== 'undefined' && chrome?.runtime?.id && typeof document !== 'undefined') {
    const output = document.getElementById('status');
    void runInstallationPage({
        runtime: chrome.runtime, topLevel: window.top === window,
        fetch: (url, init) => fetch(url, init), openSocket: url => new WebSocket(url) as unknown as PageSocket,
        status: text => { if (output) output.textContent = text; },
        close: () => chrome.tabs?.getCurrent(tab => { if (tab?.id !== undefined) chrome.tabs!.remove(tab.id).catch(() => {}); }),
    });
}
