/** One known sign-in form in, the prepared record out: the same facts and digest as the browser
 * extension's code gives, and a refusal for each form that may not be filled. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {primitivePage, type PageReply} from '../../browser-extension/src/primitives/page.js';
import {sha256Hex} from '../../browser-extension/src/primitives/policy.js';
import {Filler, type FillChrome} from '../src/fill.js';
import {marks, prepared, type PrepareRequest, type Source} from '../src/protocol.js';

type Attributes = {[name: string]: string};
/** Only what the facts are read from. */
class Stub {
    isConnected = true; ownerDocument: unknown;
    constructor(readonly localName: string, readonly attributes: Attributes = {}, readonly form: Stub | null = null) { this.ownerDocument = globalThis.document; }
    getAttribute(name: string) { return this.attributes[name] ?? null; }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    closest() { return null; }
    get type() { return this.attributes.type ?? 'text'; }
}
class Input extends Stub { get value() { return ''; } set value(_: string) {} }

const mark = 'ab'.repeat(16), names = {username: '#u', password: '#p', submit: '#s'};
/** `extra` changes single attributes of the usual form; `twice` makes one selector match two elements. */
function page({origin = 'https://www.hilton.com', form = {}, submit = {}, password = {}, passwordForm = true, twice = '', visible = false}: {origin?: string; form?: Attributes | null; submit?: Attributes; password?: Attributes; passwordForm?: boolean; twice?: string; visible?: boolean} = {}) {
    const document: any = {baseURI: origin + '/en/login', visibilityState: visible ? 'visible' : 'hidden', hasFocus: () => false, documentElement: new Stub('html', {[marks.tab]: mark}),
        querySelectorAll: (css: string) => css === twice ? [elements[css], elements[css]] : elements[css] ? [elements[css]] : []};
    Object.assign(globalThis, {document, location: {origin, href: origin + '/en/login'}, window: globalThis, top: globalThis, Element: Stub, HTMLInputElement: Input});
    const owner = form && new Stub('form', {action: '/login', method: 'POST', ...form});
    const elements: {[css: string]: Stub} = {'#u': new Input('input', {autocomplete: 'Username'}, owner), '#p': new Input('input', {type: 'password', ...password}, passwordForm ? owner : null), '#s': new Stub('button', {type: 'submit', ...submit}, owner)};
    delete (globalThis as any).__paPasswordV1; delete (globalThis as any).__paPrimitivesV1;
    const chrome: FillChrome = {tabs: {query: async () => [{id: 7}], get: async () => ({id: 7, url: origin + '/en/login', active: false})},
        scripting: {executeScript: async ({func, args}) => [{documentId: 'D', result: func(...args)}]}};
    const filler = new Filler(chrome);
    const prepare = (source: Source = 'hilton', fields: PrepareRequest['fields'] = names, world: PrepareRequest['world'] = 'ISOLATED') =>
        filler.prepare(source, {type: 'prepare', id: mark, mark, fields, mode: 'native-set', submit: 'click', world});
    return {elements, filler, prepare};
}
async function browserExtension(fields: PrepareRequest['fields'], world: PrepareRequest['world']) {
    const run = async (op: string, params: object) => { const reply = await primitivePage({op, origin: location.origin, scope: 's', params} as any) as Extract<PageReply, {ok: true}>; assert.ok(reply.ok); return reply.result as any; };
    const targets: Attributes = {};
    for (const [role, css] of Object.entries(fields)) targets[role] = (await run('read', {path: [{css}], fields: ['node']})).rows[0].node;
    const {facts, canonical, submitMethod} = await run('cred.prepare', {targets, mode: 'native-set', submit: 'click', world});
    return {facts, submitMethod, factsDigest: await sha256Hex(canonical)};
}

test('prepare gives the facts and digest of the browser extension, and marks the elements it found', async () => {
    const cases: [Parameters<typeof page>[0], PrepareRequest['fields'], PrepareRequest['world']][] = [[{}, names, 'ISOLATED'], [{form: {method: 'get', target: '_self'}, submit: {formmethod: 'post', formaction: 'https://auth.hilton.com/x'}}, {password: '#p', submit: '#s'}, 'MAIN'],
        [{form: null}, {username: '#u', submit: '#s'}, 'ISOLATED']];
    for (const [form, fields, world] of cases) {
        const {elements, prepare} = page(form), record = await prepare('hilton', fields, world);
        assert.ok(prepared(record));
        assert.deepEqual({facts: record.facts, submitMethod: record.submitMethod, factsDigest: record.factsDigest}, await browserExtension(fields, world));
        for (const [role, css] of Object.entries(fields)) assert.equal(elements[css]!.attributes[marks.confirm], record.confirm[role as keyof typeof fields]);
    }
});

test('prepare refuses another address, a wrong field, two matches, a GET form and a hidden read', async () => {
    const refused = (code: string, options: Parameters<typeof page>[0], ...request: Parameters<ReturnType<typeof page>['prepare']>) => assert.rejects(page(options).prepare(...request), {code});
    await refused('tab-not-found', {origin: 'https://www.hilton.com.example'});
    await refused('tab-not-found', {}, 'delta');
    await refused('wrong-field-type', {password: {type: 'text'}});
    await refused('wrong-field-type', {}, 'hilton', {username: '#p', submit: '#s'});
    await refused('field-not-found', {twice: '#u'});
    await refused('field-not-found', {}, 'hilton', {password: '#other', submit: '#s'});
    await refused('not-post', {form: {method: 'get'}});
    await refused('not-post', {submit: {formmethod: 'get'}});
    await refused('not-post', {}, 'hilton', {password: '#p'});
    await refused('not-post', {form: {method: 'get'}, passwordForm: false});
    await refused('hidden-tab', {visible: true});
});

test('a page that changed its address after prepare gets no password', async () => {
    const {filler, prepare} = page(), {session, document, targets, factsDigest} = await prepare();
    location.href += '#next';
    const result = await filler.fill('hilton', {grant: session, document, targets, factsDigest, expiresAt: Date.now() + 1000, secret: {username: 'u', password: 'p'}});
    assert.deepEqual(result, {filled: false, submitted: 'not-dispatched', stage: 'changed'});
});
