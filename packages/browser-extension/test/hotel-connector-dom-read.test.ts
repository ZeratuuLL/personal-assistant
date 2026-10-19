import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, searchURL} from './fixtures/hotel-primitives.js';

const html = `<title>Hotels in Miami</title><h1>Find hotels</h1><h2 data-testid="results-count">1 - 2 of 2 Results</h2>
<div data-testid="property-card-1" class="property-card">Public Miami Hotel</div>
<form><input type="password" name="pw" value="pw-marker" data-secret="pw-data">
<input type="text" name="cardNumber" value="4111111111111111" data-x="card-data">
<input type="text" autocomplete="cc-csc" value="cvc-marker"><input type="hidden" name="state" value="hidden-marker" data-h="hidden-data">
<textarea name="payment-note">payment-marker</textarea><input type="text" name="destination" value="Miami" data-kind="dest"></form>`;

test('dom.read returns the requested text, tags and attributes and blanks secret controls', async t => {
    const f = primitiveFixture({html, href: searchURL}); t.after(f.close); const document = await f.pin();
    const view = await f.execute('dom.read', {document, selector: 'title,h1,h2,h3,[data-testid]', fields: ['text', 'tag', 'attributes', 'count'], attributeNames: ['data-testid', 'class']});
    assert.equal(view.total, 4);
    assert.deepEqual(view.rows.map((r: any) => [r.tag, r.text]), [['title', 'Hotels in Miami'], ['h1', 'Find hotels'], ['h2', '1 - 2 of 2 Results'], ['div', 'Public Miami Hotel']]);
    assert.deepEqual(view.rows[3].attributes, [{name: 'data-testid', value: 'property-card-1'}, {name: 'class', value: 'property-card'}]);
    assert.equal(view.rows[0].node, undefined);
    const limited = await f.execute('dom.read', {document, selector: 'h1,h2', fields: ['count', 'node'], limit: 1});
    assert.equal(limited.total, 2); assert.equal(limited.rows.length, 1); assert.equal(limited.complete, false); assert.equal(limited.rows[0].node.kind, 'node');
    const controls = await f.execute('dom.read', {document, selector: 'input,textarea', fields: ['text', 'attributes'], attributeNames: ['name', 'value', 'data-secret', 'data-x', 'data-h', 'data-kind']});
    assert.equal(controls.rows.length, 6);
    const text = JSON.stringify(controls);
    for (const marker of ['pw-marker', 'pw-data', '4111111111111111', 'card-data', 'cvc-marker', 'hidden-marker', 'hidden-data', 'payment-marker']) assert.doesNotMatch(text, new RegExp(marker));
    assert.deepEqual(controls.rows[5].attributes, [{name: 'name', value: 'destination'}, {name: 'value', value: 'Miami'}, {name: 'data-kind', value: 'dest'}]);
    assert.deepEqual((await f.execute('dom.read', {document, selector: '[data-testid]', fields: ['count']})).rows, []);
    await assert.rejects(f.execute('dom.read', {document, selector: 'h1[', fields: ['text']}), (e: any) => e.code === 'invalid-input');
});
