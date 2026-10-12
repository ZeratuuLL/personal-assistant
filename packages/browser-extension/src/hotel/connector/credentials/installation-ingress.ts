/** Connector side of the installation-only pairing ingress (Ruling 5 Q1/Q6/Q11).
 *
 * Reachable only through `chrome.runtime.onConnect` from the exact packaged
 * installation page (`install.html`, top frame, same extension, extension
 * origin). The page is a relay: it forwards opaque frames between this service
 * worker and the installer-owned loopback listener and never reads the
 * capability, identity, pins or `hotelInstallationIdV1`. Ordinary and
 * credential-lane transport code does not import this module.
 *
 * Sequence (fails closed at every step, with fixed refusal codes only):
 * 1. Validate sender; refuse a concurrent exchange (and abort the running one).
 * 2. Read the per-installation capability file; refuse malformed or expired
 *    (or more than 60 s in the future) configuration.
 * 3. Durably consume the capability (digest only, never the capability) BEFORE
 *    any pairing or maintenance effect, so restart/replay cannot resurrect it.
 * 4. Mutual, domain-separated HMAC challenge-response bound to the capability,
 *    extension ID, listener endpoint, transaction, phase, intent, embedded build,
 *    target artifact and transition marker.
 * 5. Fixed bootstrap bodies (pairing phase) or exactly one fixed maintenance
 *    control (maintenance phases), in authenticated, ordered frames.
 * The exchange ends on completion, failure, disconnect, 60 s or worker restart
 * (state is in memory; consumption is durable).
 *
 * Cancellation reaches every durable write: each exchange owns one guard
 * (cancelled flag plus absolute deadline) that wraps the storage and identity
 * store handed to consumption, `readInstallationId`, `beginPairing` and
 * `finishPairing`, and is re-checked immediately before each write. The exchange
 * slot stays occupied until the exchange's own effect chain has settled, so a
 * new exchange never overlaps an aborted exchange's in-flight effects. */
import * as s from '../schema.js';
import {fixedError, ConnectorError, randomHex} from '../transport/wire.js';
import {readInstallationId, type InstallationStorage} from '../../installation.js';
import type {PairingOffer} from '../pairing.js';
import {beginPairing, connectorIdentityStore, finishPairing, pairingSignature, type PairingSession} from './bootstrap.js';
import {digest, type IdentityStore} from './crypto.js';
import {installationCapabilityFile, installationConfigBytes, installationExchangeMs, installationFrameBytes, installationPagePath, installationPortName} from './installation-constants.js';
import {bodies, connectorHelloSchema, installationMac, installationTranscript, listenerHelloSchema, listenerProofSchema, openFrame, parseInstallationFrame,
    controlSchemas, phaseControl, refusalCode, sealFrame, validCapabilityConfig, verifyInstallationMac,
    type CapabilityConfig, type ControlFields, type InstallationContext, type MaintenanceControl} from './installation-wire.js';

export interface IngressPort {
    name: string;
    sender?: {id?: string; url?: string; origin?: string; frameId?: number; tab?: unknown};
    postMessage(message: unknown): void;
    disconnect(): void;
    onMessage: {addListener(listener: (message: unknown) => void): void};
    onDisconnect: {addListener(listener: () => void): void};
}
export interface MaintenanceContext {transactionId: string; phase: string; build: string; targetArtifact: string; transitionMarker: string}
/** `assertLive` throws once the exchange is cancelled or past its deadline;
 * handlers must call it immediately before each durable write they make. */
export type MaintenanceHandler = (fields: ControlFields, context: MaintenanceContext, assertLive: () => void) => Promise<ControlFields>;
export interface InstallationIngressOptions {
    extensionId: string;
    /** `chrome.runtime.getURL('install.html')`; must equal the exact sender URL. */
    pageUrl: string;
    /** The connector's embedded build digest (composition supplies it). */
    build: string;
    /** `chrome.storage.local`: authoritative installation value and consumption records. */
    storage: InstallationStorage;
    identityStore?: IdentityStore;
    /** Reads a packaged per-installation file (`fetch(getURL(name), {cache: 'no-store'})`). */
    readConfig(name: string): Promise<string>;
    /** S-N9-maintenance registers semantics here; an absent control is refused. */
    maintenance?: Partial<Record<MaintenanceControl, MaintenanceHandler>>;
    /** Q6: pin replacement additionally requires a settled maintenance transaction.
     * Absent (the default until S-N9-maintenance supplies it), re-pair is refused. */
    pinReplacementSettled?: (context: MaintenanceContext) => Promise<boolean>;
    now?: () => number;
}
export const consumedStorageKey = 'hotelsInstallationIngressConsumedV1';
/** Tombstones are kept until their capability expires (at most 60 s after
 * consumption); only expired tombstones are evicted. With `consumedCapacity`
 * unexpired tombstones present, new consumption is refused (`rate-limited`), so
 * no unexpired capability can ever be forgotten and replayed. */
export const consumedCapacity = 64;
const tombstoneSchema = s.object({marker: s.digest, expiresAt: s.timestamp});
const consumedSchema = s.object({version: s.literal(2), consumed: s.array(tombstoneSchema, consumedCapacity)});
let consumeQueue: Promise<unknown> = Promise.resolve();
/** Serialized per JS context (one chain for every ingress instance), written and
 * re-read before returning. Malformed records (including the pre-review v1
 * shape) fail closed and are not repaired. */
async function consume(storage: InstallationStorage, capability: string, expiresAt: number, now: () => number): Promise<void> {
    const run = async () => {
        const marker = await digest({consumedInstallationCapability: capability});
        const saved = (await storage.get(consumedStorageKey))[consumedStorageKey];
        if (saved !== undefined && !consumedSchema.check(saved)) throw new ConnectorError('access-denied');
        const all = saved?.consumed ?? [];
        if (all.some(entry => entry.marker === marker)) throw new ConnectorError('access-denied');
        const at = now(), unexpired = all.filter(entry => entry.expiresAt > at);
        if (unexpired.length >= consumedCapacity) throw new ConnectorError('rate-limited');
        await storage.set({[consumedStorageKey]: {version: 2, consumed: [...unexpired, {marker, expiresAt}]}});
        const committed = (await storage.get(consumedStorageKey))[consumedStorageKey];
        if (!consumedSchema.check(committed) || !committed.consumed.some(entry => entry.marker === marker)) throw new ConnectorError('access-denied');
    };
    const task = consumeQueue.then(run, run);
    consumeQueue = task.catch(() => undefined);
    try { await task; } catch (error) { throw new ConnectorError(error instanceof ConnectorError && ['rate-limited', 'cancelled', 'timeout'].includes(error.code) ? error.code : 'access-denied'); }
}
/** Per-exchange guard: every durable write re-checks cancellation and deadline immediately before it runs. */
interface Guard {assertLive(): void; storage: InstallationStorage; store: IdentityStore}
function guarded(assertLive: () => void, storage: InstallationStorage, store: IdentityStore): Guard {
    return {assertLive,
        storage: {get: key => storage.get(key), set: async items => { assertLive(); await storage.set(items); }},
        store: {readIdentity: () => store.readIdentity(), readPin: () => store.readPin(),
            writeIdentity: async value => { assertLive(); await store.writeIdentity(value); },
            writePin: async value => { assertLive(); await store.writePin(value); }}};
}
interface Active {port: IngressPort; finish(code?: string): void}

export class InstallationIngress {
    private active: Active | undefined;
    private readonly store: IdentityStore;
    private readonly now: () => number;
    constructor(private readonly options: InstallationIngressOptions) {
        if (!/^[a-p]{32}$/.test(options.extensionId) || options.pageUrl !== `chrome-extension://${options.extensionId}/${installationPagePath}` ||
            !s.digest.check(options.build) || typeof options.readConfig !== 'function' || typeof options.storage?.get !== 'function' ||
            typeof options.storage?.set !== 'function') throw new ConnectorError('invalid-input');
        this.store = options.identityStore ?? connectorIdentityStore(options.storage);
        this.now = options.now ?? Date.now;
    }
    get busy(): boolean { return this.active !== undefined; }
    /** Exact internal-page sender: same extension, exact page URL, extension
     * origin, top frame of a tab. Content scripts on provider pages, other
     * extension pages, frames and other extensions all fail. */
    validSender(port: IngressPort): boolean {
        const sender = port.sender, id = this.options.extensionId;
        return port.name === installationPortName && !!sender && sender.id === id && sender.url === this.options.pageUrl &&
            sender.origin === `chrome-extension://${id}` && sender.frameId === 0 && sender.tab !== undefined && sender.tab !== null;
    }
    /** Returns false for ports this ingress does not own (other names). */
    handleConnect(port: IngressPort): boolean {
        if (port?.name !== installationPortName) return false;
        if (!this.validSender(port)) { port.disconnect(); return true; }
        if (this.active) {
            // Concurrent attempts fail closed: refuse the newcomer and end the running exchange. The slot
            // stays occupied until that exchange's in-flight effects settle (or are refused by its guard).
            port.disconnect(); this.active.finish('access-denied'); return true;
        }
        this.run(port);
        return true;
    }
    private run(port: IngressPort): void {
        let done = false, ending = false, deadline = this.now() + installationExchangeMs, session: {transcript: string; capability: string} | undefined, inbound = 0, outbound = 0;
        const send = (value: unknown) => { if (!done) { try { port.postMessage(JSON.stringify(value)); } catch { /* disconnect ends it */ } } };
        const active: Active = {port, finish: code => {
            if (done || ending) return;
            ending = true;
            if (code !== undefined) {
                const refusal = {kind: 'refused' as const, code: refusalCode(code)};
                if (session) void sealFrame(session.capability, session.transcript, 'connector-to-listener', outbound++, refusal).then(send).finally(close);
                else { send({type: 'refused', code: refusal.code}); close(); }
            } else close();
        }};
        const close = () => {
            if (done) return;
            done = true; clearTimeout(timer); wake?.();
            try { port.disconnect(); } catch { /* already gone */ }
        };
        this.active = active;
        let timer = setTimeout(() => active.finish('timeout'), installationExchangeMs);
        const live = () => {
            if (done || ending) throw new ConnectorError('cancelled');
            if (this.now() >= deadline) throw new ConnectorError('timeout');
        };
        const guard = guarded(live, this.options.storage, this.store);
        port.onDisconnect.addListener(close);
        const messages: unknown[] = [];
        let wake: (() => void) | undefined;
        port.onMessage.addListener(message => { if (done) return; messages.push(message); wake?.(); });
        const next = async (): Promise<unknown> => {
            while (!messages.length) { if (done) throw new ConnectorError('cancelled'); await new Promise<void>(resolve => { wake = resolve; }); wake = undefined; }
            if (done) throw new ConnectorError('cancelled');
            return parseInstallationFrame(messages.shift(), installationFrameBytes);
        };
        port.onDisconnect.addListener(() => wake?.());
        void (async () => {
            const config = await this.readCapability();
            const remaining = config.expiresAt - this.now();
            live(); clearTimeout(timer);
            // Never renewed: the exchange ends at the earlier of 60 s from start and the capability expiry.
            deadline = Math.min(deadline, config.expiresAt);
            timer = setTimeout(() => active.finish('timeout'), Math.max(0, Math.min(remaining, deadline - this.now())));
            await consume(guard.storage, config.capability, config.expiresAt, this.now);
            live();
            const context: InstallationContext = {extensionId: this.options.extensionId, listenerPort: config.listenerPort, transactionId: config.transactionId,
                phase: config.phase, installation: config.installation, intent: config.intent, targetArtifact: config.targetArtifact, transitionMarker: config.transitionMarker};
            const hello = await next();
            if (!listenerHelloSchema.check(hello)) throw new ConnectorError('access-denied');
            const nonce = randomHex(32), transcript = installationTranscript(context, this.options.build, hello.nonce, nonce);
            send({type: 'connector-hello', nonce, build: this.options.build, proof: await installationMac(config.capability, 'connector-proof', transcript)});
            const proof = await next();
            if (!listenerProofSchema.check(proof) || !await verifyInstallationMac(config.capability, 'listener-proof', transcript, proof.proof)) throw new ConnectorError('access-denied');
            session = {transcript, capability: config.capability};
            const receive = async () => openFrame(config.capability, transcript, 'listener-to-connector', inbound++, await next());
            const reply = async (body: Record<string, unknown>) => send(await sealFrame(config.capability, transcript, 'connector-to-listener', outbound++, body));
            const maintenanceContext: MaintenanceContext = {transactionId: config.transactionId, phase: config.phase, build: this.options.build,
                targetArtifact: config.targetArtifact, transitionMarker: config.transitionMarker};
            const control = phaseControl(config.phase);
            if (control) await this.maintenance(control, maintenanceContext, receive, reply, guard);
            else await this.pairing(config, maintenanceContext, receive, reply, guard);
            active.finish();
        })().catch(error => active.finish(fixedError(error))).finally(() => {
            // Release the slot only once this exchange's own effect chain has settled.
            if (this.active === active) this.active = undefined;
        });
    }
    private async readCapability(): Promise<CapabilityConfig> {
        let value: unknown;
        try {
            const text = await this.options.readConfig(installationCapabilityFile);
            if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > installationConfigBytes) throw Error();
            value = JSON.parse(text);
        } catch { throw new ConnectorError('access-denied'); }
        if (!validCapabilityConfig(value)) throw new ConnectorError('access-denied');
        const remaining = value.expiresAt - this.now();
        if (remaining <= 0) throw new ConnectorError('timeout');
        if (remaining > installationExchangeMs) throw new ConnectorError('access-denied');
        return value;
    }
    private async pairing(config: CapabilityConfig, context: MaintenanceContext, receive: () => Promise<Record<string, unknown>>, reply: (body: Record<string, unknown>) => Promise<void>, guard: Guard): Promise<void> {
        const live = guard.assertLive;
        const replacePin = config.intent === 're-pair';
        // Explicit re-pair intent alone is insufficient (Q6): require settlement before any effect and again before the pin write.
        const unsettled = async () => replacePin && (!this.options.pinReplacementSettled || await this.options.pinReplacementSettled(context) !== true);
        if (await unsettled()) throw new ConnectorError('unauthorized-action');
        const begin = await receive();
        if (!bodies.begin.check(begin)) throw new ConnectorError('access-denied');
        // Q11/Ruling 6: upgrade refuses missing/malformed identity; only explicit first-install may initialize it, once.
        let installationId: string;
        try { installationId = await readInstallationId(guard.storage, config.installation === 'first-install' ? 'first-install' : 'upgrade'); }
        catch { throw new ConnectorError('invalid-input'); }
        const authorization = {mode: 'trusted-deliberate-installation' as const, installationId};
        live();
        const pairing: PairingSession = await beginPairing(guard.store, 'connector', authorization, begin.bootstrapId);
        await reply({kind: 'pairing-offer', offer: pairing.offer});
        const peer = await receive();
        if (!bodies.peer.check(peer) || peer.offer.bootstrapId !== begin.bootstrapId) throw new ConnectorError('access-denied');
        const connectorSignature = await pairingSignature(pairing, peer.offer as PairingOffer);
        await reply({kind: 'pairing-signature', signature: connectorSignature});
        const finish = await receive();
        if (!bodies.finish.check(finish)) throw new ConnectorError('access-denied');
        if (await unsettled()) throw new ConnectorError('unauthorized-action');
        live();
        const acceptance = await finishPairing(guard.store, pairing, peer.offer as PairingOffer, connectorSignature, finish.workerSignature, authorization, replacePin);
        await reply({kind: 'pairing-complete', acceptance});
    }
    private async maintenance(control: MaintenanceControl, context: MaintenanceContext, receive: () => Promise<Record<string, unknown>>, reply: (body: Record<string, unknown>) => Promise<void>, guard: Guard): Promise<void> {
        const live = guard.assertLive;
        const request = await receive();
        // One fixed control per capability; a maintenance capability can never reach pairing bodies.
        if (!bodies.control.check(request) || request.name !== control) throw new ConnectorError('unauthorized-action');
        if (!controlSchemas[control].request.check(request.fields)) throw new ConnectorError('invalid-input');
        const handler = this.options.maintenance?.[control];
        if (!handler) throw new ConnectorError('unauthorized-action');
        live();
        const fields = await handler(structuredClone(request.fields), structuredClone(context), live);
        live();
        const result = {kind: 'maintenance-result' as const, name: control, fields};
        if (!bodies.result.check(result) || !controlSchemas[control].result.check(fields)) throw new ConnectorError('invalid-input');
        await reply(result);
    }
}
export interface IngressRuntime {runtime: {id: string; getURL(path: string): string; onConnect: {addListener(listener: (port: IngressPort) => void): void}}}
/** N10b composition: call synchronously at service-worker start. */
export function registerInstallationIngress(api: IngressRuntime, options: Omit<InstallationIngressOptions, 'extensionId' | 'pageUrl' | 'readConfig'> &
    Partial<Pick<InstallationIngressOptions, 'readConfig'>>): InstallationIngress {
    const ingress = new InstallationIngress({...options, extensionId: api.runtime.id, pageUrl: api.runtime.getURL(installationPagePath),
        readConfig: options.readConfig ?? (async name => { const response = await fetch(api.runtime.getURL(name), {cache: 'no-store'}); if (!response.ok) throw Error(); return response.text(); })});
    api.runtime.onConnect.addListener(port => { ingress.handleConnect(port); });
    return ingress;
}
