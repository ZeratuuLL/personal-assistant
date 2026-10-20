import assert from 'node:assert/strict';
import fs from 'node:fs';
import {primitiveFixture} from '../../../browser-extension/test/fixtures/hotel-primitives.js';
import {bounds, methods, type Command, type Handle, type Method, type OperationOwner, type Params, type Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {IhgAccountOperation} from '../../src/providers/ihg/connector-account.js';
import type {RetainedReference} from '../../src/connector/operation.js';

// Source-shaped IHG pages and provider responses over the real HotelPrimitives (JSDOM
// documents, serialized injections, projection and policy). No browser, network,
// credential or device state is touched. tab.* and human.wait are
// modelled here; R-compose implements them in the real worker.
export const uid = 'SYNTHETIC_UID_0001', salt = 'a'.repeat(64);
export const owner = {clientId: '1'.repeat(32), operationId: '2'.repeat(32), epoch: '3'.repeat(32)} satisfies OperationOwner;
export const keyCanary = 'KEY_CANARY_DO_NOT_EXPORT_7a6d16f9';
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
export const resolvedLabel = 'Miami, Florida, United States';
const observed = JSON.parse(fs.readFileSync(new URL('./ihg-points-cash-reward.json', import.meta.url), 'utf8'));
export const rewardSource = observed;

const month = (date: string) => String(Number(date.slice(5, 7)) - 1).padStart(2, '0') + date.slice(0, 4);
export function resultsHref(destination = resolvedLabel, stay = {checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2}) {
    const url = new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search');
    for (const [k, v] of Object.entries({qDest: destination, qCiD: String(Number(stay.checkIn.slice(8))), qCoD: String(Number(stay.checkOut.slice(8))), qCiMy: month(stay.checkIn), qCoMy: month(stay.checkOut), qAdlt: String(stay.adults), qRms: '1', qChld: '0', qRtP: '6CBARC'})) url.searchParams.set(k, v);
    return url.href;
}

export interface CatalogHotel {code: string; name?: string; brand?: string; km?: number; miles?: number; street?: string}
export function catalogPayload(hotels: CatalogHotel[]): any {
    return {data: {getHotels: {hotelInfo: hotels.map(h => ({hotelCode: h.code, address: {street1: h.street ?? '1 Test Street', city: 'Miami', state: {code: 'FL'}, zip: '33101', country: {name: 'United States'}}, distanceFrom: {...h.km !== undefined ? {kilometers: h.km} : {}, ...h.miles !== undefined ? {miles: h.miles} : {}}, brandInfo: {SPBrandName: h.brand ?? 'Holiday Inn'}, profile: {name: h.name ?? `Holiday Inn Miami ${h.code}`}, mediaPrivate: {secret: keyCanary}}))}}};
}
export interface OfferShape {stay?: {checkIn: string; checkOut: string; adults: number}; code: string; rewards?: boolean; cash?: boolean; extra?: (hotel: any) => void}
/** The availability response for one hotel: a cash offer, optionally the observed Reward Night offer. */
export function offersPayload({stay = {checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2}, code, rewards = false, cash = true, extra}: OfferShape): any {
    const use = {inventoryTypeCode: 'KING', isMainProduct: true, quantity: 1, period: {start: stay.checkIn, end: stay.checkOut}, guestCounts: [{guestType: 'ADULT', count: stay.adults}], rates: {pricingFrequency: 'PER_NIGHT', pricingMethod: 'PER_PRODUCT'}};
    const offers: any[] = [];
    if (cash) offers.push({ratePlanCode: 'FLEX', availableStatus: 'AVAILABLE', productUses: [use], policies: {isRefundable: true, cancellationNoShow: {description: 'Cancel before arrival.', deadline: {dateTime: stay.checkIn.replace(/\d\d$/, d => String(Number(d) - 1).padStart(2, '0')) + 'T18:00:00'}}},
        totalRate: {average: {baseAmount: '100', basePlusExcludedFeesAmount: '110', amountAfterTax: '120'}, amountAfterTax: '240', feeTaxSubTotals: [{otaCodeType: 'FEE', isIncludedInRate: false, amount: '20', feeTaxGroups: [{amount: '20', feeTaxDefIds: [3]}]}, {otaCodeType: 'TAX', isIncludedInRate: false, amount: '20', feeTaxGroups: [{amount: '20', feeTaxDefIds: []}]}], private: keyCanary}});
    if (rewards) offers.push({ratePlanCode: 'IVANI', availableStatus: 'AVAILABLE', productUses: [use], policies: {isRefundable: observed.isRefundable, cancellationNoShow: {description: observed.cancellation.description, deadline: {dateTime: observed.cancellation.deadline.dateTime}}}, rewardNights: structuredClone(observed.rewardNights)});
    const hotel: any = {hotelMnemonic: code, propertyCurrency: 'USD', productDefinitions: [{inventoryTypeCode: 'KING', inventoryTypeName: '1 King Standard', description: 'Room only', productCode: 'SR', isAvailable: true, isDisplayable: true}],
        ratePlanDefinitions: [{code: 'FLEX', name: 'Best Flexible', isLoyaltyIdRequired: false}, ...rewards ? [{code: 'IVANI', name: 'REWARD NIGHTS', isRewardNight: true}] : []],
        rateDetails: {feeTaxDefinitions: [{id: 3, name: 'Destination fee', formattedDescription: 'USD 10 per night', chargeFrequency: 'PER_NIGHT', chargeUnit: 'PER_ROOM', computationType: 'FLAT', currency: 'USD', values: [{value: '10'}], otaCodeType: 'FEE', isPaidAtHotel: true}], offers}};
    extra?.(hotel);
    return {startDate: stay.checkIn, endDate: stay.checkOut, private: keyCanary, hotels: [hotel]};
}

export interface SentRequest {url: URL; init: RequestInit; body: any}
export interface Scenario {
    /** Enforce one ConnectorSessions-style byte budget across every fixture page. A new
     * operation (`beginOperation`) starts with no retained command bytes. */
    operationBudget?: boolean;
    /** With `operationBudget`: the bytes one `ihg.offers` read leaves retained for the rest of its
     * operation, beside the requested body allowance plus 32 KiB the connector reserves while it
     * runs. Like ConnectorSessions, every command's own bytes are refunded to a fixed record when it
     * settles; this models anything a read keeps beyond that record. */
    offersRetainedBytes?: number;
    /** Each `tab.adopt` (1-based): `restart` is an extension restart that could not prove the anchor
     * (refused; the expired anchor is retired, so one tab.create may follow); `unresolved` refuses
     * while the anchor stays unresolved (tab.create is refused too). */
    adoption?: (count: number) => 'restart' | 'unresolved' | undefined;
    /** Account page: signed in (default), signed out, or the SDK identity beside a visible Sign In (`site-inactive`). */
    account?: 'signed-in' | 'signed-out' | 'site-inactive' | 'password-visible' | 'refusal' | 'challenge';
    uid?: string;
    /** What a click on the native Sign In control does (silent session restore). */
    onSignIn?: (page: {signIn: () => void}) => void;
    labels?: string[];
    destinationRows?: (request: SentRequest, index: number) => unknown;
    redirect?: (request: SentRequest) => Response | object;
    hotels?: CatalogHotel[];
    catalog?: (request: SentRequest) => Response | object | undefined;
    offers?: (request: SentRequest, code: string, index: number) => Response | object | undefined;
    stay?: {checkIn: string; checkOut: string; adults: number};
    rewards?: boolean;
    cash?: boolean;
    /** Replaces the page configuration globals (e.g. missing or malformed). */
    configure?: (win: any) => void;
    /** The redirect navigation never commits: the tab stays on the public home. */
    navigation?: 'stuck';
    /** A click on Sign In navigates the tab to the site's login page (outside the home route). */
    signInNavigates?: boolean;
    /** Tab creation fails like a lifecycle that refuses a second anchor. */
    anchor?: 'unresolved';
    /** Real Chrome: the public root commits but keeps loading optional resources. The
     * composed lifecycle reports it `loading` with no document handle (attach pins only on
     * `complete`), and `tab.wait` polls for `complete` until its deadline. */
    rootLoad?: 'never-complete';
    /** Real Chrome: the account home commits at an interactive DOM and never reports complete. */
    accountLoad?: 'never-complete';
    /** Real Chrome: once its configuration is ready, the results app rewrites its own URL
     * (history.replaceState) before the results-page destinations lookup. */
    resultsChurn?: (href: string) => string;
    /** B4: the page's own history.replaceState on the same document, just before a primitive
     * command reaches it (for example the results request). Return undefined for no change. */
    rewrite?: (method: string, params: any, href: string) => string | undefined;
}
type TabEntry = {fixture: Fixture; document: Handle | null; href: string; destinations: string[]; ready: 'loading' | 'interactive' | 'complete'};
type Fixture = ReturnType<typeof primitiveFixture>;
const routeOf = (href: string): NonNullable<Params<'tab.create'>['route']> => {
    const path = new URL(href).pathname;
    return path === '/' ? 'ihg.public-root' : path === '/hotels/us/en/reservation' ? 'ihg.home' : path === '/hotels/us/en/find-hotels/hotel-search' ? 'ihg.search' : path === '/hotels/us/en/find-hotels/select-roomrate' ? 'ihg.rooms' : null as never;
};
export interface Log {destinations: SentRequest[]; redirects: SentRequest[]; catalogs: SentRequest[]; offers: SentRequest[]; clicks: number; accountReads: number}
/** IhgAccountOperation over fixture pages. Retain/adopt model the connector ledger: one
 * anchor, adoption by its resource, `ownership-mismatch` when none exists. */
export class IhgFixtureOperation implements IhgAccountOperation {
    readonly signal = new AbortController().signal;
    readonly reference = {owner};
    readonly log: Log = {destinations: [], redirects: [], catalogs: [], offers: [], clicks: 0, accountReads: 0};
    readonly calls: {method: string; params: any}[] = [];
    readonly closed: string[] = [];
    /** Retained session commands/replies plus executor-private and capture bytes. */
    readonly budget = {publicBytes: 0, privateBytes: 0, captureBytes: 0, peakBytes: 0};
    deadline = Date.now() + 600000;
    /** The connector's default `tab.wait` timeout; tests may shorten it (same deadline rule). */
    waitDefaultMs: number = methods['tab.wait'].defaultTimeoutMs;
    onHuman?: (tab: Handle) => Promise<void>;
    humanShown = 0;
    /** The user finishes signing in (the next account read sees the session). */
    signInNow() { this.signedIn = true; }
    /** The site ends the session (the next account read sees it signed out). */
    signOutNow() { this.signedIn = false; }
    private readonly tabs = new Map<string, TabEntry>();
    private readonly byDocument = new Map<string, Fixture>();
    private readonly all: Fixture[] = [];
    /** Private results by the page fixture whose HotelPrimitives captured them (private.release routing). */
    private readonly results = new Map<string, Fixture>();
    private anchor: {resource: string; id: string; claimed: boolean; operation: number} | undefined;
    private operation = 0;
    private navigateAfterClick = false;
    /** Handles of an earlier operation (adoption issues fresh ones): `stale-handle`. */
    private readonly retired = new Set<string>();
    /** An adopted document handle's page-side handle. */
    private readonly aliases = new Map<string, Handle>();
    /** The operation that observed each URL handle. */
    private readonly urlOperation = new Map<string, number>();
    private adoptions = 0;
    /** Offers provider requests per operation (index: `beginOperation` count). */
    readonly offersByOperation: number[] = [];
    /** A new operation starts: the retained anchor then belongs to an ended operation, and the
     * connector's retained command bytes start again from zero. */
    beginOperation() { this.operation++; this.budget.publicBytes = 0; }
    get operations() { return this.operation; }
    private signedIn: boolean;
    constructor(readonly scenario: Scenario = {}) { this.signedIn = (scenario.account ?? 'signed-in') === 'signed-in'; }
    remaining() { return this.deadline - Date.now(); }
    private page(win: any, route: string) {
        const s = this.scenario;
        win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='" + keyCanary + "';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
        s.configure?.(win);
        if (route === 'ihg.home') {
            const mode = s.account ?? 'signed-in', document = win.document;
            const render = () => {
                const signedIn = this.signedIn;
                document.body.innerHTML = mode === 'refusal' ? '<h1>Access Denied</h1>' : mode === 'challenge' ? '<h1>Verify you are human</h1>' :
                    '<header class="site-header">' + (signedIn ? '<a class="logIn-link logOut login-signout">Sign Out</a>' : '<a class="logIn-link login-signin" role="button">Sign In</a>') + '</header>' + (mode === 'password-visible' ? '<input type="password">' : '');
                const anchor = document.querySelector('a.login-signin');
                anchor?.addEventListener('click', () => { this.log.clicks++; if (s.signInNavigates) this.navigateAfterClick = true; s.onSignIn?.({signIn: () => { this.signedIn = true; render(); }}); });
            };
            render();
            win.eval(`window.gigya={accounts:{getAccountInfo(options){window.__read();options.callback(window.__account());}}}`);
            win.__read = () => { this.log.accountReads++; };
            win.__account = () => {
                const id = s.uid ?? uid;
                return this.signedIn || mode === 'site-inactive' ? {errorCode: 0, isRegistered: true, UID: id} : {errorCode: 0, isRegistered: false};
            };
        } else win.fetch = async (url: string, init: RequestInit) => this.respond(new URL(url), init);
    }
    private respond(url: URL, init: RequestInit): Response | Promise<Response> {
        const s = this.scenario, body = init.body ? JSON.parse(String(init.body)) : undefined, request: SentRequest = {url, init, body};
        const stay = s.stay ?? {checkIn: '2026-11-23', checkOut: '2026-11-25', adults: 2};
        const reply = (value: Response | object | undefined, fallback: () => object) => value instanceof Response ? value : json(value ?? fallback());
        if (url.pathname === '/locations/v1/destinations') {
            this.log.destinations.push(request);
            const custom = s.destinationRows?.(request, this.log.destinations.length);
            return reply(custom as any, () => (s.labels ?? [resolvedLabel]).map(label => ({clarifiedLocation: label, latitude: 25.76, longitude: -80.19, searchContext: {documentId: 'public-doc'}})));
        }
        if (url.pathname === '/channels/direct/redirect/v1/getRedirect') {
            this.log.redirects.push(request);
            return reply(s.redirect?.(request), () => ({redirectURL: resultsHref(url.searchParams.get('destination')!, stay) + '&opaque=a&opaque=b', private: keyCanary}));
        }
        if (url.pathname === '/graphql/v1/hotels') {
            this.log.catalogs.push(request);
            return reply(s.catalog?.(request), () => catalogPayload(s.hotels ?? [{code: 'MIABC', km: 4}]));
        }
        if (url.pathname === '/availability/v3/hotels/offers') {
            this.log.offers.push(request);
            this.offersByOperation[this.operation] = (this.offersByOperation[this.operation] ?? 0) + 1;
            const code = body.hotelMnemonics[0] as string;
            const custom = s.offers?.(request, code, this.log.offers.length) as unknown;
            if (custom instanceof Promise) return custom.then(value => reply(value as never, () => ({}))) as Promise<Response>;
            return reply(custom as never, () => offersPayload({stay, code, rewards: s.rewards ?? false, cash: s.cash ?? true}));
        }
        return new Response('', {status: 404});
    }
    private async open(href: string, alias?: string): Promise<{id: string; entry: TabEntry}> {
        const destinations: string[] = [];
        const fixture = primitiveFixture({provider: 'ihg', href, html: '', extended: true, navigate: async (_owner, _tab, _target, dispatch, deadline) => { deadline.check(); await dispatch(5); deadline.check(); }});
        this.all.push(fixture);
        // Model the session's live policy bytes as well as N3's private bytes.
        // A no-op release would retain every old projection in the fixture budget.
        // Replacing capture keeps the shared fixture's accumulator at zero; its
        // original byte publisher still enforces the bound and reports fixture.bytes.
        const publishBytes = fixture.context.retainPrivateBytes, bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
        let privateBytes = 0, captureBytes = 0;
        const publish = (nextPrivate: number, nextCapture: number) => {
            if (!this.scenario.operationBudget) { publishBytes(nextPrivate + nextCapture); return; }
            const budget = this.budget;
            const aggregatePrivate = budget.privateBytes - privateBytes + nextPrivate;
            const aggregateCapture = budget.captureBytes - captureBytes + nextCapture;
            const total = budget.publicBytes + aggregatePrivate + aggregateCapture;
            if (total > bounds.operationBufferedBytes) throw new ConnectorError('buffer-exhausted');
            budget.privateBytes = aggregatePrivate; budget.captureBytes = aggregateCapture;
            budget.peakBytes = Math.max(budget.peakBytes, total);
        };
        fixture.context.capture = policy => {
            if (!fixture.captures.has(policy.result.id) && fixture.captures.size >= bounds.privateResultsPerOperation) throw new ConnectorError('buffer-exhausted');
            const copy = structuredClone(policy), prior = fixture.captures.get(policy.result.id);
            const total = captureBytes + bytes(copy) - (prior ? bytes(prior) : 0);
            publish(privateBytes, total);
            captureBytes = total; fixture.captures.set(policy.result.id, copy);
        };
        fixture.context.retainPrivateBytes = value => {
            if (!Number.isSafeInteger(value) || value < 0) throw new ConnectorError('buffer-exhausted');
            publish(value, captureBytes); privateBytes = value;
        };
        fixture.context.releaseCaptures = ids => {
            for (const id of ids) {
                const prior = fixture.captures.get(id);
                if (prior) { captureBytes -= bytes(prior); fixture.captures.delete(id); }
            }
            publish(privateBytes, captureBytes);
        };
        const impl = Object.getOwnPropertySymbols(fixture.win.location).map(symbol => (fixture.win.location as any)[symbol]).find(v => v && typeof v.assign === 'function');
        assert.ok(impl);
        impl.assign = (value: string) => { destinations.push(value); };
        this.page(fixture.win, routeOf(href));
        const ready = this.scenario.rootLoad === 'never-complete' && routeOf(href) === 'ihg.public-root' ? 'loading' as const
            : this.scenario.accountLoad === 'never-complete' && routeOf(href) === 'ihg.home' ? 'interactive' as const : 'complete' as const;
        // A page outside every registered route, or one still loading, has no document handle.
        const document = routeOf(href) === null || ready === 'loading' ? null : await fixture.pin();
        if (document) this.byDocument.set(document.id, fixture);
        const entry = {fixture, document, href, destinations, ready};
        const id = alias ?? fixture.tab.id;
        this.tabs.set(id, entry);
        return {id, entry};
    }
    private state(id: string, entry: TabEntry, observeUnregistered = false): Results<'tab.state'> {
        // 4c: only an opted-in observation of an unregistered IHG page carries the disposition.
        const unregistered = observeUnregistered && routeOf(entry.href) === null && !entry.document && new URL(entry.href).origin === 'https://www.ihg.com';
        return {tab: {kind: 'tab', id}, document: entry.document as any, route: routeOf(entry.href), ready: entry.ready, owned: true, ...unregistered ? {pageDisposition: 'unregistered', ready: 'complete'} : {}} as any;
    }
    async retain(tab: Handle & {kind: 'tab'}): Promise<RetainedReference> {
        const {resource} = await this.call('tab.retain', {tab, purpose: 'ihg-anchor'});
        return {provider: 'ihg', purpose: 'ihg-anchor', resource};
    }
    async adopt(reference: RetainedReference): Promise<Results<'tab.adopt'>> { return this.call('tab.adopt', {resource: reference.resource, purpose: 'ihg-anchor'}); }
    async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        if (!this.scenario.operationBudget) return this.dispatch(method, params, options);
        const budget = this.budget, size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
        const command: Command = {protocol: 1, owner, requestId: randomHex(), method, params, deadline: this.deadline, ...(options.timeoutMs === undefined ? {} : {timeoutMs: options.timeoutMs})};
        const charged = 3 * size(command), p = params as any;
        const offers = this.scenario.offersRetainedBytes !== undefined && method === 'fetch.read' && p.endpoint === 'ihg.offers';
        const reserved = offers ? (p.maxBodyBytes ?? 0) + 32 * 1024 : 0;
        if (budget.publicBytes + budget.privateBytes + budget.captureBytes + charged + reserved + 1024 > bounds.operationBufferedBytes) throw new ConnectorError('buffer-exhausted');
        budget.publicBytes += charged + (offers ? this.scenario.offersRetainedBytes! : 0);
        budget.peakBytes = Math.max(budget.peakBytes, budget.publicBytes + budget.privateBytes + budget.captureBytes);
        let result: Results<M>;
        // Settled: the command's payload copies are refunded to a fixed 512-byte record.
        try { result = await this.dispatch(method, params, options); } finally { budget.publicBytes -= charged - Math.min(charged, 512); }
        const replyBytes = size({protocol: 1, requestId: command.requestId, owner, method, ok: true, result});
        if (budget.publicBytes + budget.privateBytes + budget.captureBytes + replyBytes + 1024 > bounds.operationBufferedBytes) throw new ConnectorError('buffer-exhausted');
        if (methods[method].cancellation !== 'stop-read') budget.publicBytes += replyBytes;
        budget.peakBytes = Math.max(budget.peakBytes, budget.publicBytes + budget.privateBytes + budget.captureBytes + (methods[method].cancellation === 'stop-read' ? replyBytes : 0));
        return result;
    }
    private async dispatch<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        const p = params as any;
        this.calls.push({method, params});
        if (this.retired.has(p.tab?.id) || this.retired.has(p.document?.id) || method === 'url.compare' && this.urlOperation.has(p.url?.id) && this.urlOperation.get(p.url.id) !== this.operation) throw new ConnectorError('stale-handle');
        if (method === 'tab.create') {
            if (this.anchor && this.anchor.operation !== this.operation || this.scenario.anchor === 'unresolved') throw new ConnectorError('retained-resource-unresolved');
            const {id, entry} = await this.open(p.href);
            return this.state(id, entry) as any;
        }
        if (method === 'tab.navigate') {
            const old = this.tabs.get(p.tab.id)!;
            old.fixture.close();
            const {entry} = await this.open(p.href, p.tab.id);
            return this.state(p.tab.id, entry) as any;
        }
        if (method === 'tab.retain') {
            const entry = this.tabs.get(p.tab.id)!;
            assert.ok(entry);
            this.anchor = {resource: this.anchor?.resource ?? randomHex(), id: p.tab.id, claimed: false, operation: this.operation};
            return {resource: {kind: 'retained-resource', id: this.anchor.resource}} as any;
        }
        if (method === 'tab.adopt') {
            if (this.scenario.anchor === 'unresolved') throw new ConnectorError('retained-resource-unresolved');
            if (!this.anchor || this.anchor.resource !== p.resource.id) throw new ConnectorError('ownership-mismatch');
            const refusal = this.scenario.adoption?.(++this.adoptions);
            if (refusal === 'restart') { this.tabs.delete(this.anchor.id); this.anchor = undefined; }
            const anchor = this.anchor;
            // The ledger transfers the anchor only as the ended operation's last open tab.
            if (!anchor || refusal || [...this.tabs.keys()].some(id => id !== anchor.id)) throw new ConnectorError('retained-resource-unresolved');
            // The adopting operation gets fresh tab and document handles; the old ones lose authority.
            const old = anchor.id, entry = this.tabs.get(old)!, id = randomHex();
            this.tabs.delete(old); this.tabs.set(id, entry); this.retired.add(old);
            if (entry.document) {
                const fresh = {kind: 'document', id: randomHex()} as Handle, fixture = this.byDocument.get(entry.document.id)!;
                this.aliases.set(fresh.id, this.aliases.get(entry.document.id) ?? entry.document);
                this.byDocument.set(fresh.id, fixture); this.retired.add(entry.document.id);
                entry.document = fresh;
            }
            this.anchor = {...anchor, id, claimed: true, operation: this.operation};
            return this.state(id, entry) as any;
        }
        if (method === 'human.wait') {
            // The real lifecycle presents a sign-in tab only on the ihg.home route.
            const shown = this.tabs.get(p.tab.id);
            if (!shown || routeOf(shown.href) !== 'ihg.home') throw new ConnectorError('unauthorized-action');
            this.humanShown++; await this.onHuman?.(p.tab); return {ended: 'completed'} as any; }
        if (method === 'tab.wait') {
            // The lifecycle polls Chrome until `complete`, bounded by min(operation, now + timeout).
            const end = Math.min(this.deadline, Date.now() + (options.timeoutMs ?? this.waitDefaultMs));
            for (;;) {
                const entry = this.tabs.get(p.tab.id)!;
                if (entry.ready === 'complete' || p.ready === 'interactive' && entry.ready === 'interactive') return this.state(p.tab.id, entry) as any;
                if (Date.now() >= end) throw new ConnectorError('timeout');
                await new Promise(resolve => setTimeout(resolve, Math.max(1, Math.min(p.pollMs ?? bounds.pollDefaultMs, end - Date.now()))));
            }
        }
        if (method === 'tab.state') { const entry = this.tabs.get(p.tab.id)!; return this.state(p.tab.id, entry, p.observeUnregistered === true) as any; }
        if (method === 'tab.close') {
            const entry = this.tabs.get(p.tab.id);
            entry?.fixture.close(); this.tabs.delete(p.tab.id); this.closed.push(p.tab.id);
            if (this.anchor?.id === p.tab.id) this.anchor = undefined;
            return {confirmed: true} as any;
        }
        if (method === 'private.release') {
            const owner = this.results.get(p.result.id);
            assert.ok(owner, 'private result is not a fixture capture');
            return await owner.execute(method, params, options.timeoutMs);
        }
        const fixture = this.byDocument.get(p.document.id);
        assert.ok(fixture, 'document handle is not a fixture page: ' + method);
        if (method === 'fetch.read' && p.continuation && this.scenario.resultsChurn) fixture.win.history.replaceState(null, '', this.scenario.resultsChurn(fixture.win.location.href));
        const rewritten = this.scenario.rewrite?.(method, params, fixture.win.location.href);
        if (rewritten) fixture.win.history.replaceState(null, '', rewritten);
        // The page's own handles: an adopted document alias, and the page's tab for a tab-scoped
        // read or navigation of a tab whose page was opened by tab.navigate or adopted.
        const local = {...p, document: this.aliases.get(p.document.id) ?? p.document, ...p.tab ? {tab: fixture.tab} : {}};
        const result = await fixture.execute(method, local, options.timeoutMs);
        if (method === 'url.observe') this.urlOperation.set(result.url.id, this.operation);
        if (method === 'sdk.read' || method === 'fetch.read') this.results.set(result.result.id, fixture);
        if (method === 'public.click' && this.navigateAfterClick) {
            this.navigateAfterClick = false;
            const entry = [...this.tabs.entries()].find(([, value]) => value.fixture === fixture)!;
            fixture.close();
            await this.open('https://www.ihg.com/hotels/us/en/login/sign-in', entry[0]);
        }
        if (method === 'url.navigate') {
            // Chrome follows the registered navigation: the tab now holds the destination page.
            const entry = [...this.tabs.entries()].find(([, value]) => value.fixture === fixture)!;
            const destination = entry[1].destinations.at(-1);
            assert.ok(destination, 'url.navigate dispatched a destination');
            if (this.scenario.navigation !== 'stuck') {
                fixture.close();
                await this.open(destination, entry[0]);
            }
        }
        return result;
    }
    close() { for (const f of this.all) f.close(); }
}
