import {safeMarriottPropertyName, safeMarriottText, validMarriottPublicPricePage, type MarriottDestinationProof, type MarriottPriceReadiness, type MarriottPublicPricePage, type MarriottPublicProperty} from './protocol.js';
import {marriottManagedValues, normalizeMarriottPlace, type MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {ConnectorError} from '../../connector/client.js';
import {actionId, normalizeText, type DocumentHandle, type MarriottBrowser, type NodeHandle, type TabHandle} from './connector-browser.js';
import {cardSelector, parseCard, readReadiness, readResultsView} from './results-dom.js';
import {errorClass, traceMarriott} from './search-trace.js';
import {inPlaceRefusal, refusalChannelText, reloadResultsOnce} from '../../connector/reload.js';
import {refusalDiagnostic} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {pageStepMs} from '../../connector/page-budget.js';
import {tracePageShape} from './page-shape.js';
import {pageViewWindowMs, tracePageView} from './page-view.js';

/** Results page reads over the generic `dom.read` channel (results-dom.ts): the live layout of
 * 2026-10-19 no longer matches the connector's built-in `marriott.catalog`/`marriott.query-echo`
 * authorities or its hint probes. Parsing (nightly USD, mi→km, filters, coverage, pagination merge)
 * is local; effects (lazy-card scroll, Next click) are the generic `dom.scroll`/`dom.click` on dom.read nodes. */
const reference = 'https://www.marriott.com/search/availabilityCalendar.mi';
/** Time kept at the end of a page step for its snapshot after the readiness wait and rendering. */
const snapshotReserveMs = 2000;
/** Time a lazy-card render (prepare) leaves at the end of its page step for the snapshot. Live
 * 2026-10-19: prepare ran to 2 s before the step's end and the snapshot's url.observe timed out. */
const prepareReserveMs = 5000;
/** `proof`: the requested stay already verified on this document before prepare (no second url.observe). */
export interface ResultsReadOptions {label: string; maxDistanceKm: number; name: string | null; brand: string | null; responseStatus: boolean; page: number; proof?: MarriottDestinationProof; links?: Map<string, string>}
type Readiness = MarriottPriceReadiness;
const readiness = (): Readiness => ({destination: 'not-evaluated', destinationHint: null, rateHint: null, wait: 'not-needed', waitMs: 0, passes: 1});

function empty(status: MarriottPublicPricePage['status'], maxDistanceKm: number, destinationProof: MarriottDestinationProof | null, ready: Readiness, metadata: {initialResponseStatus?: number | null}): MarriottPublicPricePage {
    const stopReason = status === 'access-denied' ? 'access-denied' : status === 'rate-limited' ? 'rate-limited' : 'site-changed';
    return {...metadata, status, destinationProof, ratesParsed: false, readiness: {...ready}, properties: [], failures: [], candidateCount: 0, propertyCount: 0,
        pagination: {from: 0, to: 0, total: 0, page: 0, terminal: false, firstDistanceKm: null, lastDistanceKm: null},
        coverage: {catalog: {hotels: 0, matching: 0, withinDistance: 0, distanceUnknown: 0, extent: 'provider-pagination', stopReason}, catalogPrices: {priced: 0}, maxDistanceKm}, observedAt: Date.now()};
}
const stay = (q: MarriottPublicQuery, label: string) => ({destination: label, checkIn: q.checkIn, checkOut: q.checkOut, adults: q.adults});
/** A page whose cards were not all rendered (lazy cards left unread). */
const partial = (page: MarriottPublicPricePage) => page.candidateCount < page.pagination.to - page.pagination.from + 1;
const scrollRefusals = ['unauthorized-action', 'unauthorized-projection', 'guard-failed', 'node-replaced', 'stale-handle'];
/** The scroll target of a stalled render. Live 2026-10-19 (Tampa, 10 of 40 cards rendered): five
 * scrolls of the last card into view (block center), 1-2 s apart, rendered no further card. So
 * the first try (and the first after cards grew) is the pagination control after the cards
 * (`pager`), then the page bottom (`bottom`: the footer, block end); the last rendered card
 * stands in for an absent one. Null: nothing to scroll. */
async function scrollTarget(b: MarriottBrowser, document: DocumentHandle, stalls: number): Promise<{node: NodeHandle; block: 'center' | 'end'; kind: string} | null> {
    const first = async (selector: string) => (await b.call('dom.read', {document, selector, fields: ['node'], limit: 200})).rows.at(-1)?.node ?? null;
    const node = stalls === 0 ? await first(pagerSelector) : await first(footerSelector) ?? await first(pagerSelector);
    if (node) return {node, block: stalls === 0 ? 'center' : 'end', kind: stalls === 0 ? 'pager' : 'bottom'};
    const card = await first(cardSelector);
    return card ? {node: card, block: 'end', kind: 'card'} : null;
}
const pagerSelector = 'a.shop-pagination-next, [aria-label="NextPage"]';
const footerSelector = '[data-testid="common-static-Footer"], footer';
/** The enabled Next control (`a.shop-pagination-next`, aria-label NextPage; the live page marks the
 * last page with class `disabled`) as a dom.read node. Null: none. */
async function nextControl(b: MarriottBrowser, document: DocumentHandle): Promise<NodeHandle | null> {
    const found = await b.call('dom.read', {document, selector: 'a.shop-pagination-next, [aria-label="NextPage"]', fields: ['node', 'attributes'], attributeNames: ['class', 'aria-disabled', 'disabled'], limit: 8});
    const enabled = found.rows.filter(row => {
        const value = (name: string) => row.attributes?.find(a => a.name === name)?.value;
        return !/(?:^|\s)disabled(?:\s|$)/.test(value('class') ?? '') && value('aria-disabled') !== 'true' && value('disabled') === undefined;
    });
    return enabled[0]?.node ?? null;
}
/** Lazy cards: render the range's cards by scrolling (generic dom.scroll) while their count grows, at
 * least `hintPollMs` (1 s live) apart. Two scrolls without growth stop (`no-scroll`): the rendered
 * cards are read. Never past the page step's end less `prepareReserveMs`, so the snapshot keeps its time. */
async function prepare(b: MarriottBrowser, document: DocumentHandle, until: number): Promise<void> {
    until = Math.min(until, (b.stepEnd ?? Infinity) - prepareReserveMs);
    let scrolled = 0, polls = 0, outcome = 'expired', stalls = 0, last = -1, seen: {expected?: number; cards?: number} = {};
    const began = Date.now(), kinds = new Set<string>();
    while (Date.now() < until) {
        polls++;
        const view = await readReadiness(b, document);
        if (view.expected === null) { outcome = 'no-range'; break; }
        seen = {expected: view.expected, cards: view.cards};
        if (view.cards >= view.expected) { outcome = 'cards-ready'; break; }
        if (scrolled) stalls = view.cards > last ? 0 : stalls + 1;
        last = view.cards;
        if (stalls >= 2) { outcome = 'no-scroll'; break; }
        const target = await scrollTarget(b, document, stalls);
        if (!target) { outcome = 'no-scroll'; break; }
        try { await b.call('dom.scroll', {document, node: target.node, actionId: actionId(), block: target.block}); scrolled++; kinds.add(target.kind); }
        catch (error) { if (!(error instanceof ConnectorError) || !scrollRefusals.includes(error.code)) throw error; outcome = 'no-scroll'; break; }
        if (Date.now() + b.timing.hintPollMs >= until) break;
        await b.pause(b.timing.hintPollMs);
    }
    // `expired`/`no-scroll` with cards below expected names the unmet lazy-card render; `name` the targets scrolled.
    traceMarriott({step: 'prepare', outcome, ...seen, polls, scrolls: scrolled, ...kinds.size ? {name: [...kinds].join('.')} : {}, ms: Date.now() - began});
}
/** One strict snapshot of the current results document. */
export async function snapshotMarriottResults(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, o: ResultsReadOptions): Promise<MarriottPublicPricePage> {
    const began = Date.now(), why = {unmet: 'none'};
    try {
        const page = await snapshot(b, document, q, o, why);
        traceMarriott({step: 'snapshot', outcome: page.status, unmet: why.unmet, page: o.page, cards: page.candidateCount, priced: page.coverage.catalogPrices.priced, ms: Date.now() - began});
        return page;
    } catch (error) { traceMarriott({step: 'snapshot', outcome: 'error', code: errorClass(error), unmet: why.unmet, page: o.page, ms: Date.now() - began}); throw error; }
}
/** The requested stay: an untouched native destination echo when the connector still finds one, else
 * the document's own URL (url.observe: destination, dates, rooms, guests). */
async function stayProof(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, label: string): Promise<MarriottDestinationProof> {
    // Live 2026-10-19: the built-in `marriott.query-echo` lookup runs to its call timeout on the current
    // layout, so the stay is proven from the document's own URL only.
    return await requestedStay(b, document, q, label) ? 'verified' : 'mismatch';
}
/** `why.unmet` names the last check reached (value-free); a failed check leaves its name. */
async function snapshot(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, o: ResultsReadOptions, why: {unmet: string}): Promise<MarriottPublicPricePage> {
    const ready = readiness();
    let initialResponseStatus: number | null = null;
    const metadata = () => o.responseStatus ? {initialResponseStatus} : {};
    const fail = (status: MarriottPublicPricePage['status'], proof: MarriottDestinationProof | null = null) => empty(status, o.maxDistanceKm, proof, ready, metadata());
    why.unmet = 'results-state';
    const state = await b.fact(document, 'marriott.results-state');
    if (state === 'denied') return fail('access-denied');
    if (state === 'challenge') return fail('challenge');
    if (state === 'rate-limited') return fail('rate-limited');
    if (o.responseStatus) {
        const status = await b.fact(document, 'navigation.response-status', stay(q, o.label));
        initialResponseStatus = typeof status === 'number' ? status : null;
    }
    // Readiness: one results range and a rendered card with a cash link. Without them the page is
    // still the shell (no verified destination or rate structure yet).
    why.unmet = 'results-range';
    const view = await readResultsView(b, document);
    if (view.range === 'ambiguous') return fail('site-changed');
    if (view.range === null || !view.cards.some(card => card.cash.length > 0)) { ready.destination = 'absent'; return fail('query-unverified', 'missing'); }
    why.unmet = 'requested-stay';
    const proof = o.proof ?? await stayProof(b, document, q, o.label);
    ready.destination = proof === 'ambiguous' ? 'ambiguous' : 'visible';
    if (proof !== 'verified') return fail('query-unverified', proof);
    const {from, to, total} = view.range, pageNumber = o.page, terminal = to === total, cards = view.cards;
    why.unmet = 'range-card-count';
    if (![from, to, total].every(Number.isSafeInteger) || from < 1 || to < from || total < to || to - from + 1 > 40 || cards.length > to - from + 1) return fail('site-changed', proof);
    why.unmet = 'card-fields';
    const properties: MarriottPublicProperty[] = [], codes = new Set<string>(), names = new Set<string>(), failures = new Map<string, number>();
    const failed = (reason: string) => failures.set(reason, (failures.get(reason) ?? 0) + 1);
    let distanceUnknown = 0, matching = 0, boundaryCrossed = false, previousDistance = -1, firstDistanceKm: number | null = null, lastDistanceKm: number | null = null;
    for (const card of cards) {
        const parsed = parseCard(card);
        if (typeof parsed === 'string') { failed(parsed); continue; }
        if (codes.has(parsed.propertyCode) || names.has(normalizeText(parsed.name))) { failed('name-ambiguous'); continue; }
        codes.add(parsed.propertyCode); names.add(normalizeText(parsed.name));
        if (parsed.invalidRate) failed('invalid-rate');
        // No brand field on the live card: the brand filter matches the property name ("Courtyard by Marriott …").
        const matches = (o.name === null || normalizeText(parsed.name).includes(normalizeText(o.name))) && (o.brand === null || normalizeText(parsed.name).includes(normalizeText(o.brand)));
        if (parsed.miles === null) { if (matches) { matching++; distanceUnknown++; } continue; }
        const distanceKm = parsed.miles * 1.609344;
        if (!Number.isFinite(distanceKm) || distanceKm < previousDistance) return fail('site-changed', proof);
        previousDistance = distanceKm; firstDistanceKm ??= distanceKm; lastDistanceKm = distanceKm;
        if (matches) matching++;
        if (distanceKm > o.maxDistanceKm) { boundaryCrossed = true; continue; }
        if (!matches) continue;
        properties.push({name: parsed.name, amount: parsed.amount, reference: parsed.amount === null ? null : reference, propertyCode: parsed.propertyCode, distanceKm, sourcePage: pageNumber});
        // The card's own rates link (search flow): the property detail opens it, never a direct room URL.
        if (parsed.link) o.links?.set(parsed.propertyCode, parsed.link);
    }
    properties.sort((a, b) => a.distanceKm - b.distanceKm || a.propertyCode.localeCompare(b.propertyCode));
    why.unmet = 'page-size';
    // Unrendered lazy cards lie after the rendered ones (distance order): a crossed boundary still completes.
    const complete = boundaryCrossed || terminal && cards.length === to - from + 1;
    const page: MarriottPublicPricePage = {...metadata(), destinationProof: proof, ratesParsed: true, readiness: {...ready}, status: 'ready', properties,
        failures: [...failures].map(([reason, count]) => ({reason: reason as MarriottPublicPricePage['failures'][number]['reason'], count})), candidateCount: cards.length, propertyCount: cards.length,
        pagination: {from, to, total, page: pageNumber, terminal, firstDistanceKm, lastDistanceKm},
        coverage: {catalog: {hotels: total, matching, withinDistance: properties.length, distanceUnknown, extent: 'provider-pagination', stopReason: complete ? 'completed' : 'time-budget'}, catalogPrices: {priced: properties.filter(p => p.amount !== null).length}, maxDistanceKm: o.maxDistanceKm}, observedAt: Date.now()};
    if (new TextEncoder().encode(JSON.stringify(page)).length > 128 * 1024) return fail('site-changed', proof);
    why.unmet = 'none';
    return page;
}
const shellCandidate = (page: MarriottPublicPricePage) => page.status === 'query-unverified' && page.destinationProof === 'missing' && page.readiness.destination === 'absent' && typeof page.initialResponseStatus === 'number' && page.initialResponseStatus >= 200 && page.initialResponseStatus < 300;
export interface ResultsRead {page: MarriottPublicPricePage; document: DocumentHandle; staticShell: boolean}
/** Page 1: wait (within its 20 s page step) for a results range and a priced card, render the lazy
 * cards, snapshot, then click-only pagination. `#/N/` changes are observation only; every page is
 * reread from the tab's current document. */
export async function readMarriottResults(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, q: MarriottPublicQuery, o: ReadOptions, deadline: number): Promise<ResultsRead> {
    const outer = b.stepEnd;
    try { return await readResults(b, tab, document, q, o, deadline); } finally { b.stepEnd = outer; }
}
/** Errors whose page 1 already left its failure page-view (a reload's inner read). */
const viewedFailures = new WeakSet<object>();
/** Page 1 failed (readiness-wait error, replacement or reload refused, a timeout): one page-view record of
 * the tab's current document (tab.state; the old handle when the tab shows none). Diagnostics only:
 * never throws, never changes the outcome, its own short window after the page step. */
async function failureView(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, error: unknown, deadline: number): Promise<void> {
    try {
        if (error && typeof error === 'object') { if (viewedFailures.has(error)) return; viewedFailures.add(error); }
        let current = document;
        const outer = b.stepEnd;
        b.stepEnd = Math.min(deadline, Date.now() + pageViewWindowMs);
        try { const state = await b.call('tab.state', {tab}); if (state.document) current = state.document; } catch { /* the old handle */ } finally { b.stepEnd = outer; }
        await tracePageView(b, current, deadline);
    } catch { /* diagnostics only */ }
}
async function readResults(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, q: MarriottPublicQuery, o: ReadOptions, deadline: number): Promise<ResultsRead> {
    const progress = {paging: false};
    try { return await readPageOne(b, tab, document, q, o, deadline, progress); }
    catch (error) { if (!progress.paging) await failureView(b, tab, document, error, deadline); throw error; }
}
async function readPageOne(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, q: MarriottPublicQuery, o: ReadOptions, deadline: number, progress: {paging: boolean}): Promise<ResultsRead> {
    // Page 1 is one page step: every call in it gets the time left in its 20 s budget (MarriottBrowser.stepEnd).
    const began = Date.now(), pageEnd = Math.min(deadline, began + pageStepMs);
    // The readiness window: the page step (production) less the snapshot's reserve.
    const waitEnd = Math.min(pageEnd - snapshotReserveMs, began + (o.short ? b.timing.shortShellMs : b.timing.ordinaryShellMs));
    b.stepEnd = pageEnd;
    // Page 1 as one page step (readiness wait, render, snapshot): over 20 s is marked OVER-20s.
    const first = (outcome: string) => traceMarriott({step: 'page', page: 1, outcome, ms: Date.now() - began});
    // A page 1 that ended unverified or unpriced also leaves one value-free shape record (page-shape.ts).
    // Any page 1 that did not end ready also leaves one compact page-view record (page-view.ts, generic dom.read).
    const shape = async (end: DocumentHandle, page: MarriottPublicPricePage) => {
        if (page.status !== 'ready') await tracePageView(b, end, deadline);
        if (page.status === 'query-unverified' || page.status === 'pricing-unavailable') await tracePageShape(b, tab, end, deadline);
    };
    // Readiness wait: the live page renders its range and priced cards about 15–20 s after navigation.
    let polls = 0, seen = {range: false, cash: 0}, replaced = false, ready = false;
    const waited = (outcome: string, refusal?: unknown) => traceMarriott({step: 'shell-wait', outcome, name: o.short ? 'short' : 'ordinary', unmet: seen.range ? (seen.cash ? 'none' : 'cash-card') : seen.cash ? 'results-range' : 'range-and-cash', polls, ms: Date.now() - began, ...refusal ? {channel: refusalChannelText(refusal)} : {}});
    for (;;) {
        polls++;
        try {
            const view = await readReadiness(b, document); seen = {range: view.range, cash: view.cash};
            if (view.ready) { ready = true; break; }
            // A refusal page (denied, challenge, rate limit) is reported by the snapshot now.
            if (['denied', 'challenge', 'rate-limited'].includes(String(await b.fact(document, 'marriott.results-state')))) break;
        }
        catch (error) {
            // Live (0.3 r3): while a direct HTTP-success shell is observed, the site may replace it with a
            // ready document at the same URL. Adopt only that exact ready replacement.
            if (!o.short || !(error instanceof ConnectorError) || !['document-changed', 'stale-handle'].includes(error.code)) { waited('error', error); throw error; }
            const replacement = await adoptReplacement(b, tab, document, q, o.label, Math.min(deadline, Date.now() + b.timing.navigationMs));
            waited(replacement ? 'replacement' : 'replacement-refused', error);
            if (!replacement) {
                // Live: no replacement appears because the refused document is the same one, its URL
                // rewritten in place (connector/reload.ts). One reload at the direct results URL of
                // the requested stay; the new document's own URL must verify the stay, then page 1
                // is read from the start without a further reload.
                const href = o.reload, old = document;
                const reloaded = href && inPlaceRefusal(error) ? await reloadResultsOnce(async () => { await b.load(); return b.call('tab.navigate', {tab, route: 'marriott.search', href, actionId: actionId()}); },
                    windowMs => adoptReplacement(b, tab, old, q, o.label, Math.min(deadline, Date.now() + windowMs)), deadline - Date.now()) : null;
                if (href) traceMarriott({step: 'shell-wait', outcome: reloaded ? 'reload' : 'reload-refused', ms: Date.now() - began});
                if (!reloaded) throw error;
                // The reloaded page 1 leaves its own failure page-view.
                progress.paging = true;
                return readResults(b, tab, reloaded, q, {...o, reload: undefined}, deadline);
            }
            document = replacement; replaced = true;
            continue;
        }
        if (Date.now() + b.timing.hintPollMs >= waitEnd) break;
        await b.pause(b.timing.hintPollMs);
    }
    waited(ready ? 'ready' : 'expired');
    // The URL is final once the results are ready: the stay is verified first, so a slow lazy-card
    // render can never starve its proof (live 2026-10-19: url.observe timed out after prepare).
    const proof = ready ? await stayProof(b, document, q, o.label) : undefined;
    if (proof === 'verified') await prepare(b, document, Math.min(waitEnd, Date.now() + b.timing.prepareMs));
    let page = await snapshotMarriottResults(b, document, q, {...o, responseStatus: true, page: 1, proof});
    const waitMs = Math.min(120000, Date.now() - began);
    page = replaced ? {...page, documentRead: 'replacement'}
        : polls > 1 ? {...page, readiness: {...page.readiness, destinationHint: seen.range, rateHint: seen.cash > 0, wait: ready ? 'hints-ready' : 'expired', waitMs, passes: 2, window: o.short && !seen.range && !seen.cash ? 'short' : 'ordinary'}} : page;
    if (!validMarriottPublicPricePage(page)) throw new ConnectorError('invalid-result');
    const staticShell = o.short && !ready && !seen.range && !seen.cash && shellCandidate(page);
    first(staticShell ? 'static-shell' : page.status);
    await shape(document, page);
    progress.paging = true;
    return paginate(b, tab, document, page, q, o, deadline, staticShell);
}
/** The tab's current document when it is a different, ready results document
 * for the original requested stay: destination, dates, rooms and occupancy in
 * its own URL agree with the request (0.3 matchesMarriottRequestedUrl), read
 * identically twice. Its catalog echoes are then checked against that URL. */
async function adoptReplacement(b: MarriottBrowser, tab: TabHandle, old: DocumentHandle, q: MarriottPublicQuery, label: string, until: number): Promise<DocumentHandle | null> {
    try {
        const state = await b.ready(tab, until, old, resultsRead);
        if (state.route !== 'marriott.search' || !state.document) return null;
        return await requestedStay(b, state.document, q, label) ? state.document : null;
    } catch (error) { if (error instanceof ConnectorError && ['timeout', 'document-changed', 'stale-handle'].includes(error.code)) return null; throw error; }
}
/** Read readiness for a results document: interactive suffices on the search route; a
 * complete document elsewhere is still returned for the caller's route check. */
export const resultsRead = {read: 'marriott.search', other: 'complete'} as const;
/** Bounded read settling for the requested-stay check of an already requested navigation: the
 * page's URL may lag the document the connector confirmed. Only observations repeat, within
 * `until` (the caller's existing window); nothing navigates or clicks again. */
export async function settledRequestedStay(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, label: string, until: number): Promise<boolean> {
    for (;;) {
        try { if (await requestedStay(b, document, q, label)) return true; }
        catch (error) { if (!(error instanceof ConnectorError) || !['document-changed', 'unauthorized-origin'].includes(error.code)) throw error; }
        if (Date.now() + b.timing.pollMs >= until) return false;
        await b.pause(b.timing.pollMs);
    }
}
const sameProbeRefusal = (error: unknown) => error instanceof ConnectorError && refusalDiagnostic(error.code, error.diagnostic)?.pageCheck === 'same-probe';
/** matchesMarriottRequestedUrl over the browser-observed public URL projection. */
export async function requestedStay(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, label: string): Promise<boolean> {
    const observe = () => b.call('url.observe', {document, source: 'current-document'});
    let observed: Awaited<ReturnType<typeof observe>>;
    // Live 2026-10-19: a ready results document answered url.observe once with `document-changed`
    // (pageCheck same-probe) and the same document 0.3 s later: one retry after a short pause.
    try { observed = await observe(); }
    catch (error) { if (!sameProbeRefusal(error)) throw error; await b.pause(2 * b.timing.pollMs); observed = await observe(); }
    const values = new Map<string, string[]>();
    for (const cell of observed.public) values.set(cell.key, [...values.get(cell.key) ?? [], cell.value]);
    const one = (key: string) => values.get(key)?.length === 1 ? values.get(key)![0]! : undefined;
    return observed.route === 'marriott.search' && normalizeMarriottPlace(one('destinationAddress.destination') ?? '') === normalizeMarriottPlace(label) && Object.entries(marriottManagedValues(q)).every(([key, value]) => one(key) === value);
}
/** `reload`: the registered direct results URL of the requested stay, for the one reload after an
 * in-place rewrite of the shell (direct searches only). */
type ReadOptions = Omit<ResultsReadOptions, 'responseStatus' | 'page'> & {short: boolean; stopAtPage?: number; reload?: string};
/** Click-only pagination. A stop is reported as what it was: the time budget
 * only when time ran out; an unreadable Next control or a next page that never
 * arrived is `site-changed`. */
async function paginate(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, page: MarriottPublicPricePage, q: MarriottPublicQuery, o: ReadOptions, deadline: number, staticShell: boolean): Promise<ResultsRead> {
    if (page.status !== 'ready' || page.coverage.catalog.stopReason === 'completed') return {page, document, staticShell};
    const pages = [page];
    let current = document, stop: 'time-budget' | 'site-changed' = 'time-budget';
    while (pages.at(-1)!.coverage.catalog.stopReason !== 'completed' && (o.stopAtPage === undefined || pages.at(-1)!.pagination.page < o.stopAtPage)) {
        // Next loads a page (paced): the step starts once it may.
        await b.paceReady();
        const previous = pages.at(-1)!, number = previous.pagination.page + 1, began = Date.now();
        b.stepEnd = Math.min(deadline, began + pageStepMs);
        let polls = 0, unmet = 'none';
        const step = (outcome: string) => traceMarriott({step: 'page', page: number, outcome, unmet, polls, ms: Date.now() - began});
        if (Date.now() + 10000 >= deadline) { stop = 'time-budget'; step('time-budget'); break; }
        // A terminal page that left lazy cards unrendered: nothing further to page to.
        if (previous.pagination.terminal) { stop = 'site-changed'; unmet = 'cards-unrendered'; step('terminal'); break; }
        // The enabled Next control (`.shop-pagination-next`, aria-label NextPage), clicked through the
        // generic dom.click on its dom.read node. A refusal stops at the pages read.
        let next: NodeHandle | null;
        try { next = await nextControl(b, current); }
        catch (error) { if (!(error instanceof ConnectorError) || !['document-changed', 'stale-handle', 'unauthorized-origin'].includes(error.code)) throw error; next = null; }
        if (!next) { stop = 'site-changed'; unmet = 'next-control'; step('no-next'); break; }
        await b.load();
        try { await b.call('dom.click', {document: current, node: next, actionId: actionId()}); }
        catch (error) { if (!(error instanceof ConnectorError) || !scrollRefusals.includes(error.code)) throw error; stop = 'site-changed'; unmet = 'next-click-refused'; step('no-next'); break; }
        const until = Math.min(deadline - 8500, Date.now() + b.timing.navigationMs);
        let read: MarriottPublicPricePage | null = null;
        while (Date.now() < until) {
            polls++;
            await b.pause(b.timing.pollMs);
            const state = await b.call('tab.state', {tab});
            // A read: the connector-proven interactive document suffices; range progression decides.
            if (!state.document || (state.ready !== 'complete' && state.ready !== 'interactive') || state.route !== 'marriott.search') { unmet = state.route !== 'marriott.search' ? 'route' : 'tab-ready'; continue; }
            current = state.document;
            try {
                // Render and read only once the range advanced: the old page's cards are never scrolled.
                const view = await readReadiness(b, current);
                if (!view.ready || view.from !== previous.pagination.to + 1) { unmet = view.ready ? 'range-advance' : 'readiness'; continue; }
                const proof = await stayProof(b, current, q, o.label);
                if (proof === 'verified') await prepare(b, current, Math.min(until, Date.now() + b.timing.prepareMs));
                const candidate = await snapshotMarriottResults(b, current, q, {...o, responseStatus: false, page: number, proof});
                // The range may advance before the cards are replaced: earlier (nearer) cards are still the old page's.
                const advanced = candidate.status === 'ready' && candidate.pagination.from === previous.pagination.to + 1 && candidate.pagination.total === previous.pagination.total;
                const fresh = previous.pagination.lastDistanceKm === null || candidate.pagination.firstDistanceKm === null || candidate.pagination.firstDistanceKm >= previous.pagination.lastDistanceKm;
                if (advanced && fresh) { read = candidate; break; }
                unmet = candidate.status !== 'ready' ? 'snapshot-' + candidate.status : advanced ? 'cards-stale' : 'range-advance';
            } catch (error) { if (!(error instanceof ConnectorError) || !['document-changed', 'stale-handle', 'unauthorized-origin'].includes(error.code)) throw error; unmet = 'context-changed'; }
        }
        if (!read) { stop = until >= deadline - 8500 ? 'time-budget' : 'site-changed'; step('not-arrived'); break; }
        step('read');
        pages.push(read);
    }
    // Completed only when no earlier page left lazy cards unread.
    const last = pages.at(-1)!, gaps = pages.slice(0, -1).some(partial), stopReason = last.coverage.catalog.stopReason === 'completed' ? (gaps ? 'site-changed' : 'completed') : stop;
    if (pages.length === 1) {
        page = {...page, coverage: {...page.coverage, catalog: {...page.coverage.catalog, stopReason}}};
    } else {
        const properties = pages.flatMap(value => value.properties), failures = new Map<string, number>();
        for (const value of pages) for (const failure of value.failures) failures.set(failure.reason, (failures.get(failure.reason) ?? 0) + failure.count);
        page = {...last, properties, failures: [...failures].map(([reason, count]) => ({reason: reason as MarriottPublicPricePage['failures'][number]['reason'], count})),
            candidateCount: pages.reduce((sum, value) => sum + value.candidateCount, 0), propertyCount: pages.reduce((sum, value) => sum + value.propertyCount, 0),
            coverage: {...last.coverage, catalog: {...last.coverage.catalog, matching: pages.reduce((sum, value) => sum + value.coverage.catalog.matching, 0), withinDistance: properties.length, distanceUnknown: pages.reduce((sum, value) => sum + value.coverage.catalog.distanceUnknown, 0), stopReason}, catalogPrices: {priced: properties.filter(property => property.amount !== null).length}}};
    }
    if (!validMarriottPublicPricePage(page)) throw new ConnectorError('invalid-result');
    return {page, document: current, staticShell};
}
