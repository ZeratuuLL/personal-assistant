import test from 'node:test';
import assert from 'node:assert/strict';
import {parseArgs} from '../src/cli.js';
test('setup is device-wide; operations still require explicit supported source and profile',()=>{
 assert.equal(parseArgs(['setup']).kind,'setup');
 assert.equal(parseArgs(['setup','--source','delta','--profile','old']).kind,'setup');
 for(const args of [['check'],['check','--source','delta'],['check','--profile','one'],['setup','--source','united','--profile','one'],['setup','--profile','one']])assert.throws(()=>parseArgs(args),{code:'INVALID_INPUT'});
});
