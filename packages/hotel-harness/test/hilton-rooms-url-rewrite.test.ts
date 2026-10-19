// B4: the Hilton rooms page rewrites its own URL on the same document (history.replaceState)
// between and during the availability/rooms/payment reads. The Hilton engine runs over the
// real HotelPrimitives (fixtures/hilton-connector.ts, read only). The reviewed table
// (batch1/url-transformations.md) accepts only reorder and encoding of equal values; every
// other change fails closed with a value-free step. Pricing-cache scope, use count and the
// request cap are unchanged.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {HiltonProfilePriceRequest as HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import type {Method, Params, Results} from '../../browser-extension/src/hotel/connector/contract.js';
import {searchHiltonConnector, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, salt, type CatalogRow, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const request = (): HiltonPriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', query: q, maxDistanceKm: 48.28032, name: null, brand: null};
};
const rows: CatalogRow[] = [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIAUNKX', miles: 3}];
const pricing = new Set(['hilton.availability', 'hilton.rooms', 'hilton.payment']);
type Rewrite = (href: string, read: number) => string | undefined;

/** The rooms page's own history.replaceState: before the n-th pricing read of each document
 * (`between`), or while a pricing fetch is in flight (`during`, through the fixture's pricing hook). */
class RewritingOperation extends FixtureOperation {
    private reads = new Map<string, number>();
    constructor(scenario: Scenario, private readonly between?: Rewrite, during?: Rewrite) {
        super({...scenario, pricing: (r, i, page) => {
            const next = during?.(page.href(), i);
            // The document whose fetch is in flight (lanes price several documents at once).
            if (next) page.replace(next);
            return scenario.pricing?.(r, i, page);
        }});
    }
    override async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        const p = params as any;
        if (method === 'fetch.read' && pricing.has(p.endpoint)) {
            const win = (this as any).byDocument.get(p.document.id).win;
            const read = (this.reads.get(p.document.id) ?? 0) + 1; this.reads.set(p.document.id, read);
            const next = this.between?.(win.location.href, read);
            if (next) win.history.replaceState(null, '', next);
        }
        return super.call(method, params, options);
    }
}
const reorder = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const cacheIds = (requests: SentRequest[]) => [...new Set(requests.map(r => r.variables.cacheId))];

async function priced(between?: Rewrite, during?: Rewrite, scenario: Scenario = {}) {
    const op = new RewritingOperation({rows, ...scenario}, between, during);
    try { return {raw: await searchHiltonPrices(op, request(), {}), op}; } finally { op.close(); }
}
/** A pricing-slot refusal of a fetch after an earlier one on the same rooms document returned
 * leaves only that hotel unverified; every other refusal ends the search. */
async function refused(between?: Rewrite, during?: Rewrite): Promise<{error?: HotelError; raw?: Awaited<ReturnType<typeof searchHiltonPrices>>; op: RewritingOperation}> {
    const op = new RewritingOperation({rows}, between, during);
    const diagnostic: {step?: string} = {};
    try {
        const raw = await searchHiltonPrices(op, request(), {diagnostic});
        if (['complete', 'partial'].includes(raw.status)) return {raw, op};
        return {error: new HotelError('SITE_CHANGED', diagnostic.step ?? ''), op};
    } finally { op.close(); }
}
async function failed(between?: Rewrite, during?: Rewrite) {
    const op = new RewritingOperation({rows}, between, during);
    (op as any).snapshot = {connection: {extensionId: 'x'.repeat(32)}};
    try { await searchHiltonConnector(op as any, query, {}, {}); } catch (error) { if (error instanceof HotelError) return {error, op}; throw error; } finally { op.close(); }
    assert.fail('the search succeeded');
}

test('accepted rewrites between availability, rooms and payment reads price exactly as an unchanged page', async () => {
    const baseline = await priced();
    assert.equal(baseline.raw.status, 'complete');
    const cases: Rewrite[] = [
        (href, read) => read === 2 ? reorder(href) : undefined,
        (href, read) => read >= 2 ? reorder(href) : undefined,
        (href, read) => read >= 2 ? href.replace('displayCurrency=USD', 'displayCurrency=%55SD') : undefined,
    ];
    for (const between of cases) {
        const {raw, op} = await priced(between);
        assert.equal(raw.status, 'complete');
        assert.deepEqual(raw.hotels, baseline.raw.hotels);
        assert.equal(raw.requestCount, baseline.raw.requestCount, 'the request cap counts the same reads');
        assert.equal(op.requests.length, baseline.op.requests.length);
        // One pricing cache per rooms document survives the rewrite: one value per hotel.
        for (const code of ['MIABVHX', 'MIAUNKX']) assert.equal(cacheIds(op.requests.filter(r => r.url.searchParams.get('ctyhocn') === code)).length, 1, code);
    }
});

test('an accepted rewrite while a pricing fetch is in flight is rebased from the capture', async () => {
    const {raw, op} = await priced(undefined, (href, index) => index === 1 ? reorder(href) : undefined);
    assert.equal(raw.status, 'complete');
    assert.equal(raw.hotels.length, 2);
    assert.equal(cacheIds(op.requests.filter(r => r.url.searchParams.get('ctyhocn') === 'MIABVHX')).length, 1);
});

test('unreviewed rewrites fail closed with a value-free step and send no later pricing request', async () => {
    const rejected: [string, (href: string) => string][] = [
        ['opaque key', href => href + '&placeId=private-canary'],
        ['numRooms', href => href + '&numRooms=1'],
        ['currency', href => href.replace('displayCurrency=USD', 'displayCurrency=EUR')],
        ['stay', href => href.replace('arrivalDate=2026-11-23', 'arrivalDate=2026-11-24')],
        ['duplicate singleton', href => href + '&ctyhocn=MIABVHX'],
        ['flow=rooms (not evidenced)', href => href + '&flow=rooms'],
        ['other flow', href => href + '&flow=book'],
        ['fragment', href => href + '#private-canary'],
    ];
    for (const [name, change] of rejected) {
        const {error, raw, op} = await refused((href, read) => read === 2 ? change(href) : undefined);
        if (error) {
            assert.match(error.step ?? '', /-code-(document-changed|unauthorized-origin|unauthorized-endpoint)(-|$)/, name);
            assert.doesNotMatch(error.step ?? '', /canary|https?:|MIA|placeId|EUR/, name);
            assert.equal(op.requests.length, 1, name + ': only the read before the rewrite was sent');
        } else {
            // The pricing slot refused the second read of each rooms document: each hotel is unverified.
            assert.equal(raw!.status, 'partial', name);
            for (const hotel of raw!.hotels) {
                assert.deepEqual([hotel.prices.status, hotel.prices.quotes.length], ['site-changed', 0], name);
                assert.equal(op.requests.filter(r => r.url.searchParams.get('ctyhocn') === hotel.code).length, 1, name + ': only the read before the rewrite was sent');
            }
            assert.equal(raw!.hotels.length, 2, name);
        }
    }
    // A refusal after an accepted reorder.
    const {raw} = await refused((href, read) => read === 2 ? reorder(href) : read === 3 ? href + '&flow=rooms' : undefined);
    assert.ok(raw === undefined || raw.hotels.every(h => h.prices.quotes.length === 0));
});

/** The rewrite during the rooms fetch of the first hotel's rooms document only: the payment fetch is refused (the live shape). */
const firstHotelOnly: Rewrite = (href, index) => index === 2 && href.includes('MIABVHX') ? href + '&placeId=private-canary' : undefined;
test('live 2ddf0a1: an unreviewed rewrite during a pricing fetch leaves only that hotel unverified; the scan prices the next', async () => {
    // The capture rebase keeps the same-path document (query does not matter for continuity); the
    // next pricing fetch on it is refused by the pricing slot's own reviewed route equivalence
    // (unauthorized-endpoint after an earlier fetch returned). Nothing more is sent for that hotel.
    const {raw, op} = await priced(undefined, firstHotelOnly);
    assert.equal(raw.status, 'partial');
    assert.deepEqual(raw.hotels.map(h => h.code), ['MIABVHX', 'MIAUNKX']);
    const [refusedHotel, next] = raw.hotels;
    assert.equal(refusedHotel!.prices.status, 'site-changed');
    assert.equal(refusedHotel!.prices.quotes.length, 0, 'no price is claimed for the refused hotel');
    assert.ok(refusedHotel!.prices.coverage.every(c => c.status !== 'quoted'));
    assert.equal(op.requests.filter(r => r.url.searchParams.get('ctyhocn') === 'MIABVHX').length, 2, 'availability and rooms only: the refused payment fetch was never sent');
    assert.equal(next!.prices.status, 'complete');
    assert.ok(next!.prices.quotes.length > 0);
    assert.deepEqual(raw.scan.attempts, {attempted: 2, noVerifiedPrice: 0, failed: 1, stopReason: 'completed'});
    // Through the public search the refused hotel carries a value-free rooms error and the next is priced.
    const live = new RewritingOperation({rows}, undefined, firstHotelOnly);
    (live as any).snapshot = {connection: {extensionId: 'x'.repeat(32)}};
    try {
        const result = await searchHiltonConnector(live as any, query, {}, {});
        assert.equal(result.hotels.find(h => h.code === 'MIABVHX')?.roomsError, 'site-changed at payment-totals');
        assert.ok((result.hotels.find(h => h.code === 'MIAUNKX')?.offers.length ?? 0) > 0);
        assert.doesNotMatch(JSON.stringify(result), /canary|placeId/);
    } finally { live.close(); }
});
