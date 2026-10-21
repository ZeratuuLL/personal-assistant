// B4: the Hilton rooms page rewrites its own URL on the same document (history.replaceState)
// between and during its pricing reads. The layered rate reads run over the real HotelPrimitives
// (fixtures/hilton-connector.ts). The reviewed table (batch1/url-transformations.md) accepts only
// reorder and encoding of equal values; every other change fails closed with a value-free step and
// sends nothing more. The pricing cache stays one per rooms document.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {Method, Params, Results} from '../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {HotelError} from '../src/errors.js';
import {hiltonPayment, hiltonQuote, hiltonRoomRates, type HiltonSelection} from '../src/providers/hilton/rate-reads.js';
import {hiltonBookingURL} from '../src/providers/hilton/requests.js';
import {FixtureOperation, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const stay = {code: 'MIABVHX', checkIn: '2026-11-23', checkOut: '2026-11-26', adults: 1, currency: 'USD'};
const salt = 'a'.repeat(64);
const pricing = new Set(['hilton.availability', 'hilton.rooms', 'hilton.payment']);
type Rewrite = (href: string, read: number) => string | undefined;

/** The rooms page's own history.replaceState: before the n-th pricing read (`between`), or while a
 * pricing fetch is in flight (`during`, through the fixture's pricing hook). */
class RewritingOperation extends FixtureOperation {
    private reads = 0;
    constructor(scenario: Scenario, private readonly between?: Rewrite, during?: Rewrite) {
        super({...scenario, pricing: (r, i, page) => {
            const next = during?.(page.href(), i);
            if (next) page.replace(next);
            return scenario.pricing?.(r, i, page);
        }});
    }
    override async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        const p = params as any;
        if (method === 'fetch.read' && pricing.has(p.endpoint)) {
            const win = (this as any).byDocument.get(p.document.id).win;
            const next = this.between?.(win.location.href, ++this.reads);
            if (next) win.history.replaceState(null, '', next);
        }
        return super.call(method, params, options);
    }
}
const reorder = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const cacheIds = (requests: SentRequest[]) => [...new Set(requests.map(r => r.variables.cacheId))];
/** One room's cash rates, then the payment read of its first rate: what `rooms` with a verify reads. */
let last: RewritingOperation | undefined;
async function priced(between?: Rewrite, during?: Rewrite) {
    const op = last = new RewritingOperation({}, between, during);
    try {
        const tab = (await op.call('tab.create', {route: 'hilton.rooms', href: hiltonBookingURL(stay), intentId: randomHex()})).tab;
        const document = (await op.call('tab.wait', {tab, ready: 'interactive'})).document!;
        const room = (await hiltonRoomRates(op, document, salt, stay, 'K1', false))!;
        const rate = room.roomOnlyRates[0];
        const selection: HiltonSelection = {payment: 'cash', roomTypeCode: 'K1', ratePlanCode: rate.ratePlanCode, rateAmount: rate.rateAmount, candidateRefundable: null, redemptionType: null, awardPoints: null, retailCodes: [], retailOverflow: false};
        const quote = hiltonQuote(await hiltonPayment(op, document, salt, stay, selection, false), selection, 'cash', stay);
        return {room, quote, op};
    } finally { op.close(); }
}
async function refused(between: Rewrite) {
    try { await priced(between); } catch (error) { if (error instanceof HotelError) return error; throw error; }
    assert.fail('the reads succeeded');
}

test('accepted rewrites between the rooms read and the payment read read exactly as an unchanged page', async () => {
    const baseline = await priced();
    assert.ok(!('rejected' in baseline.quote));
    for (const between of [(href: string, read: number) => read === 2 ? reorder(href) : undefined, (href: string, read: number) => read === 2 ? href.replace('displayCurrency=USD', 'displayCurrency=%55SD') : undefined]) {
        const {room, quote, op} = await priced(between);
        assert.deepEqual([room, quote], [baseline.room, baseline.quote]);
        assert.equal(op.requests.length, baseline.op.requests.length);
        assert.equal(cacheIds(op.requests).length, 1, 'one pricing cache per rooms document');
    }
});

test('an accepted rewrite while a pricing fetch is in flight is rebased from the capture', async () => {
    const {quote, op} = await priced(undefined, (href, index) => index === 1 ? reorder(href) : undefined);
    assert.ok(!('rejected' in quote));
    assert.equal(cacheIds(op.requests).length, 1);
});

test('unreviewed rewrites fail closed with a value-free step and send no later pricing request', async () => {
    for (const [name, change] of [
        ['opaque key', (href: string) => href + '&placeId=private-canary'],
        ['currency', (href: string) => href.replace('displayCurrency=USD', 'displayCurrency=EUR')],
        ['stay', (href: string) => href.replace('arrivalDate=2026-11-23', 'arrivalDate=2026-11-24')],
        ['duplicate singleton', (href: string) => href + '&ctyhocn=MIABVHX'],
        ['fragment', (href: string) => href + '#private-canary'],
    ] as const) {
        const error = await refused((href, read) => read === 2 ? change(href) : undefined);
        assert.match(error.step ?? '', /^hilton-payment-(document-changed|unauthorized-origin|unauthorized-endpoint)$/, name);
        assert.doesNotMatch(`${error.step} ${error.message}`, /canary|https?:|MIA|placeId|EUR/, name);
        assert.equal(last!.requests.length, 1, name + ': only the read before the rewrite was sent');
    }
});
