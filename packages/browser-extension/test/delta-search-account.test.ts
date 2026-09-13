import test from 'node:test';
import assert from 'node:assert/strict';
import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';
import {performDeltaSearch} from '../src/delta-search-flow.js';
import type {TabsApi} from '../src/account-tabs.js';
const common={source:'delta' as const,profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)}};
for(const kind of ['dom','response'] as const)for(const known of [true,false])test(`Delta ${kind} search preserves the known unavailable-entry recovery contract: ${known}`,async()=>{
 const realNow=Date.now;let jump=0,url='about:blank',document=0,probes=0,removed=0;
 Date.now=()=>realNow()+jump;
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{assert.fail('no human handoff in check');}},tabs:{
  create:async()=>({id:2}),update:async(_id,options)=>{if(options.url){assert.ok(['about:blank','https://www.delta.com/'].includes(options.url));url=options.url;document++;}return {id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;},
 },scripting:{executeScript:async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  let result:unknown;
  if(!options.target.documentIds)result='ready';
  else if(options.func.name==='airlineIdentity'){
   if(['read','observe'].includes(options.args[1] as string))jump+=11000;
   result={state:'unavailable'};
  }else if(options.func.name==='deltaSearchObserver')result={state:'unavailable'};
  else if(options.func.name==='accountPage'){assert.equal(options.args[1],'inspect');result='unknown';}
  else if(options.func.name==='deltaLoginEntryUnavailable'){probes++;result=known;}
  else assert.fail('Search/check must not enter login or flight actions without account proof');
  return [{result:result as T,documentId:'fixture-'+document}];
 }}};
 try{
  const query={origin:'SEA',destination:'LAX',depart:'2026-11-17',returnDate:null};
  const signal=new AbortController().signal;
  const result=kind==='dom'?await performDeltaDomSearch({...common,action:'delta-dom-search',query:{...query,outboundFlight:null,outboundFare:null}},api,signal):await performDeltaSearch({...common,action:'delta-search',query:{...query,adults:1}},api,signal);
  assert.deepEqual(result,{status:'account-required',account:{status:known?'login-required':'contract-unobserved',stage:'session',lastPageState:'unknown'}});
  assert.equal(probes,1);assert.equal(removed,1);
 }finally{Date.now=realNow;}
});
