/** R-compose: the Hotels 1.0 worker runtime (N10b-a).
 *
 * At worker start, synchronously: register the installation-only pairing ingress
 * and the wake listeners (onInstalled, onStartup, the reconnect alarm and the
 * offscreen 1.0-port probe). Every wake is awaited and caught.
 *
 * Composition is lazy and happens at most once per worker: it needs the browser
 * transport configuration that the deliberate installer delivers after pairing,
 * and the stored 64-hex `hotelInstallationIdV1` (read-only `ordinary` mode). While
 * either is missing, or the configured hello is not exactly this worker's own
 * composed hello (release, embedded build, protocol, capabilities, registry
 * version), the worker stays inert and retries on the next wake. Only then does a
 * successful 1.0 handshake prove the loaded build.
 *
 * D-rest-1 I1: before the tab lifecycle exists, the 0.3 `hotelIhgHumanOwnershipV1`
 * record is removed. This happens on every 1.0 worker start before any operation
 * can be admitted; it is a one-time clear in effect because 1.0 never writes it. */
import {readInstallationId} from '../../installation.js';
import {HotelTabLifecycle} from '../../tab-lifecycle.js';
import type {HotelBrowserApi} from '../../runtime.js';
import {validHotelBridgeWake} from '../../bridge-wakeup-protocol.js';
import {bounds} from '../contract.js';
import {canonical} from '../credentials/crypto.js';
import {registerInstallationIngress, type InstallationIngress} from '../credentials/installation-ingress.js';
import type {PrimitiveInjections} from '../primitives/executor.js';
import {packagedInjections} from '../primitives/packaged-injections.js';
import {ConnectorScheduler, type LeaseStore, type Site} from '../transport/scheduler.js';
import {ConnectorSessions} from '../transport/session.js';
import {ConnectorTransport} from '../transport/worker.js';
import {ConnectorError} from '../transport/wire.js';
import type {RuntimeApi} from './api.js';
import {parseTransportConfiguration, transportConfigurationFile} from './configuration.js';
import {ComposedExecutor} from './executor.js';
import {composedCapabilities, connectorHello} from './hello.js';

export const leaseStorageKey = 'hotelsConnectorLeasesV1';
export const legacyIhgOwnershipKey = 'hotelIhgHumanOwnershipV1';
export const wakeAlarm = 'hotels-connector-wake';
export const wakeupPagePath = 'bridge-wakeup.html';
const sites: Site[] = ['hilton', 'ihg', 'marriott'];

/** The production LeaseStore: one namespaced chrome.storage.local record. */
export function storageLeaseStore(storage: RuntimeApi['storage']['local'], key = leaseStorageKey): LeaseStore {
    return {read: async () => (await storage.get(key))[key], write: journal => storage.set({[key]: journal})};
}
export interface RuntimeOptions {
    /** The embedded build digest (worker.js self-digest). */
    build: string;
    /** Reads one packaged per-installation file; undefined when absent. Defaults to fetch(getURL(name)). */
    readFile?(name: string): Promise<string | undefined>;
    socketFactory?(url: string): WebSocket;
    /** Tests only; production reads the packaged worker-realm set. */
    injections?: PrimitiveInjections;
    requestIntervalMs?: number;
}
export interface ComposedRuntime {transport: ConnectorTransport; sessions: ConnectorSessions; executor: ComposedExecutor; lifecycle: HotelTabLifecycle}

export class ConnectorRuntime {
    readonly ingress: InstallationIngress;
    private composing: Promise<ComposedRuntime | undefined> | undefined;
    private readonly read: (name: string) => Promise<string | undefined>;
    constructor(private readonly api: RuntimeApi, private readonly options: RuntimeOptions) {
        this.read = options.readFile ?? (async name => {
            try {
                const response = await fetch(api.runtime.getURL(name), {cache: 'no-store'});
                return response.ok ? await response.text() : undefined;
            } catch { return undefined; }
        });
        this.ingress = registerInstallationIngress(api, {build: options.build, storage: api.storage.local,
            readConfig: async name => { const text = await this.read(name); if (text === undefined) throw new ConnectorError('access-denied'); return text; }});
        api.runtime.onInstalled.addListener(() => { void this.activate(); });
        api.runtime.onStartup.addListener(() => { void this.startup(); });
        api.alarms?.onAlarm.addListener(alarm => { if (alarm.name === wakeAlarm) void this.wake(); });
        api.runtime.onMessage.addListener((message, sender) => {
            if (validHotelBridgeWake(message) && sender.id === api.runtime.id && sender.url === api.runtime.getURL(wakeupPagePath)) void this.wake();
        });
    }
    /** Worker start / onInstalled: keep the alarm and offscreen probe, then wake. Never rejects. */
    async activate(): Promise<boolean> {
        try {
            if (this.api.alarms && !await this.api.alarms.get(wakeAlarm)) await this.api.alarms.create(wakeAlarm, {periodInMinutes: 0.5});
        } catch { /* the other wake callers remain */ }
        try { await this.ensureWakeupPage(); } catch { /* the alarm remains */ }
        return this.wake();
    }
    private async startup(): Promise<boolean> {
        // Browser start: the ledger never assumes continuity across it.
        try { const composed = await this.composing; await composed?.lifecycle.ledger.startup(); } catch { /* fail closed below */ }
        return this.activate();
    }
    /** Compose if possible, then ConnectorTransport.wake(). Awaited and caught. */
    async wake(): Promise<boolean> {
        try {
            const composed = await this.compose();
            if (!composed) return false;
            await composed.sessions.retryCleanup();
            await composed.transport.wake();
            return true;
        } catch { return false; }
    }
    /** The composed runtime, or undefined while inert. */
    compose(): Promise<ComposedRuntime | undefined> {
        this.composing ??= this.build().then(composed => { if (!composed) this.composing = undefined; return composed; },
            error => { this.composing = undefined; throw error; });
        return this.composing;
    }
    private async build(): Promise<ComposedRuntime | undefined> {
        const config = parseTransportConfiguration(await this.read(transportConfigurationFile));
        if (!config || canonical(config.discovery.connector) !== canonical(connectorHello(this.options.build))) return;
        const storage = this.api.storage.local;
        let installationId: string;
        try { installationId = await readInstallationId({get: key => storage.get(key)}, 'ordinary'); } catch { return; }
        if (installationId !== config.discovery.installationId) return;
        await storage.remove(legacyIhgOwnershipKey); // D-rest-1 I1
        // One packaged injections object (Ruling 7) for the executor and the lifecycle's pin probe.
        const injections = this.options.injections ?? packagedInjections();
        const lifecycle = new HotelTabLifecycle(this.api as unknown as HotelBrowserApi, installationId, injections.probes.pin);
        await lifecycle.ledger.ready;
        const executor = new ComposedExecutor(this.api, lifecycle, injections);
        const scheduler = await ConnectorScheduler.create(storageLeaseStore(storage), this.options.requestIntervalMs);
        for (const site of sites) await scheduler.settleRecovered(site, owner => executor.quiesceRecovered(owner, site, Date.now() + bounds.cleanupDefaultMs));
        const sessions = new ConnectorSessions(scheduler, executor);
        if (sessions.capabilities.length !== composedCapabilities.length || composedCapabilities.some(c => !sessions.capabilities.includes(c))) throw new ConnectorError('internal-error');
        const transport = new ConnectorTransport(config, sessions, {get: key => storage.get(key)}, this.options.socketFactory,
            (peer, value) => executor.channel.handle(sessions, peer, value));
        return {transport, sessions, executor, lifecycle};
    }
    private async ensureWakeupPage(): Promise<void> {
        const {offscreen, runtime} = this.api;
        if (!offscreen || !runtime.getContexts) return;
        const url = runtime.getURL(wakeupPagePath);
        if (!(await runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url]})).length) {
            await offscreen.createDocument({url: wakeupPagePath, reasons: ['WORKERS'], justification: 'Run hidden workers that detect the local Personal Assistant connector listeners without opening a tab.'});
        }
    }
}
/** The service-worker entry: call synchronously at worker start, after importScripts. */
export function startConnectorRuntime(api: RuntimeApi, options: RuntimeOptions): ConnectorRuntime {
    const runtime = new ConnectorRuntime(api, options);
    void runtime.activate();
    return runtime;
}
