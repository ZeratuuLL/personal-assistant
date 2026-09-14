import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';import {validDeltaDomSearchResult,type DeltaDomSearchRequest} from '../src/delta-dom-search-protocol.js';import type {TabsApi} from '../src/account-tabs.js';
const identity='SYNTHETIC_ACCOUNT',salt='a'.repeat(64),request:DeltaDomSearchRequest={action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')},query:{origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null},captureFilters:{outboundDeparture:[[0,1]]}};
for(const mode of ['observed-slow','all-sold-out','complete','stalled','second-page','third-page','missing','injection','refused','final-partial'] as const)test('Delta initial pagination is bounded and never replayed: '+mode,async()=>{
 const now=Date.now;let jump=0,url='about:blank',document=0,shows=0,reads=0,removed=0;Date.now=()=>now()+jump;
 const row={key:'fixture',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:mode==='all-sold-out'?[]:['BMAIN']};
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},tabs:{create:async()=>({id:2}),update:async(_id,o)=>{if(o.url){url=o.url;document++;}return {id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;}},scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
 let result:unknown;
 if(!o.target.documentIds)result='ready';else if(o.func.name==='airlineIdentity')result={state:'authenticated',identity};else if(o.func.name==='deltaSearchObserver')result={state:'unavailable'};else if(o.func.name==='deltaSearchForm')result='submitted';else if(o.func.name==='deltaResultsLocation')result='ready';else if(o.func.name==='deltaDomSearchPage'){
 const action=o.args[0];
 if(action==='show-more-results'){shows++;if(mode==='injection')throw Error('PRIVATE');result=mode==='refused'?{state:'error',reason:'query-mismatch'}:{state:'acted'};}
 else if(action==='open-filter')result={state:'acted'};
 else if(action==='state'){
 reads++;const partial=mode!=='all-sold-out'&&(reads===1||mode==='stalled'||mode==='missing'||mode==='second-page'&&reads===2||mode==='third-page'||mode==='final-partial'&&reads>=3);
 if(partial){const n=mode==='second-page'&&reads>=2?40:mode==='third-page'?Math.min(30,reads*10):20;result={state:'waiting',reason:'row-count-mismatch',list:{total:50,visibleGrids:n,allGrids:n,indexedGrids:n,otherGrids:0,indices:Array.from({length:n},(_,i)=>i),truncated:false,controls:mode==='missing'?[]:[{label:'see-more',enabled:true}]}};if(reads>=4)jump+=21000;if(mode==='observed-slow')jump+=360000;}
 else result={state:'rows',rows:[row]};
 }else throw Error('Filtered rows must not open panels');
 }else throw Error('Unexpected fixture '+o.func.name);
 return [{result:result as T,documentId:'fixture-'+document}];}}};
 try{const result=await performDeltaDomSearch(mode==='all-sold-out'?Object.fromEntries(Object.entries(request).filter(([k])=>k!=='captureFilters')) as unknown as DeltaDomSearchRequest:request,api,new AbortController().signal,mode==='observed-slow'?10:undefined,mode==='observed-slow');assert.ok(validDeltaDomSearchResult(result),JSON.stringify(result));assert.equal(removed,1);assert.equal(shows,mode==='missing'||mode==='all-sold-out'?0:mode==='second-page'||mode==='third-page'?2:1);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);if(mode==='complete'||mode==='second-page'||mode==='observed-slow')assert.equal(result.status,'captured');else assert.equal(result.status,'search-error');if(mode==='all-sold-out')assert.deepEqual(result,{status:'search-error',reason:'no-results'});}finally{Date.now=now;}
});
