import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/args.js';
import { adapterFor } from '../src/providers/registry.js';
import { sourceCatalog } from '../src/sources.js';
test('no source default; unsupported sources and conflicting aliases fail locally',()=>{
 for(const args of [['profiles'],['profile','add','--profile','one'],['auth','check','--profile','one'],['search','--profile','one']]) assert.throws(()=>parseArgs(args),{code:'SOURCE_REQUIRED'});
 assert.throws(()=>parseArgs(['profiles','--source','hilton']),{code:'UNSUPPORTED_SOURCE'});
 assert.throws(()=>parseArgs(['profiles','--source','alaska','--provider','alaska']),{code:'INVALID_INPUT'});
 assert.deepEqual(parseArgs(['profiles','--provider','alaska']),{kind:'profiles',source:'alaska'});
 assert.deepEqual(parseArgs(['sources']),{kind:'sources'});
 for(const id of Object.keys(sourceCatalog) as (keyof typeof sourceCatalog)[])assert.equal(adapterFor(id).id,id);
});
