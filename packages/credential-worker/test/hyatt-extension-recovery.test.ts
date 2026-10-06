import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {recoverHyattExtensionAccount,type HyattRecoveryHost} from '../src/hyatt-extension-recovery.js';
import type {HyattWorkerStateAccess,HyattWorkerState} from '../src/hyatt-state.js';
import type {Credential} from '../src/recovery.js';

function fixture(options:{initial?:'authenticated'|'signed-out'|'identity-mismatch'|'challenge';fresh?:'authenticated'|'signed-out'|'identity-mismatch';closeFails?:boolean;suppressed?:boolean;driftBeforeCheck?:boolean}={}){
 const profile='personal',directory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','hyatt',profile),order:string[]=[],events:string[]=[];
 const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
 const state:HyattWorkerState={
  connection:{version:2,token:'c'.repeat(64),port:12345,publicKey:'synthetic',extensionId:'a'.repeat(32),extensionDirectory:'extension'},
  route:{version:1,source:'hyatt',profile,transport:{source:'hilton',profile:'personal'}},
  binding:{version:1,source:'hyatt',profile,transport:{source:'hilton',profile:'personal',extensionId:'a'.repeat(32)},establishedAt:1,...proof},
 };
 let marker=options.suppressed===true,clears=0,reads=0,recoveries=0,checks=0;
 const access:HyattWorkerStateAccess={
  read:()=>{reads++;if(options.driftBeforeCheck&&recoveries>0)return {...state,binding:{...state.binding,establishedAt:2}};return state;},
  suppressed:()=>marker,suppress:()=>{order.push('suppress');marker=true;},clear:()=>{order.push('clear');clears++;marker=false;return true;},
 };
 const host:HyattRecoveryHost={
  wait:async()=>{order.push('wait');},
  recoverHyatt:async request=>{recoveries++;order.push('recover');assert.equal(marker,true);assert.deepEqual(request.credential,{username:'member',lastName:'Fixture',password:'SYNTHETIC_SECRET'});return {status:'provisional-authenticated',proof};},
  checkHyatt:async()=>{checks++;order.push(checks===1?'initial-check':'fresh-check');if(checks===1)return options.initial==='authenticated'?{status:'authenticated',proof}:options.initial==='identity-mismatch'?{status:'identity-mismatch'}:options.initial==='challenge'?{status:'challenge'}:{status:'signed-out'};return options.fresh==='signed-out'?{status:'signed-out'}:options.fresh==='identity-mismatch'?{status:'identity-mismatch'}:{status:'authenticated',proof};},
  close:async()=>{order.push('close');if(options.closeFails)throw Error('synthetic close failure');},
 };
 const credential:Credential={username:'member',lastName:'Fixture',password:'SYNTHETIC_SECRET'};
 const hostOptions:unknown[]=[];
 const runtime={signal:new AbortController().signal,startedAt:Date.now(),onEvent:(event:any)=>events.push(event),onVerificationReady:()=>{},hostFactory:async(_connection:any,options:any)=>{hostOptions.push(options);return host;},state:access};
 return {directory,profile,credential,runtime,order,events,hostOptions,counts:()=>({clears,reads,recoveries,checks,marker})};
}

test('Hyatt worker suppresses before password dispatch and clears only after fresh proof and host close',async()=>{
 const f=fixture(),answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'authenticated');assert.deepEqual(f.order,['wait','initial-check','suppress','recover','fresh-check','close','clear']);
 assert.deepEqual(f.hostOptions,[{cleanupTimeoutMs:8000}]);
 assert.deepEqual(f.credential,{username:'',lastName:'',password:''});assert.deepEqual(f.events.slice(-2),['account-verified','session-authenticated']);assert.equal(f.counts().marker,false);
});

test('Hyatt same-tab provisional proof cannot authenticate without an independent fresh proof',async()=>{
 const f=fixture({fresh:'signed-out'}),answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'unknown-page');assert.deepEqual(f.order,['wait','initial-check','suppress','recover','fresh-check','close']);assert.equal(f.counts().marker,true);assert.equal(f.events.includes('session-authenticated'),false);
});

test('Hyatt route or binding drift retains suppression and skips the fresh check',async()=>{
 const f=fixture({driftBeforeCheck:true}),answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'failed');assert.equal(f.counts().checks,1);assert.equal(f.counts().marker,true);assert.equal(f.order.includes('fresh-check'),false);assert.equal(f.order.at(-1),'close');
});

test('Hyatt unconfirmed host cleanup retains suppression and downgrades success',async()=>{
 const f=fixture({closeFails:true}),answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'failed');assert.equal(f.counts().clears,0);assert.equal(f.counts().marker,true);assert.equal(f.events.includes('hotel-cleanup-failed'),true);
});

test('Hyatt preexisting suppression prevents host creation and credential dispatch',async()=>{
 const f=fixture({suppressed:true});let hosts=0;const original=f.runtime.hostFactory;f.runtime.hostFactory=async(...args)=>{hosts++;return original(...args);};
 const answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'unknown-page');assert.equal(hosts,1);assert.equal(f.counts().checks,1);assert.equal(f.counts().recoveries,0);assert.equal(f.counts().marker,true);
});

test('Hyatt reuses a verified session without suppression or credential delivery',async()=>{
 const f=fixture({initial:'authenticated'}),answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'authenticated');assert.deepEqual(f.order,['wait','initial-check','close']);assert.equal(f.counts().recoveries,0);assert.equal(f.counts().marker,false);assert.deepEqual(f.credential,{username:'',lastName:'',password:''});
});

test('Hyatt transport failure before dispatch does not create a false suppression marker',async()=>{
 const f=fixture();f.runtime.hostFactory=async()=>{throw Error('synthetic connection failure');};
 const answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'failed');assert.equal(f.counts().marker,false);assert.equal(f.order.includes('suppress'),false);assert.equal(f.counts().recoveries,0);
});

test('Hyatt mismatched independent proof retains suppression and cannot emit success',async()=>{
 const f=fixture({fresh:'identity-mismatch'}),answer=await recoverHyattExtensionAccount(f.directory,f.profile,f.credential,f.runtime);
 assert.equal(answer,'unknown-page');assert.equal(f.counts().marker,true);assert.equal(f.events.includes('account-mismatch'),true);assert.equal(f.events.includes('session-authenticated'),false);
});
