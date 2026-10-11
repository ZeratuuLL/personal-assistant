import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
import { hotelTabFixture } from './fixtures/hotel-tabs.js';

// Real search flow and real shared owner; the page-reading adapter and room flows are stubbed so the
// test observes only tab lifecycle across a multi-property rates + room points run.
const src = path.resolve('packages/browser-extension/src/hotel/providers/marriott');
const adapterStub = `
import { OwnedHotelTabs } from '${src}/../../owned-tabs.js';
import { marriottManagedValues } from '${src}/query.js';
export class MarriottTabAdapter {
  constructor(api, signal) { this.api = api; this.l = new OwnedHotelTabs(api, signal, 'https://www.marriott.com/*'); }
  initialize() { return this.l.initialize(); }
  close(ms) { return this.l.close(ms); }
  closeOwnedConfirmed(id) { return this.l.closeOwnedConfirmed(id); }
  async openMarriottResults() { const id = await this.l.openBlank(); globalThis.__fx.opened(id); return id; }
  async marriottDestinationDocument(id) { const q = globalThis.__fx.query; return { documentId: 'doc-' + id, href: 'https://www.marriott.com/search/findHotels.mi?' + new URLSearchParams({ ...marriottManagedValues(q), 'destinationAddress.destination': q.destination }).toString() }; }
  async marriottPublicPrices(id, pin) { return { page: globalThis.__fx.page(), pin }; }
}`;
const roomStub = `
import { unverifiedMarriottRates, unverifiedMarriottRoomPoints, marriottRoomPageReasons } from '${src}/protocol.js';
export async function performMarriottRateLanding(tabs, api, id, cash, name, amount, query, end, signal, reached) { globalThis.__fx.touch(id); reached.pin = cash; return { ...unverifiedMarriottRates(marriottRoomPageReasons[0]) }; }
export async function performMarriottRoomPoints(tabs, api, id) { globalThis.__fx.touch(id); return unverifiedMarriottRoomPoints('rates-not-reached'); }`;
async function load() {
    const bundle = await build({ entryPoints: [path.join(src, 'search.ts')], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent', plugins: [{ name: 'stubs', setup(b) {
        b.onLoad({ filter: /marriott\/tab-adapter\.ts$/ }, () => ({ contents: adapterStub, loader: 'js', resolveDir: src }));
        b.onLoad({ filter: /marriott\/room-search\.ts$/ }, () => ({ contents: roomStub, loader: 'js', resolveDir: src }));
    } }] });
    return await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64')) as typeof import('../src/hotel/providers/marriott/search.js');
}
const query = { destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', adults: 2 };
const request = { source: 'marriott', profile: 'synthetic', action: 'search-public-prices-direct-v1', query, maxDistanceKm: 48.28032, name: null, brand: null, rates: true, roomPoints: true } as const;
const codes = ['AAAAA', 'BBBBB', 'CCCCC', 'DDDDD'];
const catalogPage = () => ({ status: 'ready', destinationProof: 'verified', ratesParsed: true, readiness: { destination: 'visible', destinationHint: null, rateHint: null, wait: 'not-needed', waitMs: 0, passes: 1 }, properties: codes.map((propertyCode, i) => ({ name: 'Hotel ' + propertyCode, amount: 400 + i, reference: 'https://www.marriott.com/search/availabilityCalendar.mi', propertyCode, distanceKm: 1 + i, sourcePage: 1 })), failures: [], candidateCount: codes.length, propertyCount: codes.length, pagination: { from: 1, to: codes.length, total: codes.length, page: 1, terminal: true, firstDistanceKm: 1, lastDistanceKm: codes.length }, coverage: { catalog: { hotels: codes.length, matching: codes.length, withinDistance: codes.length, distanceUnknown: 0, extent: 'provider-pagination', stopReason: 'completed' }, catalogPrices: { priced: codes.length }, maxDistanceKm: 48.28032 }, observedAt: Date.now() });

function run(removeBehavior: (id: number, f: ReturnType<typeof hotelTabFixture>, state: { removes: Map<number, number>; queried: boolean }) => void) {
    const f = hotelTabFixture(), state = { removes: new Map<number, number>(), queried: false };
    const get = f.api.tabs.get, query_ = f.api.tabs.query;
    f.api.tabs.get = async id => { if (!f.tabs.has(id)) throw Error(`No tab with id: ${id}.`); return get(id); };
    f.api.tabs.query = async o => { state.queried = true; return query_(o); };
    f.api.tabs.remove = async id => { state.removes.set(id as number, (state.removes.get(id as number) ?? 0) + 1); removeBehavior(id as number, f, state); };
    const owned = () => [...f.tabs.keys()].filter(id => id !== 1);
    const stats = { max: 0, opened: [] as number[] };
    (globalThis as any).__fx = { query, page: catalogPage, opened: (id: number) => { stats.opened.push(id); stats.max = Math.max(stats.max, owned().length); }, touch: (id: number) => assert.ok(f.tabs.has(id)) };
    return { f, owned, stats, state, go: async () => (await load()).performMarriottPublicPriceSearch(request as any, f.api, new AbortController().signal) };
}

test('a multi-property rates and room points run holds at most two owned tabs and closes all of them', async () => {
    const t = run((id, f) => { f.tabs.delete(id); });
    const out = await t.go();
    assert.equal(out.cleanupComplete, true);
    assert.equal(t.stats.opened.length, codes.length + 1);
    assert.ok(t.stats.max <= 2, 'max owned tabs ' + t.stats.max);
    assert.deepEqual(t.owned(), []);
});

test('a remove that resolves before get observes absence is retried and succeeds', async () => {
    const t = run((id, f, s) => { if (s.removes.get(id)! >= 2) f.tabs.delete(id); });
    const out = await t.go();
    assert.equal(out.cleanupComplete, true);
    assert.ok(t.stats.max <= 2);
    assert.deepEqual(t.owned(), []);
    assert.ok([...t.state.removes.values()].some(count => count >= 2));
});

test('a property tab that cannot be closed yields cleanup-failed even if the final close succeeds', async () => {
    const t = run((id, f, s) => { if (s.queried) f.tabs.delete(id); });
    const out = await t.go();
    assert.equal(out.cleanupComplete, false);
    assert.equal(out.result.status, 'cleanup-failed');
    assert.equal(out.result.page, null);
    assert.equal(t.stats.opened.length, 2, 'catalog plus first property only');
    assert.equal(t.stats.max, 2, 'no further property after unconfirmed removal');
    assert.deepEqual(t.owned(), []);
});
