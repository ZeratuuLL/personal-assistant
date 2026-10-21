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
const cvvNode = {kind: 'node', id: '1'.repeat(32)};
const hotelNode = {kind: 'node', id: '2'.repeat(32)};
const mixedCvvNode = {kind: 'node', id: '3'.repeat(32)};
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

test('debug preserves full public payloads and HTTP status while password/card/cookie/token canaries stay out of every output', async t => {
    let stderr = '', stdout = '';
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {stderr += String(chunk); return true;});
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {stdout += String(chunk); return true;});
    const f = fixture(t, true);
    const secrets = {
        password: 'Lantern!PasswordCanary', card: '4111111111111111', cookie: 'cookie-canary-Q71', bearer: 'opaque-bearer-Canary', member: 'HH-8294317',
        email: 'fixture.member@example.invalid', jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkifQ.ZXhhbXBsZXNpZ25hdHVyZQ',
        hex: '01abcdef'.repeat(8), base64: 'Q2FuYXJ5UGF5bG9hZEZvclNlY3JldFJlZGFjdGlvbg==',
        sessionId: 'short-session-canary', sessionToken: 'short-session-token-canary', xsrf: 'short-xsrf-canary',
        firstName: 'PrivateFirstCanary', lastName: 'PrivateLastCanary', address: '42 Private Place', phone: '+1-222-555-0163', balance: 98271,
    };
    const payload = {
        status: 200, hotel: {name: 'Grand Bay Hotel', price: 219.5, points: 35000, description: 'OceanfrontConventionCenterAndSuitesProperty'},
        search: {destinationAddress: {destination: 'Tampa, FL'}, cards: 0, useRewardsPoints: true, authority: 'public'},
        catalog: {profile: {name: 'IHG Public Hotel'}, address: {street1: '1 Public Way'}},
        password: secrets.password, paymentCard: secrets.card, Cookie: secrets.cookie, Authorization: `Bearer ${secrets.bearer}`, memberNumber: secrets.member,
        email: secrets.email, firstName: secrets.firstName, lastName: secrets.lastName, address: secrets.address, phone: secrets.phone, pointsBalance: secrets.balance,
        headers: {Cookies: secrets.cookie, 'Session-Id': secrets.sessionId, 'X-Session-Token': secrets.sessionToken, 'X-XSRF-Token': secrets.xsrf},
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
    for (const secret of [secrets.password, secrets.card, secrets.cookie, secrets.bearer, secrets.jwt, secrets.hex, secrets.base64, secrets.sessionId, secrets.sessionToken, secrets.xsrf, 'login-name', 'login-password', document.id, payload.result.id]) {
        assert.equal(logged.includes(String(secret)), false, 'secret is absent from JSONL');
        assert.equal(stderr.includes(String(secret)), false, 'secret is absent from stderr');
        assert.equal(stdout.includes(String(secret)), false, 'secret is absent from stdout');
    }
    const record = f.lines().find(line => line.kind === 'call');
    assert.equal(record.result.hotel.name, 'Grand Bay Hotel');
    assert.equal(record.result.hotel.price, 219.5);
    assert.equal(record.result.hotel.points, 35000);
    assert.equal(record.result.status, 200);
    assert.deepEqual(record.result.search, {destinationAddress: {destination: 'Tampa, FL'}, cards: 0, useRewardsPoints: true, authority: 'public'});
    assert.deepEqual(record.result.catalog, {profile: {name: 'IHG Public Hotel'}, address: {street1: '1 Public Way'}});
    assert.equal(record.result.memberNumber, secrets.member);
    assert.equal(record.result.email, secrets.email);
    assert.equal(record.result.firstName, secrets.firstName);
    assert.equal(record.result.address, secrets.address);
    assert.equal(record.result.pointsBalance, secrets.balance);
    assert.equal(record.result.hotel.description, 'OceanfrontConventionCenterAndSuitesProperty');
    assert.equal(record.result.body, JSON.stringify({hotelName: 'Grand Bay Hotel', nightlyRate: 219.5, password: '[redacted]', memberNumber: secrets.member}));
    assert.equal(new URL(record.result.href).searchParams.get('destination'), 'San Diego');
    assert.equal(new URL(record.result.href).pathname, '/public/hotels/reservation/search/results');
    assert.equal(new URL(record.result.href).searchParams.get('adults'), '2');
    assert.equal(new URL(record.result.href).searchParams.get('memberNumber'), secrets.member);
    assert.equal(record.params.input.city, 'San Diego');
    assert.match(stderr, /Grand Bay Hotel/);
    assert.match(stderr, /219\.5/);
    assert.match(stderr, /destinationAddress\.destination=Tampa, FL/);
    assert.match(stderr, /cards=0/);
    assert.match(stderr, /useRewardsPoints=true/);
    assert.equal(stdout, '');
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(f.dir).mode & 0o777, 0o700);
});

test('debug keeps DOM rows, attributes, public URLs and path/value observations, with contextual secret redaction', async t => {
    const f = fixture(t);
    const secret = 'PasswordSensitiveCanary', personal = 'PublicPersonalCanary';
    const payload = {
        document, rows: [{node, text: 'Grand Bay Hotel — $219.50', attributes: [{name: 'aria-label', value: 'Deluxe room'}, {name: 'href', value: 'https://hotels.example/rooms?hotel=Grand+Bay&rate=219.50'}]},
            {attributes: [{name: 'type', value: 'password'}, {name: 'value', value: secret}], text: secret},
            {echo: {id: 'profile.email', value: personal}},
            {attributes: [{name: 'Authorization', value: secret}, {name: 'Set-Cookie', value: secret}]}],
        public: [{path: ['hotels', 0, 'name'], value: 'Grand Bay Hotel'}, {path: ['rates', 0, 'price'], value: 219.5},
            {path: ['memberNumber'], value: personal}, {path: ['public'], responsePath: ['account', 'name'], value: personal},
            {key: 'destination', value: 'San Diego'}, {key: 'session', value: secret}],
        headers: [['Authorization', secret], ['Content-Type', 'application/json']],
        facts: [{id: 'status', value: 200}],
    };
    const wrapped = debugClient(clientWith(() => payload), 'hilton');
    await call(wrapped, 'document.extract', {document, authority: 'hilton.results', selectors: ['.hotel-card', '.rate'], fields: ['text', 'attributes', 'node']});
    finishDebug({});
    assert.equal(f.text().includes(secret), false);
    assert.equal(f.text().includes(personal), true);
    const record = f.lines().find(line => line.kind === 'call');
    assert.equal(record.result.rows[0].text, 'Grand Bay Hotel — $219.50');
    assert.equal(record.result.rows[0].attributes[0].value, 'Deluxe room');
    assert.equal(record.result.rows[0].attributes[1].value, 'https://hotels.example/rooms?hotel=Grand+Bay&rate=219.50');
    assert.equal(record.result.public[0].value, 'Grand Bay Hotel');
    assert.equal(record.result.public[1].value, 219.5);
    assert.equal(record.result.rows[2].echo.value, personal);
    assert.equal(record.result.public[2].value, personal);
    assert.equal(record.result.public[3].value, personal);
    assert.equal(record.result.public[4].value, 'San Diego');
    assert.equal(record.result.headers[1][1], 'application/json');
    assert.deepEqual(record.params.selectors, ['.hotel-card', '.rate']);
    assert.match(record.result.rows[0].node, /^node#\d+$/);
    // Actual fixture lines provide a compact, reproducible sample for the completion report.
    t.diagnostic(JSON.stringify({kind: record.kind, method: record.method, params: record.params, result: {rows: [record.result.rows[0]]}}));
});

test('debug makes credential/private/account contexts shape-only while public network payloads remain readable', async t => {
    const f = fixture(t);
    const canary = 'NeverPrivatePayloadCanary', publicCanary = 'VisibleNetworkPayloadCanary';
    const cases: [Method, Record<string, unknown>][] = [
        ['credentials.submit', {}], ['human.wait', {}], ['private.prove', {}], ['operation.state', {}],
        ['tab.create', {route: 'marriott.login'}], ['tab.create', {route: 'hilton.home'}], ['tab.create', {route: 'ihg.home'}],
        ['fetch.read', {endpoint: 'marriott.identity'}], ['fetch.read', {endpoint: 'marriott.session'}], ['fetch.read', {endpoint: 'hilton.guest'}],
        ['sdk.read', {operation: 'hilton.session'}], ['sdk.read', {operation: 'ihg.account'}],
        ['document.extract', {authority: 'provider.login', selectors: ['.body']}],
        ['document.snapshot', {selectors: ['input[type="password"]']}],
        ['public.fill', {selectors: ['[name="password"]'], value: canary}],
    ];
    const wrapped = debugClient(clientWith((method) => method.startsWith('network.') ? {text: publicCanary} : {text: canary, rows: [{text: canary}], value: canary}), 'hilton');
    for (const [method, params] of cases) await call(wrapped, method, {...params, text: canary, value: canary});
    await call(wrapped, 'network.read', {observer: {kind: 'observer', id: '1'.repeat(32)}});
    finishDebug({});
    assert.equal(f.text().includes(canary), false);
    assert.equal(f.text().includes(publicCanary), true);
    const calls = f.lines().filter(line => line.kind === 'call');
    assert.equal(calls.length, cases.length + 1);
    for (const record of calls.slice(0, -1)) {
        assert.ok(Array.isArray(record.params.fields));
        assert.ok(Array.isArray(record.result.fields));
    }
    assert.equal(calls.at(-1).result.text, publicCanary);
});

test('debug hides identity member/email data without tainting later public reads on the same document', async t => {
    let stderr = '';
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {stderr += String(chunk); return true;});
    const f = fixture(t, true), member = 'HH-Identity-8294317', email = 'identity.member@example.invalid';
    const wrapped = debugClient(clientWith((method, params) => {
        if (method === 'tab.state') return {tab, document, route: (params as {route: string}).route};
        if (method === 'fetch.read') return {result: {kind: 'private-result', id: '1'.repeat(32)}, memberNumber: member, email};
        return {document, rows: [{node, text: (params as {text: string}).text}], memberNumber: member, email};
    }), 'hilton');
    await call(wrapped, 'tab.state', {tab, route: 'hilton.login'});
    await call(wrapped, 'document.extract', {document, text: member});
    // A fresh public route makes the current document's public reads available again.
    await call(wrapped, 'tab.state', {tab, route: 'hilton.search'});
    await call(wrapped, 'fetch.read', {document, endpoint: 'marriott.identity'});
    await call(wrapped, 'document.extract', {document, text: 'Grand Bay Hotel $219.50'});
    finishDebug({});
    const identity = f.lines().filter(line => line.kind === 'call').at(-2);
    assert.ok(Array.isArray(identity.result.fields));
    assert.equal(JSON.stringify(identity).includes(member), false);
    assert.equal(JSON.stringify(identity).includes(email), false);
    const identityStderr = stderr.split('\n').find(line => line.includes('fetch.read')) ?? '';
    assert.equal(identityStderr.includes(member), false);
    assert.equal(identityStderr.includes(email), false);
    assert.match(f.text(), /Grand Bay Hotel \$219\.50/);
    const last = f.lines().filter(line => line.kind === 'call').at(-1);
    assert.equal(last.result.rows[0].text, 'Grand Bay Hotel $219.50');
    assert.equal(last.result.memberNumber, member);
    assert.equal(last.result.email, email);
});

test('payment forms redact card expiry while the public hilton.payment endpoint and tight public keys stay readable', async t => {
    const f = fixture(t);
    const wrapped = debugClient(clientWith((method, params) => {
        const input = params as {endpoint?: string; selectors?: string[]};
        if (input.endpoint === 'hilton.payment') return {expiry: 'public cancellation window', cards: 0, useRewardsPoints: true, authority: 'marriott.catalog'};
        if (method === 'public.fill') return {filled: true};
        if (input.selectors?.includes('input[autocomplete="cc-exp"]')) return {rows: [{node, attributes: [{name: 'autocomplete', value: 'cc-exp'}, {name: 'value', value: '11/31'}], text: '11/31'}]};
        if (input.selectors?.length === 1 && input.selectors[0] === 'input[name="cvv"]') return {rows: [{node: cvvNode, text: '643'}]};
        if (input.selectors?.includes('.hotel-card')) return {rows: [
            {node: hotelNode, text: 'Grand Bay Hotel — $219.50'},
            {node: mixedCvvNode, text: '742'},
        ]};
        return {expiry: '12/30', cardNumber: 'short-card-canary', cardholderName: 'Private Cardholder', cards: 0, useRewardsPoints: true, authority: 'public',
            message: 'expiry date: 11/31\ncardholderName: Private Cardholder', body: JSON.stringify({expiry: '10/30', cardholderName: 'Encoded Cardholder'}),
            href: '/checkout?expiry=09%2F29&offer=public'};
    }), 'hilton');
    await call(wrapped, 'fetch.read', {document, endpoint: 'hilton.payment', input: {}});
    await call(wrapped, 'document.extract', {document, route: 'provider.payment', selectors: ['form [name="expiry"]']});
    await call(wrapped, 'document.extract', {document, selectors: ['input[autocomplete="cc-exp"]']});
    await call(wrapped, 'public.fill', {document, node, authority: 'public', actionId: 'action', guards: [], value: '09/32'});
    await call(wrapped, 'document.extract', {document, selectors: ['input[name="cvv"]'], fields: ['text', 'node']});
    await call(wrapped, 'public.fill', {document, node: cvvNode, authority: 'public', actionId: 'action', guards: [], value: '643'});
    await call(wrapped, 'document.extract', {document, selectors: ['.hotel-card', 'input[name="cvv"]'], fields: ['text', 'node', 'attributes']});
    await call(wrapped, 'public.fill', {document, node: mixedCvvNode, authority: 'public', actionId: 'action', guards: [], value: '742'});
    finishDebug({});
    const calls = f.lines().filter(line => line.kind === 'call');
    assert.deepEqual(calls[0].result, {expiry: 'public cancellation window', cards: 0, useRewardsPoints: true, authority: 'marriott.catalog'});
    assert.equal(calls[1].result.expiry, '[redacted]');
    assert.equal(calls[1].result.cardNumber, '[redacted]');
    assert.equal(calls[1].result.cardholderName, '[redacted]');
    assert.equal(calls[1].result.cards, 0);
    assert.equal(calls[1].result.useRewardsPoints, true);
    assert.equal(calls[1].result.authority, 'public');
    assert.equal(calls[1].result.message.includes('11/31'), false);
    assert.equal(calls[1].result.message.includes('Private Cardholder'), false);
    assert.deepEqual(JSON.parse(calls[1].result.body), {expiry: '[redacted]', cardholderName: '[redacted]'});
    assert.equal(new URL(calls[1].result.href, 'https://hotels.example').searchParams.get('expiry'), '[redacted]');
    assert.equal(calls[2].result.rows[0].attributes, '[redacted]');
    assert.equal(calls[2].result.rows[0].text, '[redacted]');
    assert.equal(calls[3].params.value, '[redacted]');
    assert.equal(calls[4].result.rows[0].text, '[redacted]');
    assert.equal(calls[5].params.value, '[redacted]');
    assert.equal(calls[6].result.rows[0].text, '[redacted]');
    assert.equal(calls[6].result.rows[1].text, '[redacted]');
    assert.equal(calls[7].params.value, '[redacted]');
});

test('every JSONL record including stage events is capped at 32768 UTF-8 bytes with valid JSON and a truncation marker', async t => {
    const f = fixture(t);
    debugEvent('fixture', {hotelName: 'Grand Bay Hotel', text: '海景酒店 🏨 '.repeat(8000), password: 'TruncationPasswordCanary'});
    await call(debugClient(clientWith(() => ({rows: Array.from({length: 2000}, () => ({text: 'Grand Bay Hotel — $219.50 海景酒店'}))})), 'ihg'), 'document.snapshot', {document});
    finishDebug({marriottSearch: [{text: 'Garden room 🏨 '.repeat(4000), Cookie: 'TruncationCookieCanary'}]});
    for (const line of f.text().trimEnd().split('\n')) {
        assert.ok(Buffer.byteLength(line + '\n') <= 32768);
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
        headers: {Cookie: 'StageCookieCanary', Authorization: 'StageBearerCanary', 'X-Access-Token': 'StructuredAccessCanary', 'X-Session': 'StructuredSessionCanary'},
        responseHeaders: [['X-Access-Token', 'TupleAccessCanary'], ['X-Session', 'TupleSessionCanary']],
        'credentials.username': 'CredentialFieldCanary', 'input.credentials.username': 'NestedCredentialFieldCanary',
        public: [{path: ['credentials.username'], value: 'CredentialPathCanary'}, {path: ['input.credentials.username'], value: 'NestedCredentialPathCanary'}],
        message: 'member number: StageMemberCanary\npassword=StagePasswordCanary\ntoken=ShortOpaqueCanary\naccess token: SpacedAccessCanary\nX-Access-Token: TextAccessCanary\nX-Session: TextSessionCanary\ncard number: PublicCardLabelCanary\nCookies: CookieOneCanary=one; CookieTwoCanary=two\nSession-Id: ShortSessionHeaderCanary\ncurrentPassword=ShortCurrentPasswordCanary\nBearer StageTokenCanary\n4111 1111 1111 1111',
        number: 4111111111111111,
        href: 'https://StageUserCanary:StagePassCanary@hotels.example/search?city=San+Diego&credentials=StageCredentialCanary&data=%7B%22email%22%3A%22StageEmailCanary%22%7D',
    });
    debugEvent('auth-stage', {page: 'initial-proof', memberNumber: 'StagePrivateMemberCanary', email: 'stage.private@example.invalid', address: '42 Private Place',
        message: 'member number: PrivateTextMemberCanary\npoints balance: PrivatePointsBalanceCanary',
        body: JSON.stringify({memberNumber: 'EncodedPrivateMemberCanary', email: 'encoded.private@example.invalid'}),
        href: 'https://hotels.example/my-account?email=url.private%40example.invalid'});
    finishDebug({});
    for (const secret of ['EncodedPasswordCanary', 'StageCookieCanary', 'StageBearerCanary', 'StagePasswordCanary', 'ShortOpaqueCanary', 'SpacedAccessCanary', 'TextAccessCanary', 'TextSessionCanary', 'PublicCardLabelCanary', 'StructuredAccessCanary', 'StructuredSessionCanary', 'TupleAccessCanary', 'TupleSessionCanary', 'CredentialFieldCanary', 'NestedCredentialFieldCanary', 'CredentialPathCanary', 'NestedCredentialPathCanary', 'CookieOneCanary', 'CookieTwoCanary', 'ShortSessionHeaderCanary', 'ShortCurrentPasswordCanary', 'StageTokenCanary', 'StageCredentialCanary', 'StagePrivateMemberCanary', 'PrivateTextMemberCanary', 'PrivatePointsBalanceCanary', 'stage.private@example.invalid', '42 Private Place', 'EncodedPrivateMemberCanary', 'encoded.private@example.invalid', 'url.private@example.invalid', 'url.private%40example.invalid']) assert.equal(f.text().includes(secret), false);
    assert.match(f.text(), /StageMemberCanary/);
    assert.match(f.text(), /StageEmailCanary/);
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
    assert.equal(f.text().includes('RelativeCredentialCanary'), false);
    assert.equal(f.text().includes('RelativeTokenCanary'), false);
    const record = f.lines().find(line => line.kind === 'fixture');
    assert.equal(record.href, '/rooms?authorization=%5Bredacted%5D&rate=219');
    assert.equal(record.query, '?memberNumber=RelativeMemberCanary&hotel=Grand+Bay');
    assert.equal(record.other, '../rooms?email=RelativeEmailCanary&rate=219');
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
    assert.equal(f.text().includes('EncodedShortCanary'), false);
    assert.equal(f.text().includes('MemberShortCanary'), true);
    const record = f.lines().find(line => line.kind === 'encoded');
    const expected = {...body, password: '[redacted]'};
    assert.deepEqual(JSON.parse(JSON.parse(record.quoted)), expected);
    assert.deepEqual(JSON.parse(decodeURIComponent(record.encodedObject)), expected);
    assert.deepEqual(JSON.parse(decodeURIComponent(record.encodedArray)), [expected]);
    assert.deepEqual(JSON.parse(JSON.parse(decodeURIComponent(record.encodedString))), expected);
});

test('a buffer-exhausted refusal logs its value-free budget stage and KiB counts', async () => {
    const {failureShape} = await import('../src/connector/debug-log.js');
    const {ConnectorError} = await import('../../browser-extension/src/hotel/connector/transport/wire.js');
    const {budgetDiagnostic} = await import('../../browser-extension/src/hotel/connector/contract.js');
    const error = new ConnectorError('buffer-exhausted', budgetDiagnostic('reply', {publicBytes: 10 * 1024, privateBytes: 3 * 1024 * 1024, captureBytes: 1}, 5 * 1024 * 1024));
    assert.deepEqual(failureShape(error), {outcome: 'error', code: 'buffer-exhausted', refusal: {budgetStage: 'reply', budgetPublicKiB: 10, budgetPrivateKiB: 3072, budgetCaptureKiB: 1, budgetRequestKiB: 5120, budgetLimitKiB: 8192}});
    // A budget field on another code, or an incomplete budget, is not a diagnostic.
    assert.equal(new ConnectorError('document-changed', {budgetStage: 'reply'}).diagnostic, undefined);
    assert.equal(new ConnectorError('buffer-exhausted', {budgetStage: 'reply'}).diagnostic, undefined);
});

// Live 2026-10-21: Marriott's account page opened through the any-page channel (route null) logged
// its signed-in header text on a later dom.read. Its href classifies the document as private.
test('a route-null account page is classified by its href: later dom.read rows on it are value-free', async t => {
    const f = fixture(t);
    const accountHref = 'https://www.marriott.com/loyalty/myAccount/default.mi', publicHref = 'https://www.marriott.com/en-us/hotels/miajw-jw-marriott-miami/overview/';
    let href = accountHref;
    const client = debugClient(clientWith(method => method === 'tab.state' ? {tab, document, route: null, href, ready: 'complete'}
        : {document, rows: [{text: 'Marriott Bonvoy Trips Canaryname 12,345 Points'}], total: 1, visitedNodes: 10, complete: true, limit: null}), 'marriott');
    await call(client, 'tab.state', {tab});
    await call(client, 'dom.read', {document, selector: 'header', fields: ['text']});
    assert.doesNotMatch(f.text(), /Canaryname|12,345/);
    // The same tab on a public hotel page reads in full again.
    href = publicHref;
    await call(client, 'tab.state', {tab});
    await call(client, 'dom.read', {document, selector: 'main', fields: ['text']});
    assert.match(f.text(), /Canaryname/);
});

// Live 2026-10-21: the room-step sample's `[class*="point" i]` read matched the header's hidden member
// panel (div.mp__member-points-section, span.mp__member-points) and logged the member's balance.
test('Marriott room-step samples never read the member panel or its member-points elements', async t => {
    const f = fixture(t);
    const {JSDOM} = await import('jsdom');
    const {roomStepSample} = await import('../src/providers/marriott/connector-room-modes.js');
    const page = new JSDOM(`<header><button>Account</button></header><div id="member-panel-dialog" role="dialog" hidden><h3>Hello Canaryname</h3><button>Sign Out</button><div class="mp__member-points-section"><span class="mp__member-points">54,321 Points</span></div></div>
        <div class="mp__member-points-section"><span class="mp__member-points">76,543 Points</span><label>Canarylabel</label></div>
        <main><input name="useRewardsPoints" type="checkbox"><label>Use Points/Awards</label><div data-testid="RateCardV2"><div class="price">45,000 Points / Night</div></div><span class="points">90,000 Points / Stay</span></main>`).window.document;
    const client = debugClient(clientWith((method, params) => {
        const {selector, limit} = params as {selector: string; limit: number};
        const rows = [...page.querySelectorAll(selector)].slice(0, limit).map(el => ({tag: el.tagName.toLowerCase(), text: el.textContent ?? '', attributes: [...el.attributes].map(a => ({name: a.name, value: a.value}))}));
        return method === 'dom.read' ? {document, rows, total: rows.length, visitedNodes: 10, complete: true, limit: null} : {};
    }), 'marriott');
    await roomStepSample({call: (method: Method, params: unknown) => call(client, method, params)} as never, document as never, 'mode-points-checkbox', new Set());
    finishDebug({});
    assert.doesNotMatch(f.text(), /54,321|76,543|Canaryname|Canarylabel|Sign Out/);
    // The sample itself still reads the room page's own points figures and controls.
    assert.match(f.text(), /90,000 Points \/ Stay/);
    assert.match(f.text(), /Use Points\/Awards/);
});
