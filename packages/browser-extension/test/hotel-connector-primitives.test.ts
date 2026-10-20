import test from 'node:test';
import {runInContext} from 'node:vm';
import assert from 'node:assert/strict';
import {primitiveFixture, searchURL, searchForm, catalogHTML, salt, actionId, nodeFrom} from './fixtures/hotel-primitives.js';
import {bounds, replyMatchesCommand} from '../src/hotel/connector/contract.js';
import {readDocuments} from '../src/hotel/connector/graphql-registry.js';
import {ihgOfferInput} from './fixtures/hotel-connector-wire.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';
import {opaqueHandle} from '../src/hotel/connector/primitives/common.js';

const rejectsCode = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (e: any) => e.code === code && e.message === code);
const extract = (document: any, extra: Record<string, any> = {}) => ({document, authority: 'marriott.catalog' as const, selectors: ['.property-card'], fields: ['text', 'node'] as ('text' | 'node')[], ...extra});

test('G2 public contexts and mandatory exclusions apply before selectors and snapshots', async t => {
    const f = primitiveFixture(); t.after(f.close); const document = await f.pin();
    const normal = await f.execute('document.extract', extract(document));
    assert.equal(normal.rows[0].text, 'Public Miami HotelUSD 125');
    for (const injected of ['<script>token = "private-marker"</script>', '<span hidden>private-marker</span>', '<span class="account-profile">private-marker</span>', '<svg><text>private-marker</text></svg>', '<input type="password" value="private-marker">', '<span>person@example.com</span>', '<span>account number: 987654321</span>']) {
        f.win.document.querySelector('.property-card')!.innerHTML = '<h2>Public Miami Hotel</h2>' + injected;
        const value = await f.execute('document.snapshot', {document, authority: 'marriott.catalog', selectors: ['.property-card']});
        assert.equal(value.rows.length, 0, injected); assert.doesNotMatch(JSON.stringify(value), /private-marker|example.com|987654321/);
    }
    await rejectsCode(f.execute('document.extract', extract(document, {selectors: ['[value="private-marker"]']})), 'invalid-input');
    await rejectsCode(f.execute('document.extract', extract(document, {selectors: ['body:has(input)']})), 'invalid-input');
    assert.equal((await f.execute('document.extract', extract(document, {selectors: ['body', 'script', '*[name="password"]']}))).rows.length, 0);
});

test('G2 generic controls cannot gain credential, booking or foreign-form authority', async t => {
    const f = primitiveFixture({html: searchForm, href: 'https://www.marriott.com/'}); t.after(f.close); const document = await f.pin();
    const read = () => f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']});
    const node = nodeFrom(await read());
    f.win.document.body.insertAdjacentHTML('beforeend', '<input type="password" form="hotel-search" value="private-marker">');
    assert.equal((await read()).rows.length, 0);
    await rejectsCode(f.execute('public.fill', {document, node, authority: 'marriott.destination', value: 'Boston', guards: [], actionId: actionId()}), 'unauthorized-action');
    f.win.document.querySelector('input[type="password"]')!.remove();
    f.win.document.querySelector('form')!.action = 'https://evil.example/book';
    assert.equal((await f.execute('document.extract', {document, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows.length, 0);
    await rejectsCode(f.execute('public.click', {document, node, authority: 'marriott.catalog', guards: [], actionId: actionId()}), 'unauthorized-action');
});

test('G5 opaque handles reject identical remounts, document changes and cross-operation access', async t => {
    const f = primitiveFixture({html: searchForm, href: 'https://www.marriott.com/'}); t.after(f.close); const document = await f.pin();
    const read = () => f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']});
    const first = nodeFrom(await read()); const el = f.win.document.querySelector('#destination')!; el.replaceWith(el.cloneNode(true));
    await rejectsCode(f.execute('public.fill', {document, node: first, authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []}), 'node-replaced');
    const second = nodeFrom(await read()); assert.notEqual(first.id, second.id);
    const el2 = f.win.document.querySelector('#destination')!; el2.replaceWith(el2.cloneNode(true));
    await rejectsCode(read(), 'node-replaced'); // One pre-write reacquisition only.
    const foreign = {...f.context, owner: {...f.context.owner, operationId: '9'.repeat(32)}};
    await rejectsCode(f.primitive.execute({...f.command('document.probe', {document, facts: ['document.same']}), owner: foreign.owner}, foreign), 'ownership-mismatch');
    f.replaceDocument(); await rejectsCode(f.execute('document.probe', {document, facts: ['document.same']}), 'document-changed');
});

test('G5 native setter plus input is atomic, action IDs are single-use, and focus remount fails closed', async t => {
    const f = primitiveFixture({html: searchForm, href: 'https://www.marriott.com/'}); t.after(f.close); const document = await f.pin();
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    let inputs = 0, changes = 0; const el = f.win.document.querySelector('#destination')!;
    el.addEventListener('input', () => inputs++); el.addEventListener('change', () => changes++);
    const params = {document, node, authority: 'marriott.destination' as const, actionId: actionId(), value: 'Boston', guards: []};
    await Promise.all([f.execute('public.fill', params), f.execute('public.fill', params)]);
    assert.equal(inputs, 1); assert.equal(changes, 0); assert.equal((el as HTMLInputElement).value, 'Boston');
    await rejectsCode(f.execute('public.fill', {...params, value: 'Seattle'}), 'effect-unknown');
    const g = primitiveFixture({html: searchForm, href: 'https://www.marriott.com/'}); t.after(g.close); const gd = await g.pin();
    const gn = nodeFrom(await g.execute('document.extract', {document: gd, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    g.win.document.querySelector('#destination')!.addEventListener('focus', e => { const target = e.target as Element; target.replaceWith(target.cloneNode(true)); });
    await rejectsCode(g.execute('public.fill', {document: gd, node: gn, authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []}), 'effect-unknown');
    assert.equal((g.win.document.querySelector('#destination') as HTMLInputElement).value, 'Miami');
});

test('G2 untouched native query echoes are independently observable and writes invalidate them', async t => {
    const f = primitiveFixture(); t.after(f.close); const document = await f.pin();
    const echo = () => f.execute('document.extract', {document, authority: 'marriott.query-echo', selectors: ['input'], fields: ['echo']});
    assert.equal((await echo()).rows.filter((r: any) => r.echo.id === 'marriott.destination').length, 1);
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    await f.execute('public.fill', {document, node, authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []});
    assert.equal((await echo()).rows.filter((r: any) => r.echo.id === 'marriott.destination').length, 0);
    assert.equal((await echo()).rows.filter((r: any) => r.echo.id === 'marriott.dates').length, 1);
});

test('G8 traversal below, at and above limits is explicit; 24000 requires negotiated capability', async t => {
    const f = primitiveFixture({html: '<main></main>'}); t.after(f.close); const document = await f.pin();
    const walker = f.win.document.createTreeWalker(f.win.document, 0xffffffff); let count = 0; while (walker.nextNode()) count++;
    for (const delta of [-1, 0, 1]) {
        const result = await f.execute('document.probe', {document, facts: ['document.ready'], maxNodes: count + delta});
        assert.equal(result.complete, delta >= 0); assert.equal(result.limit, delta < 0 ? 'nodes' : null); assert.ok(result.visitedNodes <= count + delta);
    }
    await rejectsCode(f.execute('document.probe', {document, facts: ['document.ready'], maxNodes: 12001}), 'update-required');
    const g = primitiveFixture({extended: true}); t.after(g.close); const gd = await g.pin();
    assert.equal((await g.execute('document.probe', {document: gd, facts: ['document.ready'], maxNodes: 24000})).complete, true);
    await rejectsCode(g.execute('document.probe', {document: gd, facts: ['document.ready'], maxNodes: 24001}), 'invalid-input');
});

test('G8 row and UTF-8 export bounds include evidence and never silently truncate', async t => {
    const f = primitiveFixture({html: catalogHTML + '<div class="property-card"><h2>第二酒店</h2><span>USD 100</span></div>'}); t.after(f.close); const document = await f.pin();
    const rows = await f.execute('document.extract', extract(document, {maxRows: 1})); assert.equal(rows.complete, false); assert.equal(rows.limit, 'rows');
    const full = await f.execute('document.extract', extract(document, {fields: ['text']}));
    const size = Buffer.byteLength(JSON.stringify(full));
    const reduced = await f.execute('document.extract', extract(document, {fields: ['text'], maxBytes: size - 1}));
    assert.equal(reduced.complete, false); assert.equal(reduced.limit, 'bytes'); assert.ok(Buffer.byteLength(JSON.stringify(reduced)) <= size - 1);
    await rejectsCode(f.execute('document.extract', extract(document, {maxBytes: 1})), 'oversized');
    await rejectsCode(f.execute('document.extract', extract(document, {maxBytes: bounds.domExportBytes + 1})), 'invalid-input');
});

test('G8 stable waits require consecutive observations and bounded scrolling uses one viewport', async t => {
    // Logical clock: Date (executor and page realms) and setTimeout are mocked, and time advances only when the executor schedules a pollMs pause,
    // by exactly that pause. The 200ms deadline still decides the result, so poll counts never depend on machine load.
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()});
    const schedule = setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback: (...args: any[]) => void, ms?: number, ...args: any[]) => {
        const timer = schedule(callback, ms, ...args);
        if (ms === 100) queueMicrotask(() => t.mock.timers.tick(100));
        return timer;
    });
    const f = primitiveFixture(); t.after(f.close); t.mock.method(f.win.Date, 'now', () => Date.now()); const document = await f.pin(); const start = Date.now();
    const wait = await f.execute('document.wait', {document, authority: 'marriott.catalog', selectors: ['.property-card'], state: 'visible', pollMs: 100}, 1500);
    assert.equal(wait.matched, true); assert.ok(Date.now() - start >= 90);
    const absent = await f.execute('document.wait', {document, authority: 'marriott.catalog', selectors: ['.missing'], state: 'present', pollMs: 100}, 200);
    assert.deepEqual(absent, {matched: false, complete: false, limit: 'time'});
    const node = nodeFrom(await f.execute('document.extract', extract(document)));
    await f.execute('document.scroll', {document, node, authority: 'marriott.catalog', actionId: actionId(), guards: [], block: 'end'});
    assert.equal(f.scrolls.length, 1); assert.ok(Math.abs((f.scrolls[0] as any).top) <= f.win.innerHeight);
});

test('G2 atomic Marriott private proofs keep identity and structural facts from the same capture without re-fetch', async t => {
    const f = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(f.close); const document = await f.pin(); let calls = 0;
    f.win.fetch = async (_url, init) => { calls++; assert.equal(init?.redirect, 'error'); return new Response(JSON.stringify({authenticated: true, data: {consumerID: 'private-customer-one', AriesCommon: {memState: 'authenticated'}}, cacheData: {data: {consumerID: 'private-customer-one'}}}), {headers: {'content-type': 'application/json'}}); };
    const observed = await f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt});
    assert.equal(calls, 1); assert.equal(observed.identities[0].shape, 'valid'); assert.equal(observed.public.length, 0);
    assert.doesNotMatch(JSON.stringify(observed), /private-customer-one/);
    f.win.fetch = async () => { throw new Error('must never re-fetch private-customer-one'); };
    const injectionCount = f.injections; const proof = await f.execute('private.prove', {result: observed.result});
    assert.deepEqual(proof, observed); assert.equal(f.injections, injectionCount);
    const command = f.command('private.prove', {result: observed.result});
    assert.equal(replyMatchesCommand({protocol: 1, owner: f.context.owner, requestId: command.requestId, method: command.method, ok: true, result: proof}, command, f.captures.get(observed.result.id)), true);
});

test('G2 SDK invokes Gigya once, captures callback data atomically and reports receiver continuity', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: '<header><a class="login-signout">Sign Out</a></header>'}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.sdkCalls=0; window.gigya={accounts:{getAccountInfo(options){window.sdkCalls++; const value={UID:'private-uid',isRegistered:true,errorCode:0}; options.callback(value); value.UID='changed-after-callback'; window.gigya.accounts={getAccountInfo(){throw Error('do not call replacement')}};}}};`);
    const observed = await f.execute('sdk.read', {document, operation: 'ihg.account', salt});
    assert.equal((f.win as any).sdkCalls, 1); assert.equal(observed.identities[0].shape, 'valid');
    assert.ok(observed.facts.some((v: any) => v.id === 'sdk.receiver-same' && v.value === 'false'));
    assert.ok(observed.facts.some((v: any) => v.id === 'header.before' && v.value === 'sign-out'));
    assert.doesNotMatch(JSON.stringify(observed), /private-uid|changed-after/);
    assert.deepEqual(await f.execute('private.prove', {result: observed.result}), observed);
});

test('G2 Hilton nested SDK identity uses native promise and one-invocation before/after facts', async t => {
    const f = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', provider: 'hilton', html: ''}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.loginCalls=0; window.authClient={getIsLoggedIn(){window.loginCalls++;return true}, guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'123456789'}}})};`);
    const observed = await f.execute('sdk.read', {document, operation: 'hilton.session', salt});
    assert.equal((f.win as any).loginCalls, 2); assert.equal(observed.identities[0].shape, 'valid'); assert.doesNotMatch(JSON.stringify(observed), /123456789/);
    f.win.eval(`Object.defineProperty(window.authClient,'guestInfoPromise',{get(){throw Error('private-getter')}, configurable:true});`);
    const invalid = await f.execute('sdk.read', {document, operation: 'hilton.session', salt});
    assert.equal(invalid.identities[0].shape, 'absent'); assert.ok(invalid.facts.some((v: any) => v.id === 'sdk.promise-own-data' && v.value === 'false'));
});

test('G2 fetch refuses unauthorized input, redirects and alias/fragment concealed GraphQL fields', async t => {
    const f = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(f.close); const document = await f.pin(); let calls = 0;
    f.win.fetch = async () => { calls++; return Response.redirect('https://evil.example/account', 302); };
    await rejectsCode(f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {url: 'https://evil.example'}, salt}), 'invalid-input');
    await rejectsCode(f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt}), 'redirect-refused'); assert.equal(calls, 1);
    const g = primitiveFixture({href: 'https://www.hilton.com/en/search/?query=Miami', provider: 'hilton', html: ''}); t.after(g.close); const gd = await g.pin();
    for (const query of ['mutation guest { guest { guestId } }', 'query guest($guestId: BigInt!, $language: String!) { guest(guestId:$guestId,language:$language) { safe: password } }', 'query guest($guestId: BigInt!, $language: String!) { guest(guestId:$guestId,language:$language) { ...secret } } fragment secret on Guest { safe: credentials }', 'query guest { __schema { types { name } } }']) {
        await rejectsCode(g.execute('fetch.read', {document: gd, endpoint: 'hilton.guest', input: {language: 'en'}, query, salt}), 'graphql-rejected');
    }
    await rejectsCode(f.execute('sdk.read', {document, operation: 'ihg.account', salt}), 'unauthorized-origin');
});

test('G8 streamed fetch body immediately below, at and above cap cancels without exporting payload', async t => {
    const f = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(f.close); const document = await f.pin();
    for (const bytes of [63, 64, 65]) {
        let cancelled = false;
        const body = JSON.stringify({status: 'success', padding: ''}); const payload = body + ' '.repeat(bytes - body.length);
        f.win.fetch = async () => new Response(new ReadableStream({start(controller) { controller.enqueue(new TextEncoder().encode(payload.slice(0, 16))); controller.enqueue(new TextEncoder().encode(payload.slice(16))); }, cancel() { cancelled = true; }}), {headers: {'content-type': 'application/json'}});
        // Finite stream for the two permitted bodies; above cap must cancel before
        // requesting its terminating chunk.
        if (bytes <= 64) f.win.fetch = async () => new Response(payload, {headers: {'content-type': 'application/json'}});
        if (bytes > 64) { await rejectsCode(f.execute('fetch.read', {document, endpoint: 'marriott.identity', input: {}, salt, maxBodyBytes: 64}), 'oversized'); assert.equal(cancelled, true); }
        else assert.equal((await f.execute('fetch.read', {document, endpoint: 'marriott.identity', input: {}, salt, maxBodyBytes: 64})).complete, true);
    }
});

test('G2 IHG public total projection exposes totals the harness now judges; confidential-amount plans stay hidden', async () => {
    // Previously hidden: unavailable offers, unresolved plans, Reward Night plans and offers carrying rewardNights.
    const cases: [string, Record<string, unknown>, Record<string, unknown>, boolean][] = [
        ['plain', {}, {}, true], ['reward-plan', {isRewardNight: true}, {}, true], ['unavailable', {}, {availableStatus: 'UNAVAILABLE'}, true],
        ['unresolved', {code: 'OTHER'}, {}, true], ['reward-nights', {}, {rewardNights: {pointsOnly: {totalPoints: 1}}}, true], ['confidential', {areAmountsConfidential: true}, {}, false],
    ];
    for (const [name, plan, offer, exposed] of cases) {
        const raw = {hotels: [{ratePlanDefinitions: [{code: 'R', ...plan}], rateDetails: {offers: [{ratePlanCode: 'R', availableStatus: 'AVAILABLE', totalRate: {amountAfterTax: 120}, ...offer}]}}]};
        const result = await projectCapture({value: raw, facts: [], complete: true, limit: null, capturedAt: Date.now(), bytes: 200}, {source: 'ihg.offers', projection: endpoints['ihg.offers'].projection, identities: [], facts: []}, salt, opaqueHandle('private-result'));
        assert.equal(result.observation.public.some(cell => cell.path.includes('amountAfterTax')), exposed, name);
    }
});

test('IHG offers options and fieldset come from the registered allowlist; the fieldset moves to the query', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: '', extended: true}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'ihg',language:'en',country:'us',locale:'en_US'}};`);
    const sent: {url: URL; body: any}[] = [];
    f.win.fetch = async (url, init) => { sent.push({url: new URL(String(url)), body: JSON.parse(String(init?.body))}); return new Response('{}', {headers: {'content-type': 'application/json'}}); };
    const read = (input: unknown) => f.execute('fetch.read', {document, endpoint: 'ihg.offers', input, salt, maxBodyBytes: 2 * 1024 * 1024});
    const minimal = {...ihgOfferInput, options: {disabilityMode: 'ACCESSIBLE_AND_NON_ACCESSIBLE', includeTaxDetails: true, includePackageDetails: false}, fieldset: ['rateDetails.policies', 'rateDetails']};
    await read(minimal);
    assert.equal(sent[0]!.url.searchParams.get('fieldset'), 'rateDetails,rateDetails.policies');
    assert.equal(sent[0]!.url.pathname, '/availability/v3/hotels/offers'); assert.equal(sent[0]!.url.origin, 'https://apis.ihg.com');
    assert.deepEqual(sent[0]!.body.options, minimal.options); assert.equal(Object.hasOwn(sent[0]!.body, 'fieldset'), false);
    // Without a choice the registered default is unchanged; an empty choice sends no fieldset.
    await read(ihgOfferInput);
    assert.equal(sent[1]!.url.searchParams.get('fieldset'), 'rateDetails,rateDetails.policies,rateDetails.bonusRates,rateDetails.upsells,alternatePayments');
    await read({...ihgOfferInput, fieldset: []}); assert.equal(sent[2]!.url.searchParams.has('fieldset'), false);
    // Outside the allowlist: refused before any request.
    for (const input of [{...ihgOfferInput, fieldset: ['rateDetails', 'loyalty']}, {...ihgOfferInput, fieldset: 'rateDetails'}, {...ihgOfferInput, options: {...ihgOfferInput.options, includeTaxDetails: 'yes'}},
        {...ihgOfferInput, options: {...ihgOfferInput.options, includeMemberDetails: true}}, {...ihgOfferInput, options: {...ihgOfferInput.options, disabilityMode: 'ACCESSIBLE'}}]) await rejectsCode(read(input), 'invalid-input');
    assert.equal(sent.length, 3);
});

test('G8 IHG 4 MiB requires capability and retained private results count toward operation buffer', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: ''}); t.after(f.close); const document = await f.pin();
    await rejectsCode(f.execute('fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt, maxBodyBytes: bounds.ihgOffersMaxBytes}), 'update-required');
    const g = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(g.close); const gd = await g.pin();
    g.win.fetch = async () => new Response(JSON.stringify({authenticated: true, data: {consumerID: 'private-member'}, padding: 'x'.repeat(50000)}), {headers: {'content-type': 'application/json'}});
    // The retained private result (its observation) counts; a raw body no later command reads is not kept.
    await g.execute('fetch.read', {document: gd, endpoint: 'marriott.session', input: {}, salt}); assert.ok(g.bytes > 0 && g.bytes < 50000);
    g.context.retainPrivateBytes = () => { throw new (class extends Error {readonly code = 'buffer-exhausted';})('buffer-exhausted'); };
    await assert.rejects(g.execute('fetch.read', {document: gd, endpoint: 'marriott.session', input: {}, salt}));
});

test('G2 account metadata variants, pagination destinations and custom-element selector guards cannot expand authority', async t => {
    const f = primitiveFixture(); t.after(f.close); const document = await f.pin();
    for (const id of ['accountNumber', 'accountnumber', 'accountId', 'profileName', 'memberId', 'memberid', 'guestId', 'consumerID']) {
        f.win.document.querySelector('.property-card')!.innerHTML = `<h2>Public Hotel</h2><span id="${id}">123456789</span>`;
        const value = await f.execute('document.snapshot', {document, authority: 'marriott.catalog', selectors: ['.property-card']});
        assert.equal(value.rows.length, 0, id);
    }
    f.win.document.querySelector('.property-card')!.innerHTML = '<h2>Public Hotel</h2>';
    f.win.document.body.insertAdjacentHTML('beforeend', '<div class="shop-pagination"><span class="shop-pagination-item active t-label-s">1</span><a aria-label="NextPage" href="/account/delete">Next</a></div>');
    const readNext = () => f.execute('document.extract', {document, authority: 'marriott.pagination', selectors: ['[aria-label="NextPage"]'], fields: ['node']});
    assert.equal((await readNext()).rows.length, 0);
    f.win.document.querySelector('[aria-label="NextPage"]')!.setAttribute('href', searchURL + '&page=2');
    assert.equal((await readNext()).rows.length, 1);
    const g = primitiveFixture({html: '<hotel-search>' + searchForm + '</hotel-search>', href: 'https://www.marriott.com/'}); t.after(g.close); const gd = await g.pin();
    g.win.eval(`window.constructed=0; customElements.define('hotel-search',class extends HTMLElement {constructor(){super(); window.constructed++; if(window.constructed>1) document.querySelector('form').action='/account/delete';}});`);
    const gn = nodeFrom(await g.execute('document.extract', {document: gd, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']}));
    let clicks = 0; g.win.document.querySelector('button')!.addEventListener('click', event => { clicks++; event.preventDefault(); });
    await g.execute('public.click', {document: gd, node: gn, authority: 'marriott.find-hotels', actionId: actionId(), guards: [{kind: 'count-equals', selector: 'button', value: 1}]});
    assert.equal((g.win as any).constructed, 1); assert.equal(clicks, 1); assert.match(g.win.document.querySelector('form')!.action, /findHotels/);
    g.win.document.head.insertAdjacentHTML('afterbegin', '<base href="https://evil.example/"><base target="_blank">');
    assert.equal((await g.execute('document.extract', {document: gd, authority: 'marriott.find-hotels', selectors: ['button'], fields: ['node']})).rows.length, 0);
});

test('G5 named room read reacquisition requires captured unique name and never repeats its click', async t => {
    const href = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAAA&fromDate=2026-11-23&toDate=2026-11-25&numAdultsPerRoom=2&roomCount=1';
    const html = '<header class="search-header"><input type="text" role="textbox" readonly aria-label="Dates" value="2026-11-23 to 2026-11-25"><input type="text" role="textbox" readonly aria-label="Rooms &amp; Guests" value="1 Room, 2 Adults"></header><h1 id="hotel-heading" data-marsha="MIAAA">Public Hotel</h1><section class="room-card"><h2>King Room</h2><span class="price">USD 100 cash</span><button type="button" data-testid="rate-button" aria-expanded="false">View Rates</button></section>';
    const f = primitiveFixture({href, html}); t.after(f.close); const document = await f.pin();
    const root = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.room-rates', selectors: ['.room-card'], fields: ['text', 'node']}));
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.rate-expand', selectors: ['button'], fields: ['node']}));
    let clicks = 0; f.win.document.querySelector('button')!.addEventListener('click', () => {
        clicks++; const old = f.win.document.querySelector('.room-card')!; const fresh = old.cloneNode(true) as Element; fresh.querySelector('button')!.textContent = 'Hide Rates'; fresh.querySelector('button')!.setAttribute('aria-expanded', 'true'); fresh.querySelector('.price')!.textContent = 'USD 125 cash'; old.replaceWith(fresh);
    });
    const result = await f.execute('public.click', {document, node, authority: 'marriott.rate-expand', actionId: actionId(), guards: [{kind: 'text-equals', value: 'View Rates'}], observe: {root, authority: 'marriott.room-rates', selectors: ['.room-card'], waitMs: 1500}}, 4000);
    assert.equal(clicks, 1); assert.equal(result.observation.after.complete, true); assert.match(result.observation.after.rows[0].text, /USD 125/); assert.notEqual(result.observation.after.rows[0].node.id, root.id);
    f.win.document.querySelector('button')!.textContent = 'View Rates'; f.win.document.querySelector('button')!.setAttribute('aria-expanded', 'false');
    await rejectsCode(f.execute('document.extract', {document, authority: 'marriott.rate-expand', selectors: ['button'], fields: ['node']}), 'node-replaced');
});

test('G8 actual 12000 and negotiated 24000 node boundaries count non-element nodes', async t => {
    for (const maximum of [12000, 24000]) for (const delta of [-1, 0, 1]) {
        const f = primitiveFixture({html: '<main></main>', extended: maximum === 24000}); t.after(f.close); const document = await f.pin();
        const walker = f.win.document.createTreeWalker(f.win.document, 0xffffffff); let baseline = 0; while (walker.nextNode()) baseline++;
        const fragment = f.win.document.createDocumentFragment();
        for (let i = baseline; i < maximum + delta; i++) fragment.appendChild(f.win.document.createTextNode(' '));
        f.win.document.querySelector('main')!.appendChild(fragment);
        const value = await f.execute('document.probe', {document, facts: ['document.ready'], ...(maximum === 24000 ? {maxNodes: maximum} : {})}, 10000);
        assert.equal(value.visitedNodes, Math.min(maximum, maximum + delta)); assert.equal(value.complete, delta <= 0); assert.equal(value.limit, delta <= 0 ? null : 'nodes');
    }
});

test('G8 actual 512 KiB DOM export and exact caller byte boundaries include serialized evidence', async t => {
    const f = primitiveFixture({html: searchForm + '<div class="results-summary">80 hotels</div>' + Array.from({length: 80}, () => '<div class="property-card">' + 'Hotel '.repeat(1200) + '</div>').join('')}); t.after(f.close); const document = await f.pin();
    const small = await f.execute('document.extract', extract(document, {fields: ['text'], maxRows: 1}), 10000);
    assert.equal(small.limit, 'rows');
    const full = await f.execute('document.extract', extract(document, {fields: ['text']}), 10000);
    assert.equal(full.complete, false); assert.equal(full.limit, 'bytes'); assert.ok(Buffer.byteLength(JSON.stringify(full)) < bounds.domExportBytes);
    const g = primitiveFixture(); t.after(g.close); const gd = await g.pin();
    const value = await g.execute('document.extract', extract(gd, {fields: ['text']})); const bytes = Buffer.byteLength(JSON.stringify(value));
    for (const delta of [-1, 0, 1]) { const result = await g.execute('document.extract', extract(gd, {fields: ['text'], maxBytes: bytes + delta})); assert.equal(result.complete, delta >= 0); }
});

test('G8 SDK text-node traversal, refused bodies, deadlines and cancellation remain bounded', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: '<main></main>'}); t.after(f.close); const document = await f.pin();
    const main = f.win.document.querySelector('main')!;
    for (let i = 0; i < 12001; i++) main.appendChild(f.win.document.createTextNode(' '));
    await rejectsCode(f.execute('sdk.read', {document, operation: 'ihg.account', salt}), 'incomplete');
    const g = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(g.close); const gd = await g.pin(); let cancelled = false;
    g.win.fetch = async () => new Response(new ReadableStream({cancel() { cancelled = true; }}), {headers: {'content-type': 'text/html'}});
    await g.execute('fetch.read', {document: gd, endpoint: 'marriott.identity', input: {}, salt}); assert.equal(cancelled, true);
    let finish: (() => void) | undefined;
    g.win.fetch = () => new Promise(resolve => { finish = () => resolve(new Response('{}', {headers: {'content-type': 'application/json'}})); });
    const pending = g.execute('fetch.read', {document: gd, endpoint: 'marriott.identity', input: {}, salt});
    while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
    g.controller.abort(); await rejectsCode(pending, 'cancelled');
    assert.equal(await g.primitive.settle(g.context.owner, Date.now() + 30), false);
    finish(); await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(await g.primitive.settle(g.context.owner, Date.now() + 1000), true);
    assert.equal((g.win as any).__hotelConnectorDocumentsV1.size, 0);
});

test('G2 restricted network observations expose only registered facts and stop their wrappers', async t => {
    const f = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/login/', provider: 'hilton', html: '<form><input type="text" name="username" value="private-user"><input type="password" name="password" value="private-password"></form>'}); t.after(f.close); const document = await f.pin();
    f.win.fetch = async () => new Response(JSON.stringify({status: 'CONTINUE', data: {userInfo: {hhonorsNumber: '123456789'}}}), {headers: {'content-type': 'application/json'}});
    const original = f.win.fetch;
    const observed = await f.execute('network.observe', {document, endpoint: 'hilton.login-observer', durationMs: 2000});
    await f.win.fetch('https://evil.example/en/auth2/api/guest/login/anything/', {method: 'POST', body: 'private-password'});
    await f.win.fetch('https://www.hilton.com/en/auth2/api/guest/login/anything/', {method: 'GET'});
    await f.win.fetch('https://www.hilton.com/en/auth2/api/guest/login/anything/', {method: 'POST', body: 'private-password'});
    let result: any;
    for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 5)); result = await f.execute('network.read', {observer: observed.observer}); if (result.facts.some((v: any) => v.value === 'accepted')) break; }
    assert.ok(result.facts.some((v: any) => v.id === 'login.request-count' && v.value === 1)); assert.ok(result.facts.some((v: any) => v.value === 'accepted')); assert.doesNotMatch(JSON.stringify(result), /private-user|private-password|123456789/);
    f.win.document.dispatchEvent(new f.win.Event('akamai-challenge-noreload')); f.win.document.querySelector('input')!.setAttribute('aria-invalid', 'true');
    result = await f.execute('network.read', {observer: observed.observer}); assert.ok(result.facts.some((v: any) => v.id === 'login.akamai-replay' && v.value === 'true')); assert.ok(result.facts.some((v: any) => v.id === 'login.form-invalid' && v.value === 'true'));
    await f.execute('network.stop', {observer: observed.observer}); assert.equal(f.win.fetch, original);
    await rejectsCode(f.execute('network.read', {observer: observed.observer}), 'ownership-mismatch');
});

test('G2 fixed fetch metadata preserves omit, private source-to-sink and GraphQL alias digests', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: ''}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'ihg', language:'en', country:'us', locale:'en_US'}};`);
    let supplied: any;
    f.win.fetch = async (url, init) => { supplied = init; assert.match(String(url), /apis.ihg.com/); return new Response(JSON.stringify([{clarifiedLocation: 'Miami', latitude: 25, longitude: -80, searchContext: {cursor:'private-search-context'}}]), {headers: {'content-type': 'application/json'}}); };
    const destinations = await f.execute('fetch.read', {document, endpoint: 'ihg.destinations', input: {destination: 'Miami', chainCode: 'ihg'}, salt});
    assert.equal(supplied.credentials, 'omit'); assert.doesNotMatch(JSON.stringify(destinations), /private-search-context|private-api-key/);
    f.win.fetch = async (_url, init) => { supplied = JSON.parse(String(init?.body)); return new Response('{"data":{"getHotels":{"hotelInfo":[]}}}', {headers: {'content-type': 'application/json'}}); };
    await f.execute('fetch.read', {document, endpoint: 'ihg.catalog', input: {detailsInput: {rebrandStartDate: '2026-11-23', geoLocationDistance: {distanceType: 'STRAIGHT_LINE', distanceUnit: 'MI'}, size: 120, sortBy: 'DISTANCE'}}, privateInputs: [{pair: 'ihg.search-context', result: destinations.result, indices: [0]}], salt});
    assert.deepEqual(supplied.variables.detailsInput.destinationsSearchContext, {cursor:'private-search-context'});
    const g = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', provider: 'hilton', html: ''}); t.after(g.close); const gd = await g.pin();
    g.win.eval(`window.__ENV={APP_NAME:'dx_guests_app',DX_AUTH_APP_ID_OHW:'synthetic-app-id',APP_VER:'1',DX_GRAPHQL_CLIENT_URI:'https://www.hilton.com/graphql/customer'};`);
    g.win.document.cookie = 'webGuestMetadata=' + encodeURIComponent(JSON.stringify({guestId: '42', webGuestTokenType: 'user', userRealm: 'individual'}));
    g.win.fetch = async (_url, init) => { assert.equal(JSON.parse(String(init?.body)).variables.guestId, '42'); return new Response(JSON.stringify({data: {mine: {id: '42', loyalty: {number: '123456789'}}}}), {headers: {'content-type': 'application/json'}}); };
    const query = readDocuments['hilton.guest'].replace('guest(guestId:', 'mine: guest(guestId:').replace('{ guestId hhonors { hhonorsNumber } }', '{ id: guestId loyalty: hhonors { number: hhonorsNumber } }');
    const value = await g.execute('fetch.read', {document: gd, endpoint: 'hilton.guest', input: {language: 'en'}, salt, query});
    assert.ok(value.identities.every((v: any) => v.shape === 'valid')); assert.ok(value.facts.some((v: any) => v.id === 'guest.request-response-equal' && v.value === 'equal')); assert.doesNotMatch(JSON.stringify(value), /123456789/);
});

test('G8 accepted 4 MiB IHG response does not authorize oversized projection; its raw body is not retained', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: '', extended: true}); t.after(f.close); const document = await f.pin();
    f.win.eval(`window.APIGEE_ENDPOINT='https://apis.ihg.com/'; window.APIGEE_APIKEY_VALUE='private-api-key'; window.IHG_Page={Data:{brand:'ihg',language:'en',country:'us',locale:'en_US'}};`);
    const base = JSON.stringify({padding: ''}); let calls = 0;
    f.win.fetch = async () => { calls++; return new Response(JSON.stringify({padding: ' '.repeat(bounds.ihgOffersMaxBytes - Buffer.byteLength(base))}), {headers: {'content-type': 'application/json'}}); };
    const value = await f.execute('fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt, maxBodyBytes: bounds.ihgOffersMaxBytes}); assert.equal(value.complete, true);
    // Only the observation stays charged (no consumer reads an offers body again): a second 4 MiB read dispatches.
    assert.ok(f.bytes < 1024 * 1024);
    assert.equal((await f.execute('fetch.read', {document, endpoint: 'ihg.offers', input: ihgOfferInput, salt, maxBodyBytes: bounds.ihgOffersMaxBytes})).complete, true); assert.equal(calls, 2);
    const raw = {hotels: Array.from({length: 8000}, () => ({hotelMnemonic: 'MIAAA'}))};
    const overflow = {publicPaths: ['hotels.*.hotelMnemonic'], privatePaths: [], maxEntries: 24000, maxTextLength: 8192};
    // A small source can expand substantially when canonical/structural paths
    // are repeated in JSON. Projection enforces its own encoded frame cap.
    for (const hotel of raw.hotels) hotel.hotelMnemonic = 'Hotel '.repeat(100);
    await rejectsCode(projectCapture({value: raw, bytes: bounds.ihgOffersMaxBytes, facts: [], capturedAt: Date.now(), complete: true, limit: null}, {source: 'ihg.offers', projection: overflow, identities: [], facts: []}, salt, opaqueHandle('private-result')), 'oversized');
});

test('G2 same-document history cannot reset untouched echoes and global accessors are never invoked', async t => {
    const f = primitiveFixture(); t.after(f.close); const document = await f.pin();
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    await f.execute('public.fill', {document, node, authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []});
    f.win.history.pushState({}, '', searchURL.replace('Miami', 'Boston'));
    // A same-route in-place change rebases the same binding; its page state (echo taint) is kept, never reset.
    assert.equal((await f.pin()).id, document.id);
    const g = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: ''}); t.after(g.close); const gd = await g.pin();
    g.win.eval(`window.getterCalls=0; Object.defineProperty(window,'APIGEE_APIKEY_VALUE',{get(){window.getterCalls++;return 'private-key'}, configurable:true});`);
    await g.execute('sdk.read', {document: gd, operation: 'ihg.configuration', salt});
    assert.equal((g.win as any).getterCalls, 0);
    runInContext(`delete window.APIGEE_APIKEY_VALUE; const APIGEE_APIKEY_VALUE='private-lexical-key';`, g.dom.getInternalVMContext());
    const lexical = await g.execute('sdk.read', {document: gd, operation: 'ihg.configuration', salt}); assert.ok(lexical.facts.some((v: any) => v.id === 'config.lexical-only' && v.value === 'true'));
    assert.doesNotMatch(JSON.stringify(lexical), /private-lexical-key/);
});

test('G2 written query echoes stay tainted after an input listener replaces the control', async t => {
    const f = primitiveFixture(); t.after(f.close); const document = await f.pin();
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    const input = f.win.document.querySelector('#destination')!;
    input.addEventListener('input', () => { const replacement = input.cloneNode(true) as HTMLInputElement; replacement.value = 'Miami'; input.replaceWith(replacement); });
    await f.execute('public.fill', {document, node, authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []});
    const echoes = await f.execute('document.extract', {document, authority: 'marriott.query-echo', selectors: ['input'], fields: ['echo']});
    assert.equal(echoes.rows.some((row: any) => row.echo.id === 'marriott.destination'), false);
    assert.equal((await f.execute('document.extract', extract(document))).rows.length, 0);
});

test('G8 SDK sparse and undefined array slots consume the private copy budget', async t => {
    const f = primitiveFixture({href: 'https://www.ihg.com/hotels/us/en/reservation', provider: 'ihg', html: ''}); t.after(f.close); const document = await f.pin();
    for (const value of ['Array(14000)', 'Array(14000).fill(undefined)']) {
        f.win.eval(`window.gigya={accounts:{getAccountInfo(options){options.callback({UID:${value},isRegistered:true,errorCode:0})}}};`);
        await rejectsCode(f.execute('sdk.read', {document, operation: 'ihg.account', salt}), 'oversized');
    }
});

test('G8 cross-tab captures: a timed-out capture keeps its reservation and its tab fence, but another owned tab is not serialized behind it (5a)', async t => {
    const f = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(f.close);
    const firstDocument = await f.pin(), secondDocument = await f.primitive.documentForTab(f.addTab(), f.context);
    let finish: (() => void) | undefined, calls = 0;
    f.win.fetch = () => { calls++; return calls === 1 ? new Promise(resolve => { finish = () => resolve(new Response('{}', {headers: {'content-type': 'application/json'}})); }) : Promise.resolve(new Response('{}', {headers: {'content-type': 'application/json'}})); };
    const pending = f.execute('fetch.read', {document: firstDocument, endpoint: 'marriott.identity', input: {}, salt}, 100);
    while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
    const reservation = f.bytes; assert.ok(reservation >= 65536);
    await rejectsCode(pending, 'timeout'); assert.equal(f.bytes, reservation, 'not refunded at the logical timeout');
    // The other owned tab progresses while the first raw capture is still held.
    assert.equal((await f.execute('fetch.read', {document: secondDocument, endpoint: 'marriott.identity', input: {}, salt}, 1000)).complete, true); assert.equal(calls, 2);
    const both = f.bytes; assert.ok(both > reservation, 'the second capture is retained beside the first reservation');
    // The first tab stays fenced: a same-tab exclusive read (dom.read; fetch.read, sdk.read and
    // document.probe share the fence with the held capture) expires at its own deadline without injecting.
    const injected = f.injections;
    await rejectsCode(f.execute('dom.read', {document: firstDocument, selector: 'title', fields: ['count']}, 60), 'timeout');
    assert.equal(f.injections, injected, 'no second injection on the fenced tab');
    assert.equal(await f.primitive.settle(f.context.owner, Date.now() + 20), false);
    finish(); await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(both - f.bytes >= 65536, 'the late capture is disposed on settlement, never published');
    assert.equal(await f.primitive.settle(f.context.owner, Date.now() + 1000), true);
});

test('G8 timed-out observer starts retain cleanup ownership until the Chrome reply settles', async t => {
    const f = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/login/', provider: 'hilton', html: ''}); t.after(f.close); const document = await f.pin();
    f.win.fetch = async () => new Response('{}', {headers: {'content-type': 'application/json'}});
    const originalFetch = f.win.fetch, originalExecute = f.api.scripting.executeScript;
    let finish: (() => void) | undefined;
    f.api.scripting.executeScript = (async (script: any) => {
        const result = await originalExecute(script);
        if (script.func.name === 'hotelNetworkObservation' && script.args[0].action === 'start') await new Promise<void>(resolve => { finish = resolve; });
        return result;
    }) as typeof originalExecute;
    const pending = f.execute('network.observe', {document, endpoint: 'hilton.login-observer', durationMs: 2000}, 100);
    while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
    await rejectsCode(pending, 'timeout'); assert.notEqual(f.win.fetch, originalFetch); assert.ok(f.bytes > bounds.ihgOffersMaxBytes);
    assert.equal(await f.primitive.settle(f.context.owner, Date.now() + 20), false);
    finish(); await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(await f.primitive.settle(f.context.owner, Date.now() + 1000), true); assert.equal(f.win.fetch, originalFetch);
});

test('G2 public action sequences preserve recognized controls without laundering written query echoes', async t => {
    const f = primitiveFixture({href: 'https://www.marriott.com/', html: searchForm.replace('</form>', '<ul role="listbox"><li role="option">Boston, MA</li></ul></form>')}); t.after(f.close); const document = await f.pin();
    const readNode = async (authority: 'marriott.destination' | 'marriott.suggestions' | 'marriott.find-hotels', selector: string) => nodeFrom(await f.execute('document.extract', {document, authority, selectors: [selector], fields: ['node']}));
    await f.execute('public.fill', {document, node: await readNode('marriott.destination', 'input'), authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []});
    await f.execute('public.click', {document, node: await readNode('marriott.suggestions', 'li'), authority: 'marriott.suggestions', actionId: actionId(), guards: [{kind: 'text-equals', value: 'Boston, MA'}]});
    let clicks = 0; f.win.document.querySelector('button')!.addEventListener('click', event => { clicks++; event.preventDefault(); });
    await f.execute('public.click', {document, node: await readNode('marriott.find-hotels', 'button'), authority: 'marriott.find-hotels', actionId: actionId(), guards: []});
    assert.equal(clicks, 1);
    const href = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAAA&fromDate=2026-11-23&toDate=2026-11-25&numAdultsPerRoom=2&roomCount=1';
    const html = '<header class="search-header"><input type="text" role="textbox" readonly aria-label="Dates" value="2026-11-23 to 2026-11-25"><input type="text" role="textbox" readonly aria-label="Rooms &amp; Guests" value="1 Room, 2 Adults"><label><input type="checkbox" name="useRewardsPoints">Use Points</label><button type="button" data-testid="shop-FindBtn">Update Search</button></header><h1 id="hotel-heading" data-marsha="MIAAA">Public Hotel</h1>';
    const g = primitiveFixture({href, html}); t.after(g.close); const gd = await g.pin();
    const pointRead = () => g.execute('document.extract', {document: gd, authority: 'marriott.points-toggle', selectors: ['input[type="checkbox"]'], fields: ['node', 'attributes']});
    const points = nodeFrom(await pointRead());
    await g.execute('public.click', {document: gd, node: points, authority: 'marriott.points-toggle', actionId: actionId(), guards: []});
    const checked = await pointRead(); assert.equal(checked.rows[0].attributes.find((attribute: any) => attribute.name === 'checked')?.value, 'true');
    await rejectsCode(g.execute('public.click', {document: gd, node: points, authority: 'marriott.points-toggle', actionId: actionId(), guards: []}), 'unauthorized-action');
    const update = nodeFrom(await g.execute('document.extract', {document: gd, authority: 'marriott.update-search', selectors: ['button'], fields: ['node']}));
    await g.execute('public.click', {document: gd, node: update, authority: 'marriott.update-search', actionId: actionId(), guards: []});
    const echoes = await g.execute('document.extract', {document: gd, authority: 'marriott.query-echo', selectors: ['input'], fields: ['echo']});
    assert.deepEqual(echoes.rows.map((row: any) => row.echo.id).sort(), ['marriott.dates', 'marriott.guests']);
});

test('B1-release: private.release retires one capture from both ledgers, all or nothing, with no injection', async t => {
    const f = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', provider: 'hilton', html: ''}); t.after(f.close);
    const released: string[] = [];
    const context = {...f.context, releaseCaptures: (ids: readonly string[]) => { for (const id of ids) { released.push(id); f.captures.delete(id); } }};
    const run = (method: any, params: any) => f.primitive.execute(f.command(method, params), context) as Promise<any>;
    const document = await f.primitive.documentForTab(f.tab, context);
    f.win.eval(`window.authClient={getIsLoggedIn(){return true}, guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'123456789'}}})};`);
    const op = () => [...(f.primitive as any).operations.values()][0];
    const before = {captures: op().captures.size, bytes: op().privateBytes};
    const kept = await run('sdk.read', {document, operation: 'hilton.session', salt});
    const afterKept = {captures: op().captures.size, bytes: op().privateBytes};
    const polled = await run('sdk.read', {document, operation: 'hilton.session', salt});
    // Unrelated operation state stays exactly as it was.
    op().pricingCaches.set('slot', {href: 'x', scope: 'y', expiresAt: Date.now() + 60000, uses: 3, pending: false});
    op().actions.set('action', {fingerprint: 'f', result: {done: true}});
    const unrelated = JSON.stringify([[...op().pricingCaches], [...op().actions]]);
    // The accounting hook is required before any mutation: no partial release.
    await rejectsCode(f.primitive.execute(f.command('private.release', {result: polled.result}), {...f.context, releaseCaptures: undefined}), 'internal-error');
    assert.equal(op().captures.has(polled.result.id), true);
    const injections = f.injections;
    assert.deepEqual(await run('private.release', {result: polled.result}), {acknowledged: true});
    assert.equal(f.injections, injections, 'no injection, fetch or SDK call');
    assert.deepEqual(released, [polled.result.id]);
    assert.deepEqual({captures: op().captures.size, bytes: op().privateBytes}, afterKept, 'capture and its retained bytes return to their prior values');
    assert.equal(JSON.stringify([[...op().pricingCaches], [...op().actions]]), unrelated);
    await rejectsCode(run('private.prove', {result: polled.result}), 'ownership-mismatch');
    assert.deepEqual(await run('private.prove', {result: kept.result}), kept, 'an unrelated retained proof stays valid');
    await rejectsCode(run('private.release', {result: opaqueHandle('private-result')}), 'ownership-mismatch');
    // A result its document replacement already released is still owned: acknowledged without mutation.
    f.replaceDocument(); await f.primitive.documentForTab(f.tab, context);
    assert.equal(op().captures.has(kept.result.id), false);
    const replaced = released.length;
    assert.deepEqual(await run('private.release', {result: kept.result}), {acknowledged: true});
    assert.equal(released.length, replaced, 'no second ledger release');
    assert.ok(before.captures === 0 && afterKept.bytes > before.bytes);
});

test('B1-release: capture/release cycles beyond 64 reads stay bounded; an unreleased 65th capture still fails', async t => {
    const f = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', provider: 'hilton', html: ''}); t.after(f.close);
    const context = {...f.context, releaseCaptures: (ids: readonly string[]) => { for (const id of ids) f.captures.delete(id); }};
    const run = (method: any, params: any) => f.primitive.execute(f.command(method, params), context) as Promise<any>;
    const document = await f.primitive.documentForTab(f.tab, context);
    f.win.eval(`window.authClient={getIsLoggedIn(){return false}};`);
    const op = () => [...(f.primitive as any).operations.values()][0];
    for (let i = 0; i < 2 * bounds.privateResultsPerOperation; i++) {
        const read = await run('sdk.read', {document, operation: 'hilton.session', salt});
        assert.equal(op().captures.size, 1);
        await run('private.release', {result: read.result});
    }
    assert.equal(op().captures.size, 0);
    for (let i = 0; i < bounds.privateResultsPerOperation; i++) await run('sdk.read', {document, operation: 'hilton.session', salt});
    await rejectsCode(run('sdk.read', {document, operation: 'hilton.session', salt}), 'buffer-exhausted');
});

test('2.10.1 attachment: a new binding reports its kernel pin readiness; an existing binding asks only the generic exact-document probe (no DOM walk, no provider hook, no re-pin)', async t => {
    const f = primitiveFixture(); t.after(f.close);
    const probes = (f.primitive as unknown as {injections: {probes: Record<string, unknown>; document: Record<string, unknown>}}).injections;
    const calls: {func: unknown; documentIds?: string[]; frameIds?: number[]; args: unknown[]}[] = [];
    const original = f.api.scripting.executeScript;
    f.api.scripting.executeScript = (async (script: any) => { calls.push({func: script.func, documentIds: script.target.documentIds, frameIds: script.target.frameIds, args: script.args}); return original(script); }) as typeof original;
    let walks = 0;
    const walker = f.win.document.createTreeWalker.bind(f.win.document);
    f.win.document.createTreeWalker = ((...args: Parameters<typeof walker>) => { walks++; return walker(...args); }) as typeof walker;
    const fresh = await f.primitive.attachDocument(f.tab, f.context, {readiness: () => true});
    assert.equal(fresh.ready, f.win.document.readyState, 'the kernel pin reply, not a second injection');
    assert.deepEqual(calls.map(c => c.func === probes.probes.pin ? 'pin' : c.func === probes.probes.ready ? 'ready' : c.func === probes.document.marriott ? 'kernel' : 'other'), ['pin', 'kernel']);
    calls.length = 0; walks = 0;
    for (let i = 0; i < 3; i++) {
        const again = await f.primitive.attachDocument(f.tab, f.context, {readiness: () => true});
        assert.equal(again.document.id, fresh.document.id); assert.equal(again.ready, f.win.document.readyState);
    }
    assert.deepEqual(calls.map(c => c.func === probes.probes.pin ? 'pin' : c.func === probes.probes.ready ? 'ready' : 'other'), ['pin', 'ready', 'pin', 'ready', 'pin', 'ready'], 'never the kernel pin on an existing binding');
    assert.equal(walks, 0, 'the generic readiness probe walks no DOM');
    for (const call of calls.filter(c => c.func === probes.probes.ready)) { assert.deepEqual(call.documentIds, ['chrome-document-one']); assert.deepEqual(call.args, [searchURL]); }
    // Without a readiness request an existing binding gets no readiness value at all.
    calls.length = 0;
    assert.deepEqual(await f.primitive.attachDocument(f.tab, f.context), {document: fresh.document});
    assert.deepEqual(calls.map(c => c.func === probes.probes.pin ? 'pin' : 'other'), ['pin']);
    // Node handles survive repeated observations (document state is never reinitialized).
    const node = nodeFrom(await f.execute('document.extract', extract(fresh.document)));
    await f.primitive.attachDocument(f.tab, f.context, {readiness: () => true});
    assert.ok((await f.execute('document.extract', extract(fresh.document, {root: node}))).rows.length >= 0);
    assert.equal(walks > 0, true, 'the public read itself does walk (contrast)');
});

test('2.10.1 attachment refuses a non-closed readiness reply and a replaced document; a timed-out attachment binds nothing late', async t => {
    const f = primitiveFixture(); t.after(f.close);
    const document = await f.pin();
    const original = f.api.scripting.executeScript;
    // A readiness reply outside the closed set is a refusal, never readiness.
    const injections = (f.primitive as unknown as {injections: {probes: Record<string, unknown>}}).injections;
    f.api.scripting.executeScript = (async (script: any) => script.func === injections.probes.ready ? [{documentId: 'chrome-document-one', result: 'bogus'}] : original(script)) as typeof original;
    await rejectsCode(f.primitive.attachDocument(f.tab, f.context, {readiness: () => true}), 'document-changed');
    // A slow identity pin: the attachment times out at its own deadline; the late reply binds no handle.
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    f.replaceDocument();
    f.api.scripting.executeScript = (async (script: any) => { if (script.target.frameIds) await held; return original(script); }) as typeof original;
    const bound = f.bindings.size;
    await rejectsCode(f.primitive.attachDocument(f.tab, {...f.context, deadline: Date.now() + 150}), 'timeout');
    release(); await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.bindings.size, bound, 'no late binding after the deadline');
    // The replaced document gets its own new handle on the next attachment.
    const next = await f.primitive.attachDocument(f.tab, f.context);
    assert.notEqual(next.document.id, document.id);
});
