// B3-H: after valid pricing, the Hilton engine keeps the prices on exact-document evidence
// (a bounded document.probe of the priced document), whatever Chrome reports about loading.
// Before each pricing fetch it reads the pinned document until Chrome agrees with the href
// that the preceding capture accepted. The engine runs over the real HotelPrimitives
// (fixtures/hilton-connector.ts, read only). Chrome's own view (tab URL, tab.state) is
// modelled separately from the page, and nothing real is touched.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {HiltonNativePriceInput, HiltonProfilePriceRequest as HiltonPriceRequest} from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import {opaqueHandle} from '../../browser-extension/src/hotel/connector/primitives/common.js';
import {ConnectorError} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {hiltonConnectorPrices, probePinnedDocument} from '../src/providers/hilton/connector-pricing.js';
import {hiltonPricingStep, searchHiltonConnector, searchHiltonPrices, type HiltonSearchDiagnostic} from '../src/providers/hilton/connector-search.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
import {FixtureOperation, salt, type CatalogRow, type Scenario, type SentRequest} from './fixtures/hilton-connector.js';

const query: HotelQuery = {source: 'hilton', profile: 'synthetic', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const request = (payments: HotelQuery['payments'] = ['cash']): HiltonPriceRequest => {
    const {source: _s, profile, ...q} = query;
    return {source: 'hilton', profile, action: 'search-prices-v2', query: {...q, payments}, maxDistanceKm: 48.28032, name: null, brand: null};
};
const one: CatalogRow[] = [{ctyhocn: 'MIABVHX', miles: 2.5}];
const pricingEndpoints = new Set(['hilton.availability', 'hilton.rooms', 'hilton.payment']);
const isPricing = (method: string, params: any) => method === 'fetch.read' && pricingEndpoints.has(params.endpoint);
const quick = async () => {};
/** One cash hotel prices with four fetches: one shared availability and room-rates read, then one
 * payment read per refundability. */
const cashFetches = 4;
type Hook = (method: string, params: any, options: any, op: Chrome) => Promise<unknown> | unknown;

/** The fixture operation with Chrome's view separated from the page: `hook` may answer a call
 * itself (Chrome's tab.state, a refused probe), and `tabUrl` overrides the URL Chrome reports
 * to the real HotelPrimitives (tabs.get) while the page has already moved on. */
class Chrome extends FixtureOperation {
    hook?: Hook;
    tabUrl?: (pageHref: string) => string;
    constructor(scenario: Scenario = {}) {
        super({rows: one, ...scenario});
        const api = (this as any).primitives.api, get = api.tabs.get;
        api.tabs.get = async (tabId: number) => { const tab = await get(tabId); return this.tabUrl ? {...tab, url: this.tabUrl(tab.url)} : tab; };
    }
    override async call(method: any, params: any, options: any = {}): Promise<any> {
        let answered: unknown;
        // A call that Chrome's model answers or refuses is still recorded (once: `real` records its own).
        const before = this.calls.length, record = () => { if (this.calls.length === before) this.calls.push({method, params}); };
        try { answered = await this.hook?.(method, params, options, this); } catch (error) { record(); throw error; }
        if (answered === undefined) return super.call(method, params, options);
        record();
        return answered;
    }
    real(method: any, params: any, options: any = {}) { return super.call(method, params, options); }
    count(method: string, filter: (params: any) => boolean = () => true) { return this.calls.filter(c => c.method === method && filter(c.params)).length; }
    win(documentId: string) { return (this as any).byDocument.get(documentId).win; }
}
const postCheck = (op: Chrome) => op.calls.filter(c => c.method === 'document.probe').length;
/** The search status, and the one hotel's status and quote count. */
const unverified = (raw: Awaited<ReturnType<typeof searchHiltonPrices>>) => [raw.status, raw.hotels[0]?.prices.status, raw.hotels[0]?.prices.quotes.length];
async function run(op: Chrome, req = request(), options: Record<string, unknown> = {}) {
    try { return await searchHiltonPrices(op, req, {pause: quick, ...options}); } finally { op.close(); }
}
async function failed(op: Chrome, deps: Record<string, unknown> = {}): Promise<string> {
    (op as any).snapshot = {connection: {extensionId: 'x'.repeat(32)}};
    try { await searchHiltonConnector(op as any, query, {}, {pause: quick, ...deps}); } catch (error) { if (error instanceof HotelError) return error.step ?? ''; throw error; } finally { op.close(); }
    assert.fail('the search succeeded');
}
/** Runs with a clock that only the pause (and explicit skips) advances. */
async function withClock<T>(body: (pause: (ms: number) => Promise<void>, skip: (ms: number) => void) => Promise<T>): Promise<T> {
    const real = Date.now; let skew = 0;
    Date.now = () => real() + skew;
    try { return await body(async ms => { skew += ms; }, ms => { skew += ms; }); } finally { Date.now = real; }
}
/** Like withClock, but real time does not advance at all, so a boundary is hit exactly. */
async function withFrozenClock<T>(body: (pause: (ms: number) => Promise<void>, skip: (ms: number) => void) => Promise<T>): Promise<T> {
    const real = Date.now, base = real(); let skew = 0;
    Date.now = () => base + skew;
    try { return await body(async ms => { skew += ms; }, ms => { skew += ms; }); } finally { Date.now = real; }
}
/** Chrome reports the tab loading with no document for every state read once pricing started. */
const loadingAfterPricing: Hook = (method, params, _options, op) => {
    if (method === 'tab.state' && op.count('fetch.read', p => pricingEndpoints.has(p.endpoint)) > 0) return {tab: params.tab, document: null, route: 'hilton.rooms', ready: 'loading', owned: true};
    return undefined;
};

test('valid prices on a document whose DOM is complete while Chrome reports loading are kept without a wait or repricing', async () => {
    const baseline = new Chrome();
    const expected = await run(baseline);
    assert.equal(expected.status, 'complete');
    const op = new Chrome();
    op.hook = loadingAfterPricing;
    const started = Date.now();
    const raw = await run(op, request(), {pause: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))});
    assert.equal(raw.status, 'complete');
    assert.deepEqual(raw.hotels.map(h => h.prices.quotes), expected.hotels.map(h => h.prices.quotes));
    assert.ok(Date.now() - started < 5000, 'no 15 s readiness wait');
    assert.equal(op.count('tab.navigate'), 1, 'no retry');
    assert.equal(op.requests.length, baseline.requests.length, 'no repricing');
    assert.equal(op.count('tab.state'), 0, 'Chrome loading status is not consulted when the exact document answers');
    const last = op.calls.map(c => isPricing(c.method, c.params)).lastIndexOf(true);
    assert.ok(op.calls.slice(last + 1).some(c => c.method === 'document.probe' && c.params.facts.join() === 'document.same,document.ready'), 'the priced document is probed after its last fetch');
});

test('a read refused while Chrome has not yet caught up is pending, and settles on the same document', async () => {
    const op = new Chrome();
    let refused = 0;
    op.hook = (method, params, options, chrome) => {
        // After the first pricing fetch, the next three probes are refused while Chrome shows no document.
        if (method === 'document.probe' && chrome.requests.length >= 1 && refused < 3) { refused++; throw new ConnectorError('document-changed'); }
        if (method === 'tab.state' && refused > 0 && refused <= 3) return {tab: params.tab, document: null, route: 'hilton.rooms', ready: 'loading', owned: true};
        return undefined;
    };
    const raw = await run(op);
    assert.equal(raw.status, 'complete');
    assert.equal(refused, 3);
    assert.equal(op.count('tab.navigate'), 1, 'pending samples never trigger a retry');
    assert.equal(op.count('tab.state'), 3);
    const baseline = new Chrome();
    await run(baseline);
    assert.equal(op.requests.length, baseline.requests.length, 'polling repeats no fetch');
});

test('a same-URL replacement after valid pricing fails the old-document check and uses the one existing retry', async () => {
    const op = new Chrome();
    const baseline = new Chrome();
    const expected = await run(baseline);
    // Replace the first rooms document right after its last pricing fetch.
    const gone = new Set<string>();
    op.hook = (method, params, _o, chrome) => {
        if (method === 'document.probe' && !gone.size && chrome.requests.length === expected.requestCount) gone.add(params.document.id);
        if (gone.has(params.document?.id)) throw new ConnectorError('document-changed');
        if (method === 'tab.state' && gone.size) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
        return undefined;
    };
    const raw = await run(op);
    assert.equal(raw.status, 'complete');
    assert.equal(op.count('tab.navigate'), 2, 'one fresh-document retry');
    const documents = op.calls.filter(c => isPricing(c.method, c.params)).map(c => c.params.document.id);
    const retry = documents.slice(expected.requestCount);
    assert.equal(new Set(retry).size, 1);
    assert.ok(!gone.has(retry[0]!), 'the retry prices a genuinely new document');
    assert.equal(raw.requestCount, expected.requestCount, 'only the accepted attempt counts in the result');
    assert.deepEqual(raw.hotels.map(h => h.prices.quotes), expected.hotels.map(h => h.prices.quotes));
});

test('a replacement on both attempts fails closed with the retry step', async () => {
    const op = new Chrome();
    const gone = new Set<string>();
    op.hook = (method, params) => {
        // Every rooms document is replaced once it has priced: its post-check probe is refused.
        if (method === 'document.probe' && op.calls.some(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id) && op.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) gone.add(params.document.id);
        if (gone.has(params.document?.id)) throw new ConnectorError('document-changed');
        if (method === 'tab.state' && gone.size) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
        return undefined;
    };
    const step = await failed(op);
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-different$/);
    assert.equal(hiltonPricingStep.test(step), true);
    assert.equal(op.count('tab.navigate'), 2, 'at most the one existing retry');
});

test('a document that never answers within the window fails closed after the one retry, with clamped reads and no late success', async () => {
    const op = new Chrome(), timeouts: number[] = [];
    const step = await withClock(async (pause, skip) => {
        op.hook = (method, params, options, chrome) => {
            if (method === 'document.probe' && chrome.requests.length > 0) {
                const priced = chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length;
                if (priced >= cashFetches) { timeouts.push(options.timeoutMs); skip(1000); throw new ConnectorError('document-changed'); }
            }
            if (method === 'tab.state' && chrome.requests.length > 0) { timeouts.push(options.timeoutMs); return {tab: params.tab, document: null, route: 'hilton.rooms', ready: 'loading', owned: true}; }
            return undefined;
        };
        return failed(op, {pause});
    });
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-absent-after-loading-route$/);
    assert.equal(hiltonPricingStep.test(step), true);
    assert.ok(timeouts.every(t => Number.isInteger(t) && t >= 1 && t <= 2500), 'every probe and state read is clamped');
    assert.ok(timeouts.length <= 2 * 2 * 16, 'reads stop at the window: ' + timeouts.length);
});

test('a probe reply that arrives after the window is not accepted', async () => {
    const op = new Chrome();
    const step = await withClock(async (pause, skip) => {
        op.hook = async (method, params, options, chrome) => {
            if (method === 'document.probe' && chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) {
                const value = await chrome.real(method, params, options);
                skip(16000);
                return value;
            }
            return undefined;
        };
        return failed(op, {pause});
    });
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-absent$/);
});

test('terminal refusals of the post-check stop without a retry', async () => {
    for (const code of ['unauthorized-origin', 'stale-handle', 'internal-error'] as const) {
        const op = new Chrome();
        op.hook = (method, params, _options, chrome) => {
            if (method === 'document.probe' && chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) throw new ConnectorError(code);
            return undefined;
        };
        const step = await failed(op);
        assert.match(step, new RegExp(`^hilton-pricing-hotel-1-reads-\\d+-at-state-code-${code}$`), code);
        assert.equal(hiltonPricingStep.test(step), true);
        assert.equal(op.count('tab.navigate'), 1, code + ': no retry');
    }
});

test('a nearly exhausted search budget skips the retry', async () => {
    const op = new Chrome();
    const step = await withClock(async (pause, skip) => {
        let spent = false;
        op.hook = (method, params, _options, chrome) => {
            if (method === 'document.probe' && chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) throw new ConnectorError('document-changed');
            // The state read that shows the replacement uses up most of the search budget.
            if (method === 'tab.state' && chrome.requests.length >= cashFetches) {
                if (!spent) { spent = true; skip(20000); }
                return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
            }
            return undefined;
        };
        return failed(op, {pause, budgetMs: 60000});
    });
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-document-different$/);
    assert.equal(op.count('tab.navigate'), 1, 'no retry navigation');
});

test('a retry that does not reach a new document stops', async () => {
    const op = new Chrome();
    let first: string | undefined;
    op.hook = (method, params, options, chrome) => {
        if (method === 'tab.wait' && first) return chrome.real(method, params, options).then((state: any) => ({...state, document: {kind: 'document', id: first}}));
        if (method === 'document.probe' && !first && chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) { first = params.document.id; throw new ConnectorError('document-changed'); }
        if (method === 'tab.state' && first) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
        return undefined;
    };
    const step = await failed(op);
    assert.match(step, /^hilton-pricing-hotel-1-retry-1-reads-\d+-at-state-code-document-changed$/);
    assert.equal(op.count('fetch.read', p => p.document.id === first && pricingEndpoints.has(p.endpoint)), cashFetches, 'nothing is repriced on the old document');
});

test('a pricing continuity refusal retries only when one state read shows a different document on the rooms route', async () => {
    // Replaced during pricing: the fetch is refused and Chrome shows a new document.
    const replaced = new Chrome();
    let gone: string | undefined;
    replaced.hook = (method, params, _options, chrome) => {
        if (isPricing(method, params) && !gone && chrome.requests.length === 2) { gone = params.document.id; }
        if (gone && params.document?.id === gone) throw new ConnectorError('document-changed');
        if (method === 'tab.state' && gone) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
        return undefined;
    };
    const raw = await run(replaced);
    assert.equal(raw.status, 'complete');
    assert.equal(replaced.count('tab.navigate'), 2);
    assert.equal(replaced.count('tab.state'), 1, 'one bounded state read');
    // The same refusal with Chrome still on the priced document, or on no route: no retry.
    for (const state of [(tab: any, id: string) => ({tab, document: {kind: 'document', id}, route: 'hilton.rooms', ready: 'complete', owned: true}), (tab: any) => ({tab, document: opaqueHandle('document'), route: null, ready: 'complete', owned: true})]) {
        const op = new Chrome();
        let refused: string | undefined;
        op.hook = (method, params, _options, chrome) => {
            if (isPricing(method, params) && !refused && chrome.requests.length === 2) refused = params.document.id;
            if (refused && params.document?.id === refused && method !== 'sdk.read') throw new ConnectorError('document-changed');
            if (method === 'tab.state' && refused) return state(params.tab, refused);
            return undefined;
        };
        const step = await failed(op);
        assert.match(step, /^hilton-pricing-site-changed-[a-z-]+-hotel-1-reads-\d+-at-fetch-[a-z]+-code-document-changed(-after-complete-(?:route|no-route))?$/);
        assert.equal(op.count('tab.navigate'), 1);
    }
    // Other pricing refusals never retry. A pricing-slot refusal after an earlier fetch returned
    // leaves that hotel unverified; the others end the search.
    for (const code of ['unauthorized-endpoint', 'access-denied', 'internal-error'] as const) {
        const op = new Chrome();
        op.hook = (method, params, _options, chrome) => { if (isPricing(method, params) && chrome.requests.length === 1) throw new ConnectorError(code); return undefined; };
        if (code === 'unauthorized-endpoint') assert.deepEqual(unverified(await run(op)), ['partial', 'site-changed', 0], code);
        else await failed(op);
        assert.equal(op.count('tab.navigate'), 1, code);
        assert.equal(op.count('tab.state'), 0, code);
    }
});

test('the 60-request cap counts the calls an earlier attempt already made', async () => {
    const op = new Chrome();
    try {
        const tab = await op.call('tab.create', {route: 'hilton.rooms', href: 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX', intentId: 'f'.repeat(32)});
        const input: HiltonNativePriceInput = {ctyhocn: 'MIABVHX', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
        const result = await hiltonConnectorPrices(op, tab.document as any, salt, input, {}, {tab: tab.tab as any, pause: quick, spent: 58});
        assert.equal(result.status, 'timeout');
        assert.equal(result.requestCount, 2, 'only the two calls left under the shared cap');
        assert.equal(op.requests.length, 2);
    } finally { op.close(); }
});

/** The rooms page rewrites its URL (by default to an equivalent one, reordering the registered keys);
 * Chrome keeps reporting the earlier URL for `lag` tab reads. */
const reordered = (href: string) => { const [path, search] = href.split('?'); return path + '?' + search!.split('&').reverse().join('&'); };
function lagged(op: Chrome, rewriteAt: number, lag: number, rewrite: (href: string) => string = reordered) {
    let rewritten = false, stale = 0, earlier = '';
    const gets = {stale: 0};
    op.tabUrl = href => {
        if (!rewritten || stale >= lag) return href;
        stale++; gets.stale++;
        return earlier;
    };
    const real = op.hook;
    op.hook = async (method, params, options, chrome) => {
        const answered = await real?.(method, params, options, chrome);
        if (answered !== undefined) return answered;
        if (isPricing(method, params) && !rewritten && chrome.requests.length === rewriteAt - 1) {
            const value = await chrome.real(method, params, options);
            const win = chrome.win(params.document.id);
            earlier = win.location.href;
            win.history.replaceState(null, '', rewrite(earlier));
            rewritten = true;
            return value;
        }
        // While Chrome reports the earlier URL, N3 cannot attach the rebased document: no document.
        if (method === 'tab.state' && rewritten && stale < lag) return {tab: params.tab, document: null, route: 'hilton.rooms', ready: 'complete', owned: true};
        return undefined;
    };
    return gets;
}
const cacheIds = (requests: SentRequest[]) => [...new Set(requests.map(r => r.variables.cacheId))];
const original = (r: SentRequest) => r.url.searchParams.get('originalOpName');

test('URL lag: availability → rooms → payment settle on the pinned document with no fetch replay or second cache selection', async () => {
    const baseline = new Chrome();
    const expected = await run(baseline, request(['cash', 'points']));
    assert.equal(expected.status, 'complete');
    for (const rewriteAt of [1, 2, 3]) {
        const op = new Chrome(), gets = lagged(op, rewriteAt, 6);
        const raw = await run(op, request(['cash', 'points']));
        assert.equal(raw.status, 'complete', 'rewrite after fetch ' + rewriteAt);
        assert.ok(gets.stale > 0, 'Chrome reported the earlier URL');
        assert.deepEqual(op.requests.map(original), baseline.requests.map(original), 'the same fetches, none replayed');
        assert.deepEqual(raw.hotels.map(h => h.prices.quotes), expected.hotels.map(h => h.prices.quotes));
        assert.equal(cacheIds(op.requests).length, 1, 'one pricing cache selection for the document');
        assert.equal(op.count('tab.navigate'), 1);
        assert.ok(op.count('tab.state') > 0, 'the refused reads were classified through tab.state');
    }
});

test('URL lag that never clears within the request allowance is an honest refusal, not a fetch', async () => {
    // A rewrite that is not equivalent under the registered rooms rule (an unregistered key), so
    // no read continues across it; Chrome never reports the new URL.
    const op = new Chrome();
    lagged(op, 1, Number.MAX_SAFE_INTEGER, href => href + '&unregistered=1');
    const step = await withClock(async pause => failed(op, {pause}));
    // Same-path continuity carries the reads across the query rewrite; the lag is refused at the payment fetch.
    assert.match(step, /^hilton-pricing-site-changed-[a-z-]+-hotel-1-reads-\d+-at-fetch-payment-code-document-changed-after-complete-route$/);
    assert.equal(op.requests.length, 2, 'the rooms read continued on the same path; no payment fetch');
    assert.equal(op.count('tab.navigate'), 1, 'an absent document grants no retry');
});

test('B3-U: an equivalent rewrite is read across once; the rebased binding then waits for Chrome and refuses honestly', async () => {
    // The page reorders its registered keys after the availability capture and Chrome never catches
    // up. The rooms probe and fetch continue across the equivalent rewrite (B3-U), which rebases the
    // binding; the payment probe then never sees Chrome agree and refuses within its allowance.
    const op = new Chrome();
    lagged(op, 1, Number.MAX_SAFE_INTEGER);
    const step = await withClock(async pause => failed(op, {pause}));
    assert.match(step, /^hilton-pricing-site-changed-[a-z-]+-hotel-1-reads-\d+-at-fetch-payment-code-document-changed-after-complete-route$/);
    const baseline = new Chrome();
    await run(baseline, request(['cash']));
    assert.equal(op.requests.length, 2, 'the rooms fetch is the only one after the rewrite');
    assert.deepEqual(op.requests.map(original), baseline.requests.slice(0, 2).map(original), 'availability then rooms, none replayed');
    assert.equal(cacheIds(op.requests).length, 1, 'exactly one pricing cache selection');
    assert.equal(op.count('tab.navigate'), 1, 'an absent document grants no retry');
});

test('a lost or invalid cache selection stays latched: no second selection and no retry on that document', async () => {
    const op = new Chrome({cacheId: 'not a cache id!'});
    const step = await failed(op);
    assert.match(step, /-at-fetch-availability-code-unauthorized-endpoint-first-fetch-metadata-ok$/);
    assert.equal(op.requests.length, 0);
    assert.equal(op.count('fetch.read', p => pricingEndpoints.has(p.endpoint)), 1, 'one refused selection, never repeated');
    assert.equal(op.count('tab.navigate'), 1);
});

test('cancellation during the exact-document check keeps the validated rooms label', async () => {
    const op = new Chrome(), controller = new AbortController(), diagnostic: HiltonSearchDiagnostic = {};
    Object.defineProperty(op, 'signal', {value: controller.signal});
    op.hook = (method, params, _options, chrome) => {
        if (method === 'tab.close') return undefined;
        if (method === 'document.probe' && chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) { controller.abort(); throw new ConnectorError('cancelled'); }
        return undefined;
    };
    const raw = await run(op, request(), {diagnostic});
    assert.equal(raw.status, 'cancelled');
    assert.deepEqual({...diagnostic.stopped, reads: 0}, {phase: 'pricing', hotel: 1, retries: 0, reads: 0, at: 'state'});
    assert.match(diagnostic.step ?? '', /^-hotel-1-reads-\d+-at-state-code-cancelled$/);
    assert.equal(hiltonPricingStep.test('hilton-pricing' + diagnostic.step), true);
    assert.equal(op.closed.length, 1, 'cleanup still runs');
});

test('the pinned-document read accepts only complete same-document evidence', async () => {
    const op = new Chrome();
    try {
        const tab = await op.call('tab.create', {route: 'hilton.rooms', href: 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX', intentId: 'f'.repeat(32)});
        const check = (reply: unknown) => { op.hook = method => method === 'document.probe' ? reply : undefined; return probePinnedDocument(op, tab.tab as any, tab.document as any, Date.now() + 50, async () => { await new Promise(r => setTimeout(r, 5)); }); };
        const facts = (ready: string, same = 'true') => [{id: 'document.same', value: same}, {id: 'document.ready', value: ready}];
        assert.deepEqual(await check({document: tab.document, facts: facts('complete'), visitedNodes: 1, complete: true, limit: null}), {ok: true});
        assert.deepEqual(await check({document: tab.document, facts: facts('interactive'), visitedNodes: 1, complete: true, limit: null}), {ok: true});
        assert.equal((await check({document: tab.document, facts: facts('loading'), visitedNodes: 1, complete: true, limit: null})).ok, false);
        assert.equal((await check({document: tab.document, facts: facts('complete'), visitedNodes: 1, complete: false, limit: 'time'})).ok, false);
        assert.equal((await check({document: tab.document, facts: facts('complete', 'false'), visitedNodes: 1, complete: true, limit: null})).ok, false);
        op.hook = undefined;
        assert.deepEqual(await probePinnedDocument(op, tab.tab as any, tab.document as any, Date.now() + 2000, quick), {ok: true}, 'the real probe of the pinned fixture document');
    } finally { op.close(); }
});

/** Replaces each listed rooms document (by order of navigation) once it has run all its pricing fetches. */
function replacePriced(op: Chrome, documents: number[]) {
    const gone = new Set<string>(), seen: string[] = [];
    op.hook = (method, params, options, chrome) => {
        if (method === 'document.probe' && !seen.includes(params.document.id)) seen.push(params.document.id);
        if (method === 'document.probe' && documents.includes(seen.indexOf(params.document.id) + 1) && chrome.calls.filter(c => isPricing(c.method, c.params) && c.params.document.id === params.document.id).length >= cashFetches) gone.add(params.document.id);
        if (gone.has(params.document?.id)) throw new ConnectorError('document-changed');
        if (method === 'tab.state' && gone.size) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
        void options;
        return undefined;
    };
    return gone;
}

test('the retry document waits for its own pricing configuration', async () => {
    const op = new Chrome({roomsEnvDelayMs: 60});
    replacePriced(op, [1]);
    const raw = await run(op, request(), {pause: (ms: number) => new Promise<void>(r => setTimeout(r, Math.min(ms, 15)))});
    assert.equal(raw.status, 'complete');
    assert.equal(op.count('tab.navigate'), 2);
    assert.equal(op.log.published!.length, 2, 'the retry document waited for its own configuration');
    const retry = op.calls.filter(c => isPricing(c.method, c.params)).at(-1)!.params.document.id;
    assert.ok(op.count('sdk.read', p => p.operation === 'hilton.configuration' && p.document.id === retry) >= 1);
    for (const r of op.requests) assert.ok(r.at! >= Math.min(...op.log.published!));
});

test('an admitted retry is capped by the search deadline and no price is accepted after it', async () => {
    const op = new Chrome(), timeouts: number[] = [];
    const raw = await withClock(async (pause, skip) => {
        replacePriced(op, [1]);
        const replace = op.hook!;
        let navigations = 0;
        op.hook = (method, params, options, chrome) => {
            if (method === 'tab.navigate' && ++navigations === 2) { timeouts.push(options?.timeoutMs); skip(40000); }
            if (method === 'tab.wait' && navigations === 2) { timeouts.push(options?.timeoutMs); skip(20000); }
            return replace(method, params, options, chrome);
        };
        try { return await searchHiltonPrices(op, request(), {pause, budgetMs: 50000}); } finally { op.close(); }
    });
    assert.equal(raw.status, 'timeout');
    assert.equal(raw.hotels.length, 0, 'no price after the deadline');
    assert.equal(timeouts[0], 15000);
    assert.ok(timeouts[1]! <= 10000, 'readiness is capped by the time left: ' + timeouts[1]);
    assert.equal(op.requests.length, cashFetches, 'only the first attempt priced');
});

test('review P1: an access denial or challenge found after a continuity refusal wins and is never retried', async () => {
    for (const [fact, status] of [['page.refusal', 'access-denied'], ['page.challenge', 'challenge']] as const) {
        for (const code of ['document-changed', 'unauthorized-origin'] as const) {
            const op = new Chrome();
            let refused = false;
            op.hook = async (method, params, options, chrome) => {
                if (isPricing(method, params) && !refused) { refused = true; throw new ConnectorError(code); }
                // The refusal's metadata read reports the denial or challenge heading.
                if (method === 'sdk.read' && params.operation === 'hilton.native-metadata' && refused) {
                    const value: any = await chrome.real(method, params, options);
                    return {...value, facts: value.facts.map((f: any) => f.id === fact ? {...f, value: 'true'} : f)};
                }
                if (method === 'tab.state' && refused) return {tab: params.tab, document: opaqueHandle('document'), route: 'hilton.rooms', ready: 'complete', owned: true};
                return undefined;
            };
            const raw = await run(op);
            assert.equal(raw.status, status, `${fact} after ${code}`);
            assert.equal(raw.nativeFailure?.status, status);
            assert.equal(op.count('tab.navigate'), 1, 'no retry');
            assert.equal(op.count('tab.state'), 0, 'no retry gate read');
            assert.equal(op.requests.length, 0, 'no pricing request');
        }
    }
});

test('review P2: a pre-fetch settle that uses up its 15 s allowance sends no fetch, even when its last reply lands exactly at the cutoff', async () => {
    const op = new Chrome(), timeouts: number[] = [];
    let probes = 0;
    const step = await withFrozenClock(async (pause, skip) => {
        op.hook = async (method, params, options, chrome) => {
            // The first pricing request's settle on the rooms document: five refusals of 2,250 ms, each
            // followed by a 250 ms pause, then a success that takes 2,500 ms and lands at exactly 15,000 ms.
            if (method === 'document.probe' && chrome.count('sdk.read', p => p.operation === 'hilton.configuration' && p.document.id === params.document.id) > 0 && chrome.requests.length === 0) {
                probes++; timeouts.push(options.timeoutMs);
                if (probes <= 5) { skip(2250); throw new ConnectorError('document-changed'); }
                const value = await chrome.real(method, params, options);
                skip(2500);
                return value;
            }
            if (method === 'tab.state' && probes > 0 && probes <= 5) return {tab: params.tab, document: null, route: 'hilton.rooms', ready: 'complete', owned: true};
            return undefined;
        };
        return failed(op, {pause});
    });
    assert.equal(probes, 6);
    assert.ok(timeouts.every(t => t >= 1 && t <= 2500), 'every probe within its supplied timeout: ' + timeouts);
    assert.equal(op.count('fetch.read', p => pricingEndpoints.has(p.endpoint)), 0, 'no fetch after the allowance is used up');
    assert.equal(op.requests.length, 0);
    assert.match(step, /-hotel-1-reads-\d+-at-fetch-availability-code-document-changed/);
});

test('A1: a rewrite during a capture rebases the binding before Chrome catches up; the next read settles with no replay', async () => {
    for (const rewriteAt of [1, 2, 3]) {
        let current: any, rewritten = false, stale = 0, earlier = '';
        const op: Chrome = new Chrome({pricing: (_r, index) => {
            // The page rewrites its URL to an equivalent one while the capture is in flight.
            if (index === rewriteAt && !rewritten) {
                earlier = current.location.href;
                const [path, search] = earlier.split('?');
                current.history.replaceState(null, '', path + '?' + search!.split('&').reverse().join('&'));
                rewritten = true;
            }
            return undefined;
        }});
        // Chrome reports the earlier URL for six more tab reads after the capture returned.
        let captured = false;
        op.tabUrl = href => { if (!captured || stale >= 6) return href; stale++; return earlier; };
        op.hook = async (method, params, options, chrome) => {
            if (isPricing(method, params)) {
                current = chrome.win(params.document.id);
                const value = await chrome.real(method, params, options);
                if (rewritten) captured = true;
                return value;
            }
            if (method === 'tab.state' && captured && stale < 6) return {tab: params.tab, document: null, route: 'hilton.rooms', ready: 'complete', owned: true};
            return undefined;
        };
        const raw = await run(op, request(['cash', 'points']));
        assert.equal(raw.status, 'complete', 'rewrite during fetch ' + rewriteAt);
        assert.ok(stale > 0, 'Chrome reported the earlier URL after the capture rebased the binding');
        assert.equal(cacheIds(op.requests).length, 1, 'one pricing cache selection');
        assert.equal(op.count('tab.navigate'), 1);
        const baseline = new Chrome();
        await run(baseline, request(['cash', 'points']));
        assert.deepEqual(op.requests.map(original), baseline.requests.map(original), 'no fetch replayed');
    }
});

// B3-H live: after an `unauthorized-endpoint` pricing fetch the step records only what the engine
// observed (whether an earlier fetch on the document returned, and the guest-metadata state read after
// the refusal). It names no refusing side: each test below pairs an observation with a different cause.
const label = /^hilton-pricing-site-changed-payment-totals-hotel-1-reads-\d+-at-fetch-payment-code-unauthorized-endpoint-(after-fetch-metadata-(?:ok|unusable))$/;
const appCookie = 'webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '1', webGuestTokenType: 'app', userRealm: 'guest'}));
/** Before the payment fetch (after availability and rooms returned), `before` changes the page. */
const beforePayment = (before: (win: any) => void): Hook => (method, params, _options, chrome) => {
    if (isPricing(method, params) && params.endpoint === 'hilton.payment' && chrome.requests.length === 2) before(chrome.win(params.document.id));
    return undefined;
};
/** Candidate 1: availability at A; the page reorders its keys (B) and Chrome publishes B; the rooms
 * capture rebases the binding to B. After rooms the page rewrites again to equivalent C while Chrome
 * keeps B through the pre-fetch probe. Chrome publishes the page once the payment fetch is attempted. */
function doubleRewrite(op: Chrome, beforePayment: (href: string) => string = href => href) {
    let first = '', second = '', payment = false, published = false;
    op.tabUrl = href => second ? published ? second : first : href;
    op.hook = async (method, params, options, chrome) => {
        if (isPricing(method, params) && chrome.requests.length < 2) {
            const value = await chrome.real(method, params, options);
            const win = chrome.win(params.document.id), href = win.location.href;
            if (chrome.requests.length === 1) { first = reordered(href); win.history.replaceState(null, '', first); }
            else { second = href.replace(/displayCurrency=USD/, 'displayCurrency=%55SD'); assert.notEqual(second, href); win.history.replaceState(null, '', second); }
            return value;
        }
        if (isPricing(method, params) && params.endpoint === 'hilton.payment' && chrome.requests.length === 2) {
            const win = chrome.win(params.document.id), href = win.location.href, rewritten = beforePayment(href);
            if (rewritten !== href) win.history.replaceState(null, '', rewritten);
            payment = true;
        }
        if (method === 'sdk.read' && params.operation === 'hilton.native-metadata' && payment) {
            chrome.win(params.document.id).history.replaceState(null, '', second);
            published = true;
        }
        if (method === 'document.probe' && payment) published = true;
        return undefined;
    };
}
const observed = async (op: Chrome) => {
    const step = await failed(op);
    assert.ok(hiltonPricingStep.test(step), step);
    assert.equal(op.requests.length, 2, 'no payment request reached the network');
    assert.equal(op.count('tab.navigate'), 1, 'unauthorized-endpoint is never retried');
    return label.exec(step)?.[1];
};

test('B3-H live label: a page refusal on unusable guest metadata is observed as after-fetch-metadata-unusable', async () => {
    const op = new Chrome();
    op.hook = beforePayment(win => { win.document.cookie = appCookie; });
    assert.equal(await observed(op), 'after-fetch-metadata-unusable');
});

test('B3-H live label: a page refusal on a withdrawn pricing configuration (after-fetch-metadata-ok) leaves the hotel unverified', async () => {
    const op = new Chrome();
    op.hook = beforePayment(win => { win.__ENV = undefined; });
    assert.deepEqual(unverified(await run(op)), ['partial', 'site-changed', 0]);
    assert.equal(op.requests.length, 2, 'no payment request reached the network');
    assert.equal(op.count('tab.navigate'), 1, 'unauthorized-endpoint is never retried');
});

test('B3-H candidate 1: a second unpublished equivalent rewrite permits the payment fetch', async () => {
    const op = new Chrome();
    doubleRewrite(op);
    const raw = await run(op, request(['points']));
    assert.equal(raw.status, 'complete');
    assert.equal(op.requests.length, 3, 'availability, rooms and payment reached the network');
    assert.equal(cacheIds(op.requests).length, 1, 'one pricing cache selection');
});

test('B3-H candidate 1: a second unpublished non-equivalent rewrite still refuses the payment fetch', async () => {
    const op = new Chrome();
    doubleRewrite(op, href => href + '&unregistered=1');
    const raw = await run(op, request(['points']));
    assert.deepEqual(unverified(raw), ['partial', 'site-changed', 0]);
    assert.equal(raw.hotels[0]!.prices.phase, 'payment-totals');
    assert.equal(op.requests.length, 2, 'no payment request reached the network');
    assert.equal(op.count('tab.navigate'), 1, 'unauthorized-endpoint is never retried');
});

test('B3-H live label: the grammar admits only the closed observation suffixes', () => {
    const base = 'hilton-pricing-site-changed-payment-totals-hotel-2-reads-18-at-fetch-payment-code-unauthorized-endpoint';
    for (const suffix of ['', '-first-fetch', '-after-fetch', '-first-fetch-metadata-ok', '-after-fetch-metadata-unusable']) assert.ok(hiltonPricingStep.test(base + suffix), suffix);
    for (const suffix of ['-by-slot', '-by-page-metadata', '-metadata-ok', '-after-fetch-metadata-other', '-slot']) assert.ok(!hiltonPricingStep.test(base + suffix), suffix);
});
