import assert from 'node:assert/strict';
import test from 'node:test';
import {parseRecoveryRoute, recoveryRouteArguments, validRecoveryRoute} from '../src/recovery-route.js';

test('route flags preserve legacy calls and round-trip only supported explicit routes', () => {
  for (const source of ['delta', 'united', 'ihg', 'hilton']) {
    assert.equal(parseRecoveryRoute(source, []), undefined);
    assert.deepEqual(recoveryRouteArguments(source), []);
  }
  for (const [source, browser] of [['delta', 'chrome'], ['united', 'chrome']] as const) {
    for (const humanPolicy of ['allow', 'after-password'] as const) {
      const route = {browser, humanPolicy};
      assert.deepEqual(parseRecoveryRoute(source, recoveryRouteArguments(source, route)), route);
      assert.deepEqual(parseRecoveryRoute(source, ['--human-policy', humanPolicy, '--browser', browser]), route);
    }
  }
});

test('Alaska has one implied route, the everyday Chrome with hand-off allowed, and takes no flags', () => {
  const implied = {browser: 'chrome', humanPolicy: 'allow'};
  assert.deepEqual(parseRecoveryRoute('alaska', []), implied);
  assert.deepEqual(recoveryRouteArguments('alaska'), []);
  assert.deepEqual(recoveryRouteArguments('alaska', implied as never), []);
  assert.equal(validRecoveryRoute('alaska', implied), true);
  assert.equal(validRecoveryRoute('alaska', {browser: 'chrome', humanPolicy: 'after-password'}), false);
  assert.equal(validRecoveryRoute('alaska', {browser: 'firefox', humanPolicy: 'allow'}), false);
  assert.throws(() => recoveryRouteArguments('alaska', {browser: 'chrome', humanPolicy: 'after-password'}));
});
