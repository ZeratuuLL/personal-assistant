// B3-M: Marriott's bodyless account GETs (session and userDetails) carry fixed,
// non-JSON request metadata: no connector-supplied header at all, as 0.3's plain
// fetch did. Every read goes through HotelPrimitives.execute with the packaged
// (bundled) capture functions, so the fetch arguments asserted here are the
// ones production dispatch passes. A header-dependent responder proves the
// request correction only; it says nothing about the live server's 500.
import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture} from './fixtures/hotel-primitives.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';

const base = 'https://www.marriott.com', salt = 'c'.repeat(64);
const SENTINEL = /SENTINEL/;
type Seen = {path: string; method: string | undefined; body: unknown; headers: Record<string, string>; credentials: string | undefined; cache: string | undefined; redirect: string | undefined};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const signedIn = {authenticated: true, data: {consumerID: 'C-SENTINEL'}, cacheData: {data: {consumerID: 'C-SENTINEL'}}};
const member = {status: 'success', memberNumber: '00123-SENTINEL'};
const fact = (r: any, id: string) => r.facts.find((v: any) => v.id === id)?.value;

function fixture(t: import('node:test').TestContext, respond: (seen: Seen) => Response) {
    const f = primitiveFixture({href: `${base}/default.mi`, html: '<main></main>'}); t.after(f.close);
    const seen: Seen[] = [];
    f.win.fetch = (async (url: string, init: RequestInit = {}) => {
        const entry: Seen = {path: new URL(url).pathname, method: init.method, body: init.body, headers: {...init.headers as Record<string, string>},
            credentials: init.credentials, cache: init.cache, redirect: init.redirect};
        seen.push(entry);
        return respond(entry);
    }) as typeof fetch;
    return {f, seen};
}
const lower = (headers: Record<string, string>) => Object.keys(headers).map(k => k.toLowerCase());

test('session and identity are bodyless GETs with no connector-supplied header; credentials, cache and redirect stay fixed', async t => {
    const {f, seen} = fixture(t, s => s.path.endsWith('/userDetails') ? json(member) : json(signedIn));
    const document = await f.pin();
    const identity = await f.execute('fetch.read', {document, endpoint: 'marriott.identity', input: {}, salt});
    const session = await f.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt});
    assert.deepEqual(seen.map(s => s.path), ['/mi/phoenix-account-auth/v2/userDetails', '/mi/phoenix-gateway/session']);
    for (const s of seen) {
        assert.equal(s.method, 'GET'); assert.equal(s.body, undefined);
        assert.deepEqual(s.headers, {});
        assert.ok(!lower(s.headers).includes('content-type') && !lower(s.headers).includes('accept'));
        assert.equal(s.credentials, 'include'); assert.equal(s.cache, 'no-store'); assert.equal(s.redirect, 'error');
    }
    assert.equal(fact(identity, 'http.status'), 200); assert.equal(fact(identity, 'identity.status'), 'success');
    assert.equal(identity.identities.find((i: any) => i.id === 'marriott.member')?.shape, 'valid');
    assert.equal(fact(session, 'http.status'), 200); assert.equal(fact(session, 'session.authenticated'), 'true');
    assert.equal(session.identities.find((i: any) => i.id === 'marriott.consumer')?.shape, 'valid');
    for (const r of [identity, session]) assert.doesNotMatch(JSON.stringify(r), SENTINEL);
});

test('a header-dependent responder answers the corrected reads; the compatibility variant still sends Accept only', async t => {
    // Source-shaped: this responder fails any GET that declares a JSON body type.
    const {f, seen} = fixture(t, s => lower(s.headers).includes('content-type')
        ? new Response('<html>BODY-SENTINEL</html>', {status: 500, headers: {'content-type': 'text/html'}})
        : s.path.endsWith('/userDetails') ? json(member) : json(signedIn));
    const document = await f.pin();
    for (const endpoint of ['marriott.session', 'marriott.identity', 'marriott.session-plain'] as const) {
        const r = await f.execute('fetch.read', {document, endpoint, input: {}, salt});
        assert.equal(fact(r, 'http.status'), 200, endpoint); assert.equal(fact(r, 'response.mime'), 'json', endpoint);
        assert.doesNotMatch(JSON.stringify(r), SENTINEL);
    }
    assert.deepEqual(seen.map(s => s.headers), [{}, {}, {accept: 'application/json'}]);
});

test('500-independent controls: a server error or a 401 is reported as such whatever the headers', async t => {
    for (const [status, mime] of [[500, 'html'], [401, 'json']] as const) {
        const {f, seen} = fixture(t, () => status === 500
            ? new Response('<html>BODY-SENTINEL</html>', {status, headers: {'content-type': 'text/html'}})
            : json({error: 'SENTINEL'}, status));
        const document = await f.pin();
        for (const endpoint of ['marriott.session', 'marriott.identity'] as const) {
            const r = await f.execute('fetch.read', {document, endpoint, input: {}, salt});
            assert.equal(fact(r, 'http.status'), status, endpoint); assert.equal(fact(r, 'response.mime'), mime, endpoint);
            assert.doesNotMatch(JSON.stringify(r), SENTINEL);
        }
        assert.deepEqual(seen.map(s => s.headers), [{}, {}]);
    }
});

test('only the two Marriott account GETs changed: every other endpoint keeps its registered headers', () => {
    const jsonPair = {accept: 'application/json', 'content-type': 'application/json'};
    const hiltonGraph = {accept: 'application/json; charset=utf-8', 'content-type': 'application/json; charset=utf-8', 'dx-platform': 'web'};
    const expected: Record<string, Record<string, string>> = {
        'hilton.guest': hiltonGraph, 'hilton.catalog': hiltonGraph, 'hilton.availability': hiltonGraph, 'hilton.rooms': hiltonGraph, 'hilton.payment': hiltonGraph,
        'hilton.login-observer': jsonPair, 'ihg.destinations': jsonPair, 'ihg.redirect': jsonPair, 'ihg.catalog': jsonPair, 'ihg.offers': jsonPair,
        'marriott.session': {}, 'marriott.identity': {}, 'marriott.session-plain': {accept: 'application/json'}, 'marriott.login-observer': jsonPair,
    };
    assert.deepEqual(Object.fromEntries(Object.entries(endpoints).map(([id, rule]) => [id, {...rule.headers}])), expected);
    // Apart from headers, the session variants are the same registered read.
    const {headers: _a, ...session} = endpoints['marriott.session'], {headers: _b, ...plain} = endpoints['marriott.session-plain'];
    assert.deepEqual(plain, session);
    for (const id of ['marriott.session', 'marriott.identity'] as const) {
        const rule = endpoints[id];
        assert.deepEqual([rule.method, rule.mode, rule.credentials, rule.redirect, rule.cache], ['GET', 'fetch', 'include', 'error', 'no-store']);
    }
});
