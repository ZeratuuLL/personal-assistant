import type {Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {debugEnabled, debugEvent} from '../../connector/debug-log.js';
import type {DocumentHandle, MarriottBrowser, TabHandle} from './connector-browser.js';
import {errorClass, traceMarriott} from './search-trace.js';

/** One compact "page-view" record of a results page 1 that did not end ready: what the page itself
 * shows, read through the generic `dom.read` channel because the connector's built-in Marriott
 * authorities returned nothing (live 2026-10-19: catalog, query-echo and hint reads all empty on a
 * loaded page). Generic structure only (title, h1–h3, property-card counts, result-count text,
 * visible alert/error text, data-testid names); it is diagnostics: it never throws, never changes an
 * outcome and gets its own short window after the page step. Result parsing reads the same channel (results-dom.ts). */
export const pageViewWindowMs = 8000;
const maxView = 1600;
type Row = Results<'dom.read'>['rows'][number];

export async function tracePageView(b: MarriottBrowser, document: DocumentHandle, deadline: number): Promise<string | undefined> {
    const outer = b.stepEnd;
    b.stepEnd = Math.min(deadline, Date.now() + pageViewWindowMs);
    const parts: string[] = [], view: Record<string, unknown> = {};
    const read = async (label: string, params: Omit<Params<'dom.read'>, 'document'>, use: (result: Results<'dom.read'>) => void) => {
        try { use(await b.call('dom.read', {document, ...params})); } catch (error) { parts.push(`${label}=error-${errorClass(error)}`); view[label] = 'error-' + errorClass(error); }
    };
    const texts = (rows: Row[], filter: (row: Row) => boolean = () => true) => [...new Set(rows.filter(row => row.text && filter(row)).map(row => row.text!))];
    try {
        await read('title', {selector: 'title', fields: ['text'], limit: 1, maxTextPerRow: 160}, r => { const title = r.rows[0]?.text ?? ''; view.title = title; parts.push(`title="${title}"`); });
        await read('headings', {selector: 'h1,h2,h3', fields: ['text', 'tag'], limit: 30, maxTextPerRow: 120}, r => {
            const list = texts(r.rows, row => row.visible !== false).slice(0, 12); view.headings = list; view.headingCount = r.total;
            parts.push(`h(${r.total})=[${list.join(' | ')}]`);
        });
        await read('cards', {selector: '[data-testid*="property-card" i],[class*="property-card" i]', fields: ['count']}, r => { view.cards = r.total; parts.push(`cards=${r.total}`); });
        await read('results', {selector: '[class*="result" i],[data-testid*="result" i],[aria-live]', fields: ['text'], limit: 60, maxTextPerRow: 160}, r => {
            const list = texts(r.rows, row => /\bresults?\b/i.test(row.text!) && row.text!.length < 160).slice(0, 4); view.results = list;
            parts.push(`results=[${list.join(' | ')}]`);
        });
        await read('alerts', {selector: '[role="alert"],[role="status"],[class*="error" i],[class*="alert" i],[class*="no-result" i]', fields: ['text', 'tag'], limit: 40, maxTextPerRow: 200}, r => {
            const list = texts(r.rows, row => row.visible !== false).slice(0, 6); view.alerts = list;
            parts.push(`alerts=[${list.join(' | ')}]`);
        });
        await read('testids', {selector: '[data-testid]', fields: ['attributes'], attributeNames: ['data-testid'], limit: 200}, r => {
            const names = [...new Set(r.rows.map(row => row.attributes?.[0]?.value).filter((v): v is string => !!v))].slice(0, 40); view.testids = names; view.testidCount = r.total;
            parts.push(`testids(${r.total})=[${names.join(',')}]`);
        });
        // Debug-log-only samples of the first result cards, to build dom.read result parsing from the live layout.
        await read('cardSamples', {selector: '[data-testid="cardContainer-testid"]', fields: ['text', 'attributes'], attributeNames: ['data-testid', 'class', 'data-marsha', 'id'], limit: 3, maxTextPerRow: 2000}, r => { view.cardSamples = r.rows; view.cardContainers = r.total; });
        await read('cashSamples', {selector: '[data-testid="propertycard-testid-cash"]', fields: ['text', 'attributes', 'tag'], attributeNames: ['class', 'data-testid'], limit: 3, maxTextPerRow: 600}, r => { view.cashSamples = r.rows; view.cashCount = r.total; });
        await read('cardLinks', {selector: '[data-testid="cardContainer-testid"] a[href], [data-testid="cardContainer-testid"] button', fields: ['text', 'attributes', 'tag'], attributeNames: ['href', 'aria-label', 'data-testid', 'class', 'data-marsha'], limit: 30, maxTextPerRow: 200}, r => { view.cardLinks = r.rows; });
        await read('pagination', {selector: '[class*="pagination" i] a, [class*="pagination" i] button, [class*="pagination" i] li', fields: ['text', 'attributes', 'tag'], attributeNames: ['class', 'aria-label', 'aria-disabled', 'href'], limit: 20, maxTextPerRow: 80}, r => { view.pagination = r.rows; });
        const line = parts.join(' ').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, maxView);
        traceMarriott({step: 'page-view', view: line});
        debugEvent('page-view', {source: 'marriott', view});
        return line;
    } catch { return undefined; /* diagnostics only */ } finally { b.stepEnd = outer; }
}

/** One "detail-view" record of a property detail page (availability calendar, rateListMenu room
 * page, or the unregistered www.marriott.com page the room URL redirected to: the tab's href and its
 * route-null document) after a detail step failed, so a live `--debug` run captures the layout the dom.read room
 * reader (connector-rooms.ts) was built without (no live sample of either page yet). Generic
 * structure: route, title, headings, URL key names (registered keys via url.observe; the canonical
 * link's key names), room/rate element samples with their classes and test ids, and every button,
 * link-button, checkbox, switch and label with its identifying attributes. Diagnostics only: it runs
 * only while the debug log is on, never throws or changes an outcome, and has its own short window. */
export async function traceDetailView(b: MarriottBrowser, tab: TabHandle, fallback: DocumentHandle | null, deadline: number, label: string): Promise<void> {
    if (!debugEnabled()) return;
    const outer = b.stepEnd;
    b.stepEnd = Math.min(deadline, Date.now() + pageViewWindowMs);
    const view: Record<string, unknown> = {label};
    try {
        let found = fallback;
        try { const state = await b.call('tab.state', {tab}); view.route = state.route; view.ready = state.ready; view.href = state.href ?? null; if (state.document) found = state.document as DocumentHandle; } catch (error) { view.route = 'error-' + errorClass(error); }
        if (!found) {
            // No document on the tab (still loading): the route and readiness are the sample.
            traceMarriott({step: 'detail-view', name: label, outcome: String(view.route ?? 'none')});
            debugEvent('detail-view', {source: 'marriott', view} as never);
            return;
        }
        const document = found;
        const read = async (key: string, params: Omit<Params<'dom.read'>, 'document'>, use: (result: Results<'dom.read'>) => unknown) => {
            try { view[key] = use(await b.call('dom.read', {document, ...params})); } catch (error) { view[key] = 'error-' + errorClass(error); }
        };
        const compact = (rows: Row[]) => rows.map(row => ({...row.tag ? {tag: row.tag} : {}, ...row.text ? {text: row.text} : {}, ...row.attributes?.length ? {attributes: Object.fromEntries(row.attributes.map(a => [a.name, a.value]))} : {}}));
        const keyNames = (href: string | undefined) => { try { return href ? {path: new URL(href, 'https://www.marriott.com').pathname, keys: [...new URL(href, 'https://www.marriott.com').searchParams.keys()]} : null; } catch { return 'unparsed'; } };
        try { const observed = await b.call('url.observe', {document, source: 'current-document'}); view.urlRoute = observed.route; view.urlKeys = observed.public.map(cell => cell.key); if (observed.href) view.urlHref = observed.href; } catch (error) { view.urlKeys = 'error-' + errorClass(error); }
        await read('title', {selector: 'title', fields: ['text'], limit: 1, maxTextPerRow: 160}, r => r.rows[0]?.text ?? '');
        await read('canonical', {selector: 'link[rel="canonical"], meta[property="og:url"]', fields: ['attributes'], attributeNames: ['href', 'content'], limit: 2}, r => r.rows.map(row => keyNames(row.attributes?.[0]?.value)));
        await read('headings', {selector: 'h1,h2,h3,h4,[role="heading"]', fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 40, maxTextPerRow: 160}, r => ({total: r.total, rows: compact(r.rows)}));
        await read('roomElements', {selector: '[class*="room" i], [data-testid*="room" i]', fields: ['tag', 'attributes'], attributeNames: ['class', 'data-testid', 'id', 'role', 'aria-expanded'], limit: 60}, r => ({total: r.total, rows: compact(r.rows)}));
        await read('roomCardText', {selector: '[class*="room-card" i], [data-testid*="room-card" i], [class*="room-type" i]', fields: ['text', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 3, maxTextPerRow: 1500}, r => ({total: r.total, rows: compact(r.rows)}));
        await read('rateElements', {selector: '[class*="rate" i], [data-testid*="rate" i]', fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid', 'aria-expanded'], limit: 40, maxTextPerRow: 200}, r => ({total: r.total, rows: compact(r.rows)}));
        await read('controls', {selector: 'button, [role="button"], input[type="checkbox"], input[type="radio"], [role="checkbox"], [role="switch"], label', fields: ['text', 'tag', 'attributes'], attributeNames: ['id', 'name', 'type', 'class', 'data-testid', 'aria-label', 'aria-checked', 'aria-expanded', 'aria-pressed', 'checked', 'for', 'role', 'disabled'], limit: 120, maxTextPerRow: 120}, r => ({total: r.total, rows: compact(r.rows)}));
        // Live 2026-10-19 room layout: the first two room containers whole, then every rate row, button and test id inside them.
        // Kept in their own "room-view" record (the debug log caps one record at 32 KiB).
        const room: Record<string, unknown> = {label};
        const into = async (key: string, params: Omit<Params<'dom.read'>, 'document'>, use: (result: Results<'dom.read'>) => unknown) => {
            try { room[key] = use(await b.call('dom.read', {document, ...params})); } catch (error) { room[key] = 'error-' + errorClass(error); }
        };
        await into('roomContainers', {selector: 'div.room-container', fields: ['text', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 2, maxTextPerRow: 2000}, r => ({total: r.total, rows: compact(r.rows)}));
        await into('roomContainerRows', {selector: 'div.room-container .room-name, div.room-container button, div.room-container [role="button"], div.room-container [class*="rate" i], div.room-container [data-testid], div.room-container [class*="price" i], div.room-container [class*="points" i]', fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid', 'aria-label', 'aria-expanded', 'role', 'type'], limit: 100, maxTextPerRow: 200}, r => ({total: r.total, rows: compact(r.rows)}));
        debugEvent('room-view', {source: 'marriott', room} as never);
        // Broad, generic room-page layout (live 2026-10-19: the room list renders late and differently),
        // in several records, each well under the 32 KiB record cap.
        const part = async (kind: string, key: string, params: Omit<Params<'dom.read'>, 'document'>, use: (result: Results<'dom.read'>) => unknown) => {
            let value: unknown;
            try { value = use(await b.call('dom.read', {document, ...params})); } catch (error) { value = 'error-' + errorClass(error); }
            debugEvent(kind, {source: 'marriott', label, [key]: value} as never);
        };
        const ident = ['class', 'data-testid', 'id', 'role', 'aria-label', 'type', 'href'];
        await part('room-view-main', 'main', {selector: 'main > section, main > div, [data-testid="book-PageRenderer"] > div, [data-testid="book-PageRenderer"] > section, .rate-list-menu > div, .rate-list-menu > section', fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 40, maxTextPerRow: 300}, r => ({total: r.total, rows: compact(r.rows)}));
        const classes = '[class*="room" i], [class*="rate" i], [class*="price" i], [class*="offer" i], [class*="card" i], [class*="tile" i], [data-testid*="room" i], [data-testid*="rate" i], [data-testid*="price" i], [data-testid*="offer" i], [data-testid*="card" i], [data-testid*="tile" i]';
        let classRows: ReturnType<typeof compact> | string = [];
        try { const r = await b.call('dom.read', {document, selector: classes, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 80, maxTextPerRow: 300}); classRows = compact(r.rows); room.classTotal = r.total; } catch (error) { classRows = 'error-' + errorClass(error); }
        if (typeof classRows === 'string') debugEvent('room-view-classes', {source: 'marriott', label, classes: classRows} as never);
        else for (let i = 0; i < Math.max(1, classRows.length); i += 40) debugEvent('room-view-classes', {source: 'marriott', label, from: i, classes: classRows.slice(i, i + 40)} as never);
        await part('room-view-controls', 'controls', {selector: 'button, a', fields: ['text', 'tag', 'attributes'], attributeNames: ident, limit: 80, maxTextPerRow: 120}, r => ({total: r.total, rows: compact(r.rows).map(row => ({...row, ...row.attributes?.href ? {attributes: {...row.attributes, href: row.attributes.href.split('?')[0]!}} : {}}))}));
        const money = /\b(?:USD|\$)\s?\d|\d\s?USD\b|\d[\d,]* Points/i;
        // Money and points texts (innermost elements): the rate list first; when it shows none, the whole body.
        const moneyRead = async (scope: string) => { const r = await b.call('dom.read', {document, selector: scope, fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 200, maxTextPerRow: 160}); return r.rows.some(row => row.text && money.test(row.text)) ? r : null; };
        let hits: unknown;
        try {
            const r = await moneyRead('[data-testid="ratelist"] *:not(svg):not(path), [data-testid="roomdetails"] *:not(svg):not(path)') ?? await moneyRead('body *:not(script):not(style):not(svg):not(path)');
            // An element whose next row (its first descendant) also matches inside its text is a wrapper: skipped.
            const rows = r?.rows ?? [];
            hits = {read: rows.length, total: r?.total ?? 0, rows: rows.flatMap((row, i) => row.text && money.test(row.text) && !(rows[i + 1]?.text && money.test(rows[i + 1]!.text!) && row.text.includes(rows[i + 1]!.text!)) ? [{at: i, ...compact([row])[0]}] : []).slice(0, 40)};
        } catch (error) { hits = 'error-' + errorClass(error); }
        debugEvent('room-view-money', {source: 'marriott', label, money: hits} as never);
        // The header's points control and its Edit / Update buttons, with their identifying attributes.
        await read('pointsControls', {selector: 'input[name="useRewardsPoints"], input[aria-label="useRewardsPoints"], label[for], button[class*="edit" i], button[class*="update" i], button[role="link"]', fields: ['text', 'tag', 'attributes'], attributeNames: ['id', 'name', 'type', 'class', 'aria-label', 'role', 'checked', 'aria-checked', 'for', 'disabled'], limit: 40, maxTextPerRow: 120}, r => ({total: r.total, rows: compact(r.rows).filter(row => row.tag !== 'label' || /point|award/i.test(row.text ?? ''))}));
        // Any element that may name the property (hotel identity on the room page).
        await read('identity', {selector: '[class*="hotel" i], [class*="property" i], [data-testid*="hotel" i], [data-testid*="property" i]', fields: ['text', 'tag', 'attributes'], attributeNames: ['class', 'data-testid'], limit: 20, maxTextPerRow: 200}, r => ({total: r.total, rows: compact(r.rows)}));
        await read('alerts', {selector: '[role="alert"],[role="status"],[class*="error" i],[class*="alert" i],[class*="unavailable" i]', fields: ['text'], limit: 20, maxTextPerRow: 200}, r => [...new Set(r.rows.map(row => row.text).filter(Boolean))].slice(0, 8));
        await read('testids', {selector: '[data-testid]', fields: ['attributes'], attributeNames: ['data-testid'], limit: 200}, r => ({total: r.total, names: [...new Set(r.rows.map(row => row.attributes?.[0]?.value).filter((v): v is string => !!v))].slice(0, 60)}));
        traceMarriott({step: 'detail-view', name: label, outcome: String(view.route ?? 'none')});
        debugEvent('detail-view', {source: 'marriott', view} as never);
    } catch { /* diagnostics only */ } finally { b.stepEnd = outer; }
}
