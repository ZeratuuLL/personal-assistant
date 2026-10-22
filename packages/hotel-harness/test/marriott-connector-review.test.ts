import test from 'node:test';
import assert from 'node:assert/strict';
import {methods, type Method} from '../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {MarriottBrowser, marriottAccountMethods, marriottSearchMethods} from '../src/providers/marriott/connector-browser.js';
import {readMarriottResults} from '../src/providers/marriott/connector-results.js';
import {verifyMarriottAccount} from '../src/providers/marriott/connector-account.js';
import {readMarriottSearch, type Tabs} from '../src/providers/marriott/layers.js';
import type {LocalHotelOperation as Operation} from '../src/connector/operation.js';
import {buildMarriottDirectResultsUrl} from '../../browser-extension/src/hotel/providers/marriott/query.js';
import {consumer, directHref, fastTiming, marriottEngineFixture, member, query, resultsPage, signedIn, userDetails, type Hotel, type Page, type Router} from './fixtures/marriott-connector.js';

// Independent-review reproductions of 16b2aa4, kept as regressions.
const hotel: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1};
const q = {destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: 2, currency: 'USD', payments: ['cash' as const]};
/** Level 1 inside an open operation, its tabs closed after. */
async function layered(op: Operation, timing = fastTiming) {
    const b = new MarriottBrowser(op, timing), owned = new Set<import('../src/providers/marriott/connector-browser.js').TabHandle>();
    const tabs: Tabs = {own: tab => { owned.add(tab); }, close: async tab => { owned.delete(tab); await b.close(tab); }};
    try { return await readMarriottSearch(b, tabs, q); } finally { for (const tab of owned) await b.close(tab); }
}
const httpSuccess = (page: Page) => Object.defineProperty(page.win.performance, 'getEntriesByType', {configurable: true, value: () => [{responseStatus: 200}]});
type Fixture = Awaited<ReturnType<typeof marriottEngineFixture>>;
/** An operation whose connector advertises only the given methods. */
async function openAlone(f: Fixture, requiredMethods: readonly Method[], purpose: 'search' | 'authentication') {
    const capabilities = [...new Set([...requiredMethods, 'operation.open', 'operation.resume', 'operation.state', 'operation.cancel', 'operation.close'].map(m => methods[m as Method].capability))];
    await f.writeDiscovery({...f.discovery, connector: {...f.discovery.connector, capabilities}});
    return LocalHotelOperation.open({state: f.state, logicVersion: '1.0.0', purpose, requiredMethods, connect: async options => {
        let deadline = 0;
        return {
            async open(params) { deadline = Date.now() + params.durationMs!; return {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: f.epoch}, resumeProof: 'f'.repeat(64), deadline}; },
            async call(_ref, method, params) { try { return await f.site.dispatch(method, params) as never; } catch (e: any) { throw e?.code ? new ConnectorError(e.code) : e; } },
            async cancel() { return {cancelled: true, effects: 'unknown', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; }, async close() {},
        };
    }});
}
for (const mode of ['check', 'login'] as const) test('account methods alone: ' + mode, async t => {
    const f = await marriottEngineFixture(t, () => ({html: '<main><h1>Marriott</h1></main>'}));
    if (mode === 'login') {
        f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
        f.site.session = () => ({status: 200, body: {authenticated: false}});
        f.site.onHuman = () => { f.site.identity = () => ({status: 200, body: userDetails(member)}); f.site.session = () => ({status: 200, body: signedIn(consumer)}); };
    }
    const op = await openAlone(f, marriottAccountMethods, 'authentication');
    try { await verifyMarriottAccount(op, {timing: fastTiming}); } finally { await op.close(); }
    assert.equal(f.site.calls.some(c => c.method === 'human.wait'), mode === 'login');
});
test('search methods alone: account-proven nightly search', async t => {
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: resultsPage([hotel])} : {html: '<main></main>'});
    const op = await openAlone(f, marriottSearchMethods, 'search');
    try { assert.equal((await layered(op)).hotels[0]!.name, hotel.name); } finally { await op.close(); }
});
test('an ordinary catalog containing a Design Hotels suffix remains usable and validated end to end', async t => {
    const h = {...hotel, name: 'Clearwater Hotel, a Member of Design Hotels'};
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: resultsPage([h])} : {html: '<main></main>'}), op = await f.open();
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        const {page} = await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000);
        assert.equal(page.status, 'ready'); assert.equal(page.properties[0]!.name, h.name);
        assert.equal((await layered(op)).hotels[0]!.name, h.name);
    } finally { await op.close(); }
});
test('a ready same-URL replacement of the initial success shell is adopted as the results document', async t => {
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: '<main>Loading</main>', setup: httpSuccess} : {html: '<main></main>'}), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let replaced = false;
    f.site.dispatch = async (method, params) => {
        if (!replaced && method === 'dom.read') {
            replaced = true;
            const old = f.site.open().find(p => p.document.id === params.document.id)!;
            old.fixture.replaceDocument();
            const before = f.site.router;
            (f.site as {router: typeof before}).router = (href, s) => href === directHref ? {html: resultsPage([hotel])} : before(href, s);
            await f.site.load(old.tab, directHref);
        }
        return dispatch(method, params);
    };
    try { assert.equal((await layered(op)).hotels[0]!.name, hotel.name); } finally { await op.close(); }
    assert.ok(replaced);
});
// Second review round (b5f3de2).
test('the observed Design Hotels name button repeats the name in aria-label', async t => {
    const h = {...hotel, name: 'Clearwater Hotel, a Member of Design Hotels', code: 'MIACL'};
    const html = resultsPage([h]).replace(`<button>${h.name}</button>`, `<button aria-label="${h.name}">${h.name}</button>`);
    const f = await marriottEngineFixture(t, () => ({html})), op = await f.open();
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        const {page} = await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000);
        assert.equal(page.status, 'ready'); assert.equal(page.properties[0]!.name, h.name);
    } finally { await op.close(); }
});
test('live: a shell that rewrites its URL in place keeps its document; the stay is verified and read without a refusal', async t => {
    // Live bfec7b0: shell-wait short replacement-refused unmet both-hints, then price-read site-changed document-changed.
    let loads = 0;
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? loads++ === 0 ? {html: '<main>Loading</main>', setup: httpSuccess} : {html: resultsPage([hotel])} : {html: '<main></main>'}), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let rewritten = false;
    f.site.dispatch = async (method, params) => {
        if (!rewritten && method === 'dom.read') {
            // The site's own history.replaceState on the shell: the same document, an inequivalent URL.
            rewritten = true;
            const shell = f.site.open().find(p => p.document?.id === params.document.id)!;
            shell.win.history.replaceState(null, '', directHref + '&shellRewrite=1');
        }
        return dispatch(method, params);
    };
    try { assert.equal((await layered(op)).hotels[0]!.name, hotel.name); } finally { await op.close(); }
    assert.ok(rewritten);
    // The connector rebases the same-route rewrite (no document-changed), so no reload is needed.
    assert.equal(f.site.calls.filter(call => call.method === 'tab.navigate').length, 0, 'no reload');
});
test('a replacement for another occupancy is never adopted as the requested search', async t => {
    const wrong = {...query, adults: 1}, wrongHref = buildMarriottDirectResultsUrl(wrong)!;
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: '<main>Loading</main>', setup: httpSuccess} : {html: '<main></main>'}), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let replaced = false;
    f.site.dispatch = async (method, params) => {
        if (!replaced && method === 'dom.read') {
            replaced = true;
            const old = f.site.open().find(p => p.document.id === params.document.id)!;
            old.fixture.replaceDocument();
            (f.site as {router: Router}).router = href => href === wrongHref ? {html: resultsPage([hotel], {q: wrong})} : {html: '<main></main>'};
            await f.site.load(old.tab, wrongHref);
        }
        return dispatch(method, params);
    };
    try { await assert.rejects(layered(op), (error: unknown) => error instanceof Error && 'code' in error && typeof error.code === 'string'); }
    finally { await op.close(true); }
    assert.ok(replaced);
    assert.equal(f.site.calls.some(call => call.method === 'document.extract' && (call.params as {structured?: string}).structured === 'marriott.property' && f.site.open().find(p => p.document.id === (call.params as {document: {id: string}}).document.id)?.href === wrongHref), false);
});
// Live 2026-10-19 (Tampa, extension e146b4c9): "1 - 40 of 96 Results" with 10 cards rendered; five
// dom.scroll calls of the last card (block center, effect performed) rendered no further card, prepare
// ran to 2 s before the page step's end and the snapshot's url.observe then timed out: the search failed
// and lost its 10 priced cards.
const four: Hotel[] = Array.from({length: 4}, (_, i) => ({...hotel, name: 'Marriott Hotel ' + 'ABCD'[i], code: 'MIA' + 'ABCD'[i], miles: i + 1}));
/** Page 1 "1 - 4 of 4" with one card rendered; `renders` decides which scrolled element renders the next card. */
async function lazyRead(t: import('node:test').TestContext, renders: (el: Element) => boolean) {
    const f = await marriottEngineFixture(t, () => ({html: resultsPage(four.slice(0, 1), {perPage: 4, total: 4}).replace('1 - 1 of 4', '1 - 4 of 4') + '<footer data-testid="common-static-Footer">Footer</footer>', setup: page => {
        const doc = page.win.document, rendered = {count: 1};
        page.win.Element.prototype.scrollIntoView = function (this: Element) {
            if (!renders(this) || rendered.count >= four.length) return;
            const holder = doc.createElement('div'); holder.innerHTML = resultsPage([four[rendered.count]!]);
            doc.querySelector('main')!.append(holder.querySelector('.property-card')!); rendered.count++;
        };
    }})), op = await f.open();
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        const began = Date.now();
        const read = await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000);
        return {...read, f, ms: Date.now() - began};
    } finally { await op.close(); }
}
test('live 2026-10-21: in its own visible window one scroll of the last card renders the rest of the page', async t => {
    const {page, f} = await lazyRead(t, el => el.matches('[data-testid="cardContainer-testid"], .property-card'));
    assert.equal(page.status, 'ready');
    assert.deepEqual(page.properties.map(p => p.propertyCode), four.map(h => h.code));
    assert.ok(f.site.calls.filter(c => c.method === 'dom.scroll').length >= 1);
});
test('cards that never render stop when two more scrolls add none; the rendered priced cards are returned', async t => {
    const {page, f, ms} = await lazyRead(t, () => false);
    assert.equal(page.status, 'ready');
    assert.deepEqual(page.properties.map(p => [p.propertyCode, p.amount]), [['MIAA', 401]]);
    assert.notEqual(page.coverage.catalog.stopReason, 'completed');
    assert.equal(f.site.calls.filter(c => c.method === 'dom.scroll').length, 3);
    assert.ok(ms < 20000, 'within the page step');
});
test('live: a url.observe refused document-changed (pageCheck same-probe) on the ready document is retried once', async t => {
    // Live seq101: url.observe → document-changed {pageCheck: same-probe}; the same document answered 0.3 s later.
    const f = await marriottEngineFixture(t, () => ({html: resultsPage([hotel])})), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let refused = 0;
    f.site.dispatch = async (method, params) => {
        if (method === 'url.observe' && refused < 1) { refused++; throw Object.assign(new Error('document-changed'), {code: 'document-changed', diagnostic: {pageCheck: 'same-probe'}}); }
        return dispatch(method, params);
    };
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        const {page} = await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000);
        assert.equal(page.status, 'ready'); assert.equal(page.properties[0]!.propertyCode, hotel.code);
    } finally { await op.close(); }
    assert.equal(refused, 1);
});
