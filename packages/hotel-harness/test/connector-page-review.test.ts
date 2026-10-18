// Regressions for the 2.10.2.7 round-1 review (run/page-guard-r/verdict.md), one per finding, plus the
// declared coverage gaps. Real provider drivers over their page fixtures and the production policy;
// synthetic pages, isolated state and credential doubles only (Rule 11).
import assert from 'node:assert/strict';
import test from 'node:test';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {PageGuard, withPage} from '../src/connector/page-budget.js';
import {InvocationAuth, type CredentialRecovery} from '../src/connector/recovery.js';
import {HotelError} from '../src/errors.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {HiltonAccountDriver} from '../src/providers/hilton/connector-account.js';
import {IhgAccountDriver} from '../src/providers/ihg/connector-account.js';
import type {IhgAnchorStore} from '../src/providers/ihg/connector-anchor.js';
import {marriottMethods} from '../src/providers/marriott/account.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {fastTiming, marriottEngineFixture} from './fixtures/marriott-connector.js';
import {FixtureOperation, salt} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {shortPages} from './fixtures/page-guard.js';

const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>';
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** A provider step inside an explicit page whose restrictions (saved-veto writes) are counted. */
async function counted<T>(provider: 'hilton' | 'ihg' | 'marriott', work: (page: PageGuard) => Promise<T>, kind: 'initial-proof' | 'credential-preparation' = 'initial-proof') {
    let restrictions = 0;
    const page = new PageGuard({kind, provider, operationEnd: Number.MAX_SAFE_INTEGER, onRestrict: () => { restrictions++; }});
    const value = await withPage(page, async guard => { const v = await work(guard); if (guard.state === 'open') guard.complete(); return v; }).catch((error: unknown) => error);
    return {value, restrictions: () => restrictions};
}
/** A Marriott sealed-credential seam that only counts dispatches (no password exists). */
function marriottDispatches(f: Awaited<ReturnType<typeof marriottEngineFixture>>, onDispatch: () => void = () => {}) {
    const seen = {invokes: 0};
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => { seen.invokes++; await document(); onDispatch(); return 'dispatched'; }, receipts: {consume: async () => 'submitted'} as never});
    return {seen, credentials};
}
const marriottCheck = (f: Awaited<ReturnType<typeof marriottEngineFixture>>, credentials: unknown, invocation: InvocationAuth, onHuman = () => {}) =>
    verifyAccount({source: 'marriott', profile: 'personal', action: 'check', methods: marriottMethods, driver: () => new MarriottAccountDriver({...fastTiming, accountGapMs: 5}), invocation, onHumanLogin: onHuman, onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: credentials as never}}).then(() => 'verified', (error: unknown) => (error as HotelError).code);

test('finding 1: a Marriott challenge notice is never optional-form absence: it vetoes saved recovery even when it disappears and two 401s follow', async t => {
    let notices = 0;
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn.replace('<form', '<div role="alert">Verify your identity</div><form'), setup: page => {
        // The alert is gone after the first sample of the sign-in page.
        const dispatchProbe = () => { if (++notices === 1) return; page.win.document.querySelector('[role="alert"]')?.remove(); };
        (page as any).afterProbe = dispatchProbe;
    }} : {html: '<main><h1>Marriott Bonvoy</h1></main>'});
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        const value = await dispatch(method, params);
        if (method === 'document.probe') for (const page of f.site.open()) (page as any).afterProbe?.();
        return value;
    };
    f.site.identity = () => ({status: 401, body: {}});
    f.site.session = () => ({status: 401, body: {}});
    const invocation = new InvocationAuth(), sent = marriottDispatches(f);
    const result = await marriottCheck(f, sent.credentials, invocation);
    assert.equal(sent.seen.invokes, 0, 'no saved dispatch after an observed challenge');
    assert.equal(invocation.savedVeto, true);
    assert.notEqual(result, 'verified');
    assert.ok(f.site.calls.some(c => c.method === 'human.wait') || result === 'VERIFICATION_REQUIRED', 'the challenge is a human-required outcome, not a negative');
});

test('finding 2: Hilton credential preparation keeps a restrictive login shape; later clean samples cannot restore saved eligibility', async () => {
    const op = new FixtureOperation({signedIn: false});
    let probes = 0;
    const call = op.call.bind(op);
    op.call = (async (method: any, params: any, options: any) => {
        const value: any = await call(method, params, options);
        if (method === 'document.probe' && params.facts.includes('login.shape') && ++probes === 1) value.facts = value.facts.map((fact: any) => fact.id === 'login.shape' ? {...fact, value: 'challenge'} : fact.id === 'login.submit' ? {...fact, value: 'other'} : fact);
        return value;
    }) as typeof op.call;
    const driver = new HiltonAccountDriver({pause: async () => {}});
    try {
        const {value, restrictions} = await counted('hilton', () => driver.credentialDocument(op, () => driver.humanTab(op)), 'credential-preparation');
        assert.ok(value instanceof HotelError && value.code === 'VERIFICATION_REQUIRED', 'a challenge, masked behind a non-sign-in submit control, is still a stop: ' + String(value));
        assert.ok(restrictions() >= 1);
    } finally { op.close(); }
});

test('finding 2: a lost combined-form candidate (Hilton) and a contradicted single-form candidate (Marriott) keep the veto', async t => {
    const op = new FixtureOperation({signedIn: false});
    let probes = 0;
    const call = op.call.bind(op);
    op.call = (async (method: any, params: any, options: any) => {
        const value: any = await call(method, params, options);
        // The second sample of the first candidate reads no sign-in control; later samples are clean.
        if (method === 'document.probe' && params.facts.includes('login.shape') && ++probes === 2) value.facts = value.facts.map((fact: any) => fact.id === 'login.submit' ? {...fact, value: 'other'} : fact);
        return value;
    }) as typeof op.call;
    const driver = new HiltonAccountDriver({pause: async () => {}});
    try {
        const {value, restrictions} = await counted('hilton', () => driver.credentialDocument(op, () => driver.humanTab(op)), 'credential-preparation');
        assert.equal((value as {kind?: string}).kind, 'document', 'a later stable pair prepares the document');
        assert.ok(restrictions() >= 1, 'the lost candidate vetoed saved recovery');
    } finally { op.close(); }
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: '<main></main>'});
    const mop = await f.open('authentication');
    t.after(() => mop.close(true));
    let shapes = 0;
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params) => {
        const value: any = await dispatch(method, params);
        if (method === 'document.probe' && params.facts.includes('marriott.login-shape.forms') && params.facts.includes('marriott.login-event.recorder') && ++shapes === 2) value.facts = value.facts.map((fact: any) => fact.id === 'marriott.login-shape.forms' ? {...fact, value: 'many'} : fact);
        return value;
    };
    const marriott = new MarriottAccountDriver({...fastTiming, accountGapMs: 5});
    const prepared = await counted('marriott', () => marriott.credentialDocument(mop, () => marriott.humanTab(mop)), 'credential-preparation');
    assert.equal((prepared.value as {kind?: string}).kind, 'document');
    assert.ok(prepared.restrictions() >= 1, 'the contradicted candidate vetoed saved recovery');
    await marriott.settle(mop).catch(() => undefined);
});

test('finding 3: IHG — a changed first continuity sample of a signed-out read vetoes; an ownership failure there is terminal', async t => {
    for (const fault of ['changed', 'ownership'] as const) {
        const pages = new IhgFixtureOperation({account: 'signed-out'});
        t.after(() => pages.close());
        let read = false, faulted = false;
        const call = pages.call.bind(pages);
        pages.call = (async (method: any, params: any, options: any) => {
            if (method === 'tab.state' && read && !faulted) {
                faulted = true;
                if (fault === 'ownership') throw new ConnectorError('ownership-mismatch');
                const value: any = await call(method, params, options);
                return {...value, document: {kind: 'document', id: 'e'.repeat(32)}};
            }
            const value = await call(method, params, options);
            if (method === 'sdk.read') read = true;
            return value;
        }) as typeof pages.call;
        const {value, restrictions} = await counted('ihg', () => new IhgAccountDriver({pause: async () => {}}).prove(pages, salt));
        if (fault === 'ownership') assert.ok(value instanceof ConnectorError && value.code === 'ownership-mismatch', String(value));
        else { assert.deepEqual(value, {status: 'signed-out'}, 'a later clean pair still proves the negative'); assert.ok(restrictions() >= 1, 'but the lost candidate keeps the veto'); }
    }
});

test('finding 4: the prepared credential document is revalidated after admission; a departed document stops before reservation', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: '<main><h1>Marriott Bonvoy</h1></main>'});
    f.site.identity = () => ({status: 401, body: {}});
    f.site.session = () => ({status: 401, body: {}});
    const dispatch = f.site.dispatch.bind(f.site);
    let moved = false;
    f.site.dispatch = async (method, params) => {
        const value = await dispatch(method, params);
        // As the observer is installed (the last preparation call), the site moves the sign-in tab home.
        if (method === 'network.observe' && !moved) { moved = true; for (const tab of (f.site as any).tabs.values()) if (!tab.closed && tab.page && new URL(tab.page.href).pathname === '/sign-in.mi') await f.site.load(tab, 'https://www.marriott.com/'); }
        return value;
    };
    const invocation = new InvocationAuth(), sent = marriottDispatches(f);
    const result = await marriottCheck(f, sent.credentials, invocation);
    assert.equal(moved, true);
    assert.equal(result, 'SITE_CHANGED');
    assert.equal(sent.seen.invokes, 0, 'no saved delivery into the departed document');
    assert.equal((await f.state.snapshot()).attempt, undefined, 'no reservation');
    assert.equal(invocation.savedOpen(), false, 'the lost prepared context vetoes the saved layer');
});

test('finding 5: IHG anchor acquisition is bounded by the page end', async t => {
    shortPages(t, 80);
    const pages = new IhgFixtureOperation({account: 'signed-in'});
    t.after(() => pages.close());
    const reference = {installationId: pages.installationId, epoch: randomHex(), provider: 'ihg', purpose: 'ihg-anchor', resource: {kind: 'retained-resource', id: randomHex()}} as const;
    const anchors = {read: () => reference, write() {}, clear() {}} as unknown as IhgAnchorStore;
    pages.adopt = async () => { await sleep(300); throw new ConnectorError('ownership-mismatch'); };
    const started = Date.now();
    const {value} = await counted('ihg', () => new IhgAccountDriver({anchors, pause: async () => {}}).prove(pages, salt));
    assert.ok(value instanceof HotelError && value.code === 'HOTEL_PAGE_TIMEOUT', String(value));
    assert.ok(Date.now() - started < 250, `retired at the page end (${Date.now() - started} ms), not after the held adoption`);
});

test('finding 6: IHG attempts the release of every delivered capture on cancellation', async t => {
    const pages = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => pages.close());
    const controller = new AbortController();
    Object.defineProperty(pages, 'signal', {value: controller.signal});
    let releases = 0, read = false;
    const call = pages.call.bind(pages);
    pages.call = (async (method: any, params: any, options: any) => {
        if (method === 'private.release') releases++;
        if (method === 'tab.state' && read) { controller.abort(); throw new ConnectorError('cancelled'); }
        const value = await call(method, params, options);
        if (method === 'sdk.read') read = true;
        return value;
    }) as typeof pages.call;
    const {value} = await counted('ihg', () => new IhgAccountDriver({pause: async () => {}}).prove(pages, salt));
    assert.ok(value instanceof ConnectorError && value.code === 'cancelled', String(value));
    assert.equal(releases, 1, 'the delivered account capture got its release attempt');
});

test('finding 7: Hilton classifies a restrictive login-form fact at its own boundary while the SDK sibling is still held', async () => {
    const op = new FixtureOperation({native: true, signedIn: false});
    let release!: () => void, sessions = 0, observed = -1;
    const held = new Promise<void>(resolve => { release = resolve; });
    const call = op.call.bind(op);
    let page!: PageGuard, restrictions = 0;
    op.call = (async (method: any, params: any, options: any) => {
        const win = (op as any).all.at(-1)?.win;
        if (method === 'tab.wait' && win && !win.document.getElementById('app-shell')) { win.document.title = 'Hilton Honors Login'; win.document.body.insertAdjacentHTML('beforeend', '<script id="app-shell" type="application/json"></script><script id="__NEXT_DATA__" type="application/json">{}</script><button type="button">Sign In</button>'); }
        if (method === 'sdk.read' && params.operation === 'hilton.session' && ++sessions === 2) { await held; return call(method, params, options); }
        const value: any = await call(method, params, options);
        if (method === 'document.probe' && params.facts.includes('login.shape')) {
            value.facts = value.facts.map((fact: any) => fact.id === 'login.shape' ? {...fact, value: 'challenge'} : fact);
            // After the seam has classified this member, while the sibling is still held.
            setTimeout(() => { observed = restrictions; release(); }, 30);
        }
        return value;
    }) as typeof op.call;
    page = new PageGuard({kind: 'initial-proof', provider: 'hilton', operationEnd: Number.MAX_SAFE_INTEGER, onRestrict: () => { restrictions++; }});
    const driver = new HiltonAccountDriver({pause: async () => {}});
    try {
        const value = await withPage(page, () => driver.prove(op, salt)).catch((error: unknown) => error);
        assert.ok(value instanceof HotelError && value.code === 'VERIFICATION_REQUIRED', String(value));
        assert.ok(observed >= 1, 'the challenge restricted before the held sibling returned');
    } finally { await driver.settle(op).catch(() => undefined); op.close(); }
});

test('coverage: a context change during the Hilton account redirect, before any candidate, sets no veto; the negative stays saved-eligible', async () => {
    const op = new FixtureOperation({signedIn: false});
    const call = op.call.bind(op);
    let refused = false;
    op.call = (async (method: any, params: any, options: any) => {
        // The first session read meets the account page being replaced by the redirect.
        if (method === 'sdk.read' && params.operation === 'hilton.session' && !refused) { refused = true; throw new ConnectorError('document-changed'); }
        return call(method, params, options);
    }) as typeof op.call;
    const driver = new HiltonAccountDriver({pause: async () => {}});
    try {
        const {value, restrictions} = await counted('hilton', () => driver.prove(op, salt));
        assert.equal(refused, true);
        assert.deepEqual(value, {status: 'signed-out'});
        assert.equal(restrictions(), 0, 'ordinary loading before a candidate is no restriction');
    } finally { await driver.settle(op).catch(() => undefined); op.close(); }
});

test('coverage A1 (IHG): a fresh-driver signed-out path with no visible form on documents that never complete reaches exactly one saved delivery', async t => {
    const {localFixture} = await import('./fixtures/connector-operation.js');
    const f = await localFixture(t, 'ihg', {bound: false});
    const pages = new IhgFixtureOperation({account: 'signed-out', accountLoad: 'never-complete'});
    t.after(() => pages.close());
    const {ownedConnect} = await import('./fixtures/account-diagnostics.js');
    const client = (ownedConnect as (...args: unknown[]) => {connect: unknown})((method: never, params: never, options: never) => pages.call(method, params, options), () => pages.beginOperation());
    let invokes = 0;
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => { invokes++; await document(); pages.signInNow(); return 'dispatched'; }, receipts: {consume: async () => 'submitted'} as never});
    const {ihgAccountMethods} = await import('../src/providers/ihg/connector-account.js');
    await verifyAccount({source: 'ihg', profile: f.profile, action: 'check', methods: ihgAccountMethods, driver: () => new IhgAccountDriver({pause: async () => {}}), onHumanLogin: () => assert.fail('no human'), capabilities: ['hotels.ihg-offers-4m.v1'],
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: client.connect as never, credentials: credentials as never}});
    assert.equal(invokes, 1, 'exactly one saved delivery');
    assert.equal(pages.calls.some(c => c.method === 'tab.wait' && c.params.ready === 'complete'), false, 'Chrome complete was never requested');
    assert.ok((await f.state.snapshot()).attempt, 'the exact ticket was durably reserved');
});
