// A hotel page a provider did not open by design (`information: {notRead}`): live 2026-12-22, Marriott's
// Ritz-Carlton cards (MIARZ, MIASB) name their hotel page on www.ritzcarlton.com, which is never opened;
// their room types come from www.marriott.com's own room page.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {unread} from '../src/layers/dispatch.js';
import type {HotelPage} from '../src/layers/reader.js';

const note = 'it is on another website. Address, amenities and policies were not read.';

test('a hotel page not opened by design is read while it lists a selectable room type; an extraction failure stays unread', () => {
    const page = (information: {text: string} | {failure: string} | {notRead: string}, rooms: string[]) => ({status: 'read', amenities: [], information, rooms: rooms.map(name => ({name})), hotel: 'Alpha'}) as HotelPage;
    assert.equal(unread(page({text: 'Valet $60'}, ['King'])), false);
    assert.equal(unread(page({failure: 'the extraction timed out'}, ['King'])), true);
    assert.equal(unread(page({notRead: note}, ['King'])), false);
    // With no room type, or only names that cannot be told apart, the next level has nothing to select.
    assert.equal(unread(page({notRead: note}, [])), true);
    assert.equal(unread(page({notRead: note}, ['King', 'king'])), true);
    assert.equal(unread({status: 'not read', reason: 'page timeout', hotel: 'Alpha'}), true);
});
