// Which extension enters a hotel's saved password, and what the sign-in does with each answer.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {PrimitiveGrant} from '../../browser-extension/src/primitives/client.js';
import {fencedRelay} from '../../password-extension/src/local/entry.js';
import type {PasswordSide} from '../../password-extension/src/local/index.js';
import type {HotelCredentialEntryRequest, HotelCredentialEntryResult} from '../src/connector/credential-entry.js';
import {LocalHotelOperation} from '../src/connector/operation.js';
import {hotelPassword, prepareEntry, type HotelPassword} from '../src/connector/password-route.js';
import {traceSeams} from '../src/connector/trace.js';
import {primitiveCredentials} from '../src/providers/connector-run.js';
import {marriottCredentialTargets, readLoginShape, type DomRead} from '../src/providers/marriott/page-facts.js';
import {marriottOperation} from '../src/providers/marriott/primitive-operation.js';

const signal = new AbortController().signal;
const facts = {form: {present: true, method: 'post'}, submitTarget: {sameForm: true}};
const theirs = {document: 'their-document', targets: 'their-targets', facts, factsDigest: 'their-digest'};
const confirmed = {document: 'document-1', facts, submitMethod: 'post', entry: {grant: 'their-session', document: 'their-document', prepared: theirs}};
/** A grant that notes every call. */
const recording = (calls: string[]) => ({id: 'grant-1', deadline: 1, epoch: 'epoch', onEvent: () => () => {}, close: async () => { calls.push('grant closed'); return {cleanup: 'confirmed'}; },
    call: async (command: string) => { calls.push(command); return command === 'credential.prepare' ? {targets: 'targets-1', facts, factsDigest: 'digest-1', submitMethod: 'post'} : {rows: []}; }}) as unknown as PrimitiveGrant;
/** The password extension's part, with one answer to `prepare` and one result of the entry, which is also its answer to the envelope. */
const extension = (calls: string[], answer: unknown, result?: HotelCredentialEntryResult, requests: HotelCredentialEntryRequest[] = []): HotelPassword => {
    const side = {prepare: async () => { calls.push('side prepare'); return answer; }, close: async () => { calls.push('side closed'); }} as unknown as PasswordSide;
    const password = hotelPassword('hilton', signal, async () => { calls.push('side opened'); return side; });
    return {...password, channel: async () => ({enter: async request => { requests.push(request); await fencedRelay(password.fence, async () => ({result}))({type: 'prepared-envelope'}, signal); return result!; }})};
};
/** A real operation holding the grant, as after its admission; nothing is connected. */
const operation = (grant: PrimitiveGrant, password?: HotelPassword): LocalHotelOperation => {
    const op = new (LocalHotelOperation as unknown as new (options: unknown) => LocalHotelOperation)({state: {source: 'hilton'}, logicVersion: '1.0.0', purpose: 'authentication', requiredMethods: []});
    Object.assign(op, {current: {source: 'hilton'}, client: {finish: async () => ({cleanup: 'confirmed'}), close: async () => {}}});
    (op as unknown as {hold(grant: PrimitiveGrant, password?: HotelPassword): void}).hold(grant, password);
    return op;
};
const step = {document: 'document-1', targets: {password: 'p', submit: 's'}, mode: 'native-set', submit: 'click', world: 'ISOLATED'} as const;
const driver = {prepareCredential: (op: LocalHotelOperation) => prepareEntry(op, op.primitive!, step, 'post')} as never;
const ticket = {ticket: {id: 'attempt-1'}} as never;
const signIn = async (op: LocalHotelOperation, seams = {}) => {
    const credentials = primitiveCredentials(op, 'personal', driver, (async () => undefined) as never, seams, 'unused');
    await credentials.prepare!(); await credentials.validate!();
    await credentials.invoke(ticket, signal, 0);
    return credentials.receipts.consume(ticket, 0, 0);
};
const never = {assertWorker: () => assert.fail('the other worker check'), credentialChannel: {enter: () => assert.fail('the other channel')}};

test('on: the page is checked under the browser extension\'s name and the ticket gets the password extension\'s', async t => {
    const calls: string[] = [], requests: HotelCredentialEntryRequest[] = [], causes: unknown[] = [];
    traceSeams.observe = record => { if (record.step === 'password-route') causes.push(record.cause); };
    t.after(() => { traceSeams.observe = undefined; });
    const op = operation(recording(calls), extension(calls, confirmed, {filled: true, submitted: 'dispatched', stage: 'done'}, requests));
    let validated: unknown;
    const call = op.primitive!.call;
    op.primitive!.call = (async (command: 'dom.read', params: {document: string}) => { validated = params.document; return call(command, params as never); }) as never;
    assert.equal(await signIn(op, never), 'submitted');
    await op.close();
    assert.deepEqual(calls, ['side opened', 'side prepare', 'dom.read', 'side closed', 'grant closed']);
    assert.equal(validated, 'document-1');
    assert.deepEqual(requests.map(r => [r.source, r.profile, r.grant, r.document, r.prepared]), [['hilton', 'personal', 'their-session', 'their-document', theirs]]);
    assert.deepEqual(causes, ['password-extension']);
});

test('off: the browser extension prepares and its own names go to its channel', async () => {
    const calls: string[] = [], requests: HotelCredentialEntryRequest[] = [];
    const op = operation(recording(calls));
    const channel = {enter: async (request: HotelCredentialEntryRequest) => { requests.push(request); return {filled: true, submitted: 'dispatched', stage: 'done'} as const; }};
    assert.equal(await signIn(op, {assertWorker: () => { calls.push('worker checked'); }, credentialChannel: channel}), 'submitted');
    assert.deepEqual(calls, ['worker checked', 'credential.prepare', 'dom.read']);
    assert.deepEqual(requests, [{source: 'hilton', profile: 'personal', ticket, grant: 'grant-1', document: 'document-1', prepared: {document: 'document-1', targets: 'targets-1', facts, factsDigest: 'digest-1'}}]);
});

test('before anything is entered: an extension that cannot be used leads to the person, a changed page ends as today', async () => {
    for (const [answer, expected] of [[{unavailable: 'not-connected'}, {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE', step: 'password-extension-not-connected'}],
        [{unavailable: 'cancelled'}, {code: 'cancelled'}], [{refused: 'wrong-field-type', changed: false}, {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE', step: 'password-extension-wrong-field-type'}],
        [{refused: 'not-confirmed', changed: true}, {code: 'CREDENTIAL_RECOVERY_UNAVAILABLE', step: 'password-extension-not-confirmed'}],
        [{refused: 'stale-handle', changed: true}, {code: 'document-changed', effect: 'none'}]] as const) {
        const calls: string[] = [];
        await assert.rejects(signIn(operation(recording(calls), extension(calls, answer)), never), expected);
        assert.deepEqual(calls, ['side opened', 'side prepare']);
    }
    for (const [reason, code] of [['not-paired', 'CREDENTIAL_RECOVERY_UNAVAILABLE'], ['worker-update-required', 'CREDENTIAL_WORKER_UPDATE_REQUIRED']] as const) {
        const calls: string[] = [];
        await assert.rejects(signIn(operation(recording(calls), hotelPassword('hilton', signal, async () => ({unavailable: reason}))), never), {code});
        assert.deepEqual(calls, []);
    }
});

test('after an unknown entry no name of the grant acts any more; reads and the cleanup still pass', async () => {
    const calls: string[] = [], op = operation(recording(calls), extension(calls, confirmed, {filled: true, submitted: 'unknown', stage: 'submit'}));
    const shared = await op.primitives().open({classes: [], ttlMs: 1}), marriott = marriottOperation(op);
    assert.equal(await signIn(op, never), 'unknown');
    calls.length = 0;
    const refused = {code: 'effect-unknown'};
    await assert.rejects(op.primitive!.call('tab.navigate', {tab: 'tab-1', url: 'https://www.hilton.com/'}), refused);
    await assert.rejects(shared.call('tab.present', {tab: 'tab-1'}), refused);
    await assert.rejects(marriott.call('tab.create', {route: 'marriott.home', href: 'https://www.marriott.com/', intentId: 'a'.repeat(32)}), refused);
    assert.deepEqual(calls, []);
    await shared.call('dom.read', {document: 'document-1', path: [{css: 'html'}], fields: ['tag']});
    await shared.call('tab.close', {tab: 'tab-1'});
    await op.close();
    assert.deepEqual(calls, ['dom.read', 'tab.close', 'side closed', 'grant closed']);
});

test('Marriott: a withheld username says nothing about being prefilled; one that can be read still does', async () => {
    const attributes = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => ({name, value}));
    const page = (username: object): DomRead => async ({path, digest}) => {
        const css = (path[0] as {css: string}).css;
        const rows = digest ? [{visible: true, ...username}] : css === 'form' ? [{node: 'form', attributes: attributes({method: 'post'})}]
            : css === 'input' ? [{node: 'u', visible: true, attributes: attributes({type: 'text'}), props: {readOnly: true}}, {node: 'p', visible: true, attributes: attributes({type: 'password'}), props: {type: 'password'}}]
            : css.startsWith('button') ? [{node: 's', visible: true, tag: 'button', text: 'Sign In', props: {}}] : [];
        return {rows, total: rows.length, complete: true} as never;
    };
    const prefill = async (username: object) => (await readLoginShape(page(username), 'document-1', 'https://www.marriott.com/sign-in.mi'))['username-prefill'];
    assert.equal(await prefill({redacted: true, digest: null}), 'unknown');
    assert.equal(await prefill({digest: 'f'.repeat(64)}), 'prefilled');
    // Read before the page is marked: a locked, remembered username is left as it is.
    assert.deepEqual((await marriottCredentialTargets(page({digest: 'f'.repeat(64)}), 'document-1'))?.targets, {password: 'p', submit: 's'});
});
