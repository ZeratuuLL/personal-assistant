// Contract 4b acceptance for the authentication path (master plan 2.10.2.7: A2–A6 and the
// authentication portions of A1/A9). The production HotelRecoveryPolicy over the real
// LocalHotelOperation, and the real provider drivers over their page fixtures: the monotone saved
// veto, completed typed outcomes, the page boundaries of proofs, credential preparation, post-submit
// and human preparation, and the providers' own stability checks on a controlled clock. Synthetic
// pages and isolated state only (Rule 11): no Chrome, Keychain or provider traffic.
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import type {CredentialTicket, SubmissionReceipt} from '../../browser-extension/src/hotel/connector/pairing.js';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {authAttemptState} from '../../hotel-state/src/auth-attempt.js';
import {currentPage, PageGuard, pageRecords, withPage} from '../src/connector/page-budget.js';
import {HotelRecoveryPolicy, HumanTabUnavailable, InitialRecovery, InvocationAuth, PreparedOutcome, type CredentialRecovery} from '../src/connector/recovery.js';
import {ReceiptConsumer, type ReceiptAccess} from '../src/connector/receipts.js';
import {HotelError} from '../src/errors.js';
import {HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import {IhgAccountDriver} from '../src/providers/ihg/connector-account.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {fastTiming, marriottEngineFixture, member as marriottMember, userDetails} from './fixtures/marriott-connector.js';
import {localFixture} from './fixtures/connector-operation.js';
import {FixtureOperation, salt} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {freePort, processHolder} from './fixtures/credential-admission.js';
import {pageClock, shortPages} from './fixtures/page-guard.js';

type Fixture = Awaited<ReturnType<typeof localFixture>>;
const humanWaits = (f: Fixture) => f.events.filter(event => event === 'human.wait').length;
const record = (f: Fixture) => authAttemptState.readAuthAttempt(f.directory, f.source, f.profile);
const rejection = (run: Promise<unknown>) => run.then(() => assert.fail('expected a rejection'), (error: unknown) => error);
const timedOut = (error: unknown) => error instanceof HotelError && error.code === 'HOTEL_PAGE_TIMEOUT';
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** A sealed-channel double: one dispatch (optionally slow), then a signed receipt with the given mechanics. */
function sealed(f: Fixture, options: {dispatchMs?: number; prepare?: () => Promise<void>; onDispatch?: () => void} = {}) {
    let receipt: unknown, taken = false, invokes = 0;
    const access: ReceiptAccess = {workerKeyId: 'worker', connectorKeyId: 'connector', verify: async () => true, async take() { if (taken) return undefined; taken = true; return receipt; }};
    const credentials: CredentialRecovery = {receipts: new ReceiptConsumer(access),
        async prepare() { await options.prepare?.(); },
        async invoke(ticket: CredentialTicket) {
            invokes++;
            assert.equal(record(f)?.attemptId, ticket.ticket.id, 'the exact ticket is durably reserved before dispatch');
            if (options.dispatchMs) await sleep(options.dispatchMs);
            options.onDispatch?.();
            receipt = {version: 1, receiptId: '8'.repeat(32), owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId, ticketId: ticket.ticket.id,
                workerKeyId: 'worker', connectorKeyId: 'connector', completedAt: Date.now(), mechanical: 'submitted', workerStatus: 'failed', signature: 'fixture-signature'} satisfies SubmissionReceipt;
            return 'dispatched';
        }};
    return {credentials, invokes: () => invokes};
}
/** Signed in only once `ready()` says so (a human or saved sign-in finished). */
function session(f: Fixture) {
    let signedIn = false;
    return {signIn: () => { signedIn = true; }, prove: async (op: Parameters<typeof f.authenticated>[0], s: string) => signedIn ? f.authenticated(op, s) : {status: 'signed-out' as const}};
}

// ---- A2: the monotone saved veto ----

test('A2: a challenge in the shared initial proof survives the shared-to-exclusive handoff: the clean negative after it gets no saved attempt', async t => {
    const f = await localFixture(t, 'hilton'), invocation = new InvocationAuth(), c = sealed(f), s = session(f);
    let proofs = 0;
    f.hooks.proof = async (op, salt_) => { if (++proofs === 1) throw new HotelError('VERIFICATION_REQUIRED'); return s.prove(op, salt_); };
    f.hooks.event = async name => { if (name === 'human.wait') s.signIn(); };
    const shared = await f.open({purpose: 'search'});
    try { assert.ok(await rejection(new HotelRecoveryPolicy(shared, f.driver, undefined, invocation).run(async () => assert.fail())) instanceof InitialRecovery); }
    finally { await shared.close(true); }
    assert.equal(invocation.savedVeto, true);
    const exclusive = await f.open();
    try { assert.equal(await new HotelRecoveryPolicy(exclusive, f.driver, c.credentials, invocation).run(async () => 'work'), 'work'); }
    finally { await exclusive.close(); }
    assert.equal(c.invokes(), 0, 'no saved attempt after the challenge'); assert.equal(record(f), undefined);
    assert.equal(humanWaits(f), 1, 'the completed nonauthenticated outcome used the one human slot');
});

test('A2: a failed evidence read that the provider catches still vetoes, across stays; a clean negative is the positive control', async t => {
    for (const failedRead of [true, false]) {
        const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth(), c = sealed(f);
        let proofs = 0;
        f.hooks.proof = async (op, salt_) => {
            if (++proofs === 1 && failedRead) {
                // The provider treats the rejected read as pending and later sees a clean negative.
                const rejecting = {call: async () => { throw new ConnectorError('internal-error'); }} as never;
                await currentPage()!.call(rejecting, 'sdk.read', {} as never).catch(() => undefined);
            }
            return f.authenticated(op, salt_);
        };
        const first = await f.open();
        try { await new HotelRecoveryPolicy(first, f.driver, c.credentials, invocation).run(async () => 'first stay'); } finally { await first.close(); }
        assert.equal(invocation.savedVeto, failedRead);
        // A later stay on the same invocation budget sees a clean, positive, stable negative.
        let later = 0;
        f.hooks.proof = async (op, salt_) => ++later === 1 ? {status: 'signed-out'} : f.authenticated(op, salt_);
        f.hooks.event = async () => {};
        const second = await f.open();
        try { await new HotelRecoveryPolicy(second, f.driver, c.credentials, invocation).run(async () => 'second stay'); } finally { await second.close(); }
        assert.equal(c.invokes(), failedRead ? 0 : 1, failedRead ? 'the veto survives the stay' : 'exactly one saved delivery');
        assert.equal(humanWaits(f), failedRead ? 1 : 0);
    }
});

test('A2: a completed unknown and a credential-ineligible completed negative veto the saved layer', async t => {
    for (const first of [{status: 'unavailable'}, {status: 'context-changed'}, {status: 'signed-out', savedEligible: false}] as const) {
        const f = await localFixture(t, 'marriott'), invocation = new InvocationAuth(), c = sealed(f), s = session(f);
        let proofs = 0;
        f.hooks.proof = async (op, salt_) => ++proofs === 1 ? first : s.prove(op, salt_);
        f.hooks.event = async name => { if (name === 'human.wait') s.signIn(); };
        const op = await f.open();
        try { await new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => 'work'); } finally { await op.close(); }
        assert.equal(invocation.savedVeto, true, JSON.stringify(first));
        assert.equal(c.invokes(), 0); assert.equal(record(f), undefined); assert.equal(humanWaits(f), 1);
    }
});

test('A2/A4: an unfinished proof ends at its page end and selects neither layer; a challenge classified only after the end is terminal too', async t => {
    shortPages(t, 300);
    for (const mode of ['pending', 'late-challenge'] as const) for (const purpose of ['search', 'authentication'] as const) {
        const f = await localFixture(t, 'hilton'), invocation = new InvocationAuth(), c = sealed(f);
        f.hooks.proof = async () => {
            const page = currentPage()!;
            if (mode === 'late-challenge') { await sleep(400); throw new HotelError('VERIFICATION_REQUIRED'); }
            for (;;) await page.pause(50, ms => sleep(ms), new AbortController().signal);
        };
        const op = await f.open({purpose});
        let error: unknown;
        try { error = await rejection(new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => assert.fail())); }
        finally { await op.close(true); }
        assert.ok(!(error instanceof InitialRecovery), `${mode}/${purpose}: no escalation`);
        assert.ok(error instanceof HotelError && ['HOTEL_PAGE_TIMEOUT', 'VERIFICATION_REQUIRED'].includes(error.code), String(error));
        assert.equal(humanWaits(f), 0); assert.equal(c.invokes(), 0); assert.equal(f.events.includes('human-tab'), false);
        assert.throws(() => invocation.assertOpen(), 'the failure is latched for the invocation');
    }
});

// ---- A6 and the credential-preparation and post-submit page boundaries ----

test('A6: credential admission that outlasts the preparation page end stops the operation; the slot stays unused, nothing late follows', async t => {
    shortPages(t, 800);
    const port = await freePort(), f = await localFixture(t, 'ihg', {port}), invocation = new InvocationAuth(), c = sealed(f);
    f.hooks.proof = async () => ({status: 'signed-out'});
    const op = await f.open(), holder = await processHolder(port);
    try {
        const error = await rejection(new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => assert.fail('no work')));
        assert.ok(timedOut(error) && (error as HotelError).step!.startsWith('page-credential-preparation-'), String(error));
        assert.equal(invocation.savedOpen(), true, 'the saved slot was never taken');
        assert.equal(record(f), undefined, 'no reservation'); assert.equal(humanWaits(f), 0);
        await holder.release(); await sleep(200);
        assert.equal(c.invokes(), 0, 'no late dispatch after the holder releases');
    } finally { await holder.release(); await op.close(true); }
});

test('A6: a mechanical delivery longer than a page step is not page loading; the post-submit step starts at receipt consumption', async t => {
    shortPages(t, 400);
    const f = await localFixture(t, 'marriott'), s = session(f), c = sealed(f, {dispatchMs: 700, onDispatch: s.signIn});
    let proofs = 0;
    f.hooks.proof = async (op, salt_) => ++proofs === 1 ? {status: 'signed-out'} : s.prove(op, salt_);
    const before = pageRecords().length, op = await f.open();
    try { assert.equal(await new HotelRecoveryPolicy(op, f.driver, c.credentials).run(async () => 'work'), 'work'); } finally { await op.close(); }
    assert.equal(c.invokes(), 1);
    assert.deepEqual(pageRecords().slice(before).map(r => [r.kind, r.outcome]), [['initial-proof', 'completed'], ['credential-preparation', 'completed'], ['post-submit', 'completed'], ['final-proof', 'completed']]);
});

test('A1: an authenticated credential preparation is a full fresh proof and skips delivery', async t => {
    const f = await localFixture(t, 'ihg'), invocation = new InvocationAuth();
    let op!: Awaited<ReturnType<typeof f.open>>;
    const c = sealed(f, {prepare: async () => { currentPage()!.complete(); throw new PreparedOutcome({status: 'authenticated', owner: op.reference.owner, capturedAt: Date.now()}); }});
    let proofs = 0;
    f.hooks.proof = async (operation, salt_) => ++proofs === 1 ? {status: 'signed-out'} : f.authenticated(operation, salt_);
    op = await f.open();
    try { assert.equal(await new HotelRecoveryPolicy(op, f.driver, c.credentials, invocation).run(async () => 'work'), 'work'); } finally { await op.close(); }
    assert.equal(c.invokes(), 0, 'no delivery'); assert.equal(record(f), undefined, 'no reservation'); assert.equal(humanWaits(f), 0);
    assert.equal(invocation.savedOpen(), true, 'the saved slot was not consumed');
});

test('4c: a positively non-presentable Marriott sign-in route takes the typed branch: no presentation, the slot stays consumed, only a fresh proof decides', async t => {
    for (const after of ['authenticated', 'signed-out'] as const) {
        const f = await localFixture(t, 'marriott'), invocation = new InvocationAuth();
        let proofs = 0;
        f.hooks.proof = async (op, salt_) => ++proofs === 1 ? {status: 'unavailable'} : after === 'authenticated' ? f.authenticated(op, salt_) : {status: 'signed-out'};
        const driver = {...f.driver, humanTab: async () => { throw new HumanTabUnavailable(); }};
        const op = await f.open();
        const outcome = await new HotelRecoveryPolicy(op, driver, undefined, invocation).run(async () => 'work').then(value => value, (error: unknown) => error);
        await op.close(true);
        assert.equal(humanWaits(f), 0, 'never presented');
        assert.equal(invocation.takeHuman(), false, 'the human slot stays consumed');
        if (after === 'authenticated') assert.equal(outcome, 'work');
        else assert.ok(outcome instanceof HotelError && outcome.code === 'SESSION_UNKNOWN', 'a negative fresh proof remains SESSION_UNKNOWN');
    }
});

// ---- A3: provider stability checks on a controlled monotonic clock ----

/** Runs a provider proof inside an explicit page whose restrictions are counted. */
async function vetoed<T>(work: () => Promise<T>, provider: 'hilton' | 'ihg' | 'marriott' = 'hilton'): Promise<{value: T | unknown; restrictions: number}> {
    let restrictions = 0;
    const page = new PageGuard({kind: 'initial-proof', provider, operationEnd: Number.MAX_SAFE_INTEGER, onRestrict: () => { restrictions++; }});
    const value = await withPage(page, work).catch((error: unknown) => error);
    return {value, restrictions};
}

test('A3: Hilton SDK-false samples are 1,500 ms and 3,000 ms apart on the controlled clock, on one current document', async t => {
    const clock = pageClock(t), op = new FixtureOperation({signedIn: false});
    t.after(() => op.close());
    const reads: {at: number; document: string}[] = [];
    const call = op.call.bind(op);
    op.call = (async (method: any, params: any, options: any) => { if (method === 'sdk.read' && params.operation === 'hilton.session') reads.push({at: clock.mono(), document: params.document.id}); return call(method, params, options); }) as typeof op.call;
    const driver = new HiltonAccountDriver({pause: async ms => { clock.advance(ms); }});
    const {value, restrictions} = await vetoed(() => driver.prove(op, salt));
    assert.deepEqual(value, {status: 'signed-out'});
    assert.deepEqual(reads.map((read, i) => i ? read.at - reads[i - 1]!.at : 0), [0, 1500, 3000], 'the full gaps really elapsed');
    assert.equal(new Set(reads.map(read => read.document)).size, 1);
    assert.equal(restrictions, 0, 'a clean negative sets no veto');
    await driver.settle(op);
});

test('A3/A2: a Hilton branch change before the final sample discards the candidate and vetoes; the later clean negative cannot clear it', async t => {
    const clock = pageClock(t), op = new FixtureOperation({signedIn: false});
    t.after(() => op.close());
    let reads = 0;
    const call = op.call.bind(op);
    op.call = (async (method: any, params: any, options: any) => {
        const value: any = await call(method, params, options);
        // The third read of the first inspection shows the sign-in control instead of the password field.
        if (method === 'sdk.read' && params.operation === 'hilton.session' && ++reads === 3)
            value.facts = value.facts.map((fact: any) => fact.id === 'page.password-visible' ? {...fact, value: 'false'} : fact.id === 'page.signin-visible' ? {...fact, value: 'true'} : fact);
        return value;
    }) as typeof op.call;
    const driver = new HiltonAccountDriver({pause: async ms => { clock.advance(ms); }});
    const {value, restrictions} = await vetoed(() => driver.prove(op, salt));
    assert.deepEqual(value, {status: 'signed-out'}, 'a fresh inspection later proves the negative');
    assert.ok(reads >= 6, 'the discarded candidate was not reused');
    assert.ok(restrictions >= 1, 'the contradictory sample set the veto');
    await driver.settle(op);
});

test('A3: the IHG negative pair is 1,500 ms apart on one document; a replacement between the reads vetoes and is never a negative', async t => {
    for (const replaced of [false, true]) {
        const clock = pageClock(t), pages = new IhgFixtureOperation({account: 'signed-out'});
        t.after(() => pages.close());
        const reads: {at: number; document: string}[] = [];
        const call = pages.call.bind(pages);
        let states = 0;
        pages.call = (async (method: any, params: any, options: any) => {
            if (method === 'sdk.read') reads.push({at: clock.mono(), document: params.document.id});
            const value: any = await call(method, params, options);
            // The continuity sample after the 1.5 s gap sees another document.
            if (replaced && method === 'tab.state' && reads.length === 1 && ++states === 2) return {...value, document: {kind: 'document', id: 'e'.repeat(32)}};
            return value;
        }) as typeof pages.call;
        const driver = new IhgAccountDriver({pause: async ms => { clock.advance(ms); }});
        const {value, restrictions} = await vetoed(() => driver.prove(pages, salt), 'ihg');
        if (!replaced) {
            assert.deepEqual(value, {status: 'signed-out'});
            assert.equal(reads[1]!.at - reads[0]!.at, 1500); assert.equal(reads[0]!.document, reads[1]!.document);
            assert.equal(restrictions, 0);
        } else assert.ok(restrictions >= 1, 'the lost continuity of the counted candidate set the veto');
    }
});

test('A3: IHG credential preparation repeats one complete paired negative on the home document and returns the document it proved; no visible form is required', async t => {
    const clock = pageClock(t), pages = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => pages.close());
    const reads: {at: number; document: string}[] = [];
    const call = pages.call.bind(pages);
    pages.call = (async (method: any, params: any, options: any) => { if (method === 'sdk.read') reads.push({at: clock.mono(), document: params.document.id}); return call(method, params, options); }) as typeof pages.call;
    const driver = new IhgAccountDriver({pause: async ms => { clock.advance(ms); }});
    const document = await driver.credentialDocument(pages, () => driver.humanTab(pages));
    assert.equal(reads.length, 2); assert.equal(reads[1]!.at - reads[0]!.at, 1500);
    assert.deepEqual([reads[0]!.document, reads[1]!.document], [document.id, document.id]);
    assert.equal(pages.calls.some(c => c.method === 'public.click'), false, 'preparation clicks nothing');
});

test('A3: IHG keeps an observed stop even when the continuity check after it fails', async t => {
    const pages = new IhgFixtureOperation({account: 'challenge'});
    t.after(() => pages.close());
    const call = pages.call.bind(pages);
    let read = false;
    pages.call = (async (method: any, params: any, options: any) => {
        const value: any = await call(method, params, options);
        if (method === 'sdk.read') read = true;
        return method === 'tab.state' && read ? {...value, document: {kind: 'document', id: 'e'.repeat(32)}} : value;
    }) as typeof pages.call;
    const {value, restrictions} = await vetoed(() => new IhgAccountDriver({pause: async () => {}}).prove(pages, salt), 'ihg');
    assert.ok(value instanceof HotelError && value.code === 'VERIFICATION_REQUIRED', String(value));
    assert.ok(restrictions >= 1);
});

test('A3: Marriott reads identity 1, the optional form, the full 3,000 ms gap, identity 2, then session evidence before final continuity', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: '<main><h1>Sign In</h1></main>'} : {html: '<main><h1>Marriott Bonvoy</h1></main>'});
    f.site.identity = () => ({status: 200, body: {status: 'FAILURE'}});
    f.site.session = () => ({status: 401, body: {}});
    const op = await f.open('authentication'), at: Record<string, number> = {};
    t.after(() => op.close(true));
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => { const key = method + ':' + (params.endpoint ?? (params.facts ? params.facts.join(',') : '')); at[key + '#' + f.site.calls.filter(c => c.method === method).length] = Date.now(); return dispatch(method, params); };
    const driver = new MarriottAccountDriver({...fastTiming, accountGapMs: 3000});
    const {value, restrictions} = await vetoed(() => driver.prove(op, salt), 'marriott');
    assert.deepEqual(value, {status: 'signed-out'}); assert.equal(driver.reason, 'session');
    const order = (f.site.calls as {method: string; params: any}[]).map(c => c.method === 'fetch.read' ? c.params.endpoint : c.method === 'document.probe' ? (c.params.facts.includes('document.same') ? 'continuity' : c.params.facts.some((x: string) => x.startsWith('marriott.login-shape')) ? 'form' : 'probe') : c.method).filter(m => ['marriott.identity', 'marriott.session', 'form', 'continuity'].includes(m));
    assert.deepEqual(order, ['marriott.identity', 'form', 'marriott.identity', 'marriott.session', 'continuity'], 'identity 1, optional form 1, identity 2, session evidence, then continuity');
    const identities = Object.entries(at).filter(([key]) => key.startsWith('fetch.read:marriott.identity')).map(([, time]) => time);
    assert.ok(identities[1]! - identities[0]! >= 3000, `the full gap elapsed (${identities[1]! - identities[0]!} ms)`);
    assert.equal(restrictions, 0, 'a definite non-form landing is positive absence, not a failed read');
    await driver.settle(op);
});

test('A2: a Marriott optional-form read that times out is not positive absence: it vetoes saved recovery', async t => {
    for (const formTimesOut of [false, true]) {
        const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>';
        const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: '<main></main>'});
        f.site.identity = () => ({status: 401, body: {}});
        f.site.session = () => ({status: 401, body: {}});
        const op = await f.open('authentication');
        const dispatch = f.site.dispatch.bind(f.site);
        f.site.dispatch = async (method, params) => {
            if (formTimesOut && method === 'document.probe' && params.facts.some((x: string) => x.startsWith('marriott.login-shape'))) throw Object.assign(new Error('slow'), {code: 'timeout'});
            return dispatch(method, params);
        };
        const driver = new MarriottAccountDriver({...fastTiming, accountGapMs: 5});
        const {value, restrictions} = await vetoed(() => driver.prove(op, salt), 'marriott');
        assert.deepEqual(value, {status: 'signed-out'}, 'the independent 401 pair still proves the negative');
        assert.equal(driver.reason, formTimesOut ? 'identity-401' : 'page-login');
        assert.equal(restrictions > 0, formTimesOut, formTimesOut ? 'a failed form read vetoes' : 'a stable form pair sets no veto');
        await driver.settle(op); await op.close(true);
    }
});

// ---- Post-submit settlement within one page end ----

test('post-submit: IHG returns home once only after a completed in-place negative pair; an unresolved in-place observation never navigates', async t => {
    shortPages(t, 3000);
    for (const inPlace of ['signed-out', 'unresolved'] as const) {
        const pages = new IhgFixtureOperation({account: 'signed-out'});
        t.after(() => pages.close());
        const driver = new IhgAccountDriver({pause: async ms => { await sleep(Math.min(ms, 20)); }});
        await driver.humanTab(pages);
        driver.submitted();
        const call = pages.call.bind(pages);
        // Unresolved: the in-place account read never answers before the page end.
        if (inPlace === 'unresolved') pages.call = (async (method: any, params: any, options: any) => method === 'sdk.read' ? new Promise(() => {}) : call(method, params, options)) as typeof pages.call;
        const before = pages.calls.filter(c => c.method === 'tab.navigate').length;
        const page = new PageGuard({kind: 'post-submit', provider: 'ihg', operationEnd: Number.MAX_SAFE_INTEGER});
        const value = await withPage(page, () => driver.prove(pages, salt)).catch((error: unknown) => error);
        const navigations = pages.calls.filter(c => c.method === 'tab.navigate').length - before;
        if (inPlace === 'signed-out') { assert.deepEqual(value, {status: 'signed-out'}); assert.equal(navigations, 1, 'one return home'); }
        else { assert.ok(timedOut(value), String(value)); assert.equal(navigations, 0, 'no navigation without a completed in-place outcome'); }
    }
});

test('A1 (Marriott): a clean signed-out main path on interactive documents that never complete reaches exactly one saved delivery and a fresh authenticated proof', async t => {
    const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>';
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: '<main><h1>Marriott Bonvoy</h1></main>'});
    // Chrome never reports complete for any tab.
    const state = f.site.state.bind(f.site);
    f.site.state = ((tab: never, observe?: boolean) => ({...state(tab, observe), ready: 'interactive'})) as never;
    f.site.identity = () => ({status: 401, body: {}});
    f.site.session = () => ({status: 401, body: {}});
    let invokes = 0;
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => {
            invokes++; await document();
            f.site.identity = () => ({status: 200, body: userDetails(marriottMember)});
            for (const tab of (f.site as any).tabs.values()) if (!tab.closed && tab.page && new URL(tab.page.href).pathname === '/sign-in.mi') f.site.navigate(tab, 'https://www.marriott.com/');
            return 'dispatched';
        },
        receipts: {consume: async () => 'submitted'} as never});
    const {verifyAccount} = await import('../src/providers/connector-run.js');
    const {marriottMethods} = await import('../src/providers/marriott/account.js');
    await verifyAccount({source: 'marriott', profile: 'personal', action: 'check', methods: marriottMethods, driver: () => new MarriottAccountDriver({...fastTiming, accountGapMs: 5}), onHumanLogin: () => assert.fail('no human'), onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: credentials as never}});
    assert.equal(invokes, 1, 'exactly one saved delivery');
    assert.equal((f.site.calls as {method: string; params: any}[]).some(c => c.method === "tab.wait" && c.params.ready === "complete"), false, "no Chrome complete was requested");
    assert.equal(f.site.calls.filter(c => c.method === 'human.wait').length, 0);
    assert.ok((await f.state.snapshot()).attempt, 'the exact ticket was durably reserved');
});

test('A1 (Hilton): a clean SDK-false main path on documents Chrome never completes reaches exactly one saved delivery and a fresh authenticated proof', async t => {
    const form = '<script id="__NEXT_DATA__" type="application/json">{}</script><form><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign In</button></form>';
    let signedIn = false;
    const {hiltonTransport, hiltonEntry, ownedConnect, signedInSdk, signedOutSdk} = await import('./fixtures/account-diagnostics.js');
    const h = await hiltonTransport(t, {held: () => true, login: form, onPage: (win, url) => { if (!url.includes('/login/')) win.eval(signedIn ? signedInSdk() : signedOutSdk); }});
    const local = await hiltonEntry(t, {}), before = await local.attempt();
    let invokes = 0;
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => { invokes++; await document(); signedIn = true; const id = h.tabId(); await h.chrome.api.tabs.update(id, {url: h.home}); return 'dispatched'; },
        receipts: {consume: async () => 'submitted'} as never});
    const {verifyAccount} = await import('../src/providers/connector-run.js');
    const {hiltonMethods} = await import('../src/providers/hilton/account.js');
    const connect = ownedConnect(async (method, params, options) => (h.op.call as (...args: unknown[]) => Promise<unknown>)(method, params, options)).connect;
    await verifyAccount({source: 'hilton', profile: 'transport', action: 'check', methods: hiltonMethods, driver: () => new HiltonAccountDriver({pause: ms => sleep(Math.min(ms, 50))}), onHumanLogin: () => assert.fail('no human'),
        seams: {...local.connector, connect: connect as never, sessions: local.f.sessions, credentials: credentials as never}, signal: new AbortController().signal});
    assert.equal(invokes, 1, 'exactly one saved delivery');
    assert.notDeepEqual(await local.attempt(), before, 'the exact ticket was durably reserved');
    assert.equal(h.calls.some(call => call.method === 'tab.wait' && call.params.ready === 'complete'), false, 'Chrome complete was never requested');
    assert.ok([...h.chrome.tabs.values()].every(tab => tab.status !== 'complete'), 'no tab ever completed');
});

test('A5: every delivered capture gets its release attempt even after the first release fails (IHG, Marriott)', async t => {
    const ihg = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => ihg.close());
    const ihgCall = ihg.call.bind(ihg);
    let ihgReleases = 0;
    ihg.call = (async (method: any, params: any, options: any) => { if (method === 'private.release' && ++ihgReleases === 1) { await ihgCall(method, params, options); throw new ConnectorError('cleanup-unconfirmed'); } return ihgCall(method, params, options); }) as typeof ihg.call;
    const ihgError = await new IhgAccountDriver({pause: async () => {}}).prove(ihg, salt).catch((error: unknown) => error);
    assert.ok(ihgError instanceof ConnectorError && ihgError.code === 'cleanup-unconfirmed', String(ihgError));
    assert.equal(ihgReleases, 2, 'both account reads of the negative pair were released');
    const f = await marriottEngineFixture(t, () => ({html: '<main></main>'}));
    f.site.identity = () => ({status: 401, body: {}});
    const op = await f.open('authentication');
    t.after(() => op.close(true));
    const dispatch = f.site.dispatch.bind(f.site);
    let releases = 0;
    f.site.dispatch = async (method, params) => { if (method === 'private.release' && ++releases === 1) { await dispatch(method, params); throw Object.assign(new Error('unconfirmed'), {code: 'cleanup-unconfirmed'}); } return dispatch(method, params); };
    const driver = new MarriottAccountDriver({...fastTiming, accountGapMs: 5});
    const error = await driver.prove(op, salt).catch((caught: unknown) => caught);
    assert.ok(error instanceof ConnectorError && error.code === 'cleanup-unconfirmed', String(error));
    assert.equal(releases, 2, 'both userDetails captures were released');
    await driver.settle(op).catch(() => undefined);
});

test('canaries: page diagnostics carry no identifiers, URLs or account values', async t => {
    shortPages(t, 300);
    const f = await localFixture(t, 'hilton'), op = await f.open();
    f.hooks.proof = async () => { const page = currentPage()!; for (;;) await page.pause(50, ms => sleep(ms), new AbortController().signal); };
    await rejection(new HotelRecoveryPolicy(op, f.driver).run(async () => assert.fail())).finally(() => op.close(true));
    const serialized = JSON.stringify(pageRecords());
    for (const canary of [op.reference.owner.clientId, op.reference.owner.operationId, f.profile, 'https://', randomHex().slice(0, 8)]) assert.equal(serialized.includes(canary), false, canary);
});
