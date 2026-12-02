import test from 'node:test';
import assert from 'node:assert/strict';
import {performAccount} from '../src/account-flow.js';
import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';
import type {TabsApi} from '../src/account-tabs.js';
import {identityDigest} from '../../flight-harness/src/account-binding.js';
import {searchWithRecovery} from '../../flight-harness/src/search-recovery.js';
import {requireVerifiedAccount} from '../../flight-harness/src/providers/extension-session.js';
import type {FlightSearch} from '../../flight-harness/src/types.js';

const identity='SYNTHETIC_ACCOUNT',salt='a'.repeat(64),expected={salt,identityDigest:identityDigest(salt,identity)};
function fixture(advance:()=>void,initiallySignedOut=false){
 let url='about:blank',document=0,passive=0,proofs=0,removed=0,cold=0,opened=0,signedOut=initiallySignedOut;
 const row={key:'fixture',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:['BMAIN']};
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>assert.fail('No human prompt')},tabs:{
  create:async()=>({id:2}),update:async(_id,o)=>{if(o.url){assert.ok(!o.url.includes('/skymiles/login'),'Checks must never visit the standalone login URL');url=o.url;document++;if(url==='https://www.delta.com/')passive=0;}return {id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;},
 },scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  let result:unknown;
  if(!o.target.documentIds)result='ready';
  else if(o.func.name==='airlineIdentity'){
   const action=o.args[1];result={state:'unavailable'};
   if(action==='read'){cold++;advance();if(signedOut)result={state:'signed-out'};}
   if(action==='observe'){passive++;advance();if(signedOut)result={state:'signed-out'};else if(passive>=3){proofs++;result={state:'authenticated',identity};}}
  }else if(o.func.name==='accountPage'){if(o.args[1]==='open-login'){opened++;result='submitted';}else{assert.equal(o.args[1],'inspect');result='login-entry';}}
  else if(o.func.name==='deltaSearchObserver')result={state:'watching'};
  else if(o.func.name==='deltaSearchForm')result='submitted';
  else if(o.func.name==='deltaResultsLocation')result='ready';
  else if(o.func.name==='deltaDomSearchPage'){
   result=o.args[0]==='open-filter'?{state:'acted'}:o.args[0]==='state'?{state:'rows',rows:[row]}:assert.fail('Excluded flights must not open fare panels');
  }else assert.fail('Unexpected or credential-changing function '+o.func.name);
  return [{result:result as T,documentId:'fixture-'+document}];
 }}};
 return {api,restore:()=>{signedOut=false;},stats:()=>({proofs,removed,cold,opened})};
}

test('timed-observation standalone/reopened Delta check observes late proof and returns no private identity',async t=>{
 let now=0;t.mock.method(Date,'now',()=>now);const f=fixture(()=>{now+=11000;});
 const result=await performAccount({action:'check',source:'delta',profile:'fixture',expected},f.api,new AbortController().signal,undefined,true);
 assert.deepEqual(result,{status:'authenticated',verified:true});assert.ok(now>20000);assert.deepEqual(f.stats(),{proofs:1,removed:1,cold:2,opened:1});
});

test('a resumed timed-observation Delta search uses late-proof observation at both entry and final verification',async t=>{
 let now=0,searches=0,logins=0;t.mock.method(Date,'now',()=>now);const f=fixture(()=>{now+=11000;},true);
 const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
 const adapter={login:async()=>{logins++;f.restore();},search:async()=>{
  searches++;const result=await performDeltaDomSearch({action:'delta-dom-search',source:'delta',profile:'fixture',expected,query,captureFilters:{outboundDeparture:[[0,1]]}},f.api,new AbortController().signal,undefined,true);
  if(result.status==='account-required')requireVerifiedAccount(result.account);
  assert.equal(result.status,'captured',JSON.stringify(result));return result;
 }};
 const result=await searchWithRecovery({provider:'delta',profile:'fixture'} as FlightSearch,adapter,()=>{});
 assert.equal(result.status,'captured');assert.equal(searches,2);assert.equal(logins,1);
 assert.equal(f.stats().proofs,2,'Both initial and final account checks require fresh exact identity');assert.equal(f.stats().removed,2);assert.equal(f.stats().opened,2,'One in-page opening per initial/final check');
});
