// B3-M: read-only Marriott waits consume a connector-proven interactive document
// (two stable samples, expected route) while Chrome keeps loading a subframe. Contract 4b:
// credential/login-form preparation needs no Chrome complete either, only its own stable
// single-form evidence, and every wait ends at the shared page step's end. The fake owned-tab
// browser is the shared engine fixture; only its tab readiness is scripted here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {MarriottBrowser, type DocumentHandle, type MarriottTiming, type TabHandle} from '../src/providers/marriott/connector-browser.js';
import {fastTiming, marriottEngineFixture, type FakeMarriottSite, type FakeTab} from './fixtures/marriott-connector.js';
import {shortPages} from './fixtures/page-guard.js';
const pageTimeout = (e: unknown) => e instanceof HotelError && e.code === 'HOTEL_PAGE_TIMEOUT';

// The home window starts before tab.create (as in production), so it must cover a fixture page load.
const timing: MarriottTiming = {...fastTiming, settleMs: 2000};
const salt = 'b'.repeat(64), signInHref = 'https://www.marriott.com/sign-in.mi';
const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text" name="userID"><input type="password" name="password"><button type="submit">Sign In</button></form></main>';
const pages = (href: string) => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: '<main><h1>Marriott Bonvoy</h1></main>'};
type Ready = 'loading' | 'interactive' | 'complete';
/** What the connector's tab.state reports for a tab: Chrome's readiness, and whether it hands out a document. */
type Script = (tab: FakeTab) => {ready: Ready; document: boolean};
function script(site: FakeMarriottSite, decide: Script): void {
    const state = site.state.bind(site);
    site.state = ((tab: FakeTab) => { const s = state(tab), d = decide(tab); return {...s, ready: d.ready, document: d.document ? s.document : null}; }) as never;
}
/** The engine fixture routes calls by document; route the proofs' private.release to the
 * packaged primitives that hold the result, as the connector runtime does. */
function routeReleases(site: FakeMarriottSite): void {
    const dispatch = site.dispatch.bind(site);
    site.dispatch = async (method, params) => {
        if (method !== 'private.release') return dispatch(method, params);
        site.calls.push({method, params: structuredClone(params)});
        for (const page of site.open()) {
            const fx = page.fixture, context = {...fx.context, releaseCaptures: (ids: readonly string[]) => { for (const id of ids) fx.captures.delete(id); }};
            try { return await fx.primitive.execute(fx.command('private.release', params as never), context); }
            catch (error) { if ((error as {code?: string}).code !== 'ownership-mismatch') throw error; }
        }
        throw Object.assign(new Error('unknown result'), {code: 'stale-handle'});
    };
}
const isLogin = (tab: FakeTab) => !!tab.page && new URL(tab.page.href).pathname === '/sign-in.mi';
const probes = (site: FakeMarriottSite) => site.calls.filter(c => c.method === 'document.probe' && (c.params as {facts: string[]}).facts.join() === 'document.ready,document.same');
async function setup(t: import('node:test').TestContext) {
    const f = await marriottEngineFixture(t, pages), op = await f.open('authentication'), driver = new MarriottAccountDriver(timing);
    routeReleases(f.site);
    t.after(async () => { await driver.settle(op).catch(() => {}); await op.close(true); });
    return {f, op, driver};
}

test('a read wait succeeds at a connector-proven interactive document while a subframe never finishes', async t => {
    const {f, op, driver} = await setup(t);
    script(f.site, () => ({ready: 'interactive', document: true}));
    const result = await driver.prove(op, salt);
    assert.equal(result.status, 'authenticated');
    // Two stable samples of one document on the expected route; no exact-document fallback was needed.
    assert.equal(probes(f.site).length, 0);
});

test('the same wait under the default (complete) requirement still refuses', async t => {
    const {f, op} = await setup(t);
    script(f.site, () => ({ready: 'interactive', document: true}));
    const b = new MarriottBrowser(op, timing);
    const created = await b.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: randomHex()});
    await assert.rejects(b.ready(created.tab as TabHandle, Date.now() + 100), (e: unknown) => e instanceof ConnectorError && e.code === 'timeout');
    // A read requirement on another route is refused as well.
    await assert.rejects(b.ready(created.tab as TabHandle, Date.now() + 100, undefined, {read: 'marriott.search'}), (e: unknown) => e instanceof ConnectorError && e.code === 'timeout');
});

test('credential readiness needs no Chrome complete: a stable single form on an interactive sign-in document is credential-ready', async t => {
    const {f, op, driver} = await setup(t);
    script(f.site, tab => isLogin(tab) ? {ready: 'interactive', document: true} : {ready: 'complete', document: true});
    const open = async () => (await op.call('tab.create', {route: 'marriott.login', href: signInHref, intentId: randomHex()})).tab;
    const document = await driver.credentialDocument(op, open);
    assert.ok(document.id);
    assert.equal(f.site.calls.filter(c => c.method === 'network.observe').length, 1, 'the observer is installed on the credential document');
});

test('hidden pending navigation (loading, no document) never yields a credential-ready document or an exact-document probe', async t => {
    shortPages(t, 300);
    const {f, op, driver} = await setup(t);
    script(f.site, tab => isLogin(tab) ? {ready: 'loading', document: false} : {ready: 'complete', document: true});
    const open = async () => (await op.call('tab.create', {route: 'marriott.login', href: signInHref, intentId: randomHex()})).tab;
    await assert.rejects(driver.credentialDocument(op, open), pageTimeout);
    assert.equal(probes(f.site).length, 0);
    assert.equal(f.site.calls.filter(c => c.method === 'network.observe').length, 0);
});

test('a document acquired in this read phase continues through its exact-document probe while Chrome reports loading', async t => {
    await t.test('within one wait: the first interactive sample, then no document', async child => {
        const {f, op, driver} = await setup(child);
        let samples = 0;
        // tab.create's own reply and the first tab.state show the interactive document; then none.
        script(f.site, tab => isLogin(tab) ? {ready: 'complete', document: true} : ++samples <= 2 ? {ready: 'interactive', document: true} : {ready: 'loading', document: false});
        assert.equal((await driver.prove(op, salt)).status, 'authenticated');
        assert.ok(probes(f.site).length >= 1);
    });
    await t.test('across proofs: the account document the first proof read', async child => {
        const {f, op, driver} = await setup(child);
        assert.equal((await driver.prove(op, salt)).status, 'authenticated');
        const home = [...f.site.tabs.values()].find(tab => !isLogin(tab))!, first = home.page!.document.id;
        script(f.site, () => ({ready: 'loading', document: false}));
        assert.equal((await driver.prove(op, salt)).status, 'authenticated');
        const used = probes(f.site).map(c => (c.params as {document: DocumentHandle}).document.id);
        assert.ok(used.length >= 2); assert.ok(used.every(id => id === first));
    });
});

test('absence alone proves nothing: with no prior document a loading tab never becomes ready', async t => {
    shortPages(t, 300);
    const {f, op, driver} = await setup(t);
    script(f.site, () => ({ready: 'loading', document: false}));
    await assert.rejects(driver.prove(op, salt), pageTimeout);
    assert.equal(probes(f.site).length, 0);
});

test('a replaced document fails the exact-document probe; only a new document read twice is accepted', async t => {
    const {f, op, driver} = await setup(t);
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    const home = [...f.site.tabs.values()].find(tab => !isLogin(tab))!, first = home.page!.document;
    // Same URL, new Chrome document: the old one is gone and Chrome still reports loading.
    await f.site.load(home, home.page!.href);
    let samples = 0;
    script(f.site, () => ++samples <= 3 ? {ready: 'loading', document: false} : {ready: 'interactive', document: true});
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        if (method === 'document.probe' && params.document?.id === first.id) { f.site.calls.push({method, params: structuredClone(params)}); throw Object.assign(new Error('replaced'), {code: 'document-changed'}); }
        return dispatch(method, params);
    };
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    assert.ok(probes(f.site).every(c => (c.params as {document: DocumentHandle}).document.id === first.id));
    // Every read of the second proof went to the new document, never the replaced one.
    const reads = f.site.calls.filter(c => c.method === 'fetch.read').slice(-2).map(c => (c.params as {document: DocumentHandle}).document.id);
    assert.deepEqual(reads, [home.page!.document.id, home.page!.document.id]); assert.notEqual(home.page!.document.id, first.id);
});

test('the sign-in observation shares the proof page step: a late home settle still leaves room for it', async t => {
    const {f, op, driver} = await setup(t);
    const started = Date.now();
    let loginCreated = 0;
    // Home settles late; the sign-in tab then needs 600 ms within the same page step.
    script(f.site, tab => {
        if (isLogin(tab)) { loginCreated ||= Date.now(); return Date.now() - loginCreated < 600 ? {ready: 'loading', document: false} : {ready: 'complete', document: true}; }
        return Date.now() - started < 1700 ? {ready: 'loading', document: false} : {ready: 'interactive', document: true};
    });
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    f.site.session = () => ({status: 500, body: {}});
    const result = await driver.prove(op, salt);
    assert.deepEqual([result.status, driver.reason], ['signed-out', 'page-login']);
});

test('review P2-1: a replacement confirmed once, then DOM complete under a loading tab, continues on the new document, not the cached one', async t => {
    const {f, op, driver} = await setup(t);
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    const home = [...f.site.tabs.values()].find(tab => !isLogin(tab))!, cached = home.page!.document;
    // The account page is replaced by B; Chrome confirms B interactive once, then B's DOM is
    // complete while Chrome still loads, so tab.state hands out no document.
    await f.site.load(home, home.page!.href);
    const replaced = home.page!.document;
    let samples = 0;
    script(f.site, tab => isLogin(tab) ? {ready: 'complete', document: true} : ++samples === 1 ? {ready: 'interactive', document: true} : {ready: 'loading', document: false});
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        if (method === 'document.probe' && params.document?.id === cached.id) { f.site.calls.push({method, params: structuredClone(params)}); throw Object.assign(new Error('replaced'), {code: 'document-changed'}); }
        return dispatch(method, params);
    };
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    const used = probes(f.site).map(c => (c.params as {document: DocumentHandle}).document.id);
    assert.ok(used.length >= 1); assert.ok(used.every(id => id === replaced.id), 'the obsolete cached document is never probed');
    const reads = f.site.calls.filter(c => c.method === 'fetch.read').slice(-2).map(c => (c.params as {document: DocumentHandle}).document.id);
    assert.deepEqual(reads, [replaced.id, replaced.id]);
});

test('review P2-2: the home document tab.create confirmed seeds the first read wait', async t => {
    const {f, op, driver} = await setup(t);
    // tab.create hands out an interactive home document; it is DOM complete before the first
    // tab.state while Chrome keeps loading, so no later state carries a document.
    let samples = 0;
    script(f.site, tab => isLogin(tab) ? {ready: 'complete', document: true} : ++samples === 1 ? {ready: 'interactive', document: true} : {ready: 'loading', document: false});
    assert.equal((await driver.prove(op, salt)).status, 'authenticated');
    const home = [...f.site.tabs.values()].find(tab => !isLogin(tab))!;
    const used = probes(f.site).map(c => (c.params as {document: DocumentHandle}).document.id);
    // Two stable samples, both exact-document probes of the created document.
    assert.ok(used.length >= 2); assert.ok(used.every(id => id === home.page!.document.id));
});

test('review P2-2 control: a creation reply on another route or without a document seeds nothing', async t => {
    for (const reply of [{ready: 'loading' as const, document: false}, {ready: 'interactive' as const, document: true, route: 'marriott.search' as const}]) await t.test(JSON.stringify(reply), async child => {
        shortPages(child, 300);
        const {f, op, driver} = await setup(child);
        let samples = 0;
        const state = f.site.state.bind(f.site);
        f.site.state = ((tab: FakeTab) => {
            const s = state(tab);
            if (isLogin(tab)) return s;
            return ++samples === 1 ? {...s, ready: reply.ready, document: reply.document ? s.document : null, route: 'route' in reply ? reply.route : s.route} : {...s, ready: 'loading', document: null};
        }) as never;
        await assert.rejects(driver.prove(op, salt), pageTimeout);
        assert.equal(probes(f.site).length, 0);
    });
});
