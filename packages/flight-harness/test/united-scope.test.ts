import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ProfileStore} from '../src/profile.js';import {establishExtensionBinding} from '../src/extension-binding.js';import {searchUnited} from '../src/providers/united-search.js';
import type {Connection} from '../../browser-extension/src/install.js';import type {UnitedCapture,UnitedSearchRequest} from '../../browser-extension/src/united-search-protocol.js';
import type {createAccountHost} from '../../credential-worker/src/extension-host.js';
const query={provider:'united' as const,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
test('source rejects missing or changed capture scope; initial captures remove return-only constraints',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'united-scope-')),store=new ProfileStore(path.join(root,'profiles'));
 try{
  store.create('united','fixture');const directory=store.require('united','fixture');
  const connection:Connection={version:2,port:51234,token:'a'.repeat(64),publicKey:'unused synthetic',extensionId:'a'.repeat(32),extensionDirectory:path.join(root,'extension')};
  establishExtensionBinding(directory,'united','fixture',connection.extensionId,'SYNTHETICACCOUNT',{passwordAttempted:true});
  // This unit test substitutes transport and locking, without a real browser or credentials.
  store.withLock=async(_source,_profile,work)=>work(directory);
  let change:'same'|'missing'|'changed'='same',request:UnitedSearchRequest|undefined;
  const row={key:'synthetic',origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDate:query.depart,durationMinutes:135,stops:0,cabins:['ECO-BASIC'] as const,segments:[{origin:'SEA',destination:'SFO',departureTime:'17:23',arrivalTime:'19:38',arrivalDayOffset:0,durationMinutes:135,connectionMinutes:null,flightNumber:'UA677',operatingAirline:null}],fares:[{product:'Economy Basic' as const,amount:157,from:true}]};
  const host=(async()=>({wait:async()=>{},close:async()=>{},run:async(r:UnitedSearchRequest)=>{
   request=r;const data:UnitedCapture={phase:'outbound',options:[{...row,cabins:[...row.cabins]}],selectedOutbound:null};
   if(change==='changed')data.captureFilters={tiers:['Saver']};else if(change==='same'&&r.captureFilters)data.captureFilters=r.captureFilters;
   return {status:'captured',data};
  }})) as unknown as typeof createAccountHost;
  const deps={connection:()=>connection,host},scope={outboundDeparture:[[1020,1080]] as [number,number][],returnDeparture:[[960,1080]] as [number,number][]};
  const result=await searchUnited(query,store,deps,scope);assert.deepEqual(result.captureFilters,{outboundDeparture:[[1020,1080]]});
  assert.deepEqual(request?.captureFilters,result.captureFilters);assert.ok(scope.returnDeparture,'Input was not mutated');
  change='missing';await assert.rejects(searchUnited(query,store,deps,scope),{code:'UNEXPECTED_RESPONSE'});
  change='changed';await assert.rejects(searchUnited(query,store,deps,scope),{code:'UNEXPECTED_RESPONSE'});
  change='same';await searchUnited(query,store,deps,{returnDeparture:[[960,1080]]});assert.equal(request?.captureFilters,undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
