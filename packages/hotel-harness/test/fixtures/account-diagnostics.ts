// B1 account-diagnostics fixtures: the Hilton and Marriott account entrypoints over the
// existing page models, and a Chrome-shaped Hilton tab (chromeMock + the composed executor)
// for loading, replaced and pending documents. Synthetic pages only (Rule 11).
import type {TestContext} from 'node:test';
import {chromeMock} from '../../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {bundledPrimitiveInjections} from '../../../browser-extension/test/fixtures/hotel-primitives.js';
import {HotelTabLifecycle} from '../../../browser-extension/src/hotel/tab-lifecycle.js';
import {ComposedExecutor} from '../../../browser-extension/src/hotel/connector/runtime/executor.js';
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
    const context = () => ({owner, provider: 'hilton', deadline: state.deadline, signal: controller.signal, bindHandle() {}, capture() {}, releaseCaptures() {}, retainPrivateBytes() {}, async report429() {}});
    t.after(async () => { await executor.settle(owner, Date.now() + 5000).catch(() => undefined); lifecycle.dispose(); chrome.dispose(); });
    const calls: {method: string; params: any}[] = [];
    const op: HiltonOperation = {
        call: ((method: string, params: unknown) => { calls.push({method, params}); return executor.execute({protocol: 1, requestId: randomHex(), owner, method, params, deadline: state.deadline} as any, context() as any); }) as HiltonOperation['call'],
        remaining: () => state.deadline - Date.now(),
        signal: controller.signal,
        get deadline() { return state.deadline; },
        reference: {owner},
    };
    const tabId = () => [...chrome.tabs.values()].find(tab => tab.url?.startsWith('https://www.hilton.com/') || tab.url === '')!.id!;
    return {chrome, op, calls, state, controller, tabId, home: hiltonHome, login: hiltonLogin};
}
