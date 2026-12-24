// Live real-par10 (796ea54a): IHG open listed 17 room types from the cash page while the points page showed
// 19 (Classic Room, 1 King and 2 Queen Classic Partial Bay View were points-only), with no coverage note.
import assert from 'node:assert/strict';
import test from 'node:test';
import {ihgOpenCoverage, pointsOnlyRoomsLine} from '../src/providers/ihg/primitive/layers.js';

test('IHG open says points-only room types are not listed when points are requested', () => {
    assert.equal(ihgOpenCoverage(['points']), pointsOnlyRoomsLine);
    assert.equal(ihgOpenCoverage(['cash', 'cash_points']), pointsOnlyRoomsLine);
    assert.equal(ihgOpenCoverage(['cash']), undefined);
});
