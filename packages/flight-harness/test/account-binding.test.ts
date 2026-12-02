import test from 'node:test';
import {managedAlaskaStamp} from './account-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readAccountBinding,establishAccountBinding,newAccountCandidate,accountMatches,accountBrowserDirectory,bindingProvenance} from '../src/account-binding.js';
import {parseAlaskaIdentity} from '../src/providers/alaska-identity.js';
import {SearchCache} from '../src/cache.js';
import {ProfileStore} from '../src/profile.js';
import {createAuthSetup} from '../src/auth-setup.js';
import {adapterFor} from '../src/providers/registry.js';
import {FlightError,IdentityRequiredError} from '../src/errors.js';
import {searchWithRecovery} from '../src/search-recovery.js';
import {parseArgs} from '../src/args.js';
const proof={passwordSubmitted:true,browserClosed:true};
const query={provider:'alaska' as const,profile:'a',origin:'SEA',destination:'SFO',depart:'2099-09-21',adults:1,children:0,points:false};
function fixture(t:{after:(fn:()=>void)=>void}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'account-binding-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new ProfileStore(root);store.create('alaska','a');return {store,dir:store.require('alaska','a')};
}
test('server identity parser distinguishes anonymous from absent, malformed and ambiguous identity',()=>{
  const response=(table:unknown[])=>JSON.stringify({nodes:[{data:table}]});
  assert.equal(parseAlaskaIdentity(response([{user:1},null])),null);
  assert.equal(parseAlaskaIdentity(response([{user:1},{personId:2},'synthetic-A'])),'synthetic-A');
  for(const table of [[{user:-1}],[{user:8}],[{user:1},{}],[{user:1},{personId:2},''],[{user:1},{personId:2},22]])
    assert.throws(()=>parseAlaskaIdentity(response(table)),{code:'SITE_CHANGED'});
  assert.throws(()=>parseAlaskaIdentity(JSON.stringify({nodes:[{data:[{user:1},null]},{data:[{user:1},null]}]})),{code:'SITE_CHANGED'});
});
test('password binding requires submission proof and clean close; aliases cannot silently change account',t=>{
  const {dir}=fixture(t);const candidate=newAccountCandidate(dir);
  fs.writeFileSync(path.join(dir,'legacy-preserved'),'baseline');
  for(const p of [{passwordSubmitted:false,browserClosed:true},{passwordSubmitted:true,browserClosed:false}]){
    assert.throws(()=>establishAccountBinding(dir,'alaska','a',candidate,'synthetic-A',p));
    assert.equal(readAccountBinding(dir,'alaska','a'),undefined);
  }
  const a=establishAccountBinding(dir,'alaska','a',candidate,'synthetic-A',proof);
  assert.equal(accountMatches(a,'synthetic-A'),true);assert.equal(accountMatches(a,'synthetic-B'),false);
  assert.throws(()=>readAccountBinding(dir,'delta','a'),{code:'ACCOUNT_BINDING_INVALID'});
  assert.throws(()=>establishAccountBinding(dir,'alaska','a',newAccountCandidate(dir),'synthetic-B',proof,a),{code:'IDENTITY_MISMATCH'});
  assert.deepEqual(readAccountBinding(dir,'alaska','a'),a);
  assert.equal(fs.readFileSync(path.join(dir,'legacy-preserved'),'utf8'),'baseline');
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'.account-binding.json'),'utf8'),/synthetic-A/);
});
test('binding readers refuse symlinks, broad permissions, unknown fields and escaping directories',t=>{
  const {dir}=fixture(t);const candidate=newAccountCandidate(dir);
  const a=establishAccountBinding(dir,'alaska','a',candidate,'synthetic-A',proof);
  const file=path.join(dir,'.account-binding.json');
  fs.chmodSync(file,0o644);assert.throws(()=>readAccountBinding(dir,'alaska','a'),{code:'ACCOUNT_BINDING_INVALID'});fs.chmodSync(file,0o600);
  fs.writeFileSync(file,JSON.stringify({...a,unexpected:true}));assert.throws(()=>readAccountBinding(dir,'alaska','a'));
  fs.writeFileSync(file,JSON.stringify(a));fs.renameSync(file,file+'.saved');fs.symlinkSync(file+'.saved',file);assert.throws(()=>readAccountBinding(dir,'alaska','a'));
  assert.throws(()=>accountBrowserDirectory(dir,'../escape'));
  fs.rmdirSync(path.join(dir,candidate));fs.symlinkSync(os.tmpdir(),path.join(dir,candidate));assert.throws(()=>accountBrowserDirectory(dir,candidate));
});
test('cache rejects missing/changed binding and provenance changes between fetching and writing',t=>{
  const {dir}=fixture(t);let scope:string|undefined;
  const cache=new SearchCache(path.join(dir,'.flight-cache'),Date.now,()=>scope);
  const result={query,searchedAt:new Date().toISOString(),coverage:'initial-results' as const,outbound:[],warnings:[]};
  assert.equal(cache.read(query),undefined);assert.throws(()=>cache.write(result));
  scope='synthetic-A';cache.write(result);assert.equal(cache.read(query)?.cache?.source,'cache');
  scope='synthetic-B';assert.equal(cache.read(query),undefined);cache.expectedWriteProvenance='synthetic-A';assert.throws(()=>cache.write(result));
});
test('consolidated setup creates only supported profile, enrolls only if missing and reports reuse honestly',async t=>{
  const {store}=fixture(t);const calls:string[]=[];
  let stored=false;let submitted=true,manual=false;
  const adapter={...adapterFor('alaska'),...managedAlaskaStamp,login:async(profile:string,options?:import('../src/providers/airline-session.js').LoginOptions)=>{
    const d=store.require('alaska',profile);
    if(!readAccountBinding(d,'alaska',profile))establishAccountBinding(d,'alaska',profile,newAccountCandidate(d),'synthetic-'+profile,proof);
    calls.push('login:'+profile);assert.equal(options?.allowEnrollment,false);assert.equal(options?.interactive,false);
    if(submitted)options?.onRecoveryEvidence?.(['worker-started','password-submitted','session-authenticated','account-verified']);
    else if(manual)options?.onRecoveryEvidence?.(['worker-started','manual-login-completed','session-authenticated','account-verified']);
  }};
  const setup=createAuthSetup(store,async()=>stored,async()=>{calls.push('enroll');stored=true;},()=>adapter);
  assert.equal((await setup('alaska','new')).method,'password-login');assert.deepEqual(calls,['enroll','login:new']);
  submitted=false;assert.equal((await setup('alaska','new')).method,'session-reused');assert.deepEqual(calls,['enroll','login:new','login:new']);
  manual=true;assert.equal((await setup('alaska','new')).method,'manual-login');
  adapter.login=async()=>{throw new FlightError('VERIFICATION_REQUIRED');};
  await assert.rejects(setup('alaska','new'),{code:'VERIFICATION_REQUIRED'});
  assert.equal(parseArgs(['auth','setup','--source','alaska','--profile','new']).kind,'auth-setup');
});
test('account verification recovery has the same single attempt budget as sign-out',async()=>{
  let recoveries=0;
  const adapter={...adapterFor('alaska'),search:async()=>{throw new IdentityRequiredError();},login:async()=>{recoveries++;}};
  await assert.rejects(searchWithRecovery(query,adapter,()=>{}),{code:'RECOVERY_FAILED'});assert.equal(recoveries,1);
});

test('human enrollment requires both a fresh candidate and an explicit handoff plus a clean close',t=>{
 const {dir}=fixture(t);const candidate=newAccountCandidate(dir);
 for(const humanEnrollment of [undefined,{freshCandidate:false,handoffRequested:true},{freshCandidate:true,handoffRequested:false}]){
  assert.throws(()=>establishAccountBinding(dir,'alaska','a',candidate,'synthetic-human',{passwordSubmitted:false,browserClosed:true,humanEnrollment}),{code:'ACCOUNT_BINDING_INVALID'});
  assert.equal(readAccountBinding(dir,'alaska','a'),undefined);
 }
 const humanEnrollment={freshCandidate:true,handoffRequested:true};
 assert.throws(()=>establishAccountBinding(dir,'alaska','a',candidate,'synthetic-human',{passwordSubmitted:false,browserClosed:false,humanEnrollment}),{code:'ACCOUNT_BINDING_INVALID'});
 const binding=establishAccountBinding(dir,'alaska','a',candidate,'synthetic-human',{passwordSubmitted:false,browserClosed:true,humanEnrollment});
 assert.equal(accountMatches(binding,'synthetic-human'),true);
 assert.throws(()=>establishAccountBinding(dir,'alaska','a',candidate,'different-account',{passwordSubmitted:false,browserClosed:true,humanEnrollment},binding),{code:'IDENTITY_MISMATCH'});
 assert.deepEqual(readAccountBinding(dir,'alaska','a'),binding);
});
