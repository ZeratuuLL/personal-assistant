import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import type {Method} from '../../browser-extension/src/hotel/connector/contract.js';
import {observedRoute} from '../../browser-extension/src/hotel/connector/url-policy.js';
import type {HotelQuery, HotelResult} from '../src/types.js';
import {searchMarriottThroughConnector} from '../src/providers/marriott/connector-search.js';
import {MarriottBrowser, type DocumentHandle, type TabHandle} from '../src/providers/marriott/connector-browser.js';
import {marriottRoomPoints, marriottRoomRates} from '../src/providers/marriott/connector-rooms.js';
import {observedRewardRoomRows, observedRoomRows} from './marriott-room-rows.fixture.js';
import {directHref, expandable, query as stay, fastTiming, marriottEngineFixture, paginate, pointsForm, resultsPage, roomsPage, type FakeMarriottSite, type FakeTab, type Hotel, type Page, type RoomCard, type Router} from './fixtures/marriott-connector.js';

/** B3-F: a composed Marriott search (both account proofs, catalog pagination, enrichment and
 * cleanup) over source-shaped 40-card results pages, measured in connector command records. */
const q: HotelQuery = {source: 'marriott', profile: 'personal', destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash', 'points']};
const split = (rows: readonly string[]): RoomCard => {
    const hide = rows.indexOf('Hide Rates'), segments: string[][] = [];
    let current: string[] = [];
    for (const row of rows.slice(hide + 1)) { current.push(row); if (row === 'Select') { segments.push(current); current = []; } }
    return {name: rows[0]!, preface: rows.slice(2, hide), segments};
};
const cashRoom = split(observedRoomRows), rewardRoom = split(observedRewardRoomRows);
const others: RoomCard[] = Array.from({length: 11}, (_, i) => ({name: `Suite type ${i + 1}`, preface: ['Rates from', String(300 + i), 'USD Avg / Night'], segments: [['Flexible Rate', 'Select']]}));
const rowsHtml = (rows: string[]) => rows.map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join('');
/** One room as the site nests it: several raw candidate wrappers (room-card, room-type,
 * room-details-*) around the single rate button, plus a button-free details wrapper. */
const nestedRoom = (room: RoomCard) => `<li><div class="room-card"><div class="room-details-media"></div><div class="room-type"><h3>${room.name}</h3><button type="button" class="link">Room Details</button>${rowsHtml(room.preface)}<div class="room-details-rate"><button type="button" data-testid="rate-button">View Rates</button></div><div class="rates"></div></div></div></li>`;
const nestedPage = (hotel: string, rooms: RoomCard[], o: {points?: boolean; form?: boolean; taxes?: boolean} = {}) => roomsPage(hotel, [], o).replace('<ul></ul>', `<ul>${rooms.map(nestedRoom).join('')}</ul>`);

/** 120 Distance-ordered results, 40 per page; ten Courtyard properties are within 30 mi:
 * six on page 1 and four on page 2, where the distance boundary is crossed. */
export function catalog(): {pages: Hotel[][]; matching: Hotel[]} {
    const pages: Hotel[][] = [[], []], matching: Hotel[] = [];
    for (let i = 0; i < 80; i++) {
        const page = i < 40 ? 0 : 1, j = i % 40, miles = page === 0 ? 0.5 + j * 0.6 : 24.5 + j * 0.3;
        const courtyard = page === 0 ? j % 4 === 0 && j <= 20 : [1, 5, 9, 13].includes(j);
        const hotel: Hotel = {name: `${courtyard ? 'Courtyard' : 'JW Marriott'} Miami ${i + 1}`, code: `MIA${String(i + 1).padStart(3, '0')}`, amount: 150 + i, miles: Math.round(miles * 10) / 10, brand: courtyard ? 'Courtyard' : 'JW'};
        pages[page]!.push(hotel);
        if (courtyard) matching.push(hotel);
    }
    return {pages, matching};
}
const roomsHref = (code: string) => `https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=${code}`;
export function budgetSite(hotels = catalog()): Router {
    const byCode = new Map(hotels.pages.flat().map(hotel => [hotel.code, hotel]));
    return (href) => {
        const url = new URL(href);
        if (href.startsWith(directHref)) {
            const page = url.searchParams.get('page') === '2' ? 2 : 1;
            return {html: resultsPage(hotels.pages[page - 1]!, {page, perPage: 40, total: 120}), setup: paginate};
        }
        const code = url.searchParams.get('propertyCode') ?? '', hotel = byCode.get(code);
        if (url.pathname === '/search/availabilityCalendar.mi' && hotel) return {redirect: roomsHref(code)};
        if (url.pathname === '/reservation/rateListMenu.mi' && hotel) {
            const cash = [cashRoom, ...others], reward = [rewardRoom, ...others];
            if (url.searchParams.get('useRewardsPoints') === 'true')
                return {html: nestedPage(hotel.name, reward, {form: true, points: true, taxes: true}), setup: (page: Page) => expandable(page, reward)};
            return {html: nestedPage(hotel.name, cash), setup: (page: Page, site) => { expandable(page, cash); pointsForm(page, site, roomsHref(code) + '&useRewardsPoints=true'); }};
        }
        return {html: '<main></main>'};
    };
}
/** Delayed readiness: each new document is first reported loading without a document, then
 * connector-proven interactive, and Chrome complete only later (or never: a subframe). */
export function delayedReadiness(site: FakeMarriottSite, o: {loading?: number; interactive?: number} = {}): void {
    const polls = new WeakMap<Page, number>(), loading = o.loading ?? 2, interactive = o.interactive ?? 2;
    site.state = function (this: FakeMarriottSite, tab: FakeTab) {
        const page = tab.page!, n = polls.get(page) ?? 0;
        polls.set(page, n + 1);
        const route = observedRoute(page.win.location.href, 'marriott');
        if (n < loading) return {tab: tab.handle, document: null as never, route, ready: 'loading' as never, owned: true as const};
        return {tab: tab.handle, document: page.document, route, ready: (n < loading + interactive ? 'interactive' : 'complete') as never, owned: true as const};
    };
}
/** Commands, transferred bytes and peak retained captures, measured at the fake browser. */
export function meter(site: FakeMarriottSite) {
    const dispatch = site.dispatch.bind(site), m = {calls: 0, bytes: 0, peakCaptures: 0, methods: new Map<Method, number>()};
    site.dispatch = async (method: Method, params: unknown) => {
        if (process.env.B3F_DEBUG) console.log("CALL", Date.now() % 1000000, method, (params as any)?.authority ?? "", (params as any)?.route ?? ""); m.calls++; m.methods.set(method, (m.methods.get(method) ?? 0) + 1);
        m.bytes += JSON.stringify(params).length;
        try { const result = await dispatch(method, params); m.bytes += JSON.stringify(result ?? null).length; return result; }
        finally { m.peakCaptures = Math.max(m.peakCaptures, site.open().reduce((sum, page) => sum + page.fixture.captures.size, 0)); }
    };
    return m;
}
async function composed(t: TestContext, router: Router, ready?: Parameters<typeof delayedReadiness>[1]) {
    const f = await marriottEngineFixture(t, router), m = meter(f.site);
    delayedReadiness(f.site, ready);
    const op = await f.open();
    let result: HotelResult;
    try { result = await searchMarriottThroughConnector(op, q, {brand: 'Courtyard'}, {timing: fastTiming}); }
    finally { await op.close(); }
    return {f, m, op, result};
}


// Room candidates: the lazy traversal chooses exactly the card the full one chose.
const context = {kind: 'marriott-stay' as const, hotel: 'Courtyard Miami 1', checkIn: stay.checkIn, checkOut: stay.checkOut, adults: stay.adults};
async function roomPage(t: TestContext, html: string, setup?: (page: Page, site: FakeMarriottSite) => void, other: Router = () => ({html: '<main></main>'})) {
    const href = roomsHref('MIA001'), f = await marriottEngineFixture(t, (h, site) => h === href ? {html, ...(setup ? {setup} : {})} : other(h, site)), op = await f.open();
    t.after(() => op.close(true));
    const created = await op.call('tab.create', {route: 'marriott.rooms', href, intentId: 'a'.repeat(32)});
    return {f, op, b: new MarriottBrowser(op, {...fastTiming, expandMs: 8000}), tab: created.tab as TabHandle, document: created.document as DocumentHandle, page: f.site.open().at(-1)!};
}
const few = others.slice(0, 3);
const scoped = (f: {site: FakeMarriottSite}, selector: string) => f.site.calls.filter(call => call.method === 'document.extract' && (call.params as {root?: unknown; selectors: string[]}).root && (call.params as {selectors: string[]}).selectors.includes(selector)).length;
test('many raw candidate wrappers around one rate button: the first card is chosen and only its candidates are read', async t => {
    const rooms = [cashRoom, ...few];
    const {f, b, document, page} = await roomPage(t, nestedPage(context.hotel, rooms), page => expandable(page, rooms));
    const step = await marriottRoomRates(b, document, context, Date.now() + 20000);
    assert.equal(step.reason, 'rates-unparsed');
    assert.equal(step.room!.name, cashRoom.name);
    // The original first View Rates button was clicked, once.
    const buttons = [...page.win.document.querySelectorAll('[data-testid="rate-button"]')].map(button => button.textContent);
    assert.deepEqual(buttons, ['Hide Rates', ...few.map(() => 'View Rates')]);
    assert.equal(f.site.calls.filter(call => call.method === 'public.click' && (call.params as {authority: string}).authority === 'marriott.rate-expand').length, 1);
    // One root-scoped button read (the outer card) instead of one per raw wrapper (4 per room).
    assert.equal(scoped(f, 'button[data-testid="rate-button"]'), 1);
});
test('duplicate headings leave the chosen card unnamed; a private descendant never reaches its rows', async t => {
    const twin = {...cashRoom, preface: [...cashRoom.preface, 'Member number 12345678']};
    const rooms = [twin, {...others[0]!, name: cashRoom.name}];
    const {b, document} = await roomPage(t, nestedPage(context.hotel, rooms), page => expandable(page, rooms));
    const step = await marriottRoomRates(b, document, context, Date.now() + 20000);
    assert.equal(step.room!.name, null);
    assert.ok(step.room!.rows.length > 0 && !step.room!.rows.some(row => /12345678|Member number/.test(row)));
});
test('a card replaced after the click is room-replaced, never another card', async t => {
    const rooms = [cashRoom, ...others.slice(0, 2)];
    const {f, b, document} = await roomPage(t, nestedPage(context.hotel, rooms), page => {
        page.win.document.querySelector('[data-testid="rate-button"]')!.addEventListener('click', () => {
            const card = page.win.document.querySelector('.room-card')!;
            card.replaceWith(card.cloneNode(true));
        });
    });
    const step = await marriottRoomRates(b, document, context, Date.now() + 20000);
    assert.equal(step.reason, 'room-replaced');
    assert.equal(f.site.calls.filter(call => call.method === 'public.click' && (call.params as {authority: string}).authority === 'marriott.rate-expand').length, 1);
});
test('points choose the cash room card wherever it is, else the first named card', async t => {
    const pointsHref = roomsHref('MIA001') + '&useRewardsPoints=true';
    for (const [cashName, expected, match] of [[cashRoom.name, rewardRoom.name, 'cash-room'], ['Garden view', others[0]!.name, 'other-room']] as const) {
        const reward = [others[0]!, rewardRoom, others[1]!];
        const {b, tab, document} = await roomPage(t, nestedPage(context.hotel, [cashRoom, ...few]), (page, site) => pointsForm(page, site, pointsHref),
            () => ({html: nestedPage(context.hotel, reward, {form: true, points: true, taxes: true}), setup: (page: Page) => expandable(page, reward)}));
        const part = await marriottRoomPoints(b, {tab, document}, stay, context.hotel, {name: cashName, rows: null}, Date.now() + 20000);
        assert.equal(part.reason, 'points-unparsed', JSON.stringify(part));
        assert.equal(part.room!.name, expected); assert.equal(part.room!.match, match);
    }
});
