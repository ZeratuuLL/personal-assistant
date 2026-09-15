import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {routedSearch,type RoutedSearchAdapter} from '../src/route-search.js';
import {RouteSearchError} from '../src/route-errors.js';
import {FlightError,IdentityRequiredError} from '../src/errors.js';
import {adapterFor} from '../src/providers/registry.js';
import {SearchCache} from '../src/cache.js';
import type {FlightSearch,SearchResult} from '../src/types.js';
import type {Attempt,RecoveryOutcome} from '../src/provider-routes.js';
import type {SearchOptions} from '../src/filters.js';
import type {CaptureScope} from '../../browser-extension/src/capture-scope.js';
const q:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-02-02',returnDate:'2099-02-09',adults:1,children:0,points:false,outboundFlight:'DL351',outboundFare:'Main Classic'};
const capture=(query=q,scope?:CaptureScope):SearchResult=>({query,searchedAt:new Date().toISOString(),outbound:[],coverage:'return-results',warnings:[],...(scope?{captureFilters:scope}:{})});
const failure=()=>new RouteSearchError('NETWORK_ERROR',{kind:'failure',phase:'search',reason:'network-failure',eligibility:'next-route',cleanup:'confirmed'});
const recovered=(changes:Partial<RecoveryOutcome>={}):RecoveryOutcome=>({kind:'failure',reason:'provider-failure',evidence:'validated-v2',passwordSubmission:false,cleanup:'confirmed',human:'none',eligibility:'next-route',...changes});
function fixture(t:{after(fn:()=>void):void}){
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'route-search-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const events:string[]=[],requests:{query:FlightSearch;scope?:CaptureScope}[]=[];let proof='synthetic-a';let attempts:Attempt[]=[];
 const adapter=(route:'firefox'|'chrome',search?:RoutedSearchAdapter['search']):RoutedSearchAdapter=>({route,cacheProvenance:()=>proof,search:async(query,scope)=>{events.push(route);requests.push({query,scope});return search?search(query,scope):capture(query,scope);}});
 const dependencies={record:(value:readonly Attempt[])=>{attempts=[...value];},recover:async()=>{throw Error('Unexpected credential access');}};
 return {directory,events,requests,adapter,dependencies,rotate:()=>{proof='synthetic-b';},attempts:()=>attempts};
}
test('source-owned defaults are Delta Firefox/Chrome, United Chrome, Alaska legacy',()=>{
 assert.deepEqual(adapterFor('delta').routeAdapters?.().map(a=>a.route),['firefox','chrome']);
 assert.deepEqual(adapterFor('united').routeAdapters?.().map(a=>a.route),['chrome']);
 assert.equal(adapterFor('alaska').routeAdapters,undefined);
});
test('ordinary fixed-route request returns valid empty results without fallback',async t=>{
 const f=fixture(t);const result=await routedSearch('delta',f.directory,q,{refresh:true},[f.adapter('firefox'),f.adapter('chrome')],f.dependencies);
 assert.deepEqual(f.events,['firefox']);assert.equal(result.accessRoute,'firefox');assert.equal(result.cache?.source,'live');assert.deepEqual(result.outbound,[]);
 assert.equal(f.attempts()[0]?.outcome,'success');
});
test('fallback preserves exact selected flight/fare and hard scope; caches stay route-partitioned',async t=>{
 const f=fixture(t),options:SearchOptions={filters:{stops:{op:'=',value:0},product:{op:'>=',value:'Main'},returnDeparture:{start:960,end:1080}}};
 const adapters=[f.adapter('firefox',async()=>{throw failure();}),f.adapter('chrome')];
 // An old unpartitioned entry must never service a routed request.
 new SearchCache(path.join(f.directory,'.flight-cache'),Date.now,()=> 'synthetic-a').write(capture());
 const first=await routedSearch('delta',f.directory,q,options,adapters,f.dependencies);
 assert.deepEqual(f.events,['firefox','chrome']);assert.equal(first.accessRoute,'chrome');assert.deepEqual(f.requests[0],f.requests[1]);assert.deepEqual(f.requests[1]?.query,q);
 assert.ok(f.requests[1]?.scope);assert.equal(f.attempts()[0]?.outcome,'failure');assert.equal(f.attempts()[1]?.cache,'live');
 const second=await routedSearch('delta',f.directory,q,options,adapters,f.dependencies);
 assert.equal(second.cache?.source,'cache');assert.deepEqual(f.events,['firefox','chrome','firefox']);
 assert.ok(fs.readdirSync(path.join(f.directory,'.flight-cache','chrome')).length);
});
test('provenance changes during capture stop before writing or trying Chrome',async t=>{
 const f=fixture(t);const adapters=[f.adapter('firefox',async(query)=>{f.rotate();return capture(query);}),f.adapter('chrome')];
 await assert.rejects(routedSearch('delta',f.directory,q,{},adapters,f.dependencies),(e:unknown)=>e instanceof FlightError&&e.code==='ACCOUNT_BINDING_INVALID');
 assert.deepEqual(f.events,['firefox']);assert.equal(fs.existsSync(path.join(f.directory,'.flight-cache','firefox')),false);
 assert.equal(f.attempts()[0]?.phase,'cache-guard');
});
test('unknown exceptions and unconfirmed cleanup do not become fallback eligibility',async t=>{
 for(const error of [new Error('private detail'),new RouteSearchError('NETWORK_ERROR',{kind:'failure',phase:'search',reason:'network-failure',eligibility:'next-route',cleanup:'unknown'})]){
  const f=fixture(t);await assert.rejects(routedSearch('delta',f.directory,q,{},[f.adapter('firefox',async()=>{throw error;}),f.adapter('chrome')],f.dependencies));assert.deepEqual(f.events,['firefox']);
 }
});
test('both sessions precede credentials; only proven no-submit failure permits Chrome recovery',async t=>{
 const f=fixture(t);let authenticated=false;
 const adapters=[f.adapter('firefox',async()=>{throw new IdentityRequiredError();}),f.adapter('chrome',async(query,scope)=>{if(!authenticated)throw new IdentityRequiredError();return capture(query,scope);})];
 const result=await routedSearch('delta',f.directory,q,{refresh:true},adapters,{...f.dependencies,recover:async(_s,_p,route)=>{
  f.events.push(route.browser+':recover:'+route.humanPolicy);
  if(route.browser==='firefox')return recovered();authenticated=true;return recovered({kind:'authenticated',reason:'none',passwordSubmission:true});
 }});
 assert.equal(result.accessRoute,'chrome');assert.deepEqual(f.events,['firefox','chrome','firefox:recover:after-password','chrome:recover:allow','chrome']);
 assert.deepEqual(f.requests.map(r=>r.query),[q,q,q]);
});
test('uncertain password dispatch stops before another recovery',async t=>{
 const f=fixture(t);const adapters=[f.adapter('firefox',async()=>{throw new IdentityRequiredError();}),f.adapter('chrome',async()=>{throw new IdentityRequiredError();})];
 await assert.rejects(routedSearch('delta',f.directory,q,{},adapters,{...f.dependencies,recover:async(_s,_p,route)=>{f.events.push(route.browser+':recover');return recovered({passwordSubmission:'unknown'});}}),(e:unknown)=>e instanceof FlightError&&e.code==='RECOVERY_FAILED');
 assert.deepEqual(f.events,['firefox','chrome','firefox:recover']);
});
