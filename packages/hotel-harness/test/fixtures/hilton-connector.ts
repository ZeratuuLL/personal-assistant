import assert from 'node:assert/strict';
import {bundledPrimitiveInjections, primitiveFixture} from '../../../browser-extension/test/fixtures/hotel-primitives.js';
import {bounds, methods, type Command, type Handle, type Method, type OperationOwner, type Params, type Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import {HotelPrimitives, primitiveCapabilities} from '../../../browser-extension/src/hotel/connector/primitives/executor.js';
import {opaqueHandle, PrimitiveError} from '../../../browser-extension/src/hotel/connector/primitives/common.js';
import {ConnectorError} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {ExecutionContext} from '../../../browser-extension/src/hotel/connector/transport/session.js';
import type {HotelBrowserApi, HotelScript} from '../../../browser-extension/src/hotel/runtime.js';
import type {ConnectorOperation as HiltonOperation} from '../../src/providers/connector-observation.js';

// Source-shaped Hilton pages and GraphQL over the real HotelPrimitives (JSDOM
// documents, serialized injections, projection and policy). No browser, network,
// credential or device state is touched.
export const member = '876543219876', guest = '123456789123', privateValue = 'PRIVATE_SYNTHETIC_TOKEN';
export const salt = 'a'.repeat(64);
export const owner = {clientId: '1'.repeat(32), operationId: '2'.repeat(32), epoch: '3'.repeat(32)} satisfies OperationOwner;
export const cookie = (id = guest, extra: Record<string, unknown> = {}) => 'webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: id, webGuestTokenType: 'user', userRealm: 'guest', private: privateValue, ...extra}));
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
export interface SentRequest {url: URL; init: RequestInit; query: string; operationName: string; variables: Record<string, any>; at?: number}
export const policy = (nonRefundable = false) => ({nonRefundable, isAfterCxlDeadline: false, cxlPolicyDesc: nonRefundable ? 'Cancellation is not refundable.' : 'Cancel before the policy deadline for a refund.', guarPolicyDesc: 'A guarantee is required.'});
export const room = {roomTypeCode: 'K1', roomTypeName: 'One King Bed', roomOccupancy: 4};
export const plan = (ratePlanCode: string) => ({ratePlanCode, ratePlanName: ratePlanCode === 'AWARD' ? 'Standard Room Reward' : 'Room rate', redemptionType: ratePlanCode === 'AWARD' ? 'standard' : null, confidentialRates: false, specialRateType: null, serviceChargePeriods: []});
export const rates = () => ({...room, roomOnlyRates: [{roomTypeCode: 'K1', ratePlanCode: 'FLEX', rateAmount: 200, guarantee: policy(), ratePlan: plan('FLEX')}, {roomTypeCode: 'K1', ratePlanCode: 'ADV', rateAmount: 180, guarantee: policy(true), ratePlan: plan('ADV')}],
    redemptionRoomRates: [{roomTypeCode: 'K1', ratePlanCode: 'AWARD', totalCostPoints: 30000, ratePlan: {ratePlanName: 'Standard Room Reward', redemptionType: 'standard'}, guarantee: policy(), pamEligibleRoomRate: {roomTypeCode: 'K1', ratePlan: {ratePlanCode: 'PAM'}}}]});
/** Pricing response for the hotel named in the request URL (the E hotel-native-prices payload). */
export function pricingPayload(request: SentRequest, currency = 'USD'): any {
    const original = request.url.searchParams.get('originalOpName'), v = request.variables;
    const hotel: any = {ctyhocn: request.url.searchParams.get('ctyhocn'), shopAvail: {statusCode: 0, currencyCode: currency, roomTypes: [original === 'getRoomRates' ? rates() : room]}};
    if (original === 'getShopPaymentOptions') {
        const rows = v.selectedRoomRateCodes.map((r: any) => ({roomTypeCode: r.roomTypeCode, ratePlanCode: r.ratePlanCode, roomType: {...room, roomTypeCode: r.roomTypeCode}, ratePlan: plan(r.ratePlanCode), guarantee: policy(r.ratePlanCode === 'ADV'), amountBeforeTax: r.ratePlanCode === 'FLEX' ? 600 : r.ratePlanCode === 'ADV' ? 540 : 0, totalCostPoints: r.ratePlanCode === 'AWARD' ? (r.pamIncrementIndex === 1 ? 15000 : 30000) : 0, totalServiceCharges: 0,
            pamEligibleRoomRate: r.ratePlanCode === 'AWARD' ? {ratePlanCode: 'PAM', pamIncrements: [{amountBeforeTax: 0, totalCostPoints: 30000}, {amountBeforeTax: 100, totalCostPoints: 15000}, {amountBeforeTax: 300, totalCostPoints: 0}]} : null}));
        const total = rows.reduce((sum: number, r: any, i: number) => sum + (r.ratePlanCode === 'FLEX' ? 660 : r.ratePlanCode === 'ADV' ? 594 : v.selectedRoomRateCodes[i].pamIncrementIndex === 1 ? 110 : 0), 0);
        const exponent = new Intl.NumberFormat('en', {style: 'currency', currency}).resolvedOptions().maximumFractionDigits!;
        hotel.shopPaymentOptions = {statusCode: 0, bookGuarantee: policy(rows.some((r: any) => r.ratePlanCode === 'ADV')), disclaimer: {hgfCharge: null, vatCharge: null},
            totals: {currencyCode: currency, totalAmountAfterTax: total, totalAmountAfterTaxInMinorUnits: Math.round(total * 10 ** exponent), totalCostPoints: rows.reduce((sum: number, r: any) => sum + r.totalCostPoints, 0), totalTaxes: total / 11, totalServiceCharges: 0, totalAddOnsAmount: 0, roomRates: rows},
            clientAccounts: [{member, token: privateValue}], cardOptions: {secret: privateValue}};
    }
    return {data: {hotel, guest: {member, token: privateValue}}, token: privateValue};
}
const mile = 1.609344;
export interface CatalogRow {ctyhocn: string; miles: number; name?: string; brandCode?: string}
export function catalogPayload(rows: CatalogRow[], options: {country?: string; kmOverride?: (row: CatalogRow) => number | null | string} = {}): any {
    return {data: {geocode: {
        match: {name: 'Miami, Florida, USA', type: 'locality', address: {city: 'Miami', country: options.country ?? 'US', state: 'FL'}},
        hotelSummaryOptions: {brands: [{code: 'HX', name: 'Hampton Inn & Suites'}, {code: 'HI', name: 'Hilton Hotels & Resorts'}],
            hotels: rows.map(r => ({brandCode: r.brandCode ?? 'HX', ctyhocn: r.ctyhocn, distance: r.miles, name: r.name ?? 'Hampton Inn Synthetic ' + r.ctyhocn, display: {open: true, resEnabled: true}, address: {addressLine1: '1 Synthetic Street', city: 'Miami', country: 'US'}, leadRate: {secret: 999}}))},
        kmList: {hotelList: rows.map(r => ({ctyhocn: r.ctyhocn, distance: options.kmOverride ? options.kmOverride(r) : r.miles * mile}))}}}};
}
export interface Scenario {
    signedIn?: boolean;
    /** Browser without the SDK: the native metadata and guest read decide. */
    native?: boolean;
    guestId?: string;
    catalog?: SentRequest | ((request: SentRequest) => Response | object | undefined);
    rows?: CatalogRow[];
    /** Called before the default pricing response; return a Response to replace it. */
    pricing?: (request: SentRequest, index: number, page: {cookie: (value: string) => void; href: () => string; replace: (href: string) => void}) => Response | Promise<Response> | undefined;
    mutate?: (body: any, request: SentRequest, index: number) => void;
    currency?: string;
    heading?: string;
    cacheId?: string | null;
    /** The search-app configuration appears this long after the document is ready. */
    envDelayMs?: number;
    /** The rooms-document configuration appears this long after the document is ready (0: immediately; Infinity: never). */
    roomsEnvDelayMs?: number | ((index: number) => number);
    /** Replaces the rooms configuration source (default: a valid pricing profile). */
    roomsEnv?: string;
    onGuest?: (request: SentRequest, page: {cookie: (value: string) => void}) => Response | object | undefined;
}
const routeOf = (href: string): Params<'tab.create'>['route'] => {
    const path = new URL(href).pathname;
    return path === '/en/hilton-honors/guest/my-account/' ? 'hilton.home' : path === '/en/hilton-honors/login/' ? 'hilton.login' : path === '/en/search/' ? 'hilton.search' : 'hilton.rooms';
};
type Fixture = ReturnType<typeof primitiveFixture>;
export function configure(f: Pick<Fixture, 'win' | 'dom'>, href: string, s: Scenario, log: {requests: SentRequest[]; guest: SentRequest[]; catalogs: SentRequest[]; rooms?: number; published?: number[]}) {
    const route = routeOf(href), win = f.win as any;
    if (s.heading) f.dom.window.document.body.innerHTML = `<h1>${s.heading}</h1>`;
    // Real Hilton sign-in pages render a combined Next.js login form; the saved-credential fill waits for it.
    if (route === 'hilton.login' && !s.heading) f.dom.window.document.body.innerHTML += '<script id="__NEXT_DATA__" type="application/json">{}</script><form><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign In</button></form>';
    if (route === 'hilton.login' && !s.heading) win.eval("document.querySelector('form').__reactProps$fixture={onSubmit(){}}");
    if (route !== 'hilton.rooms') {
        const member_ = s.signedIn === false ? undefined : member;
        if (route === 'hilton.home' && !s.native) {
            if (member_) win.eval(`window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'${member_}'}}})}`);
            // The signed-in header's labelled balance (live 2026-10-21).
            if (member_) f.dom.window.document.body.innerHTML += '<header><div data-testid="popup-content"><p>1,000 Points total</p></div></header>';
            else { win.eval('window.authClient={getIsLoggedIn:()=>false}'); f.dom.window.document.body.innerHTML += '<input type="password" aria-label="Password">'; }
        }
    }
    if (route === 'hilton.rooms') {
        const roomsEnv = s.roomsEnv ?? "window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}", delayOf = typeof s.roomsEnvDelayMs === 'function' ? s.roomsEnvDelayMs(log.rooms = (log.rooms ?? 0) + 1) : s.roomsEnvDelayMs ?? 0;
        if (delayOf > 0) { if (delayOf !== Infinity) setTimeout(() => { try { win.eval(roomsEnv); (log.published ??= []).push(Date.now()); } catch { /* window closed */ } }, delayOf); } else { win.eval(roomsEnv); (log.published ??= []).push(Date.now()); }
        if (s.cacheId !== undefined) Object.defineProperty(win, 'sessionStorage', {value: {getItem: () => s.cacheId, setItem() { assert.fail('no storage write'); }}});
    } else {
        const env = "window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}";
        if (s.envDelayMs && route === 'hilton.search') setTimeout(() => { try { win.eval(env); } catch { /* window closed */ } }, s.envDelayMs); else win.eval(env);
    }
    if (s.signedIn !== false) f.win.document.cookie = cookie(s.guestId ?? guest);
    let index = 0;
    win.fetch = async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)), request = {url: new URL(url), init, ...body} as SentRequest;
        if (body.operationName === 'guest') { log.guest.push(request); const r = s.onGuest?.(request, {cookie: value => { f.win.document.cookie = value; }}); if (r instanceof Response) return r; return json(r ?? {data: {guest: {guestId: request.variables.guestId, hhonors: {hhonorsNumber: member}}}}); }
        if (body.operationName === 'geocode_hotelSummaryOptions') {
            log.catalogs.push(request);
            const r = typeof s.catalog === 'function' ? s.catalog(request) : undefined;
            if (r instanceof Response) return r;
            return json(r ?? catalogPayload(s.rows ?? [{ctyhocn: 'MIABVHX', miles: 2.5}]));
        }
        request.at = Date.now(); log.requests.push(request); index++;
        const custom = await s.pricing?.(request, index, {cookie: value => { f.win.document.cookie = value; }, href: () => f.win.location.href, replace: href => { f.win.history.replaceState(null, '', href); }});
        if (custom) return custom;
        const result = JSON.parse(JSON.stringify(pricingPayload(request, s.currency)));
        s.mutate?.(result, request, index);
        return json(result);
    };
}
/** HiltonOperation over fixture pages: tab.* are modelled here (their connector
 * implementation is composed elsewhere); every other method runs the real
 * HotelPrimitives. Like one connector operation, every page shares one
 * HotelPrimitives and one budget: the session's 64-capture and 8 MB caps. */
export class FixtureOperation implements HiltonOperation {
    readonly signal = new AbortController().signal;
    readonly reference = {owner};
    readonly requests: SentRequest[] = [];
    readonly guestRequests: SentRequest[] = [];
    readonly catalogRequests: SentRequest[] = [];
    readonly calls: {method: string; params: any}[] = [];
    readonly closed: string[] = [];
    readonly log: {requests: SentRequest[]; guest: SentRequest[]; catalogs: SentRequest[]; rooms?: number; published?: number[]} = {requests: this.requests, guest: this.guestRequests, catalogs: this.catalogRequests};
    deadline = Date.now() + 600000;
    onHuman?: (tab: Handle) => Promise<void>;
    /** tab.state calls after the first fetch.read that report a loading tab with no document. */
    loading = 0;
    /** tab.state calls after the first fetch.read that report a different, replaced document. */
    replaced = 0;
    /** The operation budget as the session counts it: retained commands, non-read replies, private and capture bytes. */
    readonly budget = {publicBytes: 0, privateBytes: 0, captureBytes: 0, captures: new Map<string, number>(), peakCaptures: 0};
    private readonly tabs = new Map<string, {fixture: Fixture; document: Handle; href: string}>();
    /** Chrome tab number to its current page and Chrome document id. */
    private readonly pages = new Map<number, {fixture: Fixture; chromeDocument: string}>();
    private readonly tabNumbers = new Map<string, number>();
    private readonly byDocument = new Map<string, Fixture>();
    private readonly all: Fixture[] = [];
    private documents = 0;
    private readonly primitives: HotelPrimitives;
    constructor(readonly scenario: Scenario = {}) {
        const page = (tabId: number) => { const entry = this.pages.get(tabId); if (!entry) throw new Error('No tab with id: ' + tabId + '.'); return entry; };
        const api = {
            tabs: {get: async (tabId: number) => ({id: tabId, url: page(tabId).fixture.win.location.href})},
            scripting: {executeScript: async <T>(script: HotelScript<T>) => {
                const entry = page(script.target.tabId);
                if (script.target.documentIds && script.target.documentIds[0] !== entry.chromeDocument) return [];
                const results = await entry.fixture.api.scripting.executeScript({...script, target: {tabId: 5, frameIds: [0]}});
                return results.map(r => ({...r, documentId: entry.chromeDocument}));
            }},
        } as unknown as HotelBrowserApi;
        this.primitives = new HotelPrimitives(api, {resolve: async (o, tab) => {
            const id = this.tabNumbers.get(tab.id);
            if (JSON.stringify(o) !== JSON.stringify(owner) || id === undefined) throw new PrimitiveError('ownership-mismatch');
            return id;
        }}, primitiveCapabilities, bundledPrimitiveInjections);
    }
    private context(): ExecutionContext {
        const b = this.budget, limit = bounds.operationBufferedBytes, size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
        return {owner, provider: 'hilton', deadline: this.deadline, signal: this.signal, bindHandle() {},
            capture: policy => {
                if (!b.captures.has(policy.result.id) && b.captures.size >= bounds.privateResultsPerOperation) throw new PrimitiveError('buffer-exhausted');
                const bytes = size(policy), total = b.captureBytes + bytes - (b.captures.get(policy.result.id) ?? 0);
                if (total + b.privateBytes + b.publicBytes > limit) throw new PrimitiveError('buffer-exhausted');
                b.captureBytes = total; b.captures.set(policy.result.id, bytes); b.peakCaptures = Math.max(b.peakCaptures, b.captures.size);
            },
            releaseCaptures: ids => { for (const id of ids) { b.captureBytes -= b.captures.get(id) ?? 0; b.captures.delete(id); } },
            retainPrivateBytes: bytes => { if (bytes < 0 || bytes + b.captureBytes + b.publicBytes > limit) throw new PrimitiveError('buffer-exhausted'); b.privateBytes = bytes; },
            report429: async () => {}};
    }
    remaining() { return this.deadline - Date.now(); }
    private async open(href: string, alias?: string) {
        const fixture = primitiveFixture({provider: 'hilton', href, html: ''});
        this.all.push(fixture);
        configure(fixture, href, this.scenario, this.log);
        if (fixture.dom.window.document.readyState !== 'complete') await new Promise<void>(resolve => fixture.dom.window.addEventListener('load', () => resolve(), {once: true}));
        const id = alias ?? opaqueHandle('tab').id;
        if (!this.tabNumbers.has(id)) this.tabNumbers.set(id, 5 + this.tabNumbers.size);
        this.pages.set(this.tabNumbers.get(id)!, {fixture, chromeDocument: 'chrome-document-' + ++this.documents});
        const document = await this.primitives.documentForTab({kind: 'tab', id}, this.context());
        const entry = {fixture, document, href};
        this.byDocument.set(document.id, fixture);
        this.tabs.set(id, entry);
        return {id, entry};
    }
    private state(id: string, entry: {document: Handle; href: string}): Results<'tab.state'> {
        return {tab: {kind: 'tab', id}, document: entry.document as any, route: routeOf(entry.href), ready: 'complete', owned: true} as any;
    }
    async call<M extends Method>(method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        // The session charges three copies of every command and keeps non-read replies.
        const b = this.budget, size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
        const command: Command = {protocol: 1, owner, requestId: opaqueHandle('node').id, method, params, deadline: this.deadline, ...(options.timeoutMs === undefined ? {} : {timeoutMs: options.timeoutMs})};
        const charged = 3 * size(command);
        if (b.publicBytes + b.privateBytes + b.captureBytes + charged + 1024 > bounds.operationBufferedBytes) throw new ConnectorError('buffer-exhausted');
        b.publicBytes += charged;
        const result = await this.dispatch(command, method, params);
        if (methods[method].cancellation !== 'stop-read') b.publicBytes += size({protocol: 1, requestId: command.requestId, owner, method, ok: true, result});
        return result;
    }
    private async dispatch<M extends Method>(command: Command, method: M, params: Params<M>): Promise<Results<M>> {
        const p = params as any;
        this.calls.push({method, params});
        if (method === 'tab.create') { const {id, entry} = await this.open(p.href); return this.state(id, entry) as any; }
        if (method === 'tab.navigate') {
            const old = this.tabs.get(p.tab.id)!;
            old.fixture.close();
            const {entry} = await this.open(p.href, p.tab.id);
            return this.state(p.tab.id, entry) as any;
        }
        if (method === 'human.wait') { await this.onHuman?.(p.tab); return {ended: 'completed'} as any; }
        if (method === 'tab.state' && this.loading > 0 && this.calls.some(c => c.method === 'fetch.read')) { this.loading--; return {...this.state(p.tab.id, this.tabs.get(p.tab.id)!), document: null, ready: 'loading'} as any; }
        if (method === 'tab.state' && this.replaced > 0 && this.calls.some(c => c.method === 'fetch.read')) { this.replaced--; return {...this.state(p.tab.id, this.tabs.get(p.tab.id)!), document: opaqueHandle('document')} as any; }
        if (method === 'tab.state' || method === 'tab.wait') { const entry = this.tabs.get(p.tab.id)!; return this.state(p.tab.id, entry) as any; }
        if (method === 'tab.close') { const entry = this.tabs.get(p.tab.id); entry?.fixture.close(); this.tabs.delete(p.tab.id); this.pages.delete(this.tabNumbers.get(p.tab.id)!); this.closed.push(p.tab.id); return {confirmed: true} as any; }
        return this.primitives.execute(command, this.context()) as Promise<Results<M>>;
    }
    close() { for (const f of this.all) f.close(); }
}
