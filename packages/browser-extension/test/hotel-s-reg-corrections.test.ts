// S-reg shared connector corrections (P-M-1, P-M-2, S-reg-1 / P-I review finding 3, P-M re-review finding 2).
// Positive and adjacent-negative fixtures against the bundled primitives.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/hotel/connector/contract.js';
import {primitiveFixture, searchURL, catalogHTML, actionId, nodeFrom} from './fixtures/hotel-primitives.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {wireFixtures, owner, id} from './fixtures/hotel-connector-wire.js';
import {buildMarriottDirectResultsUrl} from '../src/hotel/providers/marriott/query.js';

const linked = fixtureDeclarations(new URL('./marriott-rate-link.test.ts', import.meta.url), ['query', 'cashHref', 'rateHref'], {buildMarriottDirectResultsUrl});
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

