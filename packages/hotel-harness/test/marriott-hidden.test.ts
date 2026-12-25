import assert from 'node:assert/strict';
import test from 'node:test';
import {frontTurns, type FrontTurn} from '../../domain_api/front-turn.js';
import {frontTurn, stoppedDrawing, unlistedRoom} from '../src/providers/marriott/layers.js';
import {marriottOperation} from '../src/providers/marriott/primitive-operation.js';

test('a hidden Marriott operation asks for no front turn and holds none; any other takes one as before', async () => {
    const held: FrontTurn = {got: true, cause: 'got', waitedMs: 0, until: 1, held: () => true, release: async () => {}};
    const take = frontTurns.take, asked: string[] = [];
    frontTurns.take = async call => { asked.push(call.operation); return held; };
    try {
        const turnOf = (mode: {hidden?: boolean}) => frontTurn({op: marriottOperation({check: () => {}, ...mode})}, 'search');
        const hidden = await turnOf({hidden: true});
        assert.deepEqual([hidden.got, hidden.held(), hidden.until, asked], [false, false, 0, []]);
        assert.equal(await turnOf({hidden: false}), held);
        assert.equal(await turnOf({}), held);
        assert.deepEqual(asked, ['search', 'search']);
    } finally { frontTurns.take = take; }
});

test('only a hidden operation\'s tab is sampled after a read, within its page step, and only one that reads hidden stopped drawing', async () => {
    const asked: number[] = [], tab = {kind: 'tab', id: 'tab-1'} as Parameters<typeof stoppedDrawing>[1];
    const after = (hidden: boolean, state: 'visible' | 'hidden' | 'unknown', left = 5000) =>
        stoppedDrawing({op: marriottOperation({check: () => {}, hidden}), stepEnd: Date.now() + left, visibility: async (_tab, ms) => { asked.push(ms); return state; }}, tab);
    assert.deepEqual([await after(true, 'hidden'), await after(true, 'visible'), await after(true, 'unknown')], [true, false, false]);
    assert.deepEqual(asked.splice(0), [1000, 1000, 1000]);
    assert.equal(await after(false, 'hidden'), false);
    assert.equal(await after(true, 'hidden', 0), false);
    assert.deepEqual(asked, []);
    assert.equal(await after(true, 'hidden', 400), true);
    assert.ok(asked[0]! <= 400);
});

test('a room missing from the modes read is no longer listed only when no mode was left unread', () => {
    const listed = ['Guest room, 1 King'], stopped = 'the room page\'s tab stopped drawing while it was read';
    assert.deepEqual(unlistedRoom(listed, false, undefined, new Map()), {status: 'no longer listed', listed});
    assert.deepEqual(unlistedRoom(listed, false, undefined, new Map([['points', stopped]])), {status: 'not read', reason: stopped});
    assert.deepEqual(unlistedRoom([], false, undefined, new Map()), {status: 'not read', reason: 'the room page listed no room cards'});
    const late = unlistedRoom(listed, true, undefined, new Map([['points', stopped]]));
    assert.ok(late.status === 'not read' && late.timedOut && late.reason !== stopped);
    assert.deepEqual(unlistedRoom(listed, false, {named: 8, cards: 10, cut: false}, new Map()), {status: 'not read', reason: 'the room page showed 8 of its 10 room cards by name, and this room was not among them'});
});
