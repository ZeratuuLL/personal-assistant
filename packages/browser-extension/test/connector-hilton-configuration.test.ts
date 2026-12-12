import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';

// The compatibility classes of the existing `hilton.configuration` read: closed facts for the
// GraphQL endpoint and APP_VER, and the endpoint path only when it is a same-origin plain path in
// the bounded grammar. Synthetic configurations only; PRIVATE marks text that must never leave.
const fact = (r: any, id: string) => r.facts.find((f: any) => f.id === id)?.value;
const cell = (r: any, key: string) => r.public.find((c: any) => c.path.join('.') === key)?.value;
async function read(t: TestContext, setup: string) {
    const f = primitiveFixture({provider: 'hilton', href: 'https://www.hilton.com/en/hilton-honors/login/', html: ''}); t.after(f.close);
    const document = await f.pin();
    f.win.eval(setup);
    const result = await f.execute('sdk.read', {document, operation: 'hilton.configuration', salt});
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|example\.com|user:/);
    for (const c of result.public) assert.ok(['APP_NAME', 'APP_VER', 'endpointPath'].includes(c.path.join('.')), c.path.join('.'));
    return result;
}
const env = (uri: string) => `window.__ENV={DX_GRAPHQL_CLIENT_URI:${JSON.stringify(uri)}}`;
const endpointFacts = (r: any) => ['config.endpoint', 'config.endpoint-origin', 'config.endpoint-userinfo', 'config.endpoint-query', 'config.endpoint-fragment', 'config.endpoint-path'].map(id => fact(r, id));

test('endpoint type: absent, non-string and accessor fields give a type and no URL classes; getters are never invoked', async t => {
    for (const [setup, type] of [['window.__ENV={}', 'absent'], ['window.__ENV={DX_GRAPHQL_CLIENT_URI:5}', 'number'], ['window.__ENV={DX_GRAPHQL_CLIENT_URI:null}', 'null'],
        ['window.__ENV={DX_GRAPHQL_CLIENT_URI:["/graphql/customer"]}', 'array'], ['window.__ENV={DX_GRAPHQL_CLIENT_URI:{}}', 'object'],
        ["window.__ENV={};Object.defineProperty(window.__ENV,'DX_GRAPHQL_CLIENT_URI',{get(){throw Error('PRIVATE')},enumerable:true})", 'absent']] as const) {
        const r = await read(t, setup);
        assert.equal(fact(r, 'config.endpoint-type'), type, setup);
        assert.deepEqual(endpointFacts(r), [undefined, undefined, undefined, undefined, undefined, undefined], setup);
        assert.equal(cell(r, 'endpointPath'), undefined, setup);
    }
    const missing = await read(t, 'delete window.__ENV');
    assert.equal(fact(missing, 'config.endpoint-type'), 'absent'); assert.equal(fact(missing, 'config.version-type'), 'absent'); assert.equal(missing.complete, true);
});

test('endpoint classes distinguish the current endpoint, another path, origin, credentials, query, fragment and refused text', async t => {
    // [uri, endpoint, origin, userinfo, query, fragment, path, retained path]
    const cases: [string, ...(string | undefined)[]][] = [
        ['/graphql/customer', 'valid', 'same-origin', 'false', 'false', 'false', 'equal', undefined],
        ['https://www.hilton.com/graphql/customer', 'valid', 'same-origin', 'false', 'false', 'false', 'equal', undefined],
        ['https://WWW.HILTON.COM/graphql/customer', 'valid', 'same-origin', 'false', 'false', 'false', 'equal', undefined],
        ['/graphql/customer/v2', 'different', 'same-origin', 'false', 'false', 'false', 'different', '/graphql/customer/v2'],
        ['https://www.hilton.com/dx-graphql/customer_gql', 'different', 'same-origin', 'false', 'false', 'false', 'different', '/dx-graphql/customer_gql'],
        ['https://example.com/graphql/customer', 'different', 'foreign', 'false', 'false', 'false', 'equal', undefined],
        ['https://example.com/graphql/v2', 'different', 'foreign', 'false', 'false', 'false', 'different', undefined],
        ['http://www.hilton.com/graphql/customer', 'different', 'foreign', 'false', 'false', 'false', 'equal', undefined],
        ['https://user:PRIVATE@www.hilton.com/graphql/v2', 'different', 'same-origin', 'true', 'false', 'false', 'different', undefined],
        ['/graphql/v2?PRIVATE=1', 'different', 'same-origin', 'false', 'true', 'false', 'different', undefined],
        ['/graphql/v2?', 'different', 'same-origin', 'false', 'true', 'false', 'different', undefined],
        ['/graphql/v2#PRIVATE', 'different', 'same-origin', 'false', 'false', 'true', 'different', undefined],
        ['/graphql/customer#', 'different', 'same-origin', 'false', 'false', 'true', 'equal', undefined],
        // Same-origin plain paths outside the grammar or with refused text keep only their classes.
        ['/graphql/token', 'different', 'same-origin', 'false', 'false', 'false', 'different', undefined],
        ['/graphql/Customer', 'different', 'same-origin', 'false', 'false', 'false', 'different', undefined],
        ['/graphql/' + 'a'.repeat(40), 'different', 'same-origin', 'false', 'false', 'false', 'different', undefined],
        ['/' + 'ab/'.repeat(30), 'different', 'same-origin', 'false', 'false', 'false', 'different', undefined],
        ['/graphql/%50RIVATE', 'different', 'same-origin', 'false', 'false', 'false', 'different', undefined],
    ];
    for (const [uri, endpoint, origin, userinfo, query, fragment, path, retained] of cases) {
        const r = await read(t, env(uri));
        assert.equal(fact(r, 'config.endpoint-type'), 'string', uri);
        assert.deepEqual(endpointFacts(r), [endpoint, origin, userinfo, query, fragment, path], uri);
        assert.equal(cell(r, 'endpointPath'), retained, uri);
        // The pricing profile still decides on the exact endpoint alone.
        assert.equal(fact(r, 'config.profile-pricing'), endpoint === 'valid' ? 'true' : 'false', uri);
    }
    for (const [uri, endpoint] of [['https://[', 'invalid'], ['/' + 'a'.repeat(600), 'over-limit']] as const) {
        const r = await read(t, env(uri));
        assert.deepEqual(endpointFacts(r), [endpoint, undefined, undefined, undefined, undefined, undefined], uri);
        assert.equal(cell(r, 'endpointPath'), undefined, uri);
    }
});

test('APP_VER classes keep the existing public projection limits', async t => {
    const withVersion = (version: string) => `window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',APP_VER:${version}}`;
    // Long text in version grammar, broken into 9-character runs: the existing projection refuses
    // any unbroken [A-Za-z0-9_-] run of 40 or more (policy-schema publicEvidenceValue).
    const dotted = (length: number) => Array.from({length}, (_, i) => 'abcdefghi.'[i % 10]).join('');
    const quoted = (text: string) => `'${text}'`;
    // Classes come from the capture: 96 characters of version grammar is the valid limit. The
    // exported cell comes from the EXISTING projection, unchanged: finite numbers and booleans pass;
    // strings pass up to 128 characters (sdk.read maxTextLength) unless control characters, < or >,
    // a URL, a secret word or a 40-character run refuse them. Pricing is true only for an absent or
    // valid APP_VER beside the exact endpoint.
    // [APP_VER source, type, class, exported value, pricing profile]
    const cases: [string, string, string | undefined, string | number | boolean | undefined, string][] = [
        ['undefined', 'absent', undefined, undefined, 'true'],
        ['7', 'number', undefined, 7, 'false'],
        ['true', 'boolean', undefined, true, 'false'],
        [quoted('dx-res-ui:1.2.3'), 'string', 'valid', 'dx-res-ui:1.2.3', 'true'],
        [quoted(dotted(96)), 'string', 'valid', dotted(96), 'true'],
        [quoted(dotted(97)), 'string', 'over-limit', dotted(97), 'false'],
        [quoted(dotted(128)), 'string', 'over-limit', dotted(128), 'false'],
        [quoted(dotted(129)), 'string', 'over-limit', undefined, 'false'],
        [quoted('a'.repeat(39)), 'string', 'valid', 'a'.repeat(39), 'true'],
        [quoted('a'.repeat(40)), 'string', 'valid', undefined, 'true'],
        [quoted('bad version'), 'string', 'invalid', 'bad version', 'false'],
        [quoted('.1.2'), 'string', 'invalid', '.1.2', 'false'],
        [quoted('x token'), 'string', 'invalid', undefined, 'false'],
        [quoted('v1<2'), 'string', 'invalid', undefined, 'false'],
        [quoted('https://x'), 'string', 'invalid', undefined, 'false'],
        [quoted('v\\u00011'), 'string', 'invalid', undefined, 'false'],
    ];
    for (const [version, type, versionClass, exported, pricing] of cases) {
        const r = await read(t, withVersion(version));
        assert.equal(fact(r, 'config.version-type'), type, version);
        assert.equal(fact(r, 'config.version'), versionClass, version);
        assert.equal(cell(r, 'APP_VER'), exported, version);
        assert.equal(fact(r, 'config.profile-pricing'), pricing, version);
    }
});
