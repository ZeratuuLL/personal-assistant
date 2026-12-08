// N10a end to end: the real CLI process, the real composed 1.0 worker runtime (R-compose
// fixture) and synthetic Chrome pages. Points or a search per provider, each signing in itself. The CLI
// runs with a temporary HOME (state root, sealed-worker manifest); nothing real is touched.
import {isolatedHome} from '../../browser-extension/test/fixtures/legacy-install/isolated-home.js';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, {after, before} from 'node:test';
import {ConnectorRuntime} from '../../browser-extension/src/hotel/connector/runtime/composition.js';
import {transportConfigurationFile} from '../../browser-extension/src/hotel/connector/runtime/configuration.js';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {buildMarriottDirectResultsUrl} from '../../browser-extension/src/hotel/providers/marriott/query.js';
import {bundledPrimitiveInjections} from '../../browser-extension/test/fixtures/hotel-primitives.js';
import {chromeMock, connectionRoot} from '../../browser-extension/test/fixtures/hotel-connector-runtime.js';
import {hotelBridgeState} from '../../hotel-state/src/bridge.js';
import {connectorSidecarName} from '../src/connector/client-discovery.js';
import {Sessions} from '../src/session.js';
import {configure as configureHilton} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {consumer, member as marriottMember, userDetails} from './fixtures/marriott-connector.js';
import {expandable, paginate, pointsForm, query, resultsPage, roomsPage, type Hotel, type Page, type RoomCard} from './fixtures/marriott-connector.js';
import {observedRoomRows} from './marriott-room-rows.fixture.js';

const build = 'c'.repeat(64), cliPath = path.resolve('packages/hotel-harness/src/cli.ts');
const profilesRoot = path.join(isolatedHome, 'Library', 'Application Support', 'Personal Assistant', 'browser-profiles');

// ---- synthetic provider sites inside the mocked Chrome -----------------------------------------
const jw: Hotel = {name: 'JW Marriott Miami', code: 'MIAJW', amount: 401, miles: 1.5};
// The fixture's stay (Nov 23 to Nov 26, 3 nights, as its pages show it) in the first year whose Nov 23
// is still ahead: the CLI refuses a check-in before today, so a fixed year goes stale. The results
// page is served at the direct results address of this stay, which is the one the search opens.
const today = new Date().toISOString().slice(0, 10), year = Number(today.slice(0, 4)) + (today.slice(5) < '11-23' ? 0 : 1);
const stay = {...query, checkIn: `${year}-11-23`, checkOut: `${year}-11-26`};
const directHref = buildMarriottDirectResultsUrl(stay)!;
const roomsHref = `https://www.marriott.com/reservation/rateListMenu.mi?propertyCode=MIAJW&fromDate=11/23/${year}&toDate=11/26/${year}&roomCount=1&numAdultsPerRoom=2`;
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
    fs.writeFileSync(manifest, JSON.stringify({hotelCredentialChannel: 1, accessorProtocol: {minimum: 4, maximum: 4}}), {mode: 0o600});

    const root = await connectionRoot(build, randomHex(32));
    // One neutral connection for profile `personal`, used by all three providers.
    const sessions = new Sessions(profilesRoot); sessions.ensure('hotels', 'personal');
    const bridge = sessions.bridgeRoot('personal');
    fs.mkdirSync(path.join(bridge, 'extension'), {recursive: true, mode: 0o700});
    for (const name of ['connection.json', connectorSidecarName]) { fs.copyFileSync(path.join(root.root, name), path.join(bridge, name)); fs.chmodSync(path.join(bridge, name), 0o600); }
    hotelBridgeState.writeHotelBridgeSettings(profilesRoot, 'personal');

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

test('hilton: points runs end to end through the CLI and the composed worker', async () => {
    const result = await cli(['points', '--source', 'hilton', '--profile', 'personal', '--json']);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).sections[0].parts[0].result, {program: 'Hilton Honors', balance: '1,000 points'});
});
test('ihg: points runs end to end through the CLI and the composed worker', async () => {
    const result = await cli(['points', '--source', 'ihg', '--profile', 'personal', '--json']);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).sections[0].parts[0].result.balance, '1,000 points');
});
test('marriott: a search runs end to end through the CLI and the composed worker', async () => {
    const result = await cli(['search', '--source', 'marriott', '--profile', 'personal', '--destination', 'Miami, FL, USA', '--check-in', stay.checkIn, '--check-out', stay.checkOut, '--adults', '2', '--payments', 'cash', '--json']);
    assert.equal(result.code, 0, result.stderr);
    const found = JSON.parse(result.stdout);
    assert.equal(found.sections[0].parts[0].result.hotels[0].name, jw.name);
});

test('one browser setup serves every provider profile of the same name through the CLI, without routes', async () => {
    const settings = path.join(profilesRoot, 'hotels', 'personal', '.hotel-browser-bridge', 'hotel.json');
    fs.rmSync(settings);
    const setup = await cli(['browser', 'setup', '--profile', 'personal']);
    assert.equal(setup.code, 0, setup.stderr);
    assert.match(setup.stdout, /Hotels connector 1\.0\.0 is installed for profile personal; Hilton, IHG and Marriott profile personal use it/);
    assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), {version: 2, source: 'hotels', profile: 'personal'});
    for (const args of [['--source', 'ihg', '--profile', 'personal'], ['--profile', 'personal', '--transport-source', 'hilton', '--transport-profile', 'personal'], ['--profile', 'personal', '--browser-directory', 'browser']]) {
        const refused = await cli(['browser', 'setup', ...args]);
        assert.notEqual(refused.code, 0, args.join(' '));
        assert.match(refused.stderr, /INVALID_INPUT/);
    }
    for (const source of ['hilton', 'ihg', 'marriott'])
        assert.deepEqual(fs.readdirSync(path.join(profilesRoot, source, 'personal')).filter(name => /route|bridge/.test(name)), [], source);
    const points = await cli(['points', '--source', 'ihg', '--profile', 'personal']);
    assert.equal(points.code, 0, points.stderr);
});
