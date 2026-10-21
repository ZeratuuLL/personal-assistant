// 2.10.1c (contract 4c): guarded observation of an unregistered provider page and the
// current-route tab state, through the real fixture CLI host -> worker sessions -> composed
// executor -> synthetic Chrome. Only the fixed generic pin and exact-document readiness
// probes may run on an unregistered page under the explicit opt-in (the location fact); without
// it the any-page channel binds a route-null document and reports the URL.
// Rule 11: temporary roots only.
import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';
import {allCapabilitiesHello, chromeMock, connectionRoot, type ChromeMockOptions} from './fixtures/hotel-connector-runtime.js';
import {setAttachmentSink, type RefusalRecord} from '../src/hotel/connector/primitives/refusal-diagnostics.js';
import * as c from '../src/hotel/connector/contract.js';
import {unregisteredPath} from '../src/hotel/connector/url-policy.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {ConnectorRuntime} from '../src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';

const build = 'c'.repeat(64);
const canary = 'CANARY-SECRET-7d41';
const ihgHome = 'https://www.ihg.com/hotels/us/en/reservation';
const ihgLanding = 'https://www.ihg.com/rewardsclub/us/en/account-mgmt/home';
const marriottLogin = 'https://www.marriott.com/sign-in.mi';
const marriottLanding = 'https://www.marriott.com/loyalty/myAccount/default.mi';
const marriottSearch = 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami';
const pages = (url: string) => /^https:\/\/www\.(ihg|marriott)\.com\//.test(url)
    ? `<main><h1>Account</h1><p>${canary}</p><form><label for="u">Email</label><input id="u" value="${canary}"><input type="password"></form></main>` : undefined;
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const generic = (script: {func: unknown}) => script.func === bundledPrimitiveInjections.probes.pin || script.func === bundledPrimitiveInjections.probes.ready;
const disposition = {document: null, route: null, owned: true, pageDisposition: 'unregistered'};

type Provider = 'ihg' | 'marriott';
const start: Record<Provider, {route: 'ihg.home' | 'marriott.login'; href: string; landing: string}> = {
    ihg: {route: 'ihg.home', href: ihgHome, landing: ihgLanding},
    marriott: {route: 'marriott.login', href: marriottLogin, landing: marriottLanding},
};

async function observed(t: TestContext, provider: Provider, options: {heldLoading?(url: string): boolean; scriptDelay?: ChromeMockOptions['scriptDelay']; syncCommit?: boolean} = {}) {
    const root = await connectionRoot(build);
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages, heldLoading: options.heldLoading, scriptDelay: options.scriptDelay, syncCommit: options.syncCommit});
    Object.assign(chrome.local, root.storage);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    const clients: HotelConnectorClient[] = [];
    t.after(async () => {
        for (const client of clients) await client.close();
        (await runtime.compose().catch(() => undefined))?.transport.stop();
        chrome.dispose(); root.cleanup();
    });
    assert.equal(await runtime.wake(), true);
    const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs: 8000});
    clients.push(client);
    const reference = await client.open({provider, purpose: 'authentication', admissionMs: 5000});
    const created = await client.call(reference, 'tab.create', {route: start[provider].route, href: start[provider].href, intentId: randomHex()});
    const registered = await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'});
    assert.equal(registered.route, start[provider].route); assert.ok(registered.document, 'the registered start page is pinned');
    const id = [...chrome.tabs.values()].find(tab => tab.url === start[provider].href)!.id!;
    /** A site-directed navigation of the owned tab that commits (its new document exists). */
    const land = async (url: string) => {
        await chrome.api.tabs.update(id, {url});
        // A page this fixture does not serve (a foreign origin) commits without a document.
        while (!(chrome.documents.get(id)?.dom.window.location.href === new URL(url).href || pages(url) === undefined && chrome.tabs.get(id)!.status === 'complete')) await settle(5);
    };
    const state = (params: {observeUnregistered?: true} = {observeUnregistered: true}, timeoutMs?: number) => client.call(reference, 'tab.state', {tab: created.tab, ...params}, timeoutMs ? {timeoutMs} : {});
    const wait = (ready: 'interactive' | 'complete', params: {observeUnregistered?: true} = {observeUnregistered: true}, timeoutMs?: number) =>
        client.call(reference, 'tab.wait', {tab: created.tab, ready, pollMs: 100, ...params}, timeoutMs ? {timeoutMs} : {});
    return {chrome, client, reference, tab: created.tab, signIn: registered.document!, id, land, state, wait};
}

test('HOME is isolated', () => { assert.ok(isolatedHome); });

for (const provider of ['ihg', 'marriott'] as const) {
    test(`${provider}: a complete landing on an unregistered provider path is positively observed with only the generic probes`, async t => {
        const f = await observed(t, provider);
        const records: RefusalRecord[] = [];
        setAttachmentSink(record => { records.push(record); }); t.after(() => setAttachmentSink(record => console.info('hotel-connector-attachment ' + JSON.stringify(record))));
        const landing = start[provider].landing + '?session=' + canary;
        await f.land(landing);
        // Without the opt-in (any-page channel): the full URL and a route-null document; no disposition key.
        const legacy = await f.state({});
        assert.deepEqual({...legacy, tab: undefined, document: undefined}, {tab: undefined, document: undefined, route: null, href: landing, ready: 'complete', owned: true});
        assert.equal(legacy.document?.kind, 'document');
        assert.equal(Object.hasOwn(legacy, 'pageDisposition'), false);
        const before = f.chrome.scripts.length;
        const seen = await f.state();
        assert.deepEqual({...seen, tab: undefined, href: undefined}, {tab: undefined, href: undefined, ...disposition, ready: 'complete'});
        assert.equal(seen.href, landing, 'the opted-in observation also reports the URL');
        assert.deepEqual(seen.tab, f.tab);
        const waited = await f.wait('complete');
        assert.deepEqual({...waited, tab: undefined, href: undefined}, {tab: undefined, href: undefined, ...disposition, ready: 'complete'}, 'a complete wait on the opt-in reports the same fact');
        const interactive = await f.wait('interactive');
        assert.equal(interactive.pageDisposition, 'unregistered');
        // Zero provider kernel, DOM walk, SDK, fetch, action or credential work on the landing.
        const after = f.chrome.scripts.slice(before);
        assert.ok(after.length > 0 && after.every(generic), 'only the fixed generic pin/readiness probes ran');
        assert.ok(after.every(script => script.world === 'ISOLATED'));
        for (const script of after.filter(script => script.func === bundledPrimitiveInjections.probes.ready)) assert.equal(script.documentIds?.length, 1, 'readiness targets the exact pinned document');
        // Secret canaries: page content never leaves the worker; the URL only as the reported href.
        for (const value of [legacy, seen, waited, interactive, records].map(v => Array.isArray(v) ? v : {...v, href: undefined})) { const text = JSON.stringify(value); assert.ok(!text.includes(canary) && !text.includes('account-mgmt') && !text.includes('myAccount'), text); }
        assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
    });

    test(`${provider}: an interactive-never-complete unregistered landing ends an interactive wait at the first qualifying observation`, async t => {
        const f = await observed(t, provider, {heldLoading: url => url === start[provider].landing});
        const before = f.chrome.scripts.length;
        const started = Date.now();
        const pending = f.wait('interactive', undefined, 20000);
        await f.land(start[provider].landing);
        const waited = await pending;
        assert.deepEqual({...waited, tab: undefined, href: undefined}, {tab: undefined, href: undefined, ...disposition, ready: 'interactive'});
        assert.ok(Date.now() - started < 3000, 'no wait for Chrome complete or the cap');
        assert.equal(f.chrome.tabs.get(f.id)!.status, 'loading', 'Chrome still reports loading');
        assert.ok(f.chrome.scripts.slice(before).every(generic));
        assert.equal((await f.state()).pageDisposition, 'unregistered');
        // Without the opt-in the any-page channel ends the interactive wait with a route-null
        // document; a complete wait (even opted in) still waits for Chrome complete.
        const channel = await f.wait('interactive', {}, 2000);
        assert.deepEqual([channel.ready, channel.route, channel.document?.kind, channel.href, channel.pageDisposition], ['interactive', null, 'document', start[provider].landing, undefined]);
        await assert.rejects(f.wait('complete', undefined, 500), {code: 'timeout'});
        f.chrome.finishLoading(f.id);
        assert.equal((await f.wait('complete')).ready, 'complete');
        assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
    });
}

test('hidden navigation: the outgoing complete DOM and the last-complete document never qualify; visible pending and loading replacements wait for fresh identity', async t => {
    const f = await observed(t, 'ihg', {heldLoading: url => url === ihgLanding});
    await f.land(ihgLanding);
    assert.equal((await f.state()).ready, 'interactive');
    f.chrome.finishLoading(f.id);
    assert.deepEqual([(await f.state()).ready, (await f.state()).pageDisposition], ['complete', 'unregistered'], 'observed complete: its identity is remembered privately');
    // A hidden pending navigation to a foreign destination: Chrome loads, the old URL stays visible.
    f.chrome.navigatePending(f.id, 'https://foreign.example/next');
    const shown = await f.chrome.api.tabs.get(f.id);
    assert.deepEqual([shown.status, shown.url, shown.pendingUrl], ['loading', ihgLanding, undefined]);
    const outgoing = await f.state();
    assert.deepEqual([outgoing.ready, outgoing.pageDisposition], ['loading', undefined], 'an outgoing complete DOM under a loading tab');
    // Even reporting interactive, the document last observed complete is not a new commit.
    f.chrome.setReady(f.id, 'interactive');
    assert.equal((await f.state()).pageDisposition, undefined, 'last-complete identity');
    await assert.rejects(f.wait('interactive', undefined, 500), {code: 'timeout'});
    // Visible pending navigation (a provider destination) is never a commit.
    f.chrome.navigatePending(f.id, ihgHome);
    assert.equal((await f.chrome.api.tabs.get(f.id)).pendingUrl, ihgHome);
    assert.equal((await f.state()).pageDisposition, undefined, 'visible pending');
    f.chrome.commit(f.id);
    while (f.chrome.documents.get(f.id)?.dom.window.location.href !== ihgHome) await settle(5);
    assert.equal((await f.wait('complete')).route, 'ihg.home');
    // Same-URL replacement while loading: refused until the NEW document is itself interactive.
    await f.land(ihgLanding);
    f.chrome.replaceDocument(f.id);
    assert.equal((await f.state()).pageDisposition, undefined, 'the replacement is still loading');
    f.chrome.setReady(f.id, 'interactive');
    assert.equal((await f.state()).pageDisposition, 'unregistered', 'a fresh identity qualifies');
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});

test('the hidden-pending case before any complete observation: an outgoing complete DOM never qualifies', async t => {
    const f = await observed(t, 'marriott', {heldLoading: url => url === marriottLanding});
    await f.land(marriottLanding);
    f.chrome.setReady(f.id, 'complete');
    f.chrome.navigatePending(f.id, 'https://foreign.example/next');
    const state = await f.state();
    assert.deepEqual([state.ready, state.document, state.route, state.pageDisposition], ['loading', null, null, undefined]);
    await assert.rejects(f.wait('interactive', undefined, 500), {code: 'timeout'});
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});

test('foreign or hidden commits and another operation\'s handle are ownership refusals, never a disposition', async t => {
    const f = await observed(t, 'ihg');
    await f.land('https://www.hilton.com/en/search/');
    await assert.rejects(f.state(), {code: 'ownership-mismatch'}, 'a visible foreign provider origin');
    const g = await observed(t, 'marriott');
    await g.land('https://foreign.example/next');
    await assert.rejects(g.state(), {code: 'ownership-mismatch'}, 'a hidden committed URL');
    const h = await observed(t, 'marriott');
    await assert.rejects(h.client.call(h.reference, 'tab.state', {tab: (await observed(t, 'ihg')).tab, observeUnregistered: true}), {code: 'ownership-mismatch'});
});

test('missing, late or refused pin/readiness is inconclusive: no disposition, no overlap, no late acceptance', async t => {
    let hold: 'pin' | 'ready' | 'reject' | undefined;
    let open!: () => void; let gate = new Promise<void>(resolve => { open = resolve; });
    const f = await observed(t, 'marriott', {scriptDelay: script => {
        if (hold === 'pin' && script.func === bundledPrimitiveInjections.probes.pin && script.frameIds) return gate;
        if (hold === 'ready' && script.func === bundledPrimitiveInjections.probes.ready) return gate;
        if (hold === 'reject' && script.func === bundledPrimitiveInjections.probes.ready) return Promise.reject(new Error('Frame with ID 0 was removed.'));
    }});
    await f.land(marriottLanding);
    for (const kind of ['pin', 'ready'] as const) {
        hold = kind;
        const slow = await f.state(undefined, 800);
        assert.deepEqual([slow.ready, slow.pageDisposition], ['complete', undefined], kind);
        const count = f.chrome.scripts.length;
        assert.equal((await f.state(undefined, 600)).pageDisposition, undefined, 'the unsettled probe is not overlapped');
        assert.equal(f.chrome.scripts.length, count);
        hold = undefined; open(); await settle(80);
        gate = new Promise<void>(resolve => { open = resolve; });
        assert.equal((await f.state()).pageDisposition, 'unregistered', 'the next observation proves it normally');
    }
    hold = 'reject';
    assert.equal((await f.state()).pageDisposition, undefined, 'a Chrome refusal of the readiness probe');
    hold = undefined;
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});

test('registered paths with a rejected query or fragment, and over-bounded URLs, cannot use the unregistered branch', async t => {
    const f = await observed(t, 'marriott');
    const manyQuery = marriottLanding + '?' + Array.from({length: 129}, (_, i) => 'k' + i + '=1').join('&');
    for (const url of ['https://www.marriott.com/default.mi#unsupported', 'https://www.marriott.com/sign-in.mi?extra=1', manyQuery]) {
        await f.land(url);
        const state = await f.state();
        assert.deepEqual([state.route, state.document, state.pageDisposition], [null, null, undefined], url.slice(0, 80));
    }
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});

test('unregisteredPath: exact origin, bounds, encoding, userinfo and query-count; registered paths stay refusals', () => {
    assert.equal(unregisteredPath(marriottLanding, 'marriott'), true);
    assert.equal(unregisteredPath(ihgLanding, 'ihg'), true);
    assert.equal(unregisteredPath(ihgLanding + '?a=1#x', 'ihg'), true);
    for (const [href, provider] of [
        [marriottLanding, 'ihg'], [ihgLanding, 'marriott'], ['http://www.marriott.com/loyalty/x.mi', 'marriott'], ['https://www.marriott.com:444/loyalty/x.mi', 'marriott'],
        ['https://user:pw@www.marriott.com/loyalty/x.mi', 'marriott'], ['https://www.marriott.com/loyalty/%E0%A4%A.mi', 'marriott'], ['https://www.marriott.com/a b', 'marriott'],
        ['https://www.marriott.com/' + 'a'.repeat(8200), 'marriott'], [marriottLanding + '?' + Array.from({length: 129}, (_, i) => 'k' + i).join('&'), 'marriott'],
        ['https://www.marriott.com/default.mi#unsupported', 'marriott'], ['https://www.marriott.com/sign-in.mi?extra=1', 'marriott'], ['https://www.marriott.com/sign%2Din.mi', 'marriott'],
        ['https://www.marriott.com/', 'marriott'], ['https://www.ihg.com/', 'ihg'], [ihgHome + '?x=1', 'ihg'], ['https://www.hilton.com/en/locations/usa/florida/miami/', 'hilton'], ['', 'ihg'], ['not a url', 'ihg'],
    ] as const) assert.equal(unregisteredPath(href, provider), false, href.slice(0, 80));
});

test('old-document refusal: a pinned Marriott sign-in document departing to the account landing is refused document-changed; a pending navigation is no disposition', async t => {
    const f = await observed(t, 'marriott');
    // While the departure is still pending (visible), the old read is refused and no location fact exists.
    f.chrome.navigatePending(f.id, marriottLanding);
    await assert.rejects(f.client.call(f.reference, 'document.probe', {document: f.signIn, facts: ['document.ready']}), {code: 'document-changed'});
    assert.equal((await f.state()).pageDisposition, undefined, 'a pending navigation is not a departure');
    f.chrome.commit(f.id);
    while (f.chrome.documents.get(f.id)?.dom.window.location.href !== marriottLanding) await settle(5);
    await assert.rejects(f.client.call(f.reference, 'document.probe', {document: f.signIn, facts: ['document.ready']}), {code: 'document-changed'}, 'the connector\'s exact-document/current-URL checks refuse the old document');
    const seen = await f.state();
    assert.deepEqual({...seen, tab: undefined, href: undefined}, {tab: undefined, href: undefined, ...disposition, ready: 'complete'}, 'the explicit observation supplies the unsupported-route fact');
    await assert.rejects(f.client.call(f.reference, 'document.probe', {document: f.signIn, facts: ['document.ready']}), {code: 'document-changed'}, 'the observation never revives the old document');
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});

test('current route: another registered route of the provider is reported with its attached document; human presentation keeps its intent-route guard', async t => {
    const f = await observed(t, 'marriott');
    await f.land(marriottSearch);
    const state = await f.state({});
    assert.equal(state.route, 'marriott.search'); assert.equal(state.document?.kind, 'document');
    const waited = await f.wait('complete', {});
    assert.equal(waited.route, 'marriott.search'); assert.equal(waited.document?.id, state.document!.id);
    const opted = await f.state();
    assert.deepEqual([opted.route, opted.pageDisposition, opted.document?.id], ['marriott.search', undefined, state.document!.id], 'a registered route is never an unregistered disposition');
    await assert.rejects(f.client.call(f.reference, 'human.wait', {tab: f.tab, purpose: 'sign-in', durationMs: 2000}), {code: 'unauthorized-action'}, 'not presented off its intent route');
    assert.deepEqual(f.chrome.focused, [], 'no window was focused');
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});

test('current route: tab.navigate reports the registered route the site actually landed on; a pending/staging URL is still null', async t => {
    const f = await observed(t, 'marriott', {syncCommit: true});
    const update = f.chrome.api.tabs.update;
    // The site redirects the sign-in navigation to its registered home page.
    f.chrome.api.tabs.update = (async (id: number, value: {url?: string; active?: true}) => update(id, value.url === marriottLogin ? {...value, url: 'https://www.marriott.com/'} : value)) as typeof update;
    const navigated = await f.client.call(f.reference, 'tab.navigate', {tab: f.tab, route: 'marriott.login', href: marriottLogin, actionId: randomHex()});
    assert.equal(navigated.route, 'marriott.home'); assert.equal(navigated.document?.kind, 'document');
    assert.equal(Object.hasOwn(navigated, 'pageDisposition'), false);
    f.chrome.api.tabs.update = update;
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
    const g = await observed(t, 'ihg');
    const created = await g.client.call(g.reference, 'tab.create', {route: 'ihg.home', href: ihgHome, intentId: randomHex()});
    assert.deepEqual([created.route, created.ready, created.document], [null, 'loading', null], 'hidden staging/pending URL');
    assert.deepEqual(await g.client.finish(g.reference), {closed: true, cleanup: 'complete'});
});

test('wire: opt-in only on tab.state/tab.wait, capability-gated, strict new and old result validation', async () => {
    const owner = {clientId: 'a'.repeat(32), operationId: 'b'.repeat(32), epoch: 'c'.repeat(32)};
    const tab = {kind: 'tab' as const, id: 'd'.repeat(32)}, document = {kind: 'document' as const, id: 'e'.repeat(32)};
    const command = (method: 'tab.state' | 'tab.wait' | 'tab.create', params: unknown): c.Command => ({protocol: 1, requestId: 'f'.repeat(32), owner, method, deadline: 1000000, params});
    const context = (capabilities: readonly string[]): c.ValidationContext => ({capabilities, provider: 'marriott', now: 10000, operationDeadline: 1000000, owner, lane: 'ordinary', lease: 'site-sequence'});
    assert.equal(c.tabUnregisteredObservation.capability, 'hotels.tab-unregistered-observation.v1');
    assert.ok(c.connectorCapabilities.includes(c.tabUnregisteredObservation.capability));
    assert.ok(allCapabilitiesHello().requiredCapabilities.includes(c.tabUnregisteredObservation.capability));
    const without = c.connectorCapabilities.filter(v => v !== c.tabUnregisteredObservation.capability);
    for (const [method, params] of [['tab.state', {tab, observeUnregistered: true}], ['tab.wait', {tab, ready: 'interactive', observeUnregistered: true}]] as const) {
        assert.equal(c.validateCommand(command(method, params), context(c.connectorCapabilities)).ok, true, method);
        assert.deepEqual(c.validateCommand(command(method, params), context(without)), {ok: false, code: 'update-required'}, method);
        assert.equal(c.validateCommand(command(method, {...params, observeUnregistered: false}), context(c.connectorCapabilities)).ok, false, 'literal true only');
    }
    assert.equal(c.inputSchemas['tab.create'].check({route: 'marriott.login', href: marriottLogin, intentId: 'a'.repeat(32), observeUnregistered: true}), false);
    assert.equal(c.inputSchemas['tab.navigate'].check({tab, route: 'marriott.login', href: marriottLogin, actionId: 'a'.repeat(32), observeUnregistered: true}), false);
    const fact = {tab, document: null, route: null, ready: 'complete', owned: true, pageDisposition: 'unregistered'};
    for (const method of ['tab.state', 'tab.wait'] as const) {
        assert.equal(c.outputSchemas[method].check(fact), true);
        assert.equal(c.outputSchemas[method].check({...fact, ready: 'interactive'}), true);
        for (const contradiction of [{document}, {route: 'marriott.login'}, {ready: 'loading'}, {ready: 'unavailable'}, {pageDisposition: 'registered'}, {pageDisposition: null}, {owned: false}])
            assert.equal(c.outputSchemas[method].check({...fact, ...contradiction}), false, JSON.stringify(contradiction));
    }
    for (const method of ['tab.create', 'tab.navigate', 'tab.adopt'] as const) assert.equal(c.outputSchemas[method].check(fact), false, method);
    const reply = (method: 'tab.state' | 'tab.wait', result: unknown) => ({protocol: 1, requestId: 'f'.repeat(32), owner, method, ok: true, result});
    assert.equal(c.replyMatchesCommand(reply('tab.state', fact), command('tab.state', {tab, observeUnregistered: true})), true);
    assert.equal(c.replyMatchesCommand(reply('tab.state', fact), command('tab.state', {tab})), false, 'a fact on an unrequested result');
    assert.equal(c.replyMatchesCommand(reply('tab.wait', {...fact, ready: 'interactive'}), command('tab.wait', {tab, ready: 'complete', observeUnregistered: true})), false, 'a complete wait stays complete');
    assert.equal(c.replyMatchesCommand(reply('tab.wait', {...fact, ready: 'interactive'}), command('tab.wait', {tab, ready: 'interactive', observeUnregistered: true})), true);
    const legacy = {tab, document: null, route: null, ready: 'complete', owned: true};
    assert.equal(c.replyMatchesCommand(reply('tab.state', legacy), command('tab.state', {tab})), true);
    // A pre-2.10.1c strict reader (the frozen 4068c26 contract) accepts the unchanged legacy
    // shapes and rejects both new fields, so only an opted-in, negotiated peer meets them.
    const {frozenBaseContract} = await import('./fixtures/frozen-contract.js');
    const base = await frozenBaseContract();
    assert.equal(base.outputSchemas['tab.state'].check(legacy), true);
    assert.equal(base.outputSchemas['tab.state'].check(fact), false);
    assert.equal(base.inputSchemas['tab.state'].check({tab, observeUnregistered: true}), false);
    assert.equal(base.connectorCapabilities.includes(c.tabUnregisteredObservation.capability), false);
});

// Review of 097479b, finding 1: the lifecycle sample read after the probes is the one that
// decides. A navigation that starts while the final ownership read is in flight is seen.
test('publication: a navigation starting during the final ownership read is never published as an unregistered disposition', async t => {
    for (const change of ['visible-pending', 'hidden-foreign-pending', 'committed-registered'] as const) {
        const f = await observed(t, 'marriott');
        await f.land(marriottLanding);
        assert.equal((await f.state()).pageDisposition, 'unregistered', change + ': the baseline observation');
        // Arm at the re-pin; the next tabs.get is the lifecycle ownership read, after which the site navigates.
        let pins = 0, armed = false;
        const execute = f.chrome.api.scripting.executeScript, get = f.chrome.api.tabs.get;
        f.chrome.api.scripting.executeScript = (async (script: Parameters<typeof execute>[0]) => {
            if (script.func === bundledPrimitiveInjections.probes.pin && script.target.frameIds && ++pins === 2) armed = true;
            return execute(script);
        }) as typeof execute;
        f.chrome.api.tabs.get = (async (id: number) => {
            const result = await get(id);
            if (armed) {
                armed = false;
                if (change === 'visible-pending') f.chrome.navigatePending(f.id, marriottLogin);
                if (change === 'hidden-foreign-pending') f.chrome.navigatePending(f.id, 'https://foreign.example/next');
                if (change === 'committed-registered') { f.chrome.navigatePending(f.id, marriottLogin); f.chrome.commit(f.id); }
            }
            return result;
        }) as typeof get;
        const state = await f.state();
        assert.equal(pins, 2, change + ': the boundary was reached');
        assert.equal(state.pageDisposition, undefined, change);
        f.chrome.api.scripting.executeScript = execute; f.chrome.api.tabs.get = get;
    }
});

// Review of 097479b, finding 2: a same-URL replacement during the observation cannot inherit
// the departed document's interactive readiness.
test('publication: a same-URL replacement after the readiness probe ran is refused by document continuity', async t => {
    const f = await observed(t, 'marriott', {heldLoading: url => url === marriottLanding});
    await f.land(marriottLanding);
    let replace = true;
    const execute = f.chrome.api.scripting.executeScript;
    f.chrome.api.scripting.executeScript = (async (script: Parameters<typeof execute>[0]) => {
        const result = await execute(script);
        // The old document answered interactive; it is replaced (new identity, DOM loading) before the reply.
        if (replace && script.func === bundledPrimitiveInjections.probes.ready) { replace = false; f.chrome.replaceDocument(f.id); }
        return result;
    }) as typeof execute;
    const state = await f.state();
    assert.equal(replace, false, 'the replacement happened after the readiness probe ran');
    assert.deepEqual([state.ready, state.pageDisposition], ['loading', undefined]);
    f.chrome.api.scripting.executeScript = execute;
    assert.equal((await f.state()).pageDisposition, undefined, 'the replacement itself is still loading');
    f.chrome.setReady(f.id, 'interactive');
    assert.equal((await f.state()).pageDisposition, 'unregistered', 'its own interactive proof qualifies');
    assert.deepEqual(await f.client.finish(f.reference), {closed: true, cleanup: 'complete'});
});
