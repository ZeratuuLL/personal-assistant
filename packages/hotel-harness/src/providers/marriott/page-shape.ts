import type {DocumentHandle, MarriottBrowser, TabHandle} from './connector-browser.js';
import {errorClass, traceMarriott} from './search-trace.js';

/** One value-free "page-shape" record of a page-1 results document that ended query-unverified or
 * pricing-unavailable (diagnostics only). It uses only reads Marriott already holds: `url.observe`
 * (route and public query key NAMES, never values; the URL itself stays a private handle, so the
 * fragment is not observable here), `tab.state`, the shared `document.probe` facts and the existing
 * `marriott.catalog` / `marriott.query-echo` extractions, reduced to counts and booleans. No text,
 * value or hotel name leaves this function. It never throws and never changes an outcome; its
 * calls get their own short window after the page step, never the search's. */
const range = /^(\d+)\s*[-–]\s*(\d+)\s+of\s+(\d+)\s+Results$/i;
const keyName = /^[A-Za-z0-9_.-]{1,40}$/;
const routeName = (value: unknown): string => typeof value === 'string' && /^[a-z][a-z0-9-]*\.[a-z0-9.-]{1,40}$/.test(value) ? value : 'none';
const fact = (value: unknown): string => typeof value === 'string' && /^[a-z-]{1,16}$/.test(value) ? value : 'unknown';
export const pageShapeWindowMs = 3000;

export async function tracePageShape(b: MarriottBrowser, tab: TabHandle, document: DocumentHandle, deadline: number): Promise<void> {
    const outer = b.stepEnd;
    b.stepEnd = Math.min(deadline, Date.now() + pageShapeWindowMs);
    const parts: string[] = [];
    const read = async (label: string, body: () => Promise<void>) => {
        try { await body(); } catch (error) { parts.push(label, 'error-' + errorClass(error)); }
    };
    try {
        await read('route', async () => {
            const observed = await b.call('url.observe', {document, source: 'current-document'});
            const names = [...new Set(observed.public.map(cell => cell.key))], valid = names.filter(name => keyName.test(name)).sort();
            parts.push('route', routeName(observed.route), 'keys', valid.length ? valid.slice(0, 32).join('+') : 'none');
            if (valid.length < names.length) parts.push('keys-other', String(names.length - valid.length));
            parts.push('fragment', 'unobservable');
        });
        await read('tab', async () => {
            const state = await b.call('tab.state', {tab});
            parts.push('tab', routeName(state.route) + '/' + fact(state.ready), 'tab-same', String(state.document?.id === document.id));
        });
        await read('probe', async () => {
            const facts = (await b.call('document.probe', {document, facts: ['document.ready', 'app-shell.present', 'page.refusal', 'page.challenge']})).facts;
            const value = (id: string) => fact(facts.find(f => f.id === id)?.value);
            parts.push('ready', value('document.ready'), 'app-shell', value('app-shell.present'), 'refusal', value('page.refusal'), 'challenge', value('page.challenge'));
        });
        await read('cards', async () => {
            const cards = await b.rows({document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['node']});
            parts.push('cards', String(cards.length));
        });
        await read('summary', async () => {
            const rows = await b.rows({document, authority: 'marriott.catalog', selectors: ['span', 'div', 'p'], fields: ['text']});
            parts.push('catalog-rows', String(rows.length), 'summary', String(rows.filter(row => range.test(row.text ?? '')).length));
        });
        await read('echo', async () => {
            const echoes = await b.rows({document, authority: 'marriott.query-echo', selectors: ['input', 'button'], fields: ['echo']});
            const of = (id: string) => echoes.filter(row => row.echo?.id === id);
            const destinations = of('marriott.destination');
            parts.push('echo-dest', String(destinations.length), 'dest-empty', destinations.length === 1 ? String(destinations[0]!.echo!.value.trim() === '') : 'n/a',
                'echo-dates', String(of('marriott.dates').length), 'echo-guests', String(of('marriott.guests').length));
        });
        traceMarriott({step: 'shape', shape: parts.join(' ')});
    } catch { /* diagnostics only */ } finally { b.stepEnd = outer; }
}
