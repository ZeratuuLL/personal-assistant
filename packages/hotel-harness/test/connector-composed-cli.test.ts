// N10a end to end: the real CLI process, the real composed 1.0 worker runtime (R-compose
// fixture) and synthetic Chrome pages. One search per provider plus `auth check`. The CLI
// runs with a temporary HOME (state root, sealed-worker manifest); nothing real is touched.
import {isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, {after, before} from 'node:test';
import {hotelAccountProof} from '../../browser-extension/src/hotel/proof.js';
import {ConnectorRuntime} from '../../browser-extension/src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {chromeMock, connectionRoot} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {hiltonState} from '../../hotel-state/src/hilton.js';
import {ihgState} from '../../hotel-state/src/ihg.js';
import {marriottState} from '../../hotel-state/src/marriott.js';
import {hotelConnectionRoot} from '../src/browser-connection.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {setupIhgOrdinaryRoute} from '../src/providers/ihg/account.js';
import {setupMarriottPublicRoute} from '../src/providers/marriott/state.js';
import {Sessions} from '../src/session.js';
import {configure as configureHilton, member} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation, uid} from './fixtures/ihg-connector.js';
import {consumer, member as marriottMember, userDetails} from './fixtures/marriott-connector.js';
import {directHref, expandable, paginate, pointsForm, resultsPage, roomsPage, type Hotel, type Page, type RoomCard} from './fixtures/marriott-connector.js';
import {observedRoomRows} from './marriott-room-rows.fixture.js';

const build = 'c'.repeat(64), cliPath = path.resolve('packages/hotel-harness/src/cli.ts');
const profilesRoot = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');
const salt = 'a'.repeat(64);

// ---- synthetic provider sites inside the mocked Chrome -----------------------------------------
const jw: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1.5};
const roomsHref = 'https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW';
const split = (rows: readonly string[]): RoomCard => {
    const hide = rows.indexOf('Hide Rates'), segments: string[][] = [];
    let current: string[] = [];
    for (const row of rows.slice(hide + 1)) { current.push(row); if (row === 'Select') { segments.push(current); current = []; } }
    return {name: rows[0]!, preface: rows.slice(2, hide), segments};
};
const cashRoom = split(observedRoomRows);
const marriottHtml = (url: string): string => url.startsWith(directHref) ? resultsPage([jw]) : url === roomsHref ? roomsPage(jw.name, [cashRoom]) : '<main></main>';
const ihgRoute = (href: string) => { const p = new URL(href).pathname; return p === '/' ? 'ihg.public-root' : p === '/hotels/us/en/reservation' ? 'ihg.home' : p === '/hotels/us/en/find-hotels/hotel-search' ? 'ihg.search' : 'ihg.rooms'; };

function sites(chrome: ReturnType<typeof chromeMock>) {
    const ihg = new IhgFixtureOperation({}), hiltonLog = {requests: [], guest: [], catalogs: []};
    const navigate = (id: number, url: string, delay = 5) => { setTimeout(() => { void chrome.api.tabs.update(id, {url}).catch(() => undefined); }, delay); };
    const rewrite = (url: string) => url.includes('/search/availabilityCalendar.mi') ? roomsHref : url;
    const load = (id: number, url: string) => {
        const dom = chrome.documents.get(id)?.dom;
        if (!dom) return;
        const win = dom.window as any, host = new URL(url).hostname;
        const impl = Object.getOwnPropertySymbols(win.location).map(symbol => win.location[symbol]).find(value => value && typeof value.assign === 'function');
        if (impl) impl.assign = (value: string) => navigate(id, value);
        if (host === 'www.hilton.com') configureHilton({win, dom}, url, {}, hiltonLog);
        else if (host === 'www.ihg.com') (ihg as any).page(win, ihgRoute(url));
        else if (host === 'www.marriott.com') {
            Object.defineProperty(win, 'fetch', {configurable: true, value: async (raw: string) => {
                const pathName = new URL(raw, url).pathname;
                const body = pathName === '/mi/phoenix-gateway/session' ? {authenticated: true, data: {consumerID: consumer, AriesCommon: {memState: 'authenticated'}}, cacheData: {data: {consumerID: consumer, AriesCommon: {memState: 'authenticated'}}}} :
                    pathName === '/mi/phoenix-account-auth/v2/userDetails' ? userDetails(marriottMember) : {};
                return new Response(JSON.stringify(body), {status: pathName.startsWith('/mi/') ? 200 : 404, headers: {'content-type': 'application/json'}});
            }});
            const page = {win, tab: id} as unknown as Page, site = {navigate: (tab: number, href: string, delay?: number) => navigate(tab, href, delay)} as never;
            if (url.startsWith(directHref)) paginate(page, site);
            else if (url === roomsHref) { expandable(page, [cashRoom]); pointsForm(page, site, roomsHref + '&useRewardsPoints=true'); }
        }
    };
    const create = chrome.api.tabs.create, update = chrome.api.tabs.update;
    (chrome.api.tabs as any).create = async (value: {windowId: number; url: string; active: false}) => create({...value, url: rewrite(value.url)});
    (chrome.api.tabs as any).update = async (id: number, value: {url?: string; active?: true}) => update(id, value.url === undefined ? value : {...value, url: rewrite(value.url)});
    // Like real Chrome, a page exists only once its navigation commits: site scripts attach then.
    chrome.onPage(load);
}

// ---- state under the temporary HOME -------------------------------------------------------------
let stop = async () => {};
before(async () => {
    const manifest = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'PersonalAssistantWorker.app', 'Contents', 'Resources', 'worker', 'manifest.json');
    fs.mkdirSync(path.dirname(manifest), {recursive: true});
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 3, maximum: 3}}), {mode: 0o600});

    const root = await connectionRoot(build, randomHex(32));
    const sessions = new Sessions(profilesRoot), hilton = sessions.ensure('hilton', 'transport'), bridge = hotelConnectionRoot(hilton);
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hiltonState.writeHotelBrowserSettings(hilton, {version: 2, source: 'hilton', profile: 'transport'});
    hiltonState.establishHotelBrowserBinding(hilton, {version: 1, source: 'hilton', profile: 'transport', extensionId: root.connection.extensionId, establishedAt: 1, ...await hotelAccountProof(salt, member)});
    await setupIhgOrdinaryRoute('personal', 'hilton', 'transport', sessions);
    ihgState.writeIhgBinding(sessions.ensure('ihg', 'personal'), {version: 1, source: 'ihg', profile: 'personal', connectionDigest: ihgState.fingerprint(root.connection), installationId: root.installationId, establishedAt: 1, ...await hotelAccountProof(salt, uid)});
    await setupMarriottPublicRoute('personal', 'hilton', 'transport', sessions);
    const marriott = sessions.ensure('marriott', 'personal');
    marriottState.establish(marriott, 'personal', marriottState.read(marriott, 'personal'), await hotelAccountProof(salt, marriottMember));

    const chrome = chromeMock({extensionId: root.connection.extensionId, pages: url => new URL(url).hostname === 'www.marriott.com' ? marriottHtml(url) : '<main></main>'});
    Object.assign(chrome.local, root.storage);
    sites(chrome);
    const runtime = new ConnectorRuntime(chrome.api, {build, readFile: async name => name === transportConfigurationFile ? root.configuration : undefined, socketFactory: root.socketFactory, injections: bundledPrimitiveInjections, requestIntervalMs: 0});
    assert.equal(await runtime.activate(), true);
    stop = async () => { (await runtime.compose().catch(() => undefined))?.transport.stop(); chrome.dispose(); root.cleanup(); };
});
after(async () => { await stop(); });

function cli(args: string[]): Promise<{code: number | null; stdout: string; stderr: string}> {
    return new Promise(resolve => {
        const child = spawn(process.execPath, ['--import', 'tsx', cliPath, ...args], {cwd: path.resolve('.'), env: {...process.env, HOME: isolatedHome}});
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('close', code => resolve({code, stdout, stderr}));
    });
}
const searchArgs = (source: string, profile: string, destination: string, extra: string[] = []) => ['search', '--source', source, '--profile', profile, '--destination', destination, '--check-in', '2026-11-23', '--check-out', source === 'ihg' ? '2026-11-25' : '2026-11-26', '--adults', '2', '--payments', 'cash', '--json', ...extra];

for (const [source, profile] of [['hilton', 'transport'], ['ihg', 'personal'], ['marriott', 'personal']] as const)
    test(`${source}: auth check runs end to end through the CLI and the composed worker`, async () => {
        const result = await cli(['auth', 'check', '--source', source, '--profile', profile]);
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, new RegExp(`${source === 'ihg' ? 'IHG' : source === 'hilton' ? 'Hilton' : 'Marriott'} profile ${profile}: account verified`));
    });
test('hilton: a search runs end to end through the CLI and the composed worker', async () => {
    const result = await cli(searchArgs('hilton', 'transport', 'Miami, FL, United States'));
    assert.equal(result.code, 0, result.stderr);
    const found = JSON.parse(result.stdout);
    assert.equal(found.accountContext, 'identity-verified'); assert.ok(found.hotels.length >= 1); assert.ok(found.hotels[0].offers.length >= 1);
});
test('ihg: a search runs end to end through the CLI and the composed worker', async () => {
    const result = await cli(searchArgs('ihg', 'personal', 'Miami'));
    assert.equal(result.code, 0, result.stderr);
    const found = JSON.parse(result.stdout);
    assert.equal(found.accountContext, 'identity-verified'); assert.ok(found.hotels.length >= 1); assert.ok(found.hotels[0].offers.length >= 1);
});
test('marriott: a search runs end to end through the CLI and the composed worker', async () => {
    const result = await cli(searchArgs('marriott', 'personal', 'Miami, FL, USA'));
    assert.equal(result.code, 0, result.stderr);
    const found = JSON.parse(result.stdout);
    assert.equal(found.accountContext, 'identity-verified'); assert.equal(found.hotels[0].name, jw.name);
});

test('compare runs end to end through the CLI and the composed worker for two providers', async () => {
    const result = await cli(['compare', '--source', 'hilton', '--source', 'marriott', '--profile', 'transport', '--profile', 'personal', '--destination', 'Miami, FL, USA', '--check-in', '2026-11-23', '--check-out', '2026-11-26', '--adults', '2', '--payments', 'cash', '--json']);
    assert.equal(result.code, 0, result.stderr);
    const found = JSON.parse(result.stdout);
    assert.deepEqual(found.outcomes.map((outcome: {query: {source: string}; status: string}) => [outcome.query.source, outcome.status]), [['hilton', 'success'], ['marriott', 'success']]);
});
test('browser setup configures an IHG and a Marriott route to the installed connector through the CLI', async () => {
    for (const [source, profile] of [['ihg', 'second'], ['marriott', 'second']] as const) {
        const result = await cli(['browser', 'setup', '--source', source, '--profile', profile, '--transport-source', 'hilton', '--transport-profile', 'transport']);
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /existing|already installed/);
        assert.ok(fs.readdirSync(path.join(profilesRoot, source, profile)).some(name => /route/.test(name)), source);
    }
    const hilton = await cli(['browser', 'setup', '--source', 'hilton', '--profile', 'transport']);
    assert.equal(hilton.code, 0, hilton.stderr); assert.match(hilton.stdout, /Hotels connector 1\.0\.0 is installed/);
});
