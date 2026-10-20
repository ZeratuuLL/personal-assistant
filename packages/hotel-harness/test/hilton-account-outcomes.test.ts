// Synthetic safety matrix: production driver + production recovery policy. No browser, disk
// account state, credentials or native worker. The composed regressions below separately check
// that the native refusal and login challenge are produced by the actual connector primitives.
import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy} from '../src/connector/recovery.js';
import type {LocalHotelOperation} from '../src/connector/operation.js';
import {HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import type {ConnectorOperation as HiltonOperation} from '../src/providers/connector-observation.js';
import {owner, salt, cookie, FixtureOperation} from './fixtures/hilton-connector.js';
import {hiltonTransport, signedOutSdk} from './fixtures/account-diagnostics.js';

async function recover(driver: HiltonAccountDriver, op: HiltonOperation) {
    const counts = {reservations: 0, saved: 0, human: 0};
    const local = Object.assign(Object.create(op), {
        purpose: 'authentication', snapshot: {source: 'hilton'},
        outsideLocks: (fn: (signal: AbortSignal, end: number) => unknown) => fn(op.signal, op.deadline),
        reserveAttempt: async () => { counts.reservations++; },
        waitForHuman: async () => { counts.human++; throw new Error('SYNTHETIC_HUMAN_STOP'); },
    }) as LocalHotelOperation;
    const policy = new HotelRecoveryPolicy(local, driver, {
        invoke: async () => { counts.saved++; throw new Error('SYNTHETIC_SAVED_STOP'); }, receipts: {} as never,
    });
    const error = await policy.run(async () => 'work').then(() => undefined, (error: unknown) => error);
    return {counts, error};
}
const codeOf = (error: unknown) => (error as {code?: string})?.code;
const paths = ['sdk-negative', 'sdk-positive', 'native-metadata-negative', 'native-guest-negative', 'native-positive', 'login'] as const;
type Path = typeof paths[number];
const facts = (values: Record<string, unknown>) => Object.entries(values).map(([id, value]) => ({id, value}));
const positive = {'sdk.login-before': 'true', 'sdk.promise-before-kind': 'native-promise', 'sdk.login-after': 'true'};
const negative = {'sdk.login-before': 'false', 'page.password-visible': 'true'};
const missing = {'sdk.present': 'false'};
const login = {...missing, 'login-title.present': 'true', 'page.signin-visible': 'true', 'app-shell.present': 'true'};
const codes = ['ownership-mismatch', 'unauthorized-origin', 'rate-limited', 'access-denied', 'redirect-refused', 'graphql-rejected', 'guard-failed', 'effect-unknown', 'cleanup-unconfirmed', 'cancelled', 'timeout', 'network-error', 'document-changed', 'stale-handle', 'node-replaced', 'invalid-result', 'incomplete', 'oversized', 'internal-error', 'future-unlisted-code', 'non-connector-error'] as const;
type Code = typeof codes[number];
type Order = 'no-expiry' | 'expiry-first' | 'stop-first';

/** A deterministic atomic-observation seam. Each successful read allocates a capture. Every
 * awaited call and pause has a unique boundary name; successful controls discover the actual
 * path, so adding a call to the driver automatically adds fault cases at that boundary. */
class MatrixOperation implements HiltonOperation {
    readonly signal = new AbortController().signal;
    readonly reference = {owner};
    readonly deadline = Date.now() + 1000000;
    readonly events: string[] = [];
    readonly delivered = new Set<string>();
    readonly released: string[] = [];
    readonly retained = new Set<string>();
    private counts = new Map<string, number>();
    hit = false;
    private afterStop = false;
    private id = 0;
    private route = 'hilton.home';
    constructor(readonly path: Path, readonly advance: () => void, readonly fault?: {at: string; code: Code; order: Order}) {}
    remaining() {
        if (this.afterStop) { this.afterStop = false; this.advance(); }
        return this.deadline - Date.now();
    }
    private boundary(name: string) {
        const n = (this.counts.get(name) ?? 0) + 1;
        this.counts.set(name, n);
        const at = `${name}#${n}`;
        this.events.push(at);
        if (!this.hit && at === this.fault?.at) {
            this.hit = true;
            if (this.fault.order === 'expiry-first') this.advance();
            if (this.fault.order === 'stop-first') this.afterStop = true;
            throw this.fault.code === 'non-connector-error' ? new Error('unexpected read failure') : new ConnectorError(this.fault.code as never);
        }
    }
    pause = async (ms: number) => { this.boundary(`pause:${ms}`); };
    call: HiltonOperation['call'] = (async (method: string, params: any) => {
        // Even a refused release is an attempted release of this exact delivered capture.
        if (method === 'private.release') this.released.push(params.result.id);
        this.boundary(method + ':' + (params.operation ?? params.endpoint ?? params.ready ?? params.facts?.join(',') ?? ''));
        if (method === 'tab.create' || method === 'tab.navigate') this.route = params.route;
        const state = {tab: {kind: 'tab', id: 'a'.repeat(32)}, document: {kind: 'document', id: 'b'.repeat(32)}, route: this.route, ready: 'complete', owned: true};
        if (method === 'private.release') { this.retained.delete(params.result.id); return {}; }
        if (method === 'tab.close') { this.retained.clear(); return {}; }
        if (method.startsWith('tab.')) return state;
        if (method === 'document.probe') return {facts: facts({'document.ready': 'complete', 'login.shape': 'combined', 'login.submit': 'sign-in', 'login.settled': 'true'})};
        let values: Record<string, unknown>;
        if (params.operation === 'hilton.session') values = this.path === 'sdk-positive' ? positive : this.path === 'sdk-negative' ? negative : this.path === 'login' ? login : missing;
        else if (params.operation === 'hilton.configuration') values = {'config.present': 'true', 'config.own-data': 'true', 'native-config.kind': 'auth'};
        else if (params.operation === 'hilton.native-metadata') values = this.path === 'login' ? {'metadata.envelope': 'absent'} : {
            'metadata.envelope': 'valid', 'metadata.corporate': 'false', 'metadata.guest-valid': 'true',
            'metadata.token-kind': this.path === 'native-metadata-negative' ? 'app' : 'user', 'metadata.negative-form': 'true',
        };
        else values = {'http.status': this.path === 'native-guest-negative' ? 401 : 200, 'response.json': 'true', 'graphql.errors-shape': 'absent',
            'guest.request-response-equal': 'equal', 'metadata.before-after-equal': 'equal', 'metadata.user-token': 'true', 'metadata.non-corporate': 'true'};
        const id = String(++this.id).padStart(32, '0');
        this.delivered.add(id); this.retained.add(id);
        return {result: {kind: 'private-result', id}, capturedAt: Date.now(), complete: true, facts: facts(values), identities: ['hilton.member-sdk', 'hilton.member-native', 'hilton.guest'].map(id => ({id, shape: 'valid'}))};
    }) as HiltonOperation['call'];
}

const retryable = ['document-changed', 'stale-handle', 'node-replaced', 'invalid-result', 'incomplete', 'oversized', 'internal-error'];
function terminal(at: string, code: Code, path: Path) {
    // Local readiness timeouts alone are inconclusive. Guest reads, effects and cleanup have
    // no retry allowance; the generic read allowlist is closed and tested with an unknown code.
    if (at.startsWith('private.release') || at.startsWith('tab.create') || at.startsWith('tab.navigate') || at.startsWith('fetch.read')) return true;
    if (code === 'timeout' && (at.startsWith('tab.wait') || at.startsWith('tab.state') || at.startsWith('document.probe:document.ready'))) return false;
    if (at.startsWith('tab.state') && ['native-positive', 'native-guest-negative'].includes(path)) return true;
    return !retryable.includes(code);
}

test('construction: every discovered proof boundary × rejected outcome class × expiry order preserves policy stops and releases captures', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let cases = 0, boundaries = 0;
    for (const path of paths) {
        const baseline = new MatrixOperation(path, () => { now += 61000; });
        const control = new HiltonAccountDriver({pause: baseline.pause});
        assert.equal((await control.prove(baseline, salt)).status, path.endsWith('positive') ? 'authenticated' : 'signed-out', path);
        const points = [...baseline.events];
        // Also cover the existing-tab navigation admission boundary (prove after a prior proof).
        await control.prove(baseline, salt);
        points.push(baseline.events.find(event => event.startsWith('tab.navigate'))!);
        boundaries += points.length;
        for (const at of points) for (const code of codes) for (const order of ['no-expiry', 'expiry-first', 'stop-first'] as const) {
            // A pause can only reject for cancellation in production; arbitrary read failures at
            // that boundary are impossible and would test the injected test callback, not a call.
            if (at.startsWith('pause:') && code !== 'cancelled') continue;
            const op = new MatrixOperation(path, () => { now += 61000; }, {at, code, order});
            const driver = new HiltonAccountDriver({pause: op.pause});
            if (at.startsWith('tab.navigate')) await driver.prove(op, salt);
            const {counts, error} = await recover(driver, op);
            const label = `${path} ${at} ${code} ${order}`;
            assert.equal(op.hit, true, label);
            if (terminal(at, code, path)) {
                assert.deepEqual(counts, {reservations: 0, saved: 0, human: 0}, label);
                assert.ok(error, label);
            }
            assert.deepEqual([...op.released].sort(), [...op.delivered].sort(), `${label}: every delivered capture gets exactly one release attempt`);
            if (!at.startsWith('private.release')) assert.equal(op.retained.size, 0, label);
            await driver.settle(op);
            assert.equal(op.retained.size, 0, `${label}: operation cleanup releases any refused capture`);
            cases++;
        }
    }
    t.diagnostic(`${boundaries} discovered boundaries; ${cases} boundary/class/order cases`);
});

const wrapped = (base: HiltonOperation, call: HiltonOperation['call']): HiltonOperation => ({
    call, remaining: () => base.remaining(), get signal() { return base.signal; }, get deadline() { return base.deadline; }, reference: base.reference,
});
for (const code of ['document-changed', 'stale-handle', 'node-replaced'] as const) for (const policy of [false, true]) {
    test(`native guest ${code} remains terminal before a saved-eligible page (${policy ? 'policy' : 'driver'})`, async t => {
        const fixture = new FixtureOperation({native: true});
        t.after(() => fixture.close());
        let refused = 0;
        const op = wrapped(fixture, (async (method: any, params: any, options: any) => {
            if (method === 'fetch.read' && !refused++) {
                (fixture as any).all.at(-1).win.eval(signedOutSdk);
                throw new ConnectorError(code);
            }
            return fixture.call(method, params, options);
        }) as HiltonOperation['call']);
        const driver = new HiltonAccountDriver({pause: async () => {}});
        const result = policy ? await recover(driver, op) : {error: await driver.prove(op, salt).catch(error => error)};
        assert.equal(codeOf(result.error), code);
        if ('counts' in result) assert.deepEqual(result.counts, {reservations: 0, saved: 0, human: 0});
        assert.equal(driver.trace.polls, 0, 'the refused inspection never returns for another poll');
        assert.equal(fixture.calls.filter(call => call.params.operation === 'hilton.session').length, 1);
        assert.equal(fixture.budget.captures.size, 0);
        await driver.settle(fixture);
    });
}
for (const policy of [false, true]) {
    test(`native guest visible-pending refusal through transport survives cancelled navigation (${policy ? 'policy' : 'driver'})`, async t => {
        const h = await hiltonTransport(t, {onPage: win => {
            win.eval("window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}");
            win.document.cookie = cookie();
        }});
        let refused = false;
        const op = wrapped(h.op, (async (method: any, params: any, options: any) => {
            if (method !== 'fetch.read') return h.op.call(method, params, options);
            const id = h.tabId(), tab = h.chrome.tabs.get(id)!;
            h.chrome.navigatePending(id, h.login);
            try { return await h.op.call(method, params, options); }
            catch (error) { refused = true; throw error; }
            finally {
                delete tab.pendingUrl; tab.url = h.home; h.chrome.finishLoading(id);
                h.chrome.documents.get(id)!.dom.window.eval(signedOutSdk);
            }
        }) as HiltonOperation['call']);
        const driver = new HiltonAccountDriver({pause: async () => {}});
        const result = policy ? await recover(driver, op) : {error: await driver.prove(op, salt).catch(error => error)};
        assert.equal(refused, true);
        assert.equal(codeOf(result.error), 'document-changed');
        if ('counts' in result) assert.deepEqual(result.counts, {reservations: 0, saved: 0, human: 0});
        assert.equal(h.calls.filter(call => call.method === 'sdk.read' && call.params.operation === 'hilton.session').length, 1);
        assert.equal(h.calls.filter(call => call.method === 'private.release' && !call.code).length, 3);
        await driver.settle(h.op);
    });
}
for (const code of ['ownership-mismatch', 'cleanup-unconfirmed', 'network-error'] as const) for (const policy of [false, true]) {
    test(`real login challenge with ${code} release failure (${policy ? 'policy' : 'driver'})`, async t => {
        const fixture = new FixtureOperation({native: true, signedIn: false});
        t.after(() => fixture.close());
        let releases = 0, challenge = false;
        const op = wrapped(fixture, (async (method: any, params: any, options: any) => {
            const win = (fixture as any).all.at(-1)?.win;
            if (method === 'tab.wait' && win && !win.document.getElementById('__NEXT_DATA__')) {
                win.document.title = 'Hilton Honors Login';
                win.document.body.insertAdjacentHTML('beforeend', '<script id="__NEXT_DATA__" type="application/json">{}</script><button>Sign In</button>');
            }
            if (method === 'document.probe' && params.facts.includes('login.shape')) win.document.body.insertAdjacentHTML('beforeend', '<input autocomplete="one-time-code">');
            const value: any = await fixture.call(method, params, options);
            if (method === 'document.probe' && params.facts.includes('login.shape')) challenge = value.facts.some((f: any) => f.id === 'login.shape' && f.value === 'challenge');
            // Release took effect, but its acknowledgement failed: it must still end recovery.
            if (method === 'private.release' && ++releases === 1) throw new ConnectorError(code);
            return value;
        }) as HiltonOperation['call']);
        const driver = new HiltonAccountDriver({pause: async () => {}});
        const result = policy ? await recover(driver, op) : {error: await driver.prove(op, salt).catch(error => error)};
        assert.equal(challenge, true, 'the actual login probe observed the OTP field');
        assert.equal(codeOf(result.error), code);
        if ('counts' in result) assert.deepEqual(result.counts, {reservations: 0, saved: 0, human: 0});
        assert.equal(releases, 4, 'a failed acknowledgement does not skip the remaining releases');
        assert.equal(fixture.budget.captures.size, 0);
        await driver.settle(fixture);
    });
}

const stopKinds = (at: string) => at.startsWith('sdk.read:hilton.session') ? ['denied', 'site', 'network'] :
    at.startsWith('sdk.read:hilton.configuration') ? ['site'] : at.startsWith('sdk.read:hilton.native-metadata') ? ['denied', 'site'] :
    at.startsWith('fetch.read') ? ['denied', 'site', 'network'] : at.startsWith('document.probe:login.shape') ? ['denied', 'challenge'] : [];
function stopValue(at: string, value: any, kind: string) {
    if (at.startsWith('document.probe')) value.facts = facts({'login.shape': kind, 'login.settled': 'true'});
    else if (at.startsWith('fetch.read')) value.facts = facts({'http.status': kind === 'denied' ? 403 : kind === 'network' ? 500 : 200});
    else if (at.startsWith('sdk.read:hilton.configuration')) value.facts = facts({'config.present': 'true', 'config.own-data': 'true', 'native-config.kind': 'unknown'});
    else if (at.startsWith('sdk.read:hilton.native-metadata')) value.facts = facts(kind === 'denied' ? {'page.refusal': 'true'} : {'metadata.envelope': 'invalid'});
    else value.facts = facts(kind === 'denied' ? {'page.refusal': 'true'} : kind === 'site' ? {'sdk.error-phase': 'method-before'} : {...positive, 'sdk.error-phase': 'await'});
}

test('construction: every fulfilled stop boundary × stop class × cleanup outcome × expiry order vetoes saved recovery', async t => {
    let now = Date.now(), cases = 0;
    t.mock.method(Date, 'now', () => now);
    for (const path of paths) {
        const baseline = new MatrixOperation(path, () => {});
        await new HiltonAccountDriver({pause: baseline.pause}).prove(baseline, salt);
        for (const at of baseline.events) for (const kind of stopKinds(at)) for (const cleanup of ['success', 'ownership-mismatch', 'cleanup-unconfirmed', 'network-error']) for (const order of ['no-expiry', 'expiry-first', 'stop-first'] as const) {
            const base = new MatrixOperation(path, () => {});
            let hit = false, tail = false, released = false;
            const counts = new Map<string, number>();
            const op = wrapped(base, (async (method: any, params: any, options: any) => {
                const name = method + ':' + (params.operation ?? params.endpoint ?? params.ready ?? params.facts?.join(',') ?? '');
                const n = (counts.get(name) ?? 0) + 1; counts.set(name, n);
                if (hit && !tail && order === 'stop-first') { tail = true; now += 61000; }
                const value: any = await base.call(method, params, options);
                if (`${name}#${n}` === at && !hit) {
                    hit = true; stopValue(at, value, kind);
                    if (order === 'expiry-first') now += 61000;
                }
                if (method === 'private.release' && hit && !released) { released = true; if (cleanup !== 'success') throw new ConnectorError(cleanup as never); }
                return value;
            }) as HiltonOperation['call']);
            const driver = new HiltonAccountDriver({pause: base.pause});
            const {counts: policyCounts, error} = await recover(driver, op);
            const label = `${path} ${at} ${kind} ${cleanup} ${order}`;
            assert.equal(hit, true, label);
            assert.equal(policyCounts.reservations, 0, label);
            assert.equal(policyCounts.saved, 0, label);
            // Contract 4b: a stop whose result arrives after the page end is late and dropped, and a
            // challenge selects the human slot only when its proof completed before the end.
            assert.equal(policyCounts.human, kind === 'challenge' && cleanup === 'success' && order === 'no-expiry' ? 1 : 0, label);
            if (cleanup !== 'success') assert.equal(codeOf(error), cleanup, label);
            assert.deepEqual([...base.released].sort(), [...base.delivered].sort(), label);
            assert.equal(base.retained.size, 0, label);
            await driver.settle(base);
            cases++;
        }
    }
    t.diagnostic(`${cases} fulfilled-stop/cleanup/order cases`);
});

test('construction: final snapshots cannot erase any fulfilled SDK or login-probe stop, in either expiry order', async t => {
    let now = Date.now(), cases = 0;
    t.mock.method(Date, 'now', () => now);
    for (const kind of ['denied', 'site', 'network', 'challenge']) for (const tail of ['same', 'changed', 'unsettled', 'timeout', 'ownership-mismatch', 'network-error']) for (const order of ['no-expiry', 'expiry-first', 'stop-first'] as const) {
        const base = new MatrixOperation(kind === 'challenge' ? 'login' : 'sdk-negative', () => {});
        let hit = false, sampled = false;
        const op = wrapped(base, (async (method: any, params: any, options: any) => {
            const target = kind === 'challenge' ? method === 'document.probe' && params.facts.includes('login.shape') : method === 'sdk.read' && params.operation === 'hilton.session';
            if (hit && method === 'tab.state' && !sampled) {
                sampled = true;
                if (order === 'stop-first') now += 61000;
                if (['timeout', 'ownership-mismatch', 'network-error'].includes(tail)) throw new ConnectorError(tail as never);
                const state: any = await base.call(method, params, options);
                if (tail === 'changed') state.document = {kind: 'document', id: 'c'.repeat(32)};
                if (tail === 'unsettled') state.document = null;
                return state;
            }
            const value: any = await base.call(method, params, options);
            if (target && !hit) {
                hit = true;
                stopValue(kind === 'challenge' ? 'document.probe' : 'sdk.read:hilton.session', value, kind);
                if (order === 'expiry-first') now += 61000;
            }
            return value;
        }) as HiltonOperation['call']);
        const driver = new HiltonAccountDriver({pause: base.pause});
        const {counts} = await recover(driver, op);
        const label = `${kind} ${tail} ${order}`;
        assert.equal(hit, true, label);
        assert.equal(sampled, order !== 'expiry-first', label);
        assert.equal(counts.reservations, 0, label);
        assert.equal(counts.saved, 0, label);
        const terminalTail = sampled && ['ownership-mismatch', 'network-error'].includes(tail);
        assert.equal(counts.human, kind === 'challenge' && !terminalTail && order === 'no-expiry' ? 1 : 0, label);
        assert.deepEqual([...base.released].sort(), [...base.delivered].sort(), label);
        assert.equal(base.retained.size, 0, label);
        await driver.settle(base);
        cases++;
    }
    t.diagnostic(`${cases} final-continuity/stop/order cases`);
});

test('construction: an observed native replacement survives a later page end; a late snapshot and other snapshot states never manufacture that stop', async t => {
    let now = Date.now(), cases = 0;
    t.mock.method(Date, 'now', () => now);
    for (const path of paths) {
        const baseline = new MatrixOperation(path, () => {});
        await new HiltonAccountDriver({pause: baseline.pause}).prove(baseline, salt);
        for (const at of baseline.events.filter(event => event.startsWith('tab.state'))) for (const state of ['same', 'changed', 'unsettled', 'loading']) for (const order of ['no-expiry', 'expiry-first', 'stop-first'] as const) {
            const base = new MatrixOperation(path, () => {});
            let hit = false, tail = false, snapshots = 0;
            const op = wrapped(base, (async (method: any, params: any, options: any) => {
                if (hit && !tail && order === 'stop-first') { tail = true; now += 61000; }
                const value: any = await base.call(method, params, options);
                if (method === 'tab.state' && `tab.state:#${++snapshots}` === at && !hit) {
                    hit = true;
                    if (state === 'changed') value.document = {kind: 'document', id: 'c'.repeat(32)};
                    if (state === 'unsettled') value.document = null;
                    if (state === 'loading') value.ready = 'loading';
                    if (order === 'expiry-first') now += 61000;
                }
                return value;
            }) as HiltonOperation['call']);
            const driver = new HiltonAccountDriver({pause: base.pause});
            const {counts, error} = await recover(driver, op);
            const label = `${path} ${at} ${state} ${order}`;
            assert.equal(hit, true, label);
            // A changed snapshot that arrives after the page end is late and observes nothing.
            if (state === 'changed' && ['native-positive', 'native-guest-negative'].includes(path) && order !== 'expiry-first') {
                assert.deepEqual(counts, {reservations: 0, saved: 0, human: 0}, label);
                assert.equal(codeOf(error), 'SITE_CHANGED', label);
            } else assert.notEqual(codeOf(error), 'SITE_CHANGED', label);
            assert.deepEqual([...base.released].sort(), [...base.delivered].sort(), label);
            assert.equal(base.retained.size, 0, label);
            await driver.settle(base);
            cases++;
        }
    }
    t.diagnostic(`${cases} successful-snapshot/class/order cases`);
});
