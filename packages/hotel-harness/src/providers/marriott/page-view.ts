import type {Params, Results} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {debugEvent} from '../../connector/debug-log.js';
import {notMember, type DocumentHandle, type MarriottBrowser} from './connector-browser.js';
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
        await read('headings', {selector: `:is(h1,h2,h3):not(header *)${notMember}`, fields: ['text', 'tag'], limit: 30, maxTextPerRow: 120}, r => {
            const list = texts(r.rows, row => row.visible !== false).slice(0, 12); view.headings = list; view.headingCount = r.total;
            parts.push(`h(${r.total})=[${list.join(' | ')}]`);
        });
        await read('cards', {selector: '[data-testid*="property-card" i],[class*="property-card" i]', fields: ['count']}, r => { view.cards = r.total; parts.push(`cards=${r.total}`); });
        await read('results', {selector: `[class*="result" i]${notMember}:not(:has(header)),[data-testid*="result" i]${notMember}:not(:has(header)),[aria-live]:not(header *)${notMember}`, fields: ['text'], limit: 60, maxTextPerRow: 160}, r => {
            const list = texts(r.rows, row => /\bresults?\b/i.test(row.text!) && row.text!.length < 160).slice(0, 4); view.results = list;
            parts.push(`results=[${list.join(' | ')}]`);
        });
        await read('alerts', {selector: `:is([role="alert"],[role="status"],[class*="error" i],[class*="alert" i],[class*="no-result" i]):not(header *)${notMember}`, fields: ['text', 'tag'], limit: 40, maxTextPerRow: 200}, r => {
            const list = texts(r.rows, row => row.visible !== false).slice(0, 6); view.alerts = list;
            parts.push(`alerts=[${list.join(' | ')}]`);
        });
        await read('testids', {selector: '[data-testid]:not(header *)', fields: ['attributes'], attributeNames: ['data-testid'], limit: 200}, r => {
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
