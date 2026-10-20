// B3-I: IHG results acquisition and continuity with Chrome's tab URL and the page's own
// location.href controlled independently. Each page is the real HotelPrimitives over JSDOM;
// Chrome's `tabs.get` URL is frozen or published per page, and tab.state/tab.wait pin the
// current Chrome document through the real documentForTab (as the composed executor's attach
// does): a page/Chrome URL disagreement or a replaced document has no document. The shared
// fixture is read only; releases are routed here to the page that captured the result.
import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import type {IhgProfilePriceRequest as IhgPriceRequest} from '../src/providers/ihg/protocol.js';
import {HotelError} from '../src/errors.js';
import {searchIhgConnector, searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import {ihgErrorDisplay} from '../src/providers/ihg/errors.js';
import type {HotelQuery} from '../src/types.js';
import {IhgFixtureOperation, salt, type Scenario} from './fixtures/ihg-connector.js';

const request = (): IhgPriceRequest =>
    ({source: 'ihg', profile: 'synthetic', action: 'search-prices-v2', query: {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2, currency: 'USD', payments: ['cash']}, maxDistanceKm: 48.28032, name: null, brand: null});
const hotelQuery: HotelQuery = {source: 'ihg', profile: 'synthetic', destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
const quick = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.min(ms, 5)));
const hotels = [{code: 'MIABC', km: 1}, {code: 'MIABD', km: 2}, {code: 'MIABE', km: 3}];
// Reviewed transformations: key order (stable, duplicates kept), encoding of an equal value, and
// the forward singleton setPMCookies=true. qSrt=sBR is the synthetic unregistered added key.
const reorder = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').sort((a, b) => a.split('=')[0]! < b.split('=')[0]! ? -1 : a.split('=')[0]! > b.split('=')[0]! ? 1 : 0).join('&');
const symmetric = (href: string) => reorder(href).replace('qAdlt=2', 'qAdl%74=2');
const directional = (href: string) => href + '&setPMCookies=true';
const unregistered = (href: string) => href + '&qSrt=sBR';
// 2.7.2: an unregistered addition alone is equivalent for the worker; with a changed stay key it is not.
const changedStay = (href: string) => href.replace('qAdlt=2', 'qAdlt=1') + '&qSrt=sBR';
// Off the registered route: another path (query keys and values do not matter for continuity).
const offRoute = (href: string) => href.replace('/hotel-search?', '/hotel-search-other?');
type Hook = (method: string, params: any, options: any, op: Chrome) => Promise<unknown> | unknown;
const codeOf = (error: unknown) => error instanceof ConnectorError ? error.code : 'internal-error';

class Chrome extends IhgFixtureOperation {
    hook?: Hook;
    root?: string;
    navigated = false;
    readonly refused: {method: string; code: string}[] = [];
    private readonly owners = new Map<string, any>();
    constructor(scenario: Scenario = {}) { super(scenario); }
    pageOf(document: {id: string}): any { return (this as any).byDocument.get(document.id); }
    /** Chrome keeps reporting the page's current URL while the page moves on. */
    freeze(page: any) { const url = page.win.location.href; page.api.tabs.get = async () => ({id: 5, url}); }
    publish(page: any) { page.api.tabs.get = async () => ({id: 5, url: page.win.location.href}); }
    rewrite(page: any, change: (href: string) => string) { page.win.history.replaceState(null, '', change(page.win.location.href)); }
    resultsPage(params: any) { return this.navigated && params.document && params.document.id !== this.root ? this.pageOf(params.document) : undefined; }
    replaceTab(document: {id: string}) {
        const [id, entry] = [...(this as any).tabs.entries()].find(([, value]: any) => value.document?.id === document.id) as [string, any];
        entry.fixture.close();
        return (this as any).open(entry.href, id);
    }
    async forward(method: string, params: any, options: any = {}): Promise<any> {
        if (method === 'private.release') {
            const page = this.owners.get(params.result.id);
            assert.ok(page);
            page.context.releaseCaptures ??= () => {};
            this.calls.push({method, params});
            return page.execute(method, params, options.timeoutMs);
        }
        let result: any;
        try { result = await super.call(method as never, params as never, options); }
        catch (error) { this.refused.push({method: method === 'sdk.read' || method === 'fetch.read' ? method + ':' + (params.operation ?? params.endpoint) : method, code: codeOf(error)}); throw error; }
        if (method === 'tab.create' && result.route === 'ihg.public-root') this.root = result.document?.id;
        if (method === 'url.navigate') this.navigated = true;
        if (method === 'sdk.read' || method === 'fetch.read') this.owners.set(result.result.id, this.pageOf(params.document));
        if ((method === 'tab.state' || method === 'tab.wait') && result.document) {
            // The composed executor pins the tab's current Chrome document before it reports one.
            try { return {...result, document: await this.pageOf(result.document).pin()}; } catch { return {...result, document: null}; }
        }
        return result;
    }
    override async call(method: any, params: any, options: any = {}): Promise<any> {
        const answered = await this.hook?.(method, params, options, this);
        if (answered !== undefined) return answered;
        return this.forward(method, params, options);
    }
    count(method: string, after = 0) { return this.calls.slice(after).filter(c => c.method === method).length; }
    resultsReads() { return this.calls.filter(c => (c.method === 'sdk.read' || c.method === 'fetch.read') && c.params.document.id !== this.root).length; }
}
async function run(op: Chrome, options: Record<string, unknown> = {}) {
    try { return await searchIhgPrices(op, request(), {pause: (ms: number) => quick(ms), configWaitMs: 2000, ...options}); } finally { op.close(); }
}
async function failing(op: Chrome, options: Record<string, unknown> = {}) {
    try { return await searchIhgConnector(op, hotelQuery, {}, {pause: (ms: number) => quick(ms), configWaitMs: 2000, ...options}).then(() => assert.fail('expected a failure'), (error: unknown) => { assert.ok(error instanceof HotelError); return error; }); } finally { op.close(); }
}
/** A hook that freezes Chrome and rewrites the page once `when` matches, then publishes after `after` further calls (never when undefined).
 * With `restore` the page first returns to its original URL (a transient drift that clears). */
function lag(when: (method: string, params: any, op: Chrome) => any, change: (href: string) => string, after?: number, restore = false): Hook & {calls: number} {
    let page: any, seen = 0, original = '';
    const hook = ((method: string, params: any, _options: any, op: Chrome) => {
        if (!page) { page = when(method, params, op); if (page) { original = page.win.location.href; op.freeze(page); op.rewrite(page, change); } return undefined; }
        if (after !== undefined && ++seen === after) { if (restore) op.rewrite(page, () => original); op.publish(page); }
        hook.calls = seen;
        return undefined;
    }) as Hook & {calls: number};
    hook.calls = 0;
    return hook;
}

test('a same-path rewrite Chrome publishes late is not refused: url.observe follows the page href and the results settle without a repeated fetch', async () => {
    for (const change of [symmetric, directional]) {
        const op = new Chrome({hotels});
        const hook = lag((method, params, chrome) => method === 'url.observe' && params.source === 'current-document' && chrome.resultsPage(params), change, 6);
        op.hook = hook;
        const raw = await run(op);
        assert.equal(raw.status, 'complete', raw.phase);
        assert.equal(raw.hotels.length, 3);
        assert.ok(hook.calls > 0, 'Chrome reported the earlier URL while the page had moved on');
        assert.deepEqual(op.refused, [], "Chrome's lagging URL refuses no observation or read");
        assert.ok(op.calls.filter(c => c.method === 'url.compare').length >= 1);
        assert.equal(op.log.catalogs.length, 1);
        assert.equal(op.log.offers.length, 3, 'no fetch is repeated');
    }
});

test('a permitted rewrite between the samples settles on its re-observation; a non-equivalent one is refused before any results read', async () => {
    const rewriteAtFirstCompare = (change: (href: string) => string): Hook => {
        let done = false;
        return (method, params, _options, op) => { if (!done && method === 'url.compare' && op.resultsPage(params) && op.resultsReads() === 0) { done = true; op.rewrite(op.resultsPage(params), change); } return undefined; };
    };
    const reset = new Chrome({hotels});
    reset.hook = rewriteAtFirstCompare(symmetric);
    const raw = await run(reset);
    assert.equal(raw.status, 'complete', raw.phase);
    const acquisition = reset.calls.slice(0, reset.calls.findIndex(c => c.method === 'sdk.read' && c.params.document.id !== reset.root));
    assert.equal(acquisition.filter(c => c.method === 'url.observe' && c.params.source === 'current-document').length, 2, 'the rewritten URL is observed again');
    assert.equal(acquisition.filter(c => c.method === 'url.compare').length, 1, 'one compare: equivalent, then the re-observation settles (0.3 tolerance)');
    const added = new Chrome({hotels});
    added.hook = rewriteAtFirstCompare(unregistered);
    assert.equal((await run(added)).status, 'complete', '2.7.2: an added unregistered key settles like a permitted rewrite');
    for (const change of [changedStay, (href: string) => href.replace('qAdlt=2', 'qAdlt=1')]) {
        const op = new Chrome({hotels});
        op.hook = rewriteAtFirstCompare(change);
        const error = await failing(op);
        assert.equal(error.code, 'SITE_CHANGED');
        // The connector rebases the in-place rewrite; the harness's own stay check refuses it.
        assert.equal(error.step, 'ihg-results-navigation-exit-observe-stay');
        assert.equal(op.resultsReads(), 0, 'no read of the results document');
        assert.equal(op.log.catalogs.length, 0);
    }
});

test('a replacement at the identical URL during acquisition is refused, never adopted', async () => {
    const op = new Chrome({hotels});
    let replaced = false;
    op.hook = async (method, params, _options, chrome) => {
        if (!replaced && method === 'url.compare' && chrome.resultsPage(params)) { replaced = true; await chrome.replaceTab(params.document); throw new ConnectorError('document-changed'); }
        return undefined;
    };
    const error = await failing(op);
    assert.equal(error.step, 'ihg-results-navigation-exit-replaced');
    assert.equal(op.resultsReads(), 0, 'neither results document is read');
    assert.equal(op.log.catalogs.length, 0);
    assert.equal(op.closed.length, 1);
});

test('a late interactive commit and an ongoing subframe load still acquire and read the pinned results document', async () => {
    const late = new Chrome({hotels});
    let waits = 0;
    late.hook = (method, params, _options, op) => method === 'tab.wait' && op.navigated && ++waits <= 3 ? {tab: params.tab, document: null, route: null, ready: 'loading', owned: true} : undefined;
    assert.equal((await run(late)).status, 'complete');
    assert.equal(waits, 4, 'three loading samples, then the committed document');
    // Chrome keeps loading a subframe: after the first interactive sample, the tab never reports a
    // document again (a complete DOM under a loading tab), yet every exact-document read works.
    const subframe = new Chrome({hotels});
    let first = true;
    subframe.hook = async (method, params, options, op) => {
        if (!op.navigated || method !== 'tab.wait' && method !== 'tab.state') return undefined;
        if (method === 'tab.wait' && first) { first = false; return {...await op.forward(method, params, options), ready: 'interactive'}; }
        return {tab: params.tab, document: null, route: 'ihg.search', ready: 'loading', owned: true};
    };
    const raw = await run(subframe);
    assert.equal(raw.status, 'complete', raw.phase);
    assert.equal(raw.hotels.length, 3);
    assert.equal(subframe.count('tab.wait', subframe.calls.findIndex(c => c.method === 'url.navigate')), 1, 'Chrome complete is never awaited');
});

test('a drift off the route that never clears ends the acquisition window with every call clamped to it', async () => {
    // A same-path rewrite Chrome never reports is not pending at all (url.observe follows the page's
    // own href); a drift to another path is refused on every sample until the window ends.
    const op = new Chrome({hotels});
    op.hook = lag((method, params, chrome) => method === 'url.observe' && params.source === 'current-document' && chrome.resultsPage(params), offRoute);
    const asked: number[] = [], hook = op.hook;
    op.hook = (method, params, options, chrome) => { if (chrome.navigated && ['url.observe', 'url.compare', 'tab.wait', 'tab.state'].includes(method)) asked.push(options?.timeoutMs); return hook(method, params, options, chrome); };
    const started = Date.now();
    const error = await failing(op, {navigationWaitMs: 300});
    assert.ok(Date.now() - started < 3000, 'bounded by the window');
    assert.match(error.step!, /^ihg-results-navigation-exit-unobserved-(document-changed(-absent)?|timeout)$/, 'the window ends between pending samples');
    assert.ok(asked.length > 3 && asked.every(ms => typeof ms === 'number' && ms <= 300), 'clamped: ' + asked);
    assert.equal(op.resultsReads(), 0);
});

test('results configuration polling treats a page-pin origin refusal as pending in its window, on the same document only', async () => {
    const atResultsConfig = (method: string, params: any, op: Chrome) => method === 'sdk.read' && params.operation === 'ihg.configuration' && op.resultsPage(params);
    // B3-U: a reviewed equivalent rewrite is read across, with no refusal at all (Chrome reports it later).
    const equivalent = new Chrome({hotels});
    equivalent.hook = lag(atResultsConfig, symmetric, 4);
    assert.equal((await run(equivalent)).status, 'complete');
    assert.deepEqual(equivalent.refused.filter(r => r.method === 'sdk.read:ihg.configuration'), [], 'an equivalent rewrite is not refused');
    assert.equal(equivalent.log.catalogs.length, 1);
    // A drift off the registered route (an invalid presentation value) is refused at the page pin: pending, until it clears.
    const op = new Chrome({hotels});
    op.hook = lag(atResultsConfig, offRoute, 4, true);
    const raw = await run(op);
    assert.equal(raw.status, 'complete', raw.phase);
    const refusals = op.refused.filter(r => r.method === 'sdk.read:ihg.configuration').map(r => r.code);
    assert.ok(refusals.length >= 2 && refusals.every(code => code === 'unauthorized-origin'), 'pending origin refusals: ' + refusals);
    assert.equal(op.log.catalogs.length, 1);
    // The window runs out: the refusal stands with its historical value-free label.
    const never = new Chrome({hotels});
    never.hook = lag(atResultsConfig, offRoute);
    const expired = await failing(never, {configWaitMs: 100});
    // A repeated poll still in flight when the window ends leaves the preceding refusal standing,
    // without the method marker (the method in flight was that poll).
    assert.ok(['ihg-property-projection-at-sdk-read-code-unauthorized-origin', 'ihg-property-projection-code-unauthorized-origin'].includes(expired.step!), expired.step);
    assert.equal(never.log.destinations.length, 1, 'no results-page request');
    // The tab shows another document meanwhile: the refusal stands at once.
    const other = new Chrome({hotels});
    const pending = lag(atResultsConfig, offRoute);
    other.hook = (method, params, options, chrome) => method === 'tab.state' && chrome.navigated ? {tab: params.tab, document: {kind: 'document', id: 'f'.repeat(32)}, route: 'ihg.search', ready: 'complete', owned: true} : pending(method, params, options, chrome);
    const replaced = await failing(other);
    assert.equal(replaced.step, 'ihg-property-projection-at-sdk-read-code-unauthorized-origin');
    assert.equal(other.calls.filter(c => c.method === 'sdk.read' && c.params.document.id !== other.root).length, 1, 'no further poll');
});

test('a capture that rebased the binding ahead of Chrome is read across on Chrome document identity before the next fetch, never by a replay', async () => {
    for (const change of [symmetric, directional]) {
        let op!: Chrome, page: any;
        op = new Chrome({hotels, catalog: () => { op.freeze(page); op.rewrite(page, change); return undefined; }});
        let probes = 0;
        op.hook = (method, params, _options, chrome) => {
            if (method === 'fetch.read' && params.endpoint === 'ihg.catalog') page = chrome.pageOf(params.document);
            if (method === 'document.probe' && page && ++probes === 5) chrome.publish(page);
            return undefined;
        };
        const raw = await run(op);
        assert.equal(raw.status, 'complete', raw.phase);
        assert.equal(raw.hotels.length, 3);
        assert.ok(probes >= 1, 'the continuity probe read the rebased document');
        assert.deepEqual(op.refused, [], 'the same-path href Chrome has not caught up with is the same document: nothing is refused');
        assert.equal(op.log.catalogs.length, 1, 'no catalog replay');
        assert.equal(op.log.offers.length, 3, 'one offers request per hotel');
    }
    // Chrome never catches up: Chrome's URL is not the continuity proof, so the search still completes.
    let op!: Chrome, page: any;
    op = new Chrome({hotels, catalog: () => { op.freeze(page); op.rewrite(page, symmetric); return undefined; }});
    op.hook = (method, params, _options, chrome) => { if (method === 'fetch.read' && params.endpoint === 'ihg.catalog') page = chrome.pageOf(params.document); return undefined; };
    const raw = await run(op, {budgetMs: 51500});
    assert.equal(raw.status, 'complete', raw.phase);
    assert.deepEqual(op.refused, []);
    assert.equal(op.log.catalogs.length, 1, 'no catalog replay');
    assert.equal(op.log.offers.length, 3);
    // A probe clamped to the end of the allowance that times out is that allowance ending (an
    // honest refusal), not an operation timeout.
    const clamped = new Chrome({hotels});
    clamped.hook = (method, _params, _options, chrome) => { if (method === 'document.probe' && chrome.log.catalogs.length) throw new ConnectorError('timeout'); return undefined; };
    const ended = await run(clamped);
    assert.equal(ended.status, 'site-changed');
    assert.equal(ended.phase, 'results-response-document');
    assert.equal(clamped.log.offers.length, 0);
});

test('2.7.2 live round 4: the results page adds an unregistered key to its own URL after the catalog response; the search continues', async () => {
    // The live signature: the page adds a key outside the registered list and Chrome reports it.
    // The worker rebases the pinned document and every later read continues on it.
    const op = new Chrome({hotels});
    let page: any;
    op.hook = (method, params, _options, chrome) => {
        if (!page && method === 'document.probe' && chrome.log.catalogs.length) { page = chrome.pageOf(params.document); chrome.rewrite(page, unregistered); chrome.publish(page); }
        return undefined;
    };
    const raw = await run(op);
    assert.equal(raw.status, 'complete', raw.phase);
    assert.ok(page, 'the rewrite happened');
    assert.equal(op.log.offers.length, 3);
});

test('live round 4: the results page changes its own URL non-equivalently after the catalog response; the step names the continuity sample', async () => {
    // The page moves its own URL to another registered route, and Chrome reports it: the connector
    // does not rebase the pinned document and the tab shows no document for it until the allowance ends.
    const op = new Chrome({hotels});
    let page: any;
    op.hook = (method, params, _options, chrome) => {
        // The first continuity probe after the catalog response.
        if (!page && method === 'document.probe' && chrome.log.catalogs.length) { page = chrome.pageOf(params.document); chrome.rewrite(page, href => href.replace('hotel-search', 'select-roomrate')); chrome.publish(page); }
        return undefined;
    };
    const error = await failing(op, {budgetMs: 51500});
    assert.equal(error.code, 'SITE_CHANGED');
    // The allowance ends on that sample, or on a refusal that returns after it, before tab.state is read.
    assert.match(error.step!, /^ihg-results-response-document-exit-continuity-ended-document-changed(-absent)?$/);
    assert.deepEqual(ihgErrorDisplay(error.step), ['Stage: results-response-document', 'Step: ' + error.step]);
    assert.equal(op.log.offers.length, 0);
});

test('a one-shot continuation or catalog read refused at the page pin is never retried', async () => {
    for (const [endpoint, step] of [['ihg.destinations', 'ihg-catalog-destination-request-code-unauthorized-origin'], ['ihg.catalog', 'ihg-results-request-code-unauthorized-origin']] as const) {
        const op = new Chrome({hotels});
        // A drift off the registered route is refused at the page pin.
        op.hook = lag((method, params, chrome) => method === 'fetch.read' && params.endpoint === endpoint && chrome.resultsPage(params), offRoute, 1, true);
        const error = await failing(op);
        assert.equal(error.step, step);
        assert.equal(op.calls.filter(c => c.method === 'fetch.read' && c.params.endpoint === endpoint && c.params.document.id !== op.root).length, 1, endpoint + ' is attempted once');
        assert.equal(op.log.catalogs.length, 0);
        assert.equal(op.log.offers.length, 0);
        // B3-U: the same read across a reviewed equivalent rewrite is sent once and the search completes.
        const equivalent = new Chrome({hotels});
        equivalent.hook = lag((method, params, chrome) => method === 'fetch.read' && params.endpoint === endpoint && chrome.resultsPage(params), symmetric, 1);
        const raw = await run(equivalent);
        assert.equal(raw.status, 'complete', endpoint + ' ' + raw.phase);
        assert.equal(equivalent.calls.filter(c => c.method === 'fetch.read' && c.params.endpoint === endpoint && c.params.document.id !== equivalent.root).length, 1, endpoint + ' is sent once');
        assert.equal(equivalent.log.catalogs.length, 1);
    }
});

test('a visible pending navigation that persists is refused when the settling window ends, never a success', async () => {
    // The wire tab.state has no pending-navigation field: the real document pin refuses a visible
    // pending URL and the tab reports no document, which settling cannot tell from URL lag. It is
    // pending only until the existing window ends; then it is refused, and nothing is fetched.
    for (const stage of ['acquisition', 'continuity', 'configuration'] as const) {
        const op = new Chrome({hotels});
        let page: any;
        op.hook = (method, params, _options, chrome) => {
            const trigger = stage === 'acquisition' ? method === 'url.observe' && params.source === 'current-document' && chrome.resultsPage(params)
                : stage === 'continuity' ? method === 'document.probe' : method === 'sdk.read' && params.operation === 'ihg.configuration' && chrome.resultsPage(params);
            if (!page && trigger) {
                page = chrome.pageOf(params.document);
                // Same provider, another route: the owned tab stays permitted; its document is not.
                page.api.tabs.get = async () => ({id: 5, url: page.win.location.href, pendingUrl: 'https://www.ihg.com/hotels/us/en/reservation', status: 'loading'});
                if (stage === 'configuration') throw new ConnectorError('document-changed');
            }
            return undefined;
        };
        const started = Date.now();
        // The budget leaves about 1.5 s above the final-proof reserve: the continuity allowance.
        const raw = await run(op, {navigationWaitMs: 300, configWaitMs: 300, budgetMs: 51500});
        assert.ok(Date.now() - started < 5000, stage + ': bounded by the window');
        assert.ok(page, stage + ': triggered');
        assert.notEqual(raw.status, 'complete', stage);
        assert.notEqual(raw.status, 'partial', stage);
        assert.equal(raw.hotels.length, 0, stage);
        assert.equal(op.log.catalogs.length, 0, stage + ': no catalog request');
        assert.equal(op.log.offers.length, 0, stage + ': no offers request');
        assert.equal(op.closed.length, 1, stage + ': the search tab is closed');
    }
});

test('a comparison that arrives after its settling window is refused, even an equal one, and nothing is fetched', async () => {
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    // Acquisition (the reviewer's reproduction): the first equal url.compare reply is delivered
    // after the 300 ms results-navigation window.
    const acquisition = new Chrome({hotels});
    let delayed = false, late = false;
    acquisition.hook = async (method, params, options, chrome) => {
        if (method !== 'url.compare' || delayed || !chrome.resultsPage(params)) return undefined;
        delayed = true;
        const reply = await chrome.forward(method, params, options);
        assert.equal(reply.relation, 'equal');
        await sleep(options.timeoutMs + 30);
        late = true;
        return reply;
    };
    const error = await failing(acquisition, {navigationWaitMs: 300});
    assert.ok(late);
    assert.equal(error.step, 'ihg-results-navigation-exit-late');
    assert.equal(acquisition.resultsReads(), 0, 'no results-page read');
    assert.equal(acquisition.count('url.compare'), 1, 'no new comparison after the window');
    // Continuity before the catalog: the pre-fetch equal comparison is delivered after its allowance.
    const continuity = new Chrome({hotels});
    let destinations = false, after = 0;
    continuity.hook = async (method, params, options, chrome) => {
        if (method === 'fetch.read' && params.endpoint === 'ihg.destinations' && chrome.resultsPage(params)) destinations = true;
        if (method !== 'url.compare' || !destinations || after++) return undefined;
        const reply = await chrome.forward(method, params, options);
        assert.notEqual(reply.relation, 'different');
        await sleep(options.timeoutMs + 30);
        return reply;
    };
    const raw = await run(continuity, {budgetMs: 51500});
    assert.equal(raw.status, 'site-changed');
    assert.equal(raw.phase, 'results-request');
    assert.equal(continuity.log.catalogs.length, 0, 'no catalog request');
    assert.equal(continuity.log.offers.length, 0);
    assert.equal(continuity.closed.length, 1);
});

test('configuration polling starts no read after its window, clamps each repeated poll to it and refuses a late ready reply', async () => {
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const configReads = (op: Chrome) => op.calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'ihg.configuration' && c.params.document.id !== op.root);
    // The reviewer's reproduction: a pending origin refusal, then a pause that outlasts the window (150 ms here: the fixture's reads need more than 30 ms once clamped).
    const retry = new Chrome({hotels});
    let refused = false, pauseLate = false;
    retry.hook = (method, params, _options, chrome) => {
        if (!refused && method === 'sdk.read' && params.operation === 'ihg.configuration' && chrome.resultsPage(params)) { refused = pauseLate = true; throw new ConnectorError('unauthorized-origin'); }
        return undefined;
    };
    const stood = await failing(retry, {configWaitMs: 150, pause: async (ms: number) => { if (pauseLate) { pauseLate = false; await sleep(200); } else await quick(ms); }});
    assert.ok(refused, stood.step);
    assert.equal(stood.step, 'ihg-property-projection-at-sdk-read-code-unauthorized-origin', 'the refusal stands');
    assert.equal(retry.calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'ihg.configuration' && c.params.document.id !== retry.root).length, 0, 'no new read after the window');
    assert.equal(retry.log.catalogs.length, 0);
    // Every repeated configuration poll is clamped to the time left in its window.
    const clamped = new Chrome({hotels});
    const asked: (number | undefined)[] = [];
    const lagged = lag((method, params, chrome) => method === 'sdk.read' && params.operation === 'ihg.configuration' && chrome.resultsPage(params), offRoute, 4, true);
    clamped.hook = (method, params, options, chrome) => { if (method === 'sdk.read' && params.operation === 'ihg.configuration' && chrome.resultsPage(params)) asked.push(options?.timeoutMs); return lagged(method, params, options, chrome); };
    assert.equal((await run(clamped, {configWaitMs: 2000})).status, 'complete');
    assert.ok(asked.length >= 2 && asked[0] === undefined && asked.slice(1).every(ms => typeof ms === 'number' && ms >= 1 && ms <= 2000), 'clamped: ' + asked);
    // A repeated poll after a pending refusal whose ready reply is delivered after the window is
    // the window's timeout; its capture is released.
    const late = new Chrome({hotels});
    let pendingOnce = false;
    late.hook = async (method, params, options, chrome) => {
        if (method !== 'sdk.read' || params.operation !== 'ihg.configuration' || !chrome.resultsPage(params)) return undefined;
        if (!pendingOnce) { pendingOnce = true; throw new ConnectorError('unauthorized-origin'); }
        // The page answers ready (unclamped here, so a loaded machine cannot turn it into a timeout); the reply is then delivered late.
        const reply = await chrome.forward(method, params, {});
        await sleep(options.timeoutMs + 30);
        return reply;
    };
    const timedOut = await failing(late, {configWaitMs: 300});
    assert.equal(timedOut.step, 'ihg-catalog-config-timeout-page', 'the window timeout, not the late ready configuration');
    assert.equal(configReads(late).length, 1, 'one repeated read, no further re-entry');
    const released = late.calls.filter(c => c.method === 'private.release').map(c => c.params.result.id);
    assert.ok(late.calls.some(c => c.method === 'sdk.read' && c.params.document.id !== late.root) && released.length >= 1, 'the late capture is released');
    assert.equal(late.log.destinations.length, 1, 'no results-page request');
    assert.equal(late.log.catalogs.length, 0);
});

test('a repeated configuration poll is never sent with a deadline it cannot meet', async () => {
    // A tiny deadline let the executor refuse the read before its own bounded wait subscribed to
    // the queued capture, leaving that rejection unhandled. Back-to-back polls of a configuration
    // that never appears: every repeated poll has at least 100 ms of the window.
    const op = new Chrome({hotels, configure: (win: any) => { win.eval('delete window.IHG_Page'); }} as Scenario);
    const asked: (number | undefined)[] = [];
    op.hook = (method, params, options) => { if (method === 'sdk.read' && params.operation === 'ihg.configuration') asked.push(options?.timeoutMs); return undefined; };
    const raw = await searchIhgPrices(op, request(), {pause: async () => {}, configWaitMs: 400}).finally(() => op.close());
    assert.equal(raw.status, 'site-changed');
    assert.equal(raw.phase, 'input-config');
    assert.ok(asked.length >= 2 && asked[0] === undefined, 'polled: ' + asked);
    assert.ok(asked.slice(1).every(ms => typeof ms === 'number' && ms >= 95), 'repeated polls: ' + asked);
    assert.equal(op.log.destinations.length, 0);
});

test('live 4.3 model: each results-navigation exit names itself, value-free', async () => {
    // The results app rewrites its URL after the first pin to one that is not equivalent (an
    // unregistered key and a changed stay key); Chrome reports it. The pinned handle cannot be rebased, every sample is
    // a document-changed with no document, and the window ends on that signature.
    const inequivalent = new Chrome({hotels});
    let page: any;
    inequivalent.hook = (method, params, _options, chrome) => {
        if (!page && method === 'url.observe' && params.source === 'current-document' && chrome.resultsPage(params)) { page = chrome.pageOf(params.document); chrome.rewrite(page, offRoute); chrome.publish(page); }
        return undefined;
    };
    const stuck = await failing(inequivalent, {navigationWaitMs: 400});
    assert.match(stuck.step!, /^ihg-results-navigation-exit-unobserved-(document-changed(-absent)?|timeout)$/, stuck.step);
    assert.equal(inequivalent.resultsReads(), 0);
    // The redirect lands on another route: no results document is ever seen.
    const elsewhere = new Chrome({hotels});
    elsewhere.hook = (method, params, options, chrome) => chrome.navigated && method === 'tab.wait' ? chrome.forward(method, params, options).then((state: any) => ({...state, route: 'ihg.home'})) : undefined;
    const lost = await failing(elsewhere, {navigationWaitMs: 400});
    assert.equal(lost.step, 'ihg-results-navigation-exit-no-results-document-route');
    // The results document never commits: Chrome still shows the root.
    const unmoved = new Chrome({hotels});
    unmoved.hook = (method, params, options, chrome) => chrome.navigated && method === 'tab.wait' ? chrome.forward(method, params, options).then((state: any) => ({...state, route: 'ihg.search', document: {kind: 'document', id: chrome.root}})) : undefined;
    const root = await failing(unmoved, {navigationWaitMs: 400});
    assert.equal(root.step, 'ihg-results-navigation-exit-no-results-document-root');
    // Each produced exit is one the CLI's closed display grammar prints.
    for (const step of [stuck.step, lost.step, root.step]) assert.deepEqual(ihgErrorDisplay(step), ['Stage: results-navigation', 'Step: ' + step], step);
    // The stay in the observed URL is not the requested one.
    const stay = new Chrome({hotels});
    let changed = false;
    stay.hook = (method, params, _options, chrome) => {
        if (!changed && method === 'url.observe' && params.source === 'current-document' && chrome.resultsPage(params)) { changed = true; const results = chrome.pageOf(params.document); chrome.rewrite(results, href => href.replace('qAdlt=2', 'qAdlt=1')); chrome.publish(results); }
        return undefined;
    };
    // The connector rebases the in-place rewrite; the harness's own stay check refuses the adult-count change.
    assert.equal((await failing(stay, {navigationWaitMs: 400})).step, 'ihg-results-navigation-exit-observe-stay');
});

test('live 4.3 model: a results URL that keeps drifting equivalently settles on its Chrome-confirmed observation (0.3 tolerance)', async () => {
    // Each second sample finds the page on another equivalent form (key order and encoding),
    // which Chrome reports, until the results page is first read.
    const op = new Chrome({hotels});
    let original: string | undefined, flip = false;
    op.hook = (method, params, _options, chrome) => {
        if (method !== 'url.compare' || !chrome.resultsPage(params) || chrome.resultsReads() > 0) return undefined;
        const page = chrome.pageOf(params.document);
        original ??= page.win.location.href;
        flip = !flip;
        chrome.rewrite(page, () => flip ? symmetric(original!) : original!);
        chrome.publish(page);
        return undefined;
    };
    const raw = await run(op, {navigationWaitMs: 600});
    assert.equal(raw.status, 'complete', raw.phase);
    assert.equal(raw.hotels.length, 3);
    assert.equal(op.count('url.compare', op.calls.findIndex(c => c.method === 'url.navigate')) >= 1, true);
    assert.equal(op.log.catalogs.length, 1, 'one catalog request');
});

test('ihg-rewrite-1: a results read refused document-changed names its cause, value-free', async () => {
    const atResultsConfig = (method: string, params: any, op: Chrome) => method === 'sdk.read' && params.operation === 'ihg.configuration' && op.resultsPage(params);
    const classified = async (setup: (page: any, op: Chrome) => void) => {
        const op = new Chrome({hotels});
        let done = false;
        op.hook = (method, params, _options, chrome) => { if (!done && atResultsConfig(method, params, chrome)) { done = true; setup(chrome.pageOf(params.document), chrome); } return undefined; };
        const error = await failing(op, {configWaitMs: 300});
        assert.equal(op.log.catalogs.length, 0);
        assert.doesNotMatch(error.step!, /https?:|qSrt|sBR|Miami|\d{4}-/);
        assert.deepEqual(ihgErrorDisplay(error.step), ['Stage: property-projection', 'Step: ' + error.step], error.step);
        return error.step!;
    };
    // 2.7.1: the worker's refresh rejected the pinned/Chrome pair; its class and facts follow.
    const step = (cause: string) => new RegExp('^ihg-property-projection(?:-at-sdk-read)?-code-document-changed-url-' + cause + '-class-path-added-only-no-registered-not-established-channel-origin-same-yes_path-same-no_route-ihg\\.search>none_fragment-no>no_added-none-n0_removed-none-n0$');
    // The page rewrote its own URL non-equivalently (an unregistered key and a changed stay key) and Chrome reports it.
    assert.match(await classified((page, op) => { op.rewrite(page, offRoute); op.publish(page); }), step('different-tab-absent'));
    // The page did not move; Chrome reports another URL (its side moved: a URL the page does not show).
    assert.match(await classified(page => { const href = page.win.location.href; page.api.tabs.get = async () => ({id: 5, url: offRoute(href)}); }), step('equal-tab-absent'));
    // The page drifted equivalently while Chrome reports a non-equivalent URL.
    assert.match(await classified((page, op) => { const href = page.win.location.href; op.rewrite(page, symmetric); page.api.tabs.get = async () => ({id: 5, url: offRoute(href)}); }), step('equivalent-tab-absent'));
});

test('ihg-rewrite-1: the optional classification never costs the step or the cleanup', async () => {
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    /** The production operation's remaining(): it throws once the operation deadline has passed. */
    class Expiring extends Chrome {
        override remaining() { if (Date.now() >= this.deadline) throw new ConnectorError('timeout'); return super.remaining(); }
    }
    const atContinuation = (method: string, params: any, op: Chrome) => method === 'fetch.read' && params.endpoint === 'ihg.destinations' && op.resultsPage(params);
    const scenario = async (refuse: (op: Expiring) => void, diagnosticHook?: Hook, original = () => new ConnectorError('document-changed')) => {
        const op = new Expiring({hotels});
        let refused = false, closedLeft: number | undefined, diagnosticCalls = 0;
        op.hook = async (method, params, options, chrome) => {
            if (!refused && atContinuation(method, params, chrome)) { refused = true; refuse(op); throw original(); }
            if (refused && method === 'tab.close') closedLeft = op.deadline - Date.now();
            if (refused && (method === 'url.compare' || method === 'tab.state')) diagnosticCalls++;
            if (refused && method !== 'tab.close') return diagnosticHook?.(method, params, options, chrome);
            return undefined;
        };
        const diagnostic: {step?: string} = {};
        const raw = await run(op, {diagnostic});
        return {raw, step: diagnostic.step, op, closedLeft, diagnosticCalls, closes: op.calls.filter(c => c.method === 'tab.close').length};
    };
    // The operation expires right at the refusal: remaining() throws; the step and cleanup stand.
    const expired = await scenario(op => { op.deadline = Date.now() - 1; });
    assert.equal(expired.step, '-code-document-changed');
    assert.equal(expired.raw.phase, 'catalog-destination-request');
    assert.equal(expired.closes, 1, 'the tab close is still attempted');
    // Less than the cleanup reserve is left: no diagnostic read is sent.
    const short = await scenario(op => { op.deadline = Date.now() + 60; });
    assert.equal(short.step, '-code-document-changed');
    assert.equal(short.diagnosticCalls, 0);
    assert.equal(short.closes, 1);
    // A diagnostic read that runs out its share (either one) leaves the step and keeps the reserve.
    for (const slow of ['url.compare', 'tab.state']) {
        const timedOut = await scenario(op => { op.deadline = Date.now() + 10000 + 400; }, async (method, _params, options) => {
            if (method !== slow) return undefined;
            await sleep(options.timeoutMs);
            throw new ConnectorError('timeout');
        });
        assert.equal(timedOut.step, '-code-document-changed', slow);
        assert.equal(timedOut.raw.status, 'site-changed', slow);
        assert.equal(timedOut.closes, 1, slow);
        assert.ok(timedOut.closedLeft !== undefined && timedOut.closedLeft >= 9000, slow + ': tab.close keeps its reserve, ' + timedOut.closedLeft);
    }
    // With the time available the refusal is classified before the tab closes.
    const classified = await scenario(() => undefined);
    assert.match(classified.step!, /^-code-document-changed-url-(equal|equivalent|different)-tab-(same|absent|other)$/);
    assert.equal(classified.closes, 1);
    // 2.7.1: the original error's own class needs no read. It follows the samples when they ran,
    // and directly follows -code-document-changed when they were skipped or ran out.
    const diagnosed = () => new ConnectorError('document-changed', {refusalClass: 'added-key', addedUnregisteredOnly: true, registeredSame: true});
    const evidence = '-class-added-key-added-only-yes-registered-same';
    const sampled = await scenario(() => undefined, undefined, diagnosed);
    assert.match(sampled.step!, new RegExp('^-code-document-changed-url-(equal|equivalent|different)-tab-(same|absent|other)' + evidence + '$'));
    for (const skipped of [await scenario(op => { op.deadline = Date.now() - 1; }, undefined, diagnosed), await scenario(op => { op.deadline = Date.now() + 60; }, undefined, diagnosed)]) {
        assert.equal(skipped.step, '-code-document-changed' + evidence);
        assert.equal(skipped.diagnosticCalls, 0);
        assert.equal(skipped.closes, 1);
        assert.deepEqual(ihgErrorDisplay('ihg-catalog-destination-request' + skipped.step), ['Stage: catalog-destination-request', 'Step: ihg-catalog-destination-request' + skipped.step]);
    }
    const ranOut = await scenario(op => { op.deadline = Date.now() + 10000 + 400; }, async (method, _params, options) => {
        if (method !== 'tab.state') return undefined;
        await sleep(options.timeoutMs);
        throw new ConnectorError('timeout');
    }, diagnosed);
    assert.equal(ranOut.step, '-code-document-changed' + evidence);
    assert.equal(ranOut.closes, 1);
    // Absent facts stay unknown; a missing original class leaves the step as it was (above).
    const partial = await scenario(op => { op.deadline = Date.now() + 60; }, undefined, () => new ConnectorError('document-changed', {refusalClass: 'removed-key'}));
    assert.equal(partial.step, '-code-document-changed-class-removed-key-added-only-unknown-registered-unknown');
});
