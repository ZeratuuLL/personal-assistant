import test from 'node:test';
import assert from 'node:assert/strict';
import {methods, type Method} from '../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {MarriottBrowser, marriottAccountMethods, marriottSearchMethods} from '../src/providers/marriott/connector-browser.js';
import {readMarriottResults} from '../src/providers/marriott/connector-results.js';
import {searchMarriottThroughConnector, verifyMarriottAccount} from '../src/providers/marriott/connector-search.js';
import type {HotelQuery} from '../src/types.js';
import {buildMarriottDirectResultsUrl} from '../../browser-extension/src/hotel/providers/marriott/query.js';
import {consumer, directHref, fastTiming, homePage, marriottEngineFixture, member, query, resultsPage, signedIn, userDetails, type Hotel, type Page, type Router} from './fixtures/marriott-connector.js';

// Independent-review reproductions of 16b2aa4, kept as regressions.
const hotel: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1};
const q: HotelQuery = {source: 'marriott', profile: 'personal', destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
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
    try { assert.equal((await searchMarriottThroughConnector(op, q, {}, {timing: fastTiming})).hotels[0]!.name, hotel.name); } finally { await op.close(); }
});
test('an ordinary catalog containing a Design Hotels suffix remains usable and validated end to end', async t => {
    const h = {...hotel, name: 'Clearwater Hotel, a Member of Design Hotels'};
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: resultsPage([h])} : {html: '<main></main>'}), op = await f.open();
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        const {page} = await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000);
        assert.equal(page.status, 'ready'); assert.equal(page.properties[0]!.name, h.name);
        assert.equal((await searchMarriottThroughConnector(op, q, {}, {timing: fastTiming})).hotels[0]!.name, h.name);
    } finally { await op.close(); }
});
// Ordinary numbered-fragment pagination: same document, unchanged query, `#/N/`.
const hotels: Hotel[] = [hotel, {...hotel, name: 'Courtyard Miami', code: 'MIACY', miles: 2}, {...hotel, name: 'Aloft Miami', code: 'MIAAL', miles: 3}];
const fragmentSetup = (counter: {clicks: number}) => (page: Page) => {
    const doc = page.win.document;
    doc.querySelector('[aria-label="NextPage"]')!.addEventListener('click', event => {
        event.preventDefault(); const clicks = ++counter.clicks;
        page.win.history.replaceState(null, '', directHref + '#/' + clicks + '/');
        const next = doc.createElement('div'); next.innerHTML = resultsPage([hotels[clicks]!], {page: clicks + 1, perPage: 1, total: 3});
        doc.querySelector('.property-card')!.innerHTML = next.querySelector('.property-card')!.innerHTML;
        doc.querySelector('main > span')!.textContent = next.querySelector('main > span')!.textContent;
        const active = doc.querySelector('.shop-pagination-item')!; active.textContent = String(clicks + 1); active.setAttribute('aria-label', String(clicks + 1));
        if (clicks === 2) doc.querySelector('[aria-label="NextPage"]')!.classList.add('disabled');
    });
};
const stuckSetup = (page: Page) => page.win.document.querySelector('[aria-label="NextPage"]')!.addEventListener('click', event => event.preventDefault());
async function fragmentRead(t: import('node:test').TestContext, stuck = false) {
    const counter = {clicks: 0};
    const f = await marriottEngineFixture(t, () => ({html: resultsPage([hotel], {page: 1, perPage: 1, total: 3}), setup: stuck ? stuckSetup : fragmentSetup(counter)})), op = await f.open();
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        return {counter, ...(await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000))};
    } finally { await op.close(); }
}
test('fragment-only pagination reaches page 3', async t => {
    assert.equal((await fragmentRead(t)).page.properties.length, 3);
});
test('a pagination stop with time left is reported as site-changed, never as the time budget', async t => {
    const {page} = await fragmentRead(t, true);
    assert.ok(page.properties.length < 3);
    assert.equal(page.coverage.catalog.stopReason, 'site-changed');
});
test('form fallback types only the city and matches the full destination among suggestions', async t => {
    let direct = 0;
    const fills: string[] = [];
    const f = await marriottEngineFixture(t, (href, site) => {
        if (href === 'https://www.marriott.com/') return {html: homePage([query.destination]), setup: page => {
            const doc = page.win.document, input = doc.querySelector('input[name="input-text-Destination"]') as HTMLInputElement, list = doc.querySelector('#places')!;
            input.addEventListener('input', () => {
                fills.push(input.value);
                if (input.value !== 'Miami') return;
                list.innerHTML = (doc.querySelector('#options') as HTMLTemplateElement).innerHTML; list.removeAttribute('hidden');
                for (const option of list.querySelectorAll('li')) option.addEventListener('click', () => { input.value = option.textContent!; list.remove(); });
            });
            [...doc.querySelectorAll('button')].find(b => b.textContent === 'Find Hotels')!.addEventListener('click', () => site.navigate(page.tab, directHref));
        }};
        if (href.startsWith(directHref) && direct++ < 2) return {html: '<main><p>Loading</p></main>', setup: httpSuccess};
        return href.startsWith(directHref) ? {html: resultsPage([hotel])} : {html: '<main></main>'};
    });
    const op = await f.open();
    try { assert.equal((await searchMarriottThroughConnector(op, q, {}, {timing: fastTiming})).hotels[0]!.name, hotel.name); } finally { await op.close(); }
    assert.deepEqual(fills, ['Miami']);
});
test('a ready same-URL replacement of the initial success shell is adopted as the results document', async t => {
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: '<main>Loading</main>', setup: httpSuccess} : {html: '<main></main>'}), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let replaced = false;
    f.site.dispatch = async (method, params) => {
        if (!replaced && method === 'document.probe' && params.facts?.includes('marriott.destination-hint')) {
            replaced = true;
            const old = f.site.open().find(p => p.document.id === params.document.id)!;
            old.fixture.replaceDocument();
            const before = f.site.router;
            (f.site as {router: typeof before}).router = (href, s) => href === directHref ? {html: resultsPage([hotel])} : before(href, s);
            await f.site.load(old.tab, directHref);
        }
        return dispatch(method, params);
    };
    try { assert.equal((await searchMarriottThroughConnector(op, q, {}, {timing: fastTiming})).hotels[0]!.name, hotel.name); } finally { await op.close(); }
    assert.ok(replaced);
});
test('detail and catalog local budgets preserve partial nightly evidence', async t => {
    const f = await marriottEngineFixture(t, () => ({html: resultsPage([hotel], {perPage: 1, total: 2})})), op = await f.open();
    try {
        const result = await searchMarriottThroughConnector(op, q, {}, {timing: {...fastTiming, cashBudgetMs: 9000, ratesBudgetMs: 1000}});
        assert.equal(result.hotels.length, 1); assert.equal(result.hotels[0]!.offers[0]!.cash!.amount, 401);
        assert.equal(result.scan.catalog.stopReason, 'time-budget'); assert.equal(result.scan.attempts.stopReason, 'time-budget');
    } finally { await op.close(); }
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
test('live: a shell rewritten in place (refused, no replacement) is reloaded once at the direct URL, the stay verified, and read', async t => {
    // Live bfec7b0: shell-wait short replacement-refused unmet both-hints, then price-read site-changed document-changed.
    let loads = 0;
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? loads++ === 0 ? {html: '<main>Loading</main>', setup: httpSuccess} : {html: resultsPage([hotel])} : {html: '<main></main>'}), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let rewritten = false;
    f.site.dispatch = async (method, params) => {
        if (!rewritten && method === 'document.probe' && params.facts?.includes('marriott.destination-hint')) {
            // The site's own history.replaceState on the shell: the same document, an inequivalent URL.
            rewritten = true;
            const shell = f.site.open().find(p => p.document?.id === params.document.id)!;
            shell.win.history.replaceState(null, '', directHref + '&shellRewrite=1');
        }
        return dispatch(method, params);
    };
    try { assert.equal((await searchMarriottThroughConnector(op, q, {}, {timing: fastTiming})).hotels[0]!.name, hotel.name); } finally { await op.close(); }
    assert.ok(rewritten);
    const reloads = f.site.calls.filter(call => call.method === 'tab.navigate');
    assert.equal(reloads.length, 1, 'one bounded reload');
    assert.equal((reloads[0]!.params as {href: string}).href, directHref);
});
test('a replacement for another occupancy is never adopted as the requested search', async t => {
    const wrong = {...query, adults: 1}, wrongHref = buildMarriottDirectResultsUrl(wrong)!;
    const f = await marriottEngineFixture(t, href => href.startsWith(directHref) ? {html: '<main>Loading</main>', setup: httpSuccess} : {html: '<main></main>'}), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let replaced = false;
    f.site.dispatch = async (method, params) => {
        if (!replaced && method === 'document.probe' && params.facts?.includes('marriott.destination-hint')) {
            replaced = true;
            const old = f.site.open().find(p => p.document.id === params.document.id)!;
            old.fixture.replaceDocument();
            (f.site as {router: Router}).router = href => href === wrongHref ? {html: resultsPage([hotel], {q: wrong})} : {html: '<main></main>'};
            await f.site.load(old.tab, wrongHref);
        }
        return dispatch(method, params);
    };
    try { await assert.rejects(searchMarriottThroughConnector(op, q, {}, {timing: {...fastTiming, ratesBudgetMs: 1000}}), (error: unknown) => error instanceof Error && 'code' in error && typeof error.code === 'string'); }
    finally { await op.close(true); }
    assert.ok(replaced);
    assert.equal(f.site.calls.some(call => call.method === 'document.extract' && (call.params as {structured?: string}).structured === 'marriott.property' && f.site.open().find(p => p.document.id === (call.params as {document: {id: string}}).document.id)?.href === wrongHref), false);
});
