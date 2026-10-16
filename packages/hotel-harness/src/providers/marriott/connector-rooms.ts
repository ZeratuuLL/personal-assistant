import {bounds, type Params, type Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {unverifiedMarriottRates, unverifiedMarriottRoomPoints, type MarriottRatesPart, type MarriottRoomEvidence, type MarriottRoomPointsPart, type marriottRateLandingPaths} from '../../../../browser-extension/src/hotel/providers/marriott/protocol.js';
import type {MarriottPublicQuery} from '../../../../browser-extension/src/hotel/providers/marriott/query.js';
import {ConnectorError} from '../../connector/client.js';
import {actionId, MarriottBudgetStop, normalizeText, type DocumentHandle, type MarriottBrowser, type NodeHandle, type Rows, type TabHandle} from './connector-browser.js';
import {boundedRoomRows} from './connector-rows.js';

/** Port of 0.3 `room-search.ts` (rate landing, room rates, room points) over
 * `marriott.rate-link`, `marriott.room-rates`, `marriott.rate-expand`,
 * `marriott.taxes`, `marriott.edit-search`, `marriott.points-toggle` and
 * `marriott.update-search`. Each action is issued once; a lost effect is only
 * observed. Card text stays evidence for the local parsers. */
type Context = Extract<NonNullable<Params<'document.extract'>['context']>, {kind: 'marriott-stay'}>;
const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', '[role="heading"]'];
const cardSelectors = ['[class*="room-card"]', '[class*="room-type"]', '[class*="room-details"]'];
const rateButton = 'button[data-testid="rate-button"]';
type Landing = {tab: TabHandle; document: DocumentHandle};
/** Cancellation and a local budget stop always unwind; other refusals become a reader reason. */
const quiet = (error: unknown) => { if (error instanceof MarriottBudgetStop || error instanceof ConnectorError && ['cancelled'].includes(error.code)) throw error; };

/** A landing is only read: interactive suffices on the room page; a complete document
 * elsewhere (calendar, sign-in, search, foreign) is still returned to be classified. */
const roomsRead = {read: 'marriott.rooms', other: 'complete'} as const;
const pathClass = (route: string | null): typeof marriottRateLandingPaths[number] => route === 'marriott.rooms' ? 'reservation' : route === 'marriott.availability-calendar' ? 'availability-calendar' : route === 'marriott.search' ? 'search-results' : route === 'marriott.login' ? 'sign-in' : 'other';

/** The verified hotel's own rate link on the cash results document, one
 * navigation, then the room step on the public room page only. */
export async function marriottRateLanding(b: MarriottBrowser, tab: TabHandle, cash: DocumentHandle, name: string, amount: number, q: MarriottPublicQuery, end: number, reached: {landing: Landing | null}): Promise<MarriottRatesPart> {
    try {
        const links = await b.rows({document: cash, authority: 'marriott.rate-link', selectors: ['a'], fields: ['text', 'node'], context: {kind: 'marriott-rate', hotel: name, amount}});
        if (!links.length) return unverifiedMarriottRates('link-not-found');
        const url = await rateLink(b, cash, links[0]!.node!, Math.min(end, Date.now() + b.timing.navigationMs));
        try { await b.call('url.navigate', {document: cash, url: url.url, tab, recipe: 'marriott.selected-rate', actionId: actionId()}); }
        catch (error) { quiet(error); if (!(error instanceof ConnectorError) || error.code !== 'effect-unknown') return unverifiedMarriottRates('navigation-unverified'); }
        let state;
        try { state = await b.ready(tab, Math.min(end, Date.now() + b.timing.settleMs), cash, roomsRead); }
        catch (error) { quiet(error); return unverifiedMarriottRates('landing-unverified'); }
        // The calendar link redirects to the room page; settle on that document.
        if (state.route === 'marriott.availability-calendar') {
            try { state = await b.ready(tab, Math.min(end, Date.now() + b.timing.settleMs), state.document, roomsRead); } catch (error) { quiet(error); }
        }
        if (state.route === null) return unverifiedMarriottRates('landing-unverified');
        const landing = {pathClass: pathClass(state.route)};
        if (state.route === 'marriott.login') return {status: 'unverified', reason: 'sign-in-landing', landing};
        if (state.route !== 'marriott.rooms') return {status: 'unverified', reason: 'reader-pending', landing};
        reached.landing = {tab, document: state.document!};
        const step = await marriottRoomRates(b, state.document!, {kind: 'marriott-stay', hotel: name, checkIn: q.checkIn, checkOut: q.checkOut, adults: q.adults}, end);
        if (step.reason === 'context-changed') return unverifiedMarriottRates('context-changed');
        return {status: 'unverified', reason: step.reason, landing, ...(step.room ? {room: step.room} : {})} as MarriottRatesPart;
    } catch (error) {
        quiet(error);
        return unverifiedMarriottRates('context-changed');
    }
}
/** The rate link's URL: bounded read settling when the page's URL lags the confirmed document;
 * the observation repeats within `until`, the navigation is still issued once. */
async function rateLink(b: MarriottBrowser, document: DocumentHandle, node: NodeHandle, until: number): Promise<Results<'url.observe'>> {
    for (;;) {
        try { return await b.call('url.observe', {document, source: 'marriott.rate-link', node}); }
        catch (error) {
            if (!(error instanceof ConnectorError) || !['document-changed', 'unauthorized-origin'].includes(error.code) || Date.now() + b.timing.pollMs >= until) throw error;
        }
        await b.pause(b.timing.pollMs);
    }
}
async function checked(b: MarriottBrowser, document: DocumentHandle, authority: 'marriott.taxes' | 'marriott.points-toggle', context: Context): Promise<{node: NodeHandle; checked: boolean} | null> {
    const rows = await b.rows({document, authority, selectors: ['input'], fields: ['attributes', 'node'], context});
    if (rows.length !== 1) return null;
    return {node: rows[0]!.node!, checked: rows[0]!.attributes?.find(a => a.name === 'checked')?.value === 'true'};
}
async function stable<T>(b: MarriottBrowser, until: number, read: () => Promise<T>, key: (value: T) => string | null): Promise<T | null> {
    let previous: string | null = null;
    while (Date.now() < until) {
        const value = await read(), current = key(value);
        if (current !== null && current === previous) return value;
        previous = current;
        await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
    }
    return null;
}
/** `rows` reads the card's bounded text rows once, only when a consumer asks for them. */
interface Card {node: NodeHandle; name: string | null; button: NodeHandle; label: string; rows(): Promise<string[]>}
/** Bounded room cards in document order, each with its one rate button, produced lazily: a
 * consumer that stops at the card it needs reads no later candidate. The global heading
 * uniqueness is read first; candidates and View Rates buttons are read as document-order
 * prefixes (`maxRows`), so every card produced is the one the full traversal would produce at
 * the same position, and node handles are issued only for the prefix actually traversed. */
async function* roomCards(b: MarriottBrowser, document: DocumentHandle, context: Context): AsyncGenerator<Card> {
    const all = await b.rows({document, authority: 'marriott.room-rates', selectors: headings, fields: ['text'], context});
    const counts = new Map<string, number>();
    for (const row of all) if (row.text) counts.set(normalizeText(row.text), (counts.get(normalizeText(row.text)) ?? 0) + 1);
    // The View Rates buttons in document order, read only as far as a card needs its own.
    let expand: Rows = [], expandComplete = false;
    const expandAt = async (index: number) => {
        if (index >= expand.length && !expandComplete) {
            const read = await b.extract({document, authority: 'marriott.rate-expand', selectors: [rateButton], fields: ['text', 'node'], context, maxRows: Math.min(bounds.documentRows, Math.max(index + 1, 2 * expand.length))});
            expand = read.rows; expandComplete = read.limit !== 'rows';
        }
        return expand[index]?.node;
    };
    let viewIndex = 0;
    const seen = new Set<string>();
    // Candidates come in document order, so an outer card precedes any nested
    // element holding the same single rate button; that button is counted once.
    for await (const candidate of prefixes(b, {document, authority: 'marriott.room-rates', selectors: cardSelectors, fields: ['node'], context})) {
        const buttons = await b.rows({document, authority: 'marriott.room-rates', selectors: [rateButton], fields: ['text', 'node'], root: candidate.node!, context});
        if (buttons.length !== 1 || seen.has(buttons[0]!.node!.id)) continue;
        seen.add(buttons[0]!.node!.id);
        const label = buttons[0]!.text ?? '';
        const own = (await b.rows({document, authority: 'marriott.room-rates', selectors: headings, fields: ['text'], root: candidate.node!, context})).map(row => row.text ?? '').filter(text => text && normalizeText(text) !== normalizeText(context.hotel) && normalizeText(text) !== 'select a room and rate');
        const name = new Set(own.map(normalizeText)).size === 1 && counts.get(normalizeText(own[0]!)) === 1 ? own[0]! : null;
        const button = label === 'View Rates' ? await expandAt(viewIndex++) : undefined;
        let rows: Promise<string[]> | undefined;
        yield {node: candidate.node!, name, button: button ?? candidate.node!, label, rows: () => rows ??= cardRows(b, document, candidate.node!, context)};
    }
}
/** The rows of one extract in document order, read as growing prefixes (4, 16, 64, ...) until
 * the consumer stops or the read is complete. A re-read returns the same handles for rows
 * already produced; only rows beyond them are new. */
async function* prefixes(b: MarriottBrowser, params: Params<'document.extract'>): AsyncGenerator<Rows[number]> {
    for (let produced = 0, maxRows = 4; ; maxRows = Math.min(bounds.documentRows, maxRows * 4)) {
        const read = await b.extract({...params, maxRows});
        for (const row of read.rows.slice(produced)) yield row;
        produced = read.rows.length;
        if (read.limit !== 'rows' || maxRows >= bounds.documentRows) return;
    }
}
async function cardRows(b: MarriottBrowser, document: DocumentHandle, root: NodeHandle, context: Context): Promise<string[]> {
    return boundedRoomRows((await b.rows({document, authority: 'marriott.room-rates', selectors: ['*'], fields: ['text'], root, context})).map(row => row.text ?? '')).rows;
}
/** Click once with an observed card, then wait for changed, stable card text. */
async function expandCard(b: MarriottBrowser, document: DocumentHandle, card: Card, context: Context, end: number, accept: (rows: string[]) => boolean, click: boolean): Promise<{change: 'changed' | 'unchanged' | 'unstable'; rows: string[]; omitted: number} | 'room-replaced'> {
    const observeMs = Math.min(b.timing.expandMs, end - Date.now() - 1500);
    if (observeMs < Math.min(1000, b.timing.expandMs)) throw new ConnectorError('timeout');
    const root = card.node;
    // The click carries no `observe` read: that would bind a node handle for every element of the
    // card on each click. The change is observed below by text-only reads of the same root.
    if (click) await b.call('public.click', {document, node: card.button, authority: 'marriott.rate-expand', context, actionId: actionId(), guards: [{kind: 'text-equals', value: 'View Rates'}]});
    const read = async () => {
        const rows = await b.rows({document, authority: 'marriott.room-rates', selectors: ['*'], fields: ['text'], root, context});
        return boundedRoomRows(rows.map(row => row.text ?? ''));
    };
    const until = Date.now() + observeMs;
    let previous: string | null = null;
    try {
        while (Date.now() < until) {
            const now = await read(), key = JSON.stringify(now);
            if (key === previous && now.rows.length > 0 && accept(now.rows)) return {change: 'changed', ...now};
            previous = key;
            await b.pause(Math.min(b.timing.pollMs, Math.max(1, until - Date.now())));
        }
        const last = await read();
        return {change: accept(last.rows) ? 'unstable' : 'unchanged', ...last};
    } catch (error) {
        if (error instanceof ConnectorError && ['node-replaced', 'stale-handle'].includes(error.code)) return 'room-replaced';
        throw error;
    }
}
type RoomStep = {reason: Exclude<MarriottRatesPart['reason'], 'rates-unparsed'>; room: null} | {reason: 'rates-unparsed' | 'expand-unverified'; room: MarriottRoomEvidence};
export async function marriottRoomRates(b: MarriottBrowser, document: DocumentHandle, context: Context, end: number): Promise<RoomStep> {
    const stop = (reason: Exclude<MarriottRatesPart['reason'], 'rates-unparsed'>): RoomStep => ({reason, room: null});
    let stage: 'ready' | 'taxes' | 'expand' = 'ready';
    try {
        const inspect = async () => {
            const taxes = await checked(b, document, 'marriott.taxes', context), points = await checked(b, document, 'marriott.points-toggle', context);
            return taxes === null ? (points === null ? 'header-mismatch' as const : 'controls-unverified' as const) : points?.checked ? 'points-mode-active' as const : taxes;
        };
        const ready = await stable(b, Math.min(end, Date.now() + 4000), inspect, value => JSON.stringify(typeof value === 'string' ? value : value.checked));
        if (!ready) return stop('reader-pending');
        if (typeof ready === 'string') return stop(ready);
        if (!ready.checked) {
            stage = 'taxes';
            try { await b.call('public.click', {document, node: ready.node, authority: 'marriott.taxes', context, actionId: actionId(), guards: []}); } catch (error) { quiet(error); }
            const shown = await stable(b, Math.min(end, Date.now() + 4000), inspect, value => typeof value !== 'string' && value.checked ? 'shown' : null);
            if (!shown || typeof shown === 'string') return stop(typeof shown === 'string' ? shown : 'tax-toggle-unverified');
        }
        stage = 'expand';
        // The first expandable card with rows; no later candidate is read.
        let card: Card | undefined;
        for await (const value of roomCards(b, document, context)) if (value.label === 'View Rates' && value.button !== value.node && (await value.rows()).length > 0) { card = value; break; }
        if (!card) return stop('room-missing');
        const initial = JSON.stringify(await card.rows());
        const expanded = await expandCard(b, document, card, context, end, rows => JSON.stringify(rows) !== initial, true);
        if (expanded === 'room-replaced') return stop('room-replaced');
        const room: MarriottRoomEvidence = {name: card.name, taxes: 'shown', year: 'cash-search', change: expanded.change, rows: expanded.rows, omitted: expanded.omitted, observedAt: Date.now()};
        return {reason: expanded.change === 'changed' ? 'rates-unparsed' : 'expand-unverified', room};
    } catch (error) {
        quiet(error);
        if (error instanceof ConnectorError && error.code === 'timeout') return stop(stage === 'ready' ? 'reader-pending' : stage === 'taxes' ? 'tax-toggle-unverified' : 'expand-unverified');
        return stop('context-changed');
    }
}
/** After the cash room step on the same tab: Edit (when needed), the points box,
 * Update, then one new points-mode room document and one named reward card. */
export async function marriottRoomPoints(b: MarriottBrowser, landing: Landing, q: MarriottPublicQuery, hotel: string, cash: {name: string | null; rows: string[] | null}, end: number): Promise<MarriottRoomPointsPart> {
    const stop = unverifiedMarriottRoomPoints, context: Context = {kind: 'marriott-stay', hotel, checkIn: q.checkIn, checkOut: q.checkOut, adults: q.adults};
    let stage: 'ready' | 'edit' | 'form' | 'select' | 'submit' | 'mode' | 'read' = 'ready', document = landing.document;
    const box = () => checked(b, document, 'marriott.points-toggle', context);
    const updates = async () => (await b.rows({document, authority: 'marriott.update-search', selectors: ['button'], fields: ['node'], context})).map(row => row.node!);
    try {
        const ready = await stable(b, Math.min(end, Date.now() + 4000), box, value => value ? String(value.checked) : null);
        if (!ready) return stop('points-control-unverified');
        if (ready.checked) return stop('points-mode-unverified');
        stage = 'edit';
        if ((await updates()).length !== 1) {
            const edit = await b.rows({document, authority: 'marriott.edit-search', selectors: ['button'], fields: ['node'], context});
            if (edit.length !== 1) return stop('points-control-unverified');
            try { await b.call('public.click', {document, node: edit[0]!.node!, authority: 'marriott.edit-search', context, actionId: actionId(), guards: []}); } catch (error) { quiet(error); }
        }
        stage = 'form';
        const form = await stable(b, Math.min(end, Date.now() + 4000), updates, value => value.length === 1 ? 'one' : null);
        if (!form) return stop('points-control-unverified');
        stage = 'select';
        const unchecked = await box();
        if (!unchecked || unchecked.checked) return stop('points-mode-unverified');
        try { await b.call('public.click', {document, node: unchecked.node, authority: 'marriott.points-toggle', context, actionId: actionId(), guards: []}); } catch (error) { quiet(error); }
        if (!await stable(b, Math.min(end, Date.now() + 4000), box, value => value?.checked ? 'checked' : null)) return stop('points-mode-unverified');
        stage = 'submit';
        const submit = (await updates())[0];
        if (!submit) return stop('points-control-unverified');
        try { await b.call('public.click', {document, node: submit, authority: 'marriott.update-search', context, actionId: actionId(), guards: []}); } catch (error) { quiet(error); }
        stage = 'mode';
        let state;
        try { state = await b.ready(landing.tab, Math.min(end, Date.now() + 12000), landing.document, roomsRead); }
        catch (error) { quiet(error); return stop('landing-unverified'); }
        if (state.route === null) return stop('foreign-landing');
        if (state.route !== 'marriott.rooms') return stop('landing-unverified');
        document = state.document!;
        const mode = await stable(b, Math.min(end, Date.now() + 4000), box, value => value ? String(value.checked) : null);
        if (!mode?.checked) return stop('points-mode-unverified');
        stage = 'read';
        // The named card for the cash room, else the first named card: the traversal stops at
        // the cash room's card and reads rows of the chosen card only.
        let first: Card | undefined, preferred: Card | undefined;
        for await (const card of roomCards(b, document, context)) {
            if (card.name === null) continue;
            first ??= card;
            if (cash.name !== null && normalizeText(card.name) === normalizeText(cash.name)) { preferred = card; break; }
        }
        const chosen = preferred ?? first;
        if (!chosen) return stop('room-missing');
        const match = preferred ? 'cash-room' as const : 'other-room' as const;
        if (match === 'other-room' && cash.name !== null && normalizeText(chosen.name!) === normalizeText(cash.name)) return stop('room-missing');
        const open = chosen.label === 'Hide Rates' ? 'already-open' as const : chosen.label === 'View Rates' && chosen.button !== chosen.node ? 'expanded' as const : null;
        if (open === null) return stop('room-missing');
        const cashKey = cash.rows === null || match !== 'cash-room' ? null : JSON.stringify(cash.rows), initial = JSON.stringify(await chosen.rows());
        const expandedRows = (rows: string[]) => { const i = rows.indexOf('Hide Rates'); return i >= 0 && rows.lastIndexOf('Hide Rates') === i && rows.at(-1) === 'Select' && rows.slice(i + 1).some(row => row !== 'Select'); };
        const fresh = (rows: string[]) => expandedRows(rows) && JSON.stringify(rows) !== cashKey && (open === 'already-open' || JSON.stringify(rows) !== initial);
        const read = await expandCard(b, document, chosen, context, end, fresh, open === 'expanded');
        if (read === 'room-replaced') return stop('room-replaced');
        const room = {name: chosen.name!, match, mode: 'points-checked' as const, open, change: read.change, rows: read.rows, omitted: read.omitted, observedAt: Date.now()};
        return {status: 'unverified', reason: read.change === 'changed' ? 'points-unparsed' : 'expand-unverified', room};
    } catch (error) {
        quiet(error);
        if (error instanceof ConnectorError && error.code === 'timeout') return stop(stage === 'edit' || stage === 'select' || stage === 'submit' ? 'points-actuation-unverified' : stage === 'form' ? 'points-control-unverified' : stage === 'read' ? 'expand-unverified' : 'timeout');
        return stop('context-changed');
    }
}
export type {Rows};
