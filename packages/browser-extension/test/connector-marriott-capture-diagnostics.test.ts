import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {captureHotelCore} from '../src/hotel/connector/primitives/capture-core.js';
import {marriottCapture} from '../src/hotel/connector/primitives/capture/marriott.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';

// Runs the real core + Marriott hooks, serialized as Chrome receives them, in a
// synthetic page. The diagnostic facts are only emitted for rules that register
// them (N1d), so these specifications register them on a local rule copy.
const href = 'https://www.marriott.com/';
const diagnostic = ['response.mime', 'identity.member-class', 'identity.member-decimal'];
function run(source: 'marriott.session' | 'marriott.identity', reply: {status: number; type?: string | null; body?: string}, rule?: Record<string, unknown>) {
    const dom = new JSDOM('', {url: href, runScripts: 'outside-only'}), win = dom.window as any;
    for (const [k, v] of Object.entries({TextEncoder, TextDecoder, AbortController, ReadableStream, Response, Headers})) Object.assign(win, {[k]: v});
    const seen: {url: string; init: any}[] = [];
    win.fetch = async (url: string, init: any) => { seen.push({url, init}); const headers = new Headers(); if (reply.type !== null) headers.set('content-type', reply.type ?? 'application/json');
        const bytes = new TextEncoder().encode(reply.body ?? '{}'); // a stream body gets no default content-type
        return new Response(new ReadableStream({start(c) { c.enqueue(bytes); c.close(); }}), {status: reply.status, headers}); };
    win.eval('globalThis.__name=f=>f'); // tsx keepNames helper only; Chrome receives esbuild output
    const core = win.eval('(' + captureHotelCore.toString() + ')'), provider = win.eval('(' + marriottCapture.toString() + ')');
    const base = endpoints[source] as any, {input: _i, projection: _p, ...stored} = base;
    const request = {href, origin: 'https://www.marriott.com', deadline: Date.now() + 20000, source, fetch: {rule: {...stored, facts: [...base.facts, ...diagnostic], ...rule}, input: {}, maxBytes: 65536, bindings: []}};
    return core(request, provider, null).then((reply: any) => ({reply, seen}));
}
const facts = (r: any) => Object.fromEntries(r.reply.capture.facts.map((f: any) => [f.id, f.value]));

test('member type and shape become fixed classes without the value', async () => {
    for (const [member, cls, decimal] of [['00123456789', 'string', 'true'], ['ABC-123', 'string', 'false'], ['', 'empty', 'absent'], [null, 'null', 'absent'], [123456789, 'number', 'absent'], [{a: 1}, 'other', 'absent'], ['x'.repeat(65), 'other', 'false'], ['a\nb', 'other', 'false'], [undefined, 'absent', 'absent']] as const) {
        const r = await run('marriott.identity', {status: 200, body: JSON.stringify({status: 'success', memberNumber: member})});
        assert.equal(r.reply.ok, true);
        const f = facts(r);
        assert.equal(f['identity.member-class'], cls, String(member)); assert.equal(f['identity.member-decimal'], decimal, String(member)); assert.equal(f['identity.status'], 'success');
        assert.doesNotMatch(JSON.stringify(r.reply.capture.facts), /00123456789|ABC-123|123456789/);
    }
});

test('MIME class is a fixed enum for JSON, HTML, text, empty, opaque and other responses, including non-JSON 500', async () => {
    for (const [type, cls] of [['application/json', 'json'], ['Application/Problem+JSON; charset=utf-8', 'json'], ['text/html; charset=utf-8', 'html'], ['text/plain', 'text'], [null, 'empty'], ['', 'empty'], ['application/octet-stream', 'opaque'], ['image/png', 'other']] as const) {
        for (const status of [200, 500]) {
            const r = await run('marriott.session', {status, type, body: status === 200 && cls === 'json' ? '{"authenticated":true}' : '<html>PRIVATE-BODY</html>'});
            assert.equal(r.reply.ok, true); const f = facts(r);
            assert.equal(f['response.mime'], cls, `${status} ${type}`); assert.equal(f['http.status'], status);
            assert.doesNotMatch(JSON.stringify(r.reply), /PRIVATE-BODY|charset|Problem/);
            if (status === 500) { assert.equal(f['response.json'], 'absent'); assert.ok(!Object.keys(f).some(k => /^(session|identity)\./.test(k))); }
            if (status === 200 && cls !== 'json') assert.equal(f['response.json'], 'false');
        }
    }
});

test('diagnostic facts are not emitted for rules that do not register them', async () => {
    // N1d registers them on the Marriott endpoints; a rule without them stays silent.
    const unregistered = (endpoints['marriott.identity'] as any).facts.filter((f: string) => !diagnostic.includes(f));
    const r = await run('marriott.identity', {status: 500, type: 'text/html'}, {facts: unregistered});
    assert.ok(!Object.keys(facts(r)).some(k => /^(response\.mime|identity\.member)/.test(k)));
    const ok = await run('marriott.identity', {status: 200, body: '{"status":"success","memberNumber":"1"}'}, {facts: unregistered});
    assert.ok(!Object.keys(facts(ok)).some(k => /^(response\.mime|identity\.member)/.test(k)));
});

test('session GET variant omitting Content-Type changes only that request header', async () => {
    const base = endpoints['marriott.session'] as any;
    const {'content-type': _drop, ...headers} = base.headers;
    const control = await run('marriott.session', {status: 200, body: '{"authenticated":false}'});
    const variant = await run('marriott.session', {status: 200, body: '{"authenticated":false}'}, {headers});
    const [a, b] = [control.seen[0]!, variant.seen[0]!];
    assert.equal(variant.seen.length, 1); assert.equal(a.url, b.url);
    assert.deepEqual(Object.fromEntries(Object.entries(a.init).filter(([k]) => k !== 'headers' && k !== 'signal')), Object.fromEntries(Object.entries(b.init).filter(([k]) => k !== 'headers' && k !== 'signal')));
    assert.equal(b.init.method, 'GET'); assert.equal(b.init.credentials, 'include'); assert.equal(b.init.cache, 'no-store'); assert.equal(b.init.redirect, 'error');
    assert.deepEqual({...a.init.headers}, {accept: 'application/json', 'content-type': 'application/json'});
    assert.deepEqual({...b.init.headers}, {accept: 'application/json'});
    assert.deepEqual(facts(control), facts(variant));
});
