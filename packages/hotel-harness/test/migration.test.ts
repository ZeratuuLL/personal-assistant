import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Sessions} from '../src/session.js';
import {migrateHotelProfile} from '../src/migration.js';
import {helperFailure} from '../src/credentials.js';

test('legacy profile copy refuses before inspection or mutation; ordinary alias creation needs no browser',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-no-migration-'));
 try{
  const legacy=path.join(root,'legacy'),original=path.join(legacy,'ihg','example','browser');
  fs.mkdirSync(original,{recursive:true});fs.writeFileSync(path.join(original,'fixture'),'saved-session');
  const store=new Sessions(path.join(root,'device'));let processReads=0;
  await assert.rejects(migrateHotelProfile('ihg','example',legacy,store,async()=>{processReads++;return '';}),{code:'HOTEL_ORDINARY_BROWSER_REQUIRED'});
  assert.equal(processReads,0);assert.equal(fs.existsSync(store.root),false);
  assert.deepEqual(fs.readdirSync(original),['fixture']);assert.equal(fs.readFileSync(path.join(original,'fixture'),'utf8'),'saved-session');
  const directory=store.ensure('ihg','example');
  assert.deepEqual(fs.readdirSync(directory),['.harness-profile.json']);
  await assert.rejects(migrateHotelProfile('ihg','../invalid',legacy,store),{code:'INVALID_INPUT'});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('helper failures retain operational, credential and website distinctions',()=>{
 for(const [result,code] of [['failed','UNEXPECTED_RESPONSE'],['not-enrolled','CREDENTIAL_SETUP_REQUIRED'],['accessor-invalid','CREDENTIAL_SETUP_REQUIRED'],['access-denied','CREDENTIAL_ACCESS_DENIED'],['vault-locked','CREDENTIAL_LOCKED'],['credential-rejected','CREDENTIAL_REJECTED'],['network-error','NETWORK_ERROR'],['unknown-page','LOGIN_UNCONFIRMED'],['unsupported','CREDENTIAL_RECOVERY_UNAVAILABLE']] as const)assert.throws(()=>helperFailure(result),{code});
});
