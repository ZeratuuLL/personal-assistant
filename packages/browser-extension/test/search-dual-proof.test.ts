import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';
import {performUnitedSearch} from '../src/united-search-flow.js';
import {validDeltaDomSearchRequest,validDeltaDomSearchResult,type DeltaDomSearchRequest} from '../src/delta-dom-search-protocol.js';
import {validUnitedSearchRequest,validUnitedSearchResult,type UnitedSearchRequest} from '../src/united-search-protocol.js';
import type {AccountProof} from '../src/account-protocol.js';
import type {TabsApi} from '../src/account-tabs.js';

// Actual producers with synthetic API responses; no live browser or account.
const intended='SYNTHETIC_INTENDED',other='SYNTHETIC_OTHER';
const proof=(identity:string,salt:string):AccountProof=>({salt:salt.repeat(64),identityDigest:createHash('sha256').update(salt.repeat(64)+'\0'+identity).digest('hex')});
const primary=proof(intended,'a'),secondary=proof(intended,'b'),conflicting=proof(other,'c');
function request(source:'delta'):DeltaDomSearchRequest;
function request(source:'united'):UnitedSearchRequest;
function request(source:'delta'|'united'):DeltaDomSearchRequest|UnitedSearchRequest;
function request(source:'delta'|'united'):DeltaDomSearchRequest|UnitedSearchRequest {
 const common={profile:'synthetic',expected:primary,secondaryExpected:secondary,query:{origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null},captureFilters:{outboundDeparture:[[0,1] as [number,number]]}};
 return source==='delta'?{...common,action:'delta-dom-search',source}:{...common,action:'united-search',source};
}

for(const source of ['delta','united'] as const)test(`${source} search requires a complete optional secondary proof and keeps legacy request shapes`,()=>{
 const req=request(source),validate=source==='delta'?validDeltaDomSearchRequest:validUnitedSearchRequest;
 assert.equal(validate(req),true);const legacy={...req};delete legacy.secondaryExpected;assert.equal(validate(legacy),true);
 for(const secondaryExpected of [undefined,null,{},[],[secondary],[[secondary]],{...secondary,salt:['b'.repeat(64)]},{...secondary,identityDigest:'bad'},{...secondary,extra:true}])assert.equal(validate({...req,secondaryExpected}),false);
 for(const expected of [undefined,null,{},[primary]])assert.equal(validate({...req,expected}),false);
 assert.equal(validate({...req,credential:{password:'PRIVATE'}}),false);
});

function fixture(source:'delta'|'united',before=intended,after=intended,onFinal=()=>{},noResults=false) {
 let url='about:blank',document=0,created=0,removed=0,formSubmits=0,filters=0,states=0,final=false;
 const row={key:'synthetic-row',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0};
 const api:TabsApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>assert.fail('Search must not show a human page')},
  tabs:{create:async()=>{created++;return {id:2};},update:async(_id,o)=>{
   if(o.url){url=o.url;document++;if(document===3){final=true;onFinal();}}
   return {id:2};
  },get:async()=>({id:2,windowId:1,url}),remove:async()=>{removed++;}},
  scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   let result:unknown;
   if(!o.target.documentIds)result='ready';
   else{
    assert.deepEqual(o.target.documentIds,['synthetic-'+document]);
    if(o.func.name==='airlineIdentity'||o.func.name==='unitedAccountSummaryIdentity')result={state:'authenticated',identity:final?after:before};
    else if(o.func.name==='deltaSearchObserver'||o.func.name==='unitedFlightObserver')result={state:'unavailable'};
    else if(o.func.name==='deltaSearchForm'){assert.equal(o.args[0],'submit');formSubmits++;result='submitted';}
    else if(o.func.name==='deltaResultsLocation')result='ready';
    else if(noResults&&(o.func.name==='deltaDomSearchPage'||o.func.name==='unitedSearchPage')){states++;result={state:'error',reason:'no-results'};}
    else if(o.func.name==='deltaDomSearchPage'){
     if(o.args[0]==='open-filter'){filters++;result={state:'acted'};}
     else {assert.equal(o.args[0],'state','Excluded rows must not open panels or select a flight');states++;result={state:'rows',rows:[{...row,flightNumbers:['DL3991'],cabins:['BMAIN']}]};}
    }else if(o.func.name==='unitedSearchPage'){
     assert.equal(o.args[0],'state','Excluded rows must not open panels or select a flight');states++;result={state:'rows',rows:[{...row,cabins:['ECO-BASIC']}]};
    }else assert.fail('Search must not dispatch any account mutation: '+o.func.name);
   }
   return [{documentId:'synthetic-'+document,result:result as T}];
  }},
 };
 return {api,counts:()=>({created,removed,formSubmits,filters,states,navigations:document})};
}
async function search(req:DeltaDomSearchRequest|UnitedSearchRequest,api:TabsApi,observing:boolean) {
 const signal=new AbortController().signal;
 const result=req.source==='delta'?await performDeltaDomSearch(req,api,signal,undefined,observing):await performUnitedSearch(req,api,signal,undefined,{observeTiming:observing});
 assert.ok(req.source==='delta'?validDeltaDomSearchResult(result):validUnitedSearchResult(result),JSON.stringify(result));
 assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC_INTENDED|SYNTHETIC_OTHER|identityDigest|"salt"/);
 return result;
}

for(const source of ['delta','united'] as const)for(const observing of [false,true])for(const observed of [intended,other])test(`${source} before check refuses either one-proof match, observing=${observing}, identity=${observed}`,async()=>{
 const req=request(source);req.secondaryExpected=conflicting;
 const f=fixture(source,observed),r=await search(req,f.api,observing);
 assert.equal(r.status,'account-required');if(r.status==='account-required')assert.equal(r.account.status,'binding-conflict');
 assert.deepEqual(f.counts(),{created:1,removed:1,formSubmits:0,filters:0,states:0,navigations:1});
});

for(const source of ['delta','united'] as const)for(const observing of [false,true])for(const dual of [false,true])test(`${source} matching account checks retain successful empty filtered capture, observing=${observing}, dual=${dual}`,async()=>{
 const req=request(source);if(!dual)delete req.secondaryExpected;
 const f=fixture(source),r=await search(req,f.api,observing);
 assert.equal(r.status,'captured');if(r.status==='captured')assert.deepEqual(r.data.options,[]);
 assert.equal(f.counts().navigations,3);assert.equal(f.counts().removed,1);
 assert.equal(f.counts().formSubmits,source==='delta'?1:0);assert.equal(f.counts().filters,source==='delta'?1:0);
});

for(const source of ['delta','united'] as const)for(const observing of [false,true])for(const match of ['primary','secondary','neither'] as const)test(`${source} final check with ${match} matching does not release a capture, observing=${observing}`,async()=>{
 const req=request(source);
 // Deliberately rotate one in-memory request proof at the final boundary. This
 // makes each final-proof input discriminating after a valid initial dual match;
 // it does not claim that an actual browser can change the request's bindings.
 const f=fixture(source,intended,match==='neither'?other:intended,()=>{
  if(match==='primary')req.secondaryExpected=conflicting;
  if(match==='secondary')req.expected=conflicting;
 });
 const r=await search(req,f.api,observing);
 assert.equal(r.status,'account-required');if(r.status==='account-required')assert.equal(r.account.status,match==='neither'?'identity-mismatch':'binding-conflict');
 assert.equal(f.counts().navigations,3);assert.equal(f.counts().removed,1);
 assert.equal(f.counts().formSubmits,source==='delta'?1:0);assert.equal(f.counts().filters,source==='delta'?1:0);
});

for(const source of ['delta','united']as const)for(const observing of [false,true])for(const conflict of [false,true])test(`${source} genuine no-results verifies final identity, observing=${observing}, conflict=${conflict}`,async()=>{
 const req=request(source);const f=fixture(source,intended,intended,()=>{if(conflict)req.secondaryExpected=conflicting;},true);
 const result=await search(req,f.api,observing);
 if(conflict){assert.equal(result.status,'account-required');if(result.status==='account-required')assert.equal(result.account.status,'binding-conflict');}
 else{assert.equal(result.status,'search-error');if(result.status==='search-error')assert.equal(result.reason,'no-results');}
 assert.equal(f.counts().navigations,3);assert.equal(f.counts().removed,1);
});
