import test from 'node:test';
import assert from 'node:assert/strict';
import {parseArgs} from '../src/args.js';
// @ts-expect-error Setup is standalone JavaScript and runs without npm dependencies.
import {setupOptions} from '../../../scripts/setup.mjs';

test('native authorization is explicit maintenance with source/profile and no password flags',()=>{
  assert.equal(parseArgs(['auth','migrate','--source','alaska','--profile','fixture']).kind,'auth-migrate');
  assert.throws(()=>parseArgs(['auth','migrate','--profile','fixture']));
  assert.throws(()=>parseArgs(['auth','migrate','--source','alaska','--profile','fixture','--password','fixture']));
});

test('setup options: --maps is independent of --credentials and unknown or repeated options are refused',()=>{
  assert.deepEqual(setupOptions([]),{credentials:false,maps:false});
  assert.deepEqual(setupOptions(['--maps']),{credentials:false,maps:true});
  assert.deepEqual(setupOptions(['--maps','--credentials']),{credentials:true,maps:true});
  for(const argv of [['--maps','--maps'],['--map'],['--maps','extra']])assert.equal(setupOptions(argv),undefined);
});
