import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {salt} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {engineAccount, legacyAccount} from './fixtures/ihg-legacy.js';
import fs from 'node:fs';
import path from 'node:path';
import {ConnectorError, randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {HotelRecoveryPolicy, InitialRecovery} from '../src/connector/recovery.js';
import {HotelError} from '../src/errors.js';
import {IhgAccountDriver, ihgAccountMethods} from '../src/providers/ihg/connector-account.js';
import {IhgAnchorStore, ihgAnchorReferenceName} from '../src/providers/ihg/connector-anchor.js';
import {ihgSearchMethods, searchIhgConnector} from '../src/providers/ihg/connector-search.js';
import type {HotelQuery} from '../src/types.js';
import {localFixture, legacyInstallationId} from './fixtures/connector-operation.js';
import {IhgFixtureOperation, uid, type Scenario} from './fixtures/ihg-connector.js';
import type {TestContext} from 'node:test';

const digest = (uid: string) => createHash('sha256').update(salt + '\0' + uid).digest('hex');
const nativeIn = '<a class="logIn-link login-signin" role="button" aria-haspopup="dialog">Sign In</a>', nativeOut = '<a class="logIn-link logOut login-signout">Sign Out</a>';
const header = (inner: string) => `<header class="site-header">${inner}</header>`;
const signedIn = header(nativeOut), signedOut = header(nativeIn), both = header(nativeIn + nativeOut);
const fallbackIn = '<a class="logIn-link logIn-block login-signin" role="button" aria-label="Account Home"><span>Sign in</span><span hidden>Sign in</span><span hidden>PRIVATE Jane</span></a>';
const fallback = header(fallbackIn);
const answer = (response: unknown) => (w: any) => { w.gigya = {accounts: {getAccountInfo(options: any) { options.callback(response); }}}; };
const registered = (uid = 'UID-1') => answer({errorCode: 0, isRegistered: true, UID: uid});
const unregistered = answer({errorCode: 0, isRegistered: false});

// Each case is a page the 0.3 `ihgAccountPage('inspect')` read; the engine reads the same page
// through `sdk.read ihg.account` and must reach the same state, stage and identity.
const cases: [string, string, (w: any) => void][] = [
    ['signed in with a registered identity', signedIn, registered()],
    ['signed out with an unregistered answer', signedOut, unregistered],
    ['an SDK identity beside a stable Sign In is never a session', signedOut, registered('UID-2')],
    ['the post-sign-out Account Home fallback', fallback, registered('UID-3')],
    ['a sign-in and sign-out pair conflicts', both, registered()],
    ['a registered identity without any header is unverified', '<main>Shell</main>', registered()],
    ['a password field is signed out', '<input type="password" value="PRIVATE">', registered()],
    ['a password field beside a sign-out is a conflict', '<div role="dialog"><input type="password"></div>' + signedIn, registered()],
    ['no SDK while the document is loading', signedOut, w => { Object.defineProperty(w.document, 'readyState', {get: () => 'loading', configurable: true}); }],
    ['no SDK once the document is complete', signedOut, w => { Object.defineProperty(w.document, 'readyState', {get: () => 'complete', configurable: true}); }],
    ['an SDK without accounts', signedOut, w => { w.gigya = {accounts: {}}; }],
    ['an accounts method that is not callable', signedOut, w => { w.gigya = {accounts: {getAccountInfo: 'x'}}; }],
    ['unauthorized with a Sign In is signed out', signedOut, answer({errorCode: 403005})],
    ['unauthorized with a sign-out control is invalid', signedIn, answer({errorCode: 403005})],
    ['an unrecognized error code', signedIn, answer({errorCode: 500})],
    ['a registered flag that is missing', signedIn, answer({errorCode: 0, UID: 'UID-1'})],
    ['an empty identity', signedIn, answer({errorCode: 0, isRegistered: true, UID: ''})],
    ['an identity over 256 characters', signedIn, answer({errorCode: 0, isRegistered: true, UID: 'u'.repeat(257)})],
    ['a refusal heading', '<h1>Access Denied</h1>' + signedIn, registered()],
    ['a verification challenge', '<h2>Verify you are human</h2>' + signedIn, registered()],
    ['the SDK is replaced during the read', signedIn, w => { const accounts = {getAccountInfo(options: any) { w.gigya = {accounts: {getAccountInfo() {}}}; options.callback({errorCode: 0, isRegistered: true, UID: 'UID-1'}); }}; w.gigya = {accounts}; }],
    ['the header changes during the read', signedOut, w => { w.gigya = {accounts: {getAccountInfo(options: any) { w.document.querySelector('header')!.innerHTML = nativeOut; options.callback({errorCode: 0, isRegistered: true, UID: 'UID-1'}); }}}; }],
    ['a password field appears during the read', signedOut, w => { w.gigya = {accounts: {getAccountInfo(options: any) { w.document.body.insertAdjacentHTML('beforeend', '<input type="password">'); options.callback({errorCode: 0, isRegistered: true, UID: 'UID-1'}); }}}; }],
];
for (const [name, html, setup] of cases) test(`engine and 0.3 account page agree: ${name}`, async () => {
    const legacy = await legacyAccount(html, setup) as {state: string; stage?: string; identity?: string};
    const engine = await engineAccount(html, setup);
    // The engine classifies the session only: the UID shape is read, its digest never leaves.
    const expected = {state: legacy.state, ...legacy.stage ? {stage: legacy.stage} : {}};
    if (process.env.IHG_PARITY_TRACE) console.log(name, '=>', JSON.stringify(expected));
    assert.deepEqual(engine, expected);
});

// The driver under the real LocalHotelOperation and HotelRecoveryPolicy over fixture pages.

const query: HotelQuery = {source: 'ihg', profile: 'personal', destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
const bsalt = 'b'.repeat(64);
const digestOf = (value: string) => createHash('sha256').update(bsalt + '\0' + value).digest('hex');
const quick = {pause: async () => {}};
async function harness(t: TestContext, scenario: Scenario, options: {boundTo?: string | null; purpose?: 'search' | 'authentication'; pages?: IhgFixtureOperation} = {}) {
    const f = await localFixture(t, 'ihg', {bound: false});
    if (options.boundTo !== null) ihgState.writeIhgBinding(f.directory, {version: 1, source: 'ihg', profile: 'personal', connectionDigest: ihgState.fingerprint(f.connection), installationId: legacyInstallationId, establishedAt: 1, salt: bsalt, identityDigest: digestOf(options.boundTo ?? uid)});
    const pages = options.pages ?? new IhgFixtureOperation(scenario);
    t.after(() => pages.close());
    const connect = async (connection: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: connection.hello.clientId, operationId: randomHex(), epoch: f.epoch}, resumeProof: 'f'.repeat(64), deadline: 0};
        return {
            async open(params: {durationMs?: number}) { reference.deadline = Date.now() + (params.durationMs ?? 60000); return reference; },
            call: async (_reference: unknown, method: any, params: any, callOptions: any) => pages.call(method, params, callOptions),
            async resume() { return {state: 'active', deadline: reference.deadline, creationStopped: false}; },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    const open = (purpose = options.purpose ?? 'search', methods: readonly string[] = [...ihgAccountMethods, ...ihgSearchMethods]) => (pages.beginOperation(), f.open({purpose, requiredMethods: methods as never, capabilities: ['hotels.ihg-offers-4m.v1'], connect}));
    const anchors = () => new IhgAnchorStore(f.directory);
    return {f, pages, open, anchors, reference: path.join(f.directory, ihgAnchorReferenceName)};
}
const search = (op: Awaited<ReturnType<Awaited<ReturnType<typeof harness>>['open']>>, driver: IhgAccountDriver) => new HotelRecoveryPolicy(op, driver, undefined).run(work => searchIhgConnector(work as any, query, {}, quick));

test('a search proves the signed-in session, runs the engine once and proves again before returning', async t => {
    const {pages, open, anchors, reference} = await harness(t, {});
    const op = await open();
    try {
        const result = await search(op, new IhgAccountDriver({...quick, anchors: anchors()}));
        assert.equal(result.accountContext, 'session-verified');
        assert.equal(result.hotels[0]!.code, 'MIABC');
        assert.deepEqual(pages.calls.filter(c => c.method === 'tab.create').map(c => c.params.route), ['ihg.home', 'ihg.public-root'], 'proof tab, then the search tab; the final proof reuses the proof tab');
        assert.equal(pages.calls.filter(c => c.method === 'tab.retain').length, 2, 'the session anchor is retained after each proof');
        assert.equal(pages.closed.length, 1, 'only the search tab is closed');
        assert.equal(fs.statSync(reference).mode & 0o777, 0o600);
        assert.equal(JSON.stringify(result).includes(bsalt), false);
    } finally { await op.close(); }
});
test('the next operation adopts the retained anchor instead of creating a tab', async t => {
    const first = await harness(t, {});
    let op = await first.open();
    try { await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()})); } finally { await op.close(); }
    const before = first.pages.calls.length;
    op = await first.open();
    try {
        await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()}));
        const calls = first.pages.calls.slice(before).map(c => c.method + (c.method === 'tab.create' ? ':' + c.params.route : ''));
        assert.equal(calls[0], 'tab.adopt');
        assert.equal(calls.includes('tab.create:ihg.home'), false);
    } finally { await op.close(); }
});
test('a local reference the ledger no longer holds is dropped and the same command creates one fresh tab', async t => {
    const first = await harness(t, {});
    const stale = {installationId: legacyInstallationId, epoch: first.f.epoch, provider: 'ihg' as const, purpose: 'ihg-anchor' as const, resource: {kind: 'retained-resource' as const, id: randomHex()}};
    first.anchors().write(stale);
    const op = await first.open();
    try {
        const result = await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()}));
        assert.equal(result.accountContext, 'session-verified');
        const calls = first.pages.calls.filter(c => c.method === 'tab.adopt' || c.method === 'tab.create').map(c => c.method + (c.method === 'tab.create' ? ':' + c.params.route : ''));
        assert.deepEqual(calls.slice(0, 2), ['tab.adopt', 'tab.create:ihg.home'], 'one ownership-mismatch adoption, then one creation');
        assert.equal(calls.filter(c => c === 'tab.create:ihg.home').length, 1);
        // Settlement saved the reference of the new anchor, not the stale one.
        const saved = first.anchors().read()!;
        assert.notEqual(saved.resource.id, stale.resource.id);
        assert.equal(saved.resource.id, (first.pages as any).anchor.resource);
    } finally { await op.close(); }
});
test('an epoch change: the same command succeeds through recovery or through one fallback creation, and saves the new reference', async t => {
    for (const outcome of ['recovered', 'abandoned'] as const) {
        const first = await harness(t, {});
        let op = await first.open();
        try { await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()})); } finally { await op.close(); }
        const kept = first.anchors().read()!, before = first.pages.calls.length;
        // The ledger refuses adoption of an anchor it cannot prove by document; its next
        // creation retires that anchor (modelled here by forgetting it).
        const call = first.pages.call.bind(first.pages);
        if (outcome === 'abandoned') first.pages.call = (async (method: string, params: any, options: any) => {
            if (method === 'tab.adopt') { (first.pages as any).anchor = undefined; throw new ConnectorError('retained-resource-unresolved'); }
            return (call as any)(method, params, options);
        }) as typeof first.pages.call;
        op = await first.open();
        try {
            const result = await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()}));
            assert.equal(result.accountContext, 'session-verified', outcome);
            const creates = first.pages.calls.slice(before).filter(c => c.method === 'tab.create' && c.params.route === 'ihg.home').length;
            assert.equal(creates, outcome === 'recovered' ? 0 : 1, outcome);
            const saved = first.anchors().read()!;
            if (outcome === 'recovered') assert.equal(saved.resource.id, kept.resource.id, 'the recovered anchor keeps its resource');
            else assert.notEqual(saved.resource.id, kept.resource.id, 'the new anchor replaced the abandoned reference');
        } finally { await op.close(); }
    }
});
test('an uncertain adoption result never creates a tab; a navigation failure after adoption never creates another', async t => {
    for (const failure of ['adopt effect-unknown', 'navigate after adopt'] as const) {
        const first = await harness(t, {});
        let op = await first.open();
        try { await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()})); } finally { await op.close(); }
        const before = first.pages.calls.length, call = first.pages.call.bind(first.pages);
        first.pages.call = (async (method: string, params: any, options: any) => {
            if (failure === 'adopt effect-unknown' && method === 'tab.adopt') throw new ConnectorError('effect-unknown');
            if (failure === 'navigate after adopt' && method === 'tab.navigate') throw new ConnectorError('retained-resource-unresolved');
            return (call as any)(method, params, options);
        }) as typeof first.pages.call;
        op = await first.open();
        try {
            await assert.rejects(search(op, new IhgAccountDriver({...quick, anchors: first.anchors()})), failure);
            assert.equal(first.pages.calls.slice(before).some(c => c.method === 'tab.create'), false, failure);
        } finally { await op.close(); }
    }
});
test('an unresolved anchor is terminal: no second anchor and no search', async t => {
    // The ledger refuses adoption, then refuses the one creation that lets it decide.
    const adopt = await harness(t, {anchor: 'unresolved'});
    adopt.anchors().write({installationId: legacyInstallationId, epoch: adopt.f.epoch, provider: 'ihg', purpose: 'ihg-anchor', resource: {kind: 'retained-resource', id: randomHex()}});
    let op = await adopt.open();
    try {
        await assert.rejects(search(op, new IhgAccountDriver({...quick, anchors: adopt.anchors()})), {code: 'retained-resource-unresolved'});
        assert.deepEqual(adopt.pages.calls.filter(c => c.method === 'tab.adopt' || c.method === 'tab.create').map(c => c.method), ['tab.adopt', 'tab.create'], 'one refused attempt each, nothing created');
        assert.equal(fs.existsSync(adopt.reference), true, 'the reference is kept and the next command is refused again');
        assert.equal(adopt.pages.calls.some(c => c.method === 'fetch.read'), false);
    } finally { await op.close(); }
    // A retained anchor with no local reference: the ledger refuses any other tab.
    const first = await harness(t, {});
    op = await first.open();
    try { await search(op, new IhgAccountDriver({...quick, anchors: first.anchors()})); } finally { await op.close(); }
    op = await first.open();
    const creates = first.pages.calls.filter(c => c.method === 'tab.create').length;
    try {
        await assert.rejects(search(op, new IhgAccountDriver(quick)), {code: 'retained-resource-unresolved'});
        assert.equal(first.pages.calls.filter(c => c.method === 'tab.create').length, creates + 1, 'one refused attempt, nothing created');
    } finally { await op.close(); }
});
test('a session of another member than an old binding names still searches: no UID is compared', async t => {
    const {pages, open, anchors} = await harness(t, {uid: 'OTHER-MEMBER'});
    const op = await open();
    try {
        const result = await search(op, new IhgAccountDriver({...quick, anchors: anchors()}));
        assert.equal(result.hotels.length, 1); assert.ok(pages.log.destinations.length > 0);
    } finally { await op.close(); }
});
test('a lapsed site session is restored once through the native Sign In control', async t => {
    const {pages, open, anchors} = await harness(t, {account: 'signed-out', onSignIn: page => page.signIn()});
    const op = await open();
    try {
        const result = await search(op, new IhgAccountDriver({...quick, anchors: anchors()}));
        assert.equal(result.hotels.length, 1);
        assert.equal(pages.log.clicks, 1);
    } finally { await op.close(); }
});
test('an SDK identity beside a visible Sign In is restored by the one public click, whichever member it names', async t => {
    const {pages, open, anchors} = await harness(t, {account: 'site-inactive', uid: 'OTHER-MEMBER', onSignIn: page => page.signIn()});
    const op = await open();
    try {
        const result = await search(op, new IhgAccountDriver({...quick, anchors: anchors()}));
        assert.equal(result.hotels.length, 1); assert.equal(pages.log.clicks, 1);
    } finally { await op.close(); }
});
test('a signed-out search without credentials never presents a human tab', async t => {
    const {pages, open, anchors} = await harness(t, {account: 'signed-out'});
    const op = await open();
    try {
        await assert.rejects(search(op, new IhgAccountDriver({...quick, anchors: anchors()})), (error: unknown) => error instanceof InitialRecovery);
        assert.equal(pages.log.destinations.length, 0);
        assert.equal(pages.calls.some(c => c.method === 'human.wait'), false);
    } finally { await op.close(); }
});
test('an explicit login opens Sign In, waits for the human and proves the fresh page', async t => {
    const {pages, open, anchors} = await harness(t, {account: 'signed-out'}, {purpose: 'authentication'});
    pages.onHuman = async () => { pages.signInNow(); };
    const op = await open();
    try {
        let worked = 0;
        assert.equal(await new HotelRecoveryPolicy(op, new IhgAccountDriver({...quick, anchors: anchors()}), undefined).run(async () => ++worked), 1);
        assert.equal(pages.calls.filter(c => c.method === 'human.wait').length, 1);
        assert.equal(pages.log.clicks, 1, 'only the first proof\'s silent restore clicks; the human clicks Sign In');
        assert.equal(pages.calls.filter(c => c.method === 'tab.create').length, 1, 'one owned tab throughout');
    } finally { await op.close(); }
});
test('review cea6f21 [P1]: an IHG challenge in explicit login enters the bounded human sign-in, never a saved attempt', async t => {
    const {f, pages} = await harness(t, {account: 'challenge'}, {purpose: 'authentication'});
    const {ihgAccount} = await import('../src/providers/ihg/account.js');
    let notices = 0, sent = 0;
    // The human completes the verification and signs in; only the fresh proof after it decides.
    pages.onHuman = async () => { (pages.scenario as {account?: string}).account = 'signed-in'; pages.signInNow(); };
    const connect = async ({hello}: {hello: {clientId: string}}) => {
        const ref = {owner: {clientId: hello.clientId, operationId: randomHex(), epoch: f.epoch}, resumeProof: 'f'.repeat(64), deadline: 0};
        return {async open(params: {durationMs?: number}) { pages.beginOperation(); ref.deadline = Date.now() + params.durationMs!; return ref; },
            call: async (_: unknown, method: any, params: any, options: any) => pages.call(method, params, options),
            async resume() { return {state: 'active', deadline: ref.deadline, creationStopped: false}; },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; }, async finish() { return {closed: true, cleanup: 'complete'}; }, async close() {}} as any;
    };
    await ihgAccount.connect('personal', 'login', {sessions: f.sessions, onHumanLogin: () => notices++, connector: {connect, assertWorker: () => {}, credentials: async () => { sent++; throw Error('unexpected saved attempt'); }}});
    assert.equal(pages.humanShown, 1); assert.equal(notices, 1); assert.equal(sent, 0);
});
test('refusals stay terminal while a shared challenge requests exclusive recovery', async t => {
    for (const [account, code] of [['refusal', 'ACCESS_DENIED'], ['challenge', 'VERIFICATION_REQUIRED']] as const) {
        const {open, anchors} = await harness(t, {account});
        const op = await open();
        try { await assert.rejects(search(op, new IhgAccountDriver({...quick, anchors: anchors()})), (error: unknown) => code === 'ACCESS_DENIED' ? error instanceof HotelError && error.code === code : error instanceof InitialRecovery); } finally { await op.close(); }
    }
});

test('ihgAccountMethods negotiates alone through the real policy for check and for login', async t => {
    const attach = await harness(t, {}, {boundTo: null, purpose: 'authentication'});
    let op = await attach.open('authentication', ihgAccountMethods);
    try { await new HotelRecoveryPolicy(op, new IhgAccountDriver({...quick, anchors: attach.anchors()}), undefined).run(async () => 1); } finally { await op.close(); }
    assert.equal(ihgState.readIhgBinding(attach.f.directory, 'personal'), undefined, 'no binding is written');
    assert.equal((ihgAccountMethods as readonly string[]).includes('consent.request'), false);
    const login = await harness(t, {account: 'signed-out'}, {purpose: 'authentication'});
    login.pages.onHuman = async () => { login.pages.signInNow(); };
    op = await login.open('authentication', ihgAccountMethods);
    try { assert.equal(await new HotelRecoveryPolicy(op, new IhgAccountDriver({...quick, anchors: login.anchors()}), undefined).run(async () => 1), 1); } finally { await op.close(); }
    assert.equal(login.pages.calls.filter(c => c.method === 'human.wait').length, 1);
});
test('the human is handed the ihg.home tab and no click is made by the engine', async t => {
    const {pages, open, anchors} = await harness(t, {account: 'signed-out'}, {purpose: 'authentication'});
    pages.onHuman = async () => { pages.signInNow(); };
    const op = await open();
    try {
        await new HotelRecoveryPolicy(op, new IhgAccountDriver({...quick, anchors: anchors()}), undefined).run(async () => 1);
        const wait = pages.calls.findIndex(c => c.method === 'human.wait');
        assert.equal(pages.calls.slice(wait - 3, wait).some(c => c.method === 'public.click'), false);
    } finally { await op.close(); }
});

test('a Sign In click that leaves ihg.home is recovered: back on home, the human is waited on there', async t => {
    for (const binding of ['legacy binding', 'no binding'] as const) {
        const {pages, open, anchors} = await harness(t, {account: 'signed-out', signInNavigates: true}, binding === 'no binding' ? {boundTo: null, purpose: 'authentication'} : {purpose: 'authentication'});
        pages.onHuman = async () => { pages.signInNow(); };
        const op = await open();
        try {
            assert.equal(await new HotelRecoveryPolicy(op, new IhgAccountDriver({...quick, anchors: anchors()}), undefined).run(async () => 1), 1);
            assert.equal(pages.humanShown, 1, binding);
            assert.equal(pages.log.clicks, 1, 'only the silent restore clicks');
            assert.ok(pages.calls.some(c => c.method === 'tab.navigate' && c.params.route === 'ihg.home'));
        } finally { await op.close(); }
    }
});
