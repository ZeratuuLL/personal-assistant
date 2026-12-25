import assert from 'node:assert/strict';
import test from 'node:test';
import {frontTurns, type FrontTurn} from '../../domain_api/front-turn.js';
import {frontTurn, stoppedDrawing} from '../src/providers/marriott/layers.js';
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

test('only a hidden operation\'s tab is sampled after a read, and only a tab that reads hidden stopped drawing', async () => {
    const asked: string[] = [], tab = {kind: 'tab', id: 'tab-1'} as Parameters<typeof stoppedDrawing>[1];
    const after = (hidden: boolean, state: 'visible' | 'hidden' | 'unknown') =>
        stoppedDrawing({op: marriottOperation({check: () => {}, hidden}), visibility: async () => { asked.push(state); return state; }}, tab);
    assert.deepEqual([await after(true, 'hidden'), await after(true, 'visible'), await after(true, 'unknown')], [true, false, false]);
    assert.equal(await after(false, 'hidden'), false);
    assert.deepEqual(asked, ['hidden', 'visible', 'unknown']);
});
