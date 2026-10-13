// C1b-3 document split: Ruling 3 D1 deltas (seeded positive and adjacent
// negative cases, each against the pinned pre-split reference text) and the
// map §6.2 proof obligations for the generated all-provider dispatcher.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import {createHash} from 'node:crypto';
import ts from 'typescript';
import {JSDOM} from 'jsdom';
import {primitiveFixture, actionId, nodeFrom, searchForm, bundledPrimitiveInjections, bundledPrimitiveRecords} from './fixtures/hotel-primitives.js';
import {referenceDocumentDigest, referenceDocumentText} from './fixtures/hotel-document-reference.mjs';
import {generate, manifest, primitivesDirectory, type KindSpec} from '../generate-hotel-primitives.mjs';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../src/hotel/connector/primitives/executor.js';
import {authorities, probeFacts as registeredProbeFacts, positiveContextPredicates} from '../src/hotel/connector/security-registry.js';
import {sharedProbeFacts, sharedAuthorityPredicates} from '../src/hotel/connector/registry/shared.js';
import {hilton} from '../src/hotel/connector/registry/hilton.js';
import {ihg} from '../src/hotel/connector/registry/ihg.js';
import {marriott} from '../src/hotel/connector/registry/marriott.js';
import {hiltonDocument} from '../src/hotel/connector/primitives/document/hilton.js';
import {ihgDocument} from '../src/hotel/connector/primitives/document/ihg.js';
import {marriottDocument} from '../src/hotel/connector/primitives/document/marriott.js';
import {bounds, methods} from '../src/hotel/connector/contract.js';
import type {Provider} from '../src/hotel/connector/policy-schema.js';
import type {DocumentContext, DocumentProvider} from '../src/hotel/connector/primitives/document-core.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const dispatcher = generate({verify: true}).entries.hotelDocumentPrimitive!.text;
const pages: Record<Provider, string> = {hilton: 'https://www.hilton.com/en/hilton-honors/login/', ihg: 'https://www.ihg.com/hotels/us/en/reservation', marriott: 'https://www.marriott.com/'};
const origin: Record<Provider, string> = {hilton: 'https://www.hilton.com', ihg: 'https://www.ihg.com', marriott: 'https://www.marriott.com'};

// The C1b-1 reference (pre-split) entry, as an executeScript function in a fresh realm.
const legacyFn = vm.runInContext('(' + referenceDocumentText + ')', vm.createContext({})) as (...args: any[]) => any;
const legacyInjections = Object.freeze({...bundledPrimitiveInjections, document: Object.freeze({hilton: legacyFn, ihg: legacyFn, marriott: legacyFn})}) as unknown as PrimitiveInjections;
type Version = 'reference' | 'split';
/** One fresh fixture driven through the executor with the reference or the dispatched split entry. */
async function drive(version: Version, provider: Provider, html: string, href = pages[provider]) {
    const f = primitiveFixture({provider, href, html});
    const primitive = version === 'split' ? f.primitive : new HotelPrimitives(f.api, {resolve: async () => 5}, primitiveCapabilities, legacyInjections);
    const document = await primitive.documentForTab(f.tab, f.context);
    let clicks = 0; f.win.document.addEventListener('click', () => clicks++, true);
    // The maximum permitted method timeout: these cases assert outcomes, not latency, and run under root-suite load.
    const execute = (method: string, params: Record<string, unknown>) => primitive.execute(f.command(method as any, {document, ...params} as any, (methods as any)[method].maxTimeoutMs), f.context) as Promise<any>;
    const settle = (promise: Promise<any>): Promise<any> => promise.then(result => ({ok: true, result}), (error: any) => ({ok: false, code: error.code}));
    return {f, execute, settle, get clicks() { return clicks; }, close: () => f.close()};
}
const signIn = '<header><a class="login-signin" href="/hotels/us/en/login">Sign In</a></header>';
const extractSignIn = {authority: 'ihg.sign-in-entry', selectors: ['a'], fields: ['node']} as any;

test('the reference oracle is the pinned C1b-1 text; the dispatched document entry is the generated dispatcher', () => {
    assert.equal(sha256(referenceDocumentText), referenceDocumentDigest);
    assert.equal(referenceDocumentDigest, 'b7ea3b7e3784ff1c48c1dfe938a25cdb0f5d95bd864dadf2f079ac666da4bf97');
    for (const r of bundledPrimitiveRecords.filter(r => r.kind === 'document')) assert.equal(r.text, dispatcher, `${r.provider} ${r.path}`);
    assert.notEqual(dispatcher, referenceDocumentText);
});

test('D1-a unrelated text: Marriott results-range byte limit no longer leaks into an IHG extract; selected and shared limits still bound', async () => {
    const unrelated = '<div><p>' + 'public words '.repeat(800) + '</p></div>'; // 10.4 kB of visible public text
    const outcome = async (version: Version, html: string, extra: Record<string, unknown> = {}) => {
        const d = await drive(version, 'ihg', html);
        try { const r = await d.execute('document.extract', {...extractSignIn, ...extra}); return {complete: r.complete, limit: r.limit, texts: r.rows.map((row: any) => Object.keys(row).join()), body: JSON.stringify(r)}; } finally { d.close(); }
    };
    const before = await outcome('reference', signIn + unrelated), after = await outcome('split', signIn + unrelated);
    assert.deepEqual([before.complete, before.limit], [false, 'bytes'], 'reference: foreign Marriott range text() sets limit bytes');
    assert.deepEqual([after.complete, after.limit, after.texts], [true, null, ['node']], 'split: the selected provider result, one authorized anchor');
    assert.deepEqual(before.texts, after.texts, 'authorized rows unchanged; only the completeness evidence differs');
    assert.doesNotMatch(after.body, /public words/, 'unrelated text is not exported');
    // Control: without the unrelated text both versions agree exactly.
    assert.deepEqual(await outcome('reference', signIn).then(o => [o.complete, o.limit, o.texts]), await outcome('split', signIn).then(o => [o.complete, o.limit, o.texts]));
    // Negative: oversized selected-provider text keeps its bounded outcome in both.
    const oversized = '<header><a class="login-signin" href="/hotels/us/en/login">Sign In ' + 'x '.repeat(5000) + '</a></header>';
    for (const version of ['reference', 'split'] as const) { const o = await outcome(version, oversized); assert.deepEqual([o.texts, o.complete, o.limit], [[], false, 'bytes'], version + ': oversized selected-provider text stays bounded'); }
    // Negative: a genuine shared export limit still produces its bounded outcome.
    for (const version of ['reference', 'split'] as const) { const o = await outcome(version, signIn + signIn.replace('Sign In', 'Sign in'), {maxRows: 1}); assert.deepEqual([o.complete, o.limit], [false, 'rows'], version); }
});

test('D1 shared depth: the 70-deep generic traversal refusal is unchanged', async () => {
    const deep = signIn + '<div>'.repeat(70) + 'deep' + '</div>'.repeat(70);
    for (const version of ['reference', 'split'] as const) {
        const d = await drive(version, 'ihg', deep);
        try {
            const r = await d.execute('document.extract', extractSignIn);
            assert.deepEqual([r.complete, r.limit, r.rows.length], [false, 'nodes', 1], version);
            const click = await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node: nodeFrom(r), actionId: actionId(), guards: []}));
            assert.deepEqual([click.ok, click.code, d.clicks], [false, 'incomplete', 0], version + ': generic scanning still refuses the click');
        } finally { d.close(); }
    }
});

test('D1-b action transition: the Marriott room-card/over-64-attribute case refuses on the reference and clicks exactly once after the split', async () => {
    const card = () => '<div class="room-card"><header><a class="login-signin" href="/hotels/us/en/login">Sign In</a></header><button data-testid="rate-button" type="button">View Rates</button></div>';
    const results: Record<Version, {code: string | null; clicks: number}> = {} as any;
    for (const version of ['reference', 'split'] as const) {
        const d = await drive(version, 'ihg', card());
        try {
            const node = nodeFrom(await d.execute('document.extract', extractSignIn));
            // The foreign sibling arrives after the handle exists, as on a live page.
            d.f.win.document.querySelector('.room-card')!.insertAdjacentHTML('beforeend', '<span hidden ' + Array.from({length: 65}, (_, i) => `a${i}=""`).join(' ') + '></span>');
            assert.equal(d.f.win.document.querySelectorAll('span[hidden]').length, 1);
            const r = await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node, actionId: actionId(), guards: []}));
            results[version] = {code: r.ok ? null : r.code, clicks: d.clicks};
            if (r.ok) assert.equal(r.result.effect, 'performed');
        } finally { d.close(); }
    }
    assert.deepEqual(results.reference, {code: 'incomplete', clicks: 0}, 'reference: foreign roomCard noSensitive throws incomplete');
    assert.deepEqual(results.split, {code: null, clicks: 1}, 'split: exactly one already-authorized click');
});

test('D1-b adjacent negatives: shared and IHG guards still refuse with the foreign sibling present', async () => {
    const sibling = '<div class="room-card"><button data-testid="rate-button" type="button">View Rates</button><span hidden ' + Array.from({length: 65}, (_, i) => `a${i}=""`).join(' ') + '></span></div>';
    const cases: [string, string, (d: Awaited<ReturnType<typeof drive>>) => void, string][] = [
        ['private ancestor', '<div class="account">' + signIn + '</div>', () => undefined, 'extract-empty'],
        ['sensitive descendant form', '<form>' + signIn.replace('</a>', '</a><input type="password">') + '</form>', () => undefined, 'extract-empty'],
        ['hidden after extract', signIn, d => d.f.win.document.querySelector('a')!.setAttribute('hidden', ''), 'unauthorized-action'],
        ['inert ancestor after extract', signIn, d => d.f.win.document.querySelector('header')!.setAttribute('inert', ''), 'unauthorized-action'],
        ['disabled after extract', signIn, d => d.f.win.document.querySelector('a')!.setAttribute('aria-disabled', 'true'), 'unauthorized-action'],
        ['foreign target after extract', signIn, d => d.f.win.document.querySelector('a')!.setAttribute('target', '_blank'), 'unauthorized-action'],
        ['form attribute after extract', signIn, d => d.f.win.document.querySelector('a')!.setAttribute('form', 'private'), 'unauthorized-action'],
        ['replaced node', signIn, d => { const a = d.f.win.document.querySelector('a')!; a.outerHTML = a.outerHTML; }, 'node-replaced'],
        ['foreign base target', signIn, d => d.f.win.document.head.insertAdjacentHTML('beforeend', '<base target="_blank">'), 'unauthorized-action'],
    ];
    for (const [label, html, mutate, expected] of cases) {
        const d = await drive('split', 'ihg', html + sibling);
        try {
            const read = await d.execute('document.extract', extractSignIn);
            if (expected === 'extract-empty') { assert.deepEqual(read.rows, [], label); continue; }
            const node = nodeFrom(read); mutate(d);
            const r = await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node, actionId: actionId(), guards: []}));
            assert.deepEqual([r.ok, r.code, d.clicks], [false, expected, 0], label);
        } finally { d.close(); }
    }
    // Failed guard, expired deadline, stale handle and a replayed action ID.
    const d = await drive('split', 'ihg', signIn + sibling);
    try {
        const node = nodeFrom(await d.execute('document.extract', extractSignIn));
        assert.equal((await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node, actionId: actionId(), guards: [{kind: 'text-equals', value: 'Sign Out'}]}))).code, 'guard-failed');
        assert.equal((await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node: {kind: 'node', id: 'f'.repeat(32)}, actionId: actionId(), guards: []}))).code, 'stale-handle');
        const id = actionId();
        assert.equal((await d.execute('public.click', {authority: 'ihg.sign-in-entry', node, actionId: id, guards: []})).effect, 'performed');
        assert.equal((await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node, actionId: id, guards: [{kind: 'text-equals', value: 'Sign In'}]}))).code, 'effect-unknown', 'a replayed action ID with another fingerprint never acts again');
        assert.equal(d.clicks, 1);
        d.f.context.deadline = Date.now() - 1;
        assert.equal((await d.settle(d.execute('public.click', {authority: 'ihg.sign-in-entry', node, actionId: actionId(), guards: []}))).code, 'timeout');
        assert.equal(d.clicks, 1);
    } finally { d.close(); }
});

test('D1-c probe isolation: reference-page.present reads the title only on Hilton', async () => {
    const titles = ['Hilton Page Reference Code', 'Hilton Page Reference Code ', 'hilton page reference code'];
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) for (const title of [...titles, 'throw']) for (const version of ['reference', 'split'] as const) {
        const d = await drive(version, provider, '<p>public</p>');
        try {
            let reads = 0;
            Object.defineProperty(d.f.win.document, 'title', {configurable: true, get() { reads++; if (title === 'throw') throw new Error('PRIVATE title'); return title; }});
            const r = await d.settle(d.execute('document.probe', {facts: ['reference-page.present']}));
            const expected = provider === 'hilton' || version === 'reference'
                ? (title === 'throw' ? {ok: false, code: 'internal-error'} : {ok: true, value: title === titles[0] ? 'true' : 'false'})
                : {ok: true, value: 'false'};
            assert.deepEqual(r.ok ? {ok: true, value: r.result.facts[0].value} : r, expected, `${provider} ${version} ${JSON.stringify(title)}`);
            assert.equal(reads, provider === 'hilton' || version === 'reference' ? 1 : 0, `${provider} ${version} title reads`);
        } finally { d.close(); }
    }
});

test('§6.2 dispatcher: one provider part per invocation chosen by exact origin, self re-entry, unknown origins refused', () => {
    // Instrumented provider parts, composed by the generator exactly as production composes them.
    const spec = manifest.document.entries.hotelDocumentPrimitive as any;
    const part = (p: Provider) => ({source: {contents: `export function ${p}Document(ctx: any) { (globalThis as any).__calls.push('${p}'); return {}; }`, resolveDir: path.join(primitivesDirectory, 'document')}, export: `${p}Document`});
    const kinds: Record<string, KindSpec> = {...manifest, document: {...manifest.document, entries: {hotelDocumentPrimitive: {...spec, dispatch: {...spec.dispatch, providers: Object.fromEntries((['hilton', 'ihg', 'marriott'] as const).map(p => [p, {...spec.dispatch.providers[p], part: part(p)}]))}}}}};
    const text = generate({kinds, verify: true}).entries.hotelDocumentPrimitive!.text;
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
        const dom = new JSDOM('<p>x</p>', {url: pages[provider], runScripts: 'outside-only'});
        try {
            const w = dom.window as any; w.__calls = [];
            const fn = w.eval('(' + text + ')');
            const base = {owner: 'o', document: {kind: 'document', id: '1'.repeat(32)}, href: pages[provider], deadline: Date.now() + 10000, params: {}, maxNodes: 100, maxRows: 10, maxBytes: 10000};
            assert.equal(fn({...base, origin: origin[provider], operation: 'pin'}).ok, true);
            assert.deepEqual(w.__calls, [provider], `${provider}: exactly its own part ran`);
            w.__calls = [];
            assert.deepEqual(JSON.parse(JSON.stringify(fn({...base, origin: 'https://www.example.com', operation: 'pin'}))), {ok: false, code: 'unauthorized-origin'}, 'foreign request origin: check() refusal');
            assert.deepEqual(w.__calls, [], 'no provider part runs for an unregistered origin');
            const near = origin[provider].replace('https://', 'http://');
            assert.deepEqual(JSON.parse(JSON.stringify(fn({...base, origin: near, operation: 'pin'}))), {ok: false, code: 'unauthorized-origin'});
            assert.deepEqual(JSON.parse(JSON.stringify(fn({...base, origin: origin[provider], operation: 'pin', deadline: 0}))), {ok: false, code: 'timeout'}, 'deadline still first');
        } finally { dom.window.close(); }
    }
    // A page on an unregistered origin requesting its own origin: refused, no provider code.
    const dom = new JSDOM('<p>x</p>', {url: 'https://www.example.com/', runScripts: 'outside-only'});
    try {
        const w = dom.window as any; w.__calls = [];
        const r = w.eval('(' + text + ')')({owner: 'o', document: {kind: 'document', id: '1'.repeat(32)}, href: 'https://www.example.com/', origin: 'https://www.example.com', deadline: Date.now() + 10000, operation: 'pin', params: {}, maxNodes: 100, maxRows: 10, maxBytes: 10000});
        assert.deepEqual(JSON.parse(JSON.stringify(r)), {ok: false, code: 'unauthorized-origin'}); assert.deepEqual(w.__calls, []);
    } finally { dom.window.close(); }
    // The production dispatcher re-enters itself, never the core directly.
    assert.match(dispatcher, /return core\(request, afterFocus, [^]*, hotelDocumentPrimitive\);\n {2}\}$/);
});

test('§6.2 atomicity: the dispatched document entry is synchronous with no await; fill and click take exactly one injection each', async t => {
    const source = ts.createSourceFile('d.js', '(' + dispatcher + ')', ts.ScriptTarget.Latest, true);
    let awaits = 0, asyncs = 0;
    const visit = (node: ts.Node) => { if (ts.isAwaitExpression(node) || ts.isForOfStatement(node) && node.awaitModifier) awaits++; if ((ts.getCombinedModifierFlags(node as ts.Declaration) & ts.ModifierFlags.Async) !== 0) asyncs++; ts.forEachChild(node, visit); };
    visit(source);
    assert.deepEqual({awaits, asyncs}, {awaits: 0, asyncs: 0});
    const f = primitiveFixture({html: searchForm, href: 'https://www.marriott.com/'}); t.after(f.close);
    const document = await f.pin();
    const node = nodeFrom(await f.execute('document.extract', {document, authority: 'marriott.destination', selectors: ['input'], fields: ['node']}));
    let injections = f.injections;
    assert.equal((await f.execute('public.fill', {document, node, authority: 'marriott.destination', actionId: actionId(), value: 'Boston', guards: []})).effect, 'performed');
    assert.equal(f.injections - injections, 1, 'fill, including its after-focus re-entry, is one injection');
    const i = primitiveFixture({provider: 'ihg', href: pages.ihg, html: signIn}); t.after(i.close);
    const id = await i.pin(), anchor = nodeFrom(await i.execute('document.extract', {document: id, ...extractSignIn}));
    injections = i.injections;
    assert.equal((await i.execute('public.click', {document: id, authority: 'ihg.sign-in-entry', node: anchor, actionId: actionId(), guards: []})).effect, 'performed');
    assert.equal(i.injections - injections, 1, 'click is one injection');
});

test('§6.2 shared enforcement: a permissive provider module cannot select or act on excluded nodes', () => {
    // Every provider part replaced by one whose predicates all return true for any ID.
    const spec = manifest.document.entries.hotelDocumentPrimitive as any;
    const ids = JSON.stringify([...Object.keys(ihg.predicates), ...Object.keys(marriott.predicates), ...sharedAuthorityPredicates]);
    const permissive = {source: {contents: `export function ihgDocument(ctx: any) { return {prepare: () => ({predicates: () => Object.fromEntries(${ids}.map((id: string) => [id, () => true]))})}; }`, resolveDir: path.join(primitivesDirectory, 'document')}, export: 'ihgDocument'};
    const kinds: Record<string, KindSpec> = {...manifest, document: {...manifest.document, entries: {hotelDocumentPrimitive: {...spec, dispatch: {...spec.dispatch, providers: {...spec.dispatch.providers, ihg: {...spec.dispatch.providers.ihg, part: permissive}}}}}}};
    const text = generate({kinds, verify: true}).entries.hotelDocumentPrimitive!.text;
    const rule = authorities['ihg.sign-in-entry'];
    const run = (html: string, mutate?: (w: any) => void) => {
        const dom = new JSDOM(html, {url: pages.ihg, runScripts: 'outside-only', pretendToBeVisual: true});
        try {
            const w = dom.window as any; Object.assign(w, {TextEncoder});
            w.HTMLElement.prototype.getClientRects = function() { return [{width: 1, height: 1}]; };
            mutate?.(w);
            let clicks = 0; w.document.addEventListener('click', () => clicks++, true);
            const fn = w.eval('(' + text + ')');
            const base = {owner: 'o', document: {kind: 'document', id: '1'.repeat(32)}, href: pages.ihg, origin: origin.ihg, deadline: Date.now() + 10000, maxNodes: 12000, maxRows: 100, maxBytes: 100000};
            fn({...base, operation: 'pin', params: {}});
            const read = JSON.parse(JSON.stringify(fn({...base, operation: 'document.extract', authority: 'ihg.sign-in-entry', rule, params: {selectors: ['a,input,span,button'], fields: ['node']}})));
            return {rows: read.result?.rows?.length ?? -1, clicks};
        } finally { dom.window.close(); }
    };
    // Positive control: the permissive module does select an ordinary public anchor.
    assert.equal(run('<a href="/hotels/us/en/login">Sign In</a>').rows, 1);
    for (const [label, html, mutate] of [
        ['sensitive control', '<input type="password">'], ['credential form', '<form><a href="/x">Sign In</a><input type="password"></form>'],
        ['private region', '<div class="account"><a href="/x">Sign In</a></div>'], ['hidden', '<a hidden href="/x">Sign In</a>'], ['inert', '<div inert><a href="/x">Sign In</a></div>'],
        ['aria-hidden', '<div aria-hidden="true"><a href="/x">Sign In</a></div>'], ['script island', '<template><a href="/x">Sign In</a></template><svg><a href="/x">Sign In</a></svg>'],
        ['foreign base target', '<base target="_blank"><a href="/x">Sign In</a>'], ['private identity metadata', '<span data-member-id="1">x</span>'],
    ] as [string, string, ((w: any) => void)?][]) {
        const result = run(html, mutate);
        assert.ok(result.rows <= 0 && result.clicks === 0, `${label}: ${JSON.stringify(result)}`);
    }
});

test('§6.2 implemented predicate and probe IDs equal the registered ones per provider; State keys are unchanged', async () => {
    const modules = {hilton, ihg, marriott}, parts: Record<Provider, DocumentProvider> = {hilton: hiltonDocument, ihg: ihgDocument, marriott: marriottDocument};
    const el = {tagName: 'A', matches: () => false, hasAttribute: () => false, getAttribute: () => null} as unknown as Element;
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
        const stub = new Proxy({request: {href: pages[provider], origin: origin[provider], operation: 'document.probe', params: {facts: [...modules[provider].probeFacts]}},
            p: {facts: [...modules[provider].probeFacts]}, elements: [], state: {nodes: new Map(), written: new WeakSet(), echoWrites: new Set()}, effect: false, root: null} as Record<string, unknown>,
            {get: (target, key: string) => key in target ? target[key] : () => key === 'all' || key === 'ancestors' ? [] : key === 'associatedForm' ? null : false});
        const hooks = parts[provider](stub as unknown as DocumentContext);
        const probes = Object.keys(hooks.probes?.().values ?? {}).sort();
        assert.deepEqual(probes, [...modules[provider].probeFacts].sort(), `${provider} probe IDs`);
        assert.ok(probes.every(id => !(sharedProbeFacts as readonly string[]).includes(id)));
        const predicates = Object.keys(hooks.prepare?.().predicates?.(el) ?? {}).sort();
        assert.deepEqual(predicates, Object.keys(modules[provider].predicates).sort(), `${provider} predicate IDs`);
        assert.ok(predicates.every(id => !(sharedAuthorityPredicates as readonly string[]).includes(id)));
    }
    assert.deepEqual([...registeredProbeFacts].sort(), [...sharedProbeFacts, ...ihg.probeFacts, ...marriott.probeFacts, ...hilton.probeFacts].sort());
    assert.ok(Object.keys(positiveContextPredicates).length > 0);
    // State compatibility: the same __hotelConnector*V1 keys and State shape after pin and extract.
    const stateOf = async (version: Version) => {
        const d = await drive(version, 'ihg', signIn);
        try {
            await d.execute('document.extract', extractSignIn);
            const w = d.f.win as any, entries = [...w.__hotelConnectorDocumentsV1.values()];
            return {globals: Object.keys(w).filter(k => k.startsWith('__hotelConnector')).sort(), keys: entries.map((s: object) => Object.keys(s)), nodes: entries.map((s: any) => [...s.nodes.values()].map((r: object) => Object.keys(r)))};
        } finally { d.close(); }
    };
    assert.deepEqual(await stateOf('split'), await stateOf('reference'));
    assert.deepEqual((await stateOf('split')).keys, [['document', 'href', 'nodes', 'written', 'echoWrites', 'actions', 'destinationReacquisitions']]);
    void bounds;
});
