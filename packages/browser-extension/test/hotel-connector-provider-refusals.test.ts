// B2-P Stage 1: provider refusal attribution on the composed runtime (ConnectorRuntime over a
// Chrome-shaped mock, packaged injections). The page rewrites its own URL with
// history.replaceState; `chromeSees` controls whether Chrome's tab URL already shows it.
// Synthetic classes here are controls, not live observations. Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections, salt} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {AttachmentTimer, RefusalRecorder, attachmentOutcomes, attachmentPhases, refuse, refusalBranches, setAttachmentSink, setRefusalSink, slotAgeBuckets, type RefusalRecord} from '../src/hotel/connector/primitives/refusal-diagnostics.js';
import {errorCodes, methods, refusalDiagnosticMinor} from '../src/hotel/connector/contract.js';
import {urlRefusalClasses} from '../src/hotel/connector/url-policy.js';

const build = 'c'.repeat(64);
const rooms = 'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=TPAHHHX&arrivalDate=2026-11-04&departureDate=2026-11-06&room1NumAdults=2&displayCurrency=USD';
const results = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Tampa%2C%20FL&qCiD=4&qCoD=6&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC';
// An in-place rewrite on the same registered route (even a changed stay key) keeps the document; the
// harness verifies the stay. The refusal triggers below therefore move the page off its route (path).
const set = (href: string, key: string, value: string) => { const u = new URL(href); u.searchParams.set(key, value); return u.href; };
const roomsMoved = rooms.replace('/rooms/?', '/elsewhere/?'), resultsMoved = results.replace('/hotel-search?', '/hotel-elsewhere?');
const resultsRewritten = set(results, 'qAdlt', '1') + '&qSrt=sBR';
const reversed = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const pages = (url: string) => /^https:\/\/www\.(hilton|ihg)\.com\//.test(url) ? '<main><h1>Results</h1></main>' : undefined;
const availability = {arrivalDate: '2026-11-04', departureDate: '2026-11-06', ctyhocn: 'TPAHHHX', language: 'en', numAdults: 2, numChildren: 0, numRooms: 1, displayCurrency: 'USD', specialRates: {hhonors: false}, knownGuest: true, modifyingReservation: false, childAges: null, adjoiningRoomStay: false};
const catalog = {address: 'Tampa, FL', language: 'en', placeId: null, queryLimit: 150};

test('HOME is isolated', () => { assert.ok(isolatedHome); });

/** Capture the recorder's local output for one test; restores the console sink afterwards. */
function records(t: TestContext): RefusalRecord[] {
    const seen: RefusalRecord[] = [];
    setRefusalSink(record => { seen.push(record); });
    t.after(() => setRefusalSink(record => console.info('hotel-connector-refusal ' + JSON.stringify(record))));
    return seen;
}
/** Nothing a record holds may carry a URL, query key or value, document/handle ID or selection. */
function valueFree(seen: RefusalRecord[]) {
    const text = JSON.stringify(seen);
    assert.doesNotMatch(text, /https?:|hilton\.com|ihg\.com|Tampa|TPAHHHX|qSrt|sBR|2026|ctyhocn|chrome-document|[0-9a-f]{32}/);
    for (const record of seen) {
        assert.ok(Object.keys(record).every(key => ['provider', 'method', 'source', 'branch', 'code', 'reply', 'refusalClass', 'sequence', 'selectionPresent', 'hrefChangedSinceSlot', 'sameDocumentProbe',
            'routeEquivalent', 'tabUrlRebased', 'visiblePending', 'handleReadyInteractive', 'slotUses', 'captureIndex', 'slotAge'].includes(key)), JSON.stringify(record));
        assert.ok((refusalBranches as readonly string[]).includes(record.branch as string));
    }
}

async function runtimeFixture(t: TestContext, heldLoading?: (url: string) => boolean, hello = allCapabilitiesHello()) {
    const root = await connectionRoot(build);
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages, heldLoading});
    Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const references = new Map<string, Awaited<ReturnType<HotelConnectorClient['open']>>>();
    let client: HotelConnectorClient | undefined;
    t.after(async () => {
        for (const reference of references.values()) await client?.finish(reference).catch(() => {});
        await client?.close();
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    assert.equal(await runtime.activate(), true);
    client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello, admissionMs: 8000});
    const open = async (provider: 'hilton' | 'ihg', route: 'hilton.rooms' | 'ihg.search', href: string) => {
        if (!references.has(provider)) references.set(provider, await client!.open({provider, purpose: 'search', admissionMs: 5000}));
        const reference = references.get(provider)!;
        const created = await client!.call(reference, 'tab.create', {route, href, intentId: randomHex()}) as any;
        const ready = await client!.call(reference, 'tab.wait', {tab: created.tab, ready: heldLoading ? 'interactive' : 'complete'}) as any;
        const tabId = Math.max(...[...chrome.tabs.values()].map((tab: any) => tab.id));
        const win = () => chrome.documents.get(tabId)!.dom.window;
        const rewrite = (next: string, chromeSees: boolean) => { win().history.replaceState(null, '', next); if (chromeSees) chrome.tabs.get(tabId)!.url = next; };
        const call = (method: string, params: Record<string, unknown>) => client!.call(reference, method as never, {document: ready.document, ...params} as never);
        const code = (work: Promise<unknown>) => work.then(() => 'ok', (e: any) => e.code as string);
        return {call, code, rewrite, win, ready: ready.ready as string, replace: () => chrome.replaceDocument(tabId)};
    };
    return {chrome, open};
}

test('B2-P H-e: a Hilton pricing fetch refused by the page before any cache selection reports the page code and stays latched', async t => {
    setRefusalSink(null); t.after(() => setRefusalSink(record => console.info('hotel-connector-refusal ' + JSON.stringify(record))));
    const {open} = await runtimeFixture(t);
    const page = await open('hilton', 'hilton.rooms', rooms);
    // Control: a non-pricing endpoint on the same disagreement already reported the page code.
    const other = await open('hilton', 'hilton.rooms', rooms);
    other.rewrite(roomsMoved, false);
    assert.equal(await other.code(other.call('fetch.read', {endpoint: 'hilton.catalog', input: catalog, salt})), 'unauthorized-origin');
    page.rewrite(roomsMoved, false);
    assert.equal(await page.code(page.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-origin');
    // Chrome and the page agree again; the slot's pending reservation still refuses (fail closed).
    page.rewrite(rooms, true); page.win().history.replaceState(null, '', rooms);
    assert.equal(await page.code(page.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-endpoint');
});

const pick = (record: RefusalRecord | undefined, ...keys: string[]) => record && Object.fromEntries(keys.filter(key => key in record).map(key => [key, record[key]]));

test('B2-P recorder: IHG results sdk.read separates the page pin, a reported inequivalent rewrite and a replaced document', async t => {
    const seen = records(t);
    const {open} = await runtimeFixture(t);
    const rows: Record<string, [string, RefusalRecord | undefined]> = {};
    for (const [label, next, chromeSees] of [
        ['control', undefined, true], ['equivalent-sees', reversed(results) + '&setPMCookies=true', true], ['moved-sees', resultsMoved, true], ['unregistered-added-sees', results + '&qSrt=sBR', true],
        ['rewritten-sees', resultsRewritten, true], ['rewritten-lags', resultsRewritten, false],
        ['equivalent-lags', reversed(results) + '&setPMCookies=true', false], ['moved-lags', resultsMoved, false], ['replaced', undefined, true],
    ] as const) {
        const page = await open('ihg', 'ihg.search', results);
        if (next) page.rewrite(next, chromeSees);
        if (label === 'replaced') page.replace();
        const before = seen.length;
        const code = await page.code(page.call('sdk.read', {operation: 'ihg.configuration', salt}));
        assert.ok(seen.length - before <= 1, label + ': one record per refusal');
        rows[label] = [code, seen.length > before ? seen.at(-1) : undefined];
    }
    assert.deepEqual(rows.control, ['ok', undefined]);
    assert.deepEqual(rows['equivalent-sees'], ['ok', undefined]);
    assert.deepEqual(rows['unregistered-added-sees'], ['ok', undefined]);
    assert.deepEqual(rows['rewritten-sees'], ['ok', undefined]);
    assert.deepEqual(rows['rewritten-lags'], ['ok', undefined]);
    const common = {provider: 'ihg', method: 'sdk.read', source: 'ihg.configuration'};
    assert.equal(rows['moved-sees']![0], 'document-changed');
    assert.deepEqual(pick(rows['moved-sees']![1], 'provider', 'method', 'source', 'branch', 'code', 'refusalClass', 'visiblePending', 'handleReadyInteractive'),
        {...common, branch: 'rebase-inequivalent', code: 'document-changed', refusalClass: 'path', visiblePending: false, handleReadyInteractive: false});
    // B3-U: the registered ihg.configuration read continues on the same document while Chrome lags.
    assert.deepEqual(rows['equivalent-lags'], ['ok', undefined]);
    for (const label of ['moved-lags']) {
        assert.equal(rows[label]![0], 'unauthorized-origin');
        // The page's exact pin refused; the worker saw no URL change, so no class is claimed.
        assert.deepEqual(pick(rows[label]![1], 'provider', 'method', 'source', 'branch', 'code', 'reply', 'refusalClass', 'tabUrlRebased', 'captureIndex'),
            {...common, branch: 'capture-reply', code: 'unauthorized-origin', reply: 'unauthorized-origin', refusalClass: 'none', tabUrlRebased: false, captureIndex: 1});
    }
    assert.equal(rows.replaced![0], 'internal-error');
    assert.deepEqual(pick(rows.replaced![1], 'branch', 'code', 'reply', 'refusalClass'), {branch: 'capture-reply', code: 'internal-error', reply: 'absent', refusalClass: 'none'});
    valueFree(seen);
});

test('B2-P recorder: a Hilton pricing fetch on a lagging page records selection-missing with the page reply, then slot-pending', async t => {
    const seen = records(t);
    const {open} = await runtimeFixture(t);
    const page = await open('hilton', 'hilton.rooms', rooms);
    page.rewrite(roomsMoved, false);
    assert.equal(await page.code(page.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-origin');
    page.rewrite(rooms, true); page.win().history.replaceState(null, '', rooms);
    assert.equal(await page.code(page.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})), 'unauthorized-endpoint');
    assert.equal(seen.length, 2);
    const common = {provider: 'hilton', method: 'fetch.read', source: 'hilton.availability'};
    assert.deepEqual(pick(seen[0], 'provider', 'method', 'source', 'branch', 'code', 'reply', 'selectionPresent', 'slotUses', 'slotAge', 'sequence'),
        {...common, branch: 'selection-missing', code: 'unauthorized-origin', reply: 'unauthorized-origin', selectionPresent: false, slotUses: 1, slotAge: '<1s', sequence: 0});
    assert.deepEqual(pick(seen[1], 'provider', 'method', 'source', 'branch', 'code', 'reply', 'selectionPresent', 'hrefChangedSinceSlot', 'slotUses', 'captureIndex', 'sequence'),
        {...common, branch: 'slot-pending', code: 'unauthorized-endpoint', reply: 'absent', selectionPresent: false, hrefChangedSinceSlot: false, slotUses: 1, captureIndex: 2, sequence: 1});
    valueFree(seen);
});

test('2.7.1 composed runtime: both comparison-rejection paths carry the original class and pair facts across the real transport; every rebase refusal carries only the channel facts elsewhere', async t => {
    const seen = records(t);
    // New client <-> new connector: the client's hello opts in (minor-1 range; the connector still advertises 1.0).
    const {open} = await runtimeFixture(t, undefined, {...allCapabilitiesHello(), protocols: [{major: 1, minMinor: 0, maxMinor: refusalDiagnosticMinor}]});
    const {ihgRefusalSuffix} = await import('../../hotel-harness/src/providers/ihg/connector-search.js');
    const {ihgErrorDisplay} = await import('../../hotel-harness/src/providers/ihg/errors.js');
    const failure = (work: Promise<unknown>) => work.then(() => assert.fail('expected a refusal'), (error: any) => error);
    const config = `window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'en_US'}};`;
    // Every rebase refusal also carries the value-free channel facts (origin/path/route/fragment/key names).
    const moved = (routeBefore: string) => ({originSame: true, pathSame: false, routeBefore, routeAfter: 'none', fragmentBefore: false, fragmentAfter: false, keysAdded: [], keysRemoved: [], keysAddedCount: 0, keysRemovedCount: 0});
    const addition = {refusalClass: 'path', addedUnregisteredOnly: false, registeredSame: false, channel: moved('ihg.search')};
    // Refresh (rebase-inequivalent): the page moves off its route and Chrome reports it.
    const refreshed = await open('ihg', 'ihg.search', results);
    refreshed.rewrite(resultsMoved, true);
    const first = await failure(refreshed.call('sdk.read', {operation: 'ihg.configuration', salt}));
    assert.equal(first.code, 'document-changed');
    assert.deepEqual(first.diagnostic, addition);
    assert.equal(seen.at(-1)!.branch, 'rebase-inequivalent');
    // Post-capture (capture-rebase): the page moves during the read while Chrome lags.
    const captured = await open('ihg', 'ihg.search', results);
    captured.win().eval(config);
    let fetches = 0;
    captured.win().fetch = (async () => { fetches++; captured.rewrite(resultsMoved, false); return new Response('[]', {headers: {'content-type': 'application/json'}}); }) as never;
    const second = await failure(captured.call('fetch.read', {endpoint: 'ihg.destinations', input: {destination: 'Tampa', chainCode: '6c'}, salt}));
    assert.equal(fetches, 1);
    assert.equal(second.code, 'document-changed');
    assert.deepEqual(second.diagnostic, addition);
    assert.equal(seen.at(-1)!.branch, 'capture-rebase');
    for (const [error, suffix] of [[first, '-class-path-added-only-no-registered-not-established'], [second, '-class-path-added-only-no-registered-not-established']]) {
        const step = 'ihg-catalog-destination-request-code-document-changed' + ihgRefusalSuffix(error);
        assert.equal(step, 'ihg-catalog-destination-request-code-document-changed' + suffix);
        assert.deepEqual(ihgErrorDisplay(step), ['Stage: catalog-destination-request', 'Step: ' + step]);
    }
    // The same pair on a non-read method, and another provider's rejected pair, carry none.
    const probed = await open('ihg', 'ihg.search', results);
    probed.rewrite(resultsMoved, true);
    const third = await failure(probed.call('document.probe', {facts: ['document.ready']}));
    assert.equal(third.code, 'document-changed'); assert.deepEqual(third.diagnostic, {channel: moved('ihg.search')});
    const hilton = await open('hilton', 'hilton.rooms', rooms);
    hilton.rewrite(roomsMoved, true);
    const fourth = await failure(hilton.call('fetch.read', {endpoint: 'hilton.catalog', input: catalog, salt}));
    assert.equal(fourth.code, 'document-changed'); assert.deepEqual(fourth.diagnostic, {channel: moved('hilton.rooms')});
    assert.equal(seen.at(-1)!.refusalClass, 'path', 'the worker-local class is unchanged');
    for (const error of [first, second, third, fourth]) assert.doesNotMatch(JSON.stringify({...error, message: error.message}), /https?:|Tampa|qSrt|sBR|private-api-key/);
    valueFree(seen);
});

test('2.7.1 composed runtime: a client that did not opt in receives the code-only refusal, unchanged', async t => {
    const {open} = await runtimeFixture(t);
    const page = await open('ihg', 'ihg.search', results);
    page.rewrite(resultsMoved, true);
    const error = await page.call('sdk.read', {operation: 'ihg.configuration', salt}).then(() => assert.fail('expected a refusal'), (e: any) => e);
    assert.equal(error.code, 'document-changed', 'the original code, not a transport failure');
    assert.equal(error.diagnostic, undefined);
});

/** One fixed scenario of refusals and successes; returns the codes and Chrome's injection counts. */
async function scenario(t: TestContext) {
    const {chrome, open} = await runtimeFixture(t);
    const codes: string[] = [];
    const ihg = await open('ihg', 'ihg.search', results);
    ihg.rewrite(resultsMoved, false);
    codes.push(await ihg.code(ihg.call('sdk.read', {operation: 'ihg.configuration', salt})));
    ihg.rewrite(resultsMoved, true);
    codes.push(await ihg.code(ihg.call('sdk.read', {operation: 'ihg.configuration', salt})));
    const hilton = await open('hilton', 'hilton.rooms', rooms);
    hilton.rewrite(roomsMoved, false);
    codes.push(await hilton.code(hilton.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})));
    codes.push(await hilton.code(hilton.call('fetch.read', {endpoint: 'hilton.availability', input: availability, salt})));
    return {codes, scripts: chrome.scripts.length, executed: chrome.executed.length, tabs: chrome.tabs.size};
}

test('B2-P recorder: on, off or failing, it adds no Chrome read or injection and never changes a result', async t => {
    const restore = () => setRefusalSink(record => console.info('hotel-connector-refusal ' + JSON.stringify(record)));
    t.after(restore);
    setRefusalSink(null);
    const off = await scenario(t);
    const seen: RefusalRecord[] = [];
    setRefusalSink(record => { seen.push(record); });
    const on = await scenario(t);
    setRefusalSink(() => { throw new Error('sink failure https://www.ihg.com/'); });
    const failing = await scenario(t);
    assert.deepEqual(off.codes, ['unauthorized-origin', 'document-changed', 'unauthorized-origin', 'unauthorized-endpoint']);
    assert.deepEqual(on, off); assert.deepEqual(failing, off);
    assert.equal(seen.length, 4);
    valueFree(seen);
});

test('B2-P recorder: a document handed out at interactive under a loading tab is marked so', async t => {
    const seen = records(t);
    const {open} = await runtimeFixture(t, url => url.startsWith('https://www.ihg.com/'));
    const page = await open('ihg', 'ihg.search', results);
    assert.equal(page.ready, 'interactive');
    page.rewrite(resultsMoved, false);
    assert.equal(await page.code(page.call('sdk.read', {operation: 'ihg.configuration', salt})), 'unauthorized-origin');
    assert.deepEqual(pick(seen.at(-1), 'branch', 'reply', 'handleReadyInteractive'), {branch: 'capture-reply', reply: 'unauthorized-origin', handleReadyInteractive: true});
    valueFree(seen);
});

test('B2-P recorder: malicious diagnostic inputs cannot escape the closed fields, the caps or the recorder', () => {
    const seen: RefusalRecord[] = [];
    setRefusalSink(record => { seen.push(record); });
    try {
        const canary = 'https://www.ihg.com/private-canary?qDest=secret';
        const recorder = new RefusalRecorder();
        const hostile = (detail: Record<string, unknown>) => refuse('unauthorized-origin', detail as never);
        // Strings, objects, getters that throw, unregistered IDs and huge numbers in every field.
        recorder.documentReady(canary, 'yes' as never);
        recorder.record('op', {provider: canary, method: canary, source: canary, document: canary, tabUrlRebased: canary as never, visiblePending: 1 as never, captureIndex: 1e12},
            hostile({branch: 'capture-reply', reply: canary, refusalClass: canary, selectionPresent: canary, slotUses: -5, slotAgeMs: canary, extra: canary, href: canary}), canary);
        recorder.record('op', {provider: 'ihg', method: 'sdk.read', source: 'ihg.configuration', captureIndex: 5.5}, hostile({branch: 'slot-route', slotUses: Number.MAX_SAFE_INTEGER, slotAgeMs: 1e9, refusalClass: 'added-key'}), 'unauthorized-endpoint');
        const thrower = refuse('timeout', {branch: 'capture-reply'});
        const trap = new Proxy({}, {get() { throw new Error(canary); }, ownKeys() { throw new Error(canary); }});
        recorder.record('op', trap as never, thrower, 'timeout');
        recorder.record('op', {}, Object.assign(new Error(canary), {code: 'timeout'}), 'timeout'); // untagged: not recorded
        recorder.record('op', {}, hostile({branch: canary}), 'timeout'); // unknown branch: not recorded
        recorder.record('op', {}, null, 'timeout');
        assert.equal(seen.length, 2);
        assert.deepEqual(seen[0], {provider: 'none', method: 'none', source: 'none', branch: 'capture-reply', code: 'internal-error', reply: 'absent', refusalClass: 'none', sequence: 0, handleReadyInteractive: false, captureIndex: 999});
        assert.deepEqual(seen[1], {provider: 'ihg', method: 'sdk.read', source: 'ihg.configuration', branch: 'slot-route', code: 'unauthorized-endpoint', reply: 'absent', refusalClass: 'added-key', sequence: 1, slotUses: 999, slotAge: '>=240s'});
        assert.doesNotMatch(JSON.stringify(seen), /canary|https?:|secret/);
        // Per-operation cap, released at operation end; bounded number of operations.
        const ok = () => refuse('timeout', {branch: 'capture-reply'});
        for (let i = 0; i < 40; i++) recorder.record('capped', {}, ok(), 'timeout');
        assert.equal(seen.filter(r => r.branch === 'capture-reply' && r.code === 'timeout').length, RefusalRecorder.perOperation);
        recorder.release('capped'); recorder.record('capped', {}, ok(), 'timeout');
        assert.equal(seen.at(-1)!.sequence, 0);
        for (let i = 0; i < 300; i++) recorder.record('many-' + i, {}, ok(), 'timeout');
        assert.ok(seen.length <= 2 + RefusalRecorder.perOperation + 1 + RefusalRecorder.operations);
        // A sink that throws is contained.
        setRefusalSink(() => { throw new Error(canary); });
        assert.doesNotThrow(() => recorder.record('other', {}, ok(), 'timeout'));
        for (const r of seen) {
            assert.ok((errorCodes as readonly string[]).includes(r.code as string));
            assert.ok(r.method === 'none' || Object.hasOwn(methods, r.method as string));
            assert.ok(r.refusalClass === 'none' || (urlRefusalClasses as readonly string[]).includes(r.refusalClass as string));
            assert.ok(!('slotAge' in r) || (slotAgeBuckets as readonly string[]).includes(r.slotAge as string));
        }
    } finally { setRefusalSink(record => console.info('hotel-connector-refusal ' + JSON.stringify(record))); }
});

test('2.10.1 attachment-timing records: closed fields, absent phases omitted, bounded durations, per-operation cap, hostile values and sink failure never change execution', async t => {
    const seen: RefusalRecord[] = [];
    const restore = () => setAttachmentSink(record => console.info('hotel-connector-attachment ' + JSON.stringify(record)));
    t.after(restore);
    setAttachmentSink(record => { seen.push(record); });
    const recorder = new RefusalRecorder(), canary = 'https://www.ihg.com/private?token=abc';
    recorder.attachment('op', {provider: 'ihg', method: 'tab.state'}, {lifecycle: {ms: 12.6, outcome: 'completed'}, identity: {ms: 2500, outcome: 'timeout'}});
    assert.deepEqual(seen[0], {kind: 'attachment-timing', provider: 'ihg', method: 'tab.state', sequence: 0, lifecycleMs: 13, lifecycle: 'completed', identityMs: 2500, identity: 'timeout'});
    // Hostile values: unregistered provider/method, URLs, unknown phases/outcomes, negative/huge/non-finite durations.
    recorder.attachment('op', {provider: canary, method: canary}, {lifecycle: {ms: -5, outcome: 'completed'}, readiness: {ms: 1e12, outcome: 'cancelled'},
        identity: {ms: Number.NaN, outcome: 'timeout'}, initialization: {ms: 3, outcome: canary}, [canary]: {ms: 1, outcome: 'completed'}} as never);
    assert.deepEqual(seen[1], {kind: 'attachment-timing', provider: 'none', method: 'none', sequence: 1, lifecycleMs: 0, lifecycle: 'completed', readinessMs: 3600000, readiness: 'cancelled'});
    assert.doesNotMatch(JSON.stringify(seen), /token|https?:/);
    for (const record of seen) for (const key of Object.keys(record)) assert.ok(['kind', 'provider', 'method', 'sequence', ...attachmentPhases.flatMap(p => [p, p + 'Ms'])].includes(key), key);
    for (const record of seen) for (const phase of attachmentPhases) if (phase in record) assert.ok((attachmentOutcomes as readonly string[]).includes(record[phase] as string));
    // No phase at all: nothing recorded (and no count consumed).
    recorder.attachment('op', {provider: 'ihg', method: 'tab.state'}, {});
    assert.equal(seen.length, 2);
    // A fixed per-operation cap and a bounded operation count: the cap drops diagnostics only.
    for (let i = 0; i < 100; i++) recorder.attachment('op', {provider: 'ihg', method: 'tab.wait'}, {lifecycle: {ms: 1, outcome: 'completed'}});
    assert.equal(seen.length, RefusalRecorder.attachmentsPerOperation);
    for (let i = 0; i < RefusalRecorder.operations + 10; i++) recorder.attachment('op-' + i, {provider: 'hilton', method: 'tab.state'}, {lifecycle: {ms: 1, outcome: 'completed'}});
    assert.ok(seen.length <= RefusalRecorder.attachmentsPerOperation + RefusalRecorder.operations);
    recorder.release('op');
    const before = seen.length;
    recorder.attachment('op', {provider: 'ihg', method: 'tab.state'}, {lifecycle: {ms: 1, outcome: 'completed'}});
    assert.equal(seen.length, before + 1, 'a released operation\'s count and slot are forgotten');
    recorder.attachment('op-extra', {provider: 'ihg', method: 'tab.state'}, {lifecycle: {ms: 1, outcome: 'completed'}});
    assert.equal(seen.length, before + 1, 'the operation bound still holds');
    // Sink failure and a malformed phases argument never throw.
    setAttachmentSink(() => { throw new Error(canary); });
    assert.doesNotThrow(() => new RefusalRecorder().attachment('x', {provider: 'ihg', method: 'tab.state'}, {lifecycle: {ms: 1, outcome: 'completed'}}));
    assert.doesNotThrow(() => new RefusalRecorder().attachment('x', null as never, null as never));
    setAttachmentSink(null);
    assert.doesNotThrow(() => new RefusalRecorder().attachment('x', {provider: 'ihg', method: 'tab.state'}, {lifecycle: {ms: 1, outcome: 'completed'}}));
    // The timer measures without altering the work's value or error, and closes still-open nested phases.
    const timer = new AttachmentTimer();
    assert.equal(await timer.measure('lifecycle', async () => 7), 7);
    const failure = Object.assign(new Error('x'), {code: 'cancelled'});
    await assert.rejects(timer.measure('readiness', async () => { throw failure; }), error => error === failure);
    void timer.measure('identity', () => new Promise(() => {}));
    timer.close('timeout');
    assert.deepEqual(Object.fromEntries(Object.entries(timer.phases).map(([k, v]) => [k, v!.outcome])), {lifecycle: 'completed', readiness: 'cancelled', identity: 'timeout'});
    for (const value of Object.values(timer.phases)) assert.ok(Number.isSafeInteger(value!.ms) && value!.ms >= 0);
    restore();
});
