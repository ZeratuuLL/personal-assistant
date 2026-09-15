import test from 'node:test';
import assert from 'node:assert/strict';
import {performUnitedSearch} from '../src/united-search-flow.js';
import {validUnitedSearchResult,type UnitedSearchRequest} from '../src/united-search-protocol.js';
import {firefoxAccountApi,type FirefoxBrowser} from '../src/firefox-tabs.js';

// Real producer/cleanup composition, with only the native browser replaced.
// A tab disappears between readiness and cleanup; no injected function runs.
for(const confirmedAbsent of [true,false])test(`United producer cleanup with ${confirmedAbsent?'confirmed':'unknown'} Firefox tab absence`,async()=>{
 let absent=false;
 const counts={create:0,update:0,executeScript:0,remove:0,query:0};
 const absentError=Error('synthetic absent tab');
 const browser={
  contextualIdentities:{query:async({name}:{name:string})=>[{name,cookieStoreId:'firefox-container-1'}]},
  permissions:{contains:async()=>true},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{}},
  tabs:{
   create:async()=>{counts.create++;return {id:2,windowId:1};},
   update:async()=>{counts.update++;return {id:2,windowId:1};},
   get:async()=>{if(absent)throw absentError;return {id:2,windowId:1,url:'https://www.united.com/en/us/myunited',status:'complete'};},
   remove:async()=>{counts.remove++;assert.equal(absent,true);throw absentError;},
   query:async(options:unknown)=>{counts.query++;assert.deepEqual(options,{});if(!confirmedAbsent)throw Error('inventory unavailable');return [];},
  },
  scripting:{executeScript:async()=>{counts.executeScript++;absent=true;return [{result:'synthetic unexpected readiness',documentId:'synthetic-document'}];}},
 } as unknown as FirefoxBrowser;
 const api=await firefoxAccountApi(browser,'united','synthetic_cleanup_fixture');
 const request:UnitedSearchRequest={action:'united-search',source:'united',profile:'synthetic_cleanup_fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{origin:'SEA',destination:'LAX',depart:'2027-01-12',returnDate:null,outboundFlight:null,outboundFare:null}};
 const result=await performUnitedSearch(request,api,new AbortController().signal,1000,{observeTiming:true});
 assert.equal(result.status,'search-error');assert.equal(validUnitedSearchResult(result),true);
 assert.ok(result.timings);assert.ok(result.cost);
 assert.deepEqual(counts,{create:1,update:1,executeScript:1,remove:1,query:1});
 // Unknown absence stays false even though AccountTab.close's lookup-error path
 // resolved locally. The unchanged host gate rejects that acknowledgement.
 assert.equal(api.cleanupComplete(),confirmedAbsent);
});
