// Marriott N1b: the classified account-auth network observer
// (capture/marriott-login.ts). Synthetic JSDOM page only; the observer runs
// as its generator-canonical text inside the page realm, as Chrome injects it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM, VirtualConsole} from 'jsdom';
import {generate, manifest} from '../generate-hotel-primitives.mjs';
import {marriottLoginClasses, marriottLoginObserverFacts, marriottLoginObserverValues} from '../src/hotel/connector/primitives/capture/marriott-login.js';

const source = 'src/hotel/connector/primitives/capture/marriott-login.ts';
// Registration as N1d would do it, checked against the network kind's global allowlist.
const kinds = {...manifest, network: {...manifest.network,
    entries: {...manifest.network.entries, marriottLoginObservation: {source, export: 'marriottLoginObservation'}},
    providers: {...manifest.network.providers, marriott: 'marriottLoginObservation'}}};
const observerText = generate({kinds, verify: true} as any).entries.marriottLoginObservation!.text;

const SECRET = 'synthetic-password-SENTINEL', MEMBER = '000123-MEMBER-SENTINEL', KEY = 'PUBLIC-KEY-SENTINEL', OTHER = 'TRANSFORMED-SENTINEL';
const sentinels = /SENTINEL/;
const base = 'https://www.marriott.com';
const ud = `${base}/mi/phoenix-account-auth/v2/userDetails`, other = `${base}/mi/phoenix-account-auth/v1/signIn`;
const form = `<form id="f" method="post" action="/mi/phoenix-account-auth/v1/native"><input type="text" id="u" disabled><input type="password" id="p"><button>Sign In</button></form>`;

class FakeXHR extends EventTarget {
    m = ''; u = ''; body: unknown; status = 0; responseType = ''; responseText = ''; response: unknown = null; headers: Record<string, string> = {};
    open(m: string, u: string) { this.m = m; this.u = u; }
    send(body?: unknown) { this.body = body; }
    getResponseHeader(name: string) { return this.headers[name.toLowerCase()] ?? null; }
    finish(status: number, text = '', type = 'application/json', event = 'loadend') { this.status = status; this.responseText = text; this.headers = {'content-type': type}; if (event !== 'loadend') this.dispatchEvent(new Event(event)); this.dispatchEvent(new Event('loadend')); }
}

function page(path = '/sign-in.mi') {
    const dom = new JSDOM(`<!doctype html><html><body>${form}</body></html>`, {url: base + path, runScripts: 'outside-only', virtualConsole: new VirtualConsole()});
    const win = dom.window as unknown as Window & typeof globalThis & Record<string, any>;
    Object.assign(win, {TextEncoder, TextDecoder});
    const calls: {input: unknown; init: unknown; self: unknown}[] = [];
    let respond: (input: unknown, init: any) => Promise<Response> = async () => new Response('{}', {status: 200, headers: {'content-type': 'application/json'}});
    const originalFetch = function(this: unknown, input: unknown, init: unknown) { calls.push({input, init, self: this}); return respond(input, init); };
    win.fetch = originalFetch as any;
    win.XMLHttpRequest = FakeXHR as any;
    const originalOpen = FakeXHR.prototype.open, originalSend = FakeXHR.prototype.send;
    const getter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
    getter.call(win.document.getElementById('u'), MEMBER); getter.call(win.document.getElementById('p'), SECRET);
    const run = win.eval('(' + observerText + ')') as (r: unknown) => any;
    const key = 'k1';
    const call = (action: string, expiresAt = Date.now() + 5000) => JSON.parse(JSON.stringify(run({action, key, href: win.location.href, expiresAt})));
    return {dom, win, calls, originalFetch, originalOpen, originalSend, call, setRespond: (f: typeof respond) => { respond = f; }, run};
}
const facts = (r: any) => Object.fromEntries(r.result.facts.map((f: any) => [f.id, f.value]));
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const valueKey = (id: string) => id === 'login.userdetails-response-status' ? 'response-status' : id.startsWith('login.') && marriottLoginClasses.some(c => id.startsWith(`login.${c}-`)) ? id.slice(id.lastIndexOf('-') + 1) : id.slice('login.'.length);
function checked(r: any) {
    assert.equal(r.ok, true);
    assert.doesNotMatch(JSON.stringify(r), sentinels);
    assert.deepEqual(r.result.facts.map((f: any) => f.id), [...marriottLoginObserverFacts]);
    for (const f of r.result.facts) assert.ok(marriottLoginObserverValues[valueKey(f.id)]!.includes(f.value), `${f.id}=${f.value}`);
    assert.equal(r.result.result, null);
    return facts(r);
}

test('generator accepts the observer under the network global allowlist', () => {
    assert.match(observerText, /^function marriottLoginObservation\(/);
    assert.ok(marriottLoginObserverFacts.length <= 32);
});

test('fetch userDetails success: metadata, known status and key presence only; the site gets its own promise and body', async () => {
    const p = page();
    p.setRespond(async () => new Response(JSON.stringify({status: 'SUCCESS', memberNumber: MEMBER, pwdPublicKey: KEY}), {status: 200, headers: {'content-type': 'application/json'}}));
    assert.deepEqual(p.call('start').ok, true);
    const before = checked(p.call('read'));
    assert.equal(before['login.path-class'], 'none'); assert.equal(before['login.userdetails-count'], 'none'); assert.equal(before['login.identifier'], 'none');
    const init = {method: 'GET', credentials: 'include'};
    const promise = p.win.fetch(ud, init as any);
    assert.equal(p.calls.length, 1); assert.equal(p.calls[0]!.input, ud); assert.equal(p.calls[0]!.init, init);
    const pending = checked(p.call('read'));
    assert.equal(pending['login.userdetails-outcome'], 'pending'); assert.equal(pending['login.userdetails-response-status'], 'pending');
    const body = await (await promise).json();
    assert.equal(body.memberNumber, MEMBER);
    await settle();
    const r = checked(p.call('read'));
    assert.deepEqual([r['login.path-class'], r['login.userdetails-count'], r['login.userdetails-method'], r['login.userdetails-transport'], r['login.userdetails-outcome'], r['login.userdetails-http'], r['login.userdetails-mime'], r['login.userdetails-response-status'], r['login.public-key']],
        ['userdetails', 'one', 'get', 'fetch', 'response', '2xx', 'json', 'success', 'true']);
    assert.equal(r['login.other-auth-count'], 'none'); assert.equal(r['login.identifier'], 'none'); assert.equal(r['login.password'], 'none');
    checked(p.call('stop'));
    assert.equal(p.win.fetch, p.originalFetch);
});

test('userDetails anonymous/other, 5xx HTML and 401 classify without login semantics', async () => {
    for (const [status, text, type, expected] of [
        [200, JSON.stringify({status: 'other', pwdPublicKey: ''}), 'application/json', ['2xx', 'json', 'other', 'false']],
        [200, JSON.stringify({memberNumber: MEMBER}), 'application/json; charset=utf-8', ['2xx', 'json', 'absent', 'false']],
        [500, '<html>error</html>', 'text/html', ['5xx', 'html', 'unknown', 'unknown']],
        [401, '', 'application/json', ['401', 'empty', 'unknown', 'unknown']],
        [503, 'down', 'text/plain', ['5xx', 'text', 'unknown', 'unknown']],
    ] as const) {
        const p = page();
        p.setRespond(async () => new Response(text === '' ? null : text, {status, headers: {'content-type': type}}));
        p.call('start'); await p.win.fetch(ud); await settle();
        const r = checked(p.call('stop'));
        assert.deepEqual([r['login.userdetails-http'], r['login.userdetails-mime'], r['login.userdetails-response-status'], r['login.public-key']], expected, String(status));
        assert.ok(!Object.values(r).includes('accepted'));
    }
});

test('other account-auth 200 POST: body fields classified privately, never login accepted', async () => {
    const p = page();
    p.setRespond(async () => new Response(JSON.stringify({status: 'success', key: KEY}), {status: 200, headers: {'content-type': 'application/json'}}));
    p.call('start');
    await p.win.fetch(other, {method: 'POST', body: JSON.stringify({userID: MEMBER, password: SECRET, rememberMe: true})});
    await settle();
    let r = checked(p.call('read'));
    assert.deepEqual([r['login.path-class'], r['login.other-auth-count'], r['login.other-auth-method'], r['login.other-auth-outcome'], r['login.other-auth-http'], r['login.other-auth-mime']], ['other-account-auth', 'one', 'post', 'response', '2xx', 'json']);
    assert.deepEqual([r['login.identifier'], r['login.password'], r['login.preprocessing'], r['login.public-key']], ['equal', 'equal', 'unknown', 'unknown']);
    assert.equal(r['login.userdetails-count'], 'none');
    // A transformed password and a different identifier (nested recognized fields).
    await p.win.fetch(other, {method: 'POST', body: JSON.stringify({credentials: {username: 'someone-else', encryptedPassword: OTHER}})});
    await settle();
    r = checked(p.call('read'));
    assert.deepEqual([r['login.other-auth-count'], r['login.identifier'], r['login.password'], r['login.preprocessing']], ['many', 'different', 'transformed', 'observed']);
    // Unrecognized fields stay absent; an unparseable body is unknown.
    await p.win.fetch(other, {method: 'POST', body: JSON.stringify({a: 1})}); await settle();
    r = checked(p.call('read')); assert.deepEqual([r['login.identifier'], r['login.password']], ['absent', 'absent']);
    await p.win.fetch(other, {method: 'POST', body: 'userID=x&password=y'}); await settle();
    r = checked(p.call('read')); assert.deepEqual([r['login.identifier'], r['login.password']], ['unknown', 'unknown']);
    const fd = new p.win.FormData(); fd.append('password', SECRET);
    await p.win.fetch(other, {method: 'POST', body: fd}); await settle();
    r = checked(p.call('read')); assert.deepEqual([r['login.identifier'], r['login.password']], ['absent', 'equal']);
    assert.ok(!Object.values(r).includes('accepted'));
    checked(p.call('stop'));
});

test('fetch network error keeps the original rejection; 403/429 and query paths classify', async () => {
    const p = page();
    const failure = new Error('site failure');
    p.setRespond(async () => { throw failure; });
    p.call('start');
    await assert.rejects(p.win.fetch(other, {method: 'POST'}), e => e === failure);
    await settle();
    let r = checked(p.call('read'));
    assert.deepEqual([r['login.other-auth-outcome'], r['login.other-auth-http'], r['login.other-auth-mime'], r['login.identifier']], ['network-error', 'none', 'none', 'unknown']);
    for (const [status, http] of [[403, '403'], [429, '429'], [404, '4xx'], [302, '3xx']] as const) {
        p.setRespond(async () => new Response('x', {status, headers: {'content-type': 'text/plain'}}));
        await p.win.fetch(other + '?x=1');
        await settle();
        r = checked(p.call('read'));
        assert.deepEqual([r['login.path-class'], r['login.unknown-http'], r['login.unknown-mime']], ['unknown', http, 'text']);
    }
    assert.equal(r['login.unknown-count'], 'many');
    checked(p.call('stop'));
});

test('out-of-prefix traffic is not captured', async () => {
    const p = page();
    p.call('start');
    for (const url of [`${base}/mi/phoenix-gateway/session`, `${base}/sign-in.mi`, 'https://other.example/mi/phoenix-account-auth/v2/userDetails', `${base}/mi/phoenix-account-authx/v1`]) await p.win.fetch(url, {method: 'POST', body: JSON.stringify({password: OTHER})});
    const x = new p.win.XMLHttpRequest() as unknown as FakeXHR; x.open('POST', `${base}/mi/phoenix-gateway/session`); x.send('{}'); x.finish(200, '{}');
    await settle();
    const r = checked(p.call('stop'));
    for (const c of marriottLoginClasses) assert.equal(r[`login.${c}-count`], 'none');
    assert.equal(r['login.path-class'], 'none'); assert.equal(r['login.password'], 'none');
    assert.equal(p.calls.length, 4);
});

test('XHR success, failure and timeout; wrappers pass the same arguments through', async () => {
    const p = page();
    p.call('start');
    const a = new p.win.XMLHttpRequest() as unknown as FakeXHR;
    a.open('GET', ud); a.send();
    assert.equal(a.m, 'GET'); assert.equal(a.u, ud);
    assert.equal(checked(p.call('read'))['login.userdetails-outcome'], 'pending');
    a.finish(200, JSON.stringify({status: 'success', pwdPublicKey: KEY}));
    let r = checked(p.call('read'));
    assert.deepEqual([r['login.userdetails-transport'], r['login.userdetails-outcome'], r['login.userdetails-http'], r['login.userdetails-mime'], r['login.userdetails-response-status'], r['login.public-key']], ['xhr', 'response', '2xx', 'json', 'success', 'true']);
    const b = new p.win.XMLHttpRequest() as unknown as FakeXHR;
    const body = JSON.stringify({email: MEMBER, pwd: SECRET});
    b.open('POST', other); b.send(body); assert.equal(b.body, body);
    b.finish(401, '<p>no</p>', 'text/html');
    r = checked(p.call('read'));
    assert.deepEqual([r['login.other-auth-transport'], r['login.other-auth-http'], r['login.other-auth-mime'], r['login.identifier'], r['login.password']], ['xhr', '401', 'html', 'equal', 'equal']);
    const c = new p.win.XMLHttpRequest() as unknown as FakeXHR; c.open('POST', other); c.send(); c.finish(0, '', '', 'error');
    assert.equal(checked(p.call('read'))['login.other-auth-outcome'], 'network-error');
    const d = new p.win.XMLHttpRequest() as unknown as FakeXHR; d.open('POST', other); d.send(); d.finish(0, '', '', 'timeout');
    assert.equal(checked(p.call('read'))['login.other-auth-outcome'], 'timeout');
    checked(p.call('stop'));
    assert.equal(FakeXHR.prototype.open, p.originalOpen); assert.equal(FakeXHR.prototype.send, p.originalSend);
});

test('native form submission is a navigation; page departure without a response is observation-lost', async () => {
    const p = page();
    p.setRespond(() => new Promise(() => {}));
    p.call('start');
    const f = p.win.document.getElementById('f')!;
    f.addEventListener('submit', e => e.preventDefault(), {once: true});
    f.dispatchEvent(new p.win.Event('submit', {bubbles: true, cancelable: true}));
    assert.equal(checked(p.call('read'))['login.other-auth-count'], 'none', 'a site-handled submit is not a navigation');
    f.dispatchEvent(new p.win.Event('submit', {bubbles: true, cancelable: true}));
    void p.win.fetch(ud);
    let r = checked(p.call('read'));
    assert.deepEqual([r['login.other-auth-transport'], r['login.other-auth-method'], r['login.other-auth-outcome'], r['login.userdetails-outcome']], ['navigation', 'post', 'pending', 'pending']);
    p.win.dispatchEvent(new p.win.Event('pagehide'));
    r = checked(p.call('read'));
    assert.deepEqual([r['login.other-auth-outcome'], r['login.userdetails-outcome'], r['login.userdetails-response-status'], r['login.window']], ['observation-lost', 'observation-lost', 'none', 'observation-lost']);
    checked(p.call('stop'));
});

test('native submission uses the submitter formaction and formmethod overrides, as N1a resolves them', () => {
    const cases: [string, Record<string, string>, Record<string, string>, Record<string, string>][] = [
        // Positive: an off-prefix GET form whose submitter targets account-auth with POST.
        ['positive', {action: '/sign-in.mi', method: 'get'}, {formaction: '/mi/phoenix-account-auth/v1/native', formmethod: 'post'}, {'login.other-auth-count': 'one', 'login.other-auth-method': 'post', 'login.other-auth-transport': 'navigation'}],
        // Negative: an account-auth form whose submitter leaves the prefix is not counted.
        ['negative', {action: '/mi/phoenix-account-auth/v1/native', method: 'post'}, {formaction: '/sign-in.mi'}, {'login.other-auth-count': 'none', 'login.unknown-count': 'none', 'login.path-class': 'none'}],
        // Method-only override keeps the form action.
        ['method-only', {action: '/mi/phoenix-account-auth/v1/native', method: 'post'}, {formmethod: 'GET'}, {'login.other-auth-count': 'one', 'login.other-auth-method': 'get'}],
        // An unrecognized override keyword is get, and an empty formaction is the document URL (off-prefix).
        ['bogus-method', {action: '/mi/phoenix-account-auth/v1/native', method: 'post'}, {formmethod: 'bogus'}, {'login.other-auth-method': 'get'}],
        ['empty-action', {action: '/mi/phoenix-account-auth/v1/native', method: 'post'}, {formaction: ''}, {'login.other-auth-count': 'none'}],
        // A submitter without overrides keeps the form's own action and method.
        ['no-override', {action: '/mi/phoenix-account-auth/v1/native', method: 'post'}, {}, {'login.other-auth-count': 'one', 'login.other-auth-method': 'post'}],
    ];
    for (const [name, formAttrs, buttonAttrs, expected] of cases) {
        const p = page();
        const f = p.win.document.getElementById('f')!, button = f.querySelector('button')!;
        for (const [k, v] of Object.entries(formAttrs)) f.setAttribute(k, v);
        for (const [k, v] of Object.entries(buttonAttrs)) button.setAttribute(k, v);
        p.call('start');
        f.dispatchEvent(new p.win.SubmitEvent('submit', {bubbles: true, cancelable: true, submitter: button}));
        const r = checked(p.call('read'));
        for (const [k, v] of Object.entries(expected)) assert.equal(r[k], v, `${name} ${k}`);
        checked(p.call('stop'));
    }
});

test('departure with no captured request is observation-lost without inventing a request', () => {
    const p = page();
    p.call('start');
    assert.equal(checked(p.call('read'))['login.window'], 'intact');
    p.win.dispatchEvent(new p.win.Event('pagehide'));
    const r = checked(p.call('read'));
    assert.equal(r['login.window'], 'observation-lost'); assert.equal(r['login.path-class'], 'none');
    for (const c of marriottLoginClasses) { assert.equal(r[`login.${c}-count`], 'none', c); assert.equal(r[`login.${c}-outcome`], 'none', c); assert.equal(r[`login.${c}-transport`], 'none', c); }
    checked(p.call('stop'));
});

test('expiry marks pending requests timeout and removes the wrappers', async () => {
    const p = page();
    p.setRespond(() => new Promise(() => {}));
    p.call('start', Date.now() + 40);
    void p.win.fetch(other, {method: 'POST'});
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(p.win.fetch, p.originalFetch);
    assert.equal(FakeXHR.prototype.open, p.originalOpen);
    const r = checked(p.call('read'));
    assert.equal(r['login.other-auth-outcome'], 'timeout');
    p.setRespond(async () => new Response('{}'));
    await p.win.fetch(other, {}); // after expiry: unobserved
    assert.equal(checked(p.call('stop'))['login.other-auth-count'], 'one');
});

test('one observer per document, request bounds, handle and document checks', async () => {
    const p = page();
    assert.equal(p.call('start', Date.now() + 60000).code, 'invalid-input');
    assert.equal(p.call('read').code, 'stale-handle');
    assert.equal(p.call('start').ok, true);
    assert.equal(p.call('start').code, 'invalid-input');
    assert.equal(JSON.parse(JSON.stringify(p.run({action: 'start', key: 'k2', href: p.win.location.href, expiresAt: Date.now() + 5000}))).code, 'unauthorized-action');
    assert.equal(JSON.parse(JSON.stringify(p.run({action: 'read', key: 'k1', href: base + '/elsewhere', expiresAt: Date.now() + 5000}))).code, 'document-changed');
    checked(p.call('stop'));
    assert.equal(p.call('read').code, 'stale-handle');
    assert.equal(p.win.fetch, p.originalFetch);
    const q = new JSDOM('<p>x</p>', {url: 'https://www.hilton.com/en/', runScripts: 'outside-only'}).window as any;
    assert.equal(q.eval('(' + observerText + ')')({action: 'start', key: 'k', href: q.location.href, expiresAt: Date.now() + 5000}).code, 'document-changed');
});

test('more than 64 requests mark the observation incomplete', async () => {
    const p = page();
    p.call('start');
    for (let i = 0; i < 66; i++) await p.win.fetch(ud);
    await settle();
    const r = p.call('stop');
    assert.equal(r.result.complete, false); assert.equal(r.result.limit, 'rows');
    assert.equal(facts(r)['login.userdetails-count'], 'many');
});

test('N4 login.pending reports any outstanding request, even when a newer one of the same class answered', async () => {
    const p = page();
    let release: () => void = () => undefined;
    p.setRespond(async (_input, init) => {
        if (init?.method === 'POST') await new Promise<void>(resolve => { release = resolve; });
        return new Response('{}', {status: 200, headers: {'content-type': 'application/json'}});
    });
    p.call('start');
    assert.equal(checked(p.call('read'))['login.pending'], 'no');
    await p.win.fetch(other); await settle();
    const post = p.win.fetch(other, {method: 'POST', body: '{}'}); await settle();
    assert.equal(checked(p.call('read'))['login.pending'], 'yes');
    await p.win.fetch(other); await settle();
    const r = checked(p.call('read'));
    assert.deepEqual([r['login.other-auth-outcome'], r['login.pending']], ['response', 'yes'], 'the newest outcome alone would hide the pending POST');
    release(); await post; await settle();
    assert.equal(checked(p.call('read'))['login.pending'], 'no');
    p.call('stop');
});
