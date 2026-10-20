// 2.7.1 (option A): the original IHG results-read refusal carries the worker's own closed,
// value-free evidence (class and two pair facts) from its failed equivalence check, composed:
// the real HotelPrimitives over JSDOM (refusal), the real ConnectorSessions and a JSON frame
// checked by the host's strict reply validation (wire), the real HotelConnectorClient
// (client receipt), then the harness suffix and the closed IHG display. Synthetic names x, y
// are not claimed live parameters. No browser, network, credential or device state is touched.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {primitiveFixture, salt} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {memoryStore} from '../../browser-extension/test/fixtures/hotel-connector-transport.js';
import {methods, replyMatchesCommand, replySchema, type Command, type Reply} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorSessions, type PrimitiveExecutor} from '../../browser-extension/src/hotel/connector/transport/session.js';
import {ConnectorScheduler} from '../../browser-extension/src/hotel/connector/transport/scheduler.js';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {setRefusalSink, type RefusalRecord} from '../../browser-extension/src/hotel/connector/primitives/refusal-diagnostics.js';
import {HotelConnectorClient} from '../src/connector/client.js';
import {ihgRefusalSuffix} from '../src/providers/ihg/connector-search.js';
import {ihgErrorDisplay} from '../src/providers/ihg/errors.js';
import {resultsHref} from './fixtures/ihg-connector.js';

const results = resultsHref();
const reversed = (href: string) => href.split('?')[0] + '?' + href.split('?')[1]!.split('&').reverse().join('&');
const set = (href: string, key: string, value: string) => { const u = new URL(href); u.searchParams.set(key, value); return u.href; };
const config = `window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'en_US'}};`;
const json = (body: unknown) => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});
const destinations = {destination: 'Miami', chainCode: '6c', 'ihg-language': 'en_US'};
const redirect = {path: 'hotelsearchresults', destination: 'Miami', localeCode: 'en', regionCode: 'us', brandCode: '6c', checkInDate: '23', checkInMonthYear: '102026', checkOutDate: '25', checkOutMonthYear: '102026', numberOfAdults: '2', numberOfChildren: '0', numberOfRooms: '1', rateCode: '6CBARC', qRtP: '6CBARC', corporateNumber: '', _pmid: '', radius: '30', brands: '', sortOrder: 'BRAND'};

/** One pinned IHG results page at `before`, reached only through session, wire frame and client. */
async function composed(t: TestContext, before: string) {
    const f = primitiveFixture({href: before, provider: 'ihg', html: '<main><h1>Results</h1></main>', extended: true});
    t.after(f.close);
    f.win.eval(config);
    // The worker-local B2-P records name the refusal site each case reached.
    const records: RefusalRecord[] = [];
    setRefusalSink(record => { records.push(record); });
    t.after(() => setRefusalSink(record => console.info('hotel-connector-refusal ' + JSON.stringify(record))));
    const branch = () => String(records.at(-1)?.branch ?? 'untagged');
    const executor: PrimitiveExecutor = {capabilities: [...f.primitive.capabilities, methods['tab.create'].capability],
        async execute(command, context) {
            if (command.method !== 'tab.create') return f.primitive.execute(command, context);
            // The tab layer is not under test: the fixture's one tab, pinned like the composed attach.
            context.bindHandle({handle: f.tab, connected: true, quarantined: false});
            return {tab: f.tab, document: await f.primitive.documentForTab(f.tab, context), route: 'ihg.search', ready: 'complete', owned: true};
        }, settle: (owner, deadline) => f.primitive.settle(owner, deadline)};
    const sessions = new ConnectorSessions(await ConnectorScheduler.create(memoryStore(), 0), executor);
    // A peer whose hello opted in to the diagnostic (contract.ts acceptsRefusalDiagnostic), as LocalHotelOperation's does.
    const peer = {id: randomHex(), clientId: f.context.owner.clientId, lane: 'ordinary' as const, refusalDiagnostic: true};
    f.setEpoch(sessions.epoch);
    // The host's receipt: a serialized frame, then strict reply validation (transport/host.ts).
    const frames: string[] = [];
    const host = {ready: async () => ({epoch: sessions.epoch}), close: async () => {},
        async request(command: Command): Promise<Reply> {
            const frame = JSON.stringify(await sessions.dispatch(peer, JSON.parse(JSON.stringify(command)))); frames.push(frame);
            const value = JSON.parse(frame);
            if (!replySchema.check(value) || !replyMatchesCommand(value, command)) throw new ConnectorError('invalid-result');
            return value as Reply;
        }};
    const client = new (HotelConnectorClient as unknown as new (host: unknown, hello: unknown) => HotelConnectorClient)(host, {clientId: peer.clientId});
    const reference = {owner: {...f.context.owner}, deadline: f.context.deadline};
    await client.call(reference, 'operation.open', {provider: 'ihg', purpose: 'search'});
    const created = await client.call(reference, 'tab.create', {route: 'ihg.search', href: results, intentId: randomHex()});
    const document = created.document!;
    const refused = (work: Promise<unknown>) => work.then(() => assert.fail('expected a refusal'), (error: unknown) => { assert.ok(error instanceof ConnectorError); return error; });
    return {f, frames, document, branch,
        configuration: () => refused(client.call(reference, 'sdk.read', {document, operation: 'ihg.configuration', salt})),
        configured: () => client.call(reference, 'sdk.read', {document, operation: 'ihg.configuration', salt}),
        destinations: () => refused(client.call(reference, 'fetch.read', {document, endpoint: 'ihg.destinations', input: destinations, salt})),
        redirect: () => refused(client.call(reference, 'fetch.read', {document, endpoint: 'ihg.redirect', input: redirect as never, salt})),
        probe: () => refused(client.call(reference, 'document.probe', {document, facts: ['document.ready']})),
        /** The page rewrites its own URL and Chrome reports it (the refresh path). */
        rewrite: (next: string) => f.win.history.replaceState(null, '', next),
        /** Chrome keeps reporting `url` while the page moves on (the post-capture path). */
        freeze: (url = f.win.location.href) => { f.api.tabs.get = (async () => ({id: 5, url})) as never; },
    };
}
/** The step and display the harness builds from the client's error, at the live refusal's site. */
function displayed(error: ConnectorError, step: string) {
    const full = step + ihgRefusalSuffix(error);
    assert.deepEqual(ihgErrorDisplay(full), ['Stage: ' + step.slice(4).split(/-(?:at|code)-/)[0], 'Step: ' + full], full);
    assert.doesNotMatch(full, /https?:|Miami|qDest|qSrt|=|\d{4}/);
    return full;
}
const evidence = (cls: string, added: string, registered: string) => '-class-' + cls + '-added-only-' + added + '-registered-' + registered;
const opaque = results + '&x=a&x=b', pm = results + '&setPMCookies=true', missing = results.replace('&qChld=0', ''), moved = results.replace('/hotel-search?', '/hotel-search-other?');
const rows: [string, string, string, string, string, string][] = [
    // label, before, after, class, added-only, registered. Each leaves the route's path or the generic bounds.
    ['another path', results, moved, 'path', 'no', 'not-established'],
    ['malformed', results, results + '&y=%FF', 'malformed', 'no', 'not-established'],
    ['oversized', results, results + '&y=' + 'a'.repeat(8192), 'malformed', 'no', 'not-established'],
];

// An in-place rewrite that stays on the registered route keeps the binding and the read continues;
// the harness verifies the stay from its own observation (changed or missing stay keys included).
const accepted: [string, string, string][] = [
    ['addition-only', results, results + '&y=1'], ['new opaque name with duplicate values', results, results + '&y=1&y=2'],
    ['unchanged pre-existing opaque duplicates', opaque, opaque + '&y=1'], ['addition with singleton setPMCookies=true', results, results + '&y=1&setPMCookies=true'],
    ['the same stay key missing in both', missing, missing + '&y=1'],
    ['added plus changed', results, set(results, 'qAdlt', '1') + '&y=1'], ['added plus removed', opaque, opaque.replace('&x=a&x=b', '') + '&y=1'],
    ['a value added to a present key', opaque, opaque + '&x=c'], ['reordered opaque duplicates', opaque, opaque.replace('x=a&x=b', 'x=b&x=a')],
    ['duplicated opaque key added to a present key', opaque, opaque + '&x=a'], ['removal of setPMCookies=true alone', pm, results],
    ['removal of setPMCookies=true plus an opaque addition', pm, results + '&y=1'], ['missing required stay key after', results, missing + '&y=1'],
    // Query keys/values and fragments do not matter for continuity (path + generic bounds only).
    ['duplicated registered key', results, results + '&qRms=1'], ['invalid presentation with unchanged stay', results, results + '&y=1&setPMCookies=false'], ['a fragment', results, results + '#top'],
];
test('composed: an IHG results page that rewrites its query in place on the registered route keeps its binding and the read continues', async t => {
    for (const [label, before, after] of accepted) {
        await t.test(label, async t => {
            const page = await composed(t, before);
            page.rewrite(after);
            const reply = await page.configured();
            assert.ok(reply && typeof reply === 'object', label);
            assert.doesNotMatch(page.frames.at(-1)!, /"error"/, label);
        });
    }
});

test('2.7.1 composed refresh path (rebase-inequivalent): every reviewed case crosses refusal, wire, client and display with its own class and facts', async t => {
    for (const [label, before, after, cls, added, registered] of rows) {
        await t.test(label, async t => {
            const page = await composed(t, before);
            page.rewrite(after);
            const error = await page.configuration();
            assert.equal(error.code, 'document-changed', label);
            assert.equal(page.branch(), 'rebase-inequivalent', label);
            const step = displayed(error, 'ihg-property-projection-at-sdk-read-code-document-changed');
            assert.equal(step, 'ihg-property-projection-at-sdk-read-code-document-changed' + evidence(cls, added, registered), label);
            // The frame itself carries only the code and the closed fields.
            const frame = JSON.parse(page.frames.at(-1)!);
            assert.deepEqual(Object.keys(frame.error).sort(), ['code', 'diagnostic']);
            assert.ok(Object.keys(frame.error.diagnostic).every(key => ['refusalClass', 'addedUnregisteredOnly', 'registeredSame', 'channel'].includes(key)));
            assert.equal(frame.error.diagnostic.channel.routeBefore, 'ihg.search', label);
            // Channel facts may name query keys (never values).
            assert.doesNotMatch(page.frames.at(-1)!, /https?:|Miami|qDest|%FF|aaaa|private-api-key/);
        });
    }
});

test('2.7.1 composed post-capture path (capture-rebase): the rejected pair is the pinned href and the page href after the read', async t => {
    for (const [label, after, cls, added, registered] of [['another path', moved, 'path', 'no', 'not-established']] as const) {
        await t.test(label, async t => {
            const before = label.startsWith('removal') ? pm : results;
            const page = await composed(t, before);
            page.freeze(before);
            let fetches = 0;
            page.f.win.fetch = (async () => { fetches++; page.rewrite(after); return json([{clarifiedLocation: 'Miami, Florida, United States'}]); }) as never;
            const error = await page.destinations();
            assert.equal(fetches, 1, 'one fetch, never retried');
            assert.equal(page.branch(), 'capture-rebase', label);
            assert.equal(displayed(error, 'ihg-catalog-destination-request-code-document-changed'), 'ihg-catalog-destination-request-code-document-changed' + evidence(cls, added, registered));
        });
    }
});

test('2.7.1 composed: refusals that are not the failed comparison of an actual pair manufacture no class or fact', async t => {
    // A page-side refusal (branch page-reply) carries only the closed name of the page check that fired.
    const none = (error: ConnectorError, step: string, site: string, branch: string, diagnostic?: object) => {
        assert.equal(site, branch, 'the intended refusal site');
        assert.deepEqual(error.diagnostic, diagnostic);
        assert.equal(displayed(error, step), step, 'the existing step stays unchanged');
    };
    await t.test('missing capture href (capture-rebase, no comparison)', async t => {
        const page = await composed(t, results);
        page.f.win.fetch = (async () => json([])) as never;
        const original = page.f.api.scripting.executeScript;
        page.f.api.scripting.executeScript = (async (script: any) => { const values: any = await original(script); if (script.world === 'MAIN' && values[0]?.result?.capture) values[0].result.capture.href = ''; return values; }) as never;
        const error = await page.destinations();
        assert.equal(error.code, 'document-changed');
        none(error, 'ihg-catalog-destination-request-code-document-changed', page.branch(), 'capture-rebase');
    });
    await t.test('a moved href Chrome does not report for a non-continuity read (capture-rebase, tab mismatch)', async t => {
        const page = await composed(t, results);
        page.freeze(results);
        page.f.win.fetch = (async () => { page.rewrite(results + '&y=1'); return json({redirectURL: results}); }) as never;
        const error = await page.redirect();
        assert.equal(error.code, 'document-changed');
        none(error, 'ihg-catalog-destination-request-code-document-changed', page.branch(), 'capture-rebase');
    });
    await t.test('page rebase failure after an equivalent rewrite', async t => {
        const page = await composed(t, results);
        page.rewrite(reversed(results) + '&setPMCookies=true');
        const original = page.f.api.scripting.executeScript;
        page.f.api.scripting.executeScript = (async (script: any) => script.args?.[0]?.operation === 'rebase' ? [{documentId: 'chrome-document-one', result: {ok: false, code: 'document-changed'}}] : original(script)) as never;
        const error = await page.configuration();
        assert.equal(error.code, 'document-changed');
        none(error, 'ihg-property-projection-at-sdk-read-code-document-changed', page.branch(), 'page-reply', {pageCheck: 'href-guard'});
    });
    await t.test('the same rejected pair on a method that is not a registered results read', async t => {
        const page = await composed(t, results);
        page.rewrite(moved);
        const error = await page.probe();
        assert.equal(error.code, 'document-changed');
        // The worker still records its local class; only the value-free channel facts cross the wire for this method.
        assert.equal(page.branch(), 'rebase-inequivalent');
        assert.deepEqual(error.diagnostic, {channel: {originSame: true, pathSame: false, routeBefore: 'ihg.search', routeAfter: 'none', fragmentBefore: false, fragmentAfter: false, keysAdded: [], keysRemoved: [], keysAddedCount: 0, keysRemovedCount: 0}});
        assert.equal(displayed(error, 'ihg-property-projection-at-document-probe-code-document-changed'), 'ihg-property-projection-at-document-probe-code-document-changed', 'no class suffix');
    });
});

test('2.7.1: the suffix comes only from the original error and keeps absence distinct from a computed false', () => {
    const step = 'ihg-catalog-destination-request-code-document-changed';
    const cases: [unknown, string][] = [
        [new ConnectorError('document-changed', {refusalClass: 'added-key', addedUnregisteredOnly: true, registeredSame: true}), evidence('added-key', 'yes', 'same')],
        [new ConnectorError('document-changed', {refusalClass: 'removed-key', addedUnregisteredOnly: false, registeredSame: true}), evidence('removed-key', 'no', 'same')],
        [new ConnectorError('document-changed', {refusalClass: 'changed-value', addedUnregisteredOnly: false, registeredSame: false}), evidence('changed-value', 'no', 'not-established')],
        // Absent facts are unknown, never no/not-established.
        [new ConnectorError('document-changed', {refusalClass: 'added-key'}), evidence('added-key', 'unknown', 'unknown')],
        [new ConnectorError('document-changed', {refusalClass: 'added-key', registeredSame: false}), evidence('added-key', 'unknown', 'not-established')],
        // No original class: the step is unchanged.
        [new ConnectorError('document-changed', {registeredSame: true}), ''], [new ConnectorError('document-changed'), ''],
        [new ConnectorError('unauthorized-origin', {refusalClass: 'added-key'}), ''], [Object.assign(new Error('x'), {code: 'document-changed', diagnostic: {refusalClass: 'added-key'}}), ''], [undefined, ''],
    ];
    for (const [error, suffix] of cases) {
        assert.equal(ihgRefusalSuffix(error), suffix);
        if (suffix) assert.deepEqual(ihgErrorDisplay(step + suffix), ['Stage: catalog-destination-request', 'Step: ' + step + suffix]);
    }
});
