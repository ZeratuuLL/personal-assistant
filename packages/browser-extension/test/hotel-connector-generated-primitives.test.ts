// C1b-1 (revised exit, Ruling 7): the connector's injected page functions, the
// four fixed probes included, are generated at build time
// (generate-hotel-primitives.mjs), built alone into the separately packaged
// injections script through the shared production helper (hotel-build.mjs),
// loaded as importScripts does and constructor-wired into HotelPrimitives,
// whose own bundle contains no entry text. Every function the executor actually
// supplies to executeScript must be byte-identical to its generated reference
// (Function.prototype.toString, no normalization) with the pinned digest, and
// the fixtures execute those observed texts in fresh realms.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {generate} from '../generate-hotel-primitives.mjs';
import {HotelPrimitives, primitiveCapabilities, type PrimitiveInjections} from '../src/hotel/connector/primitives/executor.js';
import {providers} from '../src/hotel/connector/policy-schema.js';
import {primitiveFixture, salt, bundledPrimitiveInjections} from './fixtures/hotel-primitives.js';

const kinds = ['document', 'capture', 'network'] as const;
const probes = ['pin', 'href', 'same', 'ready'] as const;



const verified = generate({verify: true});


test('acceptance fixtures inject the packaged functions through the executor path, selected by binding provider and world', async t => {
    const marriott = primitiveFixture({href: 'https://www.marriott.com/', html: ''}); t.after(marriott.close);
    assert.equal((marriott.primitive as unknown as {injections: PrimitiveInjections}).injections, bundledPrimitiveInjections, 'fixture injects the observed packaged functions');
    const record = (f: typeof marriott) => {
        const calls: {func: (...args: any[]) => unknown; world: string | undefined}[] = [], original = f.api.scripting.executeScript;
        f.api.scripting.executeScript = (async (script: any) => { calls.push({func: script.func, world: script.world}); return original(script); }) as typeof original;
        return calls;
    };
    const marriottCalls = record(marriott);
    const document = await marriott.pin();
    marriott.win.fetch = async () => new Response(JSON.stringify({authenticated: false}), {headers: {'content-type': 'application/json'}});
    await marriott.execute('fetch.read', {document, endpoint: 'marriott.session', input: {}, salt}).catch(() => undefined);
    assert.equal(await marriott.primitive.settle(marriott.context.owner, Date.now() + 1000), true);
    const bundledSet = new Set<unknown>([...kinds.flatMap(kind => providers.map(p => bundledPrimitiveInjections[kind][p])), ...probes.map(probe => bundledPrimitiveInjections.probes[probe])]);
    const fresh = (fn: (...args: any[]) => unknown) => vm.runInContext('(' + fn.toString() + ')', vm.createContext({}));
    const copies = {...Object.fromEntries(kinds.map(kind => [kind, Object.freeze(Object.fromEntries(providers.map(p => [p, fresh(bundledPrimitiveInjections[kind][p])])))])),
        probes: Object.freeze(Object.fromEntries(probes.map(probe => [probe, fresh(bundledPrimitiveInjections.probes[probe])])))} as unknown as PrimitiveInjections;
    const copySet = new Set<unknown>([...kinds.flatMap(kind => providers.map(p => copies[kind][p])), ...probes.map(probe => copies.probes[probe])]);
    const probeSet = new Set<unknown>(probes.flatMap(probe => [bundledPrimitiveInjections.probes[probe], copies.probes[probe]]));
    const named = (calls: typeof marriottCalls) => calls.filter(c => (bundledSet.has(c.func) || copySet.has(c.func)) && !probeSet.has(c.func));
    assert.deepEqual(named(marriottCalls).map(c => [c.func, c.world]), [
        [bundledPrimitiveInjections.document.marriott, 'ISOLATED'], [bundledPrimitiveInjections.capture.marriott, 'MAIN'], [bundledPrimitiveInjections.document.marriott, 'ISOLATED']]);
    const references = new Set(Object.values(verified.entries).map(e => e.text));
    for (const call of marriottCalls) {
        assert.ok(bundledSet.has(call.func), 'every injection, probes included, is an observed packaged function');
        assert.ok(references.has(call.func.toString()), 'injected text is a generated reference byte-for-byte');
        if (probeSet.has(call.func)) assert.equal(call.world, 'ISOLATED', 'probes are ISOLATED');
    }
    assert.equal(marriottCalls.filter(c => c.func === bundledPrimitiveInjections.probes.pin).length, 1, 'pinning probe is the packaged one');

    // Constructor injection: distinct per-provider copies of the packaged text; each binding selects its own provider's.
    for (const [provider, href] of [['hilton', 'https://www.hilton.com/en/hilton-honors/login/'], ['ihg', 'https://www.ihg.com/hotels/us/en/reservation']] as const) {
        const f = primitiveFixture({href, provider, html: ''}); t.after(f.close);
        const calls = record(f), primitive = new HotelPrimitives(f.api, {resolve: async () => 5}, primitiveCapabilities, copies);
        const pinnedDocument = await primitive.documentForTab(f.tab, f.context);
        if (provider === 'hilton') {
            f.win.fetch = async () => new Response('{}', {headers: {'content-type': 'application/json'}});
            const execute = (method: string, params: unknown) => primitive.execute({...f.command('network.observe', {} as any), method, params} as any, f.context) as Promise<any>;
            const observed = await execute('network.observe', {document: pinnedDocument, endpoint: 'hilton.login-observer', durationMs: 2000});
            await execute('network.stop', {observer: observed.observer});
        }
        assert.equal(await primitive.settle(f.context.owner, Date.now() + 1000), true);
        const expected = provider === 'hilton'
            ? [[copies.document.hilton, 'ISOLATED'], [copies.network.hilton, 'MAIN'], [copies.network.hilton, 'MAIN'], [copies.document.hilton, 'ISOLATED']]
            : [[copies.document.ihg, 'ISOLATED'], [copies.document.ihg, 'ISOLATED']];
        assert.deepEqual(named(calls).map(c => [c.func, c.world]), expected, provider);
        assert.ok(calls.every(c => copySet.has(c.func)), `${provider}: every injection comes from the injected map`);
    }
    assert.throws(() => new HotelPrimitives(marriott.api, {resolve: async () => 5}, primitiveCapabilities, {...copies, capture: {hilton: copies.capture.hilton}} as unknown as PrimitiveInjections), /missing capture injection/);
    // This Node realm never imported the packaged script, so production wiring refuses.
    assert.throws(() => new HotelPrimitives(marriott.api, {resolve: async () => 5}), /packaged hotel injections are not loaded/);
});

