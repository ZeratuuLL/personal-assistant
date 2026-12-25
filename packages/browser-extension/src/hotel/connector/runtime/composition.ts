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
 * D-rest-1 I1: before any runtime part exists, the 0.3 `hotelIhgHumanOwnershipV1`
 * record is removed. This happens on every worker start before any operation can be
 * admitted; it is a one-time clear in effect because nothing writes it.
 *
 * What the sessions serve comes from a composer (`RuntimeComposer`). The build composes
 * `coreRuntime`: the session's own `operation.*` methods, the `primitive` method's
 * executors (primitive-service.ts) and the credential lane; its browser work is the
 * primitives'. This tree no longer builds the Hotels 1.0 parts (owned-tab lifecycle, 1.0
 * executor); the tests of the incumbent route load them from the pinned test extract
 * (hotel-harness/test/fixtures/incumbent/).
 *
 * Chrome is reached only through the context's shared view: listeners are event-hub
 * subscriptions. */
import type {ChromeApi} from '../../../chrome/api.js';
import {sharedChrome} from '../../../chrome/events.js';
import {readInstallationId} from '../../installation.js';
import {validHotelBridgeWake} from '../../bridge-wakeup-protocol.js';
import {bounds, cleanupObservationCapability, cleanupTabsObservationCapability, coreContract} from '../core-contract.js';
import {connectorIdentityStore} from '../credentials/bootstrap.js';
import {HotelCredentialChannel} from '../credentials/channel.js';
import {canonical} from '../credentials/crypto.js';
import {registerInstallationIngress, type InstallationIngress} from '../credentials/installation-ingress.js';
import {ConnectorScheduler, sites, type LeaseStore} from '../transport/scheduler.js';
import {ConnectorSessions, type Peer, type PrimitiveExecutor} from '../transport/session.js';
import {ConnectorTransport} from '../transport/worker.js';
import {ConnectorError, admissionEventsCapability} from '../transport/wire.js';
import {observerFinalizeCapability, primitiveCapability, primitiveV12Capability, type PrimitiveService} from '../transport/primitive.js';
import {hostPermissionsOf, primitiveService} from './primitive-service.js';
import type {ExecutorOptions} from '../../../primitives/executor.js';
import type {RuntimeApi} from './api.js';
import {parseTransportConfiguration, transportConfigurationFile} from './configuration.js';
import {composedCapabilities, connectorHello, connectorRelease} from './hello.js';

export const leaseStorageKey = 'hotelsConnectorLeasesV1';
export const retiredOwnershipKey = 'hotelIhgHumanOwnershipV1';
/** The extension's one wake alarm, shared with the flight connection. */
export const wakeAlarm = 'hotels-connector-wake';
export const wakeAlarmPeriodMinutes = 0.5;
export const wakeupPagePath = 'bridge-wakeup.html';

/** The production LeaseStore: one namespaced chrome.storage.local record. */
export function storageLeaseStore(storage: RuntimeApi['storage']['local'], key = leaseStorageKey): LeaseStore {
    return {read: async () => (await storage.get(key))[key], write: journal => storage.set({[key]: journal})};
}
export interface RuntimeOptions<P extends RuntimeParts = RuntimeParts> {
    /** What the sessions serve (default: the build's `coreRuntime`). */
    runtime?: RuntimeComposer<P>;
    /** The embedded build digest (worker.js self-digest). */
    build: string;
    /** Reads one packaged per-installation file; undefined when absent. Defaults to fetch(getURL(name)). */
    readFile?(name: string): Promise<string | undefined>;
    socketFactory?(url: string): WebSocket;
    requestIntervalMs?: number;
    /** The `primitive` method's per-lane executors. Absent: G0's executor over this Chrome (primitive-service.ts). */
    primitives?: PrimitiveService;
    /** Test seam: the page functions handed to the default executors' executeScript (default: the packaged ones). */
    primitivePages?: ExecutorOptions["pages"];
}
/** The sessions' executor: it also answers the reserved credential lane (`channel`). */
export interface RuntimeExecutor extends PrimitiveExecutor {
    readonly channel: {handle(sessions: ConnectorSessions, peer: Peer, value: unknown): Promise<unknown>};
    /** A recovered lease fence's quiescence; absent: nothing of the executor outlives a worker. */
    quiesceRecovered?(owner: Parameters<PrimitiveExecutor['settle']>[0], site: (typeof sites)[number], deadline: number): Promise<boolean>;
}
export interface RuntimeParts {
    executor: RuntimeExecutor;
    /** Browser start (onStartup), before the wake. */
    startup?(): Promise<void>;
}
/** What a composer gets: the shared Chrome view, the stored installation and the primitive executors. */
export interface RuntimeContext {chrome: ChromeApi; installationId: string; primitives: PrimitiveService}
/** The sessions' parts and the exact capability set they and the transport advertise. */
export interface RuntimeComposer<P extends RuntimeParts = RuntimeParts> {capabilities: readonly string[]; compose(context: RuntimeContext): Promise<P>}
/** The build's parts: no hotel method of its own. The credential lane keeps prepared entries
 * (they fill through the lane that holds their grant); a fixed 1.0 submission has no executor here. */
export const coreRuntime: RuntimeComposer = {
    capabilities: composedCapabilities,
    async compose(context) {
        const channel = new HotelCredentialChannel(connectorIdentityStore(context.chrome.storage.local),
            context.primitives.fill?.bind(context.primitives));
        return {executor: {
            // The reserved credential lane, and the cleanup observations the sessions report on close and
            // cancel (core-contract.ts).
            contract: coreContract, capabilities: [...channel.capabilities, cleanupObservationCapability, cleanupTabsObservationCapability], channel,
            // The sessions answer every core method themselves.
            async execute() { throw new ConnectorError('internal-error'); },
            async settle(owner) { return channel.settle(owner); },
        }};
    },
};
export type ComposedRuntime<P extends RuntimeParts = RuntimeParts> = {transport: ConnectorTransport; sessions: ConnectorSessions} & P;

export class ConnectorRuntime<P extends RuntimeParts = RuntimeParts> {
    readonly ingress: InstallationIngress;
    private composing: Promise<ComposedRuntime<P> | undefined> | undefined;
    private readonly read: (name: string) => Promise<string | undefined>;
    private readonly chrome: ChromeApi;
    constructor(private readonly api: RuntimeApi, private readonly options: RuntimeOptions<P>) {
        // `RuntimeApi` is the subset of `ChromeApi` that this runtime reaches.
        const chrome = this.chrome = sharedChrome(api as unknown as ChromeApi);
        this.read = options.readFile ?? (async name => {
            try {
                const response = await fetch(chrome.runtime.getURL(name), {cache: 'no-store'});
                return response.ok ? await response.text() : undefined;
            } catch { return undefined; }
        });
        this.ingress = registerInstallationIngress(chrome, {build: options.build, storage: chrome.storage.local,
            readConfig: async name => { const text = await this.read(name); if (text === undefined) throw new ConnectorError('access-denied'); return text; }});
        chrome.runtime.onInstalled.addListener(() => { void this.activate(); });
        chrome.runtime.onStartup.addListener(() => { void this.startup(); });
        if (api.alarms) chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === wakeAlarm) void this.wake(); });
        chrome.runtime.onMessage.addListener((message, sender) => {
            if (validHotelBridgeWake(message) && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL(wakeupPagePath)) void this.wake();
        });
    }
    /** Worker start / onInstalled: keep the alarm and offscreen probe, then wake. Never rejects. */
    async activate(): Promise<boolean> {
        try {
            if (this.api.alarms && !await this.chrome.alarms.get(wakeAlarm)) await this.chrome.alarms.create(wakeAlarm, {periodInMinutes: wakeAlarmPeriodMinutes});
        } catch { /* the other wake callers remain */ }
        try { await this.ensureWakeupPage(); } catch { /* the alarm remains */ }
        return this.wake();
    }
    private async startup(): Promise<boolean> {
        // Browser start: the ledger never assumes continuity across it.
        try {
            const composed = await this.composing;
            if (composed) await composed.startup?.();
        } catch { /* fail closed below */ }
        return this.activate();
    }
    /** Compose if possible, then ConnectorTransport.wake(). Awaited and caught.
     * Unconfirmed cleanups are retried per source, concurrently, and the listeners start without
     * waiting for them: a site whose cleanup is unconfirmed keeps its lease (and so its admission
     * fence) until that cleanup confirms, and a same-site admission retries it first (session.ts
     * `open`). Nothing else depends on it, so one source's stalled cleanup never delays the
     * listeners or another source's admission. The wake itself settles after the retries (every
     * caller discards it). */
    async wake(): Promise<boolean> {
        try {
            const composed = await this.compose();
            if (!composed) return false;
            const retries = sites.map(site => composed.sessions.retryCleanup(site).catch(() => undefined));
            await composed.transport.wake();
            await Promise.all(retries);
            return true;
        } catch { return false; }
    }
    /** The composed runtime, or undefined while inert. */
    compose(): Promise<ComposedRuntime<P> | undefined> {
        this.composing ??= this.build().then(composed => { if (!composed) this.composing = undefined; return composed; },
            error => { this.composing = undefined; throw error; });
        return this.composing;
    }
    private async build(): Promise<ComposedRuntime<P> | undefined> {
        const composer = (this.options.runtime ?? coreRuntime) as RuntimeComposer<P>;
        const config = parseTransportConfiguration(await this.read(transportConfigurationFile));
        if (!config || canonical(config.discovery.connector) !== canonical(connectorHello(this.options.build, connectorRelease, composer.capabilities))) return;
        const storage = this.chrome.storage.local;
        let installationId: string;
        try { installationId = await readInstallationId({get: key => storage.get(key)}, 'ordinary'); } catch { return; }
        if (installationId !== config.discovery.installationId) return;
        await storage.remove(retiredOwnershipKey); // D-rest-1 I1
        const primitives = this.options.primitives ?? primitiveService(this.chrome, hostPermissionsOf(this.chrome.runtime), this.options.primitivePages);
        const parts = await composer.compose({chrome: this.chrome, installationId, primitives});
        const executor = parts.executor;
        const scheduler = await ConnectorScheduler.create(storageLeaseStore(storage), this.options.requestIntervalMs);
        // Each site's recovered fence settles on its own: the scheduler admits nothing on a site
        // while its fence stands, so no other site (and no listener) waits for that quiescence.
        // A fence that cannot settle stays for this worker, as before.
        for (const site of sites) void scheduler.settleRecovered(site, owner => executor.quiesceRecovered?.(owner, site, Date.now() + bounds.cleanupDefaultMs) ?? Promise.resolve(true)).catch(() => false);
        const sessions = new ConnectorSessions(scheduler, executor);
        const advertised = [...sessions.capabilities, admissionEventsCapability, primitiveCapability, observerFinalizeCapability, primitiveV12Capability];
        if (advertised.length !== composer.capabilities.length || composer.capabilities.some(c => !advertised.includes(c))) throw new ConnectorError('internal-error');
        const transport = new ConnectorTransport(config, sessions, {get: key => storage.get(key)}, this.options.socketFactory,
            (peer, value) => executor.channel.handle(sessions, peer, value), primitives);
        return {...parts, transport, sessions};
    }
    private async ensureWakeupPage(): Promise<void> {
        if (!this.api.offscreen || !this.api.runtime.getContexts) return;
        const {offscreen, runtime} = this.chrome;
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
