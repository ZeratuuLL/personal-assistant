import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {webcrypto} from 'node:crypto';
import {serializeHotelPage} from './fixtures/hotel-page.js';

// N4: `fill` holds the written controls under a key in the ISOLATED world; one `submit`
// with the same credential, expiry and key clicks at most once; `clear` drops the hold.
const source = serializeHotelPage(new URL('../src/hotel/providers/marriott/account-page.ts', import.meta.url), 'marriottRecoveryPage');
const href = 'https://www.marriott.com/sign-in.mi', key = 'a'.repeat(32);
type Page = (href: string, action: string, credential?: {username: string; password: string} | null, expiry?: number, key?: string) => Promise<string>;
function fixture(html = '<form><input type="text"><input type="password"><button type="submit">Sign In</button></form>') {
    const dom = new JSDOM(html, {url: href, runScripts: 'outside-only'}), w = dom.window;
    w.HTMLElement.prototype.getClientRects = function() { return [{}] as any; };
    // As in Chrome's isolated world: Web Crypto and the encoders.
    Object.defineProperty(w, 'crypto', {configurable: true, value: webcrypto}); Object.assign(w, {TextEncoder});
    let clicks = 0;
    w.document.addEventListener('submit', event => event.preventDefault());
    w.document.querySelector('button')!.addEventListener('click', () => { clicks++; });
    const [username, password] = [...w.document.querySelectorAll('input')] as HTMLInputElement[];
    return {w, username: username!, password: password!, button: w.document.querySelector('button')!, run: w.eval('(' + source + ')') as Page, clicks: () => clicks, close: () => w.close()};
}
const credential = () => ({username: 'synthetic-member', password: 'SYNTHETIC_SECRET'});

test('N4 Marriott fill holds the written form for exactly one submit with the same expiry and key', async () => {
    const f = fixture(), expiry = Date.now() + 3500, value = credential();
    try {
        assert.equal(await f.run(href, 'fill', value, expiry, key), 'filled');
        assert.deepEqual(value, {username: '', password: ''}, 'the transmitted object is scrubbed');
        assert.equal(f.username.value, 'synthetic-member'); assert.equal(f.password.value, 'SYNTHETIC_SECRET'); assert.equal(f.clicks(), 0);
        // A renewed expiry never clicks; the hold is consumed and its writes are cleared.
        assert.equal(await f.run(href, 'submit', credential(), expiry + 1, key), 'unknown-page'); assert.equal(f.clicks(), 0);
        assert.deepEqual([f.username.value, f.password.value], ['', '']);
    } finally { f.close(); }
    const g = fixture();
    try {
        assert.equal(await g.run(href, 'fill', credential(), expiry, key), 'filled');
        assert.equal(await g.run(href, 'submit', credential(), expiry, 'b'.repeat(32)), 'unknown-page');
        assert.equal(await g.run(href, 'submit', credential(), expiry, key), 'submitted'); assert.equal(g.clicks(), 1);
        assert.equal(await g.run(href, 'submit', credential(), expiry, key), 'unknown-page'); assert.equal(g.clicks(), 1, 'at most one click');
    } finally { g.close(); }
});

test('N4 Marriott submit rechecks the held form, the written values and the expiry before its click', async () => {
    const changes: [string, (f: ReturnType<typeof fixture>) => void, string][] = [
        ['password changed by the page', f => { f.password.value = 'other'; }, 'unknown-page'],
        ['button replaced', f => { f.button.outerHTML = '<button type="submit">Sign In</button>'; }, 'unknown-page'],
        ['button disabled again', f => { f.button.disabled = true; }, 'unknown-page'],
        ['notice appeared', f => { f.w.document.body.insertAdjacentHTML('afterbegin', '<div role="alert">Invalid password</div>'); }, 'credential-rejected'],
        ['expiry passed', f => { const now = Date.now(); (f.w.Date as any).now = () => now + 10000; }, 'submit-unavailable'],
    ];
    for (const [name, change, expected] of changes) {
        const f = fixture(), expiry = Date.now() + 3500;
        try {
            assert.equal(await f.run(href, 'fill', credential(), expiry, key), 'filled', name);
            change(f);
            assert.equal(await f.run(href, 'submit', credential(), expiry, key), expected, name); assert.equal(f.clicks(), 0, name);
        } finally { f.close(); }
    }
});

test('N4 Marriott clear needs no credential, works after the expiry and clears only what the fill wrote', async () => {
    const f = fixture('<form><input type="text" readonly value="PREFILLED_USER"><input type="password"><button type="submit">Sign In</button></form>'), expiry = Date.now() + 3500;
    let usernameEvents = 0; f.username.addEventListener('input', () => { usernameEvents++; });
    try {
        // The remembered (locked) member number is kept; only the password is written and cleared.
        assert.equal(await f.run(href, 'fill', credential(), expiry, key), 'filled'); assert.equal(f.password.value, 'SYNTHETIC_SECRET');
        const now = Date.now(); (f.w.Date as any).now = () => now + 10000;
        assert.equal(await f.run(href, 'clear', null, 0, key), 'cleared');
        assert.deepEqual([f.username.value, f.password.value, usernameEvents, f.clicks()], ['PREFILLED_USER', '', 0, 0]);
    } finally { f.close(); }
    // A fill without a valid key holds nothing and writes nothing.
    const g = fixture();
    try { assert.equal(await g.run(href, 'fill', credential(), Date.now() + 3500, 'short'), 'unknown-page'); assert.equal(g.password.value, ''); } finally { g.close(); }
});

test('N4 Marriott fill waits for the same button like fill-submit and holds nothing when it never enables', async () => {
    const f = fixture(); f.button.disabled = true;
    try {
        assert.equal(await f.run(href, 'fill', credential(), Date.now() + 3500, key), 'submit-unavailable');
        assert.deepEqual([f.username.value, f.password.value], ['', '']);
        f.button.disabled = false;
        assert.equal(await f.run(href, 'submit', credential(), Date.now() + 3000, key), 'unknown-page'); assert.equal(f.clicks(), 0);
    } finally { f.close(); }
});

test('N4 review: a hold keeps no raw remembered username, only the node and its locked state', async () => {
    const f = fixture('<form><input type="text" readonly value="REMEMBERED_MEMBER"><input type="password"><button type="submit">Sign In</button></form>'), expiry = Date.now() + 3500;
    try {
        assert.equal(await f.run(href, 'fill', credential(), expiry, key), 'filled');
        const holds = (f.w as any).__hotelMarriottFillV1 as Map<string, unknown>;
        const strings: string[] = [];
        const walk = (value: unknown, seen = new Set<unknown>()) => {
            if (typeof value === 'string') strings.push(value);
            if (!value || typeof value !== 'object' || seen.has(value) || value instanceof f.w.Node) return;
            seen.add(value); for (const entry of Object.values(value)) walk(entry, seen);
        };
        walk([...holds.values()]);
        const hold = [...holds.values()][0] as {lockedSalt?: string; lockedDigest?: string};
        assert.match(hold.lockedSalt ?? '', /^[a-f0-9]{32}$/); assert.match(hold.lockedDigest ?? '', /^[a-f0-9]{64}$/);
        assert.equal(strings.some(value => value.includes('REMEMBERED_MEMBER') || value.includes('SYNTHETIC_SECRET') || value.includes('synthetic-member')), false);
        // Unlocking the remembered field before submit is a structural change: no click.
        f.username.readOnly = false;
        assert.equal(await f.run(href, 'submit', credential(), expiry, key), 'unknown-page'); assert.equal(f.clicks(), 0);
    } finally { f.close(); }
    const g = fixture('<form><input type="text" readonly value="REMEMBERED_MEMBER"><input type="password"><button type="submit">Sign In</button></form>');
    try {
        assert.equal(await g.run(href, 'fill', credential(), expiry, key), 'filled');
        assert.equal(await g.run(href, 'submit', credential(), expiry, key), 'submitted'); assert.equal(g.clicks(), 1);
    } finally { g.close(); }
});

test('N4 re-review: a locked value changed between fill and submit is refused without a click', async () => {
    const f = fixture('<form><input type="text" readonly value="REMEMBERED_MEMBER"><input type="password"><button type="submit">Sign In</button></form>'), expiry = Date.now() + 3500;
    try {
        assert.equal(await f.run(href, 'fill', credential(), expiry, key), 'filled');
        f.username.value = 'OTHER_MEMBER';
        assert.equal(await f.run(href, 'submit', credential(), expiry, key), 'unknown-page'); assert.equal(f.clicks(), 0);
        assert.equal((f.w as any).__hotelMarriottFillV1.size, 0, 'the hold, salt and digest are gone');
    } finally { f.close(); }
});
