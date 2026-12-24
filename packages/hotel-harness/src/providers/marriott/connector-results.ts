import {validMarriottPublicPricePage, type MarriottDestinationProof, type MarriottPriceReadiness, type MarriottPublicPricePage, type MarriottPublicProperty} from './protocol.js';
import {marriottManagedValues, normalizeMarriottPlace, type MarriottPublicQuery} from './site.js';
import {ConnectorError} from '../../connector/client.js';
import {actionId, normalizeText, type DocumentHandle, type MarriottBrowser, type NodeHandle, type TabHandle} from './connector-browser.js';
import type {VisibilityState} from '../../../../browser-extension/src/primitives/wire.js';
import {sampleVisibility} from './read-visibility.js';
import {cardMiles, cardSelector, linkCounts, parseCard, readLinkCounts, readReadiness, readResultsView, type DomCard} from './results-dom.js';
import {trace} from '../../../../domain_api/request-trace.js';
import {errorClass, traceMarriott} from './search-trace.js';
import {inPlaceRefusal, refusalChannelText, reloadResultsOnce} from '../../connector/reload.js';
import {refusalDiagnostic} from '../../connector/compat/legacy-contract.js';
import {pageSeams} from '../../connector/page-budget.js';
import {tracePageShape} from './page-shape.js';
import {pageViewWindowMs, tracePageView} from './page-view.js';

/** Results page reads over the generic `dom.read` channel (results-dom.ts): the live layout of
 * 2026-10-19 no longer matches the connector's built-in `marriott.catalog`/`marriott.query-echo`
 * authorities or its hint probes. Parsing (nightly USD, mi→km, filters, coverage, pagination merge)
 * is local; effects (lazy-card scroll, Next click) are the generic `dom.scroll`/`dom.click` on dom.read nodes. */
const reference = 'https://www.marriott.com/search/availabilityCalendar.mi';
/** The longest the page-visibility read of page 1 may take (within the page step's end). */
const visibilityReadMs = 2000;
/** Time kept at the end of a page step for its snapshot after the readiness wait and rendering. */
const snapshotReserveMs = 2000;
/** `proof`: the requested stay already verified on this document (no second url.observe). */
export interface ResultsReadOptions {label: string; maxDistanceKm: number; name: string | null; brand: string | null; responseStatus: boolean; page: number; proof?: MarriottDestinationProof; cards?: Map<string, DomCard>}
/** Page 1's readiness wait ran out (live r9, r9b: no range or card in 17 s, where r7 and r8 were ready
 * in 6 s): one value-free record of what the wait saw. `replacements`, the documents adopted at a URL
 * change, the first after `first-replacement-ms`. Diagnostics only: sends nothing. */
function traceWait(polls: number, seen: {range: boolean; cash: number}, replacements: number, firstReplacementMs: number | undefined, waitMs: number): void {
    trace({source: 'marriott', operation: 'search', stage: 'read', step: 'results-wait', phase: 'point', cause: 'expired', counts: {polls, 'wait-ms': waitMs, range: seen.range ? 1 : 0, cash: seen.cash, replacements,
        ...firstReplacementMs === undefined ? {} : {'first-replacement-ms': firstReplacementMs}}});
}
type Readiness = MarriottPriceReadiness;
const readiness = (): Readiness => ({destination: 'not-evaluated', destinationHint: null, rateHint: null, wait: 'not-needed', waitMs: 0, passes: 1});

function empty(status: MarriottPublicPricePage['status'], maxDistanceKm: number, destinationProof: MarriottDestinationProof | null, ready: Readiness, metadata: {initialResponseStatus?: number | null}): MarriottPublicPricePage {
    const stopReason = status === 'access-denied' ? 'access-denied' : status === 'rate-limited' ? 'rate-limited' : 'site-changed';
    return {...metadata, status, destinationProof, ratesParsed: false, readiness: {...ready}, properties: [], failures: [], candidateCount: 0, propertyCount: 0,
        pagination: {from: 0, to: 0, total: 0, page: 0, terminal: false, firstDistanceKm: null, lastDistanceKm: null},
        coverage: {catalog: {hotels: 0, matching: 0, withinDistance: 0, distanceUnknown: 0, extent: 'provider-pagination', stopReason}, catalogPrices: {priced: 0}, maxDistanceKm}, observedAt: Date.now()};
}
const stay = (q: MarriottPublicQuery, label: string) => ({destination: label, checkIn: q.checkIn, checkOut: q.checkOut, adults: q.adults});
/** Lazy cards: the last rendered card scrolled into view while the count grows (about 1 s apart),
 * until every card of the range rendered, two scrolls added none, or `until`. The work tab opens at the
 * default placement (tab-placement.ts); live 2026-10-21 the cards rendered as the visible tab of its own
 * window, and in a hidden tab before that build no scroll rendered a card. */
async function renderCards(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, until: number): Promise<number> {
    const began = Date.now();
    let stalls = 0, last = -1, scrolls = 0, rounds = 0, view = await readReadiness(b, document);
    while (view.expected !== null && view.cards < view.expected && stalls < 2 && Date.now() + b.timing.hintPollMs < until) {
        await sampleVisibility(b, tab, {operation: 'search', round: rounds++, cards: view.cards}, until);
        stalls = view.cards > last ? 0 : stalls + 1;
        last = view.cards;
        const node = (await b.call('dom.read', {document, selector: cardSelector, fields: ['node'], limit: 200})).rows.at(-1)?.node;
        if (!node) break;
        try { await b.call('dom.scroll', {document, node: node as NodeHandle, actionId: actionId(), block: 'end'}); scrolls++; }
        catch (error) { if (!(error instanceof ConnectorError)) throw error; break; }
        await b.pause(b.timing.hintPollMs);
        view = await readReadiness(b, document);
    }
    traceMarriott({step: 'prepare', cards: view.cards, expected: view.expected ?? 0, scrolls, ms: Date.now() - began});
    // Diagnostics only: which rendered cards carry a hotel page link (a refused read records nothing).
    try { trace({source: 'marriott', operation: 'search', stage: 'read', step: 'prepare-links', phase: 'point', counts: await readLinkCounts(b, document)}); }
    catch (error) { if (!(error instanceof ConnectorError)) throw error; }
    return rounds;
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
    trace({source: 'marriott', operation: 'search', stage: 'read', step: 'snapshot-links', phase: 'point', counts: {...linkCounts(view.cards), page: o.page}});
    if (view.range === 'ambiguous') return fail('site-changed');
    if (view.range === null || !view.cards.some(card => card.cash.length > 0)) { ready.destination = 'absent'; return fail('query-unverified', 'missing'); }
    why.unmet = 'requested-stay';
    const proof = o.proof ?? (await requestedStay(b, document, q, o.label) ? 'verified' : 'mismatch');
    ready.destination = proof === 'ambiguous' ? 'ambiguous' : 'visible';
    if (proof !== 'verified') return fail('query-unverified', proof);
    const {from, to, total} = view.range, pageNumber = o.page, terminal = to === total, cards = view.cards;
    why.unmet = 'range-card-count';
    if (![from, to, total].every(Number.isSafeInteger) || from < 1 || to < from || total < to || to - from + 1 > 40 || cards.length > to - from + 1) return fail('site-changed', proof);
    why.unmet = 'card-fields';
    const properties: MarriottPublicProperty[] = [], codes = new Set<string>(), names = new Set<string>(), failures = new Map<string, number>();
    const failed = (reason: string) => failures.set(reason, (failures.get(reason) ?? 0) + 1);
    let distanceUnknown = 0, matching = 0, boundaryCrossed = false, previousDistance = -1, firstDistanceKm: number | null = null, lastDistanceKm: number | null = null;
    // Diagnostics (live 2026-12-22: 40 cards drawn, 38 returned, the cause not traced): one value-free record
    // per card left out, with its reason, page position and public hotel code, and which fields it showed.
    const dropped = (card: DomCard, index: number, reason: string) => trace({source: 'marriott', operation: 'search', stage: 'read', step: 'card-dropped', phase: 'point',
        cause: `${reason}.${card.code?.toLowerCase() ?? 'no-code'}`, counts: {page: pageNumber, position: index + 1, name: card.name ? 1 : 0, cash: card.cash.length, distance: cardMiles(card.text) === null ? 0 : 1, reviews: card.reviews ? 1 : 0}});
    for (const [index, card] of cards.entries()) {
        const parsed = parseCard(card);
        if (typeof parsed === 'string') { failed(parsed); dropped(card, index, parsed); continue; }
        if (codes.has(parsed.propertyCode) || names.has(normalizeText(parsed.name))) { failed('name-ambiguous'); dropped(card, index, 'duplicate'); continue; }
        codes.add(parsed.propertyCode); names.add(normalizeText(parsed.name));
        if (parsed.invalidRate) failed('invalid-rate');
        // No brand field on the live card: the brand filter matches the property name ("Courtyard by Marriott …").
        const matches = (o.name === null || normalizeText(parsed.name).includes(normalizeText(o.name))) && (o.brand === null || normalizeText(parsed.name).includes(normalizeText(o.brand)));
        if (parsed.miles === null) { if (matches) { matching++; distanceUnknown++; } dropped(card, index, 'distance-unknown'); continue; }
        const distanceKm = parsed.miles * 1.609344;
        if (!Number.isFinite(distanceKm) || distanceKm < previousDistance) return fail('site-changed', proof);
        previousDistance = distanceKm; firstDistanceKm ??= distanceKm; lastDistanceKm = distanceKm;
        if (matches) matching++;
        if (distanceKm > o.maxDistanceKm) { boundaryCrossed = true; dropped(card, index, 'beyond-distance'); continue; }
        if (!matches) { dropped(card, index, 'not-matching'); continue; }
        properties.push({name: parsed.name, amount: parsed.amount, reference: parsed.amount === null ? null : reference, propertyCode: parsed.propertyCode, distanceKm, sourcePage: pageNumber});
        // The card as shown (layered search: its price, fee and distance wording and hotel link).
        o.cards?.set(parsed.propertyCode, card);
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
/** `expired`: the readiness wait ran out before the results were ready. `visibility`: the page's own
 * visibilityState, read only when page 1 ended not ready or with fewer cards than its range. */
export interface ResultsRead {page: MarriottPublicPricePage; document: DocumentHandle; staticShell: boolean; expired?: boolean; visibility?: VisibilityState}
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
    const began = Date.now(), pageEnd = Math.min(deadline, began + pageSeams.stepMs);
    // The readiness window: the page step (production) less the snapshot's reserve.
    const waitEnd = Math.min(pageEnd - snapshotReserveMs, began + (o.short ? b.timing.shortShellMs ?? pageSeams.stepMs : b.timing.ordinaryShellMs));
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
    let polls = 0, seen = {range: false, cash: 0}, replaced = false, ready = false, replacements = 0, firstReplacementMs: number | undefined;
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
            document = replacement; replaced = true; replacements++; firstReplacementMs ??= Date.now() - began;
            continue;
        }
        if (Date.now() + b.timing.hintPollMs >= waitEnd) break;
        await b.pause(b.timing.hintPollMs);
    }
    waited(ready ? 'ready' : 'expired');
    if (!ready) traceWait(polls, seen, replacements, firstReplacementMs, Date.now() - began);
    // The URL is final once the results are ready: the stay is verified first, so a slow lazy-card
    // render can never starve its proof (live 2026-10-19: url.observe timed out after prepare).
    const proof = ready ? await requestedStay(b, document, q, o.label) ? 'verified' as const : 'mismatch' as const : undefined;
    const rounds = proof === 'verified' ? await renderCards(b, tab, document, pageEnd - snapshotReserveMs - 1000) : 0;
    let page = await snapshotMarriottResults(b, document, q, {...o, responseStatus: true, page: 1, proof});
    // Marriott renders its lazy cards only in a visible page (live 2026-10-21; r1 2026-12-20 IHG and
    // Hilton in hidden tabs): a page 1 not ready, or ready with fewer cards than its range, records the
    // page's visibility once (value-free), and the caller reports a hidden unrendered page as such.
    // The read is part of page 1's step: at most 2 s and never past its end. With no time left it is
    // skipped, and the page keeps the outcome it has without it (an unrendered page then times out).
    const size = page.pagination.to - page.pagination.from + 1, visibilityMs = Math.min(visibilityReadMs, pageEnd - Date.now());
    // The same read is the cards' end sample (read-visibility.ts), taken on every page 1.
    const ended = await sampleVisibility(b, tab, {operation: 'search', round: rounds, cards: page.candidateCount, end: true}, Date.now() + visibilityMs) as VisibilityState;
    const visibility = (!ready || page.status === 'ready' && page.candidateCount < size) && visibilityMs >= 1 ? ended : undefined;
    if (visibility) trace({source: 'marriott', operation: 'search', stage: 'read', step: 'results-visibility', phase: 'point', cause: visibility, counts: {cards: page.candidateCount, expected: ready ? size : 0}});
    const waitMs = Math.min(120000, Date.now() - began);
    page = replaced ? {...page, documentRead: 'replacement'}
        : polls > 1 ? {...page, readiness: {...page.readiness, destinationHint: seen.range, rateHint: seen.cash > 0, wait: ready ? 'hints-ready' : 'expired', waitMs, passes: 2, window: o.short && !seen.range && !seen.cash ? 'short' : 'ordinary'}} : page;
    if (!validMarriottPublicPricePage(page)) throw new ConnectorError('invalid-result');
    const staticShell = o.short && !ready && !seen.range && !seen.cash && shellCandidate(page);
    first(staticShell ? 'static-shell' : page.status);
    await shape(document, page);
    return {page, document, staticShell, expired: !ready, ...visibility ? {visibility} : {}};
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
type ReadOptions = Omit<ResultsReadOptions, 'responseStatus' | 'page'> & {short: boolean; reload?: string};
