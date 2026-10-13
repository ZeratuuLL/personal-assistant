import assert from 'node:assert/strict';
import test from 'node:test';
import {hiltonPropertyCodePattern, validHiltonNativePriceInput} from '../src/hotel/providers/hilton/protocol.js';

const input = {ctyhocn: 'MIABVHX', checkIn: '2026-11-23', checkOut: '2026-11-26', occupancy: [{adults: 2, childAges: []}], currency: 'USD', payments: ['cash']};
test('hyphenated Hilton property codes are accepted at the catalog and native input grammar', () => {
    for (const code of ['MIABVHX', 'LION-HF', 'CTAC-DT']) assert.equal(hiltonPropertyCodePattern.test(code), true, code);
    assert.equal(validHiltonNativePriceInput({...input, ctyhocn: 'LION-HF'}), true);
    for (const code of ['lion-hf', '-IONHF', 'LIONH-', 'LI-H', 'LION_HF']) {
        assert.equal(hiltonPropertyCodePattern.test(code), false, code);
        assert.equal(validHiltonNativePriceInput({...input, ctyhocn: code}), false, code);
    }
    assert.equal(hiltonPropertyCodePattern.test('LIONHFXYZ'), false);
});
