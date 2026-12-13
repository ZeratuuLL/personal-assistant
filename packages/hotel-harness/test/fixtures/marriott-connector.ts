import {AsyncLocalStorage} from 'node:async_hooks';
import type {TestContext} from 'node:test';
import {JSDOM, VirtualConsole} from 'jsdom';
import type {Handle, Method, Params} from '../../../browser-extension/src/hotel/connector/contract.js';
import {randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {observedRoute} from '../../../browser-extension/src/hotel/connector/url-policy.js';
import {buildMarriottDirectResultsUrl, type MarriottPublicQuery} from '../../../browser-extension/src/hotel/providers/marriott/query.js';
import {attachPrimitiveFixture} from '../../../browser-extension/test/fixtures/hotel-primitives.js';
import {ConnectorError} from '../../src/connector/client.js';
import type {LocalOperationOptions, OperationClient} from '../../src/connector/operation.js';
import {marriottAccountMethods, marriottSearchMethods, type MarriottTiming} from '../../src/providers/marriott/connector-browser.js';
import {localFixture} from './connector-operation.js';

/** A fake owned-tab browser for engine runs. Every document is a real JSDOM page
 * driven through the bundled `HotelPrimitives` (`attachPrimitiveFixture`), so
 * extraction, predicates, actions and captures are the connector's own. Only
 * tab lifecycle (create/state/wait/close, navigation loading) is simulated. */
type Fixture = ReturnType<typeof attachPrimitiveFixture>;
/** `document` is null (despite the type) on an unregistered page, which the connector never pins. */
export interface Page {fixture: Fixture; href: string; document: Handle & {kind: 'document'}; win: Fixture['win']; tab: FakeTab}
/** `loading`: a navigation in progress with no document yet (its departed document's reads refused). */
export interface FakeTab {handle: Handle & {kind: 'tab'}; page: Page | null; history: string[]; closed: boolean; loading?: {reads: number}}
export interface SitePage {html: string; setup?: (page: Page, site: FakeMarriottSite) => void}
export type Router = (href: string, site: FakeMarriottSite) => SitePage | {redirect: string};
export interface Json {status: number; body: unknown}
/** The budget the connector client gave the current call: its reference deadline and its own timeout. */
export interface CallBudget {deadline: number; timeoutMs?: number}
/** Carries the current call's budget through every dispatch, including tests' wrapped dispatches. */
const callBudget = new AsyncLocalStorage<CallBudget>();
/** One primitive command, as the connector runs it, under the current call's own budget (its reference
 * deadline and its own timeout); outside a client call, the page fixture's own creation budget. */
export function primitiveCall(fx: Fixture, method: Method, params: unknown, extra: Partial<Fixture['context']> = {}): Promise<any> {
    const budget = callBudget.getStore(), context = {...fx.context, ...extra, ...(budget ? {deadline: budget.deadline} : {})};
    return fx.primitive.execute({...fx.command(method as never, params as never, budget?.timeoutMs), deadline: context.deadline}, context) as Promise<any>;
}

export class FakeMarriottSite {
    readonly tabs = new Map<string, FakeTab>();
    readonly calls: {method: Method; params: unknown}[] = [];
    readonly fetches: string[] = [];
    session: () => Json = () => ({status: 200, body: signedIn(consumer)});
    identity: () => Json = () => ({status: 200, body: userDetails(member)});
    onHuman?: () => void;
    /** Simulated connector latency: may wait, then refuse with `timeout` past the call's timeout (contract default 2.5 s). */
    latency?: (method: Method, timeoutMs: number | undefined) => Promise<void>;
    private pages: Page[] = [];
    constructor(readonly router: Router) {}
    async load(tab: FakeTab, href: string): Promise<void> {
        for (let hops = 0; hops < 4; hops++) {
            const target = this.router(href, this);
            if ('redirect' in target) { href = target.redirect; continue; }
            // Silent console: the connector's own navigation dispatch calls
            // location.assign, which JSDOM reports as not implemented.
            const dom = new JSDOM(target.html, {url: href, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new VirtualConsole()});
            Object.defineProperty(dom.window.document, 'readyState', {configurable: true, get: () => 'complete'});
            const fixture = attachPrimitiveFixture(dom, {provider: 'marriott', preserveLayout: false,
                navigate: async (_owner, _tab, next, dispatch) => { await dispatch(5); await this.load(tab, next.href); }});
            Object.defineProperty(fixture.win, 'fetch', {configurable: true, value: async (raw: string) => {
                const path = new URL(raw, href).pathname; this.fetches.push(path);
                const reply = path === '/mi/phoenix-gateway/session' ? this.session() : path === '/mi/phoenix-account-auth/v2/userDetails' ? this.identity() : {status: 404, body: {}};
                return new Response(JSON.stringify(reply.body), {status: reply.status, headers: {'content-type': 'application/json'}});
            }});
            // As the connector pins: an unregistered page (e.g. the account landing) has no document.
            const document = (observedRoute(href, 'marriott') ? await fixture.pin() : null) as Page['document'];
            const page: Page = {fixture, href, document, win: fixture.win, tab};
            tab.page = page; tab.history.push(href); this.pages.push(page);
            target.setup?.(page, this);
            return;
        }
        throw new Error('redirect loop');
    }
    /** A site-driven navigation of the owned tab (link, form or script). `loadingMs`: as live 2026-10-21
     * after Marriott's points Update, the tab first shows ready=loading with no document for that long,
     * and reads of the departed document are refused (document-changed, then internal-error). */
    navigate(tab: FakeTab, href: string, delayMs = 5, loadingMs = 0): void {
        setTimeout(() => {
            if (!loadingMs) { void this.load(tab, href); return; }
            tab.loading = {reads: 0};
            setTimeout(() => { tab.loading = undefined; void this.load(tab, href); }, loadingMs);
        }, delayMs);
    }
    state(tab: FakeTab, observeUnregistered = false) {
        const page = tab.page!, route = observedRoute(page.win.location.href, 'marriott');
        // 4c: only an opted-in observation of an unregistered provider page carries the disposition.
        const unregistered = observeUnregistered && !page.document && route === null && new URL(page.win.location.href).origin === 'https://www.marriott.com';
        return {tab: tab.handle, document: page.document, route, href: page.win.location.href, ready: 'complete' as const, owned: true as const, ...unregistered ? {pageDisposition: 'unregistered' as const} : {}};
    }
    async dispatch(method: Method, params: any): Promise<unknown> {
        this.calls.push({method, params: structuredClone(params)});
        if (method === 'tab.create') {
            const tab: FakeTab = {handle: {kind: 'tab', id: randomHex()}, page: null, history: [], closed: false};
            this.tabs.set(tab.handle.id, tab);
            await this.load(tab, params.href);
            return this.state(tab);
        }
        if (method === 'tab.state' || method === 'tab.wait') {
            // A removed tab answers as the lifecycle does: a stale handle.
            const tab = this.tabs.get(params.tab.id);
            if (!tab || tab.closed) throw Object.assign(new Error('stale tab'), {code: 'stale-handle'});
            if (tab.loading) return {tab: tab.handle, ready: 'loading', owned: true};
            return this.state(tab, params.observeUnregistered === true);
        }
        if (method === 'tab.navigate') {
            // The lifecycle's tabs.update: the owned tab loads the registered URL as a new document.
            const tab = this.tabs.get(params.tab.id);
            if (!tab || tab.closed) throw Object.assign(new Error('stale tab'), {code: 'stale-handle'});
            await this.load(tab, params.href);
            return this.state(tab);
        }
        if (method === 'tab.close') { const tab = this.tabs.get(params.tab.id)!; tab.closed = true; return {confirmed: true}; }
        if (method === 'human.wait') {
            // As the lifecycle presents: only a tab still showing the sign-in page.
            const tab = this.tabs.get(params.tab.id);
            if (!tab || tab.closed) throw Object.assign(new Error('stale tab'), {code: 'stale-handle'});
            if (new URL(tab.page!.win.location.href).pathname !== '/sign-in.mi') throw Object.assign(new Error('departed'), {code: 'unauthorized-action'});
            this.onHuman?.(); return {ended: 'completed'};
        }
        if (method === 'private.release') {
            // As the runtime does: the primitives holding the result release it with its stored policy.
            for (const page of this.pages) {
                const fx = page.fixture;
                try { return await primitiveCall(fx, 'private.release', params, {releaseCaptures: (ids: readonly string[]) => { for (const id of ids) fx.captures.delete(id); }}); }
                catch (error) { if ((error as {code?: string}).code !== 'ownership-mismatch') throw error; }
            }
            throw Object.assign(new Error('unknown result'), {code: 'stale-handle'});
        }
        if ((method === 'network.read' || method === 'network.stop') && params.observer) {
            // As the runtime does: the primitives holding the observer answer for it.
            for (const page of this.pages) {
                try { return await primitiveCall(page.fixture, method, params); }
                catch (error) { if ((error as {code?: string}).code !== 'ownership-mismatch' && (error as {code?: string}).code !== 'stale-handle') throw error; }
            }
            throw Object.assign(new Error('unknown observer'), {code: 'stale-handle'});
        }
        const page = this.pages.find(value => value.document && value.document.id === params.document?.id);
        if (!page) throw Object.assign(new Error('unknown document'), {code: 'stale-handle'});
        // As the connector's exact-document check: a document its tab has left is refused.
        if (page.tab.page !== page) throw Object.assign(new Error('departed document'), {code: 'document-changed'});
        if (page.tab.loading) throw Object.assign(new Error('departing document'), {code: page.tab.loading.reads++ ? 'internal-error' : 'document-changed'});
        return primitiveCall(page.fixture, method, params.tab ? {...params, tab: page.fixture.tab} : params);
    }
    open(): Page[] { return this.pages; }
    closeAll(): void { for (const page of this.pages) page.fixture.close(); }
}
export const consumer = 'C-100';
/** The decimal member number userDetails carries: the bound Marriott account identity. */
export const member = '123456789';
export const userDetails = (member: string) => ({status: 'SUCCESS', memberNumber: member});
export const signedIn = (consumer: string) => ({authenticated: true, data: {consumerID: consumer, AriesCommon: {memState: 'authenticated'}}, cacheData: {data: {consumerID: consumer, AriesCommon: {memState: 'authenticated'}}}});
export const fastTiming: MarriottTiming = {pollMs: 5, settleMs: 2000, accountGapMs: 5, hintPollMs: 20, shortShellMs: 120, ordinaryShellMs: 400, navigationMs: 2000, cashBudgetMs: 60000};

/** A local operation (real LocalHotelOperation, real state files) whose client
 * dispatches to the fake browser; errors keep the connector's fixed codes. */
export async function marriottEngineFixture(t: TestContext, router: Router) {
    const local = await localFixture(t, 'marriott');
    const site = new FakeMarriottSite(router);
    t.after(() => site.closeAll());
    const connect: NonNullable<LocalOperationOptions['connect']> = async connectOptions => {
        let deadline = 0;
        const client: OperationClient = {
            async open(params) { deadline = Date.now() + params.durationMs!; return {owner: {clientId: connectOptions.hello.clientId, operationId: randomHex(), epoch: local.epoch}, resumeProof: 'f'.repeat(64), deadline}; },
            async call(reference, method, params, options) {
                // The connector receives this call's own reference deadline and timeout; so do the primitives.
                const budget: CallBudget = {deadline: reference.deadline, ...(options?.timeoutMs === undefined ? {} : {timeoutMs: options.timeoutMs})};
                try { await site.latency?.(method, options?.timeoutMs); return await callBudget.run(budget, () => site.dispatch(method, params)) as never; }
                catch (error) { throw error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? new ConnectorError(error.code as never, (error as {diagnostic?: unknown}).diagnostic) : error; }
            },
            async cancel() { return {cancelled: true, effects: 'unknown', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        };
        return client;
    };
    const open = (purpose: LocalOperationOptions['purpose'] = 'search') =>
        local.open({connect, purpose, requiredMethods: [...new Set([...marriottSearchMethods, ...marriottAccountMethods])]});
    return {...local, site, open, siteConnect: connect};
}

// Source-shaped Marriott pages (the observed public shapes of results-page.ts,
// room-rates-page.ts and the registry's native destination recipe).
export const query: MarriottPublicQuery = {destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', adults: 2};
export const directHref = buildMarriottDirectResultsUrl(query)!;
export interface Hotel {name: string; code: string; amount: number | null; miles: number | null}
export const header = (q = query) => `<label for="destination-search-:R1laj6:-input">Destination</label><input id="destination-search-:R1laj6:-input" name="input-text-Destination" role="textbox" autocomplete="off" type="text" value="${q.destination}"><input id=":R16laj6:" name="input-text-Dates" role="textbox" readonly type="text" value="Nov 23 - 26"><input id=":R4maj6:" name="input-text-Rooms &amp; Guests" role="textbox" readonly type="text" value="1 Room, ${q.adults} Guest${q.adults === 1 ? '' : 's'}">`;
/** One result card in the live layout of 2026-10-19 (Tampa page-view samples): a cardContainer with
 * the name button (class title-container, aria-label = name), the "| N mi from destination" text, a
 * cash link and a View Rates link to availabilityCalendar.mi?propertyCode=…. The outer `.property-card`
 * keeps the connector's own pagination/scroll authority satisfiable in these fixtures. */
export function card(hotel: Hotel, extra = ''): string {
    const href = (view: boolean) => `/search/availabilityCalendar.mi?propertyCode=${hotel.code}&amp;isSearch=true${view ? '&amp;currency=' : ''}&amp;showFullPrice=false`;
    const cash = hotel.amount === null ? '' : `<div><div><a data-testid="propertycard-testid-cash" class="analytics-click custom_click_track" href="${href(false)}">${hotel.amount}USD / Night</a></div></div>`;
    const distance = hotel.miles === null ? '' : `<span class="distance-value"> | ${hotel.miles} mi from destination</span>`;
    return `<div class="property-card"><div data-testid="cardContainer-testid" class="px-0 property-card-container container"><div><button class="t-subtitle-xl card-title-xl-to-m title-container hqv-modal-opener" aria-label="${hotel.name}">${hotel.name}</button></div><a data-testid="reviews" href="/en-US/hotels/${hotel.code.toLowerCase()}/reviews/">4.1 (1,012 reviews)</a>${distance}<span> A hotel. </span>${cash}<a aria-label="View Rates" class="view-rates-button-container" href="${href(true)}">View Rates</a>${extra}</div></div>`;
}
export function resultsPage(hotels: Hotel[], o: {page?: number; perPage?: number; total?: number; q?: MarriottPublicQuery} = {}): string {
    const page = o.page ?? 1, perPage = o.perPage ?? hotels.length, total = o.total ?? hotels.length, from = (page - 1) * perPage + 1, to = from + hotels.length - 1;
    const nextHref = directHref + '&page=' + (page + 1);
    const next = to < total ? `<a class="shop-pagination-arrow shop-pagination-next t-font-s" aria-label="NextPage" href="${nextHref.replace(/&/g, '&amp;')}">Next</a>` : '<a class="shop-pagination-arrow shop-pagination-next t-font-s disabled" aria-label="NextPage">Next</a>';
    return `<header>${header(o.q)}</header><main><div class="results-header-container"><span>${from} - ${to} of ${total} Results</span> Sort by: <button aria-label="Sort by options: Distance dropdown" type="button">Distance</button></div><div class="shop-pagination"><a class="shop-pagination-item active t-label-s" aria-label="${page}">${page}</a>${next}</div>${hotels.map(hotel => card(hotel)).join('')}</main>`;
}
/** Wire the results page as the site does: one NextPage click loads the next page, and a card's
 * cash or View Rates link opens its availability calendar in the same tab (JSDOM does not navigate). */
export function paginate(page: Page, site: FakeMarriottSite): void {
    const next = page.win.document.querySelector('[aria-label="NextPage"][href]');
    next?.addEventListener('click', event => { event.preventDefault(); site.navigate(page.tab, (next as HTMLAnchorElement).href); });
    for (const link of page.win.document.querySelectorAll('a[href*="/search/availabilityCalendar.mi"]'))
        link.addEventListener('click', event => { event.preventDefault(); site.navigate(page.tab, (link as HTMLAnchorElement).href); });
}
const stayHeader = `<button type="button">Stay Dates <span>(3 NIGHTS)Mon, Nov 23Thu, Nov 26</span></button><button type="button" id="guests">1 Room, 2 Guests</button>`;
export interface RoomCard {name: string; preface: string[]; segments: string[][]}
const rowsHtml = (rows: string[]) => rows.map(row => row === 'Select' ? '<button type="button">Select</button>' : `<div>${row}</div>`).join('');
export function roomCard(room: RoomCard, open = false): string {
    return `<li><div class="room-card"><h3>${room.name}</h3><button type="button" class="link">Room Details</button>${rowsHtml(room.preface)}<button type="button" data-testid="rate-button">${open ? 'Hide Rates' : 'View Rates'}</button><div class="rates">${open ? room.segments.map(rowsHtml).join('') : ''}</div></div></li>`;
}
export function roomsPage(hotel: string, rooms: RoomCard[], o: {points?: boolean; form?: boolean; taxes?: boolean} = {}): string {
    const form = `<input type="checkbox" role="checkbox" name="useRewardsPoints" id="50be2980"${o.points ? ' checked' : ''}>${o.form ? '<button type="button">Update</button>' : ''}`;
    return `<main><header class="search-header">${stayHeader}<button type="button" role="link">Edit</button>${form}</header><h1>${hotel}</h1><input type="checkbox" id="Showwithtaxesandfees" data-testid="showFullPrice"${o.taxes ? ' checked' : ''}><label for="Showwithtaxesandfees">Show with taxes and fees</label><h2>Select a Room and Rate</h2><ul>${rooms.map(room => roomCard(room)).join('')}</ul></main>`;
}
/** View Rates expands its own card (site-rendered after a short delay). */
export function expandable(page: Page, rooms: RoomCard[], delayMs = 10): void {
    for (const [index, button] of [...page.win.document.querySelectorAll('[data-testid="rate-button"]')].entries())
        button.addEventListener('click', () => setTimeout(() => { button.textContent = 'Hide Rates'; button.closest('.room-card')!.querySelector('.rates')!.innerHTML = rooms[index]!.segments.map(rowsHtml).join(''); }, delayMs));
}
/** Edit opens the header form; Update loads the points-mode room page. */
export function pointsForm(page: Page, site: FakeMarriottSite, pointsHref: string): void {
    const doc = page.win.document;
    doc.querySelector('button[role="link"]')!.addEventListener('click', () => {
        doc.querySelector('header')!.insertAdjacentHTML('beforeend', '<button type="button">Update</button>');
        [...doc.querySelectorAll('header button')].find(b => b.textContent === 'Update')!.addEventListener('click', () => {
            if ((doc.querySelector('[name="useRewardsPoints"]') as HTMLInputElement).checked) site.navigate(page.tab, pointsHref);
        });
    });
}
export const homePage = (options: string[]) => `<form id="hotel-search" action="/search/findHotels.mi"><div class="search-region"><label for="destination">Destination</label><input name="input-text-Destination" id="destination" aria-controls="places" type="text"><input id=":R16laj6:" name="input-text-Dates" role="textbox" readonly type="text" value="Nov 23 - 26"><input id=":R4maj6:" name="input-text-Rooms &amp; Guests" role="textbox" readonly type="text" value="1 Room, 2 Guests"><ul id="places" role="listbox" hidden></ul><button type="button">Find Hotels</button></div></form><template id="options">${options.map((label, i) => `<li role="option" id="o${i}">${label}</li>`).join('')}</template>`;
/** Typing shows the suggestions; a suggestion writes the destination; Find Hotels
 * navigates to the site's own results URL. */
export function destinationForm(page: Page, site: FakeMarriottSite, resultsHref: (label: string) => string): void {
    const doc = page.win.document, input = doc.querySelector('input[name="input-text-Destination"]') as HTMLInputElement, list = doc.querySelector('#places')!;
    input.addEventListener('input', () => setTimeout(() => {
        list.innerHTML = (doc.querySelector('#options') as HTMLTemplateElement).innerHTML; list.removeAttribute('hidden');
        for (const option of list.querySelectorAll('li')) option.addEventListener('click', () => { input.value = option.textContent!; list.remove(); });
    }, 5));
    [...doc.querySelectorAll('button')].find(b => b.textContent === 'Find Hotels')!.addEventListener('click', () => site.navigate(page.tab, resultsHref(input.value)));
}
