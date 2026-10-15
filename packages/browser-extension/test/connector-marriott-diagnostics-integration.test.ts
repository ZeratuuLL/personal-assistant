// Marriott N1d: the three diagnostic components (N1a form/event facts, N1b
// account-auth observer, N1c identity/MIME facts) through the packaged
// connector. Every command goes through HotelPrimitives.execute, so the
// contract validates each request and reply; the page functions are the ones
// the production-option executor bundle dispatches.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generate} from '../generate-hotel-primitives.mjs';
import {primitiveFixture, bundledPrimitiveInjections, bundledPrimitiveRecords} from './fixtures/hotel-primitives.js';
import {endpoints, identityPaths, probeFacts, factValues, marriottLoginShapeFields} from '../src/hotel/connector/security-registry.js';
import {loginEventFields, loginObserverFacts} from '../src/hotel/connector/registry/marriott.js';
import {marriottLoginFormFacts, marriottLoginEventFacts} from '../src/hotel/recovery-protocol.js';
import {marriottLoginObserverFacts, marriottLoginObserverValues, marriottLoginObservation} from '../src/hotel/connector/primitives/capture/marriott-login.js';
import type {NetworkRequest} from '../src/hotel/connector/primitives/network-page.js';
import type {NetworkObserverReply} from '../src/hotel/connector/primitives/executor.js';
import {hotelNetworkObservation} from '../src/hotel/connector/primitives/capture/hilton.js';

// Both observers' replies are the shared network reply type (checked by tsc).
const sharedShape: ((request: NetworkRequest) => NetworkObserverReply)[] = [marriottLoginObservation, hotelNetworkObservation];
void sharedShape;

const SENTINEL = /SENTINEL/;
const base = 'https://www.marriott.com', signIn = `${base}/sign-in.mi`;
const form = '<form method="post" action="/mi/phoenix-account-auth/v1/native"><input type="text" name="userid"><input type="password" autocomplete="current-password"><button type="submit">Sign In</button></form>';
const values = new Set<string>(factValues);

test('N1d registrations equal the vocabularies N1a, N1b and N1c declared, and every value is a registered fact value', () => {
    assert.deepEqual(marriottLoginShapeFields.slice(13), Object.keys(marriottLoginFormFacts));
    assert.deepEqual([...loginEventFields], Object.keys(marriottLoginEventFacts));
    // The plan's list (merged-astra-2.md D3 and N1b): path class, per-class count/method/transport/
    // outcome/HTTP/MIME, the userDetails status predicate, the private field classes and endpoint-known.
    const planned = ['login.path-class', ...['userdetails', 'other-auth', 'unknown'].flatMap(c => ['count', 'method', 'transport', 'outcome', 'http', 'mime'].map(f => `login.${c}-${f}`)),
        'login.userdetails-response-status', 'login.identifier', 'login.password', 'login.public-key', 'login.preprocessing', 'login.endpoint-known', 'login.window', 'login.pending'];
    assert.deepEqual(loginObserverFacts, planned); assert.deepEqual([...marriottLoginObserverFacts], planned);
    assert.deepEqual(marriottLoginObserverValues['endpoint-known'], ['yes', 'no']);
    for (const id of [...marriottLoginShapeFields.map(f => `marriott.login-shape.${f}`), ...loginEventFields.map(f => `marriott.login-event.${f}`)]) assert.ok((probeFacts as readonly string[]).includes(id), id);
    for (const v of [...Object.values(marriottLoginFormFacts), ...Object.values(marriottLoginEventFacts), ...Object.values(marriottLoginObserverValues)].flat()) assert.ok(values.has(v), v);
    for (const v of ['json', 'html', 'text', 'empty', 'opaque', 'other', 'absent', 'null', 'string', 'number', 'true', 'false']) assert.ok(values.has(v), v);
    const rule = endpoints['marriott.login-observer'];
    assert.equal(rule.mode, 'observe'); assert.equal(rule.provider, 'marriott'); assert.deepEqual([...rule.facts], loginObserverFacts);
    for (const id of ['marriott.session', 'marriott.session-plain', 'marriott.identity'] as const) assert.ok(endpoints[id].facts.includes('response.mime'), id);
    assert.ok(endpoints['marriott.identity'].facts.includes('identity.member-class') && endpoints['marriott.identity'].facts.includes('identity.member-decimal'));
    // The variant differs from the session read only by the omitted Content-Type header.
    const {headers: plain, ...plainRest} = endpoints['marriott.session-plain'], {headers: full, ...fullRest} = endpoints['marriott.session'];
    assert.deepEqual(plainRest, fullRest); assert.deepEqual(plain, {accept: 'application/json'}); assert.deepEqual(full, {accept: 'application/json', 'content-type': 'application/json'});
    assert.deepEqual(identityPaths['marriott.consumer'].source.split('|'), ['marriott.session', 'marriott.session-plain']);
});

test('production packaging selects the Marriott observer for Marriott only', () => {
    const generated = generate({verify: false}).entries;
    const network = bundledPrimitiveInjections.network;
    assert.equal(network.marriott.toString(), generated.marriottLoginObservation!.text);
    assert.equal(network.hilton.toString(), generated.hotelNetworkObservation!.text);
    assert.equal(network.ihg.toString(), generated.hotelNetworkObservation!.text);
    assert.notEqual(network.marriott.toString(), network.hilton.toString());
    const records = bundledPrimitiveRecords.filter(r => r.kind === 'network');
    // IHG registers no observe endpoint, so only Hilton and Marriott dispatch an observer.
    assert.deepEqual([...new Set(records.map(r => [r.provider, r.world, r.digest].join(' ')))].sort(), [`hilton MAIN ${generated.hotelNetworkObservation!.digest}`, `marriott MAIN ${generated.marriottLoginObservation!.digest}`]);
});

test('typed observe, read and stop round-trip through the executor with value-free facts', async t => {
    const f = primitiveFixture({href: signIn, html: form}); t.after(f.close);
    const user = f.win.document.querySelector('input[type="text"]') as HTMLInputElement, password = f.win.document.querySelector('input[type="password"]') as HTMLInputElement;
    user.value = 'MEMBER-SENTINEL'; password.value = 'PASSWORD-SENTINEL';
    f.win.fetch = (async (url: string) => String(url).endsWith('/userDetails')
        ? new Response(JSON.stringify({status: 'success', memberNumber: 'MEMBER-SENTINEL', pwdPublicKey: 'KEY-SENTINEL'}), {status: 200, headers: {'content-type': 'application/json'}})
        : new Response('<html>BODY-SENTINEL</html>', {status: 401, headers: {'content-type': 'text/html'}})) as typeof fetch;
    const original = f.win.fetch, document = await f.pin();
    const observed = await f.execute('network.observe', {document, endpoint: 'marriott.login-observer', durationMs: 5000});
    assert.equal(observed.observer.kind, 'observer');
    assert.notEqual(f.win.fetch, original);
    await f.win.fetch(`${base}/mi/phoenix-account-auth/v2/userDetails`);
    await f.win.fetch(`${base}/mi/phoenix-account-auth/v1/signIn`, {method: 'POST', body: JSON.stringify({userId: 'MEMBER-SENTINEL', password: 'PASSWORD-SENTINEL'})});
    await f.win.fetch('https://www.marriott.com/mi/phoenix-gateway/session');
    let result: any;
    for (let i = 0; i < 40; i++) { await new Promise(resolve => setTimeout(resolve, 5)); result = await f.execute('network.read', {observer: observed.observer}); if (result.facts.some((v: any) => v.id === 'login.public-key' && v.value === 'true')) break; }
    const facts = Object.fromEntries(result.facts.map((v: any) => [v.id, v.value]));
    assert.deepEqual(Object.keys(facts), loginObserverFacts);
    assert.equal(result.result, null); assert.equal(result.complete, true);
    assert.equal(facts['login.path-class'], 'other-account-auth');
    assert.equal(facts['login.userdetails-count'], 'one'); assert.equal(facts['login.userdetails-mime'], 'json'); assert.equal(facts['login.userdetails-http'], '2xx');
    assert.equal(facts['login.userdetails-response-status'], 'success'); assert.equal(facts['login.public-key'], 'true');
    assert.equal(facts['login.other-auth-count'], 'one'); assert.equal(facts['login.other-auth-method'], 'post'); assert.equal(facts['login.other-auth-http'], '401'); assert.equal(facts['login.other-auth-mime'], 'html');
    assert.equal(facts['login.identifier'], 'equal'); assert.equal(facts['login.password'], 'equal'); assert.equal(facts['login.unknown-count'], 'none');
    assert.equal(facts['login.endpoint-known'], 'no', 'the prefix observer does not claim a known login endpoint'); assert.equal(facts['login.window'], 'intact');
    assert.doesNotMatch(JSON.stringify(result), SENTINEL);
    assert.deepEqual(await f.execute('network.stop', {observer: observed.observer}), {acknowledged: true});
    assert.equal(f.win.fetch, original);
    await assert.rejects(f.execute('network.read', {observer: observed.observer}), (e: any) => e.code === 'ownership-mismatch');
});

test('departure with no captured request reads observation-lost, not an intact empty window', async t => {
    const f = primitiveFixture({href: signIn, html: form}); t.after(f.close);
    const observed = await f.execute('network.observe', {document: await f.pin(), endpoint: 'marriott.login-observer', durationMs: 5000});
    f.win.dispatchEvent(new f.win.Event('pagehide'));
    const facts = Object.fromEntries((await f.execute('network.read', {observer: observed.observer})).facts.map((v: any) => [v.id, v.value]));
    assert.equal(facts['login.window'], 'observation-lost');
    assert.equal(facts['login.path-class'], 'none');
    for (const c of ['userdetails', 'other-auth', 'unknown']) { assert.equal(facts[`login.${c}-count`], 'none', c); assert.equal(facts[`login.${c}-outcome`], 'none', c); }
    await f.execute('network.stop', {observer: observed.observer});
});

test('a native submission is classified by its submitter overrides through the typed executor', async t => {
    for (const [buttonAttrs, count, method] of [[' formaction="/mi/phoenix-account-auth/v1/native" formmethod="post"', 'one', 'post'], [' formaction="/sign-in.mi"', 'none', 'none']] as const) {
        const f = primitiveFixture({href: signIn, html: form.replace('method="post" action="/mi/phoenix-account-auth/v1/native"', buttonAttrs.includes('/mi/') ? 'method="get" action="/sign-in.mi"' : 'method="post" action="/mi/phoenix-account-auth/v1/native"').replace('<button type="submit"', '<button type="submit"' + buttonAttrs)}); t.after(f.close);
        const observed = await f.execute('network.observe', {document: await f.pin(), endpoint: 'marriott.login-observer', durationMs: 5000});
        const element = f.win.document.querySelector('form')!, button = element.querySelector('button')!;
        element.dispatchEvent(new f.win.SubmitEvent('submit', {bubbles: true, cancelable: true, submitter: button}));
        f.win.dispatchEvent(new f.win.Event('pagehide'));
        const facts = Object.fromEntries((await f.execute('network.read', {observer: observed.observer})).facts.map((v: any) => [v.id, v.value]));
        assert.equal(facts['login.other-auth-count'], count, buttonAttrs); assert.equal(facts['login.other-auth-method'], method, buttonAttrs);
        assert.equal(facts['login.other-auth-outcome'], count === 'one' ? 'observation-lost' : 'none', buttonAttrs); assert.equal(facts['login.window'], 'observation-lost');
        await f.execute('network.stop', {observer: observed.observer});
    }
});

test('other providers keep their observer: endpoints cross no provider boundary', async t => {
    const m = primitiveFixture({href: signIn, html: form}); t.after(m.close);
    await assert.rejects(m.execute('network.observe', {document: await m.pin(), endpoint: 'hilton.login-observer', durationMs: 2000}), (e: any) => e.code === 'unauthorized-endpoint');
    const h = primitiveFixture({href: 'https://www.hilton.com/en/hilton-honors/login/', provider: 'hilton', html: '<form><input type="password"></form>'}); t.after(h.close);
    await assert.rejects(h.execute('network.observe', {document: await h.pin(), endpoint: 'marriott.login-observer', durationMs: 2000}), (e: any) => e.code === 'unauthorized-endpoint');
    const observed = await h.execute('network.observe', {document: await h.pin(), endpoint: 'hilton.login-observer', durationMs: 2000});
    const read = await h.execute('network.read', {observer: observed.observer});
    assert.ok(read.facts.every((v: any) => endpoints['hilton.login-observer'].facts.includes(v.id)));
    await h.execute('network.stop', {observer: observed.observer});
});

test('N1a document facts round-trip through document.probe without values', async t => {
    const f = primitiveFixture({href: signIn, html: '<div role="alert">We cannot log you in right now. SENTINEL</div>' + form}); t.after(f.close);
    (f.win.document.querySelector('input[type="text"]') as HTMLInputElement).value = 'MEMBER-SENTINEL';
    const document = await f.pin(), declared: Record<string, readonly string[]> = {...marriottLoginFormFacts, ...marriottLoginEventFacts};
    const form13 = Object.keys(marriottLoginFormFacts).map(k => `marriott.login-shape.${k}`), events = loginEventFields.map(k => `marriott.login-event.${k}`);
    const read = async (facts: string[]) => {
        const r = await f.execute('document.probe', {document, facts: facts as any});
        assert.doesNotMatch(JSON.stringify(r), SENTINEL);
        const out = Object.fromEntries(r.facts.map((v: any) => [v.id.replace(/^marriott\.login-(?:shape|event)\./, ''), v.value]));
        for (const [k, v] of Object.entries(out)) if (declared[k]) assert.ok(declared[k]!.includes(v as string), `${k}=${v}`);
        return out;
    };
    const shape = await read(form13);
    assert.equal(Object.keys(shape).length, 13);
    assert.equal(shape['notice-class'], 'cannot-sign-in'); assert.equal(shape['username-prefill'], 'prefilled'); assert.equal(shape['form-method'], 'post');
    assert.equal(shape['password-role'], 'current-password'); assert.equal(shape['submit-label-source'], 'text-content');
    let recorder = await read(events);
    assert.equal(Object.keys(recorder).length, 13); assert.equal(recorder.recorder, 'armed');
    const password = f.win.document.querySelector('input[type="password"]') as HTMLInputElement;
    password.value = 'PASSWORD-SENTINEL'; password.dispatchEvent(new f.win.Event('input', {bubbles: true}));
    recorder = await read(events);
    assert.equal(recorder.recorder, 'recording'); assert.equal(recorder.input, 'synthetic');
    // The legacy shape read is unchanged by the appended keys.
    const legacy = await read(marriottLoginShapeFields.slice(0, 13).map(k => `marriott.login-shape.${k}`));
    assert.equal(legacy.reason, 'ready'); assert.equal(legacy.forms, 'one');
});

test('N1c capture facts round-trip through fetch.read, and the plain session variant omits only Content-Type', async t => {
    const f = primitiveFixture({href: `${base}/default.mi`, html: '<main></main>'}); t.after(f.close);
    const seen: {path: string; headers: Record<string, string>}[] = [];
    f.win.fetch = (async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname; seen.push({path, headers: {...init.headers as Record<string, string>}});
        if (path.endsWith('/userDetails')) return new Response(JSON.stringify({status: 'success', memberNumber: '00123-SENTINEL'}), {status: 200, headers: {'content-type': 'application/json'}});
        if (seen.length > 3) return new Response('<html>BODY-SENTINEL</html>', {status: 500, headers: {'content-type': 'text/html; charset=utf-8'}});
        return new Response(JSON.stringify({authenticated: true, data: {consumerID: 'C-SENTINEL'}, cacheData: {data: {consumerID: 'C-SENTINEL'}}}), {status: 200, headers: {'content-type': 'application/json'}});
    }) as typeof fetch;
    const document = await f.pin(), salt = 'b'.repeat(64);
    const fact = (r: any, id: string) => r.facts.find((v: any) => v.id === id)?.value;
    const identity = await f.execute('fetch.read', {document, endpoint: 'marriott.identity', input: {}, salt});
    assert.equal(fact(identity, 'response.mime'), 'json'); assert.equal(fact(identity, 'identity.member-class'), 'string'); assert.equal(fact(identity, 'identity.member-decimal'), 'false'); assert.equal(fact(identity, 'identity.status'), 'success');
    const session = await f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt});
    const plain = await f.execute('fetch.read', {document, endpoint: 'marriott.session-plain', input: {}, salt});
    for (const r of [session, plain]) { assert.equal(fact(r, 'response.mime'), 'json'); assert.equal(fact(r, 'session.authenticated'), 'true'); assert.equal(r.identities.find((i: any) => i.id === 'marriott.consumer')?.shape, 'valid'); }
    assert.equal(session.identities[0].digest, plain.identities[0].digest);
    assert.deepEqual(seen.map(s => s.headers), [{accept: 'application/json', 'content-type': 'application/json'}, {accept: 'application/json', 'content-type': 'application/json'}, {accept: 'application/json'}]);
    // A non-JSON 500 stays a status-only read with its MIME class only.
    const failed = await f.execute('fetch.read', {document, endpoint: 'marriott.session-plain', input: {}, salt});
    assert.equal(fact(failed, 'http.status'), 500); assert.equal(fact(failed, 'response.mime'), 'html'); assert.equal(fact(failed, 'response.json'), 'absent');
    for (const r of [identity, session, plain, failed]) assert.doesNotMatch(JSON.stringify(r), SENTINEL);
});
