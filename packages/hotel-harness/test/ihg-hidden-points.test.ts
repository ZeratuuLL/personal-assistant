// A hidden IHG points read that finds no points button: an undrawn button (Cancel on Chrome's debugging bar)
// is neither the site offering no points nor a changed site. Known reads in, the room's result out.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {RoomPageRead} from '../src/layers/reader.js';
import {ihgPrimitiveHotelRates} from '../src/providers/ihg/primitive/layers.js';
import type {IhgSession} from '../src/providers/ihg/primitive/session.js';

const king = {text: 'King', visible: true, attributes: [{name: 'data-testid', value: 'roomNameTestId'}]};
/** A points-only read of one King room whose page has no points button, in a tab reading `visibilityState`. */
async function pointsRead(visibilityState: 'hidden' | 'visible', visitor: boolean): Promise<RoomPageRead | undefined> {
    const call = async (command: string, params: {path?: {css: string}[]}) => {
        if (command === 'tab.state') return {pending: false, visibilityState};
        assert.equal(command, 'dom.read');
        const rows = params.path![0]!.css.includes('btnPoints') ? [] : [king];
        return {rows, total: rows.length, complete: true};
    };
    const session = {grant: {call}, signal: new AbortController().signal, deadline: Date.now() + 60_000, tab: 'tab-1', hidden: true, ...visitor ? {visitor} : {}} as unknown as IhgSession;
    const out: RoomPageRead[] = [];
    await ihgPrimitiveHotelRates(session, 'document-1', {rooms: [{hotel: {hotel: 'Synthetic Alpha'}, room: {name: 'King'}, verify: []}], payments: ['points']} as never, [0], out);
    return out[0];
}
const undrawn = {status: 'not read', reason: 'points not read: the tab stopped drawing while they were read'};

test('signed out, a missing points button in a tab that stopped drawing leaves the points not read', async () => {
    assert.deepEqual(await pointsRead('hidden', true), undrawn);
});
test('signed in, it leaves them not read too, and the site is not taken for a changed one', async () => {
    assert.deepEqual(await pointsRead('hidden', false), undrawn);
});
test('in a tab that still draws, a missing points button means what it did', async () => {
    const note = 'IHG\'s rates page, read signed out, offered no points option for this room.';
    assert.deepEqual(await pointsRead('visible', true), {status: 'read', summary: '0 rates listed.', features: [], rates: [], verified: [], points_note: note});
    await assert.rejects(pointsRead('visible', false), {code: 'SITE_CHANGED', step: 'ihg-layer-points-mode'});
});
