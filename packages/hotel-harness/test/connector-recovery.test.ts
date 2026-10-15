import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {ConnectorError} from '../src/connector/client.js';
import {HotelRecoveryPolicy, type CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer, type ReceiptAccess} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {localFixture, identity, legacyInstallationId} from './fixtures/connector-operation.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {marriottState} from '../../hotel-state/src/marriott.js';

// Adapted policy regressions from a7b47ee/4c99e54; a9ad0ee's human wait is an
// owned-tab contract here. Provider document mechanics belong to N3/N5.

const forbidden: CredentialRecovery = {invoke: async () => assert.fail('suppressed requests never invoke the accessor'), receipts: new ReceiptConsumer({take: async () => assert.fail('no receipt requested'), verify: async () => false, workerKeyId: 'worker', connectorKeyId: 'connector'})};

for (const source of ['hilton', 'ihg', 'marriott'] as const) {
    for (const first of ['authenticated', 'signed-out', 'unavailable', 'context-changed'] as const) test(`G6 ${source} suppressed ${first} resolves by fresh proof or owned human login and continues once`, async t => {
        const f = await localFixture(t, source); await f.suppress();
        const op = await f.open(); let reads = 0, work = 0;
        f.hooks.proof = async (op, salt) => ++reads === 1 && first !== 'authenticated' ? {status: first} : f.authenticated(op, salt);
        const policy = new HotelRecoveryPolicy(op, f.driver, forbidden);
        try {
            assert.equal(await policy.run(async () => {work++; assert.equal(Object.keys((await f.state.snapshot()).markers).length, 0); return 'original';}), 'original');
            assert.equal(work, 1); assert.equal(f.events.filter(event => event === 'human.wait').length, first === 'authenticated' ? 0 : 1);
            await assert.rejects(policy.run(async () => {work++;}), {code: 'effect-unknown'});
            assert.equal(work, 1);
        } finally {await op.close();}
    });
    for (const fault of ['mismatch', 'bad-proof', 'historical', 'wrong-operation', 'network', 'permission', 'refusal', 'cleanup', 'human-timeout', 'cancel', 'lost-after-human', 'marker-replaced'] as const) test(`G6 ${source} suppressed ${fault} retains suppression without submission or original work`, async t => {
        const f = await localFixture(t, source), armed = await f.suppress(), before = {...armed.markers};
        const controller = new AbortController(), op = await f.open({signal: controller.signal}); let reads = 0, work = 0;
        f.hooks.proof = async (operation, salt) => {
            reads++;
            if (['human-timeout', 'cancel', 'lost-after-human'].includes(fault) && reads === 1) return {status: 'unavailable'};
            if (fault === 'lost-after-human') return {status: 'signed-out'};
            if (fault === 'network') throw new ConnectorError('network-error');
            if (fault === 'permission') throw new ConnectorError('permission-required');
            if (fault === 'refusal') throw new ConnectorError('access-denied');
            const value = f.authenticated(operation, salt);
            assert.equal(value.status, 'authenticated');
            if (value.status !== 'authenticated') throw Error();
            if (fault === 'mismatch') value.proof.identityDigest = '9'.repeat(64);
            if (fault === 'bad-proof') value.proof.salt = '9'.repeat(64);
            if (fault === 'historical') value.capturedAt = 1;
            if (fault === 'wrong-operation') value.owner = {...value.owner, operationId: '9'.repeat(32)};
            if (fault === 'marker-replaced') {
                const file = Object.keys(before)[0]!, marker = JSON.parse(fs.readFileSync(file, 'utf8'));
                marker.createdAt++; fs.writeFileSync(file, JSON.stringify(marker));
            }
            return value;
        };
        f.hooks.event = async event => {
            if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
            if (event === 'human.wait' && fault === 'human-timeout') throw new ConnectorError('timeout');
            if (event === 'human.wait' && fault === 'cancel') controller.abort();
        };
        const codes = {mismatch: 'IDENTITY_MISMATCH', 'bad-proof': 'UNEXPECTED_RESPONSE', historical: 'UNEXPECTED_RESPONSE', 'wrong-operation': 'UNEXPECTED_RESPONSE', network: 'network-error', permission: 'permission-required', refusal: 'access-denied', cleanup: 'cleanup-unconfirmed', 'human-timeout': 'timeout', cancel: 'cancelled', 'lost-after-human': source === 'marriott' ? 'SESSION_UNKNOWN' : 'SIGNED_OUT', 'marker-replaced': 'PROFILE_MISMATCH'};
        try {
            await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;}), {code: codes[fault]});
            assert.equal(work, 0);
            for (const [file, value] of Object.entries(before)) {
                assert.equal(fs.existsSync(file), true);
                if (fault !== 'marker-replaced') assert.equal(fs.readFileSync(file, 'utf8'), value);
            }
        } finally {await op.close(true);}
    });
    for (const failure of ['retrieval', 'final-proof']) test(`G6 ${source} ${failure} after manual resolution never repeats recovery or original work`, async t => {
        const f = await localFixture(t, source); await f.suppress();
        const op = await f.open(); let reads = 0, work = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 || (work > 0 && failure === 'final-proof') ? {status: 'signed-out'} : f.authenticated(operation, salt);
        try {
            await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++; if (failure === 'retrieval') throw new HotelError('SIGNED_OUT');}), {code: 'SIGNED_OUT'});
            assert.equal(work, 1); assert.equal(f.events.filter(event => event === 'human.wait').length, 1);
        } finally {await op.close();}
    });
}

test('G6 historical cache cannot clear or bypass suppressed account proof', async t => {
    const f = await localFixture(t, 'hilton'), markers = (await f.suppress()).markers, op = await f.open(); let cacheReads = 0;
    f.hooks.proof = async () => {throw new HotelError('IDENTITY_MISMATCH');};
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {cacheReads++; return {cached: true};}), {code: 'IDENTITY_MISMATCH'});
        assert.equal(cacheReads, 0); assert.deepEqual((await f.state.snapshot()).markers, markers);
    } finally {await op.close();}
});

for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`G6 every new ${source} binding requires nonce-bound human confirmation and a second matching proof`, async t => {
    const f = await localFixture(t, source, {bound: false}), op = await f.open();
    try {
        await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.ok((await f.state.snapshot()).binding));
        assert.deepEqual(f.events.filter(event => ['proof', 'consent.request'].includes(event)), ['proof', 'consent.request', 'proof', 'proof']);
        assert.equal((await f.state.snapshot()).binding!.identityDigest, identity.identityDigest);
        if (source === 'ihg') assert.equal((await f.state.snapshot()).binding!.source, 'ihg');
    } finally {await op.close();}
});
// N3: a leftover marker blocks saved credentials, not verification. An authenticated fresh
// proof goes straight to the nonce-bound confirmation, its matching re-proof, cleanup and binding.
test('G6 suppressed unbound Marriott with an authenticated proof needs consent, not human sign-in or credentials', async t => {
    const f = await localFixture(t, 'marriott', {bound: false}); await f.suppress(); const op = await f.open();
    let consented = false, settled = 0;
    f.hooks.event = async event => {
        if (event === 'consent.request') consented = true;
        if (event === 'settle' && ++settled === 1) {assert.equal(consented, true); assert.notDeepEqual((await f.state.snapshot()).markers, {}, 'markers survive until verified()');}
    };
    try {
        await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {});
        assert.deepEqual(f.events.filter(event => ['proof', 'human-tab', 'human.wait', 'consent.request', 'settle'].includes(event)), ['proof', 'consent.request', 'proof', 'settle', 'proof', 'settle']);
        assert.equal((await f.state.snapshot()).binding!.identityDigest, identity.identityDigest);
        assert.deepEqual((await f.state.snapshot()).markers, {});
    } finally {await op.close();}
});
test('G6 suppressed unbound Marriott without an authenticated proof uses the owned human tab, never saved credentials', async t => {
    for (const first of ['signed-out', 'unavailable', 'context-changed'] as const) {
        const f = await localFixture(t, 'marriott', {bound: false}); await f.suppress(); const op = await f.open(); let reads = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: first} : f.authenticated(operation, salt);
        try {
            await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {});
            assert.equal(f.events.filter(event => event === 'human.wait').length, 1);
            assert.equal(f.events.filter(event => event === 'consent.request').length, 1);
            assert.deepEqual((await f.state.snapshot()).markers, {});
        } finally {await op.close();}
    }
});
for (const source of ['hilton', 'ihg'] as const) test(`G6 unbound signed-out ${source} uses human sign-in before confirmation without inventing bootstrap suppression`, async t => {
    const f = await localFixture(t, source, {bound: false}), op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    try {
        await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {});
        assert.equal(f.events.filter(event => event === 'human.wait').length, 1);
        assert.equal(f.events.filter(event => event === 'consent.request').length, 1);
        assert.deepEqual((await f.state.snapshot()).markers, {});
    } finally {await op.close();}
});
for (const fault of ['decline', 'unanswered', 'changed-proof', 'cleanup', 'cancel-at-commit'] as const) test(`G6 new Marriott ${fault} cannot establish binding or clear bootstrap suppression`, async t => {
    const f = await localFixture(t, 'marriott', {bound: false}); await f.suppress();
    const controller = new AbortController(), op = await f.open({signal: controller.signal}); let consent = false;
    f.hooks.event = async event => {
        if (event === 'consent.request') {consent = true; if (fault === 'decline') throw new ConnectorError('cancelled'); if (fault === 'unanswered') throw new ConnectorError('timeout');}
        if (event === 'settle' && fault === 'cleanup') throw new ConnectorError('cleanup-unconfirmed');
        if (event === 'settle' && fault === 'cancel-at-commit') controller.abort();
    };
    f.hooks.proof = async (operation, salt) => {const value = f.authenticated(operation, salt); if (fault === 'changed-proof' && consent && value.status === 'authenticated') value.proof.identityDigest = '9'.repeat(64); return value;};
    const codes = {decline: 'cancelled', unanswered: 'timeout', 'changed-proof': 'IDENTITY_MISMATCH', cleanup: 'cleanup-unconfirmed', 'cancel-at-commit': 'cancelled'};
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()), {code: codes[fault]});
        const state = await f.state.snapshot(); assert.equal(state.binding, undefined); assert.notDeepEqual(state.markers, {});
        assert.equal(f.events.includes('human.wait'), false);
    } finally {await op.close(true);}
});
test('G6 Marriott fresh bound proof clears bootstrap and account markers only after cleanup', async t => {
    const f = await localFixture(t, 'marriott');
    marriottState.suppress(f.directory, marriottState.read(f.directory, f.profile), identity.salt);
    marriottState.suppressMarriottRecovery(f.directory, f.profile, marriottState.read(f.directory, f.profile).binding!);
    const op = await f.open(); let settled = false;
    f.hooks.event = async event => {if (event === 'settle' && !settled) {assert.equal(Object.keys((await f.state.snapshot()).markers).length, 2); settled = true;}};
    try {await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.deepEqual((await f.state.snapshot()).markers, {}));}
    finally {await op.close();}
});

function credentialFixture(event: (ticket: CredentialTicket) => Promise<void>, modify: (receipt: SubmissionReceipt) => unknown = receipt => receipt) {
    let receipt: unknown, ticket: CredentialTicket, taken = false, invokes = 0;
    const access: ReceiptAccess = {workerKeyId: 'worker', connectorKeyId: 'connector', verify: async () => true,
        async take() {if (taken) return undefined; taken = true; return receipt;}};
    const credentials: CredentialRecovery = {receipts: new ReceiptConsumer(access),
        async invoke(value) {
            invokes++; ticket = structuredClone(value); await event(ticket);
            receipt = modify({version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed', signature: 'fixture-signature'});
            return 'dispatched';
        }};
    return {credentials, access, invokes: () => invokes, ticket: () => ticket!};
}
for (const mechanical of ['submitted', 'not-submitted', 'unknown'] as const) test(`G6 ${mechanical} receipt is consumed once and fresh proof alone resolves suppression`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open(); let reads = 0, work = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    const c = credentialFixture(async () => {f.unlocked(); assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1);}, receipt => ({...receipt, mechanical}));
    try {
        await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => {work++;});
        assert.equal(c.invokes(), 1); assert.equal(work, 1); assert.equal(reads, 3);
        await assert.rejects(new ReceiptConsumer(c.access).consume(c.ticket(), 1, op.deadline), {code: 'receipt-invalid'});
    } finally {await op.close();}
});
const invalidReceipts: Record<string, (receipt: SubmissionReceipt) => unknown> = {
    missing: () => undefined, malformed: () => ({version: 1}), 'wrong-operation': r => ({...r, owner: {...r.owner, operationId: '9'.repeat(32)}}),
    'wrong-action': r => ({...r, actionId: '9'.repeat(32)}), 'wrong-ticket': r => ({...r, ticketId: '9'.repeat(32)}), 'wrong-provider': r => ({...r, provider: 'ihg'}),
    'changed-pin': r => ({...r, connectorKeyId: 'other'}), future: r => ({...r, completedAt: Date.now() + 60000}),
    authenticated: r => ({...r, workerStatus: 'authenticated'}), secret: r => ({...r, password: 'must-be-rejected'}),
};
for (const [fault, modify] of Object.entries(invalidReceipts)) test(`G6 ${fault} receipt preserves uncertainty across a new local operation and cannot authorize resubmission`, async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const c = credentialFixture(async () => f.unlocked(), modify);
    try {await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()), {code: 'receipt-invalid'});}
    finally {await op.close(true);}
    assert.equal(c.invokes(), 1); assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1);
    const next = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    try {await new HotelRecoveryPolicy(next, f.driver, forbidden).run(async () => {});}
    finally {await next.close();}
    assert.equal(c.invokes(), 1);
});
for (const fault of ['lost-acknowledgment', 'timeout', 'cancelled', 'reload'] as const) test(`G6 accessor ${fault} preserves durably armed suppression and is never replayed`, async t => {
    const f = await localFixture(t, 'marriott'), op = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    let calls = 0;
    const credentials: CredentialRecovery = {...forbidden, invoke: async () => {calls++; f.unlocked(); assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1); throw new ConnectorError(fault === 'timeout' ? 'timeout' : fault === 'cancelled' ? 'cancelled' : 'effect-unknown');}};
    const policy = new HotelRecoveryPolicy(op, f.driver, credentials);
    try {
        await assert.rejects(policy.run(async () => assert.fail()));
        await assert.rejects(policy.run(async () => assert.fail()), {code: 'effect-unknown'});
        assert.equal(calls, 1); assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1);
    } finally {await op.close(true);}
});
test('G6 absent credentials continue in owned human tab while suppression remains armed', async t => {
    const f = await localFixture(t, 'marriott'), op = await f.open(); let reads = 0, invokes = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
    f.hooks.event = async event => {if (event === 'human.wait') assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1);};
    const credentials: CredentialRecovery = {...forbidden, invoke: async () => {invokes++; return 'credentials-unavailable';}};
    try {await new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => {}); assert.equal(invokes, 1);}
    finally {await op.close();}
});
for (const fault of ['timeout', 'cancelled'] as const) test(`G6 pending accessor ${fault} aborts without consuming receipts or clearing suppression on late completion`, async t => {
    t.mock.timers.enable({apis: ['Date'], now: Date.now()});
    const f = await localFixture(t, 'hilton'); f.hooks.acceptedDuration = 100;
    const controller = new AbortController(), op = await f.open({signal: controller.signal});
    f.hooks.proof = async () => ({status: 'signed-out'});
    let release!: () => void, signal: AbortSignal | undefined;
    const credentials: CredentialRecovery = {...forbidden, invoke: async (_ticket, current) => {
        signal = current;
        const pending = new Promise<void>(resolve => {release = resolve;});
        if (fault === 'cancelled') controller.abort();
        await pending; return 'dispatched';
    }};
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, credentials).run(async () => assert.fail()), {code: fault});
        assert.equal(signal?.aborted, true);
        release(); await new Promise(resolve => setImmediate(resolve));
        assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1);
        assert.equal(f.events.filter(event => event === 'proof').length, 1);
    } finally {await op.close(true);}
});
test('G6 invalid receipt signature cannot authenticate or release suppression', async t => {
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.proof = async () => ({status: 'signed-out'});
    const c = credentialFixture(async () => {}); c.access.verify = async () => false;
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => assert.fail()), {code: 'receipt-invalid'});
        assert.equal(Object.keys((await f.state.snapshot()).markers).length, 1);
    } finally {await op.close(true);}
});
for (const source of ['hilton', 'ihg', 'marriott'] as const) test(`G6 explicit ${source} manual resolution uses the owned tab without saved credentials or reauthorization`, async t => {
    const f = await localFixture(t, source), op = await f.open(); let reads = 0;
    f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'unavailable'} : f.authenticated(operation, salt);
    try {
        await new HotelRecoveryPolicy(op, f.driver, forbidden, 'manual').run(async () => {});
        assert.equal(f.events.filter(event => event === 'human.wait').length, 1);
        assert.deepEqual((await f.state.snapshot()).markers, {});
    } finally {await op.close();}
});
// N3: the connector refuses to present a sign-in tab that already left its page (redirected
// before or during presentation). Only a fresh proof decides, never the redirect.
for (const [name, after, code] of [['authenticated', 'authenticated', undefined], ['signed-out', 'signed-out', 'SESSION_UNKNOWN'], ['unavailable', 'unavailable', 'SESSION_UNKNOWN']] as const)
    for (const bound of [true, false]) test(`G6 a refused sign-in presentation re-proves: ${name} ${bound ? 'bound' : 'unbound'} ${code ? 'is an explicit unknown' : 'continues'}`, async t => {
        const f = await localFixture(t, 'marriott', {bound}); await f.suppress(); const op = await f.open(); let reads = 0, work = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : after === 'authenticated' ? f.authenticated(operation, salt) : {status: after};
        f.hooks.event = async event => {if (event === 'human.wait') throw new ConnectorError('unauthorized-action');};
        const before = await f.state.snapshot();
        try {
            const run = new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;});
            if (code) {
                await assert.rejects(run, {code});
                assert.equal(work, 0); assert.deepEqual((await f.state.snapshot()).markers, before.markers); assert.deepEqual((await f.state.snapshot()).binding, before.binding);
            } else {
                await run;
                assert.equal(work, 1); assert.deepEqual((await f.state.snapshot()).markers, {});
                assert.equal(f.events.filter(event => event === 'consent.request').length, bound ? 0 : 1);
            }
            assert.equal(reads, code ? 2 : bound ? 3 : 4);
        } finally {await op.close(true);}
    });
// N3 review 3: the Marriott re-proof is scoped. For Hilton and IHG a refused presentation stays
// terminal: no re-proof, no work, marker bytes preserved.
for (const source of ['hilton', 'ihg'] as const) for (const mode of ['session-first', 'manual'] as const)
    test(`G6 ${source} ${mode} refused sign-in presentation stays terminal with the marker preserved`, async t => {
        const f = await localFixture(t, source); await f.suppress(); const op = await f.open(); let reads = 0, work = 0;
        f.hooks.proof = async (operation, salt) => ++reads === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt);
        f.hooks.event = async event => {if (event === 'human.wait') throw new ConnectorError('unauthorized-action');};
        const before = await f.state.snapshot();
        try {
            await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden, mode).run(async () => {work++;}), {code: 'unauthorized-action'});
            assert.equal(reads, 1); assert.equal(work, 0);
            assert.deepEqual((await f.state.snapshot()).markers, before.markers); assert.notDeepEqual(before.markers, {});
        } finally {await op.close(true);}
    });
test('G6 search authority cannot create human recovery tabs or establish a new binding', async t => {
    const f = await localFixture(t, 'marriott', {bound: false}), op = await f.open({purpose: 'search'});
    try {
        await assert.rejects(new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => assert.fail()), {code: 'unauthorized-action'});
        assert.equal(f.events.includes('proof'), false); assert.equal(f.events.includes('human-tab'), false);
    } finally {await op.close();}
});

/** Every private state byte under the profile directory (bindings, suppression, routes). */
function stateBytes(directory: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (dir: string) => { for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full); else if (entry.isFile()) out[path.relative(directory, full)] = fs.readFileSync(full, 'utf8');
    } };
    walk(directory); return out;
}

test('Ruling 6 IHG binding, discovery and observation alias carry one identical 64-hex installation value', async t => {
    const f = await localFixture(t, 'ihg', {bound: false}), op = await f.open();
    try {
        assert.equal(op.installationId, legacyInstallationId); assert.equal(f.discovery.installationId, legacyInstallationId);
        const result = await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => 'done');
        assert.equal(result, 'done');
        assert.equal(ihgState.readIhgBinding(f.directory, f.profile)?.installationId, legacyInstallationId);
    } finally {await op.close();}
});

for (const [name, alias] of [['missing', undefined], ['32-hex', legacyInstallationId.slice(0, 32)], ['uppercase', legacyInstallationId.toUpperCase()], ['different', 'a'.repeat(64)]] as const)
    for (const bound of [true, false]) test(`Ruling 6 IHG ${bound ? 'bound' : 'new-binding'} evidence with a ${name} installation alias fails closed without rebinding or clearing suppression`, async t => {
        const f = await localFixture(t, 'ihg', {bound}); if (bound) await f.suppress();
        const before = stateBytes(f.directory), op = await f.open(); let work = 0;
        f.hooks.proof = async (operation, salt) => {
            const {legacyInstallationId: _, ...rest} = f.authenticated(operation, salt) as Extract<ReturnType<typeof f.authenticated>, {status: 'authenticated'}>;
            return alias === undefined ? rest : {...rest, legacyInstallationId: alias};
        };
        try {
            const error = await new HotelRecoveryPolicy(op, f.driver, forbidden).run(async () => {work++;}).then(() => assert.fail('accepted'), (e: unknown) => e);
            assert.ok(error instanceof HotelError); assert.equal(error.code, 'PROFILE_MISMATCH');
            assert.ok(!String(error.message).includes(legacyInstallationId) && !String(error.stack).includes(legacyInstallationId));
            assert.equal(work, 0); assert.equal(f.events.includes('consent.request'), false);
            assert.deepEqual(stateBytes(f.directory), before);
        } finally {await op.close(true);}
    });

test('Ruling 6 an IHG binding recorded under another installation value refuses before admission and preserves binding and suppression bytes', async t => {
    const f = await localFixture(t, 'ihg'); await f.suppress();
    for (const other of ['a'.repeat(64), legacyInstallationId.slice(0, 32) + legacyInstallationId.slice(0, 32).replace(/d/g, 'e')]) {
        await f.writeDiscovery({...f.discovery, installationId: other});
        const before = stateBytes(f.directory); f.events.length = 0;
        await assert.rejects(f.open(), {code: 'PROFILE_MISMATCH'});
        assert.deepEqual(f.events, [], 'no connect, admission or proof');
        assert.deepEqual(stateBytes(f.directory), before);
    }
    // A sidecar claiming a 32-hex development value never validates at all.
    await f.writeDiscovery({...f.discovery, installationId: legacyInstallationId.slice(0, 32)}).then(() => assert.fail('signed'), (e: unknown) => assert.equal((e as {code?: string}).code, 'invalid-input'));
});

test('Ruling 6 synthetic upgrade -> rollback -> re-upgrade preserves installation, IHG binding and suppression bytes; stale operations stay unusable', async t => {
    const f = await localFixture(t, 'ihg'); await f.suppress();
    const before = stateBytes(f.directory), first = await f.open();
    assert.equal(first.installationId, legacyInstallationId);
    // Rollback: discovery is retained as inactive metadata (here: removed from the reader's view), state untouched.
    fs.renameSync(path.join(f.bridge, 'hotels-connector-v1.json'), path.join(f.bridge, 'hotels-connector-v1.inactive.json'));
    await assert.rejects(first.revalidate());
    await assert.rejects(f.open(), {code: 'update-required'});
    assert.deepEqual(stateBytes(f.directory), before);
    // Re-upgrade: a new generation with the SAME installation value; bindings need fresh proof, not reattachment.
    await f.writeDiscovery({...f.discovery, generation: randomHex()});
    await assert.rejects(first.revalidate(), {code: 'PROFILE_MISMATCH'});
    const second = await f.open();
    try {
        assert.equal(second.installationId, legacyInstallationId);
        assert.deepEqual(stateBytes(f.directory), before);
        await new HotelRecoveryPolicy(second, f.driver, forbidden).run(async () => {});
        const after = ihgState.readIhgBinding(f.directory, f.profile);
        assert.equal(after?.installationId, legacyInstallationId); assert.equal(after?.identityDigest, identity.identityDigest);
    } finally {await second.close(); await first.close(true).catch(() => undefined);}
});
