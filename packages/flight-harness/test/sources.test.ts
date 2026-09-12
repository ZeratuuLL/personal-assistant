import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from '../src/args.js';
import { ProfileStore } from '../src/profile.js';
import { adapterFor } from '../src/providers/registry.js';
import { sourceCatalog } from '../src/sources.js';
test('no source default; unsupported sources and conflicting aliases fail locally',()=>{
 for(const args of [['profiles'],['profile','add','--profile','one'],['auth','check','--profile','one'],['search','--profile','one']]) assert.throws(()=>parseArgs(args),{code:'SOURCE_REQUIRED'});
 assert.throws(()=>parseArgs(['profiles','--source','expedia']),{code:'UNSUPPORTED_SOURCE'});
 assert.throws(()=>parseArgs(['profiles','--source','alaska','--provider','alaska']),{code:'INVALID_INPUT'});
 assert.deepEqual(parseArgs(['profiles','--provider','alaska']),{kind:'profiles',source:'alaska'});
 assert.deepEqual(parseArgs(['sources']),{kind:'sources'});
 for(const id of Object.keys(sourceCatalog) as (keyof typeof sourceCatalog)[])assert.equal(adapterFor(id).id,id);
});
test('profile bindings reject mismatches; old status metadata is ignored',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'source-profile-'));const store=new ProfileStore(root);
 try{
  store.create('alaska','one');assert.deepEqual(store.binding('alaska','one'),{version:1,source:'alaska',profile:'one'});
  const dir=store.directory('alaska','one');fs.writeFileSync(path.join(dir,'.harness-profile.json'),JSON.stringify({version:1,source:'united',profile:'one',status:'verified'}));
  assert.throws(()=>store.require('alaska','one'),{code:'PROFILE_SOURCE_MISMATCH'});
  fs.mkdirSync(path.join(root,'alaska','legacy'));assert.deepEqual(store.binding('alaska','legacy'),{version:1,source:'alaska',profile:'legacy'});
  assert.throws(()=>store.require('alaska','missing'),{code:'PROFILE_NOT_FOUND'});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
