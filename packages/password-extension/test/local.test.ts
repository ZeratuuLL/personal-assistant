/** The local side: how elements are named, when an entry may go on, the fence, the switch, the pairing order. */
import {isolatedHome} from '../../flight-harness/test/isolated-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {beginPairing, finishPairing, pairingSignature} from '../../browser-extension/src/hotel/connector/credentials/bootstrap.js';
import type {IdentityStore} from '../../browser-extension/src/hotel/connector/credentials/crypto.js';
import type {PrimitiveGrant} from '../../browser-extension/src/primitives/client.js';
import {commandActs, commandNames} from '../../browser-extension/src/primitives/wire.js';
import {pinnedWorker} from '../../credential-worker/src/prepared-recovery/store.js';
import {acts, createFence} from '../src/local/fence.js';
import {NoAnswer, Refused} from '../src/local/client.js';
import {fencedRelay, settled} from '../src/local/entry.js';
import {prepareStep, type Ask} from '../src/local/naming.js';
import {pairExtension, pinsAgree} from '../src/local/pair.js';
import {extensionFolder} from '../src/local/state.js';
import {passwordRoute, sitesFile, switchSite} from '../src/local/switch.js';
import {Pairing, pairingProof} from '../src/pairing.js';
import {passwordStore, memoryArea} from '../src/store.js';

const id = (c: string) => c.repeat(32);
/** A form's elements in order; `withheld` are the ones the browser extension takes no attribute on. */
function page(children: string[], withheld: string[], confirm: (node: string) => string | undefined) {
    const calls: string[] = [], marks: Record<string, string> = {};
    const call = async (command: string, params: any) => {
        if (command === 'dom.act') { const {node, action} = params; calls.push(`${action.name} on ${node}`); marks[`${action.name} ${node}`] = action.value; return {performed: true, urlChanged: false}; }
        const {root, path: [step], attributes} = params;
        if (step === 'parent') return {rows: [{node: 'form'}]};
        if (step.css === 'html') return {rows: [{node: 'html'}]};
        if (step.css) return {rows: children.map(node => ({node}))};
        if (!attributes) return {rows: [{tag: 'input', ...withheld.includes(root) ? {redacted: true} : {}}]};
        const value = confirm(root);
        if (value === undefined) throw Object.assign(new Error(), {code: 'stale-handle'});
        return {rows: [{attributes: [{name: attributes[0], value}]}]};
    };
    return {calls, marks, grant: {call} as unknown as PrimitiveGrant};
}
const none = {tag: 'input', type: 'text', autocomplete: '', inForm: true};
const answer = (confirm: Record<string, string>) => ({session: id('1'), document: id('2'), targets: id('3'), factsDigest: 'f'.repeat(64), submitMethod: 'post', confirm,
    facts: {origin: '', top: true, mode: 'native-set', submit: 'click', world: 'ISOLATED', username: none, password: none, submitTarget: {...none, sameForm: true}, form: {present: true, actionOrigin: null, method: 'post', target: '', baseOrigin: ''}, destination: '', check: null}});
const step = {document: id('d'), targets: {username: 'user', password: 'pass', submit: 'button'}, mode: 'native-set', submit: 'click', world: 'ISOLATED'} as const;
const confirmed: Record<string, string> = {user: id('a'), pass: id('b'), button: id('c')}, ours = answer({username: id('a'), password: id('b'), submit: id('c')});

test('the private mark comes last, and an entry keeps the browser extension\'s document beside the other names', async () => {
    const {calls, grant} = page(['label', 'user', 'pass', 'button'], ['pass'], node => confirmed[node]);
    const result = await prepareStep({...step, grant, post: async () => { calls.push('post'); }}, async () => { calls.push('prepare'); return ours; });
    assert.deepEqual(calls, ['post', 'data-pa-field on user', 'data-pa-field on form', 'data-pa-field on button', 'data-pa-tab on html', 'data-pa-private on html', 'prepare']);
    assert.ok('entry' in result);
    assert.deepEqual([result.document, result.entry.grant, result.entry.document, result.entry.prepared.targets], [id('d'), id('1'), id('2'), id('3')]);
});

test('a withheld field is named by one mark on its parent, any other by its own', async () => {
    const {marks, grant} = page(['user', 'pass', 'button'], ['user', 'pass'], node => confirmed[node]);
    let fields: object | undefined;
    await prepareStep({...step, grant}, async request => { fields = request.fields; return ours; });
    const form = marks['data-pa-field form'];
    assert.deepEqual(fields, {username: `[data-pa-field="${form}"] > :nth-child(1)`, password: `[data-pa-field="${form}"] > :nth-child(2)`, submit: `[data-pa-field="${marks['data-pa-field button']}"]`});
});

test('no entry when another element was found or a field was replaced', async () => {
    const run = (confirm: (node: string) => string | undefined) => prepareStep({...step, grant: page(['user', 'pass', 'button'], ['pass'], confirm).grant}, async () => ours);
    assert.deepEqual(await run(node => node === 'button' ? id('9') : confirmed[node]), {refused: 'not-confirmed', changed: true});
    assert.deepEqual(await run(node => node === 'pass' ? undefined : confirmed[node]), {refused: 'stale-handle', changed: true});
});

test('once a fill may have been sent unnoticed the shared grant takes no acting command, by the browser extension\'s own rules', async () => {
    const samples = commandNames.flatMap((command): [typeof command, unknown][] => command === 'dom.batch' ? [[command, {steps: [{op: 'find'}]}], [command, {steps: [{op: 'find'}, {op: 'act'}]}]]
        : command === 'request.send' ? [[command, {method: 'GET'}], [command, {method: 'POST'}]] : [[command, {}]]);
    for (const [command, params] of samples) assert.equal(acts(command, params), commandActs(command, params), command);

    const passed: string[] = [], fence = createFence(() => Object.assign(new Error(), {code: 'effect-unknown'}));
    const grant = fence.wrap({call: async (command: string) => { passed.push(command); }} as unknown as PrimitiveGrant);
    await grant.call('dom.act', {} as never);
    fence.trip();
    await assert.rejects(grant.call('dom.act', {} as never), {code: 'effect-unknown'});
    await grant.call('dom.read', {} as never);
    assert.deepEqual(passed, ['dom.act', 'dom.read']);

    const ack = (submitted: string) => async () => ({type: 'prepared-ack', result: {filled: true, submitted, stage: 'done'}}), fails = (error: Error) => async () => { throw error; };
    const trips = async (type: string, relay: () => Promise<unknown>) => {
        const one = createFence(() => new Error());
        await fencedRelay(one, relay)({type}, new AbortController().signal).catch(() => {});
        return one.tripped;
    };
    for (const relay of [ack('unknown'), async () => ({}), fails(new Refused('internal-error')), fails(new NoAnswer('not-connected', true))]) assert.equal(await trips('prepared-envelope', relay), true);
    for (const relay of [ack('dispatched'), ack('not-dispatched'), fails(new Refused('pin-mismatch')), fails(new NoAnswer('not-connected', false))]) assert.equal(await trips('prepared-envelope', relay), false);
    assert.equal(await trips('prepared-hello', fails(new NoAnswer('not-connected', true))), false);
});

test('a worker that ended early does not end the wait for the extension\'s answer', async () => {
    for (const [submitted, tripped] of [['dispatched', false], ['unknown', true]] as const) {
        const fence = createFence(() => new Error()), teardown = new AbortController(), order: string[] = [];
        /** Answers later, unless its signal ends the wait. */
        const extension = (_frame: unknown, signal: AbortSignal) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new NoAnswer('cancelled', true)));
            setTimeout(() => { order.push('answered'); resolve({type: 'prepared-ack', result: {submitted}}); }, 20);
        });
        const result = await settled(extension, fence, new AbortController().signal, async relay => {
            void relay({type: 'prepared-envelope'}, teardown.signal).catch(() => {});
            teardown.abort();
            return {submitted: 'unknown', stage: 'no-receipt'};
        });
        order.push('returned');
        assert.deepEqual([result.stage, fence.tripped, order], ['no-receipt', tripped, ['answered', 'returned']]);
    }
});

test('only a listed site takes the new route, and an unreadable list never means the old one', () => {
    assert.equal(passwordRoute('hilton'), 'browser-extension');
    switchSite('hilton', true); switchSite('delta', true); switchSite('delta', false);
    assert.deepEqual(['hilton', 'delta'].map(passwordRoute), ['password-extension', 'browser-extension']);
    fs.writeFileSync(sitesFile(), '{"version":1,"on":["hil');
    assert.deepEqual(['hilton', 'delta', 'expedia'].map(passwordRoute), ['password-extension', 'password-extension', 'browser-extension']);
});

test('pairing uses a code of its own once, leaves no trace of it and ends with both pins equal', async () => {
    const extensionId = 'a'.repeat(32), build = 'b'.repeat(64), signal = new AbortController().signal, file = path.join(extensionFolder(), 'pairing.json');
    assert.ok(file.startsWith(isolatedHome));
    const store = passwordStore(memoryArea()), codes: string[] = [];
    const pairing = new Pairing({store, extensionId, build, authority: async () => JSON.parse(fs.readFileSync(file, 'utf8'))});
    const extension = {build, request: async (_kind: unknown, {message}: any) => {
        if (message.kind === 'pairing-state') return {kind: 'pairing-state', pin: await store.readPin() ?? null};
        if (message.code) { codes.push(message.code); assert.ok(!fs.readFileSync(file, 'utf8').includes(message.code)); }
        return pairing.handle(message);
    }} as Parameters<typeof pairExtension>[0];
    let identity: unknown, workerPin: unknown, session: Awaited<ReturnType<typeof beginPairing>>, theirs: any, authorization: any;
    const workerStore: IdentityStore = {readIdentity: async () => identity, readPin: async () => workerPin, writeIdentity: async v => { identity = v; }, writePin: async v => { workerPin = v; }};
    const worker = {close: () => {}, ask: async (message: any) => {
        if (message.action === 'begin') { authorization = message.authorization; session = await beginPairing(workerStore, 'signed-worker', authorization, message.bootstrapId); return session.offer; }
        if (message.action === 'sign') { theirs = message.offer; return {signature: await pairingSignature(session, theirs)}; }
        return finishPairing(workerStore, session, theirs, message.connectorSignature, message.workerSignature, authorization);
    }};
    const pin = await pairExtension(extension, worker, extensionId, signal);
    assert.ok(pinsAgree(pin, await pinnedWorker(workerStore)));
    assert.equal(fs.existsSync(file), false);
    await assert.rejects(pairExtension(extension, worker, extensionId, signal), {code: 'already-paired'});
    assert.equal(codes.length, 1);
});

test('an answer from a program that knows only the connection token does not reach the worker', async () => {
    const extensionId = 'a'.repeat(32), build = 'b'.repeat(64), sent: unknown[] = [];
    const {offer} = await beginPairing({readIdentity: async () => undefined, readPin: async () => undefined, writeIdentity: async () => {}, writePin: async () => {}}, 'connector',
        {mode: 'trusted-deliberate-installation', installationId: 'c'.repeat(64)}, id('d'));
    const impostor = {build, request: async (_kind: unknown, {message}: any) => {
        sent.push(message);
        const own = {...offer, bootstrapId: message.bootstrapId};
        return {kind: 'pairing-offer', offer: own, proof: await pairingProof('0'.repeat(64), 'offer', own)};
    }} as Parameters<typeof pairExtension>[0];
    const worker = {close: () => {}, ask: async () => assert.fail('reached the worker')};
    await assert.rejects(pairExtension(impostor, worker, extensionId, new AbortController().signal), /did not prove/);
    assert.deepEqual(sent.map(message => Object.keys(message as object)), [['kind', 'bootstrapId']]);
});
