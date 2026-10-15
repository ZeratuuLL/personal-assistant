// B4: the Hilton rooms page rewrites its own URL on the same document (history.replaceState)
// between and during the availability/rooms/payment reads. The Hilton engine runs over the
// real HotelPrimitives (fixtures/hilton-connector.ts, read only). The reviewed table
// (batch1/url-transformations.md) accepts reorder, encoding and an added flow=rooms; every
// other change fails closed with a value-free step. Pricing-cache scope, use count and the
// request cap are unchanged.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import type {Method, Params, Results} from '../../browser-extension/src/hotel/connector/contract.js';
import {searchHiltonConnector, searchHiltonPrices} from '../src/providers/hilton/connector-search.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, salt, type CatalogRow, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const request = (): HiltonPriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', expected: {salt, identityDigest: 'c'.repeat(64)}, query: q, maxDistanceKm: 48.28032, name: null, brand: null};
};
const rows: CatalogRow[] = [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIAUNKX', miles: 3}];
const pricing = new Set(['hilton.availability', 'hilton.rooms', 'hilton.payment']);
type Rewrite = (href: string, read: number) => string | undefined;

/** The rooms page's own history.replaceState: before the n-th pricing read of each document
 * (`between`), or while a pricing fetch is in flight (`during`, through the fixture's pricing hook). */
class RewritingOperation extends FixtureOperation {
    private current: any; private reads = new Map<string, number>();
    constructor(scenario: Scenario, private readonly between?: Rewrite, during?: Rewrite) {
        super({...scenario, pricing: (r, i, page) => {
            const next = during?.(page.href(), i);
            if (next) this.current.history.replaceState(null, '', next);
            return scenario.pricing?.(r, i, page);
        }});
    }
    override async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        const p = params as any;
        if (method === 'fetch.read' && pricing.has(p.endpoint)) {
            const win = (this as any).byDocument.get(p.document.id).win;
            this.current = win;
            const read = (this.reads.get(p.document.id) ?? 0) + 1; this.reads.set(p.document.id, read);
            const next = this.between?.(win.location.href, read);
            if (next) win.history.replaceState(null, '', next);
        }
        return super.call(method, params, options);
    }
}
const reorder = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const add = (extra: string) => (href: string) => href + (href.includes(extra) ? '' : '&' + extra);
const cacheIds = (requests: SentRequest[]) => [...new Set(requests.map(r => r.variables.cacheId))];

async function priced(between?: Rewrite, during?: Rewrite, scenario: Scenario = {}) {
    const op = new RewritingOperation({rows, ...scenario}, between, during);
    try { return {raw: await searchHiltonPrices(op, request(), {}), op}; } finally { op.close(); }
}
async function failed(between?: Rewrite, during?: Rewrite) {
    const op = new RewritingOperation({rows}, between, during);
    (op as any).snapshot = {binding: {salt, identityDigest: 'c'.repeat(64)}};
    try { await searchHiltonConnector(op as any, query, {}, {}); } catch (error) { if (error instanceof HotelError) return {error, op}; throw error; } finally { op.close(); }
    assert.fail('the search succeeded');
}

test('accepted rewrites between availability, rooms and payment reads price exactly as an unchanged page', async () => {
    const baseline = await priced();
    assert.equal(baseline.raw.status, 'complete');
    const cases: Rewrite[] = [
        (href, read) => read === 2 ? href + '&flow=rooms' : undefined,
        (href, read) => read === 2 ? add('flow=rooms')(href) : read >= 3 ? reorder(href) : undefined,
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
    const {raw, op} = await priced(undefined, (href, index) => index === 1 ? href + '&flow=rooms' : undefined);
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
        ['duplicate presentation', href => href + '&flow=rooms&flow=rooms'],
        ['other flow', href => href + '&flow=book'],
        ['fragment', href => href + '#private-canary'],
    ];
    for (const [name, change] of rejected) {
        const {error, op} = await failed((href, read) => read === 2 ? change(href) : undefined);
        assert.equal(error.code, 'SITE_CHANGED', name);
        assert.match(error.step ?? '', /-code-(document-changed|unauthorized-origin)(-|$)/, name);
        assert.doesNotMatch(JSON.stringify({step: error.step, message: error.message}), /canary|https?:|MIA|placeId|EUR/, name);
        assert.equal(op.requests.length, 1, name + ': only the read before the rewrite was sent');
    }
    // A removed presentation key after it was accepted is a change too.
    const {error} = await failed((href, read) => read === 2 ? href + '&flow=rooms' : read === 3 ? href.replace('&flow=rooms', '') : undefined);
    assert.equal(error.code, 'SITE_CHANGED');
});

test('an unreviewed rewrite during a pricing fetch is refused when the capture is rebased', async () => {
    const {error, op} = await failed(undefined, (href, index) => index === 1 ? href + '&placeId=private-canary' : undefined);
    assert.equal(error.code, 'SITE_CHANGED');
    assert.match(error.step ?? '', /-code-document-changed(-|$)/);
    assert.doesNotMatch(error.step ?? '', /canary|placeId/);
    assert.equal(op.requests.length, 1);
});
