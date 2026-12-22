import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Sessions, validate} from '../src/session.js';

test('source and identity must be explicit and cannot escape the profile directory', () => {
  for (const [source, profile] of [[undefined, 'personal'], ['ihg', undefined], ['alaska', 'personal'], ['ihg', '../other']]) {
    assert.throws(() => validate(source, profile));
  }
});
test('a profile name joins its segments with single dots only, within the same 32 characters', () => {
  for (const profile of ['lifeng.wei', 'a.b-c_d.9', 'a'.repeat(15) + '.' + 'b'.repeat(16)]) validate('ihg', profile);
  for (const profile of ['.x', 'x.', 'a..b', 'a'.repeat(16) + '.' + 'b'.repeat(16)]) {
    assert.throws(() => validate('ihg', profile), {code: 'INVALID_INPUT'}, JSON.stringify(profile));
    // The shared `hotels` namespace has its own check and refuses the same names.
    assert.throws(() => new Sessions('/unused').bridgeRoot(profile), {code: 'INVALID_INPUT'}, JSON.stringify(profile));
  }
});
