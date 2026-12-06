// A1 (human-login window), LW-4, T21–T24: the layer command path (`runLayer`) with each provider's
// production reader, account driver and method list, the real LocalHotelOperation and recovery
// policy, a connector double over the provider page models, and a controlled clock. The command
// deadline (the operation's 30 minutes of working time) is in effect throughout. No real wait,
// browser, password, account or provider is involved; every case takes a few real seconds at most.
//
// The connector's own side of the window (its 500 ms polling through page changes, the 40-minute
// operation) is shown with the real extension code in
// packages/browser-extension/test/hotel-connector-login-window.test.ts.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {randomHex} from '../../browser-extension/src/hotel/connector/transport/wire.js';
import {bounds} from '../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError} from '../src/connector/client.js';
import {humanLoginWindowMs} from '../src/connector/operation.js';
import type {CredentialRecovery} from '../src/connector/recovery.js';
import {HotelError} from '../src/errors.js';
import {runLayer, type Section} from '../src/layers/dispatch.js';
import type {LayerContext, LayerReader} from '../src/layers/reader.js';
import {layerJSON, renderLayer} from '../src/layers/render.js';
import {hotelProvider} from '../src/providers/index.js';
import type {ConnectorSeams} from '../src/providers/connector-run.js';
import type {HotelSource} from '../src/sources.js';
import {localFixture, TrackedSessions} from './fixtures/connector-operation.js';
import {FixtureOperation, type Scenario} from './fixtures/hilton-connector.js';
import {IhgFixtureOperation} from './fixtures/ihg-connector.js';
import {consumer, fastTiming, marriottEngineFixture, member as marriottMember, signedIn, userDetails, type Router} from './fixtures/marriott-connector.js';

const S = 'Human login is still needed. This attempt timed out after 10 minutes. Make sure the person is available to sign in before calling this tool again.';
const minute = 60000, second = 1000;
const providers = ['ihg', 'hilton', 'marriott'] as const;
type Provider = typeof providers[number];
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
async function settle(turns = 20) { for (let i = 0; i < turns; i++) await turn(); }

/** One simulated clock for a test: `Date.now` and every `setTimeout` run on simulated time. Outside
 * the human step it runs ahead of real time (the providers' own pacing waits pass quickly, while a
 * page step still has ample real time for its work); `skip` moves it on at once. While the person
 * has the tab, `hold` stops it so that only the test moves it, to the second. */
function simulatedClock(t: TestContext) {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: Date.now()});
    // Four times real time: a 20 s page step still has 5 s of real time on a busy machine.
    const speed = 4;
    let held = 0, stopped = false, last = performance.now(), owed = 0;
    const loop = () => {
        if (stopped) return;
        const now = performance.now();
        owed += (now - last) * speed; last = now;
        if (held) owed = 0;
        const whole = Math.floor(owed);
        if (whole >= 1) { owed -= whole; t.mock.timers.tick(whole); }
        setImmediate(loop);
    };
    setImmediate(loop);
    t.after(() => { stopped = true; });
    return {
        skip(ms: number) { t.mock.timers.tick(ms); },
        hold() {
            held++;
            return {advance(ms: number) { t.mock.timers.tick(ms); }, release() { held--; last = performance.now(); }};
        },
    };
}
type Clock = ReturnType<typeof simulatedClock>;

interface Call {operation: number; method: string; at: number}
/** What the person and the connector do once the tab is handed over. Runs synchronously up to its
 * first await, before the operation arms its own timer. */
type Human = (wait: {provider: Provider; promptedAt: number; durationMs: number; timeoutMs?: number; signIn(): Promise<void>}) => Promise<'completed' | 'closed'>;

/** A provider's page model behind a recording connect seam. Saved credentials are not enrolled,
 * so a signed-out profile reaches the human step. */
async function kit(t: TestContext, provider: Provider, clock: Clock, options: {beforePrompt?: number} = {}) {
    let dispatch: (method: any, params: any, callOptions: any) => Promise<unknown>, signIn: () => Promise<void>, begin = () => {};
    let f: Pick<Awaited<ReturnType<typeof localFixture>>, 'sessions' | 'profile'>;
    if (provider === 'hilton') {
        const scenario: Scenario = {signedIn: false}, pages = new FixtureOperation(scenario);
        f = await localFixture(t, 'hilton'); t.after(() => pages.close());
        // The page model's own fixed end is no part of the harness: keep it ahead of the simulated clock.
        dispatch = (method, params, callOptions) => { pages.deadline = Date.now() + 10 * minute; return pages.call(method, params, callOptions); };
        signIn = async () => {
            scenario.signedIn = true;
            const tab = [...(pages as any).tabs.keys()].at(-1);
            await pages.call('tab.navigate', {tab: {kind: 'tab', id: tab}, route: 'hilton.home', href: 'https://www.hilton.com/en/hilton-honors/guest/my-account/', actionId: randomHex()});
        };
    } else if (provider === 'ihg') {
        const pages = new IhgFixtureOperation({account: 'signed-out'});
        f = await localFixture(t, 'ihg'); t.after(() => pages.close());
        dispatch = (method, params, callOptions) => pages.call(method, params, callOptions);
        begin = () => pages.beginOperation();
        signIn = async () => pages.signInNow();
    } else {
        const router: Router = href => new URL(href).pathname === '/sign-in.mi' ? {html: '<main><form action="/sign-in.mi" method="post"><input type="text"><input type="password"><button type="submit">Sign In</button></form></main>'} :
            new URL(href).pathname === '/loyalty/myAccount/default.mi' ? {html: '<main></main>',
                // The account landing (the page `points` reads) is no registered route in this page model:
                // its document and its two balance reads are answered below, as the any-page channel would.
                setup: page => { page.document = {kind: 'document', id: randomHex()}; landing.add(page.document.id); }} : {html: '<main></main>'};
        const landing = new Set<string>();
        const m = await marriottEngineFixture(t, router);
        f = m;
        m.site.session = () => ({status: 401, body: {}}); m.site.identity = () => ({status: 401, body: {}});
        dispatch = async (method, params) => {
            // As for Hilton: the page fixtures' own fixed ends stay ahead of the simulated clock, and
            // the pages (whose scripts check request expiry) read the same simulated clock.
            for (const page of (m.site as any).pages) { page.fixture.context.deadline = Date.now() + minute; page.win.Date.now = () => Date.now(); }
            if (method === 'dom.read' && landing.has(params.document?.id)) {
                const text = String(params.selector) === 'title' ? 'Marriott Bonvoy' : String(params.selector).includes('points-balance-value') ? '1,000' : 'Points Balance 1,000';
                return {total: 1, rows: [{text}]};
            }
            return m.site.dispatch(method, params);
        };
        signIn = async () => { m.site.session = () => ({status: 200, body: signedIn(consumer)}); m.site.identity = () => ({status: 200, body: userDetails(marriottMember)}); };
    }
    const calls: Call[] = [], notices: string[] = [], opened: {durationMs: number; at: number}[] = [], prompts: number[] = [];
    /** `cancelled`: of the authentication operation only (the shared search operation is always
     * cancelled when the command escalates to authentication). */
    const ended = {cancelled: [] as number[], finished: [] as number[], disconnected: 0, invoked: 0};
    let human: Human = async () => 'completed', operations = 0;
    const connect = async (connectOptions: {hello: {clientId: string}}) => {
        const reference = {owner: {clientId: connectOptions.hello.clientId, operationId: randomHex(), epoch: randomHex()}, resumeProof: 'f'.repeat(64), deadline: 0};
        const mine = new Set<string>();
        let operation = 0;
        return {
            async open(params: {durationMs?: number}) {
                operation = ++operations; begin();
                opened.push({durationMs: params.durationMs!, at: Date.now()});
                // As the connector does: the operation lasts exactly as long as it was asked to.
                reference.deadline = Date.now() + params.durationMs!;
                // The command's earlier work: simulated time passes in the authentication operation
                // before the tab is handed to the person.
                if (operation === 2 && options.beforePrompt) clock.skip(options.beforePrompt);
                return reference;
            },
            async call(command: {deadline: number}, method: string, params: any, callOptions: any) {
                calls.push({operation, method, at: Date.now()});
                // The connector's own operation end: nothing runs after it.
                if (Date.now() >= reference.deadline || Date.now() >= command.deadline) throw new ConnectorError('timeout');
                if (params?.tab && !mine.has(params.tab.id)) throw new ConnectorError('ownership-mismatch');
                if (method === 'human.wait') {
                    prompts.push(Date.now());
                    const outcome = await human({provider, promptedAt: Date.now(), durationMs: params.durationMs, timeoutMs: callOptions?.timeoutMs, signIn});
                    if (outcome === 'closed') return {ended: 'closed'};
                }
                let result: any;
                try { result = await dispatch(method, params, callOptions); }
                catch (error) { throw error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && !(error instanceof ConnectorError) ? new ConnectorError(error.code as never) : error; }
                if ((method === 'tab.create' || method === 'tab.adopt') && result?.tab?.id) mine.add(result.tab.id);
                return result;
            },
            async cancel() { if (operation === 2) ended.cancelled.push(operation); return {cancelled: true, effects: 'none', cleanup: 'complete'}; },
            async finish() { ended.finished.push(operation); return {closed: true, cleanup: 'complete'}; },
            async close() { ended.disconnected++; },
        } as any;
    };
    const credentials = async (): Promise<CredentialRecovery> => ({invoke: async () => { ended.invoked++; return 'not-enrolled'; }, receipts: {consume: async () => 'submitted'} as never});
    const connector: ConnectorSeams = {assertWorker: () => undefined, sessions: f.sessions, connect, credentials, ...provider === 'marriott' ? {marriottTiming: fastTiming} : {}};
    const real = hotelProvider(provider as HotelSource).layers;
    const context = (given: LayerContext): LayerContext => ({...given, connector, onHumanLogin: message => notices.push(message)});
    /** The production reader, given this kit's connector seams. */
    const reader = {points: (input: any, given: LayerContext) => real.points(input, context(given))} as unknown as LayerReader;
    return {provider, profile: f.profile, f, reader, calls, notices, opened, prompts, ended, setHuman(next: Human) { human = next; }, operations: () => operations};
}
type Kit = Awaited<ReturnType<typeof kit>>;

/** `hotel points` for the given providers in one command, as the CLI runs it. */
async function points(kits: Kit[], signal?: AbortSignal): Promise<Section[]> {
    const by = new Map(kits.map(k => [k.provider, k] as const));
    return runLayer({command: 'points', targets: kits.map(k => ({source: k.provider as HotelSource, profile: k.profile})), queries: []} as never,
        {sessions: kits[0]!.f.sessions, readers: source => by.get(source as Provider)!.reader, context: signal ? {signal} : undefined});
}
const outcome = (section: Section) => section.failure?.code ?? (section.parts.length ? 'read' : 'empty');
/** No other login limit is named anywhere in the output. */
const otherLimit = /\b(?:5|15|20|five|fifteen|twenty)[ -]minutes?\b/i;
const count = (text: string, part: string) => text.split(part).length - 1;

/** T24: after the window ended, nothing further happened for this provider and profile. */
async function assertNothingFurther(k: Kit, endedAt: number) {
    await settle();
    assert.deepEqual(k.calls.filter(call => call.at >= endedAt && call.method !== 'human.wait'), [], 'no provider request after the window ended');
    assert.equal(k.calls.filter(call => call.method === 'human.wait').length, 1, 'no second prompt');
    assert.equal(k.notices.length, 1, 'the person was asked once');
    assert.equal(k.ended.invoked, 1, 'nothing was submitted after the one saved-credential lookup (not enrolled) that preceded the prompt');
    assert.equal(k.operations(), 2, 'no further operation was opened');
    // As at base when a human step ends without a login: the authentication operation is cancelled
    // (the connector closes the tabs it owns) and its listener is closed.
    assert.deepEqual(k.ended.cancelled, [2]);
    assert.equal(k.ended.disconnected, 2);
    // The profile lock is free.
    if (k.f.sessions instanceof TrackedSessions) assert.deepEqual(k.f.sessions.held, []);
    assert.equal(await k.f.sessions.locked(k.provider, k.profile, async () => 'free'), 'free');
}

test('the harness window is ten minutes, inside the connector\'s unchanged maxima', () => {
    assert.equal(humanLoginWindowMs, 10 * minute);
    assert.ok(humanLoginWindowMs <= bounds.humanWaitMs);
    assert.ok(bounds.operationDefaultMs + humanLoginWindowMs <= bounds.operationMaxMs);
});

for (const provider of providers) {
    // T21 a and d1: the prompt comes 3 or 25 simulated minutes into the authentication operation; the
    // sign-in completes 9 min 59 s later. d1 passes the operation's former end (minute 30).
    for (const [name, beforePrompt] of [['a', 3 * minute], ['d1', 25 * minute]] as const)
        test(`${provider} T21${name}: a sign-in 9 min 59 s after a prompt at minute ${beforePrompt / minute} is accepted and the command continues`, async t => {
            const clock = simulatedClock(t), k = await kit(t, provider, clock, {beforePrompt});
            let waited = 0;
            k.setHuman(async wait => {
                assert.deepEqual([wait.durationMs, wait.timeoutMs], [humanLoginWindowMs, humanLoginWindowMs], 'the connector is asked for the whole window');
                // The person signs in; the connector reports the settled tab 9 min 59 s after the prompt.
                await wait.signIn();
                const held = clock.hold();
                held.advance(wait.promptedAt + humanLoginWindowMs - second - Date.now());
                await settle();
                waited = Date.now() - wait.promptedAt;
                assert.deepEqual(k.ended.cancelled, [], 'no surrounding limit ended the step');
                held.release();
                return 'completed';
            });
            const [section] = await points([k]);
            assert.equal(outcome(section!), 'read', JSON.stringify(section!.failure));
            assert.match((section!.parts[0]!.result as {balance: string}).balance, /^1,000 points$/);
            assert.ok(waited >= humanLoginWindowMs - second && waited < humanLoginWindowMs, String(waited));
            assert.ok(k.prompts[0]! - k.opened[1]!.at >= beforePrompt, 'the prompt came after the earlier work');
            if (name === 'd1') assert.ok(Date.now() - k.opened[1]!.at > bounds.operationDefaultMs, 'the command ran on past minute 30 of the operation');
            // The command continued as after any successful sign-in: the read, then an ordinary close.
            assert.deepEqual(k.ended.finished, [2]); assert.deepEqual(k.ended.cancelled, []);
            assert.equal(k.notices.length, 1);
            assert.doesNotMatch(renderLayer('points', [section!]), /TIMEOUT/);
            // The authentication operation was opened for the remaining working time plus one window.
            assert.ok(k.opened[1]!.durationMs > humanLoginWindowMs && k.opened[1]!.durationMs <= bounds.operationDefaultMs + humanLoginWindowMs);
            assert.ok(k.opened[0]!.durationMs <= bounds.operationDefaultMs, 'the shared search operation has no human room');
        });

    // T21 b and d2, T22, T24: the sign-in never completes. The operation's own timer ends the step.
    for (const [name, beforePrompt] of [['b', 3 * minute], ['d2', 25 * minute]] as const)
        test(`${provider} T21${name}/T22/T24: with no sign-in after a prompt at minute ${beforePrompt / minute}, LOGIN_TIMEOUT comes at ten minutes, not before 9 min 59 s, and nothing further runs`, async t => {
            const clock = simulatedClock(t), k = await kit(t, provider, clock, {beforePrompt});
            let early: number[] = [], endedAt = 0;
            k.setHuman(async wait => {
                const held = clock.hold();
                await settle(2);
                held.advance(humanLoginWindowMs - second);
                await settle();
                early = [...k.ended.cancelled];
                held.advance(second);
                endedAt = Date.now();
                held.release();
                assert.ok(endedAt - wait.promptedAt >= humanLoginWindowMs && endedAt - wait.promptedAt < humanLoginWindowMs + second);
                return new Promise(() => {}); // the connector never answers: the person is still on the page
            });
            const sections = await points([k]);
            assert.deepEqual(early, [], 'still waiting 9 min 59 s after the prompt');
            assert.deepEqual(sections[0]!.failure && {code: sections[0]!.failure.code, message: sections[0]!.failure.message}, {code: 'LOGIN_TIMEOUT', message: S});
            assert.equal(sections[0]!.parts.length, 0);
            // T22: the provider's section and its --json failure carry the code and S exactly once.
            const text = renderLayer('points', sections), json = JSON.stringify(layerJSON('points', sections));
            assert.equal(count(text, 'LOGIN_TIMEOUT: ' + S), 1); assert.equal(count(text, S), 1); assert.equal(count(json, S), 1);
            assert.doesNotMatch(text, otherLimit); assert.doesNotMatch(json, otherLimit); assert.doesNotMatch(k.notices.join('\n'), otherLimit);
            assert.doesNotMatch(text, /HOTEL_SEARCH_TIMEOUT|HOTEL_PAGE_TIMEOUT/);
            if (name === 'd2') assert.ok(endedAt - k.opened[1]!.at > bounds.operationDefaultMs, 'the window outlived minute 30 of the operation');
            await assertNothingFurther(k, endedAt);
        });

    // T21 c: the connector waits through page changes (extension test) and answers `timeout` when the
    // window it was given ends; the harness reports that as LOGIN_TIMEOUT as well.
    test(`${provider} T21c: the connector's own end of the window, after its page changes, is LOGIN_TIMEOUT at ten minutes after the first prompt`, async t => {
        const clock = simulatedClock(t), k = await kit(t, provider, clock, {beforePrompt: 3 * minute});
        let endedAt = 0;
        k.setHuman(async wait => {
            // Verification challenge, form error corrected, the prompt shown again: the tab is still not signed in.
            const held = clock.hold();
            for (const pause of [2 * minute, 3 * minute, 4 * minute, minute - second]) { held.advance(pause); await settle(2); }
            const early = [...k.ended.cancelled];
            // The connector's reply arrives as its window ends.
            held.advance(second - 1);
            endedAt = Date.now();
            held.release();
            assert.deepEqual(early, [], 'still waiting 9 min 59 s after the prompt');
            assert.ok(endedAt - wait.promptedAt >= humanLoginWindowMs - 1);
            throw new ConnectorError('timeout');
        });
        const [section] = await points([k]);
        assert.deepEqual([section!.failure?.code, section!.failure?.message], ['LOGIN_TIMEOUT', S]);
        await assertNothingFurther(k, endedAt);
    });

    // T23: other endings inside the window keep the outcome they have at base.
    const endings: [string, string, (k: Kit, clock: Clock, controller: AbortController) => Human][] = [
        ['a: the person closes the tab', 'LOGIN_CANCELLED', (_k, clock) => async () => { clock.skip(4 * minute); return 'closed'; }],
        ['a: the command is interrupted', 'LOGIN_CANCELLED', (_k, clock, controller) => async () => { clock.skip(4 * minute); await settle(2); controller.abort(); return new Promise(() => {}); }],
        ['b: the provider refuses access', 'ACCESS_DENIED', (_k, clock) => async () => { clock.skip(4 * minute); throw new ConnectorError('access-denied'); }],
        ['c: the network fails', 'NETWORK_ERROR', (_k, clock) => async () => { clock.skip(4 * minute); throw new ConnectorError('network-error'); }],
    ];
    for (const [name, code, ending] of endings)
        test(`${provider} T23${name}: ${code}, never LOGIN_TIMEOUT`, async t => {
            const clock = simulatedClock(t), k = await kit(t, provider, clock, {beforePrompt: 3 * minute}), controller = new AbortController();
            k.setHuman(ending(k, clock, controller));
            const sections = await points([k], controller.signal);
            assert.equal(sections[0]!.failure?.code, code);
            const text = renderLayer('points', sections) + JSON.stringify(layerJSON('points', sections));
            assert.doesNotMatch(text, /LOGIN_TIMEOUT/); assert.equal(count(text, S), 0);
            assert.equal(k.calls.filter(call => call.method === 'human.wait').length, 1);
        });

    // T23 b: a completed human step whose fresh proof is still signed out ends at once with the
    // provider's own code, as at base; it is not waited on and is no timeout.
    test(`${provider} T23: a human step that ends without a signed-in session keeps its base code`, async t => {
        const clock = simulatedClock(t), k = await kit(t, provider, clock, {beforePrompt: 3 * minute});
        k.setHuman(async () => { clock.skip(4 * minute); return 'completed'; });
        const sections = await points([k]);
        // (Hilton's fresh proof keeps reading its login page until the page limit.)
        assert.ok(['SIGNED_OUT', 'SESSION_UNKNOWN', 'VERIFICATION_REQUIRED', 'HOTEL_PAGE_TIMEOUT'].includes(sections[0]!.failure?.code ?? ''), sections[0]!.failure?.code);
        assert.doesNotMatch(renderLayer('points', sections), /LOGIN_TIMEOUT/);
    });
}

test('T22: in one command two providers time out, each once in its own section, while the third provider\'s result stands', async t => {
    const clock = simulatedClock(t);
    const kits = [await kit(t, 'ihg', clock), await kit(t, 'hilton', clock), await kit(t, 'marriott', clock)];
    // Each provider has its own window from its own prompt. Marriott's person signs in at
    // once; once the IHG and Hilton prompts are both open, ten minutes pass with no sign-in on either.
    let waiting = 0;
    for (const k of kits) k.setHuman(async wait => {
        if (wait.provider === 'marriott') { await wait.signIn(); return 'completed'; }
        if (++waiting === 2) setImmediate(() => clock.skip(humanLoginWindowMs));
        return new Promise(() => {});
    });
    const sections = await points(kits);
    assert.deepEqual(sections.map(section => [section.source, outcome(section)]), [['ihg', 'LOGIN_TIMEOUT'], ['hilton', 'LOGIN_TIMEOUT'], ['marriott', 'read']]);
    const text = renderLayer('points', sections), json = layerJSON('points', sections);
    assert.equal(count(text, 'LOGIN_TIMEOUT: ' + S), 2); assert.equal(count(text, S), 2); assert.equal(count(JSON.stringify(json), S), 2);
    for (const provider of ['IHG', 'Hilton']) assert.match(text, new RegExp(`## ${provider}[^\\n]*\\nLOGIN_TIMEOUT: ${S.replace(/\./g, '\\.')}`));
    assert.match(text, /Marriott Bonvoy balance: 1,000 points/);
    assert.doesNotMatch(text, otherLimit);
    // The CLI's existing exit rule: 1 only when no section has a result.
    assert.equal(sections.every(section => !section.parts.length), false);
    for (const k of kits.slice(0, 2)) { assert.deepEqual(k.ended.cancelled, [2]); assert.equal(k.notices.length, 1); }
    assert.equal(kits[2]!.ended.cancelled.includes(2), false);
});

test('a later stay of the same provider in the same command starts no second login attempt after a timeout', async t => {
    const clock = simulatedClock(t), k = await kit(t, 'ihg', clock);
    k.setHuman(async () => { clock.skip(humanLoginWindowMs); throw new ConnectorError('timeout'); });
    const context = {invocation: new (await import('../src/connector/recovery.js')).InvocationAuth()} as LayerContext;
    const first = await k.reader.points({profile: k.profile}, context).then(() => assert.fail(), (error: unknown) => error as HotelError);
    const second_ = await k.reader.points({profile: k.profile}, context).then(() => assert.fail(), (error: unknown) => error as HotelError);
    assert.deepEqual([first.code, second_.code, first.message], ['LOGIN_TIMEOUT', 'LOGIN_TIMEOUT', S]);
    assert.equal(k.operations(), 2, 'the latched outcome opens no operation'); assert.equal(k.prompts.length, 1);
});

// B14: the command's exit status and printed outcome, through the real CLI entry (src/cli.ts sets the
// status itself). fixtures/login-window-cli.ts runs that entry in a child process against the composed
// worker runtime and a synthetic signed-out Hilton, on a simulated clock. The child's HOME is a folder of
// its own under the application's `.test-scratch` folder: outside every checkout (the product refuses
// connection state inside one) and not a system temporary directory. Its TMPDIR is inside that folder
// too, so the fixtures the child reuses create nothing in the system one. The folder is removed afterwards.
test('B14 hilton points through the CLI entry: a sign-in that never completes ends at 600 s with LOGIN_TIMEOUT and the sentence once, and exits non-zero', async t => {
    const scratch = path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', '.test-scratch');
    const created = path.join(scratch, `login-window-cli-${randomUUID()}`);
    fs.mkdirSync(path.join(created, 'tmp'), {recursive: true, mode: 0o700});
    const real = fs.realpathSync(created);
    // Only this test's own folder is removed; the shared scratch folder goes only when it is left empty.
    t.after(() => { fs.rmSync(real, {recursive: true, force: true}); try { fs.rmdirSync(scratch); } catch { /* in use by another run */ } });
    // The profile lock helper runs through uv: point it at the installed Pythons, as the isolated-HOME fixture does.
    let python = process.env.UV_PYTHON_INSTALL_DIR;
    if (!python) { try { python = execFileSync('uv', ['python', 'dir'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: {...process.env, HOME: os.userInfo().homedir}}).trim(); } catch { /* uv's defaults */ } }
    const env = {...process.env, HOME: real, PA_LOGIN_WINDOW_CLI_HOME: real, TMPDIR: path.join(real, 'tmp'), ...python ? {UV_PYTHON_INSTALL_DIR: python, UV_PYTHON_DOWNLOADS: 'never'} : {}};
    const result = await new Promise<{code: number | null; stdout: string; stderr: string}>(resolve => {
        const child = spawn(process.execPath, ['--import', 'tsx', path.resolve(import.meta.dirname, 'fixtures/login-window-cli.ts')], {cwd: path.resolve(import.meta.dirname, '../../..'), env});
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('close', code => resolve({code, stdout, stderr}));
    });
    const line = result.stderr.split('\n').find(value => value.startsWith('login-window-cli {'));
    assert.ok(line, `no report (exit ${result.code}): ${result.stderr.split('\n').filter(value => !value.startsWith('hotel-connector-')).slice(-8).join(' | ')} || ${result.stdout.slice(0, 600)}`);
    t.diagnostic(`exit ${result.code}; ${line}`);
    const report = JSON.parse(line.slice('login-window-cli '.length)) as {promptedAfterMs: number; prompts: number; pendingAt599s: boolean; endedAfterMs: number};
    // The exit status the CLI itself set: non-zero (its rule: 1 when no section has a result).
    assert.equal(result.code, 1);
    // The provider's section carries the code and the exact sentence, once in everything printed.
    assert.match(result.stdout, /^## Hilton \(profile personal\)$/m);
    assert.equal(count(result.stdout, 'LOGIN_TIMEOUT: ' + S), 1);
    assert.equal(count(result.stdout + result.stderr, S), 1); assert.equal(count(result.stdout + result.stderr, 'LOGIN_TIMEOUT'), 1);
    assert.doesNotMatch(result.stdout + result.stderr, otherLimit);
    assert.doesNotMatch(result.stdout + result.stderr, /HOTEL_SEARCH_TIMEOUT|HOTEL_PAGE_TIMEOUT|HOTEL_CLEANUP_FAILED/);
    // One prompt; still waiting 599 s after it; ended at 600 s (the output follows the command's cleanup).
    assert.equal(report.prompts, 1);
    assert.equal(report.pendingAt599s, true);
    assert.ok(report.endedAfterMs >= humanLoginWindowMs && report.endedAfterMs < humanLoginWindowMs + 15 * second, String(report.endedAfterMs));
});
