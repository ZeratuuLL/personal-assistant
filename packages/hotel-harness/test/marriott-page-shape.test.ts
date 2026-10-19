import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {MarriottBrowser} from '../src/providers/marriott/connector-browser.js';
import {readMarriottResults} from '../src/providers/marriott/connector-results.js';
import {marriottTraceLines, marriottTraceRecords, resetMarriottTrace} from '../src/providers/marriott/search-trace.js';
import {directHref, fastTiming, header, marriottEngineFixture, query, resultsPage, type Page} from './fixtures/marriott-connector.js';

const httpSuccess = (page: Page) => Object.defineProperty(page.win.performance, 'getEntriesByType', {configurable: true, value: () => [{responseStatus: 200}]});
const read = async (t: TestContext, html: string, setup?: (page: Page) => void) => {
    resetMarriottTrace();
    const f = await marriottEngineFixture(t, () => ({html, setup})), op = await f.open();
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        return (await readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000)).page;
    } finally { await op.close(); }
};

test('live 2ddf0a1: a query-unverified page 1 leaves one value-free shape record', async t => {
    const page = await read(t, '<main>Loading</main>', httpSuccess);
    assert.equal(page.status, 'query-unverified');
    const shapes = marriottTraceRecords().filter(r => r.step === 'shape');
    assert.equal(shapes.length, 1);
    const shape = shapes[0]!.shape!;
    assert.match(shape, /^route marriott\.search keys [A-Za-z0-9_.+-]+ fragment unobservable tab marriott\.search\/complete tab-same true ready complete app-shell false refusal false challenge false cards 0 catalog-rows 0 summary 0 echo-dest 0 dest-empty n\/a echo-dates 0 echo-guests 0$/);
    assert.ok(shape.includes('destinationAddress.destination'));
    // Names only: no query value reaches the record.
    for (const value of ['Miami', '2026', '11%2F']) assert.ok(!shape.includes(value), value);
    assert.match(marriottTraceLines()[0]!, /; \+\d+ shape route marriott\.search /);
});
test('an empty destination echo is reported as present and empty, never its value', async t => {
    const page = await read(t, `<header>${header({...query, destination: ''})}</header><main>Loading</main>`);
    assert.equal(page.status, 'query-unverified');
    const shape = marriottTraceRecords().find(r => r.step === 'shape')!.shape!;
    assert.match(shape, / echo-dest 1 dest-empty true echo-dates 1 echo-guests 1$/);
});
test('a ready page 1 records no shape', async t => {
    const page = await read(t, resultsPage([{name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1}]));
    assert.equal(page.status, 'ready');
    assert.equal(marriottTraceRecords().some(r => r.step === 'shape'), false);
});
test('live 2026-10-19: a not-ready page 1 leaves one compact page-view record read through dom.read', async t => {
    const html = '<title>Hotels Near Miami</title><main><h1>Find Your Hotel</h1><h2 data-testid="results-header">1 - 20 of 75 Results</h2><div class="property-card-container" data-testid="property-card-1">Card</div><div role="alert">We are unable to process your request</div><input type="password" value="pw-marker"></main>';
    const page = await read(t, html, httpSuccess);
    assert.notEqual(page.status, 'ready');
    const views = marriottTraceRecords().filter(r => r.step === 'page-view');
    assert.equal(views.length, 1);
    const view = views[0]!.view!;
    assert.match(view, /^title="Hotels Near Miami" h\(2\)=\[Find Your Hotel \| 1 - 20 of 75 Results\] cards=1 results=\[1 - 20 of 75 Results\] alerts=\[We are unable to process your request\] testids\(2\)=\[results-header,property-card-1\]$/);
    assert.ok(!view.includes('pw-marker'));
    assert.match(marriottTraceLines()[0]!, /page-view title="Hotels Near Miami"/);
});
test('a ready page 1 records no page-view', async t => {
    const page = await read(t, resultsPage([{name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1}]));
    assert.equal(page.status, 'ready');
    assert.equal(marriottTraceRecords().some(r => r.step === 'page-view'), false);
});
test('live 2026-10-19: a page 1 whose shell wait fails still leaves one page-view record of the tab\'s current document', async t => {
    resetMarriottTrace();
    const html = '<title>Hotels Near Miami</title><main><h1>Find Your Hotel</h1></main>';
    const f = await marriottEngineFixture(t, () => ({html, setup: httpSuccess})), op = await f.open();
    const dispatch = f.site.dispatch.bind(f.site);
    let refused = false;
    f.site.dispatch = (async (method: any, params: any) => {
        if (method === 'dom.read' && !refused) { refused = true; throw {code: 'internal-error'}; }
        return dispatch(method, params);
    }) as typeof f.site.dispatch;
    try {
        const b = new MarriottBrowser(op, fastTiming), opened = await b.open('marriott.search', directHref, Date.now() + 2000);
        await assert.rejects(readMarriottResults(b, opened.tab, opened.document, query, {label: query.destination, maxDistanceKm: 48.28032, name: null, brand: null, short: true}, Date.now() + 60000), {code: 'internal-error'});
    } finally { await op.close(); }
    assert.equal(refused, true);
    const records = marriottTraceRecords();
    assert.ok(records.some(r => r.step === 'shell-wait' && r.outcome === 'error'));
    const views = records.filter(r => r.step === 'page-view');
    assert.equal(views.length, 1);
    assert.match(views[0]!.view!, /^title="Hotels Near Miami" h\(1\)=\[Find Your Hotel\]/);
    // The refused readiness read never reached the site; the page-view's first read follows a tab.state.
    const calls = f.site.calls.map(c => c.method), view = calls.indexOf('dom.read');
    assert.equal(calls[view - 1], 'tab.state', 'the current document comes from tab.state');
});
