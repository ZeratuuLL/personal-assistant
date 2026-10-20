// IHG operation rotation through the actual adapter, connector-run reopen seam, recovery policy and
// account driver, over fixture pages whose connector budget models the live retained-command ceiling.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../src/errors.js';
import {searchIhg} from '../src/providers/ihg/adapter.js';
import {ihgFetchBodyBytes, ihgOffersPerOperation, searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import type {HotelQuery} from '../src/types.js';
import {localFixture} from './fixtures/connector-operation.js';
import {IhgFixtureOperation, offersPayload, resultsHref, type Scenario} from './fixtures/ihg-connector.js';

const query: HotelQuery = {source: 'ihg', profile: 'personal', destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
const hotels = (count: number) => Array.from({length: count}, (_, i) => ({code: 'H' + String(i).padStart(4, '0'), km: 1 + i / 100}));
/** Live 2026-10-20: 27 offers reads priced, then four `buffer-exhausted`. With 1.5 MiB bodies this
 * non-refunded per-read footprint reproduces exactly that ceiling in one operation (asserted below). */
const liveOffersFootprint = 190 * 1024;
const megabytes = (value: number) => Math.round(value * 1024 * 1024);
function sized(body: any, target: number): Response {
    const size = (value: string) => new TextEncoder().encode(value).byteLength;
    body.hotels[0].providerEnvelope = '';
    body.hotels[0].providerEnvelope = 'x'.repeat(target - size(JSON.stringify(body)));
    const text = JSON.stringify(body);
    assert.equal(size(text), target);
    return new Response(text, {headers: {'content-type': 'application/json'}});
}
const large = (count: number): Scenario => ({operationBudget: true, offersRetainedBytes: liveOffersFootprint, hotels: hotels(count), offers: (_r, code) => sized(offersPayload({code}), megabytes(1.5))});

type Call = {operation: number; method: string; params: any};
/** A connect seam over the fixture pages: every admission is a new operation (fresh retained
 * budget), tab handles belong to the operation that created or adopted them. */
function connector(pages: IhgFixtureOperation, hooks: {intercept?: (method: string, params: any) => void; finish?: (operation: number) => 'complete' | 'unconfirmed'} = {}) {
    const stats = {admissions: 0, ends: [] as number[], refusals: [] as string[], calls: [] as Call[], events: [] as string[], cancels: [] as number[]};
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        let operation = 0;
        return {
            async open(params: {durationMs: number}) { operation = ++stats.admissions; pages.beginOperation(); reference.deadline = Date.now() + params.durationMs; stats.ends.push(reference.deadline); return reference; },
            async call(_reference: unknown, method: string, params: any, callOptions: any) {
                stats.calls.push({operation, method, params});
                if (method === 'tab.retain' || method === 'tab.adopt') stats.events.push(`${method}:${operation}`);
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                let result: any;
                try { hooks.intercept?.(method, params); result = await pages.call(method as never, params as never, callOptions); }
                catch (error) { stats.refusals.push(method + ':' + (error as ConnectorError).code); throw error; }
                if ((method === 'tab.create' || method === 'tab.adopt') && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async cancel() { stats.cancels.push(operation); return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { stats.events.push(`operation.close:${operation}`); return {closed: true, cleanup: hooks.finish?.(operation) ?? 'complete'}; },
            async close() {},
        } as any;
    };
    return {connect, stats};
}
async function rotating(t: TestContext, scenario: Scenario, hooks: Parameters<typeof connector>[1] = {}) {
    const f = await localFixture(t, 'ihg');
    const pages = new IhgFixtureOperation(scenario);
    t.after(() => pages.close());
    const client = connector(pages, hooks);
    const search = () => searchIhg(query, {connector: {assertWorker: () => undefined, sessions: f.sessions, connect: client.connect}});
    return {pages, stats: client.stats, search};
}
const offersReads = (calls: Call[]) => calls.filter(c => c.method === 'fetch.read' && c.params.endpoint === 'ihg.offers');
const providerRequests = (pages: IhgFixtureOperation) => [pages.log.destinations.length, pages.log.redirects.length, pages.log.catalogs.length, pages.log.offers.length];

// The live ceiling (27 reads) was observed with a 2 MiB offers allowance; all-rates keeps the contract's
// 4 MiB allowance, so the same retained footprint exhausts one operation after 17 reads. Rotation every
// 12 reads stays below that ceiling.
test('without rotation the modeled budget exhausts: 17 offers reads at the 4 MiB allowance (live 27 at 2 MiB), then buffer-exhausted', async () => {
    const pages = new IhgFixtureOperation(large(31));
    try {
        const raw = await searchIhgPrices(pages, {source: 'ihg', profile: 'synthetic', action: 'search-prices-v2', query: {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2, currency: 'USD', payments: ['cash']}, maxDistanceKm: 48.28032, name: null, brand: null}, {pause: async () => {}, configWaitMs: 50, budgetMs: 500000});
        assert.equal(raw.hotels.length, 17);
        assert.deepEqual(raw.scanCoverage!.attempts, {attempted: 31, noVerifiedPrice: 0, failed: 14, stopReason: 'completed'});
        assert.equal(pages.log.offers.length, 17, 'the exhausted reads never reached the provider');
        assert.ok(ihgOffersPerOperation < 17);
    } finally { pages.close(); }
});

test('31 hotels with 1.5 MiB offers bodies are all priced across three operations (12/12/7) without exhaustion', async t => {
    const {pages, stats, search} = await rotating(t, large(31));
    const result = await search();
    assert.equal(result.accountContext, 'session-verified');
    assert.equal(result.hotels.length, 31);
    assert.deepEqual(stats.refusals.filter(r => r.endsWith(':buffer-exhausted')), []);
    assert.equal(stats.admissions, 3);
    assert.deepEqual(pages.offersByOperation.slice(1), [12, 12, 7]);
    assert.deepEqual(providerRequests(pages), [2, 1, 1, 31], 'no destination, redirect or catalog request repeats');
    assert.ok(pages.budget.peakBytes <= bounds.operationBufferedBytes);
    assert.ok(stats.ends.every(end => end <= stats.ends[0]! + 100), 'every operation ends by the original command deadline');
    const methods = (operation: number) => stats.calls.filter(c => c.operation === operation).map(c => c.method);
    // The search reuses the proved tab: only the account's own tab is ever created, and nothing closes it.
    assert.deepEqual(stats.calls.filter(c => c.method === 'tab.create').map(c => c.params.route), ['ihg.home']);
    assert.equal(stats.calls.filter(c => c.method === 'tab.close').length, 0);
    for (const operation of [2, 3]) {
        // Each continuation adopts the retained results tab and re-establishes its handles read-only.
        const before = methods(operation).slice(0, methods(operation).indexOf('fetch.read'));
        assert.equal(before[0], 'tab.adopt');
        assert.ok(before.every(method => ['tab.adopt', 'tab.wait', 'tab.state', 'url.observe', 'url.compare', 'document.probe'].includes(method)), before.join());
        assert.equal(methods(operation - 1).filter(m => m === 'tab.retain').length >= 1, true, 'the previous operation retained the tab before it ended');
    }
    // The final proof runs in the final operation on its adopted tab, which is retained again.
    const adopted = stats.calls.filter(c => c.method === 'tab.adopt').at(-1)!;
    const tabOf = (call: Call) => call.params.tab?.id;
    const home = stats.calls.filter(c => c.method === 'tab.navigate' && c.params.route === 'ihg.home').at(-1)!;
    assert.equal(home.operation, 3);
    const adoptedTab = stats.calls.find(c => c.operation === 3 && c.method === 'tab.wait')!;
    assert.equal(tabOf(home), tabOf(adoptedTab));
    assert.equal(adopted.operation, 3);
    assert.equal(stats.calls.at(-1)!.method, 'tab.retain');
    assert.equal(tabOf(stats.calls.at(-1)!), tabOf(home));
    assert.equal(ihgOffersPerOperation, 12);
    assert.equal(ihgFetchBodyBytes.offers, 4 * 1024 * 1024);
});

const exhausting = (code: string, times: number) => {
    let left = times;
    return (method: string, params: any) => {
        if (method === 'fetch.read' && params.endpoint === 'ihg.offers' && params.input.hotelMnemonics[0] === code && left-- > 0) throw new ConnectorError('buffer-exhausted');
    };
};
test('a hotel whose own offers read reports buffer-exhausted is retried once, first, in the next operation', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: exhausting('H0002', 1)});
    const result = await search();
    assert.equal(result.hotels.length, 5);
    assert.equal(stats.admissions, 2);
    assert.deepEqual(offersReads(stats.calls).map(c => [c.operation, c.params.input.hotelMnemonics[0]]), [[1, 'H0000'], [1, 'H0001'], [1, 'H0002'], [2, 'H0002'], [2, 'H0003'], [2, 'H0004']]);
    assert.deepEqual(providerRequests(pages), [2, 1, 1, 5]);
});
test('a second exhaustion of the same hotel records it failed; there is no third attempt', async t => {
    const {stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: exhausting('H0002', 3)});
    const result = await search();
    assert.deepEqual(result.hotels.map(hotel => hotel.code), ['H0000', 'H0001', 'H0003', 'H0004']);
    assert.equal(offersReads(stats.calls).filter(c => c.params.input.hotelMnemonics[0] === 'H0002').length, 2);
    assert.equal(stats.admissions, 2);
});
test('buffer-exhausted outside an offers read stays terminal', async t => {
    const {stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: (method, params) => { if (method === 'fetch.read' && params.endpoint === 'ihg.catalog') throw new ConnectorError('buffer-exhausted'); }});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED');
    assert.equal(stats.admissions, 1);
    assert.equal(offersReads(stats.calls).length, 0);
});

test('a definitively refused adoption permits one direct results-page acquisition and no catalog-phase request', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(13), adoption: () => 'restart'});
    const result = await search();
    assert.equal(result.hotels.length, 13);
    assert.deepEqual(providerRequests(pages), [2, 1, 1, 13]);
    assert.deepEqual(pages.offersByOperation.slice(1), [12, 1]);
    const created = stats.calls.filter(c => c.method === 'tab.create');
    assert.deepEqual(created.map(c => [c.operation, c.params.route]), [[1, 'ihg.home'], [2, 'ihg.search']]);
    assert.equal(created[1]!.params.href, resultsHref());
    assert.equal(stats.calls.filter(c => c.method === 'tab.navigate' || c.method === 'url.navigate').filter(c => c.operation === 2 && c.params.route !== 'ihg.home').length, 0, 'no navigation besides the final proof');
    // The created tab carries the final proof and becomes the next anchor.
    const home = stats.calls.filter(c => c.method === 'tab.navigate' && c.params.route === 'ihg.home').at(-1)!;
    assert.equal(home.operation, 2);
    assert.equal(stats.calls.at(-1)!.method, 'tab.retain');
});
test('when the ledger also refuses creation the search fails closed after the refused adoption', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(13), adoption: () => 'unresolved'});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED' && error.step === 'ihg-offers-rotation-at-tab-create-code-retained-resource-unresolved');
    assert.deepEqual(providerRequests(pages), [2, 1, 1, 12]);
    assert.equal(stats.calls.filter(c => c.operation === 2 && c.method === 'tab.navigate').length, 0, 'no final proof');
});
test('a retained tab confirms an initially unconfirmed rotation close when the next operation adopts it', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(13)}, {finish: operation => operation === 1 ? 'unconfirmed' : 'complete'});
    const result = await search();
    assert.equal(result.hotels.length, 13);
    assert.equal(stats.admissions, 2);
    const closed = stats.events.indexOf('operation.close:1');
    assert.deepEqual(stats.events.slice(closed - 1, closed + 2), ['tab.retain:1', 'operation.close:1', 'tab.adopt:2']);
    assert.equal(stats.cancels.length, 0);
    assert.equal(pages.log.offers.length, 13);
});
test('an unconfirmed rotation close whose retained tab is not adopted cancels the receiver and reports cleanup failure', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(13), adoption: () => 'restart'}, {finish: operation => operation === 1 ? 'unconfirmed' : 'complete'});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.equal(stats.admissions, 2);
    assert.deepEqual(stats.cancels, [2]);
    assert.equal(stats.calls.some(call => call.operation === 2 && call.method === 'tab.create'), false, 'an unconfirmed handoff never falls back to a different tab');
    assert.equal(pages.log.offers.length, 12);
});
test('an unconfirmed close outside a confirmed rotation handoff remains a cleanup failure', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(12)}, {finish: () => 'unconfirmed'});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.equal(stats.admissions, 1);
    assert.equal(stats.events.includes('tab.adopt:2'), false);
    assert.equal(pages.log.offers.length, 12);
});
