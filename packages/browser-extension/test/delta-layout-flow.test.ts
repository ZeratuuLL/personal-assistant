import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';
import {validDeltaDomSearchResult,type DeltaDomSearchRequest} from '../src/delta-dom-search-protocol.js';
import type {TabsApi} from '../src/account-tabs.js';

for(const reason of ['details-modal-unsupported','details-segment-card-extra'] as const)test('terminal details failure survives fallback during uncapped observation: '+reason,{timeout:5000},async()=>{
 const identity='SYNTHETIC_ACCOUNT',salt='a'.repeat(64);
 const request:DeltaDomSearchRequest={action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')},query:{origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null}};
 const row={key:'fixture-row',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:['BMAIN']};
 const layout={kind:'details',phase:'outbound',action:'read-details',rowIndex:0,rowCount:1,truncated:false,dialogs:[{kind:'shopping-product',segmentHosts:0,visibleSegmentNumbers:0}]} as const;
 let url='about:blank',document=0,removed=0,reads=0,opens=0;
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},tabs:{create:async()=>({id:2}),update:async(_id,o)=>{if(o.url){url=o.url;document++;}return{id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;}},scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  let result:unknown;
  if(!o.target.documentIds)result='ready';
  else if(o.func.name==='airlineIdentity')result={state:'authenticated',identity};
  else if(o.func.name==='deltaSearchObserver')result={state:'unavailable'};
  else if(o.func.name==='deltaSearchForm')result='submitted';
  else if(o.func.name==='deltaResultsLocation')result='ready';
  else if(o.func.name==='deltaDomSearchPage'){
   if(o.args[0]==='open-filter')result={state:'acted'};
   else if(o.args[0]==='state')result={state:'rows',rows:[row]};
   else if(o.args[0]==='open-details'){opens++;result={state:'acted'};}
   else if(o.args[0]==='read-details'){reads++;result={state:'error',reason,...(reason==='details-modal-unsupported'?{layout}:{})};}
   else throw Error('No fare selection or replay is allowed after the unsupported modal');
  }else throw Error('Unexpected fixture operation '+o.func.name);
  return [{result:result as T,documentId:'fixture-'+document}];
 }}};
 const result=await performDeltaDomSearch(request,api,new AbortController().signal,1,true);
 assert.ok(validDeltaDomSearchResult(result),JSON.stringify(result));
 assert.equal(result.status,'search-error');
 if(result.status!=='search-error')throw Error('Expected failure');
 assert.equal(result.reason,reason);
 assert.deepEqual(result.layout,reason==='details-modal-unsupported'?{...layout,responseRefusal:'details-response-unavailable'}:undefined);
 assert.equal(opens,1);assert.equal(reads,1);assert.equal(removed,1);
});
