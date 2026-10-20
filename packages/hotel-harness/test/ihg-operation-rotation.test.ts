// IHG operation rotation through the actual adapter, connector-run reopen seam, recovery policy and
// account driver, over fixture pages whose connector budget models the live retained-command ceiling.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../src/errors.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {searchIhg} from '../src/providers/ihg/adapter.js';
import {IhgAccountDriver, ihgAccountMethods} from '../src/providers/ihg/connector-account.js';
import {IhgAnchorStore} from '../src/providers/ihg/connector-anchor.js';
import {ihgFetchBodyBytes, ihgOffersPerOperation, searchIhgPrices} from '../src/providers/ihg/connector-search.js';
import {ihgOffersBodyLimit} from '../src/providers/ihg/protocol.js';
import type {HotelQuery} from '../src/types.js';
import {localFixture} from './fixtures/connector-operation.js';
import {IhgFixtureOperation, offersPayload, resultsHref, type Scenario} from './fixtures/ihg-connector.js';

const query: HotelQuery = {source: 'ihg', profile: 'personal', destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
const hotels = (count: number) => Array.from({length: count}, (_, i) => ({code: 'H' + String(i).padStart(4, '0'), km: 1 + i / 100}));
/** What one settled offers read still keeps beyond its command record once the connector refunds
 * settled commands (the kept refusal reply of a read record): about 1 KiB. Live 2026-10-20 the old
 * non-refunded footprint (about 190 KiB) exhausted the budget after 27 reads. */
const settledOffersFootprint = 1024;
const megabytes = (value: number) => Math.round(value * 1024 * 1024);
function sized(body: any, target: number): Response {
    const size = (value: string) => new TextEncoder().encode(value).byteLength;
    body.hotels[0].providerEnvelope = '';
    body.hotels[0].providerEnvelope = 'x'.repeat(target - size(JSON.stringify(body)));
    const text = JSON.stringify(body);
    assert.equal(size(text), target);
    return new Response(text, {headers: {'content-type': 'application/json'}});
}
const large = (count: number): Scenario => ({operationBudget: true, offersRetainedBytes: settledOffersFootprint, hotels: hotels(count), offers: (_r, code) => sized(offersPayload({code}), megabytes(1.5))});

type Call = {operation: number; method: string; params: any};
/** A connect seam over the fixture pages: every admission is a new operation (fresh retained
 * budget), and tab handles belong to the operation that created them. */
function connector(pages: IhgFixtureOperation, hooks: {intercept?: (method: string, params: any, operation: number) => void; finish?: (operation: number) => 'complete' | 'unconfirmed'} = {}) {
    const stats = {admissions: 0, ends: [] as number[], refusals: [] as string[], calls: [] as Call[], events: [] as string[], cancels: [] as number[]};
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        let operation = 0;
        return {
            async open(params: {durationMs: number}) { operation = ++stats.admissions; pages.beginOperation(); stats.events.push(`operation.open:${operation}`); reference.deadline = Date.now() + params.durationMs; stats.ends.push(reference.deadline); return reference; },
            async call(_reference: unknown, method: string, params: any, callOptions: any) {
                stats.calls.push({operation, method, params});
                if (['tab.create', 'tab.close', 'tab.retain', 'tab.adopt'].includes(method)) stats.events.push(`${method}:${operation}`);
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                let result: any;
                try { hooks.intercept?.(method, params, operation); result = await pages.call(method as never, params as never, callOptions); }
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
    return {f, pages, stats: client.stats, search};
}
const offersReads = (calls: Call[]) => calls.filter(c => c.method === 'fetch.read' && c.params.endpoint === 'ihg.offers');
const providerRequests = (pages: IhgFixtureOperation) => [pages.log.destinations.length, pages.log.redirects.length, pages.log.catalogs.length, pages.log.offers.length];

test('offers fetches use the 4 MiB projection limit; one sequential reservation fits the operation budget', () => {
    const reservation = ihgFetchBodyBytes.offers + 32 * 1024;
    assert.equal(ihgFetchBodyBytes.offers, ihgOffersBodyLimit);
    assert.equal(ihgOffersBodyLimit, 4 * 1024 * 1024);
    assert.ok(reservation < bounds.operationBufferedBytes);
    assert.ok(2 * reservation > bounds.operationBufferedBytes, 'offers reads must remain sequential');
    assert.equal(ihgOffersPerOperation, 120);
});

test('without rotation, settled-command refunds let 31 large offers reads price in one operation; each result is released before the next read', async () => {
    const pages = new IhgFixtureOperation(large(31));
    try {
        const raw = await searchIhgPrices(pages, {source: 'ihg', profile: 'synthetic', action: 'search-prices-v2', query: {destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2, currency: 'USD', payments: ['cash']}, maxDistanceKm: 48.28032, name: null, brand: null}, {pause: async () => {}, configWaitMs: 50, budgetMs: 500000});
        assert.equal(raw.hotels.length, 31);
        assert.equal(pages.log.offers.length, 31);
        assert.ok(pages.budget.peakBytes <= bounds.operationBufferedBytes);
        const calls = pages.calls.map(call => call.method);
        const reads = pages.calls.map((call, index) => ({call, index})).filter(({call}) => call.method === 'fetch.read' && call.params.endpoint === 'ihg.offers');
        for (let i = 0; i < reads.length - 1; i++) assert.ok(calls.slice(reads[i]!.index + 1, reads[i + 1]!.index).includes('private.release'), 'each received offers result is released before the next read');
    } finally { pages.close(); }
});

test('31 hotels with 1.5 MiB offers bodies are all priced in one operation without exhaustion or rotation', async t => {
    const {f, pages, stats, search} = await rotating(t, large(31));
    const result = await search();
    assert.equal(result.accountContext, 'session-verified');
    assert.equal(result.hotels.length, 31);
    assert.deepEqual(stats.refusals.filter(r => r.endsWith(':buffer-exhausted')), []);
    assert.equal(stats.admissions, 1);
    assert.deepEqual(pages.offersByOperation.slice(1), [31]);
    assert.deepEqual(providerRequests(pages), [2, 1, 1, 31], 'no destination, redirect or catalog request repeats');
    assert.ok(pages.budget.peakBytes <= bounds.operationBufferedBytes);
    assert.deepEqual(stats.calls.filter(c => c.method === 'tab.create').map(c => c.params.route), ['ihg.home']);
    assert.equal(stats.calls.filter(c => c.method === 'tab.retain').length, 1, 'only the initial proof retains its anchor before lend');
    assert.deepEqual(stats.events.slice(-1), ['operation.close:1']);
    assert.equal(new IhgAnchorStore(f.directory).read(), undefined);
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
test('a second exhaustion records only that hotel failed, rotates the poisoned operation before the next hotel, and never retries it again', async t => {
    const {stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: exhausting('H0002', 3)});
    const result = await search();
    assert.deepEqual(result.hotels.map(hotel => hotel.code), ['H0000', 'H0001', 'H0003', 'H0004']);
    assert.deepEqual(offersReads(stats.calls).map(c => [c.operation, c.params.input.hotelMnemonics[0]]), [[1, 'H0000'], [1, 'H0001'], [1, 'H0002'], [2, 'H0002'], [3, 'H0003'], [3, 'H0004']]);
    assert.equal(offersReads(stats.calls).filter(c => c.params.input.hotelMnemonics[0] === 'H0002').length, 2);
    assert.equal(stats.admissions, 3);
});
test('buffer-exhausted outside an offers read stays terminal', async t => {
    const {stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: (method, params) => { if (method === 'fetch.read' && params.endpoint === 'ihg.catalog') throw new ConnectorError('buffer-exhausted'); }});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'SITE_CHANGED');
    assert.equal(stats.admissions, 1);
    assert.equal(offersReads(stats.calls).length, 0);
});

test('a rotation tab.close failure is cleanup failure and opens no receiver operation', async t => {
    // Rotation now follows only a hotel's own buffer-exhausted read (H0002 here).
    const exhaust = exhausting('H0002', 1);
    const {pages, stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: (method, params, operation) => { exhaust(method, params); if (method === 'tab.close' && operation === 1) throw new ConnectorError('cleanup-unconfirmed'); }});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.equal(stats.admissions, 1);
    assert.equal(stats.calls.some(call => call.operation === 2 && call.method === 'tab.create'), false);
    assert.equal(pages.log.offers.length, 2);
});
test('an unconfirmed ordinary rotation operation close is cleanup failure and opens no receiver operation', async t => {
    const {pages, stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: exhausting('H0002', 1), finish: operation => operation === 1 ? 'unconfirmed' : 'complete'});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.equal(stats.admissions, 1);
    assert.equal(stats.events.includes('operation.open:2'), false);
    assert.equal(pages.log.offers.length, 2);
});
test('a final tab.close failure remains cleanup failure', async t => {
    const exhaust = exhausting('H0002', 1);
    const {stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: (method, params, operation) => { exhaust(method, params); if (method === 'tab.close' && operation === 2) throw new ConnectorError('cleanup-unconfirmed'); }});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.equal(stats.admissions, 2);
    assert.equal(stats.calls.filter(c => c.operation === 2 && c.method === 'tab.close').length, 1);
});
test('an unconfirmed final ordinary operation close remains cleanup failure after the tab was released', async t => {
    const {f, pages, stats, search} = await rotating(t, {hotels: hotels(5)}, {intercept: exhausting('H0002', 1), finish: operation => operation === 2 ? 'unconfirmed' : 'complete'});
    await assert.rejects(search(), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.equal(stats.admissions, 2);
    assert.equal(pages.log.offers.length, 5);
    assert.equal(stats.events.at(-2), 'tab.close:2');
    assert.equal(stats.events.at(-1), 'operation.close:2');
    assert.equal(new IhgAnchorStore(f.directory).read(), undefined);
});

test('account-only settlement still retains its anchor and never closes it as a lent search tab', async t => {
    const f = await localFixture(t, 'ihg'), pages = new IhgFixtureOperation();
    t.after(() => pages.close());
    const client = connector(pages), anchors = new IhgAnchorStore(f.directory);
    await verifyAccount({source: 'ihg', profile: 'personal', action: 'check', methods: ihgAccountMethods,
        driver: new IhgAccountDriver({pause: async () => {}, anchors}), seams: {sessions: f.sessions, connect: client.connect}});
    assert.equal(client.stats.calls.filter(c => c.method === 'tab.retain').length, 2);
    assert.equal(client.stats.calls.filter(c => c.method === 'tab.close').length, 0);
    assert.ok(anchors.read());
});
