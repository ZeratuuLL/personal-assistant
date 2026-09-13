import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Sessions} from '../src/session.js';
import {migrateHotelProfile} from '../src/migration.js';
import {helperFailure} from '../src/credentials.js';

test('selected legacy data copies into an enrollment-only profile, preserves source, and cannot overwrite',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ihg-migration-'));
 try{
  const legacy=path.join(root,'legacy'),original=path.join(legacy,'ihg','example');fs.mkdirSync(path.join(original,'browser','Default'),{recursive:true});
  fs.writeFileSync(path.join(original,'profile.json'),JSON.stringify({version:1,source:'ihg',profile:'example'}));
  fs.writeFileSync(path.join(original,'browser','Default','fixture'),'saved-session');
  const store=new Sessions(path.join(root,'device'));const target=store.ensure('ihg','example');
  await migrateHotelProfile('ihg','example',legacy,store,async()=> '');
  assert.equal(fs.readFileSync(path.join(target,'browser','Default','fixture'),'utf8'),'saved-session');
  assert.equal(fs.readFileSync(path.join(original,'browser','Default','fixture'),'utf8'),'saved-session');
  await assert.rejects(migrateHotelProfile('ihg','example',legacy,store,async()=>''),{code:'PROFILE_ALREADY_EXISTS'});
  assert.equal(fs.existsSync(path.join(original,'.lock')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('migration refuses a live source browser, symlink contents and another source owner',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ihg-migration-'));
 try{
  const legacy=path.join(root,'legacy'),original=path.join(legacy,'ihg','example');fs.mkdirSync(path.join(original,'browser'),{recursive:true});
  fs.writeFileSync(path.join(original,'profile.json'),JSON.stringify({version:1,source:'ihg',profile:'example'}));
  const store=new Sessions(path.join(root,'device'));
  await assert.rejects(migrateHotelProfile('ihg','example',legacy,store,async()=>`123 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${fs.realpathSync(path.join(original,'browser'))}`),{code:'PROFILE_BUSY'});
  fs.symlinkSync(os.tmpdir(),path.join(original,'browser','redirect'));
  await assert.rejects(migrateHotelProfile('ihg','example',legacy,store,async()=>''),{code:'PROFILE_MISMATCH'});
  assert.equal(fs.existsSync(path.join(store.directory('ihg','example'),'browser')),false);
  fs.mkdirSync(path.join(original,'.lock'));
  await assert.rejects(migrateHotelProfile('ihg','example',legacy,store,async()=>''),{code:'PROFILE_BUSY'});
  assert.equal(fs.existsSync(path.join(original,'.lock')),true);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('helper failures retain operational, credential and website distinctions',()=>{
 for(const [result,code] of [['failed','UNEXPECTED_RESPONSE'],['not-enrolled','CREDENTIAL_SETUP_REQUIRED'],['helper-invalid','CREDENTIAL_SETUP_REQUIRED'],['access-denied','CREDENTIAL_ACCESS_DENIED'],['vault-locked','CREDENTIAL_LOCKED'],['credential-rejected','CREDENTIAL_REJECTED'],['network-error','NETWORK_ERROR'],['unknown-page','LOGIN_UNCONFIRMED'],['unsupported','CREDENTIAL_RECOVERY_UNAVAILABLE']] as const)assert.throws(()=>helperFailure(result),{code});
});
