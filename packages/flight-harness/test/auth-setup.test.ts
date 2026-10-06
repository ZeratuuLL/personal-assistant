import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAuthSetup} from '../src/auth-setup.js';
import {ProfileStore} from '../src/profile.js';
import {adapterFor} from '../src/providers/registry.js';
import {extensionSession} from '../src/providers/extension-session.js';
import {establishAccountBinding,newAccountCandidate,readAccountBinding} from '../src/account-binding.js';
import {establishExtensionBinding,readExtensionBinding} from '../src/extension-binding.js';
import {install,readDeviceConnection} from '../../browser-extension/src/install.js';
import {FlightError} from '../src/errors.js';
import {main} from '../src/cli.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {SourceName} from '../src/sources.js';
function fixture(t:{after:(fn:()=>void)=>void}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'auth-setup-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const bundle=path.join(root,'bundle');fs.mkdirSync(bundle,{mode:0o700});
 fs.writeFileSync(path.join(bundle,'worker.js'),'// synthetic setup fixture');
 fs.writeFileSync(path.join(bundle,'manifest.json'),JSON.stringify({manifest_version:3,name:'Synthetic setup fixture',version:'0.0.1'}));
 fs.writeFileSync(path.join(bundle,'reload.html'),'<script src="reload.js"></script>');
 fs.writeFileSync(path.join(bundle,'reload.js'),'// synthetic reload fixture');
 return {root,bundle,store:new ProfileStore(path.join(root,'profiles'))};
}
test('setup routes each source/profile, enrolls once, accepts first binding and legitimate same-account renewal',async t=>{
 const {root,bundle,store}=fixture(t),state=path.join(root,'extension');await install(state,undefined,undefined,bundle);const connection=readDeviceConnection(state);
 const stored=new Set<string>(),calls:string[]=[];let renew=false;
 const setup=createAuthSetup(store,async(s,p)=>stored.has(s+':'+p),async(s,p)=>{calls.push('enroll:'+s+':'+p);stored.add(s+':'+p);},source=>{
  const base=adapterFor(source),session=source==='alaska'?base:extensionSession(source,store,{stateRoot:state});
  return {...base,cacheProvenance:session.cacheProvenance,login:async(profile,options)=>{
   calls.push('login:'+source+':'+profile);assert.equal(options?.interactive,false);assert.equal(options?.allowEnrollment,false);
   const d=store.require(source,profile);
   if(source==='alaska'){
    const old=readAccountBinding(d,source,profile);
    if(!old||renew)establishAccountBinding(d,source,profile,newAccountCandidate(d),'synthetic-'+profile,{passwordSubmitted:true,browserClosed:true},old);
   }else if(!readExtensionBinding(d,source,profile,connection.extensionId))establishExtensionBinding(d,source,profile,connection.extensionId,'synthetic-'+profile,{passwordAttempted:true});
  }};
 });
 for(const source of ['alaska','delta','united'] as const)for(const profile of ['first','second']){
  const initial=await setup(source,profile);assert.equal(initial.account,'verified');
  const d=store.require(source,profile);const previous=source==='alaska'?readAccountBinding(d,source,profile):undefined;
  renew=true;await setup(source,profile);renew=false;
  assert.equal(calls.filter(x=>x==='enroll:'+source+':'+profile).length,1);
  if(previous)assert.notEqual(readAccountBinding(d,source,profile)?.browserSubdir,previous.browserSubdir);
 }
 assert.equal(stored.size,6);assert.equal(calls.filter(x=>x.startsWith('login:')).length,12);
});
test('unknown source and local extension prerequisites stop before enrollment or login',async t=>{
 const {root,store}=fixture(t);let statuses=0,logins=0;
 const setup=createAuthSetup(store,async()=>{statuses++;return false;},async()=>{throw Error('must not enroll');},source=>{
  const base=adapterFor(source);return {...base,...extensionSession(source as 'delta'|'united',store,{stateRoot:path.join(root,'missing')}),login:async()=>{logins++;}};
 });
 await assert.rejects(setup('hilton' as SourceName,'first'),{code:'UNSUPPORTED_SOURCE'});
 assert.equal(fs.existsSync(path.join(root,'profiles','hilton','first')),false);
 for(const source of ['delta','united'] as const)await assert.rejects(setup(source,'first'),{code:'EXTENSION_SETUP_REQUIRED'});
 assert.equal(statuses,0);assert.equal(logins,0);
});
test('setup refuses another alias binding before Keychain or login',async t=>{
 const {root,bundle,store}=fixture(t),state=path.join(root,'extension');await install(state,undefined,undefined,bundle);const connection=readDeviceConnection(state);
 store.create('delta','first');store.create('delta','second');
 const first=store.require('delta','first'),second=store.require('delta','second');
 establishExtensionBinding(first,'delta','first',connection.extensionId,'synthetic-first',{passwordAttempted:true});
 fs.copyFileSync(path.join(first,'.extension-account-binding.json'),path.join(second,'.extension-account-binding.json'));
 const setup=createAuthSetup(store,async()=>{throw Error('must not read credentials');},async()=>{throw Error('must not enroll');},s=>({...adapterFor(s),...extensionSession('delta',store,{stateRoot:state}),login:async()=>{throw Error('must not login');}}));
 await assert.rejects(setup('delta','second'),{code:'ACCOUNT_BINDING_INVALID'});
});
test('setup accumulates evidence and forwards handoff instructions with honest method precedence',async t=>{
 const {store}=fixture(t);let batches:RecoveryEvent[][]=[],handoff:'verification'|'manual'|undefined,notices=0;
 const adapter={...adapterFor('delta'),cacheProvenance:()=> 'synthetic-proof',login:async(_profile:string,options?:import('../src/providers/airline-session.js').LoginOptions)=>{
  for(const batch of batches)options?.onRecoveryEvidence?.(batch);
  if(handoff==='verification')options?.onVerificationReady?.();
  if(handoff==='manual')options?.onManualLoginReady?.();
 }};
 const setup=createAuthSetup(store,async()=>true,async()=>{throw Error('must not reenroll');},()=>adapter);
 for(const [events,ready,method] of [
  [[],undefined,'session-reused'],
  [[['password-form-action'],['account-verified']],undefined,'credential-recovery'],
  [[['password-submitted'],['account-verified']],undefined,'password-login'],
  [[['password-submitted']], 'verification','manual-login'],
  [[['password-form-action']], 'manual','manual-login'],
  [[['manual-login-completed'],['account-verified']],undefined,'manual-login'],
 ] as const){
  batches=events.map(batch=>[...batch]);handoff=ready;
  assert.equal((await setup('delta','first',undefined,()=>{notices++;})).method,method);
 }
 assert.equal(notices,2);
 const output:string[]=[],log=console.log;console.log=v=>output.push(String(v));t.after(()=>{console.log=log;});
 await setup('delta','first'); // Last evidence still marks manual, but no readiness.
 handoff='verification';await setup('delta','first');
 assert.match(output.join('\n'),/Complete login or verification.*first.*delta/);
});
test('enrollment cancellation, failed live check and absent final binding never claim completed setup',async t=>{
 const {store}=fixture(t);let logins=0,proofReads=0;
 const adapter={...adapterFor('united'),cacheProvenance:()=>{proofReads++;return undefined;},login:async()=>{logins++;}};
 const cancelled=createAuthSetup(store,async()=>false,async()=>{throw new FlightError('LOGIN_CANCELLED');},()=>adapter);
 await assert.rejects(cancelled('united','first'),{code:'LOGIN_CANCELLED'});assert.equal(logins,0);
 const setup=createAuthSetup(store,async()=>true,async()=>{},()=>adapter);
 await assert.rejects(setup('united','first'),{code:'ACCOUNT_VERIFICATION_REQUIRED'});assert.equal(logins,1);assert.equal(proofReads,3);
 adapter.login=async()=>{throw new FlightError('IDENTITY_MISMATCH');};
 await assert.rejects(setup('united','first'),{code:'IDENTITY_MISMATCH'});assert.equal(proofReads,4);
});
test('ordinary setup CLI renders recovery and handoff accurately, and failures have no success line',async t=>{
 const {store}=fixture(t);const output:string[]=[],errors:string[]=[];const log=console.log,error=console.error;
 console.log=v=>output.push(String(v));console.error=v=>errors.push(String(v));t.after(()=>{console.log=log;console.error=error;});
 let mode='recovery';const setup=createAuthSetup(store,async()=>true,async()=>{},()=>({...adapterFor('united'),cacheProvenance:()=> 'synthetic-proof',login:async(_profile,options)=>{
  options?.onRecoveryEvidence?.(['password-form-action']);
  if(mode==='human')options?.onVerificationReady?.();
  if(mode==='failure')throw new FlightError('LOGIN_CANCELLED');
 }}));
 const invoke=()=>main(['auth','setup','--source','united','--profile','first'],undefined,setup);
 assert.equal(await invoke(),0);assert.match(output.join('\n'),/recovery was attempted/);assert.doesNotMatch(output.join('\n'),/were submitted|session was reused/);
 output.length=0;mode='human';assert.equal(await invoke(),0);assert.match(output.join('\n'),/Complete login or verification/);assert.match(output.join('\n'),/verified after browser login or verification/);
 output.length=0;mode='failure';assert.notEqual(await invoke(),0);assert.doesNotMatch(output.join('\n'),/credentials stored|account verified/);assert.match(errors.join('\n'),/Logs saved/);
});
