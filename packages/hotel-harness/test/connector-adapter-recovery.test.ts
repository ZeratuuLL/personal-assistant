// IHG page timeouts through the actual adapter, and the scope of recovery over a generic driver.
// The client seam enforces per-operation tab ownership, as the connector does: a handle
// from another operation is `ownership-mismatch`.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelError} from '../src/errors.js';
import {ihgLayers} from '../src/providers/ihg/layers.js';
import {runWork, type ConnectorSeams} from '../src/providers/connector-run.js';
import {localFixture} from './fixtures/connector-operation.js';
import {shortPages} from './fixtures/page-guard.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';

const noGate = () => undefined;

/** A connect seam over any page model. Tab handles belong to the operation that created (or adopted) them. */
function ownedConnect(dispatch: (method: any, params: any, options: any) => Promise<unknown>, beginOperation?: () => void) {
    const stats = {admissions: 0};
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        return {
            async open(params: {durationMs?: number}) { stats.admissions++; beginOperation?.(); reference.deadline = Date.now() + (params.durationMs ?? 120000); return reference; },
            async call(_reference: unknown, method: string, params: any, options: any) {
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                let result: any;
                try { result = await dispatch(method, params, options); }
                catch (error) { throw error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && !(error instanceof ConnectorError) ? new ConnectorError(error.code as never) : error; }
                if ((method === 'tab.create' || method === 'tab.adopt') && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    return {connect, stats};
}

// ---- IHG ------------------------------------------------------------------------------------------
/** The IHG run over the fixture's account pages, with the synthetic hotel and rooms pages of the
 * hotels `SYN..` answered by `respond` (a hotel's code and the read's selector). */
async function ihgSynthetic(t: import('node:test').TestContext, respond: (code: string, params: any, options: any) => Promise<{rows: any[]; total?: number}>): Promise<ConnectorSeams> {
    const f = await localFixture(t, 'ihg'), pages = new IhgFixtureOperation();
    t.after(() => pages.close());
    const shown = new Map<string, {href: string; code: string}>();
    const client = ownedConnect(async (method, params, options) => {
        const synthetic = method === 'tab.navigate' && /\/(hoteldetail|select-roomrate)\b/.test(params.href);
        if (synthetic) shown.set(params.tab.id, {href: params.href, code: /(SYN[A-Z]{2})/.exec(params.href)![1]!});
        else if (method === 'tab.navigate') shown.delete(params.tab.id);
        const tab = shown.get(params.tab?.id);
        if (tab) return {tab: params.tab, document: {kind: 'document', id: params.tab.id + tab.code}, href: tab.href, route: null, ready: 'complete', owned: true};
        const code = [...shown.values()].find(value => params.document?.id?.endsWith(value.code))?.code;
        if (!code) return pages.call(method, params, options);
        if (method === 'dom.click') return {};
        const read = await respond(code, params, options);
        return {total: read.rows.length, ...read};
    }, () => pages.beginOperation());
    return {assertWorker: noGate, sessions: f.sessions, connect: client.connect};
}
const synRow = (text: string, id?: string) => ({text, ...id ? {attributes: [{name: 'data-testid', value: id}]} : {}});
const runsIntoTimeout = async (options: any): Promise<never> => { await new Promise(resolve => setTimeout(resolve, options?.timeoutMs ?? 60000)); throw new ConnectorError('timeout'); };
const synQuery = {destination: 'Synthetic City', checkIn: '2099-11-23', checkOut: '2099-11-26', adults: 2, currency: 'USD', payments: ['cash' as const]};
const synHotel = (code: string, name: string) => ({name, price: 'no price shown' as const, ref: {code, name, url: `https://www.ihg.com/x/hotels/us/en/synthetic/${code.toLowerCase()}/hoteldetail?qDest=Synthetic+City&qSlH=${code}`}});
test('IHG open: a hotel page over its step leaves only that hotel not read; the hotels before and after it are read', async t => {
    // Page steps longer than the 4 s spacing between page transitions, which falls inside each step.
    shortPages(t, 5000);
    // The hotel and rooms pages of three synthetic hotels; every read of the slow one runs into its timeout.
    const names: Record<string, string> = {SYNAA: 'Synthetic Alpha', SYNBB: 'Synthetic Beta', SYNCC: 'Synthetic Gamma'};
    const connector = await ihgSynthetic(t, async (code, params, options) => {
        if (code === 'SYNBB') return runsIntoTimeout(options);
        return {rows: params.selector.includes('hotelDetailsInfoHotelName') ? [synRow(names[code]!)] : params.selector.includes('roomNameTestId') ? [synRow('King', 'roomNameTestId'), synRow('1 room found', 'roomsCount')] : [synRow('Pool')]};
    });
    const hotels = Object.entries(names).map(([code, name]) => synHotel(code, name));
    const read = await ihgLayers.open({profile: 'personal', query: synQuery, payments: ['cash'], hotels}, {connector});
    assert.deepEqual(read.map(page => page.status === 'read' ? page.rooms.map(room => room.name) : page.reason), [['King'], 'timed out: a page took over 5 s (HOTEL_PAGE_TIMEOUT)', ['King']]);
});
/** Two rooms of one hotel; `slow` picks the read of Queen's card that times out: at the page end
 * ('wait') or at once, a raw connector timeout ('now'). */
async function ihgTwoRooms(t: import('node:test').TestContext, slow: (selector: string, scan: number) => 'wait' | 'now' | 'hold' | undefined) {
    shortPages(t, 3000);
    const rooms = ['King', 'Queen'], calls: {selector: string; timeoutMs?: number}[] = [];
    let scans = 0;
    const connector = await ihgSynthetic(t, async (_code, params, options) => {
        const selector = String(params.selector), k = Number(/nth-of-type\((\d)\)/.exec(selector)?.[1] ?? 0);
        // `scan`: the count of whole-list room-name reads (each pair's card lookup starts with one).
        const scan = selector.endsWith('app-room-rate-item [data-testid="roomNameTestId"]') ? ++scans : 0;
        calls.push({selector, timeoutMs: options?.timeoutMs});
        const late = k === 2 || scan === 2 ? slow(selector, scan) : undefined;
        // 'hold': the read answers only past the page step's end (at its own timeout when it has one).
        if (late === 'hold') { await new Promise(resolve => setTimeout(resolve, options?.timeoutMs ?? 3100)); if (options?.timeoutMs) throw new ConnectorError('timeout'); }
        else if (late) return late === 'wait' ? runsIntoTimeout(options) : Promise.reject(new ConnectorError('timeout'));
        if (selector.includes('hotelDetailsInfoHotelName')) return {rows: [synRow('Synthetic Alpha')]};
        if (selector.includes('show-and-hide-price')) return {rows: [{...synRow('View prices'), node: {kind: 'node', id: 'expand'}}]};
        if (selector.includes(':is([data-testid="rateCard"], ')) return {rows: [synRow('Best Flexible 300 USD', 'rateCard'), synRow('Best Flexible', 'rateNameOrPolicy'), synRow('300 USD', 'priceSID')]};
        if (selector.includes('[data-testid="rateCard"]')) return {rows: [synRow('card')]};
        if (k) return {rows: [synRow(rooms[k - 1]!, 'roomNameTestId')]};
        return {rows: [...rooms.map(room => synRow(room, 'roomNameTestId')), ...selector.includes('roomsCount') ? [synRow('2 rooms found', 'roomsCount')] : []]};
    });
    const hotel = {status: 'read', hotel: 'Synthetic Alpha', amenities: [], information: {text: ''}, rooms: [], ref: synHotel('SYNAA', 'Synthetic Alpha').ref} as never;
    const read = await ihgLayers.rooms({profile: 'personal', query: synQuery, payments: ['cash'], rooms: rooms.map(name => ({hotel, room: {name}, verify: []}))}, {connector});
    assert.deepEqual(read.map(page => page.status === 'read' ? page.rates.map(rate => rate.label) : page), [['Best Flexible'], {status: 'not read', reason: 'timed out: a page took over 3 s (HOTEL_PAGE_TIMEOUT)', timedOut: true}]);
    return calls;
}
test('IHG rooms: the second room of a hotel timing out keeps the first room\'s rates', async t => { await ihgTwoRooms(t, selector => selector.includes('show-and-hide-price') ? 'wait' : undefined); });
test('IHG rooms: a raw connector timeout finding the second room\'s card times out only that room', async t => { await ihgTwoRooms(t, selector => selector.includes('roomNameTestId') ? 'now' : undefined); });
test('IHG rooms: the card lookup reads inside the page step are bounded by it; nothing of that pair is dispatched after its end', async t => {
    const calls = await ihgTwoRooms(t, (_selector, scan) => scan === 2 ? 'hold' : undefined);
    await new Promise(resolve => setTimeout(resolve, 300));
    const queen = calls.filter(call => call.selector.endsWith('app-room-rate-item [data-testid="roomNameTestId"]'))[1];
    assert.ok(queen?.timeoutMs !== undefined && queen.timeoutMs <= 3000, 'the lookup carries the page step\'s bound');
    assert.equal(calls.some(call => call.selector.includes('nth-of-type(2)')), false);
});

// ---- escalation scope -----------------------------------------------------------------------------
test('only initial signed-out evidence escalates: a final-proof unauthorized-action stays terminal with no second execution', async t => {
    const f = await localFixture(t, 'hilton');
    let proofs = 0, work = 0;
    f.hooks.proof = async (operation, salt) => { if (++proofs === 2) throw new ConnectorError('unauthorized-action'); return f.authenticated(operation, salt); };
    const credentials = async () => assert.fail('terminal: no recovery') as never;
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', methods: ['human.wait'], driver: () => f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials}}, async () => ++work),
        (error: unknown) => error instanceof HotelError && error.code === 'UNEXPECTED_RESPONSE');
    assert.equal(work, 1); assert.equal(f.events.filter(event => event === 'admission').length, 1);
});
test('unauthorized-action raised by the original work is terminal too', async t => {
    const f = await localFixture(t, 'hilton');
    let work = 0;
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', methods: ['human.wait'], driver: () => f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect}}, async () => { work++; throw new ConnectorError('unauthorized-action'); }));
    assert.equal(work, 1); assert.equal(f.events.filter(event => event === 'admission').length, 1);
});
