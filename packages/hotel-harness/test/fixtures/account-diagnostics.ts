// B1 account-diagnostics fixtures: the Hilton and Marriott account entrypoints over the
// existing page models, and a Chrome-shaped Hilton tab (chromeMock + the composed executor)
// for loading, replaced and pending documents. Synthetic pages only (Rule 11).
import type {TestContext} from 'node:test';
import {chromeMock} from '../../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {bundledPrimitiveInjections} from '../../../browser-extension/test/fixtures/hotel-primitives.js';
import {HotelTabLifecycle} from '../../../browser-extension/src/hotel/tab-lifecycle.js';
import {methods} from '../../../browser-extension/src/hotel/connector/contract.js';
import {ComposedExecutor} from '../../../browser-extension/src/hotel/connector/runtime/executor.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../../../browser-extension/src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../../../browser-extension/src/hotel/connector/transport/scheduler.js';
import {command, memoryStore, owner as sessionOwner, peer} from '../../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {hotelAccountProof} from '../../../browser-extension/src/hotel/proof.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {hiltonState} from '../../../hotel-state/src/hilton.js';
import {authAttemptState} from '../../../hotel-state/src/auth-attempt.js';
import {ConnectorError} from '../../src/connector/client.js';
import type {CredentialRecovery} from '../../src/connector/recovery.js';
import type {ConnectorSeams} from '../../src/providers/connector-run.js';
import type {HiltonOperation} from '../../src/providers/hilton/connector-observation.js';
import type {HotelQuery} from '../../src/types.js';
import {identity, localFixture} from './connector-operation.js';
import {FixtureOperation, member, type Scenario} from './hilton-connector.js';

export const noGate = () => undefined;
export const hiltonQuery: HotelQuery = {source: 'hilton', profile: 'transport', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
type Dispatch = (method: any, params: any, options: any) => Promise<unknown>;

/** A connect seam over a page model; tab handles belong to the operation that created them. */
export function ownedConnect(dispatch: Dispatch) {
    const stats = {admissions: 0};
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        return {
            async open(params: {durationMs?: number}) { stats.admissions++; reference.deadline = Date.now() + (params.durationMs ?? 120000); return reference; },
            async call(_reference: unknown, method: string, params: any, callOptions: any) {
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                let result: any;
                try { result = await dispatch(method, params, callOptions); }
                catch (error) { throw error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && !(error instanceof ConnectorError) ? new ConnectorError(error.code as never) : error; }
                if (method === 'tab.create' && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async resume() { return {state: 'active', deadline: reference.deadline, creationStopped: false}; },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    return {connect, stats};
}

/** Saved-credential recovery that counts every invocation (a password dispatch); the
 * Keychain then reports no enrolled credential. */
export function countingCredentials() {
    const calls = {invoked: 0};
    const credentials = async (): Promise<CredentialRecovery> => ({invoke: async () => { calls.invoked++; return 'not-enrolled'; }, receipts: {consume: async () => 'submitted'} as never});
    return {calls, credentials};
}

/** A home document that never exposes the SDK or a native session: every inspection stays pending. */
export const pendingHome: Scenario = {native: true, signedIn: false};

/** Moves `Date.now` forward on demand, so a proof's 20 s window can expire without waiting. */
export function clock(t: TestContext) {
    const real = Date.now.bind(Date);
    let offset = 0;
    t.mock.method(Date, 'now', () => real() + offset);
    return {skip: (ms: number) => { offset += ms; }, reset: () => { offset = 0; }};
}

/** The Hilton account and search entrypoints over the Hilton page model, bound to `member`. */
export async function hiltonEntry(t: TestContext, scenario: Scenario, hook?: (method: string, params: any) => void | Promise<void>) {
    const f = await localFixture(t, 'hilton', {bound: false});
    hiltonState.establishHotelBrowserBinding(f.directory, {version: 1, source: 'hilton', profile: 'transport', extensionId: f.connection.extensionId, establishedAt: 1, ...await hotelAccountProof(identity.salt, member)});
    const pages = new FixtureOperation(scenario);
    t.after(() => pages.close());
    const client = ownedConnect(async (method, params, options) => { await hook?.(method, params); return pages.call(method, params, options); });
    const sent = countingCredentials();
    const connector: ConnectorSeams = {assertWorker: noGate, sessions: f.sessions, connect: client.connect, credentials: sent.credentials};
    // An observer read of the attempt record, not a state transaction: called from inside a
    // saved delivery, a Hilton transaction would (correctly) wait for that delivery's admission.
    const attempt = async () => authAttemptState.readAuthAttempt(f.directory, 'hilton', 'transport');
    return {f, pages, client, sent, connector, attempt};
}

const hiltonHome = 'https://www.hilton.com/en/hilton-honors/guest/my-account/';
const hiltonLogin = 'https://www.hilton.com/en/hilton-honors/login/';
/** The Hilton SDK as the account page exposes it once its scripts ran. */
export const signedInSdk = (number = member) => `window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'${number}'}}})}`;
export const signedOutSdk = "window.authClient={getIsLoggedIn:()=>false};document.body.insertAdjacentHTML('beforeend','<input type=\"password\" aria-label=\"Password\">')";

/** A Chrome-shaped Hilton tab under the composed executor and the real tab lifecycle. `held`
 * pages commit with an interactive DOM while Chrome keeps the tab loading. `onPage` runs the
 * page's own scripts on each committed document. */
export async function hiltonChrome(t: TestContext, options: {held?: (url: string) => boolean; onPage?: (window: any, url: string, id: number) => void; login?: string} = {}) {
    const chrome = chromeMock({extensionId: 'a'.repeat(32), heldLoading: options.held,
        pages: url => url.startsWith(hiltonLogin) ? options.login ?? '<main><h1>Sign In</h1></main>' : url.startsWith('https://www.hilton.com/') ? '<main><h1>My Account</h1></main>' : '<main><h1>Elsewhere</h1></main>'});
    chrome.onPage((id, url) => options.onPage?.(chrome.documents.get(id)!.dom.window, url, id));
    const lifecycle = new HotelTabLifecycle(chrome.api as any, 'b'.repeat(64), bundledPrimitiveInjections.probes.pin);
    await lifecycle.ledger.ready;
    const executor = new ComposedExecutor(chrome.api, lifecycle, bundledPrimitiveInjections);
    const owner = {clientId: randomHex(), operationId: randomHex(), epoch: randomHex()};
    const controller = new AbortController();
    const state = {deadline: Date.now() + 60000};
    const context = (deadline = state.deadline) => ({owner, provider: 'hilton', deadline, signal: controller.signal, bindHandle() {}, capture() {}, releaseCaptures() {}, retainPrivateBytes() {}, async report429() {}});
    t.after(async () => { await executor.settle(owner, Date.now() + 5000).catch(() => undefined); lifecycle.dispose(); chrome.dispose(); });
    const calls: {method: string; params: any}[] = [];
    const op: HiltonOperation = {
        // A call's timeoutMs bounds the executor's deadline, as the session does (no reply race here:
        // deadline enforcement and cost are tested through hiltonTransport).
        call: ((method: string, params: unknown, options?: {timeoutMs?: number}) => {
            calls.push({method, params});
            const deadline = Math.min(state.deadline, options?.timeoutMs === undefined ? Infinity : Date.now() + options.timeoutMs);
            return executor.execute({protocol: 1, requestId: randomHex(), owner, method, params, deadline: state.deadline} as any, context(deadline) as any);
        }) as HiltonOperation['call'],
        remaining: () => state.deadline - Date.now(),
        signal: controller.signal,
        get deadline() { return state.deadline; },
        reference: {owner},
    };
    const tabId = () => [...chrome.tabs.values()].find(tab => tab.url?.startsWith('https://www.hilton.com/') || tab.url === '')!.id!;
    return {chrome, op, calls, state, controller, tabId, home: hiltonHome, login: hiltonLogin};
}

/** The same Chrome-shaped Hilton tab, reached through the real connector session: every call is a
 * wire command whose `timeoutMs` and operation deadline the session enforces (resolveDeadline, the
 * reply race, per-operation serialization behind in-flight work). Like the host's request timer
 * (transport/host.ts), the caller's reply also times out at min(deadline, now + timeoutMs) while the
 * request waits in a queue; the dispatched work is retained, never abandoned, and drained at
 * teardown. `scriptDelayMs` delays chosen Chrome injections; `injections` logs each one's targeting
 * and start/end; `stats` records concurrent executor work and every call with its timeout. */
export async function hiltonTransport(t: TestContext, options: {held?: (url: string) => boolean; onPage?: (window: any, url: string, id: number) => void; login?: string;
    scriptDelayMs?: (script: {world: string; args: unknown[]; documentIds?: string[]}) => number; durationMs?: number} = {}) {
    const chrome = chromeMock({extensionId: 'a'.repeat(32), heldLoading: options.held,
        pages: url => url.startsWith(hiltonLogin) ? options.login ?? '<main><h1>Sign In</h1></main>' : url.startsWith('https://www.hilton.com/') ? '<main><h1>My Account</h1></main>' : '<main><h1>Elsewhere</h1></main>'});
    chrome.onPage((id, url) => options.onPage?.(chrome.documents.get(id)!.dom.window, url, id));
    const scripting = chrome.api.scripting as any, inject = scripting.executeScript.bind(scripting);
    const injections: {world: string; documentTargeted: boolean; delayedMs: number; start: number; end?: number}[] = [];
    scripting.executeScript = async (script: any) => {
        const ms = options.scriptDelayMs?.({world: script.world, args: script.args ?? [], documentIds: script.target?.documentIds}) ?? 0;
        const record: (typeof injections)[number] = {world: script.world, documentTargeted: !!script.target?.documentIds, delayedMs: ms, start: Date.now()};
        injections.push(record);
        try {
            if (ms > 0) await new Promise(resolve => setTimeout(resolve, ms));
            return await inject(script);
        } finally { record.end = Date.now(); }
    };
    const lifecycle = new HotelTabLifecycle(chrome.api as any, 'b'.repeat(64), bundledPrimitiveInjections.probes.pin);
    await lifecycle.ledger.ready;
    const executor = new ComposedExecutor(chrome.api, lifecycle, bundledPrimitiveInjections);
    const stats = {active: 0, maxActive: 0};
    const counted: PrimitiveExecutor = {capabilities: executor.capabilities, settle: (o, deadline) => executor.settle(o, deadline),
        execute: async (c, context) => { stats.active++; stats.maxActive = Math.max(stats.maxActive, stats.active); try { return await executor.execute(c, context); } finally { stats.active--; } }};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), counted);
    const p = peer(), o = sessionOwner(sessions, p), durationMs = options.durationMs ?? 120000;
    const opened = await sessions.dispatch(p, command(o, 'operation.open', {provider: 'hilton', purpose: 'authentication', durationMs}, {deadline: Date.now() + durationMs}));
    if (!opened.ok) throw new Error(opened.error.code);
    const deadline = (opened.result as {deadline: number}).deadline;
    const controller = new AbortController();
    const outstanding = new Set<Promise<unknown>>();
    t.after(async () => {
        await Promise.allSettled([...outstanding]);
        await sessions.dispatch(p, command(o, 'operation.close', {}, {deadline: Date.now() + 10000})).catch(() => undefined); lifecycle.dispose(); chrome.dispose();
    });
    const calls: {method: string; params: any; timeoutMs?: number; at: number; code?: string}[] = [];
    const op: HiltonOperation = {
        call: (async (method: any, params: any, callOptions?: {timeoutMs?: number}) => {
            const call: (typeof calls)[number] = {method, params, timeoutMs: callOptions?.timeoutMs, at: Date.now()};
            calls.push(call);
            const dispatched = sessions.dispatch(p, command(o, method, params, {deadline, ...(callOptions?.timeoutMs !== undefined ? {timeoutMs: callOptions.timeoutMs} : {})}));
            outstanding.add(dispatched); void dispatched.finally(() => outstanding.delete(dispatched)).catch(() => {});
            const end = Math.min(deadline, Date.now() + (callOptions?.timeoutMs ?? methods[method as keyof typeof methods].defaultTimeoutMs));
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timedOut = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), Math.max(1, end - Date.now())); });
            const reply = await Promise.race([dispatched, timedOut]).finally(() => clearTimeout(timer));
            if (reply === 'timeout') { call.code = 'timeout'; throw new ConnectorError(methods[method as keyof typeof methods].cancellation === 'effect-unknown-after-dispatch' ? 'effect-unknown' : 'timeout'); }
            if (!reply.ok) { call.code = reply.error.code; throw new ConnectorError(reply.error.code); }
            return reply.result;
        }) as HiltonOperation['call'],
        remaining: () => deadline - Date.now(),
        signal: controller.signal,
        deadline,
        reference: {owner: o},
    };
    const tabId = () => [...chrome.tabs.values()].find(tab => tab.url?.startsWith('https://www.hilton.com/') || tab.url === '')!.id!;
    return {chrome, op, calls, stats, injections, controller, tabId, home: hiltonHome, login: hiltonLogin};
}
