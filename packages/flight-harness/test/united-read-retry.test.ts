import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ProfileStore} from '../src/profile.js';import {establishExtensionBinding} from '../src/extension-binding.js';import {searchUnited} from '../src/providers/united-search.js';
import {createSearchService} from '../src/core.js';import {main} from '../src/cli.js';import {adapterFor} from '../src/providers/registry.js';
import type {Connection} from '../../browser-extension/src/install.js';import type {UnitedSearchRequest} from '../../browser-extension/src/united-search-protocol.js';
import type {createAccountHost} from '../../credential-worker/src/extension-host.js';
const transient={status:'search-error',reason:'page-unrecognized',execution:{stage:'outbound-state-run',cause:'injection-failed'}};
async function scenario(sequence:unknown[]){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-read-retry-')),store=new ProfileStore(path.join(root,'profiles'));
 try{
  store.create('united','fixture');const directory=store.require('united','fixture');
  const connection:Connection={version:2,port:51234,token:'a'.repeat(64),publicKey:'unused synthetic',extensionId:'a'.repeat(32),extensionDirectory:path.join(root,'extension')};
  establishExtensionBinding(directory,'united','fixture',connection.extensionId,'SYNTHETICACCOUNT',{passwordAttempted:true});
  // Test the ordinary CLI/core/adapter/recovery composition; substitute only the
  // browser transport, account provenance and lock with private synthetic state.
  let locked=false,closed=0,logins=0;const requests:UnitedSearchRequest[]=[];
  store.withLock=async(_source,_profile,work)=>{assert.equal(locked,false);locked=true;try{return await work(directory);}finally{locked=false;}};
  const host=(async()=>({wait:async()=>{},close:async()=>{closed++;},run:async(r:UnitedSearchRequest)=>{
   assert.equal(locked,true);assert.equal(closed,requests.length,'previous transport closed before retry');requests.push(structuredClone(r));const step=sequence[requests.length-1];if(step!==null)return step;
   return {status:'captured',data:{phase:'outbound',selectedOutbound:null,captureFilters:r.captureFilters,options:[{key:'synthetic',origin:r.query.origin,destination:r.query.destination,departureTime:'17:23',arrivalTime:'19:38',arrivalDate:r.query.depart,durationMinutes:135,stops:0,cabins:['ECO-BASIC'],segments:[{origin:r.query.origin,destination:r.query.destination,departureTime:'17:23',arrivalTime:'19:38',arrivalDayOffset:0,durationMinutes:135,connectionMinutes:null,flightNumber:'UA677',operatingAirline:null}],fares:[{product:'Economy Basic',amount:157,from:false}]}]}};
  }})) as unknown as typeof createAccountHost;
  const service=createSearchService(store,()=>({...adapterFor('united'),routeAdapters:undefined,cacheProvenance:()=> 'synthetic-provenance',login:async()=>{logins++;throw Error('Unexpected auth recovery');},search:(q,capture)=>searchUnited(q,store,{connection:()=>connection,host},capture)}));
  const lines:string[]=[],errors:string[]=[],log=console.log,error=console.error;console.log=(...v)=>lines.push(v.join(' '));console.error=(...v)=>errors.push(v.join(' '));let code:number;
  try{code=await main(['search','--source','united','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2026-11-13','--stops','=0'],service);}finally{console.log=log;console.error=error;}
  assert.equal(logins,0);assert.equal(locked,false);assert.equal(closed,requests.length);assert.deepEqual(requests[0]?.captureFilters,{stops:[0,0]});
  if(requests.length>1)assert.deepEqual(requests[1],requests[0],'identical source/profile/query/filter and identity proof');
  return {code,requests:requests.length,text:lines.join('\n'),errors:errors.join('\n')};
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}
test('ordinary United search retries one failed outbound state read and returns one result without login',async()=>{
 const result=await scenario([transient,null]);assert.equal(result.code,0,result.errors);assert.equal(result.requests,2);assert.match(result.text,/UA677/);assert.match(result.text,/\$157.00/);assert.equal(result.errors,'');
});
test('repeated outbound state execution failures exhaust the existing one-retry budget',async()=>{
 const result=await scenario([transient,transient]);assert.equal(result.code,10);assert.equal(result.requests,2);assert.equal(result.text,'');assert.match(result.errors,/could not be reached/);
});
test('other United errors and untrusted execution metadata never gain this retry',async()=>{
 for(const failure of [
  {...transient,reason:'results-duplicate-rows'},
  ...['outbound-capture-details-run','outbound-capture-fares-run','outbound-select-run','return-state-run','account-before'].map(stage=>({...transient,execution:{...transient.execution,stage}})),
  {...transient,execution:{...transient.execution,cause:'query-mismatch'}},
  {...transient,execution:undefined},
  {...transient,execution:{...transient.execution,private:'untrusted'}},
 ]){const result=await scenario([failure]);assert.equal(result.code,12,JSON.stringify(failure));assert.equal(result.requests,1);assert.equal(result.text,'');}
});
