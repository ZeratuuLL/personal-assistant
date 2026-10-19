// B3-H: the Hilton search releases each read observation once its last local consumer is done:
// configuration polls (search and rooms documents) after classification, the catalog after
// parsing, native metadata after its facts, and each pricing response after parsing. Live
// captures stay a small constant across more than 64 reads in one operation, without raising the
// 64-capture or 8 MiB budget. The engine runs over the real HotelPrimitives (fixtures read only).
import assert from 'node:assert/strict';
import test from 'node:test';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import type {HiltonProfilePriceRequest as HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {opaqueHandle} from '../../browser-extension/src/hotel/connector/primitives/common.js';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {hiltonSearchMethods, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, salt, type CatalogRow, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const request = (payments: HotelQuery['payments'] = ['cash']): HiltonPriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null};
};
const ten: CatalogRow[] = Array.from({length: 10}, (_, i) => ({ctyhocn: 'MIA' + String.fromCharCode(65 + i) + 'AHX', miles: 1 + i}));
const pricingEndpoints = new Set(['hilton.availability', 'hilton.rooms', 'hilton.payment']);
const isPricing = (method: string, params: any) => method === 'fetch.read' && pricingEndpoints.has(params.endpoint);
const quick = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.min(ms, 5)));
type Hook = (method: string, params: any, options: any, op: Tracked) => Promise<unknown> | unknown;

/** The fixture operation, recording every private result handed out and every release, with an optional hook. */
class Tracked extends FixtureOperation {
    hook?: Hook;
    readonly handed: {id: string; source: string}[] = [];
    readonly released: string[] = [];
    readonly order: string[] = [];
    constructor(scenario: Scenario = {}) { super(scenario); }
    override async call(method: any, params: any, options: any = {}): Promise<any> {
        const answered = await this.hook?.(method, params, options, this);
        if (answered !== undefined) { this.calls.push({method, params}); return answered; }
        const result: any = await super.call(method, params, options);
        if (method === 'sdk.read' || method === 'fetch.read') { this.handed.push({id: result.result.id, source: params.operation ?? params.endpoint}); this.order.push('read:' + result.result.id); }
        if (method === 'private.release') { this.released.push(params.result.id); this.order.push('release:' + params.result.id); }
        return result;
    }
    reads() { return this.calls.filter(c => c.method === 'sdk.read' || c.method === 'fetch.read').length; }
}
/** The order invariants here (release before the next read, one search tab, call positions) are those
 * of one read chain, so these runs use the one-lane sequential scan; hilton-search-lanes.test.ts
 * checks release and capture bounds with lanes and concurrent chains on. */
async function run(op: Tracked, req = request(), options: Record<string, unknown> = {}) {
    try { return await searchHiltonPrices(op, req, {pause: quick, lanes: 1, concurrentReads: false, ...options}); } finally { op.close(); }
}

test('the search requires the release and exact-document read methods', () => {
    assert.ok(hiltonSearchMethods.includes('private.release'));
    assert.ok(hiltonSearchMethods.includes('document.probe'));
});

test('more than 64 reads across delayed configuration, ten hotels and a second attempt keep a small constant of live captures', async () => {
    const single = new Tracked({rows: ten.slice(0, 1)});
    await run(single, request(['cash', 'points']));
    const perHotel = single.requests.length;
    const op = new Tracked({rows: ten, envDelayMs: 40, roomsEnvDelayMs: 25});
    // The first rooms document is replaced after its last pricing fetch: one fresh-document attempt.
    let gone: string | undefined;
    op.hook = (method, params, _options, chrome) => {
        if (method === 'document.probe' && !gone && chrome.requests.length === perHotel) gone = params.document.id;
        if (gone && params.document?.id === gone) throw new ConnectorError('document-changed');
        if (method === 'tab.state' && gone) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
        return undefined;
    };
    const raw = await run(op, request(['cash', 'points']));
    assert.equal(raw.status, 'complete', raw.phase + ' ' + JSON.stringify(raw.nativeFailure));
    assert.equal(raw.hotels.length, 10);
    assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 11, 'one second attempt');
    assert.ok(op.calls.filter(c => c.method === 'sdk.read' && c.params.operation === 'hilton.configuration').length > 11, 'configuration was polled');
    assert.ok(op.reads() > 2 * bounds.privateResultsPerOperation, 'reads: ' + op.reads());
    assert.ok(op.budget.peakCaptures <= 2, 'peak live captures: ' + op.budget.peakCaptures);
    assert.equal(bounds.privateResultsPerOperation, 64, 'the capture budget is unchanged');
    assert.ok(op.budget.publicBytes + op.budget.privateBytes + op.budget.captureBytes <= bounds.operationBufferedBytes);
    assert.equal(bounds.operationBufferedBytes, 8 * 1024 * 1024, 'the byte budget is unchanged');
    // Every observation on a live document is released by the engine, once. (The replaced
    // document's last capture was already released by the connector with its document.)
    assert.equal(new Set(op.released).size, op.released.length, 'no double release');
    const unreleased = op.handed.filter(h => !op.released.includes(h.id));
    assert.deepEqual(unreleased, [], 'every observation released');
});

test('each observation is released after it is classified and before the next read', async () => {
    const op = new Tracked({rows: ten.slice(0, 2), envDelayMs: 30, roomsEnvDelayMs: 20});
    const raw = await run(op, request(['cash', 'points']));
    assert.equal(raw.status, 'complete');
    for (let i = 0; i < op.order.length; i++) if (op.order[i]!.startsWith('read:')) assert.equal(op.order[i + 1], 'release:' + op.order[i]!.slice(5), 'released before the next read: ' + i);
    assert.deepEqual(op.handed.map(h => h.source).filter((s, i, all) => all.indexOf(s) === i).sort(), ['hilton.availability', 'hilton.catalog', 'hilton.configuration', 'hilton.native-metadata', 'hilton.payment', 'hilton.rooms']);
});

test('a refused pricing response is released too', async () => {
    const op = new Tracked({rows: ten.slice(0, 1), pricing: (_r, index) => index === 2 ? new Response(JSON.stringify({errors: [{message: 'x'}]}), {headers: {'content-type': 'application/json'}}) : undefined});
    const raw = await run(op);
    assert.notEqual(raw.status, 'complete');
    assert.deepEqual(op.handed.filter(h => !op.released.includes(h.id)), []);
});

test('a private-input consumer of a pricing capture works before its release and fails afterward', async () => {
    const token = 'RATECATEGORYSYNTHETIC1';
    const op = new Tracked({rows: ten.slice(0, 1), mutate: (body: any, r: SentRequest) => { for (const row of body.data.hotel.shopPaymentOptions?.totals?.roomRates ?? []) row.ratePlan.rateCategoryToken = token; void r; }});
    const consumed: {before?: string; after?: string; sent?: string[]} = {};
    let payment: any;
    op.hook = async (method, params, options, chrome) => {
        if (isPricing(method, params) && params.endpoint === 'hilton.payment') payment = params;
        if (method === 'private.release' && payment && !consumed.before && chrome.handed.at(-1)?.source === 'hilton.payment') {
            const consumer = {...payment, privateInputs: [{pair: 'hilton.payment.rate-category', result: params.result, indices: [0]}]};
            const sent = chrome.requests.length;
            await FixtureOperation.prototype.call.call(chrome, 'fetch.read', consumer, options).then(() => { consumed.before = 'ok'; }, (error: ConnectorError) => { consumed.before = error.code; });
            consumed.sent = chrome.requests.slice(sent).map(r => JSON.stringify(r.variables.rateCategoryTokens));
            await FixtureOperation.prototype.call.call(chrome, 'private.release', params, options);
            await FixtureOperation.prototype.call.call(chrome, 'fetch.read', consumer, options).then(() => { consumed.after = 'ok'; }, (error: ConnectorError) => { consumed.after = error.code; });
            chrome.released.push(params.result.id);
            return {acknowledged: true};
        }
        return undefined;
    };
    const raw = await run(op);
    assert.equal(raw.status, 'complete');
    assert.equal(consumed.before, 'ok', 'the consumer read the live capture');
    assert.deepEqual(consumed.sent, [JSON.stringify([token])], 'the captured private value reached the sink');
    assert.equal(consumed.after, 'ownership-mismatch', 'a released capture is no longer a private input');
});

test('a failed release stops further work, and cleanup still runs', async () => {
    for (const [at, source] of [[1, 'hilton.configuration'], [2, 'hilton.catalog'], [5, 'hilton.availability']] as const) {
        const op = new Tracked({rows: ten.slice(0, 2)});
        let releases = 0, failedAt = -1;
        op.hook = (method, _params, _options, chrome) => {
            if (method === 'private.release' && ++releases === at) { failedAt = chrome.calls.length; throw new ConnectorError('internal-error'); }
            return undefined;
        };
        const raw = await run(op);
        assert.notEqual(raw.status, 'complete', source);
        assert.notEqual(raw.status, 'partial', source);
        assert.equal(op.handed.at(-1)!.source, source, 'the failed release followed this read');
        const later = op.calls.slice(failedAt + 1).map(c => c.method);
        assert.deepEqual(later.filter(m => m !== 'tab.close' && m !== 'sdk.read'), [], source + ': no read, fetch or navigation after the failed release: ' + later);
        assert.ok(later.filter(m => m === 'sdk.read').length <= 1, 'at most the existing refusal check');
        assert.equal(op.closed.length, 1, 'the search tab is closed');
    }
});

test('review P1: a failed metadata release after a continuity refusal stops the run and authorizes no retry', async () => {
    for (const code of ['document-changed', 'unauthorized-origin'] as const) {
        const op = new Tracked({rows: ten.slice(0, 1)});
        let refused = false, failedAt = -1;
        op.hook = (method, params, _options, chrome) => {
            if (isPricing(method, params) && !refused) { refused = true; throw new ConnectorError(code); }
            // The release that follows the refusal's metadata read fails.
            if (method === 'private.release' && refused && failedAt < 0 && chrome.handed.at(-1)?.source === 'hilton.native-metadata') { failedAt = chrome.calls.length; throw new ConnectorError('internal-error'); }
            if (method === 'tab.state' && refused) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
            return undefined;
        };
        const raw = await run(op);
        assert.ok(failedAt >= 0, code + ': the metadata release failed');
        assert.equal(raw.status, 'site-changed', code);
        assert.equal(op.calls.filter(c => c.method === 'tab.navigate').length, 1, code + ': no retry navigation');
        assert.equal(op.requests.length, 0, code + ': no pricing request');
        assert.deepEqual(op.calls.slice(failedAt).map(c => c.method), ['tab.close'], code + ': nothing but cleanup after the failed release');
    }
});
