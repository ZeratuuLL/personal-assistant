import type {Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../../connector/client.js';
import {debugEnabled, debugEvent} from '../../connector/debug-log.js';
import {actionId, notMember, type DocumentHandle, type MarriottBrowser, type NodeHandle, type TabHandle} from './connector-browser.js';
import {roomsRendered, sessionExpired} from './connector-rooms.js';
import {errorClass} from './search-trace.js';

/** The room page's own controls beyond View Rates (live 2026-10-19 room-view samples, Le Méridien Tampa):
 *  - "Show with taxes and fees": input[data-testid="showFullPrice"] (id Showwithtaxesandfees, label[for]),
 *    unchecked by default. `dom.read` exports attributes only, and React keeps a toggled `checked` as a
 *    property, so after the click the state is proven by the page itself: the input's own attributes
 *    when the re-render (or a reload) reflects them, else an all-fees statement appearing in the rate
 *    list, else every changed card total rising (taxes and fees added). The proof used is traced.
 *  - each rate's cancellation line: live 2026-10-20 most rates show it in the slide itself
 *    (div.taxes-fees-label "Free cancellation before or on Nov 02, 2026", read by connector-rooms.ts);
 *    only a rate without one opens its "Rate Details" (a[data-testid="rate-modal"] inside its
 *    li.rate__slide), whose own dialog (not sampled yet; candidates are book-CustomModal / role=dialog)
 *    is read for the cancellation sentence and closed again.
 *  - the header's "Use Points/Awards": input[name="useRewardsPoints"] (label[for]) beside an "Edit"
 *    button (button.new-edit-button, role=link). The points flow is not sampled yet: Edit, the
 *    checkbox, then the opened form's Update/Search button; every stage leaves a value-free sample of
 *    the visible controls (debug log) so the next live run shows the form. */
type Row = Results<'dom.read'>['rows'][number];
const attr = (row: Row, name: string) => row.attributes?.find(a => a.name === name)?.value;
const clean = (text: string | undefined) => (text ?? '').replace(/‌/g, '').replace(/\s+/g, ' ').trim();
const unwinds = (error: unknown) => error instanceof ConnectorError && error.code === 'cancelled';
const replaced = (error: unknown) => error instanceof ConnectorError && ['document-changed', 'stale-handle', 'node-replaced'].includes(error.code);
/** A read of a document its tab is navigating away from: any refusal but the page step's own end or an access stop. */
const departed = (error: unknown) => error instanceof ConnectorError && !['timeout', 'access-denied', 'rate-limited'].includes(error.code);
const cardV2 = '[data-testid="RateCardV2"]';
/** Polls of these page reactions are about 1 s apart live (fewer commands than the 250 ms poll). */
const pollOf = (b: MarriottBrowser) => b.timing.hintPollMs;

async function nodeOf(b: MarriottBrowser, document: DocumentHandle, selector: string, index: number, same: (row: Row) => boolean, attributeNames: string[]): Promise<NodeHandle | null> {
    if (index < 0 || index >= 200) return null;
    const read = await b.call('dom.read', {document, selector, fields: ['text', 'attributes', 'node'], attributeNames, limit: index + 1, maxTextPerRow: 80});
    const row = read.rows[index];
    return row?.node && same(row) ? row.node as NodeHandle : null;
}
/** One click; a replaced node is `false`, an unknown effect counts as clicked. */
async function press(b: MarriottBrowser, document: DocumentHandle, node: NodeHandle): Promise<boolean> {
    try { await b.call('dom.click', {document, node, actionId: actionId()}); return true; }
    catch (error) { if (unwinds(error)) throw error; if (error instanceof ConnectorError && error.code === 'effect-unknown') return true; if (replaced(error)) return false; throw error; }
}
/** The tab's current room document when it is no longer `document` (the site reloaded the page). */
/** `navigating`: the tab has left `document` and its next document is not usable yet (live 2026-10-21
 * after the points Update: ready=loading with no document). */
async function successor(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle): Promise<{document: DocumentHandle | null; route: string | null; expired: boolean; navigating: boolean}> {
    const state = await b.call('tab.state', {tab});
    if (sessionExpired(state.href)) return {document: null, route: state.route ?? null, expired: true, navigating: false};
    const next = state.document && state.document.id !== document.id && (state.ready === 'interactive' || state.ready === 'complete') ? state.document as DocumentHandle : null;
    return {document: next, route: state.route ?? null, expired: false, navigating: !next && (!state.document || state.document.id !== document.id || state.ready === 'loading')};
}

/** Debug-only, value-free: the visible buttons, inputs, labels and dialogs of the room page at one
 * stage of a room step (`label`), once per label per run. Never throws or changes an outcome. */
export async function roomStepSample(b: MarriottBrowser, document: DocumentHandle | null, label: string, seen: Set<string>): Promise<void> {
    if (!debugEnabled() || !document || seen.has(label)) return;
    seen.add(label);
    const sample: Record<string, unknown> = {label};
    const compact = (rows: Row[]) => rows.filter(row => row.visible !== false).map(row => ({...row.tag ? {tag: row.tag} : {}, ...row.text ? {text: row.text} : {}, ...row.attributes?.length ? {attributes: Object.fromEntries(row.attributes.map(a => [a.name, a.value]))} : {}}));
    const read = async (key: string, selector: string, attributeNames: string[], maxTextPerRow: number, limit: number, pageText = false) => {
        try {
            const r = await b.call('dom.read', {document, selector, fields: ['text', 'tag', 'attributes'], attributeNames, limit, maxTextPerRow});
            // Dialog candidates: page wrappers' and cards' text is replaced by a marker (the dialog's own text stays).
            const rows = pageText ? r.rows : r.rows.map(row => row.text && cardText(clean(row.text)) ? {...row, text: '[card or page text]'} : row);
            sample[key] = {total: r.total, rows: compact(rows).slice(0, 120)};
        }
        catch (error) { if (unwinds(error)) throw error; sample[key] = 'error-' + errorClass(error); }
    };
    try {
        await read('controls', `:is(button, a[role="button"], a[role="link"], [role="button"], input, select, label):not(header *)${notMember}`, ['id', 'name', 'type', 'class', 'data-testid', 'aria-label', 'role', 'checked', 'aria-checked', 'for', 'disabled', 'value'], 100, 200, true);
        await read('dialogs', `${dialogs}, [data-testid="book-CustomModal"] *`, ['class', 'role', 'aria-modal', 'data-testid', 'aria-label'], 1500, 120, false);
        await read('prices', `${cardV2} .price, ${cardV2} .taxes-label, ${cardV2} li.rate__slide, [class*="point" i]:not(header *)${notMember}`, ['class', 'data-testid'], 300, 40, true);
    } catch (error) { if (unwinds(error)) throw error; }
    debugEvent('room-step', {source: 'marriott', sample} as never);
}

// ---- Show with taxes and fees ----
export type TaxProof = 'attribute' | 'text' | 'totals-rose';
export interface TaxesShown {document: DocumentHandle; checked: boolean; proof: TaxProof | null; stage: 'checked' | 'box-missing' | 'click-unverified' | 'totals-fell' | 'no-change' | 'expired'}
const taxBox = 'input[data-testid="showFullPrice"]';
/** An all-fees statement in the rate list (never the checkbox's own "Show with taxes and fees" label). */
const allFees = /taxes and (?:all )?fees (?:are )?included|includ(?:es|ing) (?:all )?taxes(?: and fees)?|taxes & fees included/i;
interface Snapshot {totals: number[]; fees: boolean}
async function snapshot(b: MarriottBrowser, document: DocumentHandle): Promise<Snapshot> {
    const read = await b.call('dom.read', {document, selector: `${cardV2} .rate-details, ${cardV2} li.rate__slide, ${cardV2} .taxes-label`, fields: ['text'], limit: 120, maxTextPerRow: 400});
    const texts = read.rows.map(row => clean(row.text));
    const totals = texts.flatMap(text => [...text.matchAll(/(?<![\d,.])(\d[\d,]*(?:\.\d{2})?) Total Per Room/g)].map(m => Number(m[1]!.replace(/,/g, ''))));
    return {totals, fees: texts.some(text => allFees.test(text))};
}
async function boxChecked(b: MarriottBrowser, document: DocumentHandle): Promise<{rows: Row[]; checked: boolean}> {
    const box = await b.call('dom.read', {document, selector: taxBox, fields: ['attributes'], attributeNames: ['id', 'checked', 'aria-checked'], limit: 2});
    return {rows: box.rows, checked: box.rows.length === 1 && (attr(box.rows[0]!, 'checked') !== undefined || attr(box.rows[0]!, 'aria-checked') === 'true')};
}
/** Checks "Show with taxes and fees" once on this room page and proves it from the page (≤ 5 s). */
export async function showTaxes(b: MarriottBrowser, tab: TabHandle, start: DocumentHandle, until: number): Promise<TaxesShown> {
    let document = start;
    const done = (stage: TaxesShown['stage'], proof: TaxProof | null = null): TaxesShown => { debugEvent('rates-taxes', {source: 'marriott', stage, proof, reloaded: document.id !== start.id}); return {document, checked: stage === 'checked', proof, stage}; };
    const first = await boxChecked(b, document);
    if (first.rows.length !== 1) return done('box-missing');
    const id = attr(first.rows[0]!, 'id');
    // Live 2026-10-20: the room filters' bed-type checkboxes are book-Checkbox elements before the tax
    // control's own (4 rows read only those: "box-missing" on 4 of 8 hotels), so all of them are read.
    const labels = await b.call('dom.read', {document, selector: id ? `label[for="${id.replace(/["\\]/g, '')}"], [data-testid="book-Checkbox"]` : '[data-testid="book-Checkbox"]', fields: ['text'], limit: 60, maxTextPerRow: 80});
    if (!labels.rows.some(row => clean(row.text) === 'Show with taxes and fees')) return done('box-missing');
    if (first.checked) return done('checked', 'attribute');
    const before = await snapshot(b, document);
    const node = await nodeOf(b, document, taxBox, 0, () => true, ['data-testid']);
    // The toggle reloads the prices: a paced page load.
    await b.load();
    if (!node || !await press(b, document, node)) return done('click-unverified');
    const end = Math.min(until, Date.now() + 5000);
    let previous: string | null = null;
    while (Date.now() < end) {
        await b.pause(Math.min(pollOf(b), Math.max(1, end - Date.now())));
        try {
            if ((await boxChecked(b, document)).checked) return done('checked', 'attribute');
            const now = await snapshot(b, document);
            if (now.fees && !before.fees) return done('checked', 'text');
            const key = JSON.stringify(now.totals), changed = now.totals.length > 0 && key !== JSON.stringify(before.totals);
            if (changed && key === previous) {
                const pairs = now.totals.slice(0, before.totals.length).map((total, i) => total - before.totals[i]!);
                if (pairs.length && pairs.every(d => d >= 0) && pairs.some(d => d > 0)) return done('checked', 'totals-rose');
                return done('totals-fell');
            }
            previous = key;
        } catch (error) {
            if (unwinds(error) || !replaced(error)) throw error;
            // The site reloaded the room page for the new price mode: its fresh render reflects the attribute.
            const next = await successor(b, tab, document);
            if (next.expired) return done('expired');
            if (next.document) { document = next.document; await roomsRendered(b, document, end); previous = null; }
        }
    }
    return done('no-change');
}

// ---- Rate Details (cancellation) ----
export const rateModalLinks = `${cardV2} li a[data-testid="rate-modal"]`;
/** Dialog candidates. Live 2026-10-20 the `[class*="modal"]` match also hits page wrappers (their text is
 * the whole room page, cards included) and the page keeps a "Room selected!" flyout (role=dialog) open,
 * so a rate's dialog is only a visible candidate that appeared after the click and holds no room-card
 * text (`cardText`). Card or page text is never a policy. */
// Never read: a page-wide wrapper whose class contains "modal" (it holds the signed-in header) and the
// header's member panel (`notMember`).
const dialogs = [`[role="dialog"]${notMember}`, `[aria-modal="true"]${notMember}`, '[data-testid="book-CustomModal"]', `[class*="modal" i]${notMember}:not(:has(header))`].join(', ');
// Close controls: the site header's and the member panel's are left out.
const dialogCloses = `:is([role="dialog"], [aria-modal="true"], [class*="modal" i]) :is(button, [role="button"]):not(header *)${notMember}`;
const terms = /no charge|free of charge|free cancellation|without (?:a |any )?(?:charge|penalty|fee)|non-?refundable|no refund/i;
/** Room-card or page text: never a rate's own dialog. */
export const cardText = (text: string) => /Total Per Room|Avg \/ Night|Points \/ Stay|Hide Rates|View Rates|Select a Room and Rate|Show with taxes and fees/i.test(text);
/** The sentence of a dialog text that states the cancellation terms (≤ 226 characters), or null. */
export function cancellationSentence(text: string): string | null {
    const sentences = clean(text).split(/(?<=[.!?])\s+/).filter(s => /cancel|refund/i.test(s));
    const best = sentences.find(s => terms.test(s)) ?? sentences[0];
    return best ? best.slice(0, 226).trim() : null;
}
/** The visible dialog-candidate texts that could be a rate's own dialog (no card or page text). */
async function dialogTexts(b: MarriottBrowser, document: DocumentHandle): Promise<string[]> {
    const read = await b.call('dom.read', {document, selector: dialogs, fields: ['text', 'tag'], limit: 80, maxTextPerRow: 2000});
    return read.rows.filter(row => row.visible !== false).map(row => clean(row.text)).filter(text => text.length > 0 && text.length < 2000 && !cardText(text));
}
/** The rate's dialog opened since `before`: its own cancellation text (the shortest of its visible
 * elements stating the terms, so headings stay out, else the dialog text), or null when none is open. */
async function openDialog(b: MarriottBrowser, document: DocumentHandle, before: ReadonlySet<string>): Promise<{dialog: string; text: string} | null> {
    const dialog = (await dialogTexts(b, document)).filter(text => !before.has(text) && /cancel|refund/i.test(text)).sort((a, b2) => b2.length - a.length)[0];
    if (!dialog) return null;
    // One read per dialog candidate, so its descendants' member exclusion stays within the selector bound
    // (in this order: JSDOM's selector engine refuses anything after a `:not(:has(…))`).
    const rows: Row[] = [];
    for (const candidate of dialogs.split(', ')) rows.push(...(await b.call('dom.read', {document, selector: `*${notMember}:is(${candidate} *)`, fields: ['text', 'tag'], limit: 200, maxTextPerRow: 600})).rows);
    const parts = rows
        .filter(row => row.visible !== false && !['script', 'style'].includes(row.tag ?? '')).map(row => clean(row.text))
        .filter(text => text.length >= 12 && dialog.includes(text) && !cardText(text) && cancellationSentence(text) !== null && terms.test(text));
    return {dialog, text: parts.sort((a, b2) => a.length - b2.length)[0] ?? dialog};
}
export type CancellationRead = {policy: string; stage: 'read'; closed: boolean} | {policy: null; stage: 'link-missing' | 'dialog-missing' | 'policy-missing'; closed: boolean};
/** Opens the `index`-th Rate Details link, reads its own dialog's cancellation sentence and closes it. */
export async function rateCancellation(b: MarriottBrowser, document: DocumentHandle, index: number, until: number): Promise<CancellationRead> {
    const before = new Set(await dialogTexts(b, document));
    const node = await nodeOf(b, document, rateModalLinks, index, row => attr(row, 'data-testid') === 'rate-modal', ['data-testid']);
    if (!node || !await press(b, document, node)) return {policy: null, stage: 'link-missing', closed: true};
    let opened: {dialog: string; text: string} | null = null;
    while (Date.now() < until && opened === null) {
        await b.pause(Math.min(pollOf(b) / 2, Math.max(1, until - Date.now())));
        opened = await openDialog(b, document, before);
    }
    if (opened === null) return {policy: null, stage: 'dialog-missing', closed: true};
    const policy = cancellationSentence(opened.text);
    // Close the dialog: its own visible close control (text or label "Close"), then wait until it is gone.
    const closes = await b.call('dom.read', {document, selector: dialogCloses, fields: ['text', 'tag', 'attributes'], attributeNames: ['aria-label', 'class', 'data-testid'], limit: 60, maxTextPerRow: 40});
    const at = closes.rows.findIndex(row => row.visible !== false && (/^close/i.test(clean(row.text)) || /close/i.test(attr(row, 'aria-label') ?? '') || /close/i.test(attr(row, 'class') ?? '') || /close/i.test(attr(row, 'data-testid') ?? '')));
    let closed = false;
    const closeNode = at >= 0 ? await nodeOf(b, document, dialogCloses, at, () => true, []) : null;
    if (closeNode && await press(b, document, closeNode)) {
        const end = Math.min(until, Date.now() + 2000);
        while (Date.now() < end && !closed) {
            await b.pause(Math.min(pollOf(b) / 2, Math.max(1, end - Date.now())));
            closed = !(await dialogTexts(b, document)).includes(opened.dialog);
        }
    }
    return policy ? {policy, stage: 'read', closed} : {policy: null, stage: 'policy-missing', closed};
}

// ---- Use Points/Awards ----
export type RoomMode = 'points' | 'cash' | 'unknown';
const pointsBox = 'input[name="useRewardsPoints"]';
/** The room page's price mode: the points box's own attribute on a fresh render (React reflects the
 * initial state), else the card prices (points figures and no USD, or USD). */
export async function roomMode(b: MarriottBrowser, document: DocumentHandle): Promise<RoomMode> {
    const box = await b.call('dom.read', {document, selector: pointsBox, fields: ['attributes'], attributeNames: ['checked', 'aria-checked'], limit: 4});
    if (box.rows.some(row => attr(row, 'checked') !== undefined || attr(row, 'aria-checked') === 'true')) return 'points';
    const prices = (await b.call('dom.read', {document, selector: `${cardV2} .price`, fields: ['text'], limit: 20, maxTextPerRow: 120})).rows.map(row => clean(row.text)).filter(Boolean);
    if (prices.some(text => /points/i.test(text)) && !prices.some(text => /USD|\$/.test(text))) return 'points';
    return prices.some(text => /USD|\$/.test(text)) ? 'cash' : 'unknown';
}
/** The mode switch's controls, outside the signed-in site header (its account menu names the member). */
const switchButtons = `:is(button, [role="button"], [role="link"], input[type="submit"]):not(header *)${notMember}`;
/** Visible button labels that submit the header search form (Edit itself and room buttons excluded). */
const submitLabel = /^(?:update|update search|search|find hotels|find|search hotels|update rates|show rates|check availability)$/i;
export type ModeSwitch = {document: DocumentHandle} | {reason: 'points-control-unverified' | 'points-actuation-unverified' | 'points-mode-unverified' | 'foreign-landing'; stage: string; document: DocumentHandle | null; expired: boolean};
/** The site's own mode switch on this room page: Edit (when shown), the Use Points/Awards checkbox,
 * the form's submit button (when one appears), then the room page in `wanted` mode (the same document
 * re-rendered or the tab's next room document), its room list rendered. Each stage is sampled. */
export async function switchRoomMode(b: MarriottBrowser, tab: TabHandle, start: DocumentHandle, wanted: 'points' | 'cash', until: number, seen: Set<string>): Promise<ModeSwitch> {
    let document = start;
    const fail = async (reason: Extract<ModeSwitch, {reason: string}>['reason'], stage: string, expired = false): Promise<ModeSwitch> => {
        debugEvent('rates-mode', {source: 'marriott', wanted, stage, outcome: reason});
        if (!expired) await roomStepSample(b, document, `mode-${wanted}-${stage}`, seen).catch(error => { if (unwinds(error)) throw error; });
        return {reason, stage, document, expired};
    };
    const visibleButtons = async () => (await b.call('dom.read', {document, selector: switchButtons, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'role', 'value', 'type'], limit: 200, maxTextPerRow: 60})).rows;
    const buttonsKey = (rows: Row[]) => JSON.stringify(rows.filter(row => row.visible !== false).map(row => clean(row.text) || attr(row, 'value') || ''));
    // Edit opens the header form (or it is already the form's own button).
    const before = await visibleButtons();
    const edit = before.findIndex(row => row.visible !== false && row.tag === 'button' && clean(row.text) === 'Edit');
    // The switch (Edit, the checkbox, Update) is one paced page load: the gap is waited out before its
    // first action and counted again from its submit.
    await b.load();
    if (edit >= 0) {
        const node = await nodeOf(b, document, switchButtons, edit, row => clean(row.text) === 'Edit', ['class']);
        if (!node || !await press(b, document, node)) return fail('points-actuation-unverified', 'edit-click');
        const opened = Math.min(until, Date.now() + 3000), was = buttonsKey(before);
        while (Date.now() < opened) {
            await b.pause(Math.min(pollOf(b) / 2, Math.max(1, opened - Date.now())));
            try { if (buttonsKey(await visibleButtons()) !== was) break; }
            catch (error) {
                if (unwinds(error) || !replaced(error)) throw error;
                const next = await successor(b, tab, document);
                if (next.expired) return fail('foreign-landing', 'edit-expired', true);
                if (!next.document || next.route !== 'marriott.rooms') return fail('points-actuation-unverified', 'edit-navigated');
                document = next.document;
                break;
            }
        }
        await roomStepSample(b, document, `mode-${wanted}-edit-opened`, seen);
    }
    // The points checkbox: the visible one (the opened form's when there are several), toggled when not yet `wanted`.
    const boxes = await b.call('dom.read', {document, selector: pointsBox, fields: ['tag', 'attributes'], attributeNames: ['id', 'checked', 'aria-checked'], limit: 6});
    const shown = boxes.rows.flatMap((row, index) => row.visible !== false ? [index] : []);
    const at = shown.length ? shown.at(-1)! : boxes.rows.length === 1 ? 0 : -1;
    if (at < 0) return fail('points-control-unverified', 'checkbox-missing');
    const boxNode = await nodeOf(b, document, pointsBox, at, () => true, ['name']);
    if (!boxNode || !await press(b, document, boxNode)) return fail('points-actuation-unverified', 'checkbox-click');
    await b.pause(Math.min(pollOf(b) / 2, Math.max(1, until - Date.now())));
    // The form's submit button, when one is shown (else the checkbox applies by itself).
    let submitted = false;
    try {
        const rows = await visibleButtons(), index = rows.findIndex(row => row.visible !== false && submitLabel.test(clean(row.text) || attr(row, 'value') || ''));
        await roomStepSample(b, document, `mode-${wanted}-checkbox`, seen);
        if (index >= 0) {
            const label = clean(rows[index]!.text) || attr(rows[index]!, 'value') || '';
            const node = await nodeOf(b, document, switchButtons, index, row => (clean(row.text) || attr(row, 'value') || '') === label, ['value']);
            if (!node || !await press(b, document, node)) return fail('points-actuation-unverified', 'submit-click');
            b.stamp();
            submitted = true;
        }
    } catch (error) { if (unwinds(error) || !replaced(error)) throw error; submitted = true; }
    // The page in the wanted mode: re-rendered, or the tab's next room document. Live 2026-10-21 the
    // Update navigated to rateListMenu.mi with the tab loading and no document for a while: the mode is
    // read only from the successor then, and the departed document's errors meanwhile (document-changed,
    // then internal-error) are those of that navigation.
    const submittedFrom = submitted ? document : null;
    while (Date.now() < until) {
        await b.pause(Math.min(pollOf(b), Math.max(1, until - Date.now())));
        const next = await successor(b, tab, document);
        if (next.expired) return fail('foreign-landing', 'expired', true);
        if (next.document) {
            if (next.route !== 'marriott.rooms') { document = next.document; return fail(next.route === null ? 'foreign-landing' : 'points-mode-unverified', 'landed-' + (next.route ?? 'unregistered')); }
            document = next.document;
            await roomsRendered(b, document, until);
        } else if (next.navigating) continue;
        try { if (await roomMode(b, document) === wanted) { debugEvent('rates-mode', {source: 'marriott', wanted, stage: submitted ? 'submitted' : 'checkbox', outcome: 'switched', reloaded: document.id !== start.id}); return {document}; } }
        catch (error) { if (unwinds(error) || !replaced(error) && !(document === submittedFrom && departed(error))) throw error; }
    }
    return fail('points-mode-unverified', submitted ? 'submitted-no-mode' : 'no-submit-no-mode');
}
