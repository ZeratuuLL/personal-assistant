import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {webcrypto} from 'node:crypto';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {HotelFixedSubmission} from '../src/hotel/connector/credentials/submission.js';
import {hiltonCredentialPage, hiltonCredentialSubmit} from '../src/hotel/connector/credentials/hilton-page.js';
import {ihgCredentialPage} from '../src/hotel/connector/credentials/ihg-page.js';
import {hiltonRecoveryObserver} from '../src/hotel/providers/hilton/recovery-page.js';
import {marriottLoginControlsPage, marriottRecoveryPage} from '../src/hotel/providers/marriott/account-page.js';
import type {ExecutionContext} from '../src/hotel/connector/transport/session.js';
import type {HotelBrowserApi} from '../src/hotel/runtime.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
const sources = new Map<Function, string>([
    [hiltonRecoveryObserver, serializeHotelPage(new URL('../src/hotel/providers/hilton/recovery-page.ts', import.meta.url), 'hiltonRecoveryObserver')],
    [hiltonCredentialPage, serializeHotelPage(new URL('../src/hotel/connector/credentials/hilton-page.ts', import.meta.url), 'hiltonCredentialPage')],
    [hiltonCredentialSubmit, serializeHotelPage(new URL('../src/hotel/connector/credentials/hilton-page.ts', import.meta.url), 'hiltonCredentialSubmit')],
    [ihgCredentialPage, serializeHotelPage(new URL('../src/hotel/connector/credentials/ihg-page.ts', import.meta.url), 'ihgCredentialPage')],
    [marriottRecoveryPage, serializeHotelPage(new URL('../src/hotel/providers/marriott/account-page.ts', import.meta.url), 'marriottRecoveryPage')],
    [marriottLoginControlsPage, serializeHotelPage(new URL('../src/hotel/providers/marriott/account-page.ts', import.meta.url), 'marriottLoginControlsPage')],
]);
const urls = {hilton: 'https://www.hilton.com/en/hilton-honors/login/', ihg: 'https://www.ihg.com/hotels/us/en/reservation', marriott: 'https://www.marriott.com/sign-in.mi'};
const forms = {
    hilton: '<form><input name="username" type="text"><input name="password" type="password"><button type="submit">Sign In</button></form>',
    ihg: '<form id="gigya-login-form"><input name="username" type="text"><input name="password" type="password"><input type="submit" value="Sign In"></form>',
    marriott: '<form><input type="text"><input type="password"><button type="submit" disabled>Sign In</button></form>',
};
function fixture(provider: keyof typeof urls, html = forms[provider]) {
    const dom = new JSDOM(html, {url: urls[provider], runScripts: 'outside-only'}), w = dom.window;
    w.HTMLElement.prototype.getClientRects = function() {return this.closest('[hidden]') ? [] : [{}] as any;};
    // As in Chrome's isolated world: Web Crypto and the encoders.
    Object.defineProperty(w, 'crypto', {configurable: true, value: webcrypto}); Object.assign(w, {TextEncoder});
    const form = w.document.querySelector('form') as any;
    if (form && provider === 'hilton') {
        form.__reactProps$fixture = {onSubmit() {}};
        w.fetch = async () => {
            const response = new Response(JSON.stringify({status: 'CONTINUE', data: {userInfo: {hhonorsNumber: '12345678'}}}), {headers: {'content-type': 'application/json'}});
            Object.defineProperty(response, 'url', {value: urls.hilton.replace('hilton-honors/login/', 'auth2/api/guest/login/fixture/')});
            return response;
        };
        form.addEventListener('submit', () => {void w.fetch('/en/auth2/api/guest/login/fixture/', {method: 'POST'});});
    }
    if (provider === 'ihg') (w as any).gigya = {accounts: {login() {}}};
    let clicks = 0;
    w.document.addEventListener('submit', event => {event.preventDefault();});
    w.document.addEventListener('click', () => {clicks++;});
    const controller = new AbortController();
    const context: ExecutionContext = {owner: {clientId: randomHex(), operationId: randomHex(), epoch: randomHex()}, provider, deadline: Date.now() + 30000, signal: controller.signal,
        bindHandle() {}, capture() {}, retainPrivateBytes() {}, async report429() {}};
    const calls: {name: string; args: any[]}[] = [];
    const pin = {tabId: 1, chromeDocument: 'chrome-document', href: urls[provider]};
    const api = {permissions: {contains: async () => true}, tabs: {get: async () => ({url: pin.href})}, scripting: {async executeScript(options: any) {
        assert.deepEqual(options.target, {tabId: pin.tabId, documentIds: [pin.chromeDocument]});
        calls.push({name: options.func.name, args: structuredClone(options.args)});
        const fn: any = w.eval('(' + sources.get(options.func) + ')');
        return [{documentId: pin.chromeDocument, result: await fn(...structuredClone(options.args))}];
    }}} as unknown as HotelBrowserApi;
    const fixed = new HotelFixedSubmission(api, {credentialDocument: async (_handle, _context, run) => run(pin)});
    const submit = () => fixed.submit({kind: 'document', id: randomHex()}, {username: 'synthetic-user', password: 'synthetic-pass'}, context);
    return {w, form, pin, api, context, controller, calls, submit, fixed, clicks: () => clicks, close: () => w.close()};
}

test('G6 Hilton uses only the existing combined form, native setters and one validated MAIN submit', async () => {
    const f = fixture('hilton');
    try {
        assert.equal(await f.submit(), 'submitted'); assert.equal(f.clicks(), 1);
        assert.deepEqual(f.calls.filter((c,i,all) => c.args[0] !== 'read' || all.findIndex(p => p.args[0] === 'read') === i).map(c => [c.name, c.args[0]]), [['hiltonCredentialPage', 'inspect'], ['hiltonRecoveryObserver', 'install'], ['hiltonCredentialPage', 'fill'], ['hiltonCredentialSubmit', 'check'], ['hiltonCredentialSubmit', 'submit'], ['hiltonRecoveryObserver', 'read'], ['hiltonRecoveryObserver', 'stop']]);
    } finally {f.close();}
    for (const html of [forms.hilton.replace('<input name="password" type="password">', ''), forms.hilton.replace('<form>', '<form action="https://foreign.example/">')]) {
        const f = fixture('hilton', html); try {assert.equal(await f.submit(), 'not-submitted'); assert.equal(f.clicks(), 0);} finally {f.close();}
    }
});

test('IHG records its real stage boundaries: submit once dispatched, done on completion', async () => {
    const ok = fixture('ihg'); try {assert.equal(await ok.submit(), 'submitted'); assert.equal(ok.fixed.lastStage, 'done');} finally {ok.close();}
    const lost = fixture('ihg'); try {
        const run = lost.api.scripting.executeScript.bind(lost.api.scripting);
        (lost.api.scripting as any).executeScript = async (options: any) => { if (options.args[1] === 'fill-submit') throw new Error('lost reply'); return run(options); };
        assert.equal(await lost.submit(), 'unknown'); assert.equal(lost.fixed.lastStage, 'submit');
    } finally {lost.close();}
});

test('G6 IHG fixed native form and fixed Gigya alternative each dispatch once; ambiguous surfaces never fall through', async () => {
    const native = fixture('ihg'); try {assert.equal(await native.submit(), 'submitted'); assert.equal(native.clicks(), 1);} finally {native.close();}
    for (const html of ['<main></main>', '<form id="other"><input type="password"></form>']) {
        const f = fixture('ihg', html); let count = 0, payload: any;
        (f.w as any).gigya.accounts.login = (p: any) => {count++; payload = p; p.callback({errorCode: 0});};
        try {assert.equal(await f.submit(), html.startsWith('<main') ? 'submitted' : 'unknown'); assert.equal(count, html.startsWith('<main') ? 1 : 0); if (payload) assert.equal(payload.password, '');} finally {f.close();}
    }
});

test('G6 Marriott waits for the same button to enable and respects one absolute expiry including delayed injection', async () => {
    const f = fixture('marriott'), button = f.w.document.querySelector('button')!;
    try {
        setTimeout(() => {button.disabled = false;}, 150);
        assert.equal(await f.submit(), 'submitted'); assert.equal(f.clicks(), 1);
        // N4: the held fill, the MAIN-world control read, then the single click, all under one expiry and key.
        assert.deepEqual(f.calls.map(c => [c.name, c.args[1]]), [['marriottRecoveryPage', 'fill'], ['marriottLoginControlsPage', undefined], ['marriottRecoveryPage', 'submit']]);
        const [fill, , submit] = f.calls; assert.ok(fill!.args[3] <= f.context.deadline); assert.equal(submit!.args[3], fill!.args[3]); assert.equal(submit!.args[4], fill!.args[4]);
        assert.equal(f.fixed.lastStage, 'done');
    } finally {f.close();}
    const late = fixture('marriott');
    try {
        const raw: any = late.w.eval('(' + sources.get(marriottRecoveryPage) + ')');
        assert.equal(await raw(late.pin.href, 'fill-submit', {username: 'u', password: 'p'}, Date.now() - 1), 'unknown-page');
        assert.equal(late.clicks(), 0); assert.equal((late.w.document.querySelector('input') as HTMLInputElement).value, '');
    } finally {late.close();}
    const replaced = fixture('marriott');
    try {
        setTimeout(() => {replaced.w.document.querySelector('button')!.outerHTML = '<button type="submit">Sign In</button>';}, 50);
        // The fill refused before any click: definitely not submitted, recorded at the fill.
        assert.equal(await replaced.submit(), 'not-submitted'); assert.equal(replaced.clicks(), 0); assert.equal(replaced.fixed.lastStage, 'fill');
    } finally {replaced.close();}
});

/** The site's React props on an input: registered (tracks the DOM value) or not. */
function react(input: HTMLInputElement, registers: () => boolean) {
    const props: {onChange(): void; value: string} = {onChange() {}, value: input.value};
    (input as any).__reactProps$fixture = props;
    input.addEventListener('input', () => { if (registers()) props.value = input.value; });
    return props;
}
const filledValues = (f: ReturnType<typeof fixture>) => [...f.w.document.querySelectorAll('input')].map(input => (input as HTMLInputElement).value);

test('N4 Marriott: a confirmed controlled-value mismatch prevents the click and clears the held fill', async () => {
    const f = fixture('marriott'), [username, password] = [...f.w.document.querySelectorAll('input')] as HTMLInputElement[];
    f.w.document.querySelector('button')!.disabled = false;
    react(username!, () => true); react(password!, () => false);
    try {
        assert.equal(await f.submit(), 'not-submitted'); assert.equal(f.clicks(), 0);
        assert.equal(f.fixed.lastStage, 'readiness');
        assert.deepEqual(filledValues(f), ['', '']);
        assert.ok(f.calls.some(c => c.name === 'marriottRecoveryPage' && c.args[1] === 'clear' && c.args[2] === null), 'cleared without a credential');
        assert.equal(f.calls.some(c => c.args[1] === 'submit'), false);
    } finally {f.close();}
});
test('N4 Marriott: absent React internals alone do not veto; a delayed registration still clicks once', async () => {
    const unknown = fixture('marriott'); unknown.w.document.querySelector('button')!.disabled = false;
    try { assert.equal(await unknown.submit(), 'submitted'); assert.equal(unknown.clicks(), 1); } finally {unknown.close();}
    const delayed = fixture('marriott'), [username, password] = [...delayed.w.document.querySelectorAll('input')] as HTMLInputElement[];
    delayed.w.document.querySelector('button')!.disabled = false;
    react(username!, () => true);
    const props = react(password!, () => false);
    password!.addEventListener('input', () => { setTimeout(() => { props.value = password!.value; }, 250); });
    try {
        assert.equal(await delayed.submit(), 'submitted'); assert.equal(delayed.clicks(), 1);
        assert.ok(delayed.calls.filter(c => c.name === 'marriottLoginControlsPage').length > 1);
    } finally {delayed.close();}
});
test('N4 Marriott: a control read delayed past the expiry cannot click late, and the fill is cleared', async () => {
    const f = fixture('marriott'), execute = f.api.scripting.executeScript.bind(f.api.scripting);
    f.w.document.querySelector('button')!.disabled = false;
    f.api.scripting.executeScript = async options => {
        const result = await execute(options);
        if (options.func === marriottLoginControlsPage) await new Promise(resolve => setTimeout(resolve, 3600));
        return result;
    };
    try {
        assert.equal(await f.submit(), 'not-submitted'); assert.equal(f.clicks(), 0);
        await new Promise(resolve => setTimeout(resolve, 100)); assert.equal(f.clicks(), 0, 'no late click');
        assert.deepEqual(filledValues(f), ['', '']);
    } finally {f.close();}
});
test('N4 Marriott: cancellation between the fill and the click clears the hold and never clicks', async () => {
    const f = fixture('marriott'), execute = f.api.scripting.executeScript.bind(f.api.scripting);
    f.w.document.querySelector('button')!.disabled = false;
    f.api.scripting.executeScript = async options => { const result = await execute(options); if (options.args[1] === 'fill') f.controller.abort(); return result; };
    try {
        assert.equal(await f.submit(), 'not-submitted'); assert.equal(f.clicks(), 0);
        assert.deepEqual(filledValues(f), ['', '']);
        // A late submit with the cleared key finds no hold.
        const raw: any = f.w.eval('(' + sources.get(marriottRecoveryPage) + ')'), fill = f.calls.find(c => c.args[1] === 'fill')!;
        assert.equal(await raw(f.pin.href, 'submit', {username: 'u', password: 'p'}, fill.args[3], fill.args[4]), 'unknown-page'); assert.equal(f.clicks(), 0);
    } finally {f.close();}
});
test('N4 Marriott: a cancellation racing a dispatched submit gives at most one click and unknown', async () => {
    const f = fixture('marriott'), execute = f.api.scripting.executeScript.bind(f.api.scripting);
    f.w.document.querySelector('button')!.disabled = false;
    // The submit injection is already queued when the operation is cancelled; the page call then runs.
    f.api.scripting.executeScript = async options => {
        if (options.args[1] === 'submit') { f.controller.abort(); await new Promise(resolve => setTimeout(resolve, 50)); }
        return execute(options);
    };
    try {
        assert.equal(await f.submit(), 'unknown'); assert.ok(f.clicks() <= 1); assert.equal(f.fixed.lastStage, 'submit');
        assert.equal(f.calls.filter(c => c.args[1] === 'submit').length, 1, 'never replayed');
    } finally {f.close();}
});
test('N4 Marriott: a submit refused at its own tab checks is not dispatched and the hold is cleared', async () => {
    for (const refusal of ['cancelled', 'pending', 'path'] as const) {
        const f = fixture('marriott'), get = f.api.tabs.get.bind(f.api.tabs);
        f.w.document.querySelector('button')!.disabled = false;
        let reads = 0;
        // The third tab read precedes the final submit injection (fill, controls, submit).
        (f.api.tabs as any).get = async (id: number) => {
            const tab = await get(id);
            if (++reads !== 3) return tab;
            if (refusal === 'cancelled') { f.controller.abort(); return tab; }
            return refusal === 'pending' ? {...tab, pendingUrl: 'https://www.marriott.com/'} : {...tab, url: 'https://www.marriott.com/default.mi'};
        };
        try {
            assert.equal(await f.submit(), 'not-submitted', refusal); assert.equal(f.clicks(), 0, refusal);
            assert.equal(f.calls.some(c => c.args[1] === 'submit'), false, refusal);
            assert.ok(f.calls.some(c => c.args[1] === 'clear'), refusal);
            assert.deepEqual(filledValues(f), ['', ''], refusal);
            assert.equal((f.w as any).__hotelMarriottFillV1?.size ?? 0, 0, refusal);
            assert.equal(f.fixed.lastStage, 'readiness', refusal);
        } finally {f.close();}
    }
});
test('N4 re-review: a locked username whose value changes before the click gives zero clicks and unknown', async () => {
    const f = fixture('marriott', '<form><input type="text" readonly value="REMEMBERED_MEMBER"><input type="password"><button type="submit">Sign In</button></form>'), execute = f.api.scripting.executeScript.bind(f.api.scripting);
    const username = f.w.document.querySelector('input') as HTMLInputElement;
    // The site rewrites the readonly field during the MAIN control read; it stays locked.
    f.api.scripting.executeScript = async options => { if (options.func === marriottLoginControlsPage) username.value = 'OTHER_MEMBER'; return execute(options); };
    try {
        assert.equal(await f.submit(), 'unknown'); assert.equal(f.clicks(), 0);
        assert.equal(username.readOnly, true);
    } finally {f.close();}
    // Unchanged, the locked field is submitted once.
    const ok = fixture('marriott', '<form><input type="text" readonly value="REMEMBERED_MEMBER"><input type="password"><button type="submit">Sign In</button></form>');
    try { assert.equal(await ok.submit(), 'submitted'); assert.equal(ok.clicks(), 1); } finally {ok.close();}
});
test('N4 Marriott: a lost reply after the click is unknown, recorded at the submit phase', async () => {
    const f = fixture('marriott'), execute = f.api.scripting.executeScript.bind(f.api.scripting);
    f.w.document.querySelector('button')!.disabled = false;
    f.api.scripting.executeScript = async options => { const result = await execute(options); if (options.args[1] === 'submit') throw new Error('lost reply'); return result; };
    try { assert.equal(await f.submit(), 'unknown'); assert.equal(f.clicks(), 1); assert.equal(f.fixed.lastStage, 'submit'); } finally {f.close();}
});

test('G6 all fixed recipes reject expired work before writing; Hilton and IHG recheck expiry between fields', async () => {
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
        const f = fixture(provider); f.context.deadline = Date.now() - 1;
        try {await assert.rejects(f.submit()); assert.equal(f.clicks(), 0); assert.equal(f.calls.length, 0);} finally {f.close();}
    }
    for (const provider of ['hilton', 'ihg'] as const) {
        const f = fixture(provider); let now = Date.now(); (f.w.Date as any).now = () => now;
        const input = f.w.document.querySelector('input')!; input.addEventListener('input', () => {now += 10000;});
        try {
            const fn: any = f.w.eval('(' + sources.get(provider === 'hilton' ? hiltonCredentialPage : ihgCredentialPage) + ')');
            const secret = {username: 'u', password: 'p'};
            assert.equal(await (provider === 'hilton' ? fn('fill', secret, now + 1000) : fn(f.pin.href, 'fill-submit', secret, now + 1000)), 'unknown-page');
            assert.equal(f.clicks(), 0); assert.equal((f.w.document.querySelector('input[type=password]') as HTMLInputElement).value, '');
        } finally {f.close();}
    }
});

test('G6 Hilton reserves its existing response budget and stops structural readiness failures without another click', async () => {
    const short = fixture('hilton'); short.context.deadline = Date.now() + 16000;
    try {assert.equal(await short.submit(), 'not-submitted'); assert.equal(short.calls.length, 0); assert.equal(short.clicks(), 0);} finally {short.close();}
    const changed = fixture('hilton');
    const password = changed.w.document.querySelector('input[type=password]')!;
    password.addEventListener('input', () => {Object.defineProperty(changed.form, 'requestSubmit', {value() {}, configurable: true});});
    try {
        assert.equal(await changed.submit(), 'not-submitted'); assert.equal(changed.clicks(), 0);
        assert.equal(changed.calls.filter(c => c.name === 'hiltonCredentialSubmit' && c.args[0] === 'check').length, 1);
        assert.equal((password as HTMLInputElement).value, '');
    } finally {changed.close();}
});

test('G6 a delayed Hilton readiness read cannot extend the two-second wait into a late click', async () => {
    const f = fixture('hilton'), execute = f.api.scripting.executeScript.bind(f.api.scripting);
    f.api.scripting.executeScript = async options => {
        const result = await execute(options);
        if (options.func === hiltonCredentialSubmit && options.args[0] === 'check') await new Promise(resolve => setTimeout(resolve, 2050));
        return result;
    };
    try {assert.equal(await f.submit(), 'not-submitted'); assert.equal(f.clicks(), 0); assert.equal((f.w.document.querySelector('input[type=password]') as HTMLInputElement).value, '');}
    finally {f.close();}
});
