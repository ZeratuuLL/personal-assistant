// R-compose / Ruling 7 item 6: dispatch observation on the UNTOUCHED built
// worker.js. build-hotel.mjs builds the release; its worker.js and
// hotel-injections.js are evaluated, byte for byte, in a fresh worker realm with a
// synthetic Chrome (importScripts loads the packaged file as a classic script). A
// fixture CLI host connects over loopback requiring every composed capability and
// drives each provider through the wire. Every function the artifact supplies to
// executeScript is recorded; its intrinsic source text must equal its generated
// reference byte for byte (and digest), and the page fixtures execute exactly those
// texts in JSDOM realms. Rule 11: temporary roots only, Chrome is never opened.
import './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createHash, webcrypto} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {WebSocket} from 'ws';
import {generate, manifest, probes as probeSpecs, packageDirectory} from '../generate-hotel-primitives.mjs';
import {bundleHotelScript, loadHotelScript, packagedInjections} from '../hotel-build.mjs';
import {artifactDigest} from '../src/hotel/connector/release/artifact-digest.mjs';
import {allCapabilitiesHello, chromeMock, connectionRoot} from './fixtures/hotel-connector-runtime.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {ownedTabSessionKey} from '../src/hotel/owned-tab-ledger.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import type {Provider} from '../src/hotel/connector/policy-schema.js';
import type {Method, Params} from '../src/hotel/connector/contract.js';

const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const salt = 'a'.repeat(64);
const providerPages: Record<Provider, {route: Params<'tab.create'>['route']; href: string}> = {
    hilton: {route: 'hilton.login', href: 'https://www.hilton.com/en/hilton-honors/login/'},
    ihg: {route: 'ihg.home', href: 'https://www.ihg.com/hotels/us/en/reservation'},
    marriott: {route: 'marriott.search', href: 'https://www.marriott.com/search/findHotels.mi?destinationAddress.destination=Miami&fromDate=2026-11-23&toDate=2026-11-25&numAdultsPerRoom=2&roomCount=1'},
};
const captures: Record<Provider, {method: 'sdk.read' | 'fetch.read'; params: Record<string, unknown>}> = {
    hilton: {method: 'sdk.read', params: {operation: 'hilton.session', salt}},
    ihg: {method: 'sdk.read', params: {operation: 'ihg.account', salt}},
    marriott: {method: 'fetch.read', params: {endpoint: 'marriott.session', input: {}, salt}},
};

const realmStructuredClone = `globalThis.structuredClone = function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    if (value instanceof Map) return new Map([...value].map(([k, v]) => [clone(k), clone(v)]));
    if (value instanceof Set) return new Set([...value].map(clone));
    if (value instanceof Date) return new Date(value.getTime());
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    const out = {};
    for (const key of Object.keys(value)) out[key] = clone(value[key]);
    return out;
};`;
const release = fs.mkdtempSync(path.join(os.tmpdir(), 'r-compose-artifact-'));
process.once('exit', () => fs.rmSync(release, {recursive: true, force: true}));
const built = spawnSync(process.execPath, [path.join(packageDirectory, 'build-hotel.mjs'), '--out', release], {encoding: 'utf8'});
const buildDigest = /\(build ([a-f0-9]{64})\)/.exec(built.stdout)?.[1];

test('the built release embeds its self-digest; the worker bundle graph excludes the injected definitions and the primitive facades', () => {
    assert.equal(built.status, 0, built.stderr); assert.ok(buildDigest);
    const files = new Map(fs.readdirSync(release).map(name => [name, fs.readFileSync(path.join(release, name))]));
    assert.equal(artifactDigest(files, buildDigest), buildDigest);
    const worker = files.get('worker.js')!.toString('utf8');
    assert.equal(worker.split(JSON.stringify(buildDigest)).length, 2, 'the digest literal occurs exactly once');
    assert.ok(!worker.includes(JSON.stringify('0'.repeat(64))), 'the placeholder was substituted');
    assert.equal([...worker.matchAll(/importScripts\(/g)].length, 1);
    assert.match(worker, /importScripts\("hotel-injections\.js"\)/);
    const generated = generate({verify: true});
    for (const entry of Object.values(generated.entries) as {text: string}[]) assert.ok(!worker.includes(entry.text), 'no injected entry text in worker.js');
    const inputs = bundleHotelScript(path.join(packageDirectory, 'src/hotel/connector/runtime/entry.ts')).inputs.map(file => path.relative(packageDirectory, file));
    for (const facade of ['capture-page.ts', 'document-page.ts', 'network-page.ts', 'probe-page.ts']) assert.ok(!inputs.includes('src/hotel/connector/primitives/' + facade), facade);
    assert.ok(!inputs.some(file => file.includes('primitives/generated/')), 'generated module stays out of the worker graph');
    assert.ok(!inputs.some(file => /src\/hotel\/(flow|host|operations|worker)\.ts$/.test(file)), 'no 0.3 worker orchestration entry modules');
});

test('N10b: the built bundle text carries no 0.3 provider orchestration', () => {
    assert.equal(built.status, 0, built.stderr);
    for (const script of fs.readdirSync(release).filter(name => name.endsWith('.js'))) {
        const text = fs.readFileSync(path.join(release, script), 'utf8');
        const modules = [...text.matchAll(/^ *\/\/ (packages\/browser-extension\/src\/\S+)$/gm)].map(match => match[1]!.replace('packages/browser-extension/', ''));
        assert.ok(!modules.some(module => /^src\/hotel\/(flow|host|operations|worker|runtime)\.ts$/.test(module)), script + ': no 0.3 worker, flow, host, operations or runtime module');
        // Only the two injected page functions the 1.0 credential submission still uses may come from providers/*.
        assert.deepEqual(modules.filter(module => module.startsWith('src/hotel/providers/')), script === 'worker.js'
            ? ['src/hotel/providers/marriott/account-page.ts', 'src/hotel/providers/hilton/recovery-page.ts'] : [], script);
        for (const symbol of ['performHotelAccount', 'acceptHotelCommand', 'performHiltonPriceSearch', 'performIhgPriceSearch', 'performMarriottPublicPriceSearch', 'performHiltonRecovery', 'performIhgRecovery', 'performMarriottRecovery', 'performMarriottAccountProof'])
            assert.ok(!text.includes(symbol), script + ': ' + symbol);
    }
});

test('the untouched built worker.js connects to a fixture CLI host; every executeScript function is its generated reference byte for byte', {timeout: 180000}, async t => {
    assert.ok(buildDigest);
    const root = await connectionRoot(buildDigest);
    const extension = path.join(root.root, 'extension');
    fs.cpSync(release, extension, {recursive: true});
    fs.writeFileSync(path.join(extension, transportConfigurationFile), root.configuration);
    const pages = (url: string) => Object.values(providerPages).some(p => new URL(p.href).origin === new URL(url).origin) ? '<main><h1>Hotel</h1><form><label for="d">Destination</label><input id="d"></form></main>' : undefined;
    let realmJSON: JSON | undefined;
    const chrome = chromeMock({extensionId: root.connection.extensionId, pages, toRealm: value => realmJSON!.parse(JSON.stringify(value))});
    Object.assign(chrome.local, root.storage);
    const origin = 'chrome-extension://' + root.connection.extensionId;
    const sockets: WebSocket[] = [];
    // The worker realm's timers are tracked so the test can end the worker like Chrome does.
    const timeouts = new Set<ReturnType<typeof setTimeout>>(), intervals = new Set<ReturnType<typeof setInterval>>();
    let terminated = false;
    // After termination a late reconnect gets an inert socket that never opens.
    function RealmWebSocket(url: string) { if (terminated) return {readyState: 3, bufferedAmount: 0, addEventListener() {}, send() {}, close() {}}; const socket = new WebSocket(url, {origin}); sockets.push(socket); return socket; }
    const realmTimers = {
        setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => { const id = setTimeout(() => { timeouts.delete(id); fn(...args); }, ms); timeouts.add(id); return id; },
        clearTimeout: (id: ReturnType<typeof setTimeout>) => { timeouts.delete(id); clearTimeout(id); },
        setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => { const id = setInterval(fn, ms, ...args); intervals.add(id); return id; },
        clearInterval: (id: ReturnType<typeof setInterval>) => { intervals.delete(id); clearInterval(id); },
    };
    const realm = vm.createContext({chrome: chrome.api, URL, URLSearchParams, TextEncoder, TextDecoder, crypto: webcrypto, AbortController, AbortSignal,
        ...realmTimers, queueMicrotask, console, WebSocket: RealmWebSocket,
        fetch: async (url: string) => {
            const name = url.startsWith(origin + '/') ? url.slice(origin.length + 1) : '';
            const file = path.join(extension, name);
            if (!/^[a-z0-9][a-z0-9._-]*$/.test(name) || !fs.existsSync(file)) throw new TypeError('Failed to fetch');
            return {ok: true, text: async () => fs.readFileSync(file, 'utf8')};
        },
        importScripts: (...names: string[]) => { for (const name of names) loadHotelScript(realm, fs.readFileSync(path.join(extension, name), 'utf8'), name); }});
    // A realm-native structuredClone: like Chrome's, its results carry the worker realm's prototypes.
    vm.runInContext(realmStructuredClone, realm);
    realmJSON = vm.runInContext('JSON', realm) as JSON;
    vm.runInContext(fs.readFileSync(path.join(extension, 'worker.js'), 'utf8'), realm, {filename: 'worker.js'});
    const clients: HotelConnectorClient[] = [];
    t.after(async () => {
        terminated = true;
        for (const id of timeouts) clearTimeout(id);
        for (const id of intervals) clearInterval(id);
        for (const client of clients) await client.close();
        for (const socket of sockets) socket.terminate();
        chrome.dispose(); root.cleanup();
    });
    // The real wake path: the startup activation, then the reconnect alarm.
    const timer = setInterval(() => { for (const fn of chrome.listeners.alarm) fn({name: 'hotels-connector-wake'}); }, 200);
    t.after(() => clearInterval(timer));
    const client = await HotelConnectorClient.connect({enabled: true, root: root.root, hello: allCapabilitiesHello(), admissionMs: 20000});
    clients.push(client);
    assert.deepEqual((await client.host.ready(Date.now() + 5000)).hello.build, buildDigest, 'the loaded artifact authenticated with its own embedded build');
    for (const provider of ['hilton', 'ihg', 'marriott'] as const) {
        const reference = await client.open({provider, purpose: 'authentication', admissionMs: 10000});
        const call = <M extends Method>(method: M, params: Params<M>) => client.call(reference, method, params).catch((error: {code?: string}) => ({error: error.code}));
        const created = await client.call(reference, 'tab.create', {...providerPages[provider], intentId: randomHex()});
        const document = (await client.call(reference, 'tab.wait', {tab: created.tab, ready: 'complete'})).document;
        assert.ok(document, provider + ' document pinned');
        const probe = await client.call(reference, 'document.probe', {document, facts: ['document.ready']});
        assert.equal(probe.document.id, document.id, provider + ': the observed page function answered through the wire');
        await call('url.observe', {document, source: 'current-document'});
        await call(captures[provider].method, {document, ...captures[provider].params} as never);
        await call('network.observe', {document, endpoint: 'hilton.login-observer', durationMs: 2000});
        assert.deepEqual(await client.finish(reference), {closed: true, cleanup: 'complete'}, provider);
    }
    // The IHG anchor's lifecycle injections: retention captures the document with the packaged
    // pin probe; after a ledger epoch change (runtime.onStartup) adoption recovers it with the
    // same probe targeted at exactly that document.
    const lifecycleScripts = chrome.scripts.length;
    const retaining = await client.open({provider: 'ihg', purpose: 'authentication', admissionMs: 10000});
    const anchorTab = await client.call(retaining, 'tab.create', {...providerPages.ihg, intentId: randomHex()});
    await client.call(retaining, 'tab.wait', {tab: anchorTab.tab, ready: 'complete'});
    const {resource} = await client.call(retaining, 'tab.retain', {tab: anchorTab.tab, purpose: 'ihg-anchor'});
    assert.deepEqual(await client.finish(retaining), {closed: true, cleanup: 'complete'}, 'retained anchor');
    const epochOf = () => (chrome.session[ownedTabSessionKey] as {epoch: string} | undefined)?.epoch;
    const before = epochOf();
    for (const fn of chrome.listeners.startup) fn();
    for (let i = 0; i < 200 && epochOf() === before; i++) await new Promise(resolve => setTimeout(resolve, 25));
    assert.notEqual(epochOf(), before, 'the ledger epoch changed');
    const recovering = await client.open({provider: 'ihg', purpose: 'authentication', admissionMs: 10000});
    const adopted = await client.call(recovering, 'tab.adopt', {resource, purpose: 'ihg-anchor'});
    assert.equal(adopted.owned, true, 'the expired anchor was recovered by document proof');
    assert.deepEqual(await client.finish(recovering), {closed: true, cleanup: 'complete'}, 'recovered anchor');
    const lifecycle = chrome.scripts.slice(lifecycleScripts).filter(record => record.args.length === 1 && (record.args[0] === '' || record.args[0] === providerPages.ihg.href) && record.world === 'ISOLATED');
    const retainProbe = lifecycle.find(record => record.frameIds?.[0] === 0 && record.args[0] === providerPages.ihg.href && chrome.executed.includes(record));
    const recoverProbe = lifecycle.find(record => record.documentIds !== undefined && record.frameIds === undefined && record.args[0] === '' && chrome.executed.includes(record));
    assert.ok(retainProbe, 'retention dispatched the pin probe'); assert.ok(recoverProbe, 'recovery dispatched the exact-document pin probe');
    const generated = generate({verify: true}).entries as Record<string, {text: string; digest: string}>;
    const packaged = vm.runInContext(`globalThis[${JSON.stringify(packagedInjections.global)}]`, realm);
    const expected = new Map<string, unknown>([
        [manifest.document.providers.hilton, packaged.document.hilton], [manifest.capture.providers.hilton, packaged.capture.hilton], [manifest.network.providers.hilton, packaged.network.hilton],
        [probeSpecs.pin.entry, packaged.probes.pin], [probeSpecs.href.entry, packaged.probes.href], [probeSpecs.same.entry, packaged.probes.same],
    ]);
    const seen = new Set<string>();
    assert.ok(chrome.scripts.length > 10);
    for (const record of chrome.scripts) {
        const text = Function.prototype.toString.call(record.func);
        const name = [...expected.keys()].find(entry => generated[entry]!.text === text);
        assert.ok(name, `dispatched function ${record.func.name || '(anonymous)'} is a generated reference byte for byte`);
        assert.equal(sha256(text), generated[name]!.digest, name);
        assert.equal(record.func, expected.get(name), `${name} is the packaged worker-realm object`);
        seen.add(name);
    }
    assert.deepEqual([...seen].sort(), [...expected.keys()].sort(), 'every C1b entry, probes included, was dispatched by the artifact');
    for (const record of [retainProbe!, recoverProbe!]) assert.equal(record.func, packaged.probes.pin, 'the lifecycle dispatches the packaged pin probe object');
    for (const provider of ['ihg', 'marriott'] as const) {
        assert.equal(packaged.document[provider], packaged.document.hilton); assert.equal(packaged.capture[provider], packaged.capture.hilton);
    }
});

test('the built release carries the 1.0 self-reload page keyed by the embedded build; no 0.3 orchestration', () => {
    assert.equal(built.status, 0, built.stderr);
    assert.ok(fs.existsSync(path.join(release, 'reload.html')) && fs.existsSync(path.join(release, 'reload.js')));
    const page = fs.readFileSync(path.join(release, 'reload.js'), 'utf8');
    assert.match(page, /searchParams\.get\('build'\)/);
    assert.doesNotMatch(page, /manifest\.json|tabs\.getCurrent|version/, 'not the 0.3 version-keyed page');
    assert.equal([...page.matchAll(/chrome\.runtime\.reload\(\)/g)].length, 1);
});
