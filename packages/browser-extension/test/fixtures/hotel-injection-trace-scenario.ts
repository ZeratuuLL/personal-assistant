// Small fixed scenario for the trace harness's own tests (hotel-injection-trace.test.ts).
// Run as a node:test file in a child process, with or without
// HOTEL_INJECTION_TRACE. Synthetic fixtures only. With
// HOTEL_TRACE_SCENARIO_OUT set, it writes its command outcomes (opaque IDs
// scrubbed) and whether the fixture realm and objects were instrumented.
import test from 'node:test';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {attachPrimitiveFixture, primitiveFixture, searchForm, salt, actionId, nodeFrom} from './hotel-primitives.js';

const outcomes: [string, unknown][] = [];
const instrumented: Record<string, boolean> = {};
const scrub = (value: unknown) => JSON.parse(JSON.stringify(value ?? null, (key, v) => key === 'capturedAt' ? 'T' : v).replace(/[0-9a-f]{32}/g, 'X'));
async function step(name: string, run: () => Promise<unknown>) {
    try { outcomes.push([name, scrub(await run())]); } catch (error: any) { outcomes.push([name, {error: error?.code ?? String(error)}]); }
}

test('catalog reads and URL observation', async t => {
    const f = primitiveFixture(); t.after(f.close);
    const document = await f.pin();
    await step('probe', () => f.execute('document.probe', {document, facts: ['document.ready']}));
    await step('extract', () => f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['.property-card'], fields: ['text', 'node']}));
    await step('url', () => f.execute('url.observe', {document, source: 'current-document'}));
});

test('destination fill, replayed action and refused click', async t => {
    const f = primitiveFixture({html: searchForm, href: 'https://www.marriott.com/'}); t.after(f.close);
    const document = await f.pin();
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    const params = {document, node, authority: 'marriott.destination' as const, actionId: actionId(), value: 'Boston', guards: []};
    await step('fill', () => f.execute('public.fill', params));
    await step('fill-replayed', () => f.execute('public.fill', {...params, value: 'Seattle'}));
    await step('click-refused', () => f.execute('public.click', {document, node, authority: 'marriott.catalog', guards: [], actionId: actionId()}));
    outcomes.push(['value', (f.win.document.querySelector('#destination') as HTMLInputElement).value]);
});

test('session fetch read', async t => {
    const f = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(f.close);
    const document = await f.pin();
    f.win.fetch = async () => new Response(JSON.stringify({authenticated: true, data: {consumerID: 'synthetic-customer', AriesCommon: {memState: 'authenticated'}}, cacheData: {data: {consumerID: 'synthetic-customer'}}}), {headers: {'content-type': 'application/json'}});
    await step('fetch', () => f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt}));
});

test('hilton reference-page title probe', async t => {
    const f = primitiveFixture({provider: 'hilton', href: 'https://www.hilton.com/en/hilton-honors/login/', html: '<title>Hilton Page Reference Code</title><button>Sign in</button>'}); t.after(f.close);
    const document = await f.pin();
    await step('reference', () => f.execute('document.probe', {document, facts: ['reference-page.present']}));
});

test('stable wait polls', async t => {
    const f = primitiveFixture(); t.after(f.close);
    const document = await f.pin();
    await step('wait', () => f.execute('document.wait', {document, authority: 'marriott.catalog', selectors: ['.property-card'], state: 'visible', pollMs: 100}, 1500));
});

test('page-side deadline expiry', async t => {
    const f = primitiveFixture(); t.after(f.close);
    const document = await f.pin();
    // The page's clock is past the deadline, so the injection returns timeout
    // deterministically at its first check.
    const now = f.win.Date.now; f.win.Date.now = () => now.call(f.win.Date) + 3_600_000;
    try { await step('expired', () => f.execute('document.probe', {document, facts: ['document.ready']})); } finally { f.win.Date.now = now; }
});

test('fixture instrumentation follows the switch', async t => {
    const dom = new JSDOM('<p>x</p>', {url: 'https://www.marriott.com/', runScripts: 'outside-only', pretendToBeVisual: true});
    const proto = dom.window.Document.prototype, before = Object.getOwnPropertyDescriptor(proto, 'title')!.get;
    const click = dom.window.HTMLElement.prototype.click;
    const f = attachPrimitiveFixture(dom, {preserveLayout: false}); t.after(f.close);
    await step('pin', () => f.pin());
    instrumented.realm = Object.getOwnPropertyDescriptor(proto, 'title')!.get !== before || dom.window.HTMLElement.prototype.click !== click;
    instrumented.primitive = Object.hasOwn(f.primitive, 'execute');
    instrumented.context = !String(f.context.bindHandle).includes('bindings.set');
});

process.on('exit', () => {
    const out = process.env.HOTEL_TRACE_SCENARIO_OUT;
    if (out) fs.writeFileSync(out, JSON.stringify({traced: !!process.env.HOTEL_INJECTION_TRACE, instrumented, outcomes}));
});
