// S-reg shared connector corrections (P-M-1, P-M-2, S-reg-1 / P-I review finding 3, P-M re-review finding 2).
// Positive and adjacent-negative fixtures against the bundled primitives.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/hotel/connector/contract.js';
import {primitiveFixture, searchURL, catalogHTML, actionId, nodeFrom} from './fixtures/hotel-primitives.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {wireFixtures, owner, id} from './fixtures/hotel-connector-wire.js';
import {buildMarriottDirectResultsUrl} from '../src/hotel/providers/marriott/query.js';

const linked = fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-rate-link.ts', import.meta.url), ['query', 'cashHref', 'rateHref'], {buildMarriottDirectResultsUrl});
const goTo = '<button>Go To Details opens in New window</button>';
const links = (href = linked.rateHref) => `<a href="${href}">237 USD / Night</a><a href="${href}">View Rates</a>`;
const card = (nameRow: string, content = links(), extra = '') => `<article ${extra}><div>${nameRow}</div><div>${content}</div></article>`;
const context = {kind: 'marriott-rate' as const, hotel: 'JW Marriott Miami', amount: 237};

async function rateRows(t: test.TestContext, html: string) {
    const f = primitiveFixture({href: linked.cashHref, html}); t.after(f.close); const document = await f.pin();
    return (await f.execute('document.extract', {document, authority: 'marriott.rate-link', selectors: ['a'], fields: ['text', 'node'], context})).rows;
}

test('P-M-1 the public "Go To Details opens in New window" button is not counted as a hotel name', async t => {
    const name = '<button>JW Marriott Miami</button>';
    const rows = await rateRows(t, card(name + goTo));
    assert.equal(rows.length, 1); assert.equal(rows[0].text, 'View Rates');
    assert.equal((await rateRows(t, card(name))).length, 1, 'card without the label is unchanged');
});

test('P-M-1 adjacent negatives: other labels, ambiguity, sensitive/history and booking exclusions still fail closed', async t => {
    const name = '<button>JW Marriott Miami</button>';
    for (const [label, html] of [
        ['inexact label still counts as a name', card(name + '<button>Go To Details</button>')],
        ['a typed Go To Details button is not a name and changes nothing', card(name + '<button type="button">Go To Details opens in New window</button><button>Other Hotel</button>')],
        ['second real name in the container', card(name + goTo + '<button>Other Hotel</button>')],
        ['two cards with the same hotel name', card(name + goTo) + card(name + goTo)],
        ['label alone never names the hotel', card(goTo)],
        ['history link', card(name + goTo, `<a href="${linked.rateHref}" data-testid="recent-stays">237 USD / Night</a>`)],
        ['sensitive sibling', card(name + goTo, links() + '<input type="password">')],
        ['booking target', card(name + goTo, links('https://www.marriott.com/reservation/book.mi?propertyCode=MIAJW'))],
        ['wrong hotel', card('<button>Other Hotel</button>' + goTo)],
    ] as const) assert.equal((await rateRows(t, html)).length, 0, label);
});

const pagination = (active: string, next: string, extra = '') => `<div class="shop-pagination">${active}${extra}${next}</div>`;
const activeItem = (n: string) => `<span class="shop-pagination-item active t-label-s">${n}</span>`;
async function pageRows(t: test.TestContext, href: string, html: string) {
    const f = primitiveFixture({href, html: catalogHTML + html}); t.after(f.close); const document = await f.pin();
    return {f, document, rows: (await f.execute('document.extract', {document, authority: 'marriott.pagination', selectors: ['[aria-label="NextPage"]'], fields: ['node']})).rows};
}

test('P-M-2 numbered-fragment pages #/1/ -> #/2/ -> #/3/ keep the query and read and click NextPage without interpreting the fragment', async t => {
    for (const [hash, active, next] of [['#/1/', '1', '#/2/'], ['#/2/', '2', '#/3/'], ['#/3/', '3', '#/4/']] as const) {
        const {rows} = await pageRows(t, searchURL + hash, pagination(activeItem(active), `<a aria-label="NextPage" href="${next}">Next</a>`));
        assert.equal(rows.length, 1, hash);
    }
    for (const next of [`<a aria-label="NextPage" href="${searchURL}">Next</a>`, `<a aria-label="NextPage" href="${searchURL}#/3/">Next</a>`, `<a aria-label="NextPage" href="">Next</a>`, '<button type="button" aria-label="NextPage">Next</button>']) {
        const {rows} = await pageRows(t, searchURL + '#/2/', pagination(activeItem('2'), next));
        assert.equal(rows.length, 1, next);
    }
    const {f, document, rows} = await pageRows(t, searchURL + '#/2/', pagination(activeItem('2'), '<a aria-label="NextPage" href="#/3/">Next</a>'));
    let clicks = 0; f.win.document.querySelector('[aria-label="NextPage"]')!.addEventListener('click', event => { clicks++; event.preventDefault(); });
    await f.execute('public.click', {document, node: nodeFrom({rows}), authority: 'marriott.pagination', actionId: actionId(), guards: []});
    assert.equal(clicks, 1);
});

test('P-M-2 query pages are unchanged: page=N+1 links still pass and the active page must equal ?page ?? 1', async t => {
    assert.equal((await pageRows(t, searchURL, pagination(activeItem('1'), `<a aria-label="NextPage" href="${searchURL}&page=2">Next</a>`))).rows.length, 1);
    assert.equal((await pageRows(t, searchURL + '&page=2', pagination(activeItem('2'), `<a aria-label="NextPage" href="${searchURL}&page=3">Next</a>`))).rows.length, 1);
    assert.equal((await pageRows(t, searchURL, pagination(activeItem('2'), `<a aria-label="NextPage" href="${searchURL}&page=3">Next</a>`))).rows.length, 0, 'active 2 without page key or fragment');
});

test('P-M-2 adjacent negatives: explicit ?page mismatch, two active items, unregistered fragments and foreign or altered NextPage targets', async t => {
    const next = '<a aria-label="NextPage" href="#/3/">Next</a>';
    for (const [label, href, html] of [
        ['explicit ?page disagrees with the active item', searchURL + '&page=1#/2/', pagination(activeItem('2'), next)],
        ['two active items', searchURL + '#/2/', pagination(activeItem('2'), next, activeItem('3'))],
        ['two pagination roots', searchURL + '#/2/', pagination(activeItem('2'), next) + pagination('', '')],
        ['non-numeric active item', searchURL + '#/2/', pagination(activeItem('two'), next)],
        ['foreign path', searchURL + '#/2/', pagination(activeItem('2'), '<a aria-label="NextPage" href="/account/delete#/3/">Next</a>')],
        ['changed query', searchURL + '#/2/', pagination(activeItem('2'), `<a aria-label="NextPage" href="${searchURL.replace('Miami', 'Orlando')}#/3/">Next</a>`)],
        ['page key with fragment', searchURL + '#/2/', pagination(activeItem('2'), `<a aria-label="NextPage" href="${searchURL}&page=3#/3/">Next</a>`)],
        ['unregistered target fragment', searchURL + '#/2/', pagination(activeItem('2'), '<a aria-label="NextPage" href="#delete">Next</a>')],
        ['new-window target', searchURL + '#/2/', pagination(activeItem('2'), '<a aria-label="NextPage" href="#/3/" target="_blank">Next</a>')],
        ['submit control', searchURL + '#/2/', pagination(activeItem('2'), '<button type="submit" aria-label="NextPage">Next</button>')],
    ] as const) assert.equal((await pageRows(t, href, html)).rows.length, 0, label);
    // An unregistered fragment is not a registered marriott.search document at all.
    for (const hash of ['#/2', '#page2']) await assert.rejects(pageRows(t, searchURL + hash, pagination(activeItem('2'), next)), (e: any) => e.code === 'unauthorized-origin', hash);
});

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
