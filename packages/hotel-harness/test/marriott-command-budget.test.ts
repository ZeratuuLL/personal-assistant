import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bounds, methods, type Method} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError as WireError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {observedRoute} from '../../browser-extension/src/hotel/connector/url-policy.js';
import type {HotelQuery, HotelResult} from '../src/types.js';
import {validateHotelResult} from '../src/search.js';
import {marriottHotelCommandReserve, readMarriottConnectorPrices, searchMarriottThroughConnector} from '../src/providers/marriott/connector-search.js';
import {MarriottBrowser, MarriottBudgetStop, marriottCommandBudget, marriottCompletionRecords, marriottDetailEstimateMs, marriottDetailTabs, marriottHotelGapMs, marriottPageGapMs, marriottTiming, type DocumentHandle, type TabHandle} from '../src/providers/marriott/connector-browser.js';
import {bounds as contractBounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {HotelError} from '../src/errors.js';
import {marriottRoomRates} from '../src/providers/marriott/connector-rooms.js';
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

/** 120 Distance-ordered results, 40 per page: page 1 is entirely within 30 mi, so the catalog
 * reads page 2, where the distance boundary is crossed. The ten Courtyard properties are the
 * nearest ones, on page 1. */
export function catalog(): {pages: Hotel[][]; matching: Hotel[]} {
    const pages: Hotel[][] = [[], []], matching: Hotel[] = [];
    for (let i = 0; i < 80; i++) {
        const page = i < 40 ? 0 : 1, j = i % 40, miles = page === 0 ? 0.5 + j * 0.6 : 24.5 + j * 0.3;
        const courtyard = page === 0 && j % 4 === 0;
        const hotel: Hotel = {name: `${courtyard ? 'Courtyard' : 'JW Marriott'} Miami ${i + 1}`, code: `MIA${String(i + 1).padStart(3, '0')}`, amount: 150 + i, miles: Math.round(miles * 10) / 10, brand: courtyard ? 'Courtyard' : 'JW'};
        pages[page]!.push(hotel);
        if (courtyard) matching.push(hotel);
    }
    return {pages, matching};
}
const roomsHref = (code: string) => `https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=${code}&fromDate=11/23/2026&toDate=11/26/2026&roomCount=1&numAdultsPerRoom=2`;
export function budgetSite(hotels = catalog(), o: {perPage?: number; total?: number; rooms?: RoomCard[]} = {}): Router {
    const byCode = new Map(hotels.pages.flat().map(hotel => [hotel.code, hotel]));
    return (href) => {
        const url = new URL(href);
        if (href.startsWith(directHref)) {
            const page = url.searchParams.get('page') === '2' ? 2 : 1;
            return {html: resultsPage(hotels.pages[page - 1]!, {page, perPage: o.perPage ?? 40, total: o.total ?? 120}), setup: paginate};
        }
        const code = url.searchParams.get('propertyCode') ?? '', hotel = byCode.get(code);
        if (url.pathname === '/search/availabilityCalendar.mi' && hotel) return {redirect: roomsHref(code)};
        if (url.pathname === '/reservation/rateListMenu.mi' && hotel) {
            const cash = [cashRoom, ...o.rooms ?? others], reward = [rewardRoom, ...o.rooms ?? others];
            if (url.searchParams.get('useRewardsPoints') === 'true')
                return {html: nestedPage(hotel.name, reward, {form: true, points: true, taxes: true}), setup: (page: Page) => expandable(page, reward)};
            return {html: nestedPage(hotel.name, cash), setup: (page: Page, site) => { expandable(page, cash); pointsForm(page, site, roomsHref(code) + '&useRewardsPoints=true'); }};
        }
        return {html: '<main></main>'};
    };
}
/** These pages carry no stylesheet, and the primitives read only `display` and `visibility`
 * from computed style: answer those as the user-agent sheet would, without JSDOM's full
 * cascade (which dominates a 40-card page's per-read cost). A composed run outlasts the
 * fixture's one-minute primitive context, so each page's context lives as long as the run's
 * operation, and a JSDOM read of a 40-card page on a loaded root gate may need the method's
 * maximum timeout rather than its 2.5 s default. Everything else is unchanged. */
const unstyled = /^(?:SCRIPT|STYLE|TEMPLATE|HEAD|META|LINK|TITLE|NOSCRIPT)$/;
export function testPages(router: Router): Router {
    return (href, site) => {
        const target = router(href, site);
        if ('redirect' in target) return target;
        return {html: target.html, setup: (page, s) => {
            page.fixture.context.deadline = Date.now() + 1800000;
            ledgers.get(s)?.page(page);
            const execute = page.fixture.execute;
            page.fixture.execute = ((method: Method, params: never) => execute(method, params, methods[method].maxTimeoutMs)) as typeof execute;
            Object.defineProperty(page.win, 'getComputedStyle', {configurable: true, value: (el: HTMLElement) => ({display: el.hasAttribute('hidden') || unstyled.test(el.tagName) ? 'none' : el.style?.display || 'block', visibility: el.style?.visibility || 'visible'})});
            target.setup?.(page, s);
        }};
    };
}
/** Production admits at most `bounds.handlesPerOperation` handles per operation, across every
 * tab and document (transport/session.ts bindHandle), and only operation settlement or an explicit
 * private.release retires one. The fixture builds fresh primitives per page, so this ledger
 * restores the operation-wide admission: tab and document handles, every primitive binding, and
 * private results removed when released. `peak` and `by` (method/authority) are measurements. */
const ledgers = new WeakMap<FakeMarriottSite, ReturnType<typeof handleLedger>>();
export function handleLedger(site: FakeMarriottSite) {
    const live = new Map<string, string>(), l = {peak: 0, refused: 0, by: new Map<string, number>(), live, page: (_page: Page) => {}};
    let label = 'other';
    const admit = (id: string, as: string) => {
        if (live.has(id)) return;
        if (live.size >= bounds.handlesPerOperation) { l.refused++; throw new WireError('buffer-exhausted'); }
        live.set(id, as); l.peak = Math.max(l.peak, live.size); l.by.set(as, (l.by.get(as) ?? 0) + 1);
    };
    l.page = page => {
        if (page.document) admit(page.document.id, 'document');
        const context = page.fixture.context, bind = context.bindHandle.bind(context);
        context.bindHandle = binding => { admit(binding.handle.id, binding.handle.kind === 'node' ? label : binding.handle.kind); bind(binding); };
    };
    const dispatch = site.dispatch.bind(site);
    site.dispatch = async (method: Method, params: any) => {
        label = `${method}:${params?.authority ?? params?.source ?? ''}`;
        const result: any = await dispatch(method, params);
        if (method === 'tab.create') admit(result.tab.id, 'tab');
        if (method === 'private.release') live.delete(params.result.id);
        return result;
    };
    ledgers.set(site, l);
    return l;
}
/** Delayed readiness: each new document is first reported loading without a document, then
 * connector-proven interactive, and Chrome complete only later (or never: a subframe). */
export function delayedReadiness(site: FakeMarriottSite, o: {loading?: number; interactive?: number} = {}): void {
    const polls = new WeakMap<Page, number>(), loading = o.loading ?? 2, interactive = o.interactive ?? 2;
    site.state = function (this: FakeMarriottSite, tab: FakeTab) {
        const page = tab.page!, n = polls.get(page) ?? 0;
        polls.set(page, n + 1);
        const route = observedRoute(page.win.location.href, 'marriott');
        const href = page.win.location.href;
        if (n < loading) return {tab: tab.handle, document: null as never, route, href, ready: 'loading' as never, owned: true as const};
        return {tab: tab.handle, document: page.document, route, href, ready: (n < loading + interactive ? 'interactive' : 'complete') as never, owned: true as const};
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
/** Fast polls, with windows and budgets wide enough for slow JSDOM reads of 40-card pages
 * under a loaded root gate: waits end on their conditions, not on these bounds. */
export const roomyTiming = {...fastTiming, settleMs: 15000, navigationMs: 15000, expandMs: 15000, prepareMs: 3000, cashBudgetMs: 1200000, ratesBudgetMs: 1500000, rewardBudgetMs: 1700000};
async function composed(t: TestContext, router: Router, ready?: Parameters<typeof delayedReadiness>[1], o: {brand?: string; query?: HotelQuery; detailTabs?: number; site?: (site: FakeMarriottSite) => void; op?: (op: LocalHotelOperation, site: FakeMarriottSite) => void} = {}) {
    const f = await marriottEngineFixture(t, testPages(router)), m = meter(f.site), handles = handleLedger(f.site);
    delayedReadiness(f.site, ready);
    o.site?.(f.site);
    const op = await f.open();
    o.op?.(op, f.site);
    let result: HotelResult;
    try { result = await searchMarriottThroughConnector(op, o.query ?? q, {brand: o.brand ?? 'Courtyard'}, {timing: roomyTiming, ...o.detailTabs ? {detailTabs: o.detailTabs} : {}}); }
    finally { await op.close(); }
    return {f, m, op, result, handles};
}

// About 1400 JSDOM reads of 40-card pages: about five minutes alone, but far longer on a loaded
// root gate (where the fixture's room-observation window then expires). Opt-in, like the browser
// suites: HOTEL_MARRIOTT_BUDGET_COMPOSED=1. The small composed tests below run in every gate.
test('a representative ten-hotel enrichment finishes its requested evidence under the collection ceiling', {skip: process.env.HOTEL_MARRIOTT_BUDGET_COMPOSED === '1' ? false : 'opt-in: HOTEL_MARRIOTT_BUDGET_COMPOSED=1'}, async t => {
    // 120 results (40-card pages, two read), the ten nearest Courtyard properties, twelve
    // rooms of four raw wrappers each, taxes, expansion, points and delayed readiness throughout,
    // through the ordinary session-checked search: both account proofs, cleanup, normalization.
    const {f, m, op, result, handles} = await composed(t, budgetSite());
    const records = m.calls + 1;
    console.log('B3-F composed: ' + JSON.stringify({records, counted: op.commands, peakHandles: handles.peak, bytes: m.bytes, peakCaptures: m.peakCaptures, methods: Object.fromEntries(m.methods), handlesBy: Object.fromEntries(handles.by)}));
    assert.equal(handles.refused, 0);
    assert.deepEqual(result.scan.attempts, {attempted: 10, noVerifiedPrice: 0, failed: 0, stopReason: 'completed'});
    assert.equal(result.hotels.length, 10);
    for (const hotel of result.hotels) assert.ok(hotel.offers.some(offer => offer.providerEvidence?.kind === 'reward-room-points') && hotel.offers.some(offer => offer.cash?.total !== undefined), hotel.name);
    assert.ok(result.notes.every(note => note.detail.length <= 2048));
    assert.equal(fetched(f.site), 4);
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
    assert.ok(op.commands >= records);
    assert.ok(op.commands < marriottCommandBudget.ceiling, String(op.commands));
});

// Room candidates: the lazy traversal chooses exactly the card the full one chose.
const context = {kind: 'marriott-stay' as const, hotel: 'Courtyard Miami 1', checkIn: stay.checkIn, checkOut: stay.checkOut, adults: stay.adults};
async function roomPage(t: TestContext, html: string, setup?: (page: Page, site: FakeMarriottSite) => void, other: Router = () => ({html: '<main></main>'})) {
    const href = roomsHref('MIA001'), f = await marriottEngineFixture(t, testPages((h, site) => h === href ? {html, ...(setup ? {setup} : {})} : other(h, site))), op = await f.open();
    t.after(() => op.close(true));
    const created = await op.call('tab.create', {route: 'marriott.rooms', href, intentId: 'a'.repeat(32)});
    return {f, op, b: new MarriottBrowser(op, roomyTiming), tab: created.tab as TabHandle, document: created.document as DocumentHandle, page: f.site.open().at(-1)!};
}
const few = others.slice(0, 3);
const clicks = (f: {site: FakeMarriottSite}) => f.site.calls.filter(call => call.method === 'dom.click').length;
test('many raw candidate wrappers around one rate button: the first card is chosen and clicked once', async t => {
    const rooms = [cashRoom, ...few];
    const {f, b, document, page} = await roomPage(t, nestedPage(context.hotel, rooms), page => expandable(page, rooms));
    const step = await marriottRoomRates(b, document, context.hotel, Date.now() + 20000);
    assert.equal(step.reason, 'rates-unparsed');
    assert.equal(step.room!.name, cashRoom.name);
    assert.equal(step.room!.omitted, 0);
    // The original first View Rates button was clicked, once (through dom.click on a dom.read node).
    const buttons = [...page.win.document.querySelectorAll('[data-testid="rate-button"]')].map(button => button.textContent);
    assert.deepEqual(buttons, ['Hide Rates', ...few.map(() => 'View Rates')]);
    assert.equal(clicks(f), 1);
    assert.ok(!f.site.calls.some(call => call.method === 'document.extract' || call.method === 'public.click'));
});
test('duplicate headings leave the chosen card unnamed; a private descendant never reaches its rows', async t => {
    const twin = {...cashRoom, preface: [...cashRoom.preface, 'Member number 12345678']};
    const rooms = [twin, {...others[0]!, name: cashRoom.name}];
    const {b, document} = await roomPage(t, nestedPage(context.hotel, rooms), page => expandable(page, rooms));
    const step = await marriottRoomRates(b, document, context.hotel, Date.now() + 20000);
    assert.equal(step.room!.name, null);
    assert.ok(step.room!.rows.length > 0 && !step.room!.rows.some(row => /12345678|Member number/.test(row)));
});
test('rows without the tax statement click the tax checkbox once, then read the shown totals', async t => {
    const plain = (room: RoomCard): RoomCard => ({...room, segments: room.segments.map(segment => segment.filter(row => row !== 'Taxes and all fees included'))});
    const rooms = [cashRoom, ...few], shown = {value: false};
    const {f, b, document} = await roomPage(t, nestedPage(context.hotel, rooms), page => {
        const doc = page.win.document, rates = () => doc.querySelector('.rates')!;
        doc.querySelector('[data-testid="rate-button"]')!.addEventListener('click', event => setTimeout(() => {
            (event.target as HTMLElement).textContent = 'Hide Rates';
            rates().innerHTML = (shown.value ? cashRoom : plain(cashRoom)).segments.map(segment => segment.map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join('')).join('');
        }, 10));
        doc.querySelector('#Showwithtaxesandfees')!.addEventListener('click', () => setTimeout(() => {
            shown.value = true;
            rates().innerHTML = cashRoom.segments.map(segment => segment.map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join('')).join('');
        }, 10));
    });
    const step = await marriottRoomRates(b, document, context.hotel, Date.now() + 20000);
    assert.equal(step.reason, 'rates-unparsed', JSON.stringify(step));
    assert.ok(step.room!.rows.includes('Taxes and all fees included'));
    assert.equal(clicks(f), 2);
});
// Read readiness and bounded settling: a small two-page catalog.
const small = (): ReturnType<typeof catalog> => {
    const hotel = (i: number, miles: number): Hotel => ({name: `Courtyard Miami ${i}`, code: `MIA00${i}`, amount: 150 + i, miles, brand: 'Courtyard'});
    const pages = [[hotel(1, 0.5), hotel(2, 1)], [hotel(3, 2), hotel(4, 40)]];
    return {pages, matching: pages.flat().slice(0, 3)};
};
const smallSite = (extra?: (h: string, site: FakeMarriottSite) => ReturnType<Router> | null) => { const base = budgetSite(small(), {perPage: 2, total: 6, rooms: few}); return extra ? ((h: string, site: FakeMarriottSite) => extra(h, site) ?? base(h, site)) as Router : base; };
const evidence = (result: HotelResult) => result.hotels.map(hotel => hotel.offers.map(offer => offer.providerEvidence?.kind ?? offer.productLabel));
test('results, pagination and landings are read while Chrome never reports complete', async t => {
    const {f, result} = await composed(t, smallSite(), {loading: 1, interactive: Infinity});
    assert.equal(result.scan.catalog.stopReason, 'completed'); assert.equal(result.scan.attempts.stopReason, 'completed');
    assert.equal(result.scan.attempts.attempted, 3);
    // Every property reached its cash room (room points stay unverified: no sampled points control).
    for (const offers of evidence(result)) assert.ok(offers.filter(kind => kind === 'room-rate-total').length >= 2 && !offers.includes('reward-room-points'), JSON.stringify(offers));
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});
test('a lagging page URL settles by observation only; the direct navigation is not repeated', async t => {
    // The first results document's page URL lags (another occupancy) until its first observation.
    let lagged = 0, restore: (() => void) | undefined;
    const router = smallSite((href, site) => {
        if (!href.startsWith(directHref) || href.includes('page=') || lagged++) return null;
        const page = budgetSite(small(), {perPage: 2, total: 6, rooms: few})(href, site) as {html: string; setup: (page: Page, site: FakeMarriottSite) => void};
        return {html: page.html, setup: (value, s) => { page.setup(value, s); const real = value.win.location.href; value.win.history.replaceState(null, '', real.replace('numAdultsPerRoom=2', 'numAdultsPerRoom=1')); restore = () => value.win.history.replaceState(null, '', real); }};
    });
    const {f, result} = await composed(t, router, undefined, {site: site => {
        const dispatch = site.dispatch.bind(site);
        site.dispatch = async (method: Method, params: any) => {
            try { return await dispatch(method, params); }
            finally { if (method === 'url.observe' && restore) { restore(); restore = undefined; } }
        };
    }});
    assert.equal(result.scan.attempts.attempted, 3);
    // One results tab for the catalog, one room tab per property: no repeated creation or navigation.
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.search').length, 1);
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route?: string}).route === undefined).length, 3);
    assert.ok(f.site.calls.filter(call => call.method === 'url.observe').length > 4);
});
const ratesLink = (code: string) => `https://www.marriott.com/search/availabilityCalendar.mi?propertyCode=${code}&isSearch=true&currency=&showFullPrice=false`;
test('live 2026-10-19: rateListMenu is never requested directly; each detail opens its card\'s own rates link, one at a time', async t => {
    // Live: a new tab straight on /reservation/rateListMenu.mi redirected to expiredSession.mi (the room
    // page is served only from within the search flow). Each property's detail now opens its results
    // card's own View Rates link in a new tab without a route; the site redirects it to the room page.
    let open = 0, peak = 0;
    const {f, result} = await composed(t, smallSite(), undefined, {site: site => {
        const dispatch = site.dispatch.bind(site);
        site.dispatch = async (method: Method, params: any) => {
            const value: any = await dispatch(method, params);
            if (method === 'tab.create' && params.route === undefined) peak = Math.max(peak, ++open);
            if (method === 'tab.close' && [...site.tabs.values()].find(tab => tab.handle.id === params.tab.id)?.history[0]?.includes('/reservation/rateListMenu.mi')) open--;
            return value;
        };
    }});
    assert.deepEqual([result.scan.attempts.attempted, result.scan.attempts.stopReason], [3, 'completed']);
    for (const offers of evidence(result)) assert.ok(offers.filter(kind => kind === 'room-rate-total').length >= 2, JSON.stringify(offers));
    // The results list: its two catalog pages, once each, in the one results tab.
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route: string}).route === 'marriott.search').length, 1);
    assert.equal(f.site.open().filter(page => page.href.includes('/search/findHotels.mi')).length, 2);
    // No direct room URL anywhere: every detail tab starts on the card's own absolute rates link.
    const requested = f.site.calls.filter(call => call.method === 'tab.create' || call.method === 'tab.navigate').map(call => (call.params as {href: string}).href);
    assert.ok(!requested.some(href => href.includes('/reservation/rateListMenu.mi')), requested.join());
    const rooms = f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route?: string}).route === undefined).map(call => (call.params as {href: string}).href);
    assert.deepEqual(rooms, ['MIA001', 'MIA002', 'MIA003'].map(ratesLink));
    assert.ok(!f.site.calls.some(call => call.method === 'tab.navigate' || call.method === 'url.navigate'));
    // One property detail at a time (the room page's state is session-side).
    assert.equal(peak, marriottDetailTabs);
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});
test('a detail landing on expiredSession.mi stops all detail work at once and keeps the cash results', async t => {
    const expired = 'https://www.marriott.com/reservation/expiredSession.mi';
    const router = smallSite(href => new URL(href).pathname === '/search/availabilityCalendar.mi' ? {redirect: expired}
        : href === expired ? {html: '<title>Expired Session</title><main><h1>Oops, Your Session Timed Out.</h1><a href="/">Start a New Search</a></main>'} : null);
    const {f, result} = await composed(t, router, undefined, {detailTabs: 1});
    // The first detail expired: no further detail page was opened; the catalog cash stays.
    assert.deepEqual([result.scan.attempts.attempted, result.scan.attempts.stopReason], [1, 'site-changed']);
    assert.equal(f.site.calls.filter(call => call.method === 'tab.create' && (call.params as {route?: string}).route === undefined).length, 1);
    assert.equal(result.hotels.length, 3);
    for (const hotel of result.hotels) {
        assert.ok(hotel.offers.some(offer => offer.productLabel === 'Public nightly-from cash'), 'catalog cash survives');
        assert.ok(!hotel.offers.some(offer => offer.cash?.total !== undefined));
    }
    assert.ok(!f.site.calls.some(call => (call.method === 'tab.create' || call.method === 'tab.navigate') && (call.params as {href: string}).href.includes('/reservation/rateListMenu.mi')));
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});
test('two consecutive properties failing the same way stop the detail as site-changed', async t => {
    // The room page shows another stay in its URL: every property ends header-mismatch.
    const base = smallSite();
    const router: Router = (href, site) => {
        const url = new URL(href);
        return url.pathname === '/reservation/rateListMenu.mi' && url.searchParams.get('fromDate') === '11/23/2026' ? {redirect: href.replace('fromDate=11/23/2026', 'fromDate=11/24/2026')} : base(href, site);
    };
    const {result} = await composed(t, router);
    assert.deepEqual([result.scan.attempts.attempted, result.scan.attempts.stopReason], [2, 'site-changed']);
    for (const hotel of result.hotels.slice(0, 2)) assert.match(hotel.paymentCoverage.cash.detail!, /did not show the verified hotel, dates and occupancy/);
});

test('a property whose room page fails fails alone; the search and the other properties continue', async t => {
    // The first property's room page lands on the sign-in page instead.
    const router = smallSite(href => new URL(href).pathname === '/reservation/rateListMenu.mi' && href.includes('propertyCode=MIA001&') ? {redirect: 'https://www.marriott.com/sign-in.mi'} : null);
    const {f, result} = await composed(t, router);
    assert.equal(result.scan.attempts.attempted, 3);
    assert.equal(result.scan.attempts.failed, 0);
    assert.deepEqual(evidence(result)[0], ['Public nightly-from cash']);
    assert.ok(evidence(result)[1]!.includes('room-rate-total') && evidence(result)[2]!.includes('room-rate-total'));
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});

// The collection ceiling and the completion reserve.
const counted = Object.getOwnPropertyDescriptor(LocalHotelOperation.prototype, 'commands')!.get!;
/** Moves the operation's count to the collection ceiling as the first call `at` selects is
 * submitted: that call takes the last collection record and collection stops after it, as if that
 * many records had been used. `afterStop` lists the calls submitted after it. */
function ceilingAt(at: (method: Method, params: any, site: FakeMarriottSite) => boolean) {
    const seen = {offset: 0, stopAt: 0, end: 0, afterStop: [] as Method[]};
    return {seen, op: (op: LocalHotelOperation, site: FakeMarriottSite) => {
        Object.defineProperty(op, 'commands', {configurable: true, get: () => counted.call(op) + seen.offset});
        const dispatch = site.dispatch.bind(site);
        site.dispatch = async (method: Method, params: any) => {
            if (seen.stopAt && seen.end++) seen.afterStop.push(method);
            return dispatch(method, params);
        };
        const call = op.call.bind(op);
        op.call = (async (method: Method, params: any, options?: any) => {
            if (!seen.stopAt && at(method, params, site)) { seen.offset = marriottCommandBudget.ceiling - counted.call(op); seen.stopAt = op.commands; }
            return call(method, params, options);
        }) as typeof op.call;
    }};
}
const fetched = (site: FakeMarriottSite) => site.fetches.filter(path => path.endsWith('/userDetails')).length;
test('the reserve covers the final proof and settlement on the production schedule', () => {
    assert.equal(marriottCommandBudget.ceiling + marriottCommandBudget.reserve, marriottCommandBudget.records);
    assert.equal(marriottCommandBudget.records, 2048);
    assert.ok(marriottCompletionRecords(marriottTiming) <= marriottCommandBudget.reserve, String(marriottCompletionRecords(marriottTiming)));
});
test('a ceiling reached mid-property keeps verified cash, bounds the unfinished work and still proves and settles', async t => {
    // The second property's room tab creation reaches the ceiling (one detail at a time).
    let rooms = 0;
    const c = ceilingAt((method, params) => method === 'tab.create' && params.route === undefined && ++rooms === 2);
    const {f, op, result} = await composed(t, smallSite(), undefined, {op: c.op, detailTabs: 1});
    assert.equal(result.scan.attempts.stopReason, 'result-budget');
    // Property 1 finished; property 2 is unfinished (result-budget); property 3 is unattempted.
    assert.deepEqual([result.scan.attempts.attempted, result.scan.attempts.failed], [2, 1]);
    assert.equal(result.hotels.length, 3);
    for (const hotel of result.hotels) assert.ok(hotel.offers.some(offer => offer.productLabel === 'Public nightly-from cash'), 'catalog cash survives');
    assert.ok(result.hotels[0]!.offers.some(offer => offer.cash?.total !== undefined));
    // Property 2 stopped right after its room tab was created: nothing was read on it, and its
    // explanations say the detail was not completed, never that a read response was omitted.
    assert.equal(f.site.open().filter(page => page.href.includes('/reservation/rateListMenu.mi') && !page.href.includes('useRewardsPoints')).length, 2);
    assert.ok(!result.hotels[1]!.offers.some(offer => offer.cash?.total !== undefined));
    const second = result.hotels[1]!.paymentCoverage;
    for (const detail of [second.cash.detail!, second.points.detail!]) {
        assert.match(detail, /detail was not completed because a finite result budget \(the aggregate result size or the operation's command budget\) was reached; no detail read for it is reported/);
        assert.doesNotMatch(detail, /omitted after its read/);
    }
    assert.match(result.hotels[2]!.paymentCoverage.cash.detail!, /cash detail was not attempted before the finite search budget expired/);
    // After the stop: no further collection, then the final proof (2 more userDetails) and closures.
    assert.equal(fetched(f.site), 4);
    assert.ok(c.seen.afterStop.every(method => ['tab.close', 'tab.create', 'tab.state', 'fetch.read', 'document.probe', 'private.release'].includes(method)), c.seen.afterStop.join());
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
    assert.ok(op.commands - marriottCommandBudget.ceiling <= marriottCompletionRecords(roomyTiming));
    assert.ok(op.commands <= marriottCommandBudget.records);
});
test('a real failed close after a budget stop still reports cleanup failure', async t => {
    let rooms = 0;
    const c = ceilingAt((method, params) => method === 'tab.create' && params.route === undefined && ++rooms === 2);
    let failed = false;
    await assert.rejects(composed(t, smallSite(), undefined, {op: c.op, detailTabs: 1, site: site => {
        const dispatch = site.dispatch.bind(site);
        site.dispatch = async (method: Method, params: any) => {
            if (method === 'tab.close' && c.seen.stopAt && !failed) { failed = true; throw Object.assign(new Error('close'), {code: 'cleanup-unconfirmed'}); }
            return dispatch(method, params);
        };
    }}), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.ok(failed);
});
test('a ceiling reached before verified cash is no search result and never a site change', async t => {
    // The catalog's Next click (results page 1 → 2) takes the last collection record.
    const c = ceilingAt(method => method === 'dom.click');
    await assert.rejects(composed(t, smallSite(), undefined, {op: c.op}), (error: unknown) => error instanceof MarriottBudgetStop);
    assert.ok(c.seen.afterStop.every(method => method === 'tab.close'), c.seen.afterStop.join());
});

test('ten enriched properties normalize: room summaries are split across notes within the 2048-character bound', async t => {
    const hotel = (i: number): Hotel => ({name: `Courtyard Miami Downtown Brickell Riverfront ${i}`, code: `MIA0${String(i).padStart(2, '0')}`, amount: 150 + i, miles: 0.5 + i / 10, brand: 'Courtyard'});
    const ten = Array.from({length: 10}, (_, i) => hotel(i + 1));
    const {result} = await composed(t, budgetSite({pages: [ten], matching: ten}, {perPage: 10, total: 10, rooms: few}), undefined, {query: {...q, payments: ['cash']}});
    validateHotelResult(result, {...q, payments: ['cash']});
    assert.equal(result.scan.attempts.attempted, 10);
    const rooms = result.notes.filter(note => note.code === 'marriott-room-rates');
    assert.ok(rooms.length >= 2 && rooms.every(note => note.detail.length <= 2048));
    // Every property's summary appears whole, once, in property order.
    const summaries = rooms.flatMap(note => note.detail.split('; Courtyard').map((part, i) => i ? 'Courtyard' + part : part));
    assert.deepEqual(summaries.map(part => part.split(':')[0]), ten.map(value => value.name));
});
test('a ceiling reached before verified cash with an unconfirmed close reports cleanup failure', async t => {
    // The catalog's Next click (results page 1 → 2) takes the last collection record.
    const c = ceilingAt(method => method === 'dom.click');
    let failed = false;
    await assert.rejects(composed(t, smallSite(), undefined, {op: c.op, site: site => {
        const dispatch = site.dispatch.bind(site);
        site.dispatch = async (method: Method, params: any) => {
            if (method === 'tab.close' && c.seen.stopAt && !failed) { failed = true; throw Object.assign(new Error('close'), {code: 'cleanup-unconfirmed'}); }
            return dispatch(method, params);
        };
    }}), (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_CLEANUP_FAILED');
    assert.ok(failed);
});

// Pacing and operation rotation (live 2026-10-20: Marriott's edge "Access Denied" after about 24 page loads).
const cashOnly: HotelQuery = {...q, payments: ['cash']};
/** Dispatch times of the given methods (the fake browser's own clock). */
function stamps(site: FakeMarriottSite) {
    const at: {method: Method; route?: string; time: number}[] = [];
    const dispatch = site.dispatch.bind(site);
    site.dispatch = async (method: Method, params: any) => { at.push({method, route: params?.route, time: Date.now()}); return dispatch(method, params); };
    return at;
}
test('production pacing fits all 20 in-range hotels in the detail budgets and the 30 min command', () => {
    assert.deepEqual([marriottPageGapMs, marriottHotelGapMs, marriottTiming.pageGapMs, marriottTiming.hotelGapMs], [4000, 8000, 4000, 8000]);
    const twenty = marriottDetailEstimateMs(20, true);
    assert.ok(twenty < marriottTiming.ratesBudgetMs && marriottTiming.ratesBudgetMs < marriottTiming.rewardBudgetMs, String(twenty));
    assert.ok(marriottTiming.rewardBudgetMs + marriottTiming.cashBudgetMs <= contractBounds.operationDefaultMs, 'detail, results and proofs within the command deadline');
    assert.equal(marriottDetailEstimateMs(20, true, fastTiming), 0, 'unpaced timings estimate nothing');
});
test('paced search: every page load keeps the page gap, hotels the hotel gap, reads are not paced, and the duration is announced', async t => {
    const paced = {...roomyTiming, pageGapMs: 150, hotelGapMs: 400};
    const loads: number[] = [], load = MarriottBrowser.prototype.load;
    MarriottBrowser.prototype.load = async function (this: MarriottBrowser) { await load.call(this); loads.push(Date.now()); };
    t.after(() => { MarriottBrowser.prototype.load = load; });
    const f = await marriottEngineFixture(t, testPages(smallSite())), at = stamps(f.site), op = await f.open(), lines: string[] = [];
    let evidence;
    try { evidence = await readMarriottConnectorPrices(op, cashOnly, {brand: 'Courtyard'}, {timing: paced, notice: line => lines.push(line)}); }
    finally { await op.close(); }
    assert.equal(evidence.hotels.length, 3);
    for (const hotel of evidence.hotels) assert.ok(hotel.offers.some(offer => offer.cash?.total !== undefined), hotel.name);
    // Every navigation and server-requesting click (tab.create, results Next, View Rates, taxes) is one paced load.
    const effects = at.filter(call => call.method === 'tab.create' || call.method === 'dom.click' || call.method === 'tab.navigate' || call.method === 'url.navigate');
    assert.equal(effects.length, loads.length);
    for (let i = 1; i < loads.length; i++) assert.ok(loads[i]! - loads[i - 1]! >= 148, `load ${i}: ${loads[i]! - loads[i - 1]!} ms`);
    // One detail tab at a time, each hotel after the hotel gap.
    const details = at.filter(call => call.method === 'tab.create' && call.route === undefined).map(call => call.time);
    assert.equal(details.length, 3);
    for (let i = 1; i < details.length; i++) assert.ok(details[i]! - details[i - 1]! >= 400, `hotel ${i}: ${details[i]! - details[i - 1]!} ms`);
    // Reads run at their own polling pace, well inside one page gap.
    const reads = at.filter(call => call.method === 'dom.read').map(call => call.time);
    assert.ok(reads.some((time, i) => i > 0 && time - reads[i - 1]! < 100));
    assert.deepEqual(lines, ["Marriott detail is paced to avoid Marriott's bot block; about 1 min for 3 hotel(s)."]);
});
test('near the command ceiling the remaining hotels continue in a new connector operation', async t => {
    const f = await marriottEngineFixture(t, testPages(smallSite())), at = stamps(f.site);
    const first = await f.open(), ops = [first];
    let near = false;
    // After the first hotel's detail the first operation's count stands just inside the hotel reserve.
    Object.defineProperty(first, 'commands', {configurable: true, get: () => counted.call(first) + (near ? marriottCommandBudget.ceiling - marriottHotelCommandReserve - counted.call(first) : 0)});
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method: Method, params: any) => {
        const value = await dispatch(method, params);
        if (method === 'tab.close' && [...f.site.tabs.values()].find(tab => tab.handle.id === params.tab.id)?.history.some(href => href.includes('/reservation/rateListMenu.mi'))) near = true;
        return value;
    };
    let closedBeforeOpen = false;
    const reopen = async () => { const previous = ops.at(-1)!; await previous.close(); closedBeforeOpen = [...f.site.tabs.values()].every(tab => tab.closed); const next = await f.open(); ops.push(next); return next; };
    let evidence;
    try { evidence = await readMarriottConnectorPrices(first, cashOnly, {brand: 'Courtyard'}, {timing: roomyTiming, rotation: {reopen}}); }
    finally { await ops.at(-1)!.close(); }
    // One rotation: hotel 1 in the first operation, hotels 2 and 3 in the second, all with room totals.
    assert.equal(ops.length, 2);
    assert.ok(closedBeforeOpen, 'the results tab was closed before the operation ended');
    assert.equal(evidence.scan!.attempts.attempted, 3);
    assert.equal(evidence.scan!.attempts.stopReason, 'completed');
    for (const hotel of evidence.hotels) assert.ok(hotel.offers.some(offer => offer.cash?.total !== undefined), hotel.name);
    // The remaining card links open in new tabs; the results list is not reloaded.
    assert.equal(at.filter(call => call.method === 'tab.create' && call.route === 'marriott.search').length, 1);
    assert.equal(at.filter(call => call.method === 'tab.create' && call.route === undefined).length, 3);
    assert.ok([...f.site.tabs.values()].every(tab => tab.closed));
});
