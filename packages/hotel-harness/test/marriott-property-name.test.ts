import test from 'node:test';
import assert from 'node:assert/strict';
import {safeMarriottPropertyName, safeMarriottText} from '../../browser-extension/src/hotel/providers/marriott/protocol.js';

// In-flight e50a232 name rule: the public Design Hotels brand suffix is a
// property name, not account membership text. Nothing else is relaxed.
test('only the exact public Design Hotels suffix is admitted in property names', () => {
    assert.equal(safeMarriottPropertyName('Clearwater Hotel, a Member of Design Hotels'), true);
    assert.equal(safeMarriottPropertyName('Clearwater Hotel, a Member of Design Hotels™'), true);
    for (const name of ['Member Lounge Hotel', 'Clearwater Hotel, a Member of Design Hotels, account', 'Clearwater, a member of design hotels club', 'x'.repeat(257)]) assert.equal(safeMarriottPropertyName(name), false, name);
    assert.equal(safeMarriottText('Clearwater Hotel, a Member of Design Hotels', 256), false);
});
