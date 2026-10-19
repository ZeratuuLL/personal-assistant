import {safeMarriottPropertyName, safeMarriottText, validMarriottPublicPricePage, type MarriottDestinationProof, type MarriottPriceReadiness, type MarriottPublicPricePage, type MarriottPublicProperty} from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import {marriottManagedValues, normalizeMarriottPlace, type MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {ConnectorError} from '../../connector/client.js';
import {actionId, normalizeText, type DocumentHandle, type MarriottBrowser, type NodeHandle, type Rows, type TabHandle} from './connector-browser.js';
import {errorClass, traceMarriott} from './search-trace.js';
import {inPlaceRefusal, refusalChannelText, reloadResultsOnce} from '../../connector/reload.js';
import {pageStepMs} from '../../connector/page-budget.js';
import {tracePageShape} from './page-shape.js';
import {pageViewWindowMs, tracePageView} from './page-view.js';

/** Port of 0.3 `results-page.ts` collect/prepare and the tab adapter's
 * pagination over `marriott.catalog`, `marriott.query-echo` and
 * `marriott.pagination` reads. Parsing (nightly USD, mi→km, filters,
 * coverage, pagination merge) is local; page authority is the connector's. */
const range = /^(\d+)\s*[-–]\s*(\d+)\s+of\s+(\d+)\s+Results$/i;
const nightly = (s: string): number | null => { const m = s.match(/^((?:[1-9]\d{0,5}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{2})?)\s*USD\s*\/\s*Night$/i); if (!m) return null; const v = Number(m[1]!.replace(/,/g, '')); return v > 0 && v <= 100000 ? v : null; };
const distanceSelectors = ['.distance-section span.distance-value', '.reviews-distance-container span.distance-value'];
const reference = 'https://www.marriott.com/search/availabilityCalendar.mi';
export interface ResultsReadOptions {label: string; maxDistanceKm: number; name: string | null; brand: string | null; responseStatus: boolean; page: number}
type Readiness = MarriottPriceReadiness;
const readiness = (): Readiness => ({destination: 'not-evaluated', destinationHint: null, rateHint: null, wait: 'not-needed', waitMs: 0, passes: 1});

function empty(status: MarriottPublicPricePage['status'], maxDistanceKm: number, destinationProof: MarriottDestinationProof | null, ready: Readiness, metadata: {initialResponseStatus?: number | null}): MarriottPublicPricePage {
    const stopReason = status === 'access-denied' ? 'access-denied' : status === 'rate-limited' ? 'rate-limited' : 'site-changed';
    return {...metadata, status, destinationProof, ratesParsed: false, readiness: {...ready}, properties: [], failures: [], candidateCount: 0, propertyCount: 0,
        pagination: {from: 0, to: 0, total: 0, page: 0, terminal: false, firstDistanceKm: null, lastDistanceKm: null},
        coverage: {catalog: {hotels: 0, matching: 0, withinDistance: 0, distanceUnknown: 0, extent: 'provider-pagination', stopReason}, catalogPrices: {priced: 0}, maxDistanceKm}, observedAt: Date.now()};
}
const stay = (q: MarriottPublicQuery, label: string) => ({destination: label, checkIn: q.checkIn, checkOut: q.checkOut, adults: q.adults});
async function catalogRows(b: MarriottBrowser, document: DocumentHandle, selectors: string[], fields: ('text' | 'node' | 'attributes')[], extra: {root?: NodeHandle; structured?: 'marriott.property'} = {}): Promise<Rows> {
    return b.rows({document, authority: 'marriott.catalog', selectors, fields, ...extra});
}
async function rangeOf(b: MarriottBrowser, document: DocumentHandle): Promise<RegExpMatchArray | null | 'ambiguous'> {
    // Nested copies of one range text count once (Marriott e50a232); two
    // different ranges are ambiguous.
    const texts = new Set((await catalogRows(b, document, ['span', 'div', 'p'], ['text'])).map(row => row.text ?? '').filter(text => range.test(text)));
    return texts.size === 0 ? null : texts.size === 1 ? [...texts][0]!.match(range) : 'ambiguous';
}
/** 0.3 marriottPrepareResultsPage: wait for lazy cards only when a range gives
 * an expected count; scroll at most one viewport per step, then restore the top. */
async function prepare(b: MarriottBrowser, document: DocumentHandle, until: number): Promise<void> {
    let scrolled = 0, polls = 0, outcome = 'expired', seen: {expected?: number; cards?: number; shells?: number} = {};
    const began = Date.now();
    while (Date.now() < until) {
        polls++;
        const found = await rangeOf(b, document);
        if (found === null || found === 'ambiguous') { outcome = found === null ? 'no-range' : 'range-ambiguous'; break; }
        const expected = Number(found[2]) - Number(found[1]) + 1;
        const cards = await catalogRows(b, document, ['.property-card'], ['text', 'node']);
        const shells = cards.filter(row => row.text === '');
        seen = {expected, cards: cards.length, shells: shells.length};
        if (cards.length >= expected && shells.length === 0) { outcome = 'cards-ready'; break; }
        const target = shells[0]?.node ?? cards.at(-1)?.node;
        if (target) { await b.call('document.scroll', {document, node: target, authority: 'marriott.catalog', actionId: actionId(), block: 'center', guards: []}); scrolled++; }
        await b.pause(Math.min(4 * b.timing.pollMs, Math.max(1, until - Date.now())));
    }
    const first = scrolled ? (await catalogRows(b, document, ['.property-card'], ['node']))[0]?.node : undefined;
    for (let i = 0; first && i < scrolled; i++) await b.call('document.scroll', {document, node: first, authority: 'marriott.catalog', actionId: actionId(), block: 'start', guards: []});
    // `expired` with cards below expected or shells left names the unmet lazy-card wait.
    traceMarriott({step: 'prepare', outcome, ...seen, polls, scrolls: scrolled, ms: Date.now() - began});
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
    // Destination proof: the untouched native destination echo (never a written control).
    why.unmet = 'destination-echo';
    const echoes = await b.rows({document, authority: 'marriott.query-echo', selectors: ['input', 'button'], fields: ['echo']});
    const destinations = echoes.filter(row => row.echo?.id === 'marriott.destination');
    if (destinations.length !== 1) {
        ready.destination = destinations.length > 1 ? 'ambiguous' : 'absent';
        return fail('query-unverified', destinations.length > 1 ? 'ambiguous' : 'missing');
    }
    const value = destinations[0]!.echo!.value;
    ready.destination = value.trim() === '' ? 'visible-empty' : 'visible';
    const proof: MarriottDestinationProof = value.trim() === '' ? 'missing' : !safeMarriottText(value, 160) ? 'unsafe' : normalizeMarriottPlace(value) !== normalizeMarriottPlace(q.destination) ? 'mismatch' : 'verified';
    if (proof !== 'verified') return fail('query-unverified', proof);
    why.unmet = 'catalog-cards';
    let cards: Rows;
    try { cards = await catalogRows(b, document, ['.property-card'], ['node'], {structured: 'marriott.property'}); }
    catch (error) { if (error instanceof ConnectorError && error.code === 'unauthorized-projection') return fail('site-changed', proof); throw error; }
    // Every catalog row passed `correlated-public-query`: the stay and guest
    // echoes agree with the pinned query. No rows means it did not.
    if (!cards.length) return fail(echoes.some(row => row.echo?.id === 'marriott.dates') ? 'site-changed' : 'query-unverified', proof);
    why.unmet = 'range-or-sort';
    const found = await rangeOf(b, document);
    const buttons = await catalogRows(b, document, ['button'], ['text', 'attributes']);
    const sorts = buttons.filter(row => row.text === 'Distance' && row.attributes?.some(a => a.name === 'aria-label' && a.value === 'Sort by options: Distance dropdown'));
    if (!found || found === 'ambiguous' || sorts.length !== 1) return fail('site-changed', proof);
    const from = Number(found[1]), to = Number(found[2]), total = Number(found[3]), pageNumber = o.page, terminal = to === total;
    why.unmet = 'range-card-count';
    if (![from, to, total].every(Number.isSafeInteger) || from < 1 || to < from || total < to || to - from + 1 > 40 || cards.length !== to - from + 1) return fail('site-changed', proof);
    const names = new Map<string, number>();
    for (const row of buttons) if (row.text && row.text !== 'Go To Details opens in New window') names.set(normalizeText(row.text), (names.get(normalizeText(row.text)) ?? 0) + 1);
    why.unmet = 'card-fields';
    const properties: MarriottPublicProperty[] = [], seen = new Set<string>(), failures = new Map<string, number>();
    let distanceUnknown = 0, matching = 0, boundaryCrossed = false, previousDistance = -1, firstDistanceKm: number | null = null, lastDistanceKm: number | null = null;
    for (const card of cards) {
        const cell = (field: string) => card.structured?.cells.find(c => c.path.length === 1 && c.path[0] === field)?.value;
        const hotelName = cell('hotelName'), brand = cell('brand'), marsha = cell('marshacode'), lat = cell('lat'), long = cell('long');
        if (typeof hotelName !== 'string' || !safeMarriottPropertyName(hotelName) || typeof brand !== 'string' || !safeMarriottText(brand, 120) || typeof marsha !== 'string' || !/^[A-Z0-9]{3,10}$/.test(marsha) || typeof lat !== 'number' || typeof long !== 'number' || seen.has(marsha)) return fail('site-changed', proof);
        seen.add(marsha);
        const texts = (await catalogRows(b, document, ['button', 'a', ...distanceSelectors], ['text'], {root: card.node!})).map(row => row.text ?? '');
        if (texts.filter(text => normalizeText(text) === normalizeText(hotelName)).length !== 1 || names.get(normalizeText(hotelName)) !== 1) return fail('site-changed', proof);
        const distances = texts.filter(text => /\bmi from destination$/.test(text)), distanceMatch = distances.length === 1 ? distances[0]!.match(/^([0-9]+(?:\.[0-9]+)?) mi from destination$/) : null;
        const matches = (o.name === null || normalizeText(hotelName).includes(normalizeText(o.name))) && (o.brand === null || normalizeText(brand).includes(normalizeText(o.brand)));
        for (const text of texts) if (nightly(text) === null && /USD|\/\s*Night/i.test(text)) failures.set('invalid-rate', (failures.get('invalid-rate') ?? 0) + 1);
        if (!distanceMatch) { if (matches) { matching++; distanceUnknown++; } continue; }
        const distanceKm = Number(distanceMatch[1]) * 1.609344;
        if (!Number.isFinite(distanceKm) || distanceKm < previousDistance) return fail('site-changed', proof);
        previousDistance = distanceKm; firstDistanceKm ??= distanceKm; lastDistanceKm = distanceKm;
        if (matches) matching++;
        if (distanceKm > o.maxDistanceKm) { boundaryCrossed = true; continue; }
        if (!matches) continue;
        const amounts = new Set(texts.map(nightly).filter((v): v is number => v !== null));
        if (amounts.size > 1) return fail('site-changed', proof);
        const amount = amounts.size === 1 ? [...amounts][0]! : null;
        properties.push({name: hotelName, amount, reference: amount === null ? null : reference, propertyCode: marsha, distanceKm, sourcePage: pageNumber});
    }
    properties.sort((a, b) => a.distanceKm - b.distanceKm || a.propertyCode.localeCompare(b.propertyCode));
    why.unmet = 'page-size';
    const complete = terminal || boundaryCrossed;
    const page: MarriottPublicPricePage = {...metadata(), destinationProof: proof, ratesParsed: true, readiness: {...ready}, status: 'ready', properties,
        failures: [...failures].map(([reason, count]) => ({reason: reason as MarriottPublicPricePage['failures'][number]['reason'], count})), candidateCount: cards.length, propertyCount: cards.length,
        pagination: {from, to, total, page: pageNumber, terminal, firstDistanceKm, lastDistanceKm},
        coverage: {catalog: {hotels: total, matching, withinDistance: properties.length, distanceUnknown, extent: 'provider-pagination', stopReason: complete ? 'completed' : 'time-budget'}, catalogPrices: {priced: properties.filter(p => p.amount !== null).length}, maxDistanceKm: o.maxDistanceKm}, observedAt: Date.now()};
    if (new TextEncoder().encode(JSON.stringify(page)).length > 128 * 1024) return fail('site-changed', proof);
    why.unmet = 'none';
    return page;
}
const shellEligible = (page: MarriottPublicPricePage) => page.status === 'query-unverified' && page.destinationProof === 'missing' && ['absent', 'visible-empty'].includes(page.readiness.destination);
const shellCandidate = (page: MarriottPublicPricePage) => shellEligible(page) && typeof page.initialResponseStatus === 'number' && page.initialResponseStatus >= 200 && page.initialResponseStatus < 300;
export interface ResultsRead {page: MarriottPublicPricePage; document: DocumentHandle; staticShell: boolean}
/** 0.3 marriottPublicPrices: prepare, first snapshot, the bounded hints wait for a
 * sparse HTTP-success document, then click-only pagination. `#/N/` changes are
 * observation only; every page is reread from the tab's current document. */
export async function readMarriottResults(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, q: MarriottPublicQuery, o: ReadOptions, deadline: number): Promise<ResultsRead> {
    const outer = b.stepEnd;
    try { return await readResults(b, tab, document, q, o, deadline); } finally { b.stepEnd = outer; }
}
/** Errors whose page 1 already left its failure page-view (a reload's inner read). */
const viewedFailures = new WeakSet<object>();
/** Page 1 failed (shell-wait error, replacement or reload refused, a timeout): one page-view record of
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
    b.stepEnd = pageEnd;
    // Page 1 as one page step (prepare, snapshot, any shell wait): over 20 s is marked OVER-20s.
    const first = (outcome: string) => traceMarriott({step: 'page', page: 1, outcome, ms: Date.now() - began});
    // A page 1 that ended unverified or unpriced also leaves one value-free shape record (page-shape.ts).
    // Any page 1 that did not end ready also leaves one compact page-view record (page-view.ts, generic dom.read).
    const shape = async (end: DocumentHandle) => {
        if (page.status !== 'ready') await tracePageView(b, end, deadline);
        if (page.status === 'query-unverified' || page.status === 'pricing-unavailable') await tracePageShape(b, tab, end, deadline);
    };
    await prepare(b, document, Math.min(deadline, Date.now() + b.timing.prepareMs));
    let page: MarriottPublicPricePage = await snapshotMarriottResults(b, document, q, {...o, responseStatus: true, page: 1}), staticShell = false;
    if (shellEligible(page)) {
        const started = Date.now(), short = o.short && shellCandidate(page), ordinary = Math.min(started + b.timing.ordinaryShellMs, pageEnd);
        // Live: the direct shell renders real results after more than 8 s, so its short window is the
        // page step's own budget from the page's start (at least one hint poll), never a fixed 8 s.
        let cutoff = short ? Math.min(Math.max(began + b.timing.shortShellMs, started + b.timing.hintPollMs), ordinary) : ordinary, restored = false, destinationHint: boolean | null = null, rateHint: boolean | null = null, hinted = false;
        // 0.3 r3: while a direct HTTP-success shell is observed, the site may
        // replace it with a ready document at the same URL. Adopt only that exact
        // ready replacement; all old-document evidence is discarded.
        const replaceable = short;
        let polls = 0;
        const shellDone = (outcome: string, refusal?: unknown) => traceMarriott({step: 'shell-wait', outcome, name: short && !restored ? 'short' : 'ordinary', unmet: destinationHint ? (rateHint ? 'none' : 'rate-hint') : rateHint ? 'destination-hint' : 'both-hints', polls, ms: Date.now() - started, ...refusal ? {channel: refusalChannelText(refusal)} : {}});
        while (Date.now() < cutoff) {
            polls++;
            await b.pause(Math.min(b.timing.hintPollMs, Math.max(1, cutoff - Date.now())));
            let facts;
            try { facts = (await b.call('document.probe', {document, facts: ['marriott.destination-hint', 'marriott.rate-hint']})).facts; }
            catch (error) {
                if (!replaceable || !(error instanceof ConnectorError) || !['document-changed', 'stale-handle'].includes(error.code)) { shellDone('error', error); throw error; }
                const replacement = await adoptReplacement(b, tab, document, q, o.label, Math.min(deadline, Date.now() + b.timing.navigationMs));
                shellDone(replacement ? 'replacement' : 'replacement-refused', error);
                if (!replacement) {
                    // Live: no replacement appears because the refused document is the same one, its URL
                    // rewritten in place (connector/reload.ts). One reload at the direct results URL of
                    // the requested stay; the new document's own URL must verify the stay, then page 1
                    // is read from the start (shell wait included) without a further reload.
                    const href = o.reload, old = document;
                    const reloaded = href && inPlaceRefusal(error) ? await reloadResultsOnce(() => b.call('tab.navigate', {tab, route: 'marriott.search', href, actionId: actionId()}),
                        windowMs => adoptReplacement(b, tab, old, q, o.label, Math.min(deadline, Date.now() + windowMs)), deadline - Date.now()) : null;
                    if (href) traceMarriott({step: 'shell-wait', outcome: reloaded ? 'reload' : 'reload-refused', ms: Date.now() - started});
                    if (!reloaded) throw error;
                    // The reloaded page 1 leaves its own failure page-view.
                    progress.paging = true;
                    return readResults(b, tab, reloaded, q, {...o, reload: undefined}, deadline);
                }
                document = replacement;
                await prepare(b, document, Math.min(deadline, Date.now() + b.timing.prepareMs));
                page = {...await snapshotMarriottResults(b, document, q, {...o, responseStatus: true, page: 1}), documentRead: 'replacement'};
                if (!validMarriottPublicPricePage(page)) throw new ConnectorError('invalid-result');
                first(page.status);
                await shape(document);
                progress.paging = true;
                return paginate(b, tab, document, page, q, o, deadline, false);
            }
            destinationHint = facts.find(f => f.id === 'marriott.destination-hint')?.value === 'true';
            rateHint = facts.find(f => f.id === 'marriott.rate-hint')?.value === 'true';
            if (short && (destinationHint || rateHint) && !restored) { restored = true; cutoff = ordinary; }
            if (destinationHint && rateHint) { hinted = true; break; }
        }
        shellDone(hinted ? 'hints-ready' : 'expired');
        const waitMs = Math.min(120000, Date.now() - started), metadata = {initialResponseStatus: page.initialResponseStatus ?? null};
        // A wait that used the whole page budget keeps the first snapshot: the page was not usable in time.
        if (hinted || Date.now() < pageEnd) page = {...await snapshotMarriottResults(b, document, q, {...o, responseStatus: false, page: 1}), ...metadata};
        page = {...page, readiness: {...page.readiness, destinationHint, rateHint, wait: hinted ? 'hints-ready' : 'expired', waitMs, passes: 2, window: short && !restored ? 'short' : 'ordinary'}};
        staticShell = short && !restored && !hinted && shellEligible(page);
    }
    first(staticShell ? 'static-shell' : page.status);
    await shape(document);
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
/** matchesMarriottRequestedUrl over the browser-observed public URL projection. */
export async function requestedStay(b: MarriottBrowser, document: DocumentHandle, q: MarriottPublicQuery, label: string): Promise<boolean> {
    const observed = await b.call('url.observe', {document, source: 'current-document'});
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
        const previous = pages.at(-1)!, number = previous.pagination.page + 1, began = Date.now();
        b.stepEnd = Math.min(deadline, began + pageStepMs);
        let polls = 0, unmet = 'none';
        const step = (outcome: string) => traceMarriott({step: 'page', page: number, outcome, unmet, polls, ms: Date.now() - began});
        if (Date.now() + 10000 >= deadline) { stop = 'time-budget'; step('time-budget'); break; }
        const next = (await b.rows({document: current, authority: 'marriott.pagination', selectors: ['[aria-label="NextPage"]'], fields: ['node']}))[0]?.node;
        if (!next) { stop = 'site-changed'; unmet = 'next-control'; step('no-next'); break; }
        await b.call('public.click', {document: current, node: next, authority: 'marriott.pagination', actionId: actionId(), guards: []});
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
                await prepare(b, current, Math.min(until, Date.now() + b.timing.prepareMs));
                const candidate = await snapshotMarriottResults(b, current, q, {...o, responseStatus: false, page: number});
                if (candidate.status === 'ready' && candidate.pagination.from === previous.pagination.to + 1 && candidate.pagination.total === previous.pagination.total) { read = candidate; break; }
                unmet = candidate.status === 'ready' ? 'range-advance' : 'snapshot-' + candidate.status;
            } catch (error) { if (!(error instanceof ConnectorError) || !['document-changed', 'stale-handle', 'unauthorized-origin'].includes(error.code)) throw error; unmet = 'context-changed'; }
        }
        if (!read) { stop = until >= deadline - 8500 ? 'time-budget' : 'site-changed'; step('not-arrived'); break; }
        step('read');
        if (previous.pagination.lastDistanceKm !== null && read.pagination.firstDistanceKm !== null && read.pagination.firstDistanceKm < previous.pagination.lastDistanceKm) throw new ConnectorError('document-changed');
        pages.push(read);
    }
    const last = pages.at(-1)!, stopReason = last.coverage.catalog.stopReason === 'completed' ? 'completed' : stop;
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
