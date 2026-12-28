/** Delta's search results page: recognition, row and fare reading, and the single guarded act
 * of each page action. This is the local successor of the extension's serialized
 * `deltaDomSearchPage`, rule for rule, reading the page through generic primitives
 * (`DeltaDom`). Each call sees one consistent snapshot and performs at most one act, last. */
import {attr, classes, id, Snapshot, type DeltaDom, type El, type Prefetch} from './dom.js';
import {dateLabel, dateText, deltaOrigin, deltaPaths, providerErrorShown} from './page-rules.js';
import {partialFares, restrictionStep, soldOutBasic, unreadProducts, type BasicCard} from './fare-panels.js';
import {flightTrace} from '../../flight-trace.js';
import {deltaDomNativeCatalog, type DeltaCabinFamily, type DeltaCurrencyDiagnostic, type DeltaCurrencyNode, type DeltaDomCabin, type DeltaDomFare,
    type DeltaDomPageAction, type DeltaDomPageInput, type DeltaDomPageResult, type DeltaDomProduct, type DeltaDomRow, type DeltaDomSearchFailure, type DeltaDomSegment,
    type DeltaEmptyCells, type DeltaFarePanelState, type DeltaLayoutDiagnostic, type DeltaLayoutFamily, type DeltaListDiagnostic, type DeltaQueryDiagnostic} from './dom-protocol.js';

const thrown = ['results-count-label', 'results-active-filters', 'results-limit', 'row-index', 'row-flight-numbers', 'row-cabins', 'row-duplicates', 'details-segment-count',
    'fare-cell-missing', 'results-changed', 'provider-error', 'query-mismatch', 'date-unrecognized', 'page-unrecognized', 'incomplete-results', 'unsupported-products',
    'fare-price-disclaimer', 'fare-currency', 'fare-brand-name', 'fare-amount-format', 'fare-drawer-card', 'fare-return-cell', 'selection-unavailable'];
class Reject { constructor(readonly reason: DeltaDomSearchFailure) {} }

export const clock = (v: string): string => {
    const m = /^(\d{1,2}):([0-5]\d)\s*(am|pm)$/i.exec(v);
    if (!m || +m[1]! < 1 || +m[1]! > 12) throw new Reject('date-unrecognized');
    return String((+m[1]! % 12) + (m[3]!.toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0') + ':' + m[2];
};
export const duration = (v: string): number => {
    const m = /^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(v);
    if (!m || (!m[1] && !m[2])) throw new Reject('date-unrecognized');
    const n = +(m[1] ?? 0) * 60 + +(m[2] ?? 0);
    if (n < 0 || n > 10080) throw new Reject('date-unrecognized');
    return n;
};
/** A displayed fare amount: `$` and whole dollars, optional thousands commas and cents. */
export const amount = (v: string): number => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(v)) throw new Reject('fare-amount-format');
    const n = Number(v.slice(1).replaceAll(',', ''));
    if (!Number.isFinite(n) || n < 0 || n > 1000000) throw new Reject('fare-amount-format');
    return n;
};
/** Live so-int5: a search with $ prices and $USD selected by hand refused on a "miles" label somewhere
 * on the page. Only a selected non-USD tab or a non-USD response refuses; a label elsewhere is traced,
 * value-free, by where it was, and drops at most the fare it sits in. */
const milesLabel = (place: 'widget' | 'cell' | 'drawer') => flightTrace('search', 'delta-miles-label', 'point', {source: 'delta', cause: place});
/** The fare amount on the page, or null for an empty or cut-off `$` amount, which drops only that
 * fare. Any other text (another currency's, say) is refused as before. */
const shownAmount = (v: string): number | null => !v || v.startsWith('$') && !/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(v) ? null : amount(v);
/** A fixed label of the page (never an amount) as a trace word: lower case, a space as `.`, any other
 * mark as `-`, so `One-Way` and `One Way` stay apart; `absent` when nothing is shown. */
export const labelWord = (v: string, most = 24): string => v.toLowerCase().replace(/ /g, '.').replace(/[^a-z0-9.]/g, '-').slice(0, most) || 'absent';
/** Delta's label for a cabin this flight does not have (live 2026-12-24: First cells, SEA to JFK one way).
 * Only a cell whose whole text is this label counts, so one with an amount or anything else never does. */
export const cabinNotOffered = (cellText: string): boolean => /^not\s*offered$/i.test(cellText.trim());
/** Trace words for any other fare cell that shows none of its known fields: its own text with
 * every digit as `n`, so no amount is kept, and each child's tag and classes. */
export const emptyCellWords = (text: string, children: readonly El[]): {text: string; children: string[]} => ({
    text: labelWord(text.replace(/\d/g, 'n'), 40),
    children: children.slice(0, 6).map(e => labelWord([e.tag, ...classes(e)].join(' '), 60)),
});
/** A fare card that names no fare of its cabin, for the trace: its brand label and its heading, or its first
 * text where it has none. Fixed words of the page, with digits masked, so never an amount. */
export const unreadCardWords = (brand: string, heading: string): string => {
    const word = (v: string) => labelWord(v.replace(/\d/g, 'n'));
    return `brand-${word(brand)}.heading-${word(heading)}`;
};
const resolveDate = (v: string, base: string): string => {
    const clean = v.replace(/^Arrives on /, ''), matches: string[] = [];
    for (let offset = -7; offset <= 7; offset++) {
        const d = new Date(Date.parse(base + 'T12:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
        if (dateText(d) === clean || dateText(d).replace(/ (\d)(?=,|$)/, ' 0$1') === clean) matches.push(d);
    }
    if (matches.length !== 1) throw new Reject('date-unrecognized');
    return matches[0]!;
};

const rowActions: readonly DeltaDomPageAction[] = ['open-details', 'read-details', 'close-details', 'open-fares', 'read-fares'];
const lineSelector = '[role="group"][aria-label^="Flight from "]';
const lineFields = ['.flight-line__times-origin', '.flight-line__times-destination', '.flight-line__date-status-destination'].map(facts => ({facts}));
const rowSelectors = [lineSelector, {facts: '[data-analytics-id="flight-card-number-link"]'}, {facts: '[data-testid="flight-card-header-duration"]'}, '.fare-cell-desktop'];
const cellSelectors = ['.brand-name', '.sold-out-fare-cell', '.rounded-amount', '.fare-cell-trip-type', '.from-label'].map(facts => ({facts}));
const drawerControls = '[data-testid="drawer-footer-price-revenue-amount"],[data-testid="drawer-footer-price-revenue-label"],[data-testid="drawer-card-select-button"],[data-testid="drawer-card-restriction-checkbox"],button,input,select,textarea,a[href],[role="button"],[role="checkbox"],[role="link"]';
const cardSelectors = ['[data-testid="drawer-card-brand-name"]', '[data-testid="drawer-card-sold-out"]', '[data-testid="drawer-footer-price-revenue-amount"]',
    '[data-testid="drawer-footer-price-revenue-label"]', '[data-testid="drawer-card-select-button"]', drawerControls].map(facts => ({facts}));

/** A row's response identity, as `deltaCurrencyIdentities` keys a phase's flights on `date`. */
export const deltaRowIdentity = (r: DeltaDomRow, date: string): string => JSON.stringify([r.origin, r.destination, date, r.departureTime, r.arrivalDate, r.arrivalTime, r.stops, r.flightNumbers]);
/** Every row is a distinct flight and every proof identity is one of them: the response's row
 * proof matches the page's rows. Used only to settle the offers observer; it never refuses a page. */
export const deltaRowsMatchProof = (rows: DeltaDomRow[], proof: string[], date: string): boolean => {
    const identities = rows.map(r => deltaRowIdentity(r, date));
    return proof.length > 0 && new Set(proof).size === proof.length && new Set(identities).size === identities.length && proof.every(k => identities.includes(k));
};

export async function deltaResultsPage(dom: DeltaDom, action: DeltaDomPageAction, input: DeltaDomPageInput): Promise<DeltaDomPageResult> {
    const nativeCatalog = deltaDomNativeCatalog, s = new Snapshot(dom);
    let currency: DeltaCurrencyDiagnostic | undefined, query: DeltaQueryDiagnostic | undefined, layout: DeltaLayoutDiagnostic | undefined;
    const error = (reason: DeltaDomSearchFailure): DeltaDomPageResult => ({state: 'error', reason,
        ...(layout && ((reason === 'unsupported-products' && layout.kind === 'products') || (reason === 'details-modal-unsupported' && layout.kind === 'details')) ? {layout} : {}),
        ...(reason === 'query-mismatch' && query ? {query} : {}), ...(currency && reason.startsWith('fare-currency') ? {currency} : {})});
    const reject = (reason: DeltaDomSearchFailure): never => { throw new Reject(reason); };
    const queryError = (check: DeltaQueryDiagnostic['check']) => { query = {phase: input.phase, action, check}; return error('query-mismatch'); };
    const rejectQuery = (check: DeltaQueryDiagnostic['check']): never => { queryError(check); throw new Reject('query-mismatch'); };
    const products = Object.fromEntries(Object.entries(nativeCatalog).filter(([, native]) => native.product).map(([code, native]) => [code, native.product])) as Partial<Record<DeltaDomCabin, DeltaDomProduct>>;
    const familyOf = (product: DeltaDomProduct) => product.slice(0, product.lastIndexOf(' '));
    // What the page's fixed labels said where they were not the known ones, once per read: the reason a
    // search refused them must be readable from its trace (live 2026-12-24: it was not).
    const traced = new Set<string>();
    const noteLabel = (step: string, cause: string) => { if (!traced.has(step + cause)) { traced.add(step + cause); flightTrace('search', step, 'point', {source: 'delta', cause}); } };
    const families = [...new Set(Object.values(nativeCatalog).map(native => native.family))];
    const enabled = (e: El) => e.props.disabled !== true && attr(e, 'aria-disabled') !== 'true';
    const click = async (e: El | null) => { if (!e || !e.visible || !enabled(e)) reject('page-unrecognized'); await dom.act(e!, {kind: 'click'}); };
    try {
        const guarded = Object.hasOwn(input, 'expectedSummaryKeys') || Object.hasOwn(input, 'cabinSummaryKeys');
        const expected = input.expectedSummaryKeys, allowed = input.cabinSummaryKeys;
        const keys = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 50 && value.every(k => typeof k === 'string' && k.length > 0 && k.length <= 1600) && new Set(value).size === value.length;
        if (guarded && (!keys(expected) || !expected.length || !keys(allowed) || !allowed.every(k => expected.includes(k)))) return error('results-changed');
        if (input.summaryOnly !== undefined && input.summaryOnly !== true) return error('results-changed');
        if (input.summaryOnly && (action !== 'state' && action !== 'show-more-results' || input.key !== undefined || input.retainedKeys !== undefined)) return error('selection-unavailable');
        const q = {...input.query, returnDate: input.query.returnDate ?? null}, phase = input.phase, oneWay = q.returnDate === null;
        if (oneWay && (phase !== 'outbound' || q.outboundFlight != null || q.outboundFare != null)) return queryError('phase-label');
        if (oneWay && (action === 'select' || action === 'acknowledge-basic')) return error('selection-unavailable');
        const base = phase === 'outbound' ? q.depart : q.returnDate!;
        const page = await dom.page();
        if (page.origin !== deltaOrigin) return error('page-unrecognized');
        if (await providerErrorShown(dom)) return error('provider-error');
        if (page.pathname !== (phase === 'outbound' ? deltaPaths.outbound : deltaPaths.return)) return queryError('path');
        const route = phase === 'outbound' ? [q.origin, q.destination] : [q.destination, q.origin];
        const routeControl = `[aria-label="Edit flight destination from ${q.origin} to ${q.destination}"]`, tripControl = `[aria-label="Edit trip type: ${oneWay ? 'One Way' : 'Round Trip'}"]`;
        const groupSelector = `[role="group"][aria-label="Flight from ${route[0]} to ${route[1]}"]`;
        // Facts only for matches read for text, presence or counts (G0 handle budget).
        await s.prefetch([{facts: routeControl}, {facts: tripControl}, {facts: '[aria-label="Edit passenger count: 1 Passenger"]'}, {facts: '[aria-label^="Edit travel dates:"]'}, {facts: '[data-testid="flight-context-info-label"]'},
            {facts: '[data-testid="flight-context-info-date"]'}, '[data-testid="flight-context-info-airport-codes"]', {facts: '[data-testid="flight-context-info-price-disclaimer"]'},
            '[data-testid="shopping-price-in-tabs"]', '[id^="flight-results-grid-"]', '[data-testid="sort-and-filter-desktop"]', '[data-testid="selected-flight-bar"]',
            'dialog[open]', {facts: '[id^="mach-cabin-header-desktop-"]'}]);
        {
            // The reads under the first read's roots, packed into one round trip: route codes,
            // currency tabs, filter fields, the selected summary and a row action's recorded row.
            // A prefetch only reads; every check below decides exactly as before.
            const groups: {selectors: Prefetch[]; root: El}[] = [];
            const under = async (selector: string, selectors: Prefetch[]) => { const e = await s.one(selector); if (e) groups.push({selectors, root: e}); };
            await under('[data-testid="flight-context-info-airport-codes"]', [{facts: 'div'}]);
            for (const w of await s.raw('[data-testid="shopping-price-in-tabs"]')) groups.push({selectors: ['[role="tab"],button', {facts: '[role="tab"]'}], root: w});
            await under('[data-testid="sort-and-filter-desktop"]', [{facts: '.results-label'}, {facts: '.sort-filter__footer-filter-count'}]);
            if (phase === 'return') await under('[data-testid="selected-flight-bar"]', [{facts: '[role="img"]'}, {facts: 'idp-selected-flight-date'}, {facts: 'idp-selected-flight-time span'}, 'idp-selected-flight-brand']);
            const recorded = input.rowIndex !== undefined && rowActions.includes(action) ? (await s.all('[id^="flight-results-grid-"]'))[input.rowIndex] : undefined;
            if (recorded) groups.push({selectors: rowSelectors, root: recorded});
            await s.prefetchAcross(groups);
        }
        if (!await s.oneFacts(routeControl)) return queryError('search-route-control');
        if (!await s.oneFacts(tripControl)) return queryError('trip-control');
        if (!await s.oneFacts('[aria-label="Edit passenger count: 1 Passenger"]')) return queryError('passenger-control');
        const dates = await s.field('[aria-label^="Edit travel dates:"]');
        const expectedDates = q.returnDate === null ? dateLabel(q.depart) : dateLabel(q.depart) + ' - ' + (q.depart.slice(0, 7) === q.returnDate.slice(0, 7) ? String(Number(q.returnDate.slice(-2))) : dateLabel(q.returnDate));
        if (dates !== expectedDates) return queryError('travel-dates');
        if (await s.field('[data-testid="flight-context-info-label"]') !== (oneWay ? 'One Way' : phase === 'outbound' ? 'Outbound' : 'Return')) return queryError('phase-label');
        if (await s.field('[data-testid="flight-context-info-date"]') !== dateText(base, true)) return queryError('phase-date');
        const routes = await s.one('[data-testid="flight-context-info-airport-codes"]');
        if (!routes || (await s.allFacts('div', routes)).map(e => e.text).filter(Boolean).join(' ') !== route.join(' ')) return queryError('route-codes');
        const disclaimer = await s.field('[data-testid="flight-context-info-price-disclaimer"]');
        if (disclaimer !== (oneWay ? 'Fares are per passenger, including taxes and fees.' : 'Fares are round-trip per passenger, including taxes and fees.')) {
            noteLabel('delta-price-disclaimer', `shown-${labelWord(disclaimer, 56)}`);
            return error('fare-price-disclaimer');
        }
        const currencyCheck = async (): Promise<DeltaDomPageResult | null> => {
            const widgets = await s.raw('[data-testid="shopping-price-in-tabs"]');
            const flightRows = Math.min(51, (await s.all('[id^="flight-results-grid-"]')).length);
            currency = {flightRows, visibility: 'other', readyState: page.readyState, truncated: false, nodes: []};
            if (!widgets.length) return error('fare-currency-widget-absent');
            // Both responsive controls describe the grid's selected price mode. Capture their
            // controls even when a visible placeholder has not mounted its tabs.
            const elements: {e: El; parent: number}[] = [];
            for (const w of widgets.slice(0, 3)) {
                if (elements.some(x => x.e.node === w.node)) continue;
                const at = elements.length; elements.push({e: w, parent: -1});
                for (const c of await s.raw('[role="tab"],button', w)) if (!elements.some(x => x.e.node === c.node)) elements.push({e: c, parent: at});
            }
            const label = (v: string): DeltaCurrencyNode['text'] => !v ? 'empty' : /^\$?\s*USD$/.test(v) ? 'usd' : /^miles$/i.test(v) ? 'miles' : /USD/.test(v) ? /miles/i.test(v) ? 'usd-and-miles' : 'usd-decorated' : 'other';
            currency = {flightRows, visibility: 'other', readyState: page.readyState, truncated: widgets.length > 3 || elements.length > 32, nodes: elements.slice(0, 32).map(({e, parent}): DeltaCurrencyNode => {
                const tag = e.tag, role = attr(e, 'role');
                const state = (attribute: string): DeltaCurrencyNode['selected'] => { const value = attr(e, attribute); return value === null ? 'none' : value === 'true' || value === 'false' ? value : 'other'; };
                return {parent, tag: ['button', 'span', 'div', 'label', 'input'].includes(tag) ? tag as DeltaCurrencyNode['tag'] : 'other',
                    role: role === null ? 'none' : ['tab', 'tablist', 'radio', 'radiogroup', 'button'].includes(role) ? role as DeltaCurrencyNode['role'] : 'other',
                    ariaLabel: label((attr(e, 'aria-label') ?? '').trim()), ariaHidden: state('aria-hidden'), selected: state('aria-selected'), pressed: state('aria-pressed'), checked: state('aria-checked'),
                    inputChecked: tag === 'input' ? e.props.checked === true : null, disabled: e.props.disabled === true, visible: e.visible, display: e.visible ? 'other' : 'none',
                    text: label(e.text), selectedClass: classes(e).some(c => /(^|[-_])(selected|active|checked)([-_]|$)/i.test(c))};
            })};
            const shown = widgets.filter(w => w.visible);
            if (widgets.length > 2 || shown.length > 1) return error('fare-currency-widget-multiple');
            const groups: El[][] = [];
            for (const w of widgets) { const tabs = await s.rawFacts('[role="tab"]', w); if (tabs.length) groups.push(tabs); }
            if (!groups.length) {
                if (!shown.length) return error('fare-currency-widget-hidden');
                for (const w of widgets) if ((await s.rawFacts('*:not(:has(*))', w)).some(e => e.visible && /miles/i.test(e.text))) { milesLabel('widget'); break; }
                return error('fare-currency-tabs-absent');
            }
            const selected: El[] = [];
            for (const tabs of groups) {
                const picked = tabs.filter(t => attr(t, 'aria-selected') === 'true');
                if (!picked.length) return error('fare-currency-selection-absent');
                if (picked.length !== 1) return error('fare-currency-selection-multiple');
                const value = picked[0]!.text;
                if (value !== '$USD') return error(!value ? 'fare-currency-text-empty' : value.replaceAll(' ', '') === '$USD' ? 'fare-currency-usd-spacing' : /USD/.test(value) ? 'fare-currency-usd-decoration' : /miles/i.test(value) ? 'fare-currency-miles' : 'fare-currency');
                if (tabs.some(t => !['true', 'false'].includes(attr(t, 'aria-selected') ?? ''))) return error('fare-currency');
                const names = tabs.map(t => t.text);
                if (new Set(names).size !== names.length || names.some(n => !['$USD', 'Miles', 'Miles + Cash'].includes(n))) return error('fare-currency');
                selected.push(picked[0]!);
            }
            return selected.some(e => e.visible) ? null : error('fare-currency-widget-hidden');
        };
        const currencyFailure = await currencyCheck();
        // Live so-fl1..so-int4: a background tab never mounts the currency tabs, and the offers response
        // is often missed. The page is then enough: this origin and price disclaimer (checked above)
        // with `$` amounts are USD. Refused: a selected non-USD tab, a miles label, or a captured
        // response that says another currency. Until a row shows, the missing tabs are still loading.
        const fromPage = currencyFailure?.state === 'error' && ['fare-currency-widget-absent', 'fare-currency-widget-hidden', 'fare-currency-tabs-absent'].includes(currencyFailure.reason);
        if (currencyFailure && (!fromPage || !currency?.flightRows)) return currencyFailure;
        // Also with $USD selected: in every traced search that captured its response (20, Dec 2026) that
        // response was all USD, so one in another currency contradicts the page.
        if (input.responseNotUsd) return error('fare-currency');
        const milesShown = async (root: El, selector = '*:not(:has(*))') => /miles/i.test(root.text) && (await s.allFacts(selector, root)).some(e => /miles/i.test(e.text));
        if (phase === 'return') {
            const selected = input.selected, bar = await s.one('[data-testid="selected-flight-bar"]');
            if (!selected || !bar) return queryError('selected-summary');
            await s.prefetch([{facts: '[role="img"]'}, {facts: 'idp-selected-flight-date'}, {facts: 'idp-selected-flight-time span'}, 'idp-selected-flight-brand'], bar);
            if (attr(await s.oneFacts('[role="img"]', bar), 'aria-label') !== `${q.origin} ${q.destination}` || await s.field('idp-selected-flight-date', bar) !== dateText(q.depart).replace(/ (\d)(?=,|$)/, ' 0$1')) return queryError('selected-summary');
            const clocks = (await s.allFacts('idp-selected-flight-time span', bar)).map(e => clock(e.text));
            if (clocks.length !== 2 || clocks[0] !== selected.departureTime || clocks[1] !== selected.arrivalTime) return queryError('selected-times');
            const brand = await s.one('idp-selected-flight-brand', bar);
            if (!brand) return queryError('selected-product');
            const label = await s.field('span', brand), native = await s.field('div > div', brand);
            if (native !== 'Delta ' + q.outboundFare || !label.includes(',') || duration(label.slice(label.indexOf(',') + 1).trim()) !== selected.durationMinutes) return queryError('selected-product');
        }
        const filter = await s.one('[data-testid="sort-and-filter-desktop"]');
        if (action === 'open-filter' && !guarded) {
            if (!filter) await click(await s.one('[data-testid="sort-and-filter-button"] button'));
            return {state: 'acted'};
        }
        if (action === 'close-filter' && !guarded) { if (filter) await click(await s.one('button[aria-label="Close Sort & Filter"]', filter)); return {state: 'acted'}; }
        // Count fields may remain in the DOM after the panel closes; they must have been
        // positively observed by the flow before capture. Keep it open during reading.
        if (!filter) return {state: 'waiting', reason: 'results-filter-missing'};
        await s.prefetch([{facts: '.results-label'}, {facts: '.sort-filter__footer-filter-count'}], filter);
        const count = /^(\d+) Flight Results$/.exec(await s.field('.results-label', filter));
        if (!count) return error('results-count-label');
        if (await s.field('.sort-filter__footer-filter-count', filter) !== '0') return error('results-active-filters');
        const total = Number(count[1]);
        if (total > 50) return error('results-limit');
        if (total === 0) return error('no-results');
        const grid = await s.all('[id^="flight-results-grid-"]');
        if (guarded && (total !== expected!.length || grid.length !== total)) return error('results-changed');
        let partialList: DeltaListDiagnostic | undefined;
        if (grid.length !== total) {
            let truncated = false;
            const cap = (n: number) => { if (n > 10000) { truncated = true; return 10000; } return n; };
            const indexed = grid.filter(e => /^flight-results-grid-\d+$/.test(id(e)));
            if (indexed.length > 51) truncated = true;
            const controls: DeltaListDiagnostic['controls'] = [];
            for (const button of await s.all('button')) {
                const label = (attr(button, 'aria-label') || button.text).replace(/\s+/g, ' ').trim().toLowerCase();
                if (!/^(?:show|view|load) (?:more|all)(?: flights| results)?$|^more flights$|^see more results$/.test(label)) continue;
                if (controls.length === 8) { truncated = true; break; }
                const category = label === 'see more results' ? 'see-more' : label.startsWith('show more') ? 'show-more' : label.startsWith('view more') ? 'view-more' : label.startsWith('load more') ? 'load-more' : label.startsWith('show all') ? 'show-all' : label.startsWith('view all') ? 'view-all' : label === 'more flights' ? 'more-flights' : 'other';
                controls.push({label: category, enabled: enabled(button)});
            }
            const list: DeltaListDiagnostic = {total, visibleGrids: cap(grid.length), allGrids: cap((await s.all(groupSelector)).length), indexedGrids: cap(indexed.length), otherGrids: cap(grid.length - indexed.length),
                indices: indexed.slice(0, 51).map(e => cap(Number(id(e).slice('flight-results-grid-'.length)))), truncated, controls};
            list.truncated = truncated; partialList = list;
            if (action !== 'show-more-results') return {state: 'waiting', reason: 'row-count-mismatch', list};
        }
        if (partialList && (partialList.truncated || grid.length <= 0 || grid.length >= total || input.expectedRows !== grid.length || partialList.allGrids !== grid.length || partialList.indexedGrids !== grid.length || partialList.otherGrids !== 0 || partialList.indices.some((value, index) => value !== index)))
            return {state: 'waiting', reason: 'row-count-mismatch', list: partialList};
        // A row action with its recorded index reads only that row, and on every poll requires
        // the row's key to equal `input.key` before reading or acting; the action then uses the
        // handles of this same read. The whole list is checked by 'state' reads, at capture end
        // and by select/acknowledge-basic (which change the page), never skipped there.
        const targeted = input.rowIndex !== undefined && rowActions.includes(action);
        if (targeted && (!Number.isInteger(input.rowIndex) || input.rowIndex! < 0 || input.rowIndex! >= grid.length)) return error('results-changed');
        const indexes = targeted ? [input.rowIndex!] : [...grid.keys()];
        // Every row's reads are packed across rows (16 per round trip), then evaluated in row
        // order exactly as before; a prefetch never decides anything. A targeted row's cells
        // are read with its line fields.
        await s.prefetchAcross(indexes.map(index => ({selectors: rowSelectors, root: grid[index]!})));
        const second: {selectors: Prefetch[]; root: El}[] = [];
        for (const index of indexes) {
            const line = await s.one(lineSelector, grid[index]!); if (line) second.push({selectors: lineFields, root: line});
            if (targeted) for (const root of await s.all('.fare-cell-desktop', grid[index]!)) second.push({selectors: cellSelectors, root});
        }
        await s.prefetchAcross(second);
        const summaries: DeltaDomRow[] = [];
        for (const index of indexes) {
            const e = grid[index]!;
            if (id(e) !== `flight-results-grid-${index}`) reject('row-index');
            const line = await s.one(lineSelector, e);
            if (!line || attr(line, 'aria-label') !== `Flight from ${route[0]} to ${route[1]}`) rejectQuery('row-route');
            const numbers = (await s.allFacts('[data-analytics-id="flight-card-number-link"]', e)).map(x => { const m = /^([A-Z0-9]{2}\d{1,4})(?:\s|,|$)/.exec(x.text); if (!m) reject('page-unrecognized'); return m![1]!; });
            if (numbers.length < 1 || numbers.length > 4) reject('row-flight-numbers');
            const departureTime = clock(await s.field('.flight-line__times-origin', line!)), arrivalTime = clock(await s.field('.flight-line__times-destination', line!));
            const advisory = await s.field('.flight-line__date-status-destination', line!); const arrivalDate = advisory ? resolveDate(advisory, base) : base;
            const durationFields = (await s.allFacts('[data-testid="flight-card-header-duration"]', e)).map(x => x.text).filter(Boolean);
            if (durationFields.length !== 1) reject('date-unrecognized');
            const durationMinutes = duration(durationFields[0]!);
            if (durationMinutes < 1) reject('date-unrecognized');
            const row = {origin: route[0]!, destination: route[1]!, departureTime, arrivalTime, arrivalDate, durationMinutes, stops: numbers.length - 1, flightNumbers: numbers, cabins: [] as DeltaDomCabin[]};
            summaries.push({key: JSON.stringify(row), ...row});
        }
        const summaryKeys = summaries.map(r => r.key);
        if (new Set(summaryKeys).size !== summaries.length) return error('row-duplicates');
        if (guarded && !targeted && JSON.stringify(summaryKeys) !== JSON.stringify(expected)) return error('results-changed');
        if (guarded && targeted && expected![input.rowIndex!] !== summaryKeys[0]) return error('results-changed');
        const headers = (await s.allFacts('[id^="mach-cabin-header-desktop-"]')).length;
        const rows: DeltaDomRow[] = [], empty: {row: number; code: DeltaDomCabin; cell: El; asked: boolean}[] = [];
        let cellCount = 0, emptyCells: DeltaEmptyCells | undefined;
        const cellRead = (summary: DeltaDomRow) => !(input.summaryOnly || guarded && !allowed!.includes(summary.key));
        const cellGroups: {selectors: typeof cellSelectors; root: El}[] = [];
        for (const [at, summary] of summaries.entries()) if (cellRead(summary)) for (const root of await s.all('.fare-cell-desktop', grid[indexes[at]!]!)) cellGroups.push({selectors: cellSelectors, root});
        await s.prefetchAcross(cellGroups);
        for (const [at, summary] of summaries.entries()) {
            if (!cellRead(summary)) { rows.push(summary); continue; }
            const index = indexes[at]!, e = grid[index]!, numbers = summary.flightNumbers;
            const familyLabel = (value: string): DeltaLayoutFamily => {
                const clean = value.replace(/^Delta\s+/, '').replace(/[®,]+$/, '').trim();
                return ({Main: 'main', Comfort: 'comfort', First: 'first', 'Premium Select': 'premium-select', One: 'delta-one', 'Basic Business': 'basic-business', '': 'empty'} as Record<string, DeltaLayoutFamily>)[clean] ?? 'other';
            };
            const codePrefix = 'grid-row-' + index + '-fare-cell-desktop-';
            const cells = await s.all('.fare-cell-desktop', e);
            // A business product we never return is skipped, never a reason to reject the page,
            // in every search. Its column is known only by the header text the diagnostic below
            // recognises; no native code has been observed. Every other unknown column refuses.
            // The column stays in grid validation (ids, duplicates, header count) and is left
            // out only when reading cabins.
            const skipped = new Set<string>();
            for (const c of cells) {
                const suffix = id(c).startsWith(codePrefix) ? id(c).slice(codePrefix.length) : '';
                if (/^[A-Z][A-Z0-9]{0,15}$/.test(suffix) && !Object.hasOwn(nativeCatalog, suffix) && await s.field('#mach-cabin-header-desktop-' + suffix) === 'Basic Business') skipped.add(suffix);
            }
            const unknown = cells.filter(c => id(c).startsWith(codePrefix) && !Object.hasOwn(nativeCatalog, id(c).slice(codePrefix.length)) && !skipped.has(id(c).slice(codePrefix.length)));
            if (unknown.length) {
                let truncated = unknown.length > 8;
                const entries = [];
                for (const c of unknown.slice(0, 8)) {
                    const suffix = id(c).slice(codePrefix.length), code = /^[A-Z][A-Z0-9]{0,15}$/.test(suffix) ? suffix : null, brands = (await s.allFacts('.brand-name', c)).map(x => x.text);
                    if (code === null || brands.length > 4) truncated = true;
                    entries.push({code, header: code ? familyLabel(await s.field('#mach-cabin-header-desktop-' + code)) : 'other' as DeltaLayoutFamily, brands: brands.slice(0, 4).map(familyLabel)});
                }
                layout = {kind: 'products', phase, action, rowIndex: index, rowCount: total, truncated, products: entries}; reject('unsupported-products');
            }
            const mixedCabins: Partial<Record<DeltaDomCabin, DeltaCabinFamily[]>> = {};
            const codes = cells.map(c => { if (!id(c).startsWith(codePrefix)) reject('row-cabins'); const code = id(c).slice(codePrefix.length); if (!Object.hasOwn(nativeCatalog, code) && !skipped.has(code)) reject('unsupported-products'); return code as DeltaDomCabin; });
            if (!codes.length || new Set(codes).size !== codes.length || codes.length !== headers) reject('row-cabins');
            const cabins: DeltaDomCabin[] = [];
            cellCount += cells.length;
            for (const [i, code] of codes.entries()) {
                // A valid row whose only inventory is the skipped column contributes no cabin.
                if (skipped.has(code)) continue;
                const c = cells[i]!;
                if (!(await Promise.all(cellSelectors.map(f => s.allFacts(f.facts, c)))).flat().some(e => e.text)) {
                    // The flight has no such cabin: left out of its cabins, like a column that is not there.
                    if (cabinNotOffered(c.text)) continue;
                    empty.push({row: index, code, cell: c, asked: !input.outsideCabins?.includes(code)});
                    continue;
                }
                // Never read for a one-way search that did not ask for this cabin (search.ts).
                if (input.outsideCabins?.includes(code)) continue;
                if (fromPage && await milesShown(c)) { milesLabel('cell'); continue; }
                const names = (await s.allFacts('.brand-name', c)).map(x => x.text), sold = await s.allFacts('.sold-out-fare-cell', c);
                if (names.length <= 1 && !names.some(Boolean) && sold.length === 1 && sold[0]!.text === 'Sold Out' && !(await s.allFacts('.rounded-amount', c)).length) {
                    if (phase === 'return' || !nativeCatalog[code].product) cabins.push(code);
                    continue;
                }
                const unknownBrand = (): never => { noteLabel('delta-fare-brand', `names-${names.length}.sold-${sold.length}.first-${labelWord(names[0] ?? '')}`); return reject('fare-brand-name'); };
                if (sold.length) unknownBrand();
                if (oneWay) {
                    const tripType = await s.field('.fare-cell-trip-type', c), from = await s.field('.from-label', c);
                    if (tripType !== 'One-Way' || from) { noteLabel('delta-fare-cell', `trip-${labelWord(tripType)}.from-${labelWord(from)}`); reject('fare-price-disclaimer'); }
                }
                const native = nativeCatalog[code], family = native.family;
                const familyName = (name: string, f: DeltaCabinFamily, suffix = '') => name === 'Delta ' + f + suffix || f === 'One' && name === 'Delta One®' + suffix;
                if (names.length === 1 && ((phase === 'outbound' || !native.product ? familyName(names[0]!, family) : names[0] === 'Delta ' + native.product) || oneWay && !!native.product && names[0] === code)) { cabins.push(code); continue; }
                // Only the observed outbound family-list grammar is supported. Return
                // experience-list layouts require independent provider evidence.
                if (phase !== 'outbound' || names.length < 2 || names.length > Math.min(4, numbers.length)) unknownBrand();
                const labels = names.map((name, j) => {
                    const suffix = j < names.length - 1 ? ',' : '';
                    const label = families.find(f => familyName(name, f, suffix)); if (!label) unknownBrand(); return label as DeltaCabinFamily;
                });
                if (new Set(labels).size !== labels.length || !labels.includes(family as DeltaCabinFamily)) unknownBrand();
                mixedCabins[code] = labels; cabins.push(code);
            }
            const {key: summaryKey, ...rowFields} = summary; void summaryKey;
            const row = {...rowFields, cabins, ...(Object.keys(mixedCabins).length ? {mixedCabins} : {})};
            rows.push({key: JSON.stringify(row), ...row});
        }
        // A cell with none of its known fields is not read as "no fare": a 'state' read waits for it (the
        // caller bounds the wait) and every other action refuses. What it holds is described for the trace.
        const missing = empty.filter(e => e.asked), first = missing[0] ?? empty[0];
        if (first) emptyCells = {row: first.row, rows: rows.length, code: first.code, asked: missing.length, empty: empty.length, cells: cellCount, headers,
            hiddenFields: (await Promise.all(cellSelectors.map(f => s.rawFacts(f.facts, first.cell)))).flat().filter(e => !e.visible).length,
            ...emptyCellWords(first.cell.text, await s.rawFacts(':scope > *', first.cell))};
        if (missing.length) {
            if (action !== 'state') return error('fare-cell-missing');
            if (input.reveal) await dom.act(missing[0]!.cell, {kind: 'scroll', block: 'center'});
            return {state: 'waiting', reason: 'fare-cell-missing', emptyCells: emptyCells!};
        }
        if (new Set(rows.map(r => r.key)).size !== rows.length) return error('row-duplicates');
        if (action === 'open-filter') return {state: 'acted'};
        if (action === 'close-filter') { await click(await s.one('button[aria-label="Close Sort & Filter"]', filter)); return {state: 'acted'}; }
        if (action === 'show-more-results') {
            if (!partialList) return {state: 'acted'};
            const buttons = (await s.all('button.see-more-button')).filter(e => e.text === 'See More Results');
            if (buttons.length !== 1 || !enabled(buttons[0]!)) return {state: 'waiting', reason: 'row-count-mismatch', list: partialList};
            await click(buttons[0]!); return {state: 'acted'};
        }
        if (action === 'state') return {state: 'rows', rows, ...(emptyCells ? {emptyCells} : {})};
        const at = rows.findIndex(r => r.key === input.key), idx = indexes[at] ?? -1, row = rows[at], element = grid[idx];
        // The recorded row no longer holds this key: the list changed under the action.
        if (targeted && !row) return error('results-changed');
        if (!row || !element || guarded && !allowed!.includes(summaries[at]!.key)) return error('selection-unavailable');
        if (action === 'open-details') {
            if ((await s.all('dialog[open]')).length) return error('page-unrecognized');
            await click(await s.one('[data-analytics-id="flight-card-details-link"]', element)); return {state: 'acted'};
        }
        if (action === 'close-details') { const dialog = await s.one('dialog[open].flight-details-modal'); if (dialog) await click(await s.one('[aria-label="close"]', dialog)); return {state: 'acted'}; }
        if (action === 'read-details') return await readDetails(s, row, idx, total, phase, action, base, l => { layout = l; }, rejectQuery) ?? error('details-modal-unsupported');
        const cabin = input.cabin;
        if (!cabin || !row.cabins.includes(cabin)) return error('selection-unavailable');
        if (!nativeCatalog[cabin].product) return error('unsupported-products');
        const cell = await s.one(`#grid-row-${idx}-fare-cell-desktop-${cabin}`, element);
        if (!cell) return error('fare-cell-missing');
        const product = products[cabin]!, family = familyOf(product);
        // Drawers re-render on every open, so each element read with a handle is a new one.
        // Handles only for roots, action targets and identity comparisons; facts otherwise.
        await s.prefetch(['[data-testid="drawer-card"]', '[data-testid="drawer-cabins-list"][role="list"]', {facts: 'idp-drawer-skeleton,.drawer-skeleton'}, '[data-testid="drawer-card-restriction-checkbox"]'], element);
        const cardFacts = async (card: El) => { await s.prefetch(cardSelectors, card); };
        const allCardFacts = async (cards: El[], more: {selectors: Prefetch[]; root: El}[] = []) => { await s.prefetchAcross([...more, ...cards.map(root => ({selectors: cardSelectors, root}))]); };
        const brandName = async (card: El | undefined) => card ? s.field('[data-testid="drawer-card-brand-name"]', card) : '';
        const panelState = async (): Promise<DeltaFarePanelState> => {
            let truncated = false;
            const cap = (n: number) => { if (n > 32) truncated = true; return Math.min(n, 32); };
            const cards = await s.all('[data-testid="drawer-card"]', element);
            const lists = await s.raw('[data-testid="drawer-cabins-list"][role="list"]', element), shown = lists.filter(l => l.visible);
            let matching = 0, items = 0;
            for (const c of cards) { await cardFacts(c); if ((await brandName(c)).startsWith(family + ' ')) matching++; }
            for (const l of shown) items += (await s.rawFacts(':scope > [role="listitem"]', l)).length;
            const counts = {skeletons: cap((await s.allFacts('idp-drawer-skeleton,.drawer-skeleton', element)).length), cards: cap(cards.length), matchingCards: cap(matching), lists: cap(lists.length), visibleLists: cap(shown.length), listItems: cap(items)};
            return {...counts, truncated, visibility: 'other', readyState: page.readyState};
        };
        const fareWaiting = async (reason: DeltaDomSearchFailure): Promise<DeltaDomPageResult> => ({state: 'waiting', reason, farePanel: await panelState()});
        // Never infer a fare from a placeholder. Even hidden controls or prices disqualify it.
        // A sold-out Basic fare is one too, by its short label (`soldOutBasic`).
        const basicCard = async (card: El, at: number, cards: El[]): Promise<BasicCard> => {
            const labels = await s.raw('[data-testid="drawer-card-brand-name"]', card), markers = await s.raw('[data-testid="drawer-card-sold-out"]', card);
            const headings = await s.raw('div.text-heading.text-label-lg-semibold', card), heading = headings[0], next = cards.slice(at + 1, at + 3);
            const sold = (await s.raw('div.text-disabled', card)).filter(node => node.text === 'Sold Out'), names: string[] = [];
            for (const other of next) { await cardFacts(other); names.push(await brandName(other)); }
            return {family, at, cards: cards.length, headings: headings.length, headingVisible: heading?.visible === true, headingChildren: heading ? (await s.rawFacts('*', heading)).length : 0,
                headingDisabled: !!heading && classes(heading).includes('!text-disabled'), labelsElsewhere: labels.filter(label => label.node !== heading?.node).length,
                soldOut: sold.length, soldOutVisible: sold[0]?.visible === true, markersElsewhere: markers.filter(marker => marker.node !== sold[0]?.node).length, next: names};
        };
        const placeholder = async (card: El, index: number, cards: El[]): Promise<boolean> => {
            await cardFacts(card);
            if ((await s.rawFacts(drawerControls, card)).length) return false;
            // A control-free card: rare, and compared by identity below, so read with handles.
            const labels = await s.raw('[data-testid="drawer-card-brand-name"]', card), markers = await s.raw('[data-testid="drawer-card-sold-out"]', card);
            const headings = await s.raw('div.text-heading.text-label-lg-semibold', card);
            if (!headings.length || !headings.some(h => h.text === 'Basic'))
                return labels.length <= 1 && labels.every(label => label.text === '') && markers.length === 1 && markers[0]!.visible && markers[0]!.text === 'Sold Out';
            return soldOutBasic(await basicCard(card, index, cards));
        };
        // Enough to say, from one run, what the card is: its words, its place and every condition of `soldOutBasic`.
        const noteUnreadCard = async (card: El, at: number, cards: El[]) => {
            const labels = await s.raw('[data-testid="drawer-card-brand-name"]', card), headings = await s.raw('div.text-heading.text-label-lg-semibold', card);
            const first = headings[0]?.text || (await s.allFacts('*:not(:has(*))', card)).find(e => e.text)?.text || '';
            const seen = await basicCard(card, at, cards);
            const soldOut = (selector: string) => s.rawFacts(selector, card).then(found => found.filter(e => e.visible && e.text === 'Sold Out').length);
            flightTrace('search', 'delta-fare-card-unread', 'point', {source: 'delta', cause: unreadCardWords(labels[0]?.text ?? '', first),
                counts: {at, cards: cards.length, labels: labels.length, headings: headings.length, 'disabled-headings': headings.filter(h => classes(h).includes('!text-disabled')).length,
                    'sold-out-markers': await soldOut('[data-testid="drawer-card-sold-out"]'), 'sold-out-texts': await soldOut('div.text-disabled'), controls: (await s.rawFacts(drawerControls, card)).length,
                    'heading-visible': Number(seen.headingVisible), 'heading-children': seen.headingChildren, 'labels-elsewhere': seen.labelsElsewhere, 'sold-out-all': seen.soldOut, 'markers-elsewhere': seen.markersElsewhere,
                    'next-classic': Number(seen.next[0] === family + ' Classic'), 'next-extra': Number(seen.next[1] === family + ' Extra')}});
        };
        const named = async (cards: El[]) => { const out: El[] = []; for (const [i, c] of cards.entries()) if (!await placeholder(c, i, cards)) out.push(c); return out; };
        if (action === 'open-fares') {
            if (phase !== 'outbound') return error('selection-unavailable');
            const shown = await s.all('[data-testid="drawer-card"]', element), lists = (await s.raw('[data-testid="drawer-cabins-list"][role="list"]', element)).filter(l => l.visible);
            await allCardFacts(shown, lists.map(root => ({selectors: [{facts: ':scope > [role="listitem"]'}], root})));
            const cards = await named(shown);
            const loading = (await s.allFacts('idp-drawer-skeleton,.drawer-skeleton', element)).length > 0;
            const before = await panelState();
            let mismatched = false;
            // A partly read panel is open when it shows this cabin's own fare; a second click could close it.
            if (input.partial) { mismatched = true; for (const c of cards) if (await brandName(c) === product) mismatched = false; }
            else for (const c of cards) if (!(await brandName(c)).startsWith(family + ' ')) mismatched = true;
            const shouldClick = !loading && (!cards.length || mismatched);
            if (shouldClick) await click(cell);
            return {state: 'acted', fareOpen: {disposition: shouldClick ? 'clicked' : loading ? 'skipped-loading' : 'skipped-ready', before}};
        }
        let fares: DeltaDomFare[], unread: DeltaDomProduct[] = [];
        if (phase === 'return') {
            if (action !== 'read-fares') return error('selection-unavailable');
            await s.prefetch(['.from-label', '.sold-out-fare-cell', '.rounded-amount', '.fare-cell-trip-type', '.currency-symbol'].map(facts => ({facts})), cell);
            if (await s.field('.from-label', cell)) return error('fare-return-cell');
            if (await s.field('.sold-out-fare-cell', cell) === 'Sold Out') {
                if (await s.oneFacts('.rounded-amount', cell)) return error('fare-return-cell');
                fares = [{product, available: false, amount: null, from: false}];
            } else {
                const symbol = await s.field('.currency-symbol', cell), shown = await s.field('.rounded-amount', cell), price = shown ? shownAmount('$' + shown) : null;
                if (price !== null && (await s.field('.fare-cell-trip-type', cell) !== 'Round Trip' || symbol !== '$')) return error('fare-return-cell');
                fares = price === null ? [] : [{product, available: true, amount: price, from: false}]; if (price === null) unread = [product];
            }
        } else {
            const cards = await s.all('[data-testid="drawer-card"]', element);
            if ((await s.allFacts('idp-drawer-skeleton,.drawer-skeleton', element)).length) return fareWaiting('fare-panel-skeleton');
            const candidates = await s.raw('[data-testid="drawer-cabins-list"][role="list"]', element);
            const lists = candidates.filter(l => l.visible), list = lists[0];
            if (!candidates.length) return fareWaiting('fare-panel-list-absent');
            if (!lists.length) return fareWaiting('fare-panel-list-hidden');
            if (lists.length !== 1) return fareWaiting('fare-panel-list-multiple');
            await allCardFacts(cards, [{selectors: [':scope > [role="listitem"]'], root: list!}]);
            const items = await s.raw(':scope > [role="listitem"]', list!);
            // Delta repeats the entire brand list; clipped cards still count. Never accept a
            // partially mounted list as the provider's complete fare set.
            if (items.length < 1 || items.length > 3) return fareWaiting('fare-panel-item-count');
            if (cards.length !== items.length) return fareWaiting('fare-panel-card-count');
            await s.prefetchAcross(items.map(root => ({selectors: ['idp-drawer-card', '[data-testid="drawer-card"]'], root})));
            const hostGroups: {selectors: Prefetch[]; root: El}[] = [];
            for (const item of items) { const hosts = await s.raw('idp-drawer-card', item); if (hosts.length === 1) hostGroups.push({selectors: ['[data-testid="drawer-card"]'], root: hosts[0]!}); }
            await s.prefetchAcross(hostGroups);
            for (const item of items) {
                const hosts = await s.raw('idp-drawer-card', item), content = await s.all('[data-testid="drawer-card"]', item);
                if (hosts.length !== 1) return fareWaiting('fare-panel-item-host');
                if (content.length !== 1) return fareWaiting('fare-panel-item-card');
                if (!await s.contains(hosts[0]!, '[data-testid="drawer-card"]', content[0]!) || !cards.some(c => c.node === content[0]!.node)) return fareWaiting('fare-panel-host-containment');
            }
            // Structure validation above covers every card, including placeholders.
            let namedCards = await named(cards);
            const own: El[] = []; for (const card of namedCards) if ((await brandName(card)).startsWith(family + ' ')) own.push(card);
            const unrecognised = own.length < namedCards.length;
            if (unrecognised) {
                if (!input.partial) return fareWaiting('fare-panel-family');
                for (const card of namedCards) if (!own.includes(card)) await noteUnreadCard(card, cards.indexOf(card), cards);
                let shown = false; for (const card of own) if (await brandName(card) === product) shown = true;
                if (!shown) return fareWaiting('fare-panel-family');
                namedCards = own;
            }
            const expectedNames = ['Basic', 'Classic', 'Extra'].map(v => family + ' ' + v);
            const names: string[] = []; for (const card of namedCards) names.push(await brandName(card));
            if (!names.includes(product) || names.some(name => !Object.values(products).includes(name as DeltaDomProduct)) || names.some((name, index) => expectedNames.indexOf(name) < 0 || (index > 0 && expectedNames.indexOf(name) <= expectedNames.indexOf(names[index - 1]!)))) {
                noteLabel('delta-fare-card', `names-${names.length}.first-${labelWord(names[0] ?? '')}`); return error('fare-drawer-card');
            }
            fares = []; const missing: DeltaDomProduct[] = [];
            for (const [i, card] of namedCards.entries()) {
                const name = names[i] as DeltaDomProduct;
                const money = await s.oneFacts('[data-testid="drawer-footer-price-revenue-amount"]', card);
                if (await s.field('[data-testid="drawer-card-sold-out"]', card) === 'Sold Out') {
                    if (money || await s.oneFacts('[data-testid="drawer-card-select-button"]', card)) reject('fare-drawer-card');
                    fares.push({product: name, available: false, amount: null, from: !oneWay}); continue;
                }
                if (fromPage && await milesShown(card, '[data-testid^="drawer-footer-price"]')) { milesLabel('drawer'); continue; }
                const price = shownAmount(money?.text ?? '');
                if (price === null) { missing.push(name); continue; }
                const button = await s.oneFacts('[data-testid="drawer-card-select-button"]', card), code = Object.keys(products).find(k => products[k as DeltaDomCabin] === name)!;
                const priceLabel = await s.field('[data-testid="drawer-footer-price-revenue-label"]', card), selects = id(button) === `drawer-select-cta-${code}`;
                if (priceLabel !== (oneWay ? 'One-Way' : 'Round Trip From') || !selects) { noteLabel('delta-fare-card', `price-${labelWord(priceLabel)}.button-${selects ? 'known' : button ? 'other' : 'absent'}`); reject('fare-drawer-card'); }
                fares.push({product: name, available: true, amount: price, from: !oneWay});
            }
            unread = unreadProducts(cabin, names as DeltaDomProduct[], missing, unrecognised);
            if (unrecognised) { const kept = partialFares(fares, product); if (!kept) return fareWaiting('fare-panel-family'); fares = kept; }
        }
        const mixed = row.mixedCabins?.[cabin];
        if (mixed) fares = fares.map(f => ({...f, mixedCabins: mixed}));
        if (action === 'read-fares') return {state: 'fares', fares, ...(unread.length ? {unread} : {})};
        if (action === 'select' || action === 'acknowledge-basic') {
            // Both act only on the named row and available product in this read.
            if (phase !== 'outbound' || !input.product || !fares.some(f => f.product === input.product && f.available)) return error(input.product && unread.includes(input.product) ? 'results-not-loaded' : 'selection-unavailable');
            const code = Object.keys(products).find(k => products[k as DeltaDomCabin] === input.product)!, basic = input.product.endsWith(' Basic');
            const check = basic ? await s.one('[data-testid="drawer-card-restriction-checkbox"]', element) : null;
            const box = basic ? restrictionStep(action, check) : undefined;
            if (box === 'unrecognized') return error('page-unrecognized');
            // One acknowledgement click for an unacknowledged Basic fare; an acknowledged one
            // reports `waiting` and is never clicked again. Selection never acknowledges.
            if (action === 'acknowledge-basic') { if (!box) return error('selection-unavailable'); if (box === 'ticked') return {state: 'waiting'}; await click(check); return {state: 'acted'}; }
            await click(await s.one(`#drawer-select-cta-${code}`, element)); return {state: 'acted'};
        }
        return error('page-unrecognized');
    } catch (reason) {
        if (reason instanceof Reject) return error(thrown.includes(reason.reason) ? reason.reason : 'page-unrecognized');
        throw reason;
    }
}

/** Read-only results gate: the legacy `deltaResultsLocation` predicate over primitives. */
export type DeltaResultsLocation = 'ready' | 'waiting' | 'unrecognized' | 'untrusted' | 'provider-error';
export async function deltaResultsLocation(dom: DeltaDom, phase: 'outbound' | 'return'): Promise<DeltaResultsLocation> {
    const page = await dom.page();
    if (page.origin !== deltaOrigin) return 'untrusted';
    if (await providerErrorShown(dom)) return 'provider-error';
    if (page.pathname === (phase === 'outbound' ? deltaPaths.outbound : deltaPaths.return)) return 'ready';
    if (page.pathname === (phase === 'outbound' ? deltaPaths.form : deltaPaths.outbound) || page.readyState !== 'complete') return 'waiting';
    return 'unrecognized';
}

async function readDetails(s: Snapshot, row: DeltaDomRow, idx: number, total: number, phase: 'outbound' | 'return', action: 'read-details', base: string,
    setLayout: (layout: DeltaLayoutDiagnostic) => void, rejectQuery: (check: DeltaQueryDiagnostic['check']) => never): Promise<DeltaDomPageResult | null> {
    const dialogs = await s.all('dialog[open]'), expected = dialogs.filter(d => classes(d).includes('flight-details-modal'));
    const hostsOf = (d: El) => s.raw('idp-flight-segment-card', d);
    let unsupported = expected.length > 1;
    if (!unsupported && !expected.length) for (const d of dialogs) if (!(await hostsOf(d)).length) unsupported = true;
    if (unsupported) {
        const snapshots = [];
        for (const d of dialogs.slice(0, 4)) snapshots.push({kind: classes(d).includes('flight-details-modal') ? 'flight-details' as const : classes(d).includes('shopping-product-modal') ? 'shopping-product' as const : 'other' as const,
            segmentHosts: (await hostsOf(d)).length, visibleSegmentNumbers: (await s.allFacts('.segment-flight-number', d)).length});
        const truncated = dialogs.length > 4 || snapshots.some(d => d.segmentHosts > 16 || d.visibleSegmentNumbers > 16);
        setLayout({kind: 'details', phase, action, rowIndex: idx, rowCount: total, truncated, dialogs: snapshots.map(d => ({...d, segmentHosts: Math.min(16, d.segmentHosts), visibleSegmentNumbers: Math.min(16, d.visibleSegmentNumbers)}))});
        return null;
    }
    const dialog = expected[0];
    if (!dialog) return {state: 'waiting', reason: 'details-dialog-missing'};
    // Component hosts may use display:contents and have no box of their own. Require visible
    // flight and sequence fields, then validate every segment field.
    const hosts = await hostsOf(dialog);
    const segmentSelectors = ['.segment-flight-number', '.segment-sequence-text', '.segment-flight-departure-date', '.segment-flight-arrival-date', '.airline-disclaimer', '.origin-airport',
        '.destination-info.airport-info', '.departure-time', '.arrival-time', '.flight-duration', '.flight-segment-layover-time'];
    const cards: El[] = [];
    for (const card of hosts) {
        await s.prefetch(segmentSelectors.map(facts => ({facts})), card);
        if ((await s.allFacts('.segment-flight-number', card)).length === 1 && (await s.allFacts('.segment-sequence-text', card)).length === 1) cards.push(card);
    }
    if (cards.length < row.flightNumbers.length) return {state: 'waiting', reason: !hosts.length ? 'details-segment-card-missing' : cards.length < hosts.length ? 'details-segment-card-hidden' : 'details-segment-card-partial'};
    if (cards.length > row.flightNumbers.length) return {state: 'error', reason: 'details-segment-card-extra'};
    let precedingConnection: number | null = null;
    const segments: DeltaDomSegment[] = [];
    for (const [index, card] of cards.entries()) {
            const flightNumber = await s.field('.segment-flight-number', card), departureDate = resolveDate(await s.field('.segment-flight-departure-date', card), base);
            if (flightNumber !== row.flightNumbers[index] || await s.field('.segment-sequence-text', card) !== `${index + 1} OF ${cards.length}`) rejectQuery('details-flight');
            const arrivalAdvisory = await s.field('.segment-flight-arrival-date', card), arrivalDate = arrivalAdvisory ? resolveDate(arrivalAdvisory, base) : departureDate;
            const operating = (await s.field('.airline-disclaimer', card)).replace(/^Operated by /, '').replace(/\.$/, '') || null;
            if (operating && (operating.length > 160 || /[\x00-\x1f\x7f-\x9f]/.test(operating))) throw new Reject('page-unrecognized');
            const segment = {flightNumber, origin: await s.field('.origin-airport', card), destination: await s.field('.destination-info.airport-info', card), departureDate, arrivalDate,
                departureTime: clock(await s.field('.departure-time', card)), arrivalTime: clock(await s.field('.arrival-time', card)), durationMinutes: duration(await s.field('.flight-duration', card)),
                connectionMinutes: precedingConnection, operatingAirline: operating};
            const layover = await s.field('.flight-segment-layover-time', card);
            if ((index < cards.length - 1) !== Boolean(layover)) throw new Reject('date-unrecognized');
            precedingConnection = layover ? duration(layover) : null;
            segments.push(segment);
    }
    return {state: 'details', segments};
}
