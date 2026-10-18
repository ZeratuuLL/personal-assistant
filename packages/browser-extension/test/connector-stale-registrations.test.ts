// C0b finding F6: the registry no longer carries authority the implementation
// never used. Each removal proves the emitted output is unchanged (by running the
// actual primitive with the removed registration restored) and that the removed
// authority is now refused at the reply/command boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/hotel/connector/contract.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';
import {publicPathAllowed, type EndpointClass} from '../src/hotel/connector/policy-schema.js';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';
import {owner, id, handle} from './fixtures/hotel-connector-wire.js';

const command = (method: c.Method, params: unknown): c.Command => ({protocol: 1, requestId: id, owner, method, deadline: 1000000, params});
const context = (method: c.Method, provider: 'ihg' | 'marriott'): c.ValidationContext => ({capabilities: c.connectorCapabilities, provider, now: 10000, operationDeadline: 1000000, owner, lane: c.methods[method].lane, lease: c.methods[method].lease});
const reply = (method: c.Method, result: unknown) => ({protocol: 1, requestId: id, owner, method, ok: true as const, result});


const redirectInput = {path: 'hotelsearchresults', destination: 'Miami', localeCode: 'en', regionCode: 'us', brandCode: '6c', checkInDate: '3', checkInMonthYear: '102026', checkOutDate: '5', checkOutMonthYear: '102026', numberOfAdults: '2', numberOfChildren: '0', numberOfRooms: '1', rateCode: '6CBARC', qRtP: '6CBARC', corporateNumber: '', _pmid: '', radius: '30', brands: '', sortOrder: ''};
const redirectHref = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&qCiD=03&qCoD=5&qCiMy=102026&qCoMy=102026&qAdlt=2&qChld=0&qRms=1&qRtP=6CBARC';
/** Capture ihg.redirect; `restore` temporarily registers redirectURL as a public path again. */
async function redirectCapture(restore: boolean, body: unknown) {
    const rule = endpoints['ihg.redirect'] as {projection: EndpointClass['projection']}, original = rule.projection;
    if (restore) rule.projection = {...original, publicPaths: ['redirectURL'], privatePaths: []};
    try {
        const f = primitiveFixture({provider: 'ihg', href: 'https://www.ihg.com/', html: ''});
        const document = await f.pin();
        f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}");
        f.win.fetch = async () => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});
        const capture = await f.execute('fetch.read', {document, endpoint: 'ihg.redirect', input: redirectInput, salt});
        const url = await f.execute('url.observe', {document, source: 'ihg.redirect', result: capture.result}).then(target => ({...target, document: undefined, url: undefined}), error => ({error: String(error.code ?? error)}));
        return {observation: {...capture, result: undefined, capturedAt: undefined}, url};
    } finally { rule.projection = original; }
}

test('F6: ihg.redirect redirectURL is a private capture; emitted output is unchanged and a public redirectURL is refused', async () => {
    const projection = endpoints['ihg.redirect'].projection;
    assert.deepEqual([projection.publicPaths, projection.privatePaths], [[], ['redirectURL']]);
    for (const body of [{redirectURL: redirectHref}, {redirectURL: 'not-a-url'}, {redirectURL: null}, {}]) {
        const current = await redirectCapture(false, body), restored = await redirectCapture(true, body);
        assert.deepEqual(current, restored, JSON.stringify(body));
        assert.deepEqual(current.observation.public, []);
    }
    assert.equal((await redirectCapture(false, {redirectURL: redirectHref})).url.public.find((v: any) => v.key === 'qDest')?.value, 'Miami');
    assert.deepEqual((await redirectCapture(false, {redirectURL: 'not-a-url'})).url, {error: 'guard-failed'});
    const request = command('fetch.read', {document: handle('document'), salt, endpoint: 'ihg.redirect', input: redirectInput});
    const observation = (cells: unknown[]) => ({result: handle('private-result'), capturedAt: 10001, salt, structure: [], public: cells, identities: [], facts: [], complete: true, limit: null});
    assert.equal(c.replyMatchesCommand(reply('fetch.read', observation([])), request), true);
    for (const value of ['private-looking-location', 'hotel-search', 'Miami']) assert.equal(c.replyMatchesCommand(reply('fetch.read', observation([{path: ['redirectURL'], value}])), request), false, value);
    assert.equal(publicPathAllowed(projection, ['redirectURL']), false);
    assert.deepEqual(c.validateCommand(command('fetch.read', {document: handle('document'), salt, endpoint: 'ihg.redirect', input: redirectInput, publicPaths: [['redirectURL']]}), context('fetch.read', 'ihg')), {ok: false, code: 'unauthorized-projection'});
    assert.equal(c.validateCommand(command('fetch.read', {document: handle('document'), salt, endpoint: 'ihg.redirect', input: redirectInput}), context('fetch.read', 'ihg')).ok, true);
});
