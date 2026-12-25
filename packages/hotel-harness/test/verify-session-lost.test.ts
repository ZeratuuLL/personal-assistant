// A verify builds on the rates a signed-in read listed. When its sign-in then fails, the provider's work
// reruns signed out: the listing must not come back, or be saved, as a visitor's.
import assert from 'node:assert/strict';
import test from 'node:test';
import {InvocationAuth} from '../src/connector/recovery.js';
import {listedSignedIn, readRooms, savable} from '../src/layers/dispatch.js';
import type {LayerReader, Rate} from '../src/layers/reader.js';
import {layerQuery} from './fixtures/layers.js';

const rate = (label: string, amount: string): Rate => ({label, amount: {amount, unit: 'USD', label: 'as listed'}});
const member = rate('Member rate', '100'), visitor = rate('Standard rate', '120'), since = '2099-01-01T00:00:00.000Z';
const listed = {status: 'read' as const, summary: '1 rate', features: [], rates: [member], verified: []};
const pair = {hotel: {status: 'read' as const, hotel: 'Alpha', amenities: [], information: {text: ''}, rooms: []}, room: {label: 'King', item: {name: 'King'}},
    verify: [{label: 'Member rate', item: member}], listed, since};
const input = {query: layerQuery, payments: layerQuery.payments};
/** As every provider does: a saved listing is returned with its verified lines, else the rates are read. */
const reader = (before: () => void) => ({rooms: async (asked: Parameters<LayerReader['rooms']>[0]) => {
    before();
    return asked.rooms.map(room => room.listed ? {...room.listed, verified: room.verify.map(() => 'verified')} : {...listed, rates: [visitor], verified: []});
}}) as unknown as LayerReader;
const request = (profile?: string) => ({command: 'rooms' as const, source: 'hilton' as const, ...profile ? {profile} : {}, ...input, rooms: [{hotel: 'Alpha', room: 'King', verify: ['Member rate']}]});

test('a verify whose sign-in fails returns the visitor\'s own rates and is not saved', async () => {
    const invocation = new InvocationAuth({fallback: true});
    const pages = await readRooms(reader(() => invocation.markSignInFailed('timed_out')), {...input, profile: 'personal'}, [pair], {invocation});
    assert.deepEqual(pages, [{status: 'read', summary: '1 rate', features: [], rates: [visitor], verified: [listedSignedIn], hotel: 'Alpha', room: 'King', verify: ['Member rate']}]);
    assert.equal(savable(request('personal'), pages), undefined);
});

test('a verify in the session of its listing keeps the listed rates, signed in or as a visitor', async () => {
    for (const [profile, invocation] of [['personal', new InvocationAuth({fallback: true})], [undefined, new InvocationAuth({noProfile: true})]] as const) {
        const pages = await readRooms(reader(() => invocation.markSignedIn()), {...input, ...profile ? {profile} : {}}, [pair], {invocation});
        assert.deepEqual(pages, [{...listed, verified: ['verified'], hotel: 'Alpha', room: 'King', verify: ['Member rate'], listedAt: since}]);
        assert.deepEqual(savable(request(profile), pages), {request: request(profile), result: pages});
    }
});
