// Signed-out searches through the actual adapters and the real, stateful account drivers.
// The client seam enforces per-operation tab ownership, as the connector does: a handle
// from the closed search operation is `ownership-mismatch` in the authentication operation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {ConnectorError} from '../src/connector/client.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import {HotelError} from '../src/errors.js';
import {searchHilton} from '../src/providers/hilton/adapter.js';
import {searchIhg} from '../src/providers/ihg/adapter.js';
import {renderHotels} from '../src/search.js';
import {searchMarriott} from '../src/providers/marriott/search.js';
import {searchMarriottThroughConnector} from '../src/providers/marriott/connector-search.js';
import {runWork, type ConnectorSeams} from '../src/providers/connector-run.js';
import type {HotelQuery} from '../src/types.js';
import type {Router as MarriottRouter} from './fixtures/marriott-connector.js';
import {localFixture} from './fixtures/connector-operation.js';
import {FixtureOperation, type Scenario} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {consumer, directHref, expandable, fastTiming, marriottEngineFixture, member as marriottMember, paginate, pointsForm, resultsPage, roomsPage, signedIn, userDetails, type Hotel, type Page, type RoomCard, type Router} from './fixtures/marriott-connector.js';
import {observedRoomRows} from './marriott-room-rows.fixture.js';

const noGate = () => undefined;
const hiltonQuery: HotelQuery = {source: 'hilton', profile: 'transport', destination: 'Miami, FL, United States', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 1, childAges: []}], currency: 'USD', payments: ['cash']};
const ihgQuery: HotelQuery = {source: 'ihg', profile: 'personal', destination: 'Miami', checkIn: '2026-11-23', checkOut: '2026-11-25', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
const marriottQuery: HotelQuery = {source: 'marriott', profile: 'personal', destination: 'Miami, FL, USA', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};

/** A connect seam over any page model. Tab handles belong to the operation that created (or adopted) them. */
function ownedConnect(dispatch: (method: any, params: any, options: any) => Promise<unknown>, beginOperation?: () => void) {
    const stats = {admissions: 0};
    const connect = async (options: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: options.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        return {
            async open(params: {durationMs?: number}) { stats.admissions++; beginOperation?.(); reference.deadline = Date.now() + (params.durationMs ?? 120000); return reference; },
            async call(_reference: unknown, method: string, params: any, options: any) {
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                let result: any;
                try { result = await dispatch(method, params, options); }
                catch (error) { throw error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && !(error instanceof ConnectorError) ? new ConnectorError(error.code as never) : error; }
                if ((method === 'tab.create' || method === 'tab.adopt') && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async cancel() { return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { return {closed: true, cleanup: 'complete'}; },
            async close() {},
        } as any;
    };
    return {connect, stats};
}
/** Saved-credential recovery: the sign-in tab is the real driver's, the "submission" signs the site in. */
const submitting = (signIn: () => Promise<void> | void, calls = {invoked: 0}) => ({calls, credentials: async (_op: unknown, _dir: string, document: () => Promise<unknown>): Promise<CredentialRecovery> => ({
    invoke: async () => { calls.invoked++; await document(); await signIn(); return 'dispatched'; },
    receipts: {consume: async () => 'submitted'} as never,
})});
const unavailable = () => async (): Promise<CredentialRecovery> => ({invoke: async () => 'not-enrolled', receipts: {consume: async () => 'submitted'} as never});

// ---- Hilton ---------------------------------------------------------------------------------------
async function hilton(t: import('node:test').TestContext, scenario: Scenario) {
    const f = await localFixture(t, 'hilton');
    const pages = new FixtureOperation(scenario);
    t.after(() => pages.close());
    const client = ownedConnect((method, params, options) => pages.call(method, params, options));
    const goHome = async () => {
        const tab = [...(pages as any).tabs.keys()].at(-1);
        await pages.call('tab.navigate', {tab: {kind: 'tab', id: tab}, route: 'hilton.home', href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', actionId: randomHex()});
    };
    return {f, pages, client, goHome};
}
test('Hilton: a signed-out search escalates with a fresh driver and recovers with saved credentials', async t => {
    const scenario: Scenario = {signedIn: false}, h = await hilton(t, scenario);
    const sent = submitting(async () => { scenario.signedIn = true; await h.goHome(); });
    const result = await searchHilton(hiltonQuery, {onHumanLogin: () => assert.fail('credentials, not the human'), connector: {assertWorker: noGate, sessions: h.f.sessions, connect: h.client.connect, credentials: sent.credentials}});
    assert.equal(result.accountContext, 'session-verified'); assert.ok(result.hotels.length >= 1);
    assert.equal(h.client.stats.admissions, 2, 'search operation, then the authentication operation'); assert.equal(sent.calls.invoked, 1);
    assert.equal(h.pages.calls.some(call => call.method === 'human.wait'), false);
});
test('Hilton: unavailable saved credentials enter the human fallback', async t => {
    const scenario: Scenario = {signedIn: false}, h = await hilton(t, scenario);
    h.pages.onHuman = async () => { scenario.signedIn = true; await h.goHome(); };
    await searchHilton(hiltonQuery, {connector: {assertWorker: noGate, sessions: h.f.sessions, connect: h.client.connect, credentials: unavailable()}});
    assert.equal(h.pages.calls.filter(call => call.method === 'human.wait').length, 1);
    assert.equal(h.client.stats.admissions, 2);
});
test('Hilton: a final-proof failure leaves no cache entry and the next search goes live', async t => {
    const scenario: Scenario = {}, h = await hilton(t, scenario);
    let homes = 0;
    const client = ownedConnect(async (method, params, options) => {
        if (method === 'tab.create' && params.route === 'hilton.home' && ++homes === 2) scenario.signedIn = false; // the final proof finds the session gone
        return h.pages.call(method, params, options);
    });
    const connector: ConnectorSeams = {assertWorker: noGate, sessions: h.f.sessions, connect: client.connect, credentials: async () => assert.fail('a final-proof failure never recovers')};
    await assert.rejects(searchHilton(hiltonQuery, {connector}), (error: unknown) => error instanceof HotelError && error.code === 'SIGNED_OUT');
    assert.equal(client.stats.admissions, 1, 'no second execution');
    const cacheDirectory = path.join(h.f.directory, '.hotel-cache');
    assert.equal(fs.existsSync(cacheDirectory) && fs.readdirSync(cacheDirectory, {recursive: true}).some(entry => String(entry).endsWith('.json')), false, 'nothing was published');
    scenario.signedIn = true; homes = 0;
    const again = await searchHilton(hiltonQuery, {connector: {...connector, connect: ownedConnect((method, params, options) => h.pages.call(method, params, options)).connect}});
    assert.equal(again.cached, false);
    assert.ok(fs.readdirSync(path.join(cacheDirectory, 'hilton-native')).some(entry => entry.endsWith('.json')), 'a complete attested search publishes');
});
test('Hilton: a session lost mid-search returns the hotels priced before it; the signed-out final proof confirms it', async t => {
    const scenario: Scenario = {rows: [{ctyhocn: 'MIABVHX', miles: 2.5}, {ctyhocn: 'MIAUNKX', miles: 3}, {ctyhocn: 'MIAFOUX', miles: 4}], pricing: r => { if (r.url.searchParams.get('ctyhocn') === 'MIAUNKX' && r.url.searchParams.get('originalOpName') === 'getShopPaymentOptions') { scenario.signedIn = false; return new Response('', {status: 401}); } return undefined; }};
    const h = await hilton(t, scenario);
    const connector: ConnectorSeams = {assertWorker: noGate, sessions: h.f.sessions, connect: h.client.connect, credentials: async () => assert.fail('no sign-in inside the same search')};
    const result = await searchHilton(hiltonQuery, {connector, onHumanLogin: () => assert.fail('no human sign-in inside the same search')});
    assert.equal(h.client.stats.admissions, 1, 'no second execution');
    assert.equal(result.scan.attempts.stopReason, 'session-lost');
    assert.deepEqual(result.hotels.map(hotel => hotel.code), ['MIABVHX']);
    assert.deepEqual(result.scan.attempts, {attempted: 1, noVerifiedPrice: 0, failed: 0, stopReason: 'session-lost'});
    assert.ok(result.notes.some(note => note.code === 'hilton-session-lost'));
    assert.equal(scenario.signedIn, false, 'the final proof saw the session gone');
    const cacheDirectory = path.join(h.f.directory, '.hotel-cache');
    assert.equal(fs.existsSync(cacheDirectory) && fs.readdirSync(cacheDirectory, {recursive: true}).some(entry => String(entry).endsWith('.json')), false, 'nothing was published');
});

// ---- IHG ------------------------------------------------------------------------------------------
async function ihg(t: import('node:test').TestContext) {
    const f = await localFixture(t, 'ihg');
    const pages = new IhgFixtureOperation({account: 'signed-out'});
    t.after(() => pages.close());
    const client = ownedConnect((method, params, options) => pages.call(method, params, options), () => pages.beginOperation());
    return {f, pages, client};
}
test('IHG: a signed-out search escalates with a fresh driver and recovers with saved credentials', async t => {
    const h = await ihg(t), sent = submitting(() => h.pages.signInNow());
    const result = await searchIhg(ihgQuery, {onHumanLogin: () => assert.fail('credentials, not the human'), connector: {assertWorker: noGate, sessions: h.f.sessions, connect: h.client.connect, credentials: sent.credentials}});
    assert.equal(result.accountContext, 'session-verified'); assert.ok(result.hotels.length >= 1);
    assert.equal(h.client.stats.admissions, 2); assert.equal(sent.calls.invoked, 1); assert.equal(h.pages.humanShown, 0);
});
test('IHG: unavailable saved credentials enter the human fallback', async t => {
    const h = await ihg(t);
    h.pages.onHuman = async () => h.pages.signInNow();
    await searchIhg(ihgQuery, {connector: {assertWorker: noGate, sessions: h.f.sessions, connect: h.client.connect, credentials: unavailable()}});
    assert.equal(h.pages.humanShown, 1); assert.equal(h.client.stats.admissions, 2);
});

test('IHG: a session found signed out at the final proof keeps the hotels priced while signed in, with no sign-in retry', async t => {
    // Live (2026-10-20): initial proof authenticated, a 128 s scan priced hotels, final proof signed-out (saved-eligible).
    const f = await localFixture(t, 'ihg');
    const pages = new IhgFixtureOperation({account: 'signed-in', offers: () => { pages.signOutNow(); return undefined; }});
    t.after(() => pages.close());
    const client = ownedConnect((method, params, options) => pages.call(method, params, options), () => pages.beginOperation());
    const result = await searchIhg(ihgQuery, {onHumanLogin: () => assert.fail('no human sign-in inside the same search'), connector: {assertWorker: noGate, sessions: f.sessions, connect: client.connect, credentials: async () => assert.fail('no sign-in inside the same search')}});
    assert.equal(client.stats.admissions, 1, 'no second execution');
    assert.ok(pages.log.offers.length >= 1 && result.hotels.length >= 1, 'priced hotels are kept');
    assert.ok(result.hotels.every(hotel => hotel.offers.some(offer => offer.payment === 'cash' && offer.cash?.amount !== undefined)));
    assert.equal(result.cached, false);
    assert.equal(result.accountContext, 'session-verified');
    assert.equal(result.accountProvenance.method, 'session-proof-before-loss');
    const note = result.notes.find(row => row.code === 'ihg-session-ended');
    assert.ok(note && /after retrieval/.test(note.detail) && /eligibility at booking is unverified/.test(note.detail));
    assert.match(renderHotels(result, {}), /session verified before retrieval; signed out at the final check/);
});

// ---- Marriott -------------------------------------------------------------------------------------
const jw: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1.5};
const roomsHref = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW&fromDate=11/23/2026&toDate=11/26/2026&roomCount=1&numAdultsPerRoom=2';
const split = (rows: readonly string[]): RoomCard => {
    const hide = rows.indexOf('Hide Rates'), segments: string[][] = [];
    let current: string[] = [];
    for (const row of rows.slice(hide + 1)) { current.push(row); if (row === 'Select') { segments.push(current); current = []; } }
    return {name: rows[0]!, preface: rows.slice(2, hide), segments};
};
const cashRoom = split(observedRoomRows);
const marriottSite: Router = (href, site) => href.startsWith(directHref) ? {html: resultsPage([jw]), setup: paginate} :
    href.includes('/search/availabilityCalendar.mi') ? {redirect: roomsHref} :
    href === roomsHref ? {html: roomsPage(jw.name, [cashRoom]), setup: (page: Page, value) => { expandable(page, [cashRoom]); pointsForm(page, value, roomsHref + '&useRewardsPoints=true'); }} :
    // N4: the saved credential is filled only into a ready sign-in form.
    new URL(href).pathname === '/sign-in.mi' ? {html: '<main><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>'} : {html: '<main></main>'};
async function marriott(t: import('node:test').TestContext) {
    const f = await marriottEngineFixture(t, marriottSite);
    f.site.session = () => ({status: 401, body: {}});
    f.site.identity = () => ({status: 401, body: {}});
    const signIn = () => { f.site.session = () => ({status: 200, body: signedIn(consumer)}); f.site.identity = () => ({status: 200, body: userDetails(marriottMember)}); };
    // A successful saved sign-in leaves the sign-in page (4c departure), as Marriott does.
    const signInAndLeave = () => { signIn(); for (const tab of (f.site as any).tabs.values()) if (!tab.closed && tab.page && new URL(tab.page.href).pathname === '/sign-in.mi') f.site.navigate(tab, 'https://www.marriott.com/'); };
    const client = ownedConnect((method, params) => f.site.dispatch(method, params));
    return {f, signIn, signInAndLeave, client};
}
test('Marriott: a signed-out search escalates with a fresh driver and recovers with saved credentials', async t => {
    const m = await marriott(t), sent = submitting(() => m.signInAndLeave());
    const result = await searchMarriott(marriottQuery, {onHumanLogin: () => assert.fail('credentials, not the human'), connector: {assertWorker: noGate, sessions: m.f.sessions, connect: m.client.connect, credentials: sent.credentials, marriottTiming: fastTiming}});
    assert.equal(result.accountContext, 'session-verified'); assert.equal(result.hotels[0]!.name, jw.name);
    assert.equal(m.client.stats.admissions, 2); assert.equal(sent.calls.invoked, 1);
    assert.equal(m.f.site.calls.some(call => call.method === 'human.wait'), false);
});
test('Marriott: unavailable saved credentials enter the human fallback', async t => {
    const m = await marriott(t);
    m.f.site.onHuman = async () => m.signIn();
    await searchMarriott(marriottQuery, {connector: {assertWorker: noGate, sessions: m.f.sessions, connect: m.client.connect, credentials: unavailable(), marriottTiming: fastTiming}});
    assert.equal(m.f.site.calls.filter(call => call.method === 'human.wait').length, 1); assert.equal(m.client.stats.admissions, 2);
});

// ---- escalation scope -----------------------------------------------------------------------------
test('only initial signed-out evidence escalates: a final-proof unauthorized-action stays terminal with no second execution', async t => {
    const f = await localFixture(t, 'hilton');
    let proofs = 0, work = 0;
    f.hooks.proof = async (operation, salt) => { if (++proofs === 2) throw new ConnectorError('unauthorized-action'); return f.authenticated(operation, salt); };
    const credentials = async () => assert.fail('terminal: no recovery') as never;
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: () => f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect, credentials}}, async () => ++work),
        (error: unknown) => error instanceof HotelError && error.code === 'UNEXPECTED_RESPONSE');
    assert.equal(work, 1); assert.equal(f.events.filter(event => event === 'admission').length, 1);
});
test('unauthorized-action raised by the original work is terminal too', async t => {
    const f = await localFixture(t, 'hilton');
    let work = 0;
    await assert.rejects(runWork({source: 'hilton', profile: 'transport', action: 'search', methods: ['human.wait'], driver: () => f.driver, seams: {assertWorker: noGate, sessions: f.sessions, connect: f.connect}}, async () => { work++; throw new ConnectorError('unauthorized-action'); }));
    assert.equal(work, 1); assert.equal(f.events.filter(event => event === 'admission').length, 1);
});

// The browser's own navigation timing entry (absent in JSDOM): an HTTP-success document.
const httpSuccess = (page: Page) => Object.defineProperty(page.win.performance, 'getEntriesByType', {configurable: true, value: () => [{responseStatus: 200}]});
test('Marriott: an exact direct static shell gets one identical immediate retry, and the ready retry is used without the form fallback', async t => {
    let direct = 0;
    const router: MarriottRouter = (href, site) => href.startsWith(directHref) && direct++ < 1 ? {html: '<main><p>Loading</p></main>', setup: httpSuccess} : marriottSite(href, site);
    const f = await marriottEngineFixture(t, router), op = await f.open();
    try {
        const result = await searchMarriottThroughConnector(op, marriottQuery, {}, {timing: fastTiming});
        assert.equal(result.hotels[0]!.name, jw.name);
    } finally { await op.close(); }
    assert.ok(direct >= 2, 'the same direct URL was loaded again');
    assert.equal(f.site.calls.some(call => call.method === 'public.fill'), false, 'the form fallback never ran');
});
void fs;
