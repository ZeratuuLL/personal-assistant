import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {debugClient, debugEnabled, debugEvent, finishDebug, startDebug} from '../src/connector/debug-log.js';
import type {OperationClient} from '../src/connector/operation.js';
import type {Method} from '../../browser-extension/src/hotel/connector/contract.js';

const operation = {owner: {clientId: 'a'.repeat(32), operationId: 'b'.repeat(32), epoch: 'c'.repeat(32)}, resumeProof: '9'.repeat(64), deadline: Date.now() + 60000};
const document = {kind: 'document', id: 'd'.repeat(32)};
const tab = {kind: 'tab', id: 'e'.repeat(32)};
const node = {kind: 'node', id: 'f'.repeat(32)};
const call = (client: OperationClient, method: Method, params: unknown) => client.call(operation, method, params as never);
function clientWith(work: (method: Method, params: unknown) => unknown): OperationClient {
    return {
        open: async () => operation,
        call: async (_operation, method, params) => work(method, params) as never,
        cancel: async () => ({cancelled: true, effects: 'none', cleanup: 'complete'}),
        finish: async () => ({closed: true, cleanup: 'complete'}),
        close: async () => {},
    };
}
function fixture(t: TestContext, stderr = false) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotel debug log '));
    t.after(() => {finishDebug({}); fs.rmSync(dir, {recursive: true, force: true});});
    const file = startDebug({dir, sources: ['hilton'], command: 'search', stderr});
    return {dir, file, text: () => fs.readFileSync(file, 'utf8'), lines: () => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))};
}

test('debug preserves full public payloads and HTTP status while all sensitive canaries stay out of JSONL and stderr', async t => {
    let stderr = '', stdout = '';
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {stderr += String(chunk); return true;});
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {stdout += String(chunk); return true;});
    const f = fixture(t, true);
    const secrets = {
        password: 'Lantern!PasswordCanary', card: '4111111111111111', cookie: 'cookie-canary-Q71', bearer: 'opaque-bearer-Canary', member: 'HH-8294317',
        email: 'fixture.member@example.invalid', jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkifQ.ZXhhbXBsZXNpZ25hdHVyZQ',
        hex: '01abcdef'.repeat(8), base64: 'Q2FuYXJ5UGF5bG9hZEZvclNlY3JldFJlZGFjdGlvbg==',
        firstName: 'PrivateFirstCanary', lastName: 'PrivateLastCanary', address: '42 Private Place', phone: '+1-222-555-0163', balance: 98271,
    };
    const payload = {
        status: 200, hotel: {name: 'Grand Bay Hotel', price: 219.5, points: 35000},
        password: secrets.password, paymentCard: secrets.card, Cookie: secrets.cookie, Authorization: `Bearer ${secrets.bearer}`, memberNumber: secrets.member,
        firstName: secrets.firstName, lastName: secrets.lastName, address: secrets.address, phone: secrets.phone, pointsBalance: secrets.balance,
        extra: [secrets.email, secrets.jwt, secrets.hex, secrets.base64, `Bearer ${secrets.bearer}`, secrets.card],
        body: JSON.stringify({hotelName: 'Grand Bay Hotel', nightlyRate: 219.5, password: secrets.password, memberNumber: secrets.member}),
        href: `https://login-name:login-password@hotels.example/public/hotels/reservation/search/results?destination=San+Diego&adults=2&memberNumber=${secrets.member}&token=${secrets.hex}#session=${secrets.cookie}`,
        result: {kind: 'private-result', id: '1'.repeat(32)},
    };
    const params = {document, endpoint: 'hilton.availability', input: {city: 'San Diego', nights: 2}, password: secrets.password};
    let received: unknown;
    const original = clientWith((_method, input) => {received = input; return payload;});
    const wrapped = debugClient(original, 'hilton');
    assert.equal(await call(wrapped, 'fetch.read', params), payload);
    assert.equal(received, params);
    finishDebug({});
    const logged = f.text();
    for (const secret of [...Object.values(secrets), 'login-name', 'login-password', document.id, payload.result.id]) {
        assert.equal(logged.includes(String(secret)), false, 'secret is absent from JSONL');
        assert.equal(stderr.includes(String(secret)), false, 'secret is absent from stderr');
        assert.equal(stdout.includes(String(secret)), false, 'secret is absent from stdout');
    }
    const record = f.lines().find(line => line.kind === 'call');
    assert.equal(record.result.hotel.name, 'Grand Bay Hotel');
    assert.equal(record.result.hotel.price, 219.5);
    assert.equal(record.result.hotel.points, 35000);
    assert.equal(record.result.status, 200);
    assert.equal(record.result.body, JSON.stringify({hotelName: 'Grand Bay Hotel', nightlyRate: 219.5, password: '[redacted]', memberNumber: '[redacted]'}));
    assert.equal(new URL(record.result.href).searchParams.get('destination'), 'San Diego');
    assert.equal(new URL(record.result.href).pathname, '/public/hotels/reservation/search/results');
    assert.equal(new URL(record.result.href).searchParams.get('adults'), '2');
    assert.equal(new URL(record.result.href).searchParams.get('memberNumber'), '[redacted]');
    assert.equal(record.params.input.city, 'San Diego');
    assert.match(stderr, /Grand Bay Hotel/);
    assert.match(stderr, /219\.5/);
    assert.equal(stdout, '');
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(f.dir).mode & 0o777, 0o700);
});

test('debug keeps DOM rows, attributes, public URLs and path/value observations, with contextual secret redaction', async t => {
    const f = fixture(t);
    const secret = 'SmallSensitiveCanary';
    const payload = {
        document, rows: [{node, text: 'Grand Bay Hotel — $219.50', attributes: [{name: 'aria-label', value: 'Deluxe room'}, {name: 'href', value: 'https://hotels.example/rooms?hotel=Grand+Bay&rate=219.50'}]},
            {attributes: [{name: 'type', value: 'password'}, {name: 'value', value: secret}], text: secret},
            {echo: {id: 'profile.email', value: secret}},
            {attributes: [{name: 'Authorization', value: secret}, {name: 'Set-Cookie', value: secret}]}],
        public: [{path: ['hotels', 0, 'name'], value: 'Grand Bay Hotel'}, {path: ['rates', 0, 'price'], value: 219.5},
            {path: ['memberNumber'], value: secret}, {path: ['public'], responsePath: ['account', 'name'], value: secret},
            {key: 'destination', value: 'San Diego'}, {key: 'session', value: secret}],
        headers: [['Authorization', secret], ['Content-Type', 'application/json']],
        facts: [{id: 'status', value: 200}],
    };
    const wrapped = debugClient(clientWith(() => payload), 'hilton');
    await call(wrapped, 'document.extract', {document, authority: 'hilton.results', selectors: ['.hotel-card', '.rate'], fields: ['text', 'attributes', 'node']});
    finishDebug({});
    assert.equal(f.text().includes(secret), false);
    const record = f.lines().find(line => line.kind === 'call');
    assert.equal(record.result.rows[0].text, 'Grand Bay Hotel — $219.50');
    assert.equal(record.result.rows[0].attributes[0].value, 'Deluxe room');
    assert.equal(record.result.rows[0].attributes[1].value, 'https://hotels.example/rooms?hotel=Grand+Bay&rate=219.50');
    assert.equal(record.result.public[0].value, 'Grand Bay Hotel');
    assert.equal(record.result.public[1].value, 219.5);
    assert.equal(record.result.public[2].value, '[redacted]');
    assert.equal(record.result.public[3].value, '[redacted]');
    assert.equal(record.result.public[4].value, 'San Diego');
    assert.equal(record.result.headers[1][1], 'application/json');
    assert.deepEqual(record.params.selectors, ['.hotel-card', '.rate']);
    assert.match(record.result.rows[0].node, /^node#\d+$/);
    // Actual fixture lines provide a compact, reproducible sample for the completion report.
    t.diagnostic(JSON.stringify({kind: record.kind, method: record.method, params: record.params, result: {rows: [record.result.rows[0]]}}));
});

test('debug makes credentials, human waits, private/operation/network and sensitive routes/endpoints/SDK operations shape-only', async t => {
    const f = fixture(t);
    const canary = 'NeverPublicPayloadCanary';
    const cases: [Method, Record<string, unknown>][] = [
        ['credentials.submit', {}], ['human.wait', {}], ['private.prove', {}], ['operation.state', {}], ['network.observe', {}], ['network.read', {}], ['network.stop', {}],
        ...['guest', 'login', 'member', 'session', 'identity', 'account', 'consumer', 'sign-in', 'signin', 'uid', 'payment', 'gigya', 'profile', 'user', 'credential', 'observer']
            .flatMap(name => [
                ['tab.create', {route: `provider.${name}`}], ['fetch.read', {endpoint: `provider.${name}`}], ['sdk.read', {operation: `provider.${name}`}],
            ] as [Method, Record<string, unknown>][]),
        ['document.extract', {authority: 'provider.login', selectors: ['.body']}],
        ['document.snapshot', {selectors: ['input[type="password"]']}],
        ['public.fill', {selectors: ['[name="memberNumber"]'], value: canary}],
    ];
    const wrapped = debugClient(clientWith(() => ({text: canary, rows: [{text: canary}], value: canary})), 'hilton');
    for (const [method, params] of cases) await call(wrapped, method, {...params, text: canary, value: canary});
    finishDebug({});
    assert.equal(f.text().includes(canary), false);
    const calls = f.lines().filter(line => line.kind === 'call');
    assert.equal(calls.length, cases.length);
    for (const record of calls) {
        assert.ok(Array.isArray(record.params.fields));
        assert.ok(Array.isArray(record.result.fields));
    }
});

test('debug follows sensitive document routes but an account read does not suppress later public page reads', async t => {
    const f = fixture(t), canary = 'AccountOnlyCanary';
    const wrapped = debugClient(clientWith((method, params) => {
        if (method === 'tab.state') return {tab, document, route: (params as {route: string}).route};
        if (method === 'sdk.read') return {result: {kind: 'private-result', id: '1'.repeat(32)}, text: canary};
        return {document, rows: [{node, text: (params as {text: string}).text}]};
    }), 'hilton');
    await call(wrapped, 'tab.state', {tab, route: 'hilton.login'});
    await call(wrapped, 'document.extract', {document, text: canary});
    // A fresh public route makes the current document's public reads available again.
    await call(wrapped, 'tab.state', {tab, route: 'hilton.search'});
    await call(wrapped, 'sdk.read', {document, operation: 'hilton.account'});
    await call(wrapped, 'document.extract', {document, text: 'Grand Bay Hotel $219.50'});
    finishDebug({});
    assert.equal(f.text().includes(canary), false);
    assert.match(f.text(), /Grand Bay Hotel \$219\.50/);
    const last = f.lines().filter(line => line.kind === 'call').at(-1);
    assert.equal(last.result.rows[0].text, 'Grand Bay Hotel $219.50');
});

test('every JSONL record including stage events is capped at 8192 UTF-8 bytes with valid JSON and a truncation marker', async t => {
    const f = fixture(t);
    debugEvent('fixture', {hotelName: 'Grand Bay Hotel', text: '海景酒店 🏨 '.repeat(4000), password: 'TruncationPasswordCanary'});
    await call(debugClient(clientWith(() => ({rows: Array.from({length: 1000}, () => ({text: 'Grand Bay Hotel — $219.50 海景酒店'}))})), 'ihg'), 'document.snapshot', {document});
    finishDebug({marriottSearch: [{text: 'Garden room 🏨 '.repeat(2000), Cookie: 'TruncationCookieCanary'}]});
    for (const line of f.text().trimEnd().split('\n')) {
        assert.ok(Buffer.byteLength(line + '\n') <= 8192);
        assert.doesNotThrow(() => JSON.parse(line));
        assert.equal(line.includes('Canary'), false);
        assert.equal(line.includes('�'), false);
    }
    const records = f.lines().filter(line => ['fixture', 'call', 'marriott-trace'].includes(line.kind));
    assert.equal(records.length, 3);
    for (const record of records) {
        assert.equal(record.truncated, '[truncated]');
        assert.ok(record.preview.length > 1000);
    }
    assert.match(records[0].preview, /Grand Bay Hotel/);
});

test('disabled debugging is a no-op and recording failures preserve original values/errors and dispatch count', async t => {
    finishDebug({});
    let dispatched = 0;
    const result = {rows: [{text: 'Grand Bay Hotel'}]}, error = Object.assign(new Error('ErrorMessageCanary'), {code: 'timeout'});
    const original = clientWith((_method, params) => {dispatched++; if ((params as {fail?: boolean}).fail) throw error; return result;});
    assert.equal(debugEnabled(), false);
    assert.equal(debugClient(original, 'hilton'), original);
    debugEvent('nothing', {password: 'DisabledCanary'});
    assert.equal(finishDebug({}), undefined);
    const f = fixture(t);
    const wrapped = debugClient(original, 'hilton');
    assert.equal(await call(wrapped, 'document.extract', {document}), result);
    await assert.rejects(call(wrapped, 'document.extract', {document, fail: true}), candidate => candidate === error);
    assert.equal(dispatched, 2);
    assert.equal(f.text().includes(error.message), false);
    assert.equal(f.lines().find(line => line.outcome === 'error').code, 'timeout');
    const poisonous = Object.defineProperty({}, 'route', {enumerable: true, get() {throw new Error('LoggingGetterCanary');}});
    assert.equal(await call(wrapped, 'document.extract', poisonous), result);
    fs.unlinkSync(f.file); fs.mkdirSync(f.file); // force append failure without affecting the call
    assert.equal(await call(wrapped, 'document.extract', {document}), result);
    await assert.rejects(call(wrapped, 'document.extract', {fail: true}), candidate => candidate === error);
    assert.equal(dispatched, 5);
});

test('stage-event redaction covers encoded bodies, query values, textual secrets and numeric card values', t => {
    const f = fixture(t);
    debugEvent('sample', {
        body: JSON.stringify({password: 'EncodedPasswordCanary', hotelName: 'Grand Bay Hotel', rate: 219.5}),
        headers: {Cookie: 'StageCookieCanary', Authorization: 'StageBearerCanary'},
        message: 'member number: StageMemberCanary\npassword=StagePasswordCanary\nBearer StageTokenCanary\n4111 1111 1111 1111',
        number: 4111111111111111,
        href: 'https://StageUserCanary:StagePassCanary@hotels.example/search?city=San+Diego&credentials=StageCredentialCanary&data=%7B%22email%22%3A%22StageEmailCanary%22%7D',
    });
    finishDebug({});
    assert.equal(f.text().includes('Canary'), false);
    assert.equal(f.text().includes('4111'), false);
    assert.match(f.text(), /Grand Bay Hotel/);
    assert.match(f.text(), /219\.5/);
});

test('deeply nested encoded JSON fails closed at the traversal limit', t => {
    const f = fixture(t);
    let payload: unknown = JSON.stringify({password: 'DeepPasswordCanary', cvv: 'CVVCanary'});
    for (let depth = 0; depth < 40; depth++) payload = {child: payload};
    debugEvent('nested', {payload});
    debugEvent('text', {text: 'cvv=ShortCVVCanary\ncardNumber=ShortCardCanary'});
    finishDebug({});
    assert.equal(f.text().includes('Canary'), false);
    assert.match(f.text(), /\[truncated\]/);
});

test('relative URL query keys and tokens after equals signs or in URL hosts are redacted', t => {
    const f = fixture(t), token = '0123456789abcdef0123456789abcdef';
    debugEvent('fixture', {
        text: `opaque=${token}`,
        href: '/rooms?auth%6Frization=RelativeCredentialCanary&rate=219',
        query: '?member%4Eumber=RelativeMemberCanary&hotel=Grand+Bay',
        other: '../rooms?%65mail=RelativeEmailCanary&rate=219',
        link: 'rooms?token=RelativeTokenCanary&rate=219',
        hostname: `https://${token}.hotels.example/rooms?rate=219`,
        publicUrl: 'https://hotels.example/rooms?rate=219',
    });
    finishDebug({});
    assert.equal(f.text().includes(token), false);
    assert.equal(f.text().includes('Canary'), false);
    const record = f.lines().find(line => line.kind === 'fixture');
    assert.equal(record.href, '/rooms?authorization=%5Bredacted%5D&rate=219');
    assert.equal(record.query, '?memberNumber=%5Bredacted%5D&hotel=Grand+Bay');
    assert.equal(record.other, '../rooms?email=%5Bredacted%5D&rate=219');
    assert.equal(record.link, 'rooms?token=%5Bredacted%5D&rate=219');
    assert.equal(record.publicUrl, 'https://hotels.example/rooms?rate=219');
});

test('quoted and percent-encoded JSON bodies retain public fields while redacting short secrets', t => {
    const f = fixture(t);
    const body = {hotelName: 'Grand Bay Hotel', nightlyRate: 219.5, password: 'EncodedShortCanary', memberNumber: 'MemberShortCanary'};
    debugEvent('encoded', {
        quoted: JSON.stringify(JSON.stringify(body)),
        encodedObject: encodeURIComponent(JSON.stringify(body)),
        encodedArray: encodeURIComponent(JSON.stringify([body])),
        encodedString: encodeURIComponent(JSON.stringify(JSON.stringify(body))),
    });
    finishDebug({});
    assert.equal(f.text().includes('Canary'), false);
    const record = f.lines().find(line => line.kind === 'encoded');
    const expected = {...body, password: '[redacted]', memberNumber: '[redacted]'};
    assert.deepEqual(JSON.parse(JSON.parse(record.quoted)), expected);
    assert.deepEqual(JSON.parse(decodeURIComponent(record.encodedObject)), expected);
    assert.deepEqual(JSON.parse(decodeURIComponent(record.encodedArray)), [expected]);
    assert.deepEqual(JSON.parse(JSON.parse(decodeURIComponent(record.encodedString))), expected);
});
