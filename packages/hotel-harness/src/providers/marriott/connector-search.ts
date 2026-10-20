import {emptyMarriottPublicPrices, marriottPublicPriceLimit, marriottPublicPricesMatch, safeMarriottText, marriottRoomPageReasons, unverifiedMarriottRates, unverifiedMarriottRoomPoints, type MarriottRoomPointsPart, type MarriottPublicPriceDiagnostic, type MarriottPublicPricePage, type MarriottPublicPriceRequest, type MarriottPublicPriceResult} from './protocol.js';
import {buildMarriottDirectResultsUrl, normalizeMarriottPlace, type MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import type {MarriottPublicRoute} from '../../../../hotel-state/src/marriott.js';
import {ConnectorError} from '../../connector/client.js';
import type {LocalHotelOperation} from '../../connector/operation.js';
import {HotelRecoveryPolicy, type CredentialRecovery} from '../../connector/recovery.js';
import {HotelError} from '../../errors.js';
import {defaultMarriottMaxDistanceKm, marriottMaxDistanceKm, validateCriteria} from '../../request.js';
import type {HotelPriceEvidence, HotelQuery, HotelResult, SearchCriteria} from '../../types.js';
import {actionId, MarriottBrowser, MarriottBudgetStop, marriottCommandBudget, marriottDetailEstimateMs, marriottDetailTabs, MarriottPacer, marriottTiming, type DocumentHandle, type MarriottTiming, type TabHandle} from './connector-browser.js';
import {MarriottAccountDriver} from './connector-account.js';
import {readMarriottResults, requestedStay, resultsRead, settledRequestedStay} from './connector-results.js';
import {marriottRateLanding, marriottRoomPointsStep, matchPointsRooms, type DetailReach} from './connector-rooms.js';
import {pageStepMs} from '../../connector/page-budget.js';
import {traceDetailView} from './page-view.js';
import {isMarriottCardRows, isMarriottPointsCardRows, parseMarriottPointsCards, parseMarriottRoomCards, parseMarriottRoomOffers} from './room-offers.js';
import {attestHotelResult} from './evidence.js';
import {assertMarriottPublicQuery, normalizeMarriottPublicPrices} from './normalize.js';
import {errorClass, traceMarriott} from './search-trace.js';

/** Port of 0.3 `performMarriottPublicPriceSearch` (extension) and
 * `readMarriottPrices` (harness) onto one local connector operation. The
 * result is the unchanged 0.3 `MarriottPublicPriceResult`, so validation,
 * normalization and rendering stay byte-for-byte the same. */
type Status = MarriottPublicPriceResult['status'];
type Stage = MarriottPublicPriceDiagnostic['stage'];
class Failure extends Error { constructor(readonly status: Status) { super(status); } }
const statusOf = (error: unknown): Status => {
    if (error instanceof Failure) return error.status;
    if (!(error instanceof ConnectorError)) return 'network-error';
    return (['timeout', 'cancelled', 'permission-required', 'access-denied', 'rate-limited', 'network-error'] as const).find(code => code === error.code) ?? 'site-changed';
};
const place = normalizeMarriottPlace;
interface Attempt {result: MarriottPublicPriceResult; staticShell: boolean}
/** Operation rotation: `reopen` finishes the current operation with confirmed cleanup and opens the
 * next one under the command's original deadline (connector-run.ts); the account proof follows it. */
export interface MarriottRotation {reopen(): Promise<LocalHotelOperation>}
/** A detail starts in a new operation once the current one's command count is within this of the
 * collection ceiling (1536 of 2048): one hotel's detail stays well below it. */
export const marriottHotelCommandReserve = 400;
/** Search-wide extras: rotation, and the one-line notices (expected time, Access Denied) on stderr. */
interface RunExtras {rotation?: MarriottRotation; notice?: (line: string) => void}
const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60000));

class MarriottSearchRun {
    private readonly tabs = new Set<TabHandle>();
    /** Each verified card's own rates link by property code (results-dom.ts): the detail's entry. */
    private readonly links = new Map<string, string>();
    /** A detail landed on Marriott's expired-session page: no further detail page is opened. */
    private expired = false;
    /** A rates link served Marriott's edge "Access Denied" page (live 2026-10-20, after 6 hotels): no
     * further detail page is opened (`access-denied`); every further request would be refused alike. */
    private denied = false;
    /** Two consecutive properties whose points step failed the same way: no further points step (its reason is kept for the rest). */
    private pointsStop: MarriottRoomPointsPart['reason'] | null = null;
    private lastPointsFailure: string | null = null;
    /** Room-step stage samples (connector-room-modes.ts), one per label per run. */
    private readonly steps = new Set<string>();
    private leaked = false;
    private stageValue: Stage = 'initialize';
    private get stage(): Stage { return this.stageValue; }
    /** Each stage entry is traced (value-free) so a stall names where it was. */
    private set stage(stage: Stage) { this.stageValue = stage; traceMarriott({step: 'stage', name: stage}); }
    constructor(private readonly b: MarriottBrowser, private readonly request: MarriottPublicPriceRequest, private readonly detailTabs = marriottDetailTabs, private readonly extras: RunExtras = {}) {}
    private get q(): MarriottPublicQuery { return this.request.query; }
    /** The home form is acted on (complete); a results document is only read. */
    private open(route: 'marriott.search' | 'marriott.home', href: string, until: number) {
        return this.b.open(route, href, until, route === 'marriott.search' ? resultsRead : 'complete', tab => this.tabs.add(tab));
    }
    private async close(tab: TabHandle): Promise<void> {
        this.tabs.delete(tab);
        if (!await this.b.close(tab)) this.leaked = true;
    }
    private diagnostic(): MarriottPublicPriceDiagnostic { return {stage: this.stage, directSettling: this.stage === 'direct-settle' ? {lastState: null} : null, priceRead: null, selection: null}; }
    async run(): Promise<Attempt> {
        const started = Date.now(), t = this.b.timing, deadline = started + t.cashBudgetMs;
        let result = emptyMarriottPublicPrices(this.request, 'site-changed'), staticShell = false, budget: MarriottBudgetStop | undefined;
        try {
            if (this.request.action === 'search-public-prices-direct-v1') {
                this.stage = 'direct-navigation';
                const {tab, document} = await this.settleDirect(deadline);
                this.stage = 'price-read';
                const read = await readMarriottResults(this.b, tab, document, this.q, {label: this.q.destination, maxDistanceKm: this.request.maxDistanceKm, name: this.request.name, brand: this.request.brand, links: this.links, short: true, reload: buildMarriottDirectResultsUrl(this.q) ?? undefined}, deadline);
                staticShell = read.staticShell;
                result = {...emptyMarriottPublicPrices(this.request, read.page.status), page: read.page};
                await this.enrich(result, read.page, started);
                if (read.page.status === 'query-unverified' || read.page.status === 'pricing-unavailable') result.diagnostic = this.diagnostic();
            } else {
                this.stage = 'open-home';
                const home = await this.open('marriott.home', 'https://www.marriott.com/', deadline);
                this.stage = 'select-execution';
                const selected = await this.select(home.document, deadline);
                if (selected.outcome !== 'verified') {
                    result = emptyMarriottPublicPrices(this.request, selected.outcome === 'ambiguous' && 'choices' in selected && selected.choices.length ? 'destination-ambiguous' : selected.outcome === 'site-changed' ? 'site-changed' : 'selection-unverified');
                    if (result.status === 'destination-ambiguous' && 'choices' in selected) result.choices = selected.choices;
                } else {
                        this.stage = 'submit-execution';
                        const find = await this.b.rows({document: home.document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']});
                        if (find.length !== 1) throw new Failure('site-changed');
                        await this.b.load();
                        await this.b.call('public.click', {document: home.document, node: find[0]!.node!, authority: 'marriott.find-hotels', actionId: actionId(), guards: [{kind: 'text-equals', value: 'Find Hotels'}]});
                        this.stage = 'default-settle';
                        let state = await this.b.ready(home.tab, Math.min(deadline, Date.now() + t.navigationMs), home.document, resultsRead);
                        if (state.route !== 'marriott.search') throw new Failure('site-changed');
                        if (!await this.requested(state.document!, selected.label)) {
                            this.stage = 'requested-navigation';
                            const observed = await this.b.call('url.observe', {document: state.document!, source: 'current-document'});
                            const transformed = await this.b.call('url.transform', {document: state.document!, url: observed.url, recipe: 'marriott.requested-stay', input: {destination: selected.label, checkIn: this.q.checkIn, checkOut: this.q.checkOut, adults: this.q.adults}});
                            await this.b.load();
                            await this.b.call('url.navigate', {document: state.document!, url: transformed.url, tab: home.tab, recipe: 'marriott.requested-results', actionId: actionId()});
                            this.stage = 'requested-settle';
                            const until = Math.min(deadline, Date.now() + t.navigationMs);
                            state = await this.b.ready(home.tab, until, state.document, resultsRead);
                            if (state.route !== 'marriott.search' || !await settledRequestedStay(this.b, state.document!, this.q, selected.label, until)) throw new Failure('site-changed');
                        }
                        this.stage = 'price-read';
                        const read = await readMarriottResults(this.b, home.tab, state.document!, this.q, {label: selected.label, maxDistanceKm: this.request.maxDistanceKm, name: this.request.name, brand: this.request.brand, links: this.links, short: false}, deadline);
                        result = {...emptyMarriottPublicPrices(this.request, read.page.status), resolvedDestination: selected.label, page: read.page};
                        await this.enrich(result, read.page, started);
                }
            }
            if (result.status !== 'ready' && result.diagnostic === null) result.diagnostic = this.diagnostic();
            if (!marriottPublicPricesMatch(result, this.request)) {
                this.stage = 'result-validation';
                result = {...emptyMarriottPublicPrices(this.request, 'site-changed'), diagnostic: this.diagnostic()};
            }
        } catch (error) {
            // A budget stop reaching here came before verified cash: no result, after cleanup.
            if (error instanceof MarriottBudgetStop) budget = error;
            result = {...emptyMarriottPublicPrices(this.request, Date.now() >= deadline ? 'timeout' : statusOf(error)), diagnostic: this.diagnostic()};
            // `unmet: cash-deadline` when the stop came at or after the cash budget's end, else the thrown class decided.
            traceMarriott({step: 'end', name: this.stage, outcome: result.status, code: error instanceof Failure ? 'failure-' + error.status : errorClass(error), ...Date.now() >= deadline ? {unmet: 'cash-deadline'} : {}, ms: Date.now() - started});
            staticShell = false;
        }
        this.stage = 'cleanup';
        // A cancelled or expired operation cannot issue cleanup itself; the
        // operation's own cancellation settles its tabs.
        const clean = await this.cleanup();
        // An unconfirmed cleanup outranks the stop: it is reported as cleanup-failed below.
        if (budget && clean) throw budget;
        return clean || ['cancelled', 'timeout'].includes(result.status) ? {result, staticShell} : {result: {...emptyMarriottPublicPrices(this.request, 'cleanup-failed'), diagnostic: this.diagnostic()}, staticShell: false};
    }
    private async cleanup(): Promise<boolean> {
        for (const tab of [...this.tabs]) await this.close(tab).catch(() => { this.leaked = true; });
        return !this.leaked;
    }
    private async settleDirect(deadline: number): Promise<{tab: TabHandle; document: DocumentHandle}> {
        const href = buildMarriottDirectResultsUrl(this.q);
        if (!href) throw new Failure('site-changed');
        this.stage = 'direct-settle';
        const until = Math.min(deadline, Date.now() + this.b.timing.navigationMs), opened = await this.open('marriott.search', href, until);
        if (opened.state.route !== 'marriott.search' || !await settledRequestedStay(this.b, opened.document, this.q, this.q.destination, until)) throw new Failure('site-changed');
        return opened;
    }
    private requested(document: DocumentHandle, label: string): Promise<boolean> { return requestedStay(this.b, document, this.q, label); }
    private async select(document: DocumentHandle, deadline: number): Promise<{outcome: 'verified'; label: string} | {outcome: 'ambiguous' | 'unverified'; choices: string[]} | {outcome: 'site-changed'}> {
        const inputs = await this.b.rows({document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']});
        if (inputs.length !== 1) return {outcome: 'site-changed'};
        // 0.3: type only the city into the autocomplete; the full destination is
        // matched against the offered suggestions, never typed.
        const first = this.q.destination.split(',')[0]!.trim(), searchText = first && safeMarriottText(first, 120) ? first : this.q.destination;
        await this.b.call('public.fill', {document, node: inputs[0]!.node!, authority: 'marriott.destination', actionId: actionId(), guards: [], value: searchText});
        const until = Math.min(deadline, Date.now() + this.b.timing.suggestionMs);
        let choices: string[] = [];
        while (true) {
            const options = (await this.b.rows({document, authority: 'marriott.suggestions', selectors: ['*'], fields: ['text', 'node']})).filter(row => row.text);
            const matching = options.filter(row => place(row.text!) === place(this.q.destination));
            choices = [...new Set((matching.length ? matching : options).map(row => row.text!))].slice(0, 12);
            if (matching.length > 1) return {outcome: 'ambiguous', choices: choices.length === 1 ? [] : choices};
            if (matching.length === 1) {
                const label = matching[0]!.text!;
                await this.b.call('public.click', {document, node: matching[0]!.node!, authority: 'marriott.suggestions', actionId: actionId(), guards: [{kind: 'text-equals', value: label}]});
                const normalized = (v: string) => v.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase(), dismissal = normalized(searchText) === normalized(label);
                const verify = Math.min(deadline, Date.now() + 2000);
                while (Date.now() < verify) {
                    const observed = await this.b.call('destination.observe', {document});
                    if (observed.normalizedEqual && (!dismissal || observed.catalog === 'dismissed')) return {outcome: 'verified', label};
                    await this.b.pause(this.b.timing.pollMs);
                }
                return {outcome: 'unverified', choices: []};
            }
            if (Date.now() >= until) return {outcome: options.length ? 'ambiguous' : 'unverified', choices: options.length ? choices : []};
            await this.b.pause(this.b.timing.pollMs);
        }
    }
    /** The first verified hotels' room pages, each through its card's own rates link in a new tab
     * (connector-rooms.ts; the search context is shared across tabs): the results list is never
     * reloaded per property and no room URL is requested directly. A landing on Marriott's
     * expired-session page stops all detail work at once (`site-changed`), keeping the cash results. Properties run in waves of at most `detailTabs` tabs, each
     * on its own browser view (its own page step); every detail stays within its absolute budget and
     * never replaces cash. Each property's room page gets one 20 s page step (and its points page
     * another); two consecutive properties (in result order) failing the same way stop the detail
     * (`site-changed`): the layout, not the hotel, is the cause. A failed detail page leaves one
     * debug-only layout sample per distinct failure (page-view.ts). */
    private async enrich(result: MarriottPublicPriceResult, page: MarriottPublicPricePage, started: number): Promise<void> {
        if (page.status !== 'ready') return;
        const request = this.request, t = this.b.timing, ratesDeadline = started + t.ratesBudgetMs, selected = page.coverage.catalog.withinDistance;
        result.attempts = {attempted: 0, noVerifiedPrice: 0, failed: 0, stopReason: request.rates ? (selected === 0 ? 'completed' : 'time-budget') : (selected === 0 ? 'completed' : 'not-requested')};
        result.details = page.properties.map(property => ({propertyCode: property.propertyCode, ...(request.rates ? {rates: unverifiedMarriottRates('cash-not-ready')} : {}), ...(request.roomPoints ? {roomPoints: unverifiedMarriottRoomPoints('cash-not-ready')} : {})}));
        if (!request.rates) return;
        // Enrichment keeps the protocol stage `price-read`; the trace names it apart.
        traceMarriott({step: 'stage', name: 'enrich', cards: page.properties.length});
        const sampled = new Set<string>(), priced = page.properties.filter(property => property.amount !== null).length;
        const estimate = marriottDetailEstimateMs(priced, request.roomPoints === true, t);
        if (estimate && priced) this.notify(`Marriott detail is paced to avoid Marriott's bot block; about ${minutes(estimate)} min for ${priced} hotel(s).`);
        let lastFailure: string | null = null, repeated = false, stopped = false, index = 0, first = true;
        while (index < page.properties.length && Date.now() + 15000 < ratesDeadline && !stopped && !this.expired && !this.denied && !this.leaked) {
            if (this.bytes(result) > marriottPublicPriceLimit - 1024 * 1024) { result.attempts.stopReason = 'result-budget'; break; }
            // The next detail in a new operation when this one's command records near the ceiling.
            if (this.extras.rotation && (this.b.op.commands ?? 0) + marriottHotelCommandReserve >= marriottCommandBudget.ceiling && !await this.rotate()) break;
            const wave: number[] = [];
            while (wave.length < this.detailTabs && index < page.properties.length) {
                const property = page.properties[index]!, detail = result.details[index]!;
                if (property.amount === null) {
                    detail.rates = unverifiedMarriottRates('catalog-price-missing');
                    if (request.roomPoints) detail.roomPoints = unverifiedMarriottRoomPoints('rates-not-reached');
                    result.attempts.attempted++; result.attempts.noVerifiedPrice++;
                } else wave.push(index);
                index++;
            }
            if (!wave.length) break;
            // A pause between two hotels' details (the first follows the results at the page gap).
            if (!first && t.hotelGapMs) await this.b.pause(Math.min(t.hotelGapMs, Math.max(0, ratesDeadline - 15000 - Date.now())));
            first = false;
            const settled = await Promise.allSettled(wave.map(i => this.detail(result, i, started, sampled)));
            // The operation itself stopped (cancelled, expired, terminal): the search ends, after every tab of the wave settled.
            const thrown = settled.find(value => value.status === 'rejected');
            if (thrown) throw (thrown as PromiseRejectedResult).reason;
            if (this.expired) { traceMarriott({step: 'enrich', outcome: 'session-expired'}); break; }
            if (this.denied) {
                traceMarriott({step: 'enrich', outcome: 'access-denied'});
                // Never retried: every further request would be refused alike for a while.
                const at = result.details.findIndex(detail => detail.rates?.reason === 'access-denied'), hotel = page.properties[at];
                this.notify(`Marriott blocked further pages ("Access Denied") at hotel ${at + 1} of ${selected}${hotel ? ` (${hotel.name})` : ''}; the remaining hotels were not opened. Try again later.`);
                break;
            }
            for (const value of settled as PromiseFulfilledResult<{failure: string | null; stop: boolean}>[]) {
                if (value.value.stop) { stopped = true; break; }
                // Two consecutive properties with the same failure: stop, the remaining ones would fail alike.
                if (value.value.failure !== null && value.value.failure === lastFailure) { repeated = true; stopped = true; traceMarriott({step: 'enrich', outcome: 'repeated-failure', code: lastFailure}); break; }
                lastFailure = value.value.failure;
            }
        }
        if (result.attempts.attempted < selected && result.attempts.stopReason !== 'result-budget') result.attempts.stopReason = this.denied ? 'access-denied' : repeated || this.expired ? 'site-changed' : 'time-budget';
        else if (result.attempts.attempted === selected) result.attempts.stopReason = 'completed';
    }
    private notify(line: string): void { try { (this.extras.notice ?? (value => console.error(value)))(line); } catch { /* a notice never interferes */ } }
    /** Operation rotation between two hotels: the owned tabs (the results tab) closed, then the next
     * operation, where the remaining hotels' card links open in new tabs (their search context is
     * Marriott's, server-side). A tab whose close is unconfirmed ends the detail. */
    private async rotate(): Promise<boolean> {
        if (!await this.cleanup()) return false;
        this.b.op = await this.extras.rotation!.reopen();
        traceMarriott({step: 'enrich', outcome: 'rotated'});
        return true;
    }
    /** The points step: its own page step on the reached room page, through the site's own "Use
     * Points/Awards" switch. */
    private async points(b: MarriottBrowser, detail: MarriottPublicPriceResult['details'][number], property: {name: string; propertyCode: string}, index: number, reached: DetailReach, pointsDeadline: number, sample: (tab: TabHandle | null, document: DocumentHandle | null, label: string, deadline: number) => Promise<void>): Promise<void> {
        // The step starts once its paced mode switch may load.
        await b.paceReady();
        b.stepEnd = Math.min(pointsDeadline, Date.now() + pageStepMs);
        detail.roomPoints = await marriottRoomPointsStep(b, reached.landing!, this.q, property, b.stepEnd, reached, this.steps, pointsDeadline);
        b.stepEnd = undefined;
        if (reached.expired) this.expired = true;
        // A hotel prices in points when any of its reward cards parses.
        const points = detail.roomPoints, reads = [points.room, ...points.rooms ?? []].flatMap(room => room && isMarriottPointsCardRows(room.rows) ? [parseMarriottPointsCards(room, this.q)] : []);
        const read = reads.find(value => value.status === 'parsed') ?? reads[0] ?? null;
        const pointsFailure = read?.status === 'parsed' ? null : 'points-' + (read ? read.reason : points.reason);
        traceMarriott({step: 'enrich', name: 'points', page: index + 1, outcome: pointsFailure ?? 'points'});
        if (pointsFailure) await sample(reached.tab, reached.landing?.document ?? reached.document, pointsFailure, pointsDeadline);
        // Two consecutive properties with the same points failure: the layout, not the hotel; no further points step.
        if (pointsFailure !== null && pointsFailure === this.lastPointsFailure && points.reason !== 'points-unparsed') { this.pointsStop = points.reason; traceMarriott({step: 'enrich', outcome: 'points-repeated-failure', code: pointsFailure}); }
        this.lastPointsFailure = pointsFailure;
    }
    private bytes(result: MarriottPublicPriceResult): number { return new TextEncoder().encode(JSON.stringify(result)).length; }
    /** One property's detail on its own tab and browser view: the room page (one page step: taxes,
     * the cash card, its rates' cancellation), then, for points, a second page step on the same tab
     * through the site's own points switch. Two consecutive identical points failures end the points
     * steps (the cash steps go on). It fails alone; `stop` ends the detail (a result budget). */
    private async detail(result: MarriottPublicPriceResult, index: number, started: number, sampled: Set<string>): Promise<{failure: string | null; stop: boolean}> {
        const request = this.request, t = this.b.timing, ratesDeadline = started + t.ratesBudgetMs, pointsDeadline = started + t.rewardBudgetMs, selected = result.page!.coverage.catalog.withinDistance;
        const property = result.page!.properties[index]!, detail = result.details[index]!, b = this.b.fork();
        /** One layout sample per distinct failure, at most five per run (debug log only). */
        const sample = async (tab: TabHandle | null, document: DocumentHandle | null, label: string, deadline: number) => {
            if (!tab || sampled.has(label) || sampled.size >= 5) return;
            sampled.add(label);
            await traceDetailView(b, tab, document, deadline, label);
        };
        const reached: DetailReach = {tab: null, document: null, landing: null, expired: false};
        let counted = false, stop = false, outcome = 'error', failure: string | null = null;
        const began = Date.now();
        try {
            const before = {...detail};
            // The step starts once the paced card link may load.
            await b.paceReady();
            // The room page: one page step from the new tab to its read room cards (more steps while cards remain).
            b.stepEnd = Math.min(ratesDeadline, Date.now() + pageStepMs);
            // A page landing in the site's (session-side) points mode reads its points first, then switches
            // to cash in its own page step: one mode switch (one page load) per hotel.
            let pointsDone = false;
            const pointsFirst = request.roomPoints && !this.pointsStop && Date.now() + 10000 < pointsDeadline ? async (at: {tab: TabHandle; document: DocumentHandle}) => {
                pointsDone = true; reached.landing = at;
                await this.points(b, detail, property, index, reached, pointsDeadline, sample);
            } : undefined;
            detail.rates = await marriottRateLanding(b, {name: property.name, propertyCode: property.propertyCode, amount: property.amount!, link: this.links.get(property.propertyCode) ?? null}, this.q, b.stepEnd, reached, tab => this.tabs.add(tab), this.steps, {deadline: ratesDeadline, ...pointsFirst ? {points: pointsFirst} : {}});
            b.stepEnd = undefined;
            if (reached.expired) this.expired = true;
            if (reached.denied) this.denied = true;
            outcome = detail.rates.reason ?? 'rates';
            result.attempts.attempted++; result.attempts.noVerifiedPrice++; counted = true;
            const rates = detail.rates, cashRoom = rates.room;
            // Live room cards (canonical card rows): expanded rates, else the card's from-price (a partial read, sampled).
            const cards = cashRoom && isMarriottCardRows(cashRoom.rows) ? [cashRoom, ...rates.rooms ?? []].map(room => parseMarriottRoomCards(room, this.q)).reduce((best, value) => best.status === 'parsed' && best.quote === 'rates' ? best : value) : null;
            const cashParsed = cards ? (cards.status === 'parsed' && cards.quote === 'rates' ? cards : {status: 'unparsed' as const, reason: cards.status === 'parsed' ? 'from-price' : cards.reason})
                : rates.reason === 'rates-unparsed' && cashRoom ? parseMarriottRoomOffers(cashRoom, this.q) : null;
            if (cashParsed?.status !== 'parsed') {
                const label = 'rates-' + (cashParsed ? cashParsed.reason : rates.reason);
                // A from-price still prices the stay: sampled, but no layout failure for the repeated-failure stop.
                if (label !== 'rates-from-price') failure = label;
                await sample(reached.tab, reached.landing?.document ?? reached.document, label, ratesDeadline);
            }
            if (request.roomPoints) {
                const roomPage = !!reached.landing && marriottRoomPageReasons.includes(rates.reason as never);
                // Points read first stand on their own; without reward cards they follow the cash step's reach.
                if (pointsDone) { if (!roomPage && !detail.roomPoints?.room) detail.roomPoints = unverifiedMarriottRoomPoints('rates-not-reached'); }
                else if (!roomPage) detail.roomPoints = unverifiedMarriottRoomPoints('rates-not-reached');
                else if (this.pointsStop) detail.roomPoints = unverifiedMarriottRoomPoints(this.pointsStop);
                else if (Date.now() + 10000 >= pointsDeadline) detail.roomPoints = unverifiedMarriottRoomPoints('timeout');
                else await this.points(b, detail, property, index, reached, pointsDeadline, sample);
                matchPointsRooms(detail.rates, detail.roomPoints);
            }
            if (this.bytes(result) > marriottPublicPriceLimit - 512 * 1024) {
                Object.assign(detail, before, {rates: unverifiedMarriottRates('result-budget'), ...(request.roomPoints ? {roomPoints: unverifiedMarriottRoomPoints('result-budget')} : {})});
                result.attempts.noVerifiedPrice--; result.attempts.failed++;
                result.attempts.stopReason = result.attempts.attempted < selected ? 'result-budget' : 'completed';
                stop = true;
            }
        } catch (error) {
            b.stepEnd = undefined;
            outcome = error instanceof Failure ? 'failure-' + error.status : errorClass(error);
            if (!(error instanceof MarriottBudgetStop)) {
                // The operation itself stopped (cancelled, expired, terminal): the search ends.
                try { this.b.op.check(); } catch { throw error; }
                // Otherwise this property's detail failed: it fails alone.
                if (!counted) {
                    Object.assign(detail, {rates: unverifiedMarriottRates('context-changed'), ...(request.roomPoints ? {roomPoints: unverifiedMarriottRoomPoints('rates-not-reached')} : {})});
                    // `failed` counts result-budget stops only (protocol); this is a no-verified-price attempt.
                    result.attempts.attempted++; result.attempts.noVerifiedPrice++;
                } else if (request.roomPoints) detail.roomPoints = unverifiedMarriottRoomPoints('context-changed');
                failure = 'error-' + outcome;
            } else {
                // The collection ceiling was reached inside this property: it is unfinished (its
                // rates, else its points, say result-budget) and no later property is attempted.
                if (counted) { if (request.roomPoints) detail.roomPoints = unverifiedMarriottRoomPoints('result-budget'); }
                else {
                    Object.assign(detail, {rates: unverifiedMarriottRates('result-budget'), ...(request.roomPoints ? {roomPoints: unverifiedMarriottRoomPoints('result-budget')} : {})});
                    result.attempts.attempted++; result.attempts.failed++;
                }
                result.attempts.stopReason = result.attempts.attempted < selected ? 'result-budget' : 'completed';
                stop = true;
            }
        } finally {
            traceMarriott({step: 'enrich', page: index + 1, outcome, ms: Date.now() - began});
            // Each property keeps its own tab and evidence; it is closed with its detail.
            if (reached.tab) await this.close(reached.tab);
        }
        return {failure, stop};
    }
}

/** `detailTabs`: concurrent property details (default `marriottDetailTabs`). `rotation`: continue the
 * details in new operations near the command ceiling (without it the detail stops there,
 * `result-budget`). `notice`: one-line progress notices (default stderr). */
export interface MarriottConnectorOptions {timing?: MarriottTiming; detailTabs?: number; rotation?: MarriottRotation; notice?: (line: string) => void}
function priceRequest(query: HotelQuery, criteria: SearchCriteria, action: MarriottPublicPriceRequest['action']): MarriottPublicPriceRequest {
    return {source: 'marriott', profile: query.profile, action, query: {destination: query.destination, checkIn: query.checkIn, checkOut: query.checkOut, adults: query.occupancy[0]!.adults}, maxDistanceKm: criteria.maxDistanceKm ?? defaultMarriottMaxDistanceKm, name: criteria.name ?? null, brand: criteria.brand ?? null, rates: true, ...(query.payments.includes('points') ? {roomPoints: true as const} : {})};
}
const codes = {'destination-ambiguous': 'DESTINATION_AMBIGUOUS', 'selection-unverified': 'SITE_CHANGED', 'query-unverified': 'SITE_CHANGED', 'pricing-unavailable': 'PRICING_UNAVAILABLE', 'access-denied': 'ACCESS_DENIED', 'rate-limited': 'ACCESS_DENIED', challenge: 'VERIFICATION_REQUIRED', 'site-changed': 'SITE_CHANGED', 'browser-required': 'HOTEL_BROWSER_CONNECTION_REQUIRED', 'permission-required': 'MARRIOTT_PUBLIC_PERMISSION_REQUIRED', cancelled: 'HOTEL_SEARCH_CANCELLED', timeout: 'HOTEL_SEARCH_TIMEOUT', 'network-error': 'NETWORK_ERROR', 'cleanup-failed': 'HOTEL_CLEANUP_FAILED'} as const;
/** Price evidence for one ordinary Marriott search inside an already proven
 * operation (the work of `HotelRecoveryPolicy.run`). Direct results first; one
 * identical retry of an exact static shell; then the main-site form. */
export async function readMarriottConnectorPrices(op: LocalHotelOperation, query: HotelQuery, criteria: SearchCriteria = {}, options: MarriottConnectorOptions = {}): Promise<HotelPriceEvidence> {
    assertMarriottPublicQuery(query);
    validateCriteria(criteria);
    if ((criteria.maxDistanceKm ?? defaultMarriottMaxDistanceKm) > marriottMaxDistanceKm) throw new HotelError('INVALID_SEARCH', 'max-distance');
    // Collection stops before the completion reserve; the account driver's proofs use their own browser.
    const timing = options.timing ?? marriottTiming, b = new MarriottBrowser(op, timing, undefined, marriottCommandBudget.ceiling);
    b.traced = true;
    if (timing.pageGapMs) b.pacer = new MarriottPacer(timing.pageGapMs);
    const extras: RunExtras = {rotation: options.rotation, notice: options.notice};
    let request = priceRequest(query, criteria, 'search-public-prices-direct-v1'), attempt = await new MarriottSearchRun(b, request, options.detailTabs, extras).run();
    let directRetry: string | undefined, directShell: Attempt | undefined;
    if (attempt.result.status !== 'ready' && attempt.staticShell) {
        attempt = await new MarriottSearchRun(b, request, options.detailTabs, extras).run();
        directRetry = attempt.result.status === 'ready' ? 'ready' : attempt.staticShell ? 'static-shell' : attempt.result.status;
    }
    if (directRetry === 'static-shell') {
        directShell = attempt;
        request = priceRequest(query, criteria, 'search-public-prices-v1');
        attempt = await new MarriottSearchRun(b, request, options.detailTabs, extras).run();
    }
    const response = attempt.result;
    if (response.status !== 'ready') {
        const retainDirectShell = directShell !== undefined && ['site-changed', 'selection-unverified', 'timeout', 'network-error'].includes(response.status);
        const reported = retainDirectShell ? directShell! : attempt, fallback = directShell ? response : undefined, staticShell = reported.staticShell;
        const code = staticShell ? 'SITE_CHANGED' : codes[reported.result.status as keyof typeof codes];
        const d = reported.result.diagnostic, fd = fallback?.diagnostic;
        const fallbackStep = retainDirectShell && fallback ? '|fallback:' + (fd?.stage ?? fallback.status) + (fd?.selection ? `:${fd.selection.stage}:${fd.selection.reason}` : '') : '';
        const directStep = directShell && !retainDirectShell ? '|direct:static-shell' : '', retryStep = directRetry === undefined ? '' : `|direct-retry:${directRetry}`;
        const step = staticShell ? 'marriott-public-static-shell' + retryStep + fallbackStep : 'marriott-public-' + reported.result.status + (d ? `:stage=${d.stage}` : '') + retryStep + directStep;
        const error = new HotelError(code, step), page = reported.result.page;
        if (reported.result.choices.length) error.message += ' Offered choices: ' + reported.result.choices.join(' | ') + '.';
        if (!staticShell && reported.result.status === 'access-denied') error.message += ' Marriott answered the results page with its "Access Denied" page and blocks further pages for a while; no page was retried. Try again later.';
        if (staticShell) error.message += ' Marriott returned an HTTP-success document without the verified destination control or rate structures after bounded background observation. No prices or availability are claimed; repeat the search later using the connected Chrome profile.';
        if (page) {
            const r = page.readiness;
            error.message += ` Proof: destination ${page.destinationProof}; readiness ${r.destination}; wait ${r.wait}; waitMs ${r.waitMs}; passes ${r.passes}; window ${r.window ?? 'not-set'}; destinationHint ${r.destinationHint}; rateHint ${r.rateHint}.`;
            if (page.failures.length) error.message += ' Card failures: ' + page.failures.map(f => `${f.reason} ${f.count}`).join('; ') + '.';
        }
        throw error;
    }
    return normalizeMarriottPublicPrices(response, query, criteria);
}
/** `reopen`: the command's operation rotation (connector-run.ts RunParts), when it offers one. */
export interface MarriottAccountOptions extends Omit<MarriottConnectorOptions, 'rotation'> {driver?: MarriottAccountDriver; credentials?: CredentialRecovery; invocation?: import('../../connector/recovery.js').InvocationAuth; reopen?: () => Promise<LocalHotelOperation>}
/** `auth check/setup/attach/login`: the session proof and any sign-in are the policy's;
 * this supplies the Marriott driver only. */
export async function verifyMarriottAccount(operation: LocalHotelOperation, options: MarriottAccountOptions = {}): Promise<void> {
    const driver = options.driver ?? new MarriottAccountDriver(options.timing ?? marriottTiming);
    await new HotelRecoveryPolicy(operation, driver, options.credentials, options.invocation).run(async () => undefined);
}
/** One session-checked ordinary search: session proof before, retrieval, session proof after. */
export async function searchMarriottThroughConnector(operation: LocalHotelOperation, query: HotelQuery, criteria: SearchCriteria = {}, options: MarriottAccountOptions = {}): Promise<HotelResult> {
    assertMarriottPublicQuery(query);
    validateCriteria(criteria);
    if ((criteria.maxDistanceKm ?? defaultMarriottMaxDistanceKm) > marriottMaxDistanceKm) throw new HotelError('INVALID_SEARCH', 'max-distance');
    query = structuredClone(query); criteria = structuredClone(criteria);
    const driver = options.driver ?? new MarriottAccountDriver(options.timing ?? marriottTiming);
    let provedBefore = '';
    const policy = new HotelRecoveryPolicy(operation, driver, options.credentials, options.invocation);
    // A rotated search's final proof runs in the operation that replaced the original (the policy follows it).
    const follow = (policy as unknown as {follow?: (next: LocalHotelOperation) => void}).follow?.bind(policy), reopen = options.reopen;
    const rotation: MarriottRotation | undefined = reopen && follow ? {reopen: async () => { const next = await reopen(); follow(next); return next; }} : undefined;
    const evidence = await policy.run(async op => {
        provedBefore = new Date().toISOString();
        return readMarriottConnectorPrices(op, query, criteria, {...options, rotation});
    });
    const route = operation.snapshot.route as MarriottPublicRoute;
    return attestHotelResult(evidence, {method: 'same-source-session-proof', source: 'marriott', profile: query.profile, transport: {source: 'hilton', profile: route.transport.profile}, provedBefore, provedAfter: new Date().toISOString()});
}
