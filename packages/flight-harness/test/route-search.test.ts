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
 const adapter=(search?:RoutedSearchAdapter['search']):RoutedSearchAdapter=>({route:'chrome',cacheProvenance:()=>proof,search:async(query,scope)=>{events.push('chrome');requests.push({query,scope});return search?search(query,scope):capture(query,scope);}});
 const dependencies={record:(value:readonly Attempt[])=>{attempts=[...value];},recover:async()=>{throw Error('Unexpected credential access');}};
 return {directory,events,requests,adapter,dependencies,rotate:()=>{proof='synthetic-b';},attempts:()=>attempts};
}
function snapshot(root:string):unknown[] {
 return fs.readdirSync(root).sort().map(name=>{
  const file=path.join(root,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?snapshot(file):fs.readFileSync(file,'utf8')];
 });
}
test('source-owned defaults are Delta Chrome, United Chrome, Alaska legacy',()=>{
 assert.deepEqual(adapterFor('delta').routeAdapters?.().map(a=>a.route),['chrome']);
 assert.deepEqual(adapterFor('united').routeAdapters?.().map(a=>a.route),['chrome']);
 assert.equal(adapterFor('alaska').routeAdapters,undefined);
});
test('a Delta search plans exactly the Chrome route and returns valid empty results',async t=>{
 const f=fixture(t);const result=await routedSearch('delta',f.directory,q,{refresh:true},[f.adapter()],f.dependencies);
 assert.deepEqual(f.events,['chrome']);assert.equal(result.accessRoute,'chrome');assert.equal(result.cache?.source,'live');assert.deepEqual(result.outbound,[]);
 assert.deepEqual(f.attempts().map(a=>[a.route,a.operation,a.outcome]),[['chrome','session-search','success']]);
});
test('a Firefox route is refused before any search',async t=>{
 const f=fixture(t),former={...f.adapter(),route:'firefox'} as unknown as RoutedSearchAdapter;
 for(const adapters of [[former,f.adapter()],[former]])await assert.rejects(routedSearch('delta',f.directory,q,{},adapters,f.dependencies),(e:unknown)=>e instanceof FlightError&&e.code==='UNEXPECTED_RESPONSE');
 assert.deepEqual(f.events,[]);
});
test('the search keeps the exact selected flight/fare and hard scope; saved results stay in the Chrome partition',async t=>{
 const f=fixture(t),options:SearchOptions={filters:{stops:{op:'=',value:0},product:{op:'>=',value:'Main'},returnDeparture:{start:960,end:1080}}};
 // An old unpartitioned entry must never service a routed request.
 new SearchCache(path.join(f.directory,'.flight-cache'),Date.now,()=> 'synthetic-a').write(capture());
 const first=await routedSearch('delta',f.directory,q,options,[f.adapter()],f.dependencies);
 assert.deepEqual(f.events,['chrome']);assert.equal(first.accessRoute,'chrome');assert.deepEqual(f.requests[0]?.query,q);
 assert.ok(f.requests[0]?.scope);assert.equal(f.attempts()[0]?.cache,'live');
 const second=await routedSearch('delta',f.directory,q,options,[f.adapter()],f.dependencies);
 assert.equal(second.cache?.source,'cache');assert.deepEqual(f.events,['chrome']);
 assert.ok(fs.readdirSync(path.join(f.directory,'.flight-cache','chrome')).length);
});
test('Delta results saved under the former Firefox route are left on disk, unused and unmigrated',async t=>{
 const f=fixture(t),former=path.join(f.directory,'.flight-cache','firefox');
 const old={...capture(),warnings:['SAVED-UNDER-THE-FORMER-ROUTE']};
 new SearchCache(former,Date.now,()=> 'synthetic-a').write(old);
 const before=snapshot(former);assert.ok(before.length);
 const result=await routedSearch('delta',f.directory,q,{},[f.adapter()],f.dependencies);
 assert.equal(result.cache?.source,'live');assert.doesNotMatch(JSON.stringify(result),/SAVED-UNDER-THE-FORMER-ROUTE/);assert.deepEqual(f.events,['chrome']);
 assert.deepEqual(snapshot(former),before);
});
test('provenance changes during capture stop before writing',async t=>{
 const f=fixture(t);const adapters=[f.adapter(async(query)=>{f.rotate();return capture(query);})];
 await assert.rejects(routedSearch('delta',f.directory,q,{},adapters,f.dependencies),(e:unknown)=>e instanceof FlightError&&e.code==='ACCOUNT_BINDING_INVALID');
 assert.deepEqual(f.events,['chrome']);assert.equal(fs.existsSync(path.join(f.directory,'.flight-cache','chrome')),false);
 assert.equal(f.attempts()[0]?.phase,'cache-guard');
});
test('a failed search is reported once; unknown exceptions and unconfirmed cleanup stay terminal',async t=>{
 for(const error of [failure(),new Error('private detail'),new RouteSearchError('NETWORK_ERROR',{kind:'failure',phase:'search',reason:'network-failure',eligibility:'next-route',cleanup:'unknown'})]){
  const f=fixture(t);await assert.rejects(routedSearch('delta',f.directory,q,{},[f.adapter(async()=>{throw error;})],f.dependencies));assert.deepEqual(f.events,['chrome']);
 }
});
test('the session precedes credentials; one Chrome recovery with the allow policy resumes the same search',async t=>{
 const f=fixture(t);let authenticated=false;
 const adapters=[f.adapter(async(query,scope)=>{if(!authenticated)throw new IdentityRequiredError();return capture(query,scope);})];
 const result=await routedSearch('delta',f.directory,q,{refresh:true},adapters,{...f.dependencies,recover:async(_s,_p,route)=>{
  f.events.push(route.browser+':recover:'+route.humanPolicy);
  authenticated=true;return recovered({kind:'authenticated',reason:'none',passwordSubmission:true});
 }});
 assert.equal(result.accessRoute,'chrome');assert.deepEqual(f.events,['chrome','chrome:recover:allow','chrome']);
 assert.deepEqual(f.requests.map(r=>r.query),[q,q]);
});
test('a failed or uncertain recovery is not followed by another recovery',async t=>{
 for(const passwordSubmission of [false,'unknown'] as const){
  const f=fixture(t);const adapters=[f.adapter(async()=>{throw new IdentityRequiredError();})];
  await assert.rejects(routedSearch('delta',f.directory,q,{},adapters,{...f.dependencies,recover:async(_s,_p,route)=>{f.events.push(route.browser+':recover');return recovered({passwordSubmission});}}),(e:unknown)=>e instanceof FlightError&&e.code==='RECOVERY_FAILED');
  assert.deepEqual(f.events,['chrome','chrome:recover']);
 }
});
