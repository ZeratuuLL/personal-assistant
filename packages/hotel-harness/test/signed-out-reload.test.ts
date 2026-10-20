// Live 2026-10-18 (round 2, b3e6fb6): signed out of every hotel, IHG and Marriott read the user as
// signed out and saved-eligible, but the saved attempt was vetoed because a signed-out page reloaded,
// redirected or re-rendered between samples:
//   hotel-auth-path ihg: search: saved vetoed (sample-contradicted in initial-proof); ...; saved skipped-vetoed
//   hotel-auth-path marriott: ...; saved vetoed (candidate-continuity-lost in initial-proof); ...; saved skipped-vetoed
// A contradicted or continuity-lost signed-out sample is ordinary page behaviour, never a veto: the
// saved attempt now proceeds. Synthetic pages, isolated state and credential doubles only.
import assert from 'node:assert/strict';
import test from 'node:test';
import {pathRecords} from '../src/connector/path-records.js';
import {InvocationAuth, type CredentialRecovery} from '../src/connector/recovery.js';
import type {HotelError} from '../src/errors.js';
import {verifyAccount} from '../src/providers/connector-run.js';
import {IhgAccountDriver, ihgAccountMethods} from '../src/providers/ihg/connector-account.js';
import {marriottMethods} from '../src/providers/marriott/account.js';
import {MarriottAccountDriver} from '../src/providers/marriott/connector-account.js';
import {ownedConnect} from './fixtures/account-diagnostics.js';
import {localFixture} from './fixtures/connector-operation.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {fastTiming, marriottEngineFixture} from './fixtures/marriott-connector.js';

const signIn = '<main><h1>Sign In</h1><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>';
const steps = (from: number) => pathRecords().slice(from).map(r => r.step === 'veto' ? 'veto:' + r.cause : r.step === 'saved' ? 'saved:' + r.outcome : r.step === 'proof' ? r.kind + ':' + r.verdict + ':' + r.reason : r.step);

test('IHG (live round 2): a second signed-out read with a different reason (sample-contradicted) no longer vetoes; the saved attempt proceeds', async t => {
    const f = await localFixture(t, 'ihg');
    const pages = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => pages.close());
    let reads = 0;
    const call = pages.call.bind(pages);
    pages.call = (async (method: any, params: any, options: any) => {
        const value: any = await call(method, params, options);
        // The page re-renders between the pair: the second read sees a visible password field (another
        // signed-out reason). Every later read is clean.
        if (method === 'sdk.read' && ++reads === 2) value.facts = value.facts.map((fact: any) => fact.id === 'page.password-before' ? {...fact, value: 'true'} : fact);
        return value;
    }) as typeof pages.call;
    const client = ownedConnect((method: any, params: any, options: any) => pages.call(method, params, options));
    let invokes = 0;
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => { invokes++; await document(); pages.signInNow(); return 'dispatched'; }, receipts: {consume: async () => 'submitted'} as never});
    const invocation = new InvocationAuth(), before = pathRecords().length;
    await verifyAccount({source: 'ihg', profile: f.profile, action: 'check', methods: ihgAccountMethods, driver: () => new IhgAccountDriver({pause: async () => {}}), invocation, onHumanLogin: () => assert.fail('no human'), capabilities: ['hotels.ihg-offers-4m.v1'],
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: client.connect as never, credentials: credentials as never}});
    assert.ok(reads >= 3, 'the contradicted pair was followed by a clean one');
    const path = steps(before);
    assert.equal(path.some(step => step.startsWith('veto:')), false, path.join('; '));
    assert.equal(path[0], 'initial-proof:signed-out:saved-eligible');
    assert.ok(path.includes('saved:submitted'), path.join('; '));
    assert.equal(invokes, 1, 'exactly one saved delivery');
});

test('Marriott (live round 2): a sign-in page reloading before its second sample (candidate-continuity-lost) no longer vetoes; the saved attempt proceeds', async t => {
    const f = await marriottEngineFixture(t, href => new URL(href).pathname === '/sign-in.mi' ? {html: signIn} : {html: '<main><h1>Marriott Bonvoy</h1></main>'});
    const identity = f.site.identity;
    f.site.identity = () => ({status: 401, body: {}});
    f.site.session = () => ({status: 401, body: {}});
    let firstShape = false, reloading = 0;
    const dispatch = f.site.dispatch.bind(f.site);
    f.site.dispatch = async (method, params: any) => {
        const value: any = await dispatch(method, params);
        // The proof's first sign-in sample (no event recorder) reads the form...
        if (method === 'document.probe' && params.facts.includes('marriott.login-shape.forms') && !params.facts.includes('marriott.login-event.recorder')) firstShape = true;
        // ...and its second sample finds the sign-in page reloading: no document yet.
        else if (method === 'tab.state' && params.observeUnregistered && firstShape && reloading === 0) { reloading++; return {...value, document: null, ready: 'loading'}; }
        return value;
    };
    let invokes = 0;
    const credentials = async (_op: unknown, _directory: unknown, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
        invoke: async () => {
            invokes++; await document(); f.site.identity = identity;
            // The site signs in and leaves the sign-in page.
            for (const tab of (f.site as any).tabs.values()) if (!tab.closed && tab.page && new URL(tab.page.href).pathname === '/sign-in.mi') await f.site.load(tab, 'https://www.marriott.com/');
            return 'dispatched';
        }, receipts: {consume: async () => 'submitted'} as never});
    const invocation = new InvocationAuth(), before = pathRecords().length;
    const result = await verifyAccount({source: 'marriott', profile: 'personal', action: 'check', methods: marriottMethods, driver: () => new MarriottAccountDriver({...fastTiming, accountGapMs: 5}), invocation, onHumanLogin: () => assert.fail('no human'), onSubmission: () => undefined,
        seams: {sessions: f.sessions, assertWorker: () => undefined, connect: f.siteConnect, marriottTiming: fastTiming, credentials: credentials as never}}).then(() => 'verified', (error: unknown) => (error as HotelError).code);
    assert.equal(reloading, 1, 'the second sign-in sample met the reload');
    const path = steps(before);
    assert.equal(path.some(step => step.startsWith('veto:')), false, path.join('; '));
    assert.equal(path[0], 'initial-proof:signed-out:saved-eligible');
    assert.ok(path.includes('saved:submitted'), path.join('; '));
    assert.equal(invokes, 1, 'exactly one saved delivery');
    assert.equal(result, 'verified');
});
