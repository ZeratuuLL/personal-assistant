// Regressions for the 2.10.2.7 round-2 review (run/page-guard-r/verdict-2.md), one per finding, plus
// the generic seam rules that make them hold for every provider: a counted candidate's lost or
// inconclusive continuity always vetoes; no underlying effect dispatches after the end; validation is
// inside the page step; a release failure always surfaces and blocks publication; a terminal read
// failure never becomes authority. Real provider drivers over their page fixtures, the production
// policy and the real LocalHotelOperation; synthetic pages, isolated state and credential doubles only
// (Rule 11). The six finding cases use only interfaces that exist at 54f9e47, so they can be run as a
// negative control against that head.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {Method, Params, Results} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {admitCredentialDelivery} from '../src/connector/credential-admission.js';
import {PageGuard, withPage, type PageCallTarget} from '../src/connector/page-budget.js';
import {HotelRecoveryPolicy, InvocationAuth, type CredentialRecovery} from '../src/connector/recovery.js';
import {HotelError} from '../src/errors.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {IhgAccountDriver} from '../src/providers/ihg/connector-account.js';
import type {IhgAnchorStore} from '../src/providers/ihg/connector-anchor.js';
import {marriottMethods} from '../src/providers/marriott/account.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {localFixture} from './fixtures/connector-operation.js';
import {fastTiming, marriottEngineFixture} from './fixtures/marriott-connector.js';
import {salt} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {shortPages} from './fixtures/page-guard.js';

const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>';
const home = '<main><h1>Marriott Bonvoy</h1></main>';
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const timedOut = (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT';
type Fixture = Awaited<ReturnType<typeof localFixture>>;
/** A provider step inside an explicit page whose restrictions (saved-veto writes) are counted. */
async function counted<T>(provider: 'hilton' | 'ihg' | 'marriott', work: (page: PageGuard) => Promise<T>, kind: 'initial-proof' | 'credential-preparation' = 'initial-proof') {
    let restrictions = 0;
    const page = new PageGuard({kind, provider, operationEnd: Number.MAX_SAFE_INTEGER, onRestrict: () => { restrictions++; }});
    const value = await withPage(page, async guard => { const v = await work(guard); if (guard.state === 'open') guard.complete(); return v; }).catch((error: unknown) => error);
    return {value, restrictions: () => restrictions};
}
/** Holds the local state revalidation that `when` selects until `release` is called. */
function holdRevalidation(f: Fixture, when: (admission: {permit?: unknown} | undefined) => boolean) {
    let release!: () => void, held = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const revalidate = f.state.revalidate.bind(f.state);
    f.state.revalidate = (async (expected: never, admission?: never) => {
        if (!held && when(admission)) { held = true; await gate; }
        return revalidate(expected, admission);
    }) as typeof f.state.revalidate;
    return {release, heldOnce: () => held};
}
/** A sealed-channel double that only counts dispatches (no password exists). */
function dispatches() {
    const seen = {invokes: 0};
    const credentials: CredentialRecovery = {invoke: async () => { seen.invokes++; return 'dispatched'; }, receipts: {consume: async () => 'submitted'} as never};
    return {seen, credentials};
}
const marriottCheck = (f: Awaited<ReturnType<typeof marriottEngineFixture>>, invocation: InvocationAuth) =>
    verifyAccount({source: 'marriott', profile: 'personal', action: 'check', methods: marriottMethods, driver: () => new MarriottAccountDriver({...fastTiming, accountGapMs: 5}), invocation, onHumanLogin: () => {}, onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: (async () => dispatches().credentials) as never}}).then(() => 'verified', (error: unknown) => (error as HotelError).code);

test('finding 1: IHG counts an authenticated candidate too: losing its final continuity vetoes, and the later clean negative pair cannot clear it', async t => {
    const pages = new IhgFixtureOperation({account: 'signed-in'});
    t.after(() => pages.close());
    let read = false, replaced = false;
    const call = pages.call.bind(pages);
    pages.call = (async (method: any, params: any, options: any) => {
        if (method === 'tab.state' && read && !replaced) {
            // At the authenticated read's required continuity check the site has replaced the document
            // with a signed-out page; everything after it is clean.
            replaced = true;
            (pages as unknown as {signedIn: boolean}).signedIn = false;
            await call('tab.navigate', {tab: params.tab, route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation', actionId: randomHex()}, {});
            return call(method, params, options);
        }
        const value = await call(method, params, options);
        if (method === 'sdk.read') read = true;
        return value;
    }) as typeof pages.call;
    const {value, restrictions} = await counted('ihg', () => new IhgAccountDriver({pause: async () => {}}).prove(pages, salt));
    assert.equal(replaced, true);
    assert.deepEqual(value, {status: 'signed-out'}, 'the later clean pair still proves the negative');
    assert.ok(restrictions() >= 1, 'but the authenticated candidate that lost its continuity keeps the saved veto');
});

test('finding 2: Marriott preparation restricts an inconclusive readiness sample after a counted form candidate, even one its polling consumed', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: home});
    const op = await f.open('authentication');
    t.after(() => op.close(true));
    let shapes = 0, inconclusive = 0;
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        const value: any = await dispatch(method, params);
        if (method === 'document.probe' && params.facts.includes('marriott.login-event.recorder')) shapes++;
        // After the first ready form, the next readiness observation sees Chrome loading with no document.
        if (method === 'tab.state' && shapes === 1 && inconclusive === 0) { inconclusive++; return {...value, document: null, ready: 'loading'}; }
        return value;
    };
    const marriott = new MarriottAccountDriver({...fastTiming, accountGapMs: 5});
    const {value, restrictions} = await counted('marriott', () => marriott.credentialDocument(op, () => marriott.humanTab(op)), 'credential-preparation');
    assert.equal(inconclusive, 1);
    assert.equal((value as {kind?: string}).kind, 'document', 'the later stable pair still prepares the document');
    assert.ok(restrictions() >= 1, 'the lost sample of the counted candidate keeps the saved veto');
    await marriott.settle(op).catch(() => undefined);
});

test('finding 3: an IHG adoption held before dispatch never dispatches after the page end (real operation, real driver)', async t => {
    shortPages(t, 80);
    const f = await localFixture(t, 'ihg'), op = await f.open();
    const hold = holdRevalidation(f, () => true);
    try {
        const reference = {installationId: op.installationId, epoch: randomHex(), provider: 'ihg', purpose: 'ihg-anchor', resource: {kind: 'retained-resource', id: randomHex()}} as const;
        const anchors = {read: () => reference, write() {}, clear() {}} as unknown as IhgAnchorStore;
        const driver = new IhgAccountDriver({anchors, pause: async () => {}});
        const started = Date.now();
        const error = await withPage(new PageGuard({kind: 'initial-proof', provider: 'ihg', operationEnd: op.deadline}), () => driver.prove(op, salt)).then(() => undefined, (caught: unknown) => caught);
        assert.ok(timedOut(error), String(error));
        assert.ok(Date.now() - started < 250, `retired at the page end (${Date.now() - started} ms)`);
        assert.equal(hold.heldOnce(), true, 'the adoption was held in its pre-call revalidation');
        assert.equal(f.events.includes('tab.adopt'), false, 'nothing dispatched before the end');
        hold.release();
        await sleep(150);
        assert.equal(f.events.includes('tab.adopt'), false, 'the released continuation dispatched nothing after the end');
    } finally { hold.release(); await op.close(true); }
});

test('finding 4: credential admission\'s post-permit validation and the step\'s pre-call validation retire at the page end; the permit is released and nothing dispatches late', async t => {
    shortPages(t, 80);
    for (const held of ['post-permit', 'pre-call'] as const) {
        const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), c = dispatches();
        f.hooks.proof = async () => ({status: 'signed-out'});
        const op = await f.open();
        const hold = holdRevalidation(f, admission => held === 'post-permit' ? admission?.permit !== undefined : true);
        try {
            const started = Date.now();
            // A policy still pending well after the 80 ms cap has not retired at the page end.
            const error = await Promise.race([new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => assert.fail('no work')).then(() => undefined, (caught: unknown) => caught), sleep(1500).then(() => 'pending' as const)]);
            const elapsed = Date.now() - started;
            assert.notEqual(error, 'pending', `${held}: the policy remained pending at ${elapsed} ms instead of retiring at the page end`);
            assert.ok(timedOut(error), `${held}: ${String(error)}`);
            assert.ok((error as HotelError).step!.startsWith(held === 'post-permit' ? 'page-credential-preparation-' : 'page-initial-proof-'), (error as HotelError).step);
            assert.ok(elapsed < 250, `${held}: retired at the page end (${elapsed} ms), not when the hold released`);
            assert.equal(hold.heldOnce(), true);
            hold.release();
            await sleep(150);
            assert.equal(c.seen.invokes, 0, 'no late dispatch');
            assert.equal(invocation.savedOpen(), true, 'the saved slot was never taken');
            if (held === 'post-permit') {
                assert.equal(f.events.includes('human.wait'), false);
                const permit = await admitCredentialDelivery(f.discovery.credentialPort, {owner: {}, deadline: Date.now() + 1000});
                permit.release(permit['owner' as never] as never);
            } else assert.equal(f.events.includes('proof'), false, 'the step never started after the end');
        } finally { hold.release(); await op.close(true); }
    }
});

test('finding 5: a Marriott challenge whose capture release fails is a cleanup failure, never a completed human-required outcome', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn.replace('<form', '<div role="alert">Verify your identity</div><form')} : {html: home});
    f.site.identity = () => ({status: 401, body: {}});
    f.site.session = () => ({status: 401, body: {}});
    const dispatch = f.site.dispatch.bind(f.site);
    let releases = 0;
    f.site.dispatch = async (method, params) => {
        const value = await dispatch(method, params);
        if (method === 'private.release') { releases++; throw Object.assign(new Error('unconfirmed'), {code: 'cleanup-unconfirmed'}); }
        return value;
    };
    const invocation = new InvocationAuth();
    const result = await marriottCheck(f, invocation);
    assert.ok(releases >= 1, 'the delivered capture got its release attempt');
    assert.equal(result, 'HOTEL_CLEANUP_FAILED');
    assert.equal(f.site.calls.some(c => c.method === 'human.wait'), false, 'no recovery layer over unconfirmed settlement');
    assert.equal(invocation.savedVeto, true);
});

test('finding 6: a Marriott account network failure stays terminal: no human slot, no completed unknown', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: home});
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => { if (method === 'fetch.read') throw Object.assign(new Error('offline'), {code: 'network-error'}); return dispatch(method, params); };
    const invocation = new InvocationAuth();
    const result = await marriottCheck(f, invocation);
    assert.equal(result, 'NETWORK_ERROR');
    assert.equal(f.site.calls.some(c => c.method === 'human.wait'), false);
    assert.equal(invocation.takeHuman(), true, 'the human slot was never consumed');
});

// ---- The generic seam rules behind the findings ----

const tab = {kind: 'tab', id: 'c'.repeat(32)} as const, document = {kind: 'document', id: 'b'.repeat(32)} as const;
const state = (overrides: Partial<Results<'tab.state'>> = {}): Results<'tab.state'> => ({tab, document, route: null, ready: 'interactive', owned: true, ...overrides});
/** An operation whose calls answer from `answers` in order; private releases may be made to fail. */
function scripted(answers: Array<Results<Method> | Error>, options: {releaseFails?: boolean} = {}) {
    const seen: {method: Method; options: unknown}[] = [];
    const op: PageCallTarget = {call: (<M extends Method>(method: M, _params: Params<M>, callOptions?: unknown) => {
        seen.push({method, options: callOptions});
        if (method === 'private.release') return options.releaseFails ? Promise.reject(new ConnectorError('cleanup-unconfirmed')) : Promise.resolve({released: true} as never);
        const next = answers.shift();
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next as never);
    }) as PageCallTarget['call']};
    return {op, seen};
}
const guard = (kind: 'initial-proof' | 'credential-preparation' = 'initial-proof', onRestrict?: () => void) => new PageGuard({kind, provider: 'ihg', operationEnd: Number.MAX_SAFE_INTEGER, onRestrict});

test('seam: inside a counted scope any observation that does not confirm the candidate document restricts; outside it does not', async () => {
    for (const [name, answer, restricted] of [
        ['same document, interactive', state(), false], ['same document, complete', state({ready: 'complete'}), false],
        ['loading, no document', state({document: null, ready: 'loading'}), true], ['another document', state({document: {kind: 'document', id: 'e'.repeat(32)}}), true],
        ['unregistered landing', state({document: null, route: null, ready: 'complete', pageDisposition: 'unregistered'} as never), true],
        ['refused for a changed context', new ConnectorError('document-changed'), true], ['refused as stale', new ConnectorError('stale-handle'), true],
    ] as const) {
        let vetoed = 0;
        const page = guard('initial-proof', () => { vetoed++; }), s = scripted([answer]);
        await page.counted(document, () => page.call(s.op, 'tab.state', {tab}).catch(() => undefined));
        assert.equal(vetoed > 0, restricted, name);
        // The same sample before any candidate exists is ordinary loading.
        const loading = guard('initial-proof', () => { vetoed++; }), again = scripted([answer]);
        vetoed = 0;
        await loading.call(again.op, 'tab.state', {tab}).catch(() => undefined);
        assert.equal(vetoed, 0, name + ' (no candidate)');
    }
    // Work that escapes a counted scope with an error leaves the candidate unconfirmed: it restricts too.
    let vetoed = 0;
    const page = guard('initial-proof', () => { vetoed++; });
    await assert.rejects(page.counted(document, async () => { throw new HotelError('NETWORK_ERROR'); }));
    assert.equal(vetoed, 1);
});

test('seam: a mandatory release that fails inside the step blocks publication even when the provider swallows the rejection', async () => {
    const s = scripted([], {releaseFails: true});
    const error = await withPage(guard(), async page => {
        await page.call(s.op, 'private.release', {result: {kind: 'private-result', id: 'a'.repeat(32)}}).catch(() => undefined);
        page.complete();
        return 'published';
    }).then(() => undefined, (caught: unknown) => caught);
    assert.ok(error instanceof ConnectorError && error.code === 'cleanup-unconfirmed', String(error));
});

test('seam: a required read refused for a terminal reason forbids completion; an inconclusive refusal does not', async () => {
    for (const [method, code, terminal] of [['fetch.read', 'network-error', true], ['sdk.read', 'ownership-mismatch', true], ['tab.state', 'effect-unknown', true], ['document.probe', 'cleanup-unconfirmed', true],
        ['sdk.read', 'internal-error', false], ['document.probe', 'timeout', false], ['tab.wait', 'timeout', false], ['sdk.read', 'document-changed', false]] as const) {
        const page = guard(), s = scripted([new ConnectorError(code)]);
        await page.call(s.op, method, {} as never).catch(() => undefined);
        if (terminal) assert.throws(() => page.complete(), (error: unknown) => error instanceof ConnectorError && error.code === code, `${method} ${code}`);
        else { page.complete(); assert.equal(page.state, 'completed', `${method} ${code}`); }
    }
});

test('seam: the outer step work retires at the fixed end whatever it awaits; a bound method\'s own calls pass the seam and carry the end', async t => {
    shortPages(t, 80);
    const started = Date.now();
    const error = await Promise.race([withPage(guard(), () => new Promise<never>(() => {})).then(() => undefined, (caught: unknown) => caught), sleep(1500).then(() => 'pending' as const)]);
    assert.notEqual(error, 'pending', 'the step remained pending instead of retiring at the end');
    assert.ok(timedOut(error), String(error));
    assert.ok(Date.now() - started < 250, `retired at the end (${Date.now() - started} ms)`);
    const page = guard(), s = scripted([state()]);
    const op = Object.assign(s.op, {async adopt(this: PageCallTarget) { return this.call('tab.state', {tab}); }});
    await page.bind(op).adopt();
    assert.deepEqual(s.seen.map(entry => [entry.method, (entry.options as {end?: number})?.end]), [['tab.state', page.end]], 'the internal call carried the fixed end');
    page.stop(new HotelError('ACCESS_DENIED'));
    assert.throws(() => page.bind(op).adopt(), (caught: unknown) => caught instanceof HotelError && caught.code === 'ACCESS_DENIED', 'no method runs on a stopped guard');
    assert.equal(s.seen.length, 1);
});

// ---- Round-3 review (run/page-guard-r/verdict-3.md) ----

test('round 3 finding 1: a held IHG adoption never dispatches after page retirement even when the wall clock rolls back', async t => {
    shortPages(t, 100);
    const f = await localFixture(t, 'ihg'), op = await f.open();
    const real = Date.now.bind(Date);
    let rolledBack = false;
    // While adoption's pre-call revalidation is held, the wall clock rolls back 10 s; the monotonic clock keeps running.
    const hold = holdRevalidation(f, () => true);
    const revalidate = f.state.revalidate;
    f.state.revalidate = (async (expected: never, admission?: never) => { if (!rolledBack) { rolledBack = true; t.mock.method(Date, 'now', () => real() - 10000); } return revalidate(expected, admission); }) as typeof f.state.revalidate;
    try {
        const reference = {installationId: op.installationId, epoch: randomHex(), provider: 'ihg', purpose: 'ihg-anchor', resource: {kind: 'retained-resource', id: randomHex()}} as const;
        const anchors = {read: () => reference, write() {}, clear() {}} as unknown as IhgAnchorStore;
        const page = new PageGuard({kind: 'initial-proof', provider: 'ihg', operationEnd: op.deadline});
        const error = await Promise.race([withPage(page, () => new IhgAccountDriver({anchors, pause: async () => {}}).prove(op, salt)).then(() => undefined, (caught: unknown) => caught), sleep(1500).then(() => 'pending' as const)]);
        assert.ok(timedOut(error), String(error));
        assert.equal(rolledBack, true); assert.equal(hold.heldOnce(), true);
        assert.equal(f.events.includes('tab.adopt'), false, 'nothing dispatched before the end');
        hold.release();
        await sleep(150);
        assert.equal(page.state, 'stopped');
        assert.equal(f.events.includes('tab.adopt'), false, 'the released continuation dispatched nothing after retirement, despite the rolled-back wall clock');
    } finally { hold.release(); t.mock.restoreAll(); await op.close(true); }
});

test('round 3 finding 2: a Marriott identity read refused for its origin is terminal, never a completed context change or human-selection authority', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: home});
    const dispatch = f.site.dispatch.bind(f.site);
    let refused = false;
    // The first identity read is refused by the connector's origin authority check; every later observation is authenticated.
    f.site.dispatch = async (method, params) => { if (method === 'fetch.read' && !refused) { refused = true; throw Object.assign(new Error('origin'), {code: 'unauthorized-origin'}); } return dispatch(method, params); };
    const invocation = new InvocationAuth();
    const result = await marriottCheck(f, invocation);
    assert.equal(refused, true);
    assert.equal(result, 'SITE_CHANGED');
    assert.equal(f.site.calls.some(c => c.method === 'human.wait'), false, 'no human layer over an authority failure');
    assert.equal(invocation.takeHuman(), true, 'the human slot was never consumed');
});

// ---- Round-4 review (run/page-guard-r/verdict-4.md) ----

test('round 4: an origin refusal of Marriott\'s required home-readiness probe is terminal, never recovery or publication authority', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: home});
    f.site.identity = () => ({status: 401, body: {}});
    f.site.session = () => ({status: 401, body: {}});
    // A synthetic human sign-in would make the account authenticated: publication must never get that far.
    f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: {status: 'SUCCESS', memberNumber: '123456789'}}); };
    const dispatch = f.site.dispatch.bind(f.site);
    let loading = false, refused = false;
    f.site.dispatch = async (method, params) => {
        // Creation supplied the home document; the next home observation is Chrome loading with no document,
        // so readiness continues that document through its exact-document probe, which the connector's
        // origin authority check refuses once. Everything afterwards is clean.
        if (method === 'tab.state' && !loading) { loading = true; const value = await dispatch(method, params) as Results<'tab.state'>; return {...value, document: null, ready: 'loading'}; }
        if (method === 'document.probe' && params.facts.includes('document.ready') && params.facts.includes('document.same') && !refused) { refused = true; throw Object.assign(new Error('origin'), {code: 'unauthorized-origin'}); }
        return dispatch(method, params);
    };
    const invocation = new InvocationAuth();
    const result = await marriottCheck(f, invocation);
    assert.equal(loading, true); assert.equal(refused, true);
    assert.equal(result, 'SITE_CHANGED');
    assert.equal(f.site.calls.some(c => c.method === 'human.wait'), false, 'no human layer over an authority failure');
    assert.equal(invocation.takeHuman(), true, 'the human slot was never consumed');
});
