import assert from 'node:assert/strict';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {connectorCapabilities, connectorProtocol} from '../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex, type Discovery} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../../src/errors.js';
import {Sessions} from '../../src/session.js';
import type {ChainSource} from '../../src/sources.js';
import {connectorSidecarName, signConnectorDiscovery} from '../../src/connector/client-discovery.js';
import {LocalHotelOperation, type LocalOperationOptions, type OperationClient} from '../../src/connector/operation.js';
import {LocalHotelState} from '../../src/connector/state.js';
import type {AccountDriver, AccountObservation} from '../../src/connector/recovery.js';
import {completePage, pageSeams} from '../../src/connector/page-budget.js';
import {hotelConnectionFixture, writePrivateJSON} from './host.js';
import {freePort} from './credential-admission.js';

/** A simulated clock for a run that reaches the human window's actual end: Date, setTimeout and the
 * page clock (wall and monotonic) read one mocked time, and no real time is waited for. It moves 1 ms
 * per event-loop turn until `human()` is called (at the first human wait), then 500 ms per turn, so the
 * 600 s window passes in simulated time only. Enable it before the run starts. */
export function simulatedWindow(t: TestContext): {human(): void} {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.now()});
    const real = pageSeams.clock;
    pageSeams.clock = {wall: () => Date.now(), mono: () => Date.now()};
    let step = 1, stopped = false;
    const pump = () => { if (stopped) return; t.mock.timers.tick(step); setImmediate(pump); };
    setImmediate(pump);
    t.after(() => { stopped = true; pageSeams.clock = real; });
    return {human: () => { step = 500; }};
}
/** `simulatedWindow` switched by a local fixture's own `human.wait` event. Call it before setting any
 * other `hooks.event` (a later hook chains to this one). */
export function windowClock(t: TestContext, f: {hooks: {event?: (event: string, params?: unknown) => Promise<void>}}): void {
    const clock = simulatedWindow(t);
    f.hooks.event = async event => { if (event === 'human.wait') clock.human(); };
}

export const identity = {salt: 'b'.repeat(64), identityDigest: 'c'.repeat(64)};
/** Ruling 6: the one stored 64-hex installation value, shared by discovery, IHG
 * binding and the observation alias. */
export const legacyInstallationId = 'd'.repeat(64);
export class TrackedSessions extends Sessions {
    readonly held: string[] = [];
    readonly acquisitions: string[] = [];
    override async locked<T>(source: string, profile: string, work: (directory: string) => Promise<T>): Promise<T> {
        const key = `${source}/${profile}`;
        if (this.held.includes(key)) throw new HotelError('PROFILE_BUSY');
        const directory = this.ensure(source, profile);
        this.held.push(key); this.acquisitions.push(key);
        try {return await work(directory);} finally {assert.equal(this.held.pop(), key);}
    }
}
/** `port` selects the connection/credential (admission) endpoint. By default each fixture gets
 * its own free port; a concurrency scenario shares one by passing it explicitly. */
export async function localFixture(t: TestContext, source: ChainSource, options: {realLocks?: boolean; port?: number} = {}) {
    const profile = source === 'hilton' ? 'transport' : 'personal';
    const f = hotelConnectionFixture(t, {profile, port: options.port ?? await freePort(), sessions: root => options.realLocks ? new Sessions(root) : new TrackedSessions(root)});
    const directory = f.sessions.ensure(source, profile);
    const state = new LocalHotelState(source, profile, f.sessions);
    const discovery: Discovery = {version: 1, generation: randomHex(), installationId: legacyInstallationId, extensionId: f.connection.extensionId, legacyPort: f.connection.port,
        credentialPort: f.connection.port, ordinaryPorts: Array.from({length: 8}, (_, i) => f.connection.port + i + 1),
        connector: {release: '1.0.0', build: 'e'.repeat(64), protocol: connectorProtocol, capabilities: connectorCapabilities, registryVersion: 1}};
    const writeDiscovery = async (value = discovery) => writePrivateJSON(path.join(f.bridge, connectorSidecarName), await signConnectorDiscovery(value, f.connection));
    await writeDiscovery();
    const events: string[] = [];
    const hooks: {acceptedDuration?: number; event?: (event: string, params?: unknown) => Promise<void>; proof?: (op: LocalHotelOperation, salt: string) => Promise<AccountObservation>} = {};
    const epoch = randomHex();
    const unlocked = () => {if (f.sessions instanceof TrackedSessions) assert.deepEqual(f.sessions.held, []);};
    const event = async (name: string, params?: unknown) => {unlocked(); events.push(name); await hooks.event?.(name, params);};
    const connect: NonNullable<LocalOperationOptions['connect']> = async options => {
        await event('connect', options);
        const client: OperationClient = {
            async open(params) {await event('admission', params); return {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch}, resumeProof: 'f'.repeat(64), deadline: Date.now() + (hooks.acceptedDuration ?? params.durationMs!)};},
            async call(_reference, method, params) {
                await event(method, params);
                const result = method === 'human.wait' ? {ended: 'completed'} :
                    method === 'tab.retain' ? {resource: {kind: 'retained-resource', id: randomHex()}} :
                    method === 'tab.adopt' || method === 'tab.create' ? {tab: {kind: 'tab', id: randomHex()}, document: null, route: null, ready: 'loading', owned: true} : {confirmed: true};
                return result as never;
            },
            async cancel() {await event('cancel'); return {cancelled: true, effects: 'unknown', cleanup: 'complete'};},
            async finish() {await event('finish'); return {closed: true, cleanup: 'complete'};},
            async close() {await event('disconnect');},
        };
        return client;
    };
    const open = (extra: Partial<LocalOperationOptions> = {}) => LocalHotelOperation.open({state, logicVersion: '1.0.0', purpose: 'authentication', requiredMethods: ['human.wait', 'tab.retain', 'tab.adopt', 'tab.create', 'tab.close'], connect, ...extra});
    const authenticated = (op: LocalHotelOperation, _salt: string): AccountObservation => ({status: 'authenticated', owner: op.reference.owner, capturedAt: Date.now()});
    const driver: AccountDriver = {
        // A provider completes its proof step explicitly (contract 4b); this double does so on return,
        // and before throwing a classified challenge (a completed human-required outcome).
        async prove(op, salt) {
            await event('proof');
            try { return completePage(hooks.proof ? await hooks.proof(op, salt) : authenticated(op, salt)); }
            catch (error) { if (error instanceof HotelError && error.code === 'VERIFICATION_REQUIRED') completePage(undefined); throw error; }
        },
        async humanTab() {await event('human-tab'); return {kind: 'tab', id: randomHex()};},
        async settle() {await event('settle');},
        async credentialDocument() {await event('credential-document'); return {kind: 'document', id: randomHex()};},
    };
    /** Reserves an attempt as if a saved sign-in had just been tried. */
    const suppress = async () => state.reserve(await state.snapshot(), randomHex());
    return {...f, source, profile, directory, state, discovery, writeDiscovery, events, hooks, unlocked, open, driver, authenticated, suppress, connect, epoch};
}
