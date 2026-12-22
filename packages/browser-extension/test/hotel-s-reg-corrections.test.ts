// S-reg shared connector corrections (P-M-1, P-M-2, S-reg-1 / P-I review finding 3, P-M re-review finding 2).
// Positive and adjacent-negative fixtures against the bundled primitives.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/hotel/connector/contract.js';
import {primitiveFixture, catalogHTML} from './fixtures/hotel-primitives.js';
import {wireFixtures, owner, id} from './fixtures/hotel-connector-wire.js';

const fetchCommand = (endpoint: string, timeoutMs?: number): c.Command => ({protocol: 1, requestId: id, owner, method: 'fetch.read', deadline: 1000000, ...(timeoutMs === undefined ? {} : {timeoutMs}), params: {...wireFixtures['fetch.read'].params as object, endpoint}});

test('S-reg fetch.read maximum timeout is 70000 ms with the default unchanged; ihg.offers resolves 70000 while other endpoints stay at 30000', () => {
    assert.equal(c.methods['fetch.read'].defaultTimeoutMs, 20000);
    assert.equal(c.methods['fetch.read'].maxTimeoutMs, 70000);
    const ctx: c.ValidationContext = {capabilities: c.connectorCapabilities, provider: 'marriott', now: 10000, operationDeadline: 1000000, owner, lane: 'ordinary', lease: 'site-sequence'};
    assert.equal(c.validateCommand(fetchCommand('marriott.identity', 70000), ctx).ok, true);
    assert.equal(c.validateCommand(fetchCommand('marriott.identity', 70001), ctx).ok, false);
    assert.equal(c.resolveLimits(fetchCommand('ihg.offers', 70000)).timeoutMs, 70000);
    assert.equal(c.resolveLimits(fetchCommand('ihg.offers', 70001)).timeoutMs, 70000);
    assert.equal(c.resolveLimits(fetchCommand('ihg.offers')).timeoutMs, 20000, 'ihg.offers default unchanged');
    for (const [endpoint, defaultMs] of [['marriott.identity', 20000], ['ihg.destinations', 20000], ['ihg.catalog', 20000], ['hilton.rooms', 15000]] as const) {
        assert.equal(c.resolveLimits(fetchCommand(endpoint, 70000)).timeoutMs, 30000, endpoint);
        assert.equal(c.resolveLimits(fetchCommand(endpoint)).timeoutMs, defaultMs, endpoint);
    }
});

const designName = 'Clearwater Hotel, a Member of Design Hotels';
async function catalogTexts(t: test.TestContext, inner: string): Promise<string[]> {
    const html = catalogHTML.replace('<h2>Public Miami Hotel</h2>', `<h2>Public Miami Hotel</h2>${inner}`);
    const f = primitiveFixture({html}); t.after(f.close); const document = await f.pin();
    return (await f.execute('document.extract', {document, authority: 'marriott.catalog', selectors: ['button', 'div', 'section', 'span'], fields: ['text']})).rows.map((r: any) => r.text as string);
}

test('S-reg item 4 the observed Design Hotels property-name button stays public', async t => {
    for (const html of [
        `<button aria-label="${designName}">${designName}</button>`,
        `<button aria-label="${designName}™">${designName}™</button>`,
        `<button aria-label="${designName}">Clearwater Hotel</button>`,
        `<button aria-label="${designName}">\n  ${designName}\n</button>`,
    ]) assert.ok((await catalogTexts(t, html)).some(v => v.includes('Clearwater Hotel')), html);
    assert.ok((await catalogTexts(t, `<button>${designName}</button>`)).includes(designName), 'without aria-label unchanged');
});

test('S-reg item 4 adjacent negatives: member controls, their descendants and member and account regions stay private', async t => {
    for (const [label, inner, canary] of [
        ['review: typed member button with a balance descendant', '<button type="button" aria-label="Alice, a Member of Marriott Bonvoy"><span>Balance 42000 points</span></button>', 'Balance 42000'],
        ['review: typeless member button label', '<button aria-label="Alice, a Member of Marriott Bonvoy">Alice</button>', 'Alice'],
        ['member suffix with a tail', '<button type="button" aria-label="Alice, a Member of Marriott Bonvoy since 2018"><span>Balance 42000 points</span></button>', 'Balance 42000'],
        ['typed Design Hotels button', `<button type="button" aria-label="${designName}">${designName}</button>`, 'Clearwater'],
        ['Design Hotels button with an element descendant', `<button aria-label="${designName}"><span>Balance 42000 points</span></button>`, 'Balance 42000'],
        ['Design Hotels button with a mixed descendant', `<button aria-label="${designName}">${designName}<span>Balance 42000 points</span></button>`, 'Balance 42000'],
        ['aria-label differs from the visible text', `<button aria-label="${designName}">Alice</button>`, 'Alice'],
        ['suffix not at the end', `<button aria-label="${designName} since 2018">${designName} since 2018</button>`, 'Clearwater'],
        ['review 2: member prefix before the suffix', '<button aria-label="Alice member balance 42000 points, a Member of Design Hotels">Alice member balance 42000 points</button>', 'balance 42000'],
        ['review 2: account prefix before the suffix', '<button aria-label="Alice account balance 42000 points, a Member of Design Hotels">Alice account balance 42000 points</button>', 'balance 42000'],
        ['review 2: loyalty prefix before the suffix', '<button aria-label="Alice loyalty balance 42000 points, a Member of Design Hotels">Alice loyalty balance 42000 points</button>', 'balance 42000'],
        ['camel-case private prefix before the suffix', '<button aria-label="AliceAccount balance 42000 points, a Member of Design Hotels">AliceAccount balance 42000 points</button>', 'balance 42000'],
        ['member class region', '<section class="member-benefits"><span>canary-member-region</span></section>', 'canary-member-region'],
        ['member class ancestor of the Design Hotels button', `<section class="member-area"><button aria-label="${designName}">${designName}</button></section>`, 'Clearwater'],
        ['member aria-label on a button', '<button aria-label="Member account">canary-member-button</button>', 'canary-member-button'],
        ['suffix phrase on a non-button region', `<div aria-label="${designName}"><span>canary-div-region</span></div>`, 'canary-div-region'],
        ['non-button member region', '<div aria-label="Alice, a Member of Marriott Bonvoy"><span>Balance 42000 points</span></div>', 'Balance 42000'],
        ['suffix plus a member class on the button', `<button class="member-area" aria-label="${designName}">${designName}</button>`, 'Clearwater'],
        ['suffix plus a member data-testid on the button', `<button data-testid="memberPanel" aria-label="${designName}">${designName}</button>`, 'Clearwater'],
        ['member without the suffix shape', '<button aria-label="Clearwater Hotel member rates">canary-member-rates</button>', 'canary-member-rates'],
        ['account region', '<div id="account"><span>canary-account-region</span></div>', 'canary-account-region'],
    ] as const) assert.ok(!(await catalogTexts(t, inner)).some(v => v.includes(canary)), label);
});
