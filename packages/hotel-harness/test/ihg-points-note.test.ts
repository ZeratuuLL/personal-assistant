// A7 (integration review): signed out, a rates page without the points mode was said twice, once in the
// room's summary and once in dispatch's points note. The page's own reason is now the room's points
// note alone. Known input -> output on the pair results.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {Rate, RoomPageRead, RoomType} from '../src/layers/reader.js';
import {ihgPairResults} from '../src/providers/ihg/parse.js';

const rate: Rate = {label: 'Best Flexible', amount: {amount: '300', unit: 'USD per night', label: 'as listed'}, payment: 'cash'};
const king = {name: 'King', features: []} as unknown as RoomType;
const input = {rooms: [{hotel: {hotel: 'Synthetic Alpha'}, room: {name: 'King'}, verify: []}]} as never;

test('IHG signed out without a points mode: the page\'s reason is the room\'s points note, not part of its summary', () => {
    const note = 'IHG\'s rates page, read signed out, offered no points option for this room.';
    const out: RoomPageRead[] = [];
    ihgPairResults(input, [0], {listed: [king], cash: new Map([[0, {rates: [rate], verified: []}]]), points: new Map(), pointsNote: note, late: new Set(), timeoutReasons: new Map()}, out);
    const read = out[0] as Extract<RoomPageRead, {status: 'read'}>;
    assert.deepEqual([read.summary, read.points_note], ['1 rate listed; from 300 USD per night.', note]);
    const signedIn: RoomPageRead[] = [];
    ihgPairResults(input, [0], {listed: [king], cash: new Map([[0, {rates: [rate], verified: []}]]), points: new Map(), noReward: 'no Reward Nights shown', late: new Set(), timeoutReasons: new Map()}, signedIn);
    const member = signedIn[0] as Extract<RoomPageRead, {status: 'read'}>;
    assert.deepEqual([member.summary, member.points_note], ['1 rate listed; from 300 USD per night. Points: no Reward Nights shown', undefined]);
});
