import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattRecovery,type HyattRecoveryDependencies,type HyattRecoveryTabs} from '../src/hotel/hyatt-recovery-flow.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {hyattTraditionalLoginUrl,type HyattRecoveryRequest} from '../src/hotel/hyatt-recovery-protocol.js';
import type {HotelBrowserApi} from '../src/hotel/tabs.js';

async function fixture(options:{alreadyAuthenticated?:boolean;mismatch?:boolean;pageAfterSubmit?:'ready'|'credential-rejected';cleanup?:boolean}={}){
 let time=1000,reads=0,submits=0,shows=0,closed=0,navigations=0;const identity='synthetic-hyatt-member',salt='a'.repeat(64),expected=await hotelAccountProof(salt,identity);
 const request:HyattRecoveryRequest={source:'hyatt',profile:'personal',action:'recover',expected,credential:{username:'synthetic-member',lastName:'Fixture',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:70000};
 const pin={documentId:'hyatt-login-document',href:hyattTraditionalLoginUrl} as const;
 const tabs:HyattRecoveryTabs={
  initialize:async()=>{},openAccount:async()=>17,
  inspect:async(_id,proof)=>{reads++;if(options.alreadyAuthenticated||reads>2)return {state:'authenticated',proof:options.mismatch?{...proof,identityDigest:'f'.repeat(64)}:proof};return {state:'signed-out'};},
  navigateTraditional:async(_id,url)=>{assert.equal(url,hyattTraditionalLoginUrl);navigations++;},
  pinTraditional:async(_id,expectedPin)=>expectedPin??pin,show:async()=>{shows++;},close:async()=>{closed++;return options.cleanup!==false;},
 };
 const api={scripting:{executeScript:async({args}:any)=>{
  const action=args[0];if(action==='inspect')return [{documentId:pin.documentId,result:submits?(options.pageAfterSubmit??'ready'):'ready'}];
  if(action==='fill-submit'){assert.deepEqual(args[1],{username:'synthetic-member',lastName:'Fixture',password:'SYNTHETIC_SECRET'});submits++;return [{documentId:pin.documentId,result:'submitted'}];}
  return [{documentId:pin.documentId,result:'ready'}];
 }}} as unknown as HotelBrowserApi;
 const dependencies:HyattRecoveryDependencies={now:()=>time,pause:async ms=>{time+=ms;},tabs:()=>tabs};
 return {api,dependencies,request,expected,counts:()=>({submits,shows,closed,navigations})};
}

test('Hyatt recovery checks the saved session before one three-field submission',async()=>{
 const f=await fixture(),answer=await performHyattRecovery(f.request,f.api,new AbortController().signal,()=>assert.fail('human verification not expected'),f.dependencies);
 assert.deepEqual(answer,{result:{status:'provisional-authenticated',proof:f.expected},cleanupComplete:true});
 assert.deepEqual(f.counts(),{submits:1,shows:0,closed:1,navigations:1});assert.deepEqual(f.request.credential,{username:'',lastName:'',password:''});
});

test('Hyatt recovery reuses an authenticated session without touching credentials',async()=>{
 const f=await fixture({alreadyAuthenticated:true}),answer=await performHyattRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(answer,{result:{status:'provisional-authenticated',proof:f.expected},cleanupComplete:true});
 assert.deepEqual(f.counts(),{submits:0,shows:0,closed:1,navigations:0});
});

test('Hyatt recovery never accepts a different member identity',async()=>{
 const f=await fixture({mismatch:true}),answer=await performHyattRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(answer,{result:{status:'identity-mismatch',phase:'response'},cleanupComplete:true});assert.equal(f.counts().submits,1);
});

test('Hyatt explicit credential rejection is terminal after one submission',async()=>{
 const f=await fixture({pageAfterSubmit:'credential-rejected'}),base=f.dependencies.tabs;let reads=0;
 f.dependencies.tabs=(api,signal)=>({...base(api,signal),inspect:async()=>{reads++;return reads<=2?{state:'signed-out' as const}:{state:'pending' as const,stage:'account-pending'};}});
 const answer=await performHyattRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(answer,{result:{status:'credential-rejected',phase:'response',stage:'account-pending'},cleanupComplete:true});assert.equal(f.counts().submits,1);
});

test('v6: a member-profile HTTP stop ends the initial check after one inspection with no form, credential or submit',async()=>{
 const f=await fixture(),base=f.dependencies.tabs;let reads=0;
 f.dependencies.tabs=(api,signal)=>({...base(api,signal),inspect:async()=>{reads++;return {state:'site-changed' as const,stage:'account-profile-http-429'};}});
 const answer=await performHyattRecovery(f.request,f.api,new AbortController().signal,()=>assert.fail('no human handoff'),f.dependencies);
 assert.equal(answer.result.status,'site-changed');assert.equal(answer.cleanupComplete,true);assert.equal(reads,1,'the stop is not re-read');
 assert.deepEqual(f.counts(),{submits:0,shows:0,closed:1,navigations:0});assert.deepEqual(f.request.credential,{username:'',lastName:'',password:''});
});

test('Hyatt recovery refuses success when owned-tab cleanup is unconfirmed',async()=>{
 const f=await fixture({cleanup:false}),answer=await performHyattRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(answer,{result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete:false});assert.equal(f.counts().submits,1);
});
