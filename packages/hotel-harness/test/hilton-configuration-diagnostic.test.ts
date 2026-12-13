// The private Hilton configuration evidence: the existing configuration read's closed classes are
// kept on the account trace and, when a failed run's latest read is the compatibility case, written
// to one private file in the debug directory, with or without --debug. The public failure, the proof
// and the recovery decisions are unchanged. Synthetic page model only; files go under `.dev`.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {debugEnabled} from '../src/connector/debug-log.js';
import {HotelError} from '../src/errors.js';
import {HiltonAccountTrace, hiltonConfigurationSample, hiltonDocumentClasses, type HiltonConfigurationSample} from '../src/providers/hilton/account-errors.js';
import {hiltonConfigurationIncompatible, hiltonDiagnosticSeams, writeHiltonConfigurationDiagnostic} from '../src/providers/hilton/configuration-diagnostic.js';
import {hiltonLayers} from '../src/providers/hilton/layers.js';
import {hiltonEntry, hiltonQuery} from './fixtures/account-diagnostics.js';

function folder(t: TestContext): string {
    // An ordinary new working folder under the checkout's ignored `.dev`; it must not exist yet.
    fs.mkdirSync(path.join(process.cwd(), '.dev'), {recursive: true});
    const directory = path.join(process.cwd(), '.dev', `hilton-config-diagnostic-${randomBytes(8).toString('hex')}`);
    fs.mkdirSync(directory, {mode: 0o700});
    const original = hiltonDiagnosticSeams.directory;
    t.after(() => { hiltonDiagnosticSeams.directory = original; fs.rmSync(directory, {recursive: true, force: true}); });
    return directory;
}
const written = (directory: string) => fs.readdirSync(directory).filter(name => /^hilton-.*-configuration\.json$/.test(name));
/** The account page's own-data configuration as a later Hilton app could publish it. */
const incompatible = "window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer/v2',APP_VER:'dx-res-ui:1.2.3'}";

/** One ordinary points request whose account page carries `env` when its configuration is read. */
async function points(t: TestContext, env?: string) {
    let pages: any;
    const h = await hiltonEntry(t, {native: true}, (method, params) => {
        if (env && method === 'sdk.read' && params?.operation === 'hilton.configuration') pages.all.at(-1).win.eval(env);
    });
    pages = h.pages;
    const error = await hiltonLayers.points({profile: hiltonQuery.profile}, {connector: h.connector}).then(() => undefined, (caught: unknown) => caught);
    return {h, error: error as HotelError | undefined, calls: h.pages.calls.map(call => call.method + (call.params?.operation ? ':' + call.params.operation : call.params?.endpoint ? ':' + call.params.endpoint : ''))};
}

test('an ordinary failure without --debug writes one private file with the validated sample only', async t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    assert.equal(debugEnabled(), false);
    const {error} = await points(t, incompatible);
    assert.ok(error instanceof HotelError);
    assert.equal(error.code, 'SITE_CHANGED');
    assert.match(error.step!, /^hilton-account-initial-native-read-stage-native-config-unsupported(?:-document-[a-z]+)?(?:-polls-1)?$/);
    // Public failure: the existing code, wording and closed step; no configuration value in either.
    assert.equal(error.message, new HotelError('SITE_CHANGED').message);
    assert.doesNotMatch(`${error.message} ${error.step}`, /graphql|v2|dx-res-ui|1\.2\.3|endpoint|version/);
    const files = written(directory);
    assert.equal(files.length, 1);
    const file = path.join(directory, files[0]!);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    const {sample, ...rest} = record, {document, sdkStage, session, supplement, ...others} = sample;
    assert.deepEqual(rest, {kind: 'hilton-configuration', code: 'SITE_CHANGED', step: error.step});
    assert.ok((hiltonDocumentClasses as readonly string[]).includes(document));
    // The decision of this read's compatibility case: the driver's own stage, the seven entry facts,
    // and the branch (here the search page's configuration, made unsupported by the same hook).
    assert.equal(sdkStage, 'sdk-missing');
    assert.deepEqual(session, {'sdk.present': 'false', 'page.refusal': 'false', 'reference-page.present': 'false', 'login-title.present': 'false',
        'page.signin-visible': 'false', 'page.password-visible': 'false', 'app-shell.present': 'false'});
    assert.deepEqual(supplement, {reason: 'search-config', searchKind: 'unsupported'});
    assert.deepEqual(others, {phase: 'initial-native-read', inspection: 1, present: 'true', ownData: 'true', kind: 'unsupported',
        profiles: {auth: 'false', guests: 'false', search: 'false', catalog: 'false', pricing: 'false'},
        endpoint: {type: 'string', class: 'different', origin: 'same-origin', userinfo: 'false', query: 'false', fragment: 'false', path: 'different', retainedPath: '/graphql/customer/v2'},
        version: {type: 'string', class: 'valid', value: 'dx-res-ui:1.2.3'}, complete: true});
});

test('a refused endpoint keeps only its classes in the private file', async t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    // The query and fragment refuse the path; the public projection refuses this APP_VER text.
    const {error} = await points(t, "window.__ENV={DX_GRAPHQL_CLIENT_URI:'https://www.hilton.com/graphql/v2?PRIVATE=1#PRIVATE',APP_VER:'bad token version'}");
    assert.equal(error?.code, 'SITE_CHANGED');
    const [file] = written(directory);
    const text = fs.readFileSync(path.join(directory, file!), 'utf8');
    assert.doesNotMatch(text, /PRIVATE|https?:|graphql|token/);
    const {sample} = JSON.parse(text);
    assert.deepEqual(sample.endpoint, {type: 'string', class: 'different', origin: 'same-origin', userinfo: 'false', query: 'true', fragment: 'true', path: 'different'});
    assert.deepEqual(sample.version, {type: 'string', class: 'invalid'});
});

test('a supported configuration writes nothing', async t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    await points(t);
    assert.deepEqual(written(directory), []);
});

test('an unwritable, symlinked or failing private directory changes no call, code, step or wording', async t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    const baseline = await points(t, incompatible);
    fs.rmSync(path.join(directory, written(directory)[0]!));
    const target = path.join(directory, 'target'), link = path.join(directory, 'link'), plain = path.join(directory, 'plain');
    fs.mkdirSync(target); fs.symlinkSync(target, link); fs.writeFileSync(plain, '');
    for (const seam of [() => link, () => plain, () => { throw new Error('PRIVATE'); }]) {
        hiltonDiagnosticSeams.directory = seam;
        const run = await points(t, incompatible);
        assert.equal(run.error?.code, baseline.error?.code);
        assert.equal(run.error?.step, baseline.error?.step);
        assert.equal(run.error?.message, baseline.error?.message);
        assert.deepEqual(run.calls, baseline.calls);
    }
    assert.deepEqual(fs.readdirSync(target), [], 'nothing is written through a symlinked directory');
    assert.deepEqual(written(directory), []);
});

/** A read result as the connector returns it. */
const configRead = (facts: Record<string, unknown>, cells: Record<string, unknown> = {}, complete = true) =>
    ({facts: Object.entries(facts).map(([id, value]) => ({id, value})), public: Object.entries(cells).map(([key, value]) => ({path: [key], value})), complete});
const traced = () => { const trace = new HiltonAccountTrace(); trace.beginProof(); trace.enter('native-read'); return trace; };
const unsupported = {'config.present': 'true', 'config.own-data': 'true', 'native-config.kind': 'unsupported', 'config.profile-pricing': 'false',
    'config.endpoint-type': 'string', 'config.endpoint': 'different', 'config.endpoint-origin': 'same-origin', 'config.endpoint-userinfo': 'false', 'config.endpoint-query': 'false',
    'config.endpoint-fragment': 'false', 'config.endpoint-path': 'different', 'config.version-type': 'string', 'config.version': 'valid'};

test('the sample keeps closed values only and revalidates the two retained strings', () => {
    assert.equal(hiltonConfigurationSample(configRead(unsupported), new HiltonAccountTrace()), undefined, 'no phase, no sample');
    const tampered = hiltonConfigurationSample(configRead({...unsupported, 'config.present': 'PRIVATE', 'native-config.kind': 'https://x', 'config.endpoint-type': 'string; PRIVATE', 'config.unregistered': 'true'},
        {endpointPath: 'https://www.hilton.com/PRIVATE', APP_VER: 'dx\u0000PRIVATE'}), traced())!;
    assert.equal(tampered.present, undefined); assert.equal(tampered.kind, undefined); assert.equal(tampered.endpoint.type, undefined);
    assert.equal(tampered.endpoint.retainedPath, undefined); assert.equal(tampered.version.value, undefined);
    assert.doesNotMatch(JSON.stringify(tampered), /PRIVATE|https|unregistered/);
    for (const endpointPath of ['/graphql/token', '/graphql/' + 'a'.repeat(40), '/Graphql', 'graphql/v2', '/graphql/v2?x', '/' + 'a'.repeat(65)])
        assert.equal(hiltonConfigurationSample(configRead(unsupported, {endpointPath}), traced())!.endpoint.retainedPath, undefined, endpointPath);
    // A path is retained only beside the different, same-origin, plain-path classes; a version only beside its class.
    for (const facts of [{'config.endpoint': 'valid'}, {'config.endpoint-origin': 'foreign'}, {'config.endpoint-userinfo': 'true'}, {'config.endpoint-query': 'true'},
        {'config.endpoint-fragment': 'true'}, {'config.endpoint-path': 'equal'}, {'config.endpoint-query': undefined}])
        assert.equal(hiltonConfigurationSample(configRead({...unsupported, ...facts}, {endpointPath: '/graphql/v2'}), traced())!.endpoint.retainedPath, undefined, JSON.stringify(facts));
    assert.equal(hiltonConfigurationSample(configRead({...unsupported, 'config.version': undefined}, {APP_VER: 'dx-res-ui:1'}), traced())!.version.value, undefined);
    const kept = hiltonConfigurationSample(configRead(unsupported, {endpointPath: '/graphql/v2', APP_VER: 'dx-res-ui:1'}), traced())!;
    assert.equal(kept.endpoint.retainedPath, '/graphql/v2'); assert.equal(kept.version.value, 'dx-res-ui:1');
    assert.equal(kept.phase, 'initial-native-read'); assert.equal(kept.inspection, 1);
});

test('the writer copies only declared fields and keeps only a closed-grammar step', t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    const trace = traced();
    const sample = hiltonConfigurationSample(configRead(unsupported, {endpointPath: '/graphql/v2'}), trace)! as HiltonConfigurationSample & {extra?: string};
    sample.extra = 'PRIVATE'; (sample.endpoint as any).raw = 'PRIVATE';
    trace.configuration = sample;
    const file = writeHiltonConfigurationDiagnostic(trace, new HotelError('SITE_CHANGED', 'hilton-account-initial-native-read-PRIVATE'));
    const text = fs.readFileSync(file!, 'utf8');
    assert.doesNotMatch(text, /PRIVATE|extra|raw|"step"/);
    assert.equal(JSON.parse(text).code, 'SITE_CHANGED');
    // Not the compatibility case, or no sample: nothing is written.
    trace.configuration = {...sample, kind: 'auth', profiles: {...sample.profiles, pricing: 'true'}};
    assert.equal(hiltonConfigurationIncompatible(trace.configuration), false);
    assert.equal(writeHiltonConfigurationDiagnostic(trace, new HotelError('SITE_CHANGED')), undefined);
    assert.equal(writeHiltonConfigurationDiagnostic(new HiltonAccountTrace(), new HotelError('SITE_CHANGED')), undefined);
    assert.equal(writeHiltonConfigurationDiagnostic(undefined, new HotelError('SITE_CHANGED')), undefined);
    assert.equal(written(directory).length, 1);
});

test('the writer revalidates corrupted declared fields right before writing', t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    const valid = {phase: 'reproof-native-read', inspection: 3, document: 'complete', present: 'true', ownData: 'true', kind: 'unsupported',
        profiles: {auth: 'false', pricing: 'false'},
        endpoint: {type: 'string', class: 'different', origin: 'same-origin', userinfo: 'false', query: 'false', fragment: 'false', path: 'different', retainedPath: '/graphql/v2'},
        version: {type: 'string', class: 'valid', value: 'dx-res-ui:1'}, complete: true};
    const write = (sample: unknown) => {
        const trace = new HiltonAccountTrace();
        trace.configuration = sample as HiltonConfigurationSample;
        const file = writeHiltonConfigurationDiagnostic(trace, new HotelError('SITE_CHANGED'));
        return file === undefined ? undefined : JSON.parse(fs.readFileSync(file, 'utf8')).sample;
    };
    assert.deepEqual(write(valid), valid, 'a valid sample is written unchanged');
    // Corrupted declared fields are omitted; the rest of the sample is still written.
    const corrupted = write({...valid, document: 'PRIVATE', kind: 'password=PRIVATE', complete: 'PRIVATE',
        profiles: {auth: 'PRIVATE', guests: 'true', pricing: {toString: () => 'true'}},
        endpoint: {...valid.endpoint, type: 'https://PRIVATE', retainedPath: '/graphql/v2?token=PRIVATE'},
        version: {...valid.version, value: 'password=PRIVATE'}});
    assert.doesNotMatch(JSON.stringify(corrupted), /PRIVATE|password|token|https/);
    assert.deepEqual(corrupted, {phase: 'reproof-native-read', inspection: 3, present: 'true', ownData: 'true', profiles: {guests: 'true'},
        endpoint: {class: 'different', origin: 'same-origin', userinfo: 'false', query: 'false', fragment: 'false', path: 'different'},
        version: {type: 'string', class: 'valid'}, complete: false});
    // A retained path needs every same-origin plain-path class; APP_VER only what the public projection exports.
    for (const endpoint of [{origin: 'foreign'}, {userinfo: 'true'}, {query: 'true'}, {fragment: 'true'}, {path: 'equal'}, {class: 'valid'}, {retainedPath: '/graphql/' + 'a'.repeat(40)}, {retainedPath: '/Graphql'}])
        assert.equal(write({...valid, endpoint: {...valid.endpoint, ...endpoint}}).endpoint.retainedPath, undefined, JSON.stringify(endpoint));
    for (const value of ['x token', 'v1<2', 'https://x', 'v\u00011', 'a'.repeat(40), 'abcdefghi.'.repeat(13), 7])
        assert.equal(write({...valid, version: {...valid.version, value}}).version.value, undefined, String(value));
    assert.equal(write({...valid, version: {...valid.version, class: undefined}}).version.value, undefined);
    // Without a valid phase or a bounded inspection there is no sample and no file.
    for (const broken of [{phase: 'PRIVATE'}, {phase: undefined}, {inspection: 0}, {inspection: 100}, {inspection: 1.5}, {inspection: '3'}])
        assert.equal(write({...valid, ...broken}), undefined, JSON.stringify(broken));
    assert.equal(write('PRIVATE'), undefined);
    const files = written(directory);
    assert.equal(files.length, 1 + 1 + 8 + 7 + 1);
    for (const name of files) assert.doesNotMatch(fs.readFileSync(path.join(directory, name), 'utf8'), /PRIVATE|password|token|https/);
});

test('the decision fields keep only the seven entry facts, closed stages, reasons and kinds', t => {
    const directory = folder(t);
    hiltonDiagnosticSeams.directory = () => directory;
    const base = {phase: 'initial-native-read', inspection: 1, document: 'complete', present: 'true', ownData: 'true', kind: 'unsupported', profiles: {pricing: 'false'},
        endpoint: {}, version: {}, complete: true};
    const decided = {...base, sdkStage: 'sdk-missing', session: {'sdk.present': 'false', 'app-shell.present': 'true'}, supplement: {reason: 'guest-not-authenticated', stage: 'sdk-missing', searchKind: 'unsupported'}};
    const write = (sample: unknown) => {
        const trace = new HiltonAccountTrace();
        trace.configuration = sample as HiltonConfigurationSample;
        const file = writeHiltonConfigurationDiagnostic(trace, new HotelError('SITE_CHANGED'));
        return file === undefined ? undefined : JSON.parse(fs.readFileSync(file, 'utf8')).sample;
    };
    assert.deepEqual(write(decided), decided, 'valid decision fields are written unchanged');
    // Missing stays missing: a sample without them gains none.
    assert.deepEqual(Object.keys(write(base)).filter(key => ['sdkStage', 'session', 'supplement'].includes(key)), []);
    // Unknown stages, reasons, kinds, fact names and values, and payloads are dropped.
    const corrupted = write({...base, sdkStage: 'PRIVATE',
        session: {'sdk.present': 'PRIVATE', 'page.refusal': 'true', 'cookie.PRIVATE': 'true', 'app-shell.present': {toString: () => 'true'}},
        supplement: {reason: 'guest-not-authenticated', stage: 'https://PRIVATE', searchKind: 'PRIVATE', raw: 'PRIVATE'}});
    assert.deepEqual({sdkStage: corrupted.sdkStage, session: corrupted.session, supplement: corrupted.supplement},
        {sdkStage: undefined, session: {'page.refusal': 'true'}, supplement: {reason: 'guest-not-authenticated'}});
    assert.equal(write({...base, supplement: {reason: 'PRIVATE', stage: 'sdk-missing'}}).supplement, undefined, 'no reason, no decision');
    assert.equal(write({...base, session: ['true']}).session, undefined);
    for (const name of written(directory)) assert.doesNotMatch(fs.readFileSync(path.join(directory, name), 'utf8'), /PRIVATE|https|cookie|raw/);
});
