// Synthetic harness for the installation-only pairing ingress. Everything is in
// memory or on 127.0.0.1 ephemeral ports: fake chrome.storage, fake runtime
// ports, the real listener library, the real page relay, and an in-process
// signed-worker endpoint built from the same bootstrap API. No Chrome, profile,
// extension directory, worker process or Keychain is touched.
import {WebSocket} from 'ws';
import {installationStorageKey, type InstallationStorage} from '../../src/hotel/installation.js';
import {beginPairing, finishPairing, pairingSignature, type PairingSession} from '../../src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore, LocalIdentity} from '../../src/hotel/connector/credentials/crypto.js';
import type {EndpointPin, PairingAcceptance, PairingOffer} from '../../src/hotel/connector/pairing.js';
import {InstallationIngress, type IngressPort, type InstallationIngressOptions} from '../../src/hotel/connector/credentials/installation-ingress.js';
import {installationCapabilityFile, installationPortName} from '../../src/hotel/connector/credentials/installation-constants.js';
import {openPairingIngress, type PairingIngress, type PairingIngressOptions} from '../../src/hotel/connector/release/pairing-ingress.js';
import {runInstallationPage, type PageSocket} from '../../src/hotel/connector/credentials/installation-page.js';

export const extensionId = 'abcdefghijklmnopabcdefghijklmnop';
export const pageUrl = `chrome-extension://${extensionId}/install.html`;
export const build = 'b'.repeat(64);
export const zero = '0'.repeat(64);

/** chrome.storage.local semantics: get(key) -> {key: value} or {}. Records every write. */
export function memoryStorage(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = structuredClone(initial);
    const writes: Record<string, unknown>[] = [];
    let failSet: ((items: Record<string, unknown>) => boolean) | undefined;
    const storage: InstallationStorage & {data: Record<string, unknown>; writes: typeof writes; failWhen(test?: (items: Record<string, unknown>) => boolean): void} = {
        data, writes,
        failWhen: test => { failSet = test; },
        get: async key => { await Promise.resolve(); return Object.hasOwn(data, key) ? {[key]: structuredClone(data[key])} : {}; },
        set: async items => { await Promise.resolve(); if (failSet?.(items)) throw new Error('synthetic write failure'); writes.push(structuredClone(items)); Object.assign(data, structuredClone(items)); },
    };
    return storage;
}
export const storedInstallationId = (storage: {data: Record<string, unknown>}) => storage.data[installationStorageKey];

export function memoryIdentityStore(): IdentityStore & {identity?: LocalIdentity; pin?: EndpointPin; failPin?: boolean} {
    const store: IdentityStore & {identity?: LocalIdentity; pin?: EndpointPin; failPin?: boolean} = {
        readIdentity: async () => structuredClone(store.identity), readPin: async () => structuredClone(store.pin),
        writeIdentity: async value => { store.identity = structuredClone(value); },
        writePin: async value => { if (store.failPin) throw new Error('synthetic pin write failure'); store.pin = structuredClone(value); },
    };
    return store;
}

type Sender = NonNullable<IngressPort['sender']>;
export const pageSender = (): Sender => ({id: extensionId, url: pageUrl, origin: `chrome-extension://${extensionId}`, frameId: 0, tab: {id: 7}});
/** A connected runtime port pair. Like Chrome, disconnect() fires onDisconnect only on the other end. */
export function portPair(sender: Sender = pageSender(), name = installationPortName) {
    const listeners = {page: {message: [] as ((m: unknown) => void)[], disconnect: [] as (() => void)[]}, worker: {message: [] as ((m: unknown) => void)[], disconnect: [] as (() => void)[]}};
    let open = true;
    const end = (side: 'page' | 'worker') => ({
        postMessage: (message: unknown) => { if (!open) throw new Error('disconnected'); const other = side === 'page' ? listeners.worker : listeners.page; setTimeout(() => { for (const l of other.message) l(message); }, 0); },
        disconnect: () => { if (!open) return; open = false; const other = side === 'page' ? listeners.worker : listeners.page; setTimeout(() => { for (const l of other.disconnect) l(); }, 0); },
        onMessage: {addListener: (l: (m: unknown) => void) => { listeners[side].message.push(l); }},
        onDisconnect: {addListener: (l: () => void) => { listeners[side].disconnect.push(l); }},
    });
    const worker: IngressPort = {name, sender, ...end('worker')};
    return {page: end('page'), worker, get open() { return open; }};
}

export interface Harness {
    listener: PairingIngress;
    storage: ReturnType<typeof memoryStorage>;
    connector: ReturnType<typeof memoryIdentityStore>;
    ingress: InstallationIngress;
    /** Frames observed on the loopback socket, both directions, as text. */
    wire: string[];
    /** Runs the real page relay against the listener with the given runtime port pair. */
    page(pair?: ReturnType<typeof portPair>): Promise<ReturnType<typeof portPair>>;
}
export async function harness(options: Partial<PairingIngressOptions> = {}, ingressOptions: Partial<InstallationIngressOptions> = {},
    shared?: {storage?: ReturnType<typeof memoryStorage>; connector?: ReturnType<typeof memoryIdentityStore>}): Promise<Harness> {
    const listener = await openPairingIngress({extensionId, expectedBuild: build, phase: 'pairing', installation: 'first-install', intent: 'pair',
        targetArtifact: build, transitionMarker: zero, ...options});
    const storage = shared?.storage ?? memoryStorage(), connector = shared?.connector ?? memoryIdentityStore();
    const ingress = new InstallationIngress({extensionId, pageUrl, build, storage, identityStore: connector,
        readConfig: async name => { const text = listener.files[name]; if (text === undefined) throw new Error('missing'); return text; }, ...ingressOptions});
    const wire: string[] = [];
    const page = async (pair = portPair()) => {
        if (!ingress.handleConnect(pair.worker)) throw new Error('ingress ignored the port');
        await runInstallationPage({
            runtime: {getURL: path => `chrome-extension://${extensionId}/${path}`, connect: () => pair.page},
            fetch: async url => { const name = url.split('/').pop()!; const text = listener.files[name]; return {ok: text !== undefined && name !== installationCapabilityFile, text: async () => text ?? ''}; },
            openSocket: url => {
                const ws = new WebSocket(url, {origin: `chrome-extension://${extensionId}`});
                ws.on('message', data => wire.push('L>C ' + data.toString()));
                const send = ws.send.bind(ws);
                (ws as unknown as {send(d: string): void}).send = (d: string) => { wire.push('C>L ' + d); send(d); };
                return ws as unknown as PageSocket;
            },
            topLevel: true, status: () => {}, close: () => {},
        });
        return pair;
    };
    return {listener, storage, connector, ingress, wire, page};
}

/** In-process signed-worker endpoint using the same bootstrap API as `--hotel-pairing`. */
export async function workerEndpoint(connectorOffer: PairingOffer, store = memoryIdentityStore()) {
    const authorization = {mode: 'trusted-deliberate-installation' as const, installationId: connectorOffer.endpoint.installationId};
    const session: PairingSession = await beginPairing(store, 'signed-worker', authorization, connectorOffer.bootstrapId);
    const workerSignature = await pairingSignature(session, connectorOffer);
    return {store, offer: session.offer, workerSignature,
        finish: (connectorSignature: string, replacePin = false): Promise<PairingAcceptance> => finishPairing(store, session, connectorOffer, connectorSignature, workerSignature, authorization, replacePin)};
}
/** Full driver sequence (N9a-5 shape): begin -> worker offer -> connector signature -> worker finish -> connector finish. */
export async function pairThrough(h: Harness, workerStore = memoryIdentityStore(), options: {expectedInstallationId?: string; replacePin?: boolean} = {}) {
    const exchange = await h.listener.accept();
    const offer = await exchange.begin('1'.repeat(32), options.expectedInstallationId);
    const worker = await workerEndpoint(offer, workerStore);
    const connectorSignature = await exchange.sign(worker.offer);
    const workerAcceptance = await worker.finish(connectorSignature, options.replacePin);
    const connectorAcceptance = await exchange.finish(worker.workerSignature);
    return {offer, worker, connectorSignature, workerAcceptance, connectorAcceptance};
}
export const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
/** Waits for state the ingress reaches asynchronously (consumption, WebCrypto and
 * storage latency vary under load). Bounded: throws instead of hanging, and never
 * replaces the assertion that follows it. */
export async function until(predicate: () => boolean, label: string, timeoutMs = 15000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > end) throw new Error('timed out waiting for ' + label);
        await settle(5);
    }
}
