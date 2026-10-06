import assert from 'node:assert/strict';
import test from 'node:test';
import {hyattBootstrapArguments, parseRecoveryRoute, parseWorkerArguments, recoveryRouteArguments, validPasswordSubmission, validRecoveryRoute} from '../src/recovery-route.js';

test('route flags preserve legacy calls and round-trip only supported explicit routes', () => {
  for (const source of ['alaska', 'delta', 'united', 'ihg', 'hilton']) {
    assert.equal(parseRecoveryRoute(source, []), undefined);
    assert.deepEqual(recoveryRouteArguments(source), []);
  }
  for (const [source, browser] of [['delta', 'firefox'], ['delta', 'chrome'], ['united', 'chrome']] as const) {
    for (const humanPolicy of ['allow', 'after-password'] as const) {
      const route = {browser, humanPolicy};
      assert.deepEqual(parseRecoveryRoute(source, recoveryRouteArguments(source, route)), route);
      assert.deepEqual(parseRecoveryRoute(source, ['--human-policy', humanPolicy, '--browser', browser]), route);
    }
  }
});

test('partial, repeated, malformed and wrong-source flags cannot select a route', () => {
  for (const source of ['alaska', 'ihg', 'hilton', 'Delta']) {
    assert.throws(() => parseRecoveryRoute(source, ['--browser', 'chrome', '--human-policy', 'allow']));
  }
  for (const args of [
    ['--browser', 'firefox', '--human-policy', 'allow'],
    ['--browser', 'chrome'], ['--human-policy', 'allow'],
    ['--browser', 'chrome', '--browser', 'chrome'],
    ['--browser', 'chrome', '--human-policy', 'allow', 'extra'],
    ['--browser', 'webkit', '--human-policy', 'allow'],
    ['--browser', 'chrome', '--human-policy', 'never'],
    ['--browser', 'chrome', '--profile', 'other'],
  ]) assert.throws(() => parseRecoveryRoute('united', args));
  assert.equal(validRecoveryRoute('delta', {browser: ['firefox'], humanPolicy: 'allow'}), false);
  assert.equal(validRecoveryRoute('delta', {browser: 'firefox', humanPolicy: 'allow', extra: true}), false);
});

test('worker arguments reject excluded Hyatt and keep supported routes unchanged', () => {
  assert.throws(() => parseWorkerArguments('hyatt', []),/unsupported-source/);
  assert.throws(() => parseWorkerArguments('hyatt', [...hyattBootstrapArguments]),/unsupported-source/);
  for (const args of [
    ['--hyatt-account'], ['--hyatt-account', 'bound'], ['--hyatt-account', 'Bootstrap'], ['bootstrap', '--hyatt-account'],
    ['--hyatt-account', 'bootstrap', '--hyatt-account', 'bootstrap'], ['--hyatt-account', 'bootstrap', 'extra'],
    ['--browser', 'chrome', '--human-policy', 'allow'],
  ]) assert.throws(() => parseWorkerArguments('hyatt', args));
  for (const source of ['alaska', 'delta', 'united', 'hilton', 'ihg', 'marriott']) {
    assert.deepEqual(parseWorkerArguments(source, []), {});
    assert.throws(() => parseWorkerArguments(source, [...hyattBootstrapArguments]));
  }
  assert.deepEqual(parseWorkerArguments('delta', ['--browser', 'firefox', '--human-policy', 'allow']), {route: {browser: 'firefox', humanPolicy: 'allow'}});
  assert.throws(() => parseWorkerArguments('delta', ['--browser', 'chrome', '--human-policy', 'allow', ...hyattBootstrapArguments]));
});

test('submission uncertainty is explicit and cannot be coerced into no attempt', () => {
  for (const value of [false, true, 'unknown']) assert.equal(validPasswordSubmission(value), true);
  for (const value of [null, undefined, 0, 1, '', 'false', ['unknown'], {}]) assert.equal(validPasswordSubmission(value), false);
});
