import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {ProfileStore} from '../src/profile.js';import {establishExtensionBinding} from '../src/extension-binding.js';import {searchDeltaDom} from '../src/providers/delta-dom-search.js';
import {normalizeDeltaDomCapture,deltaDomQuery} from '../src/providers/delta-normalize.js';
import {validDeltaDomCapture,validDeltaDomSearchRequest,deltaCabinProducts,deltaProductTier,type DeltaDomCapture,type DeltaDomSearchRequest,type DeltaDomOption} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {captureScope,matchesCaptureLeg,matchesCaptureTier,effectiveCaptureScope,serializeCaptureScope,type CaptureScope} from '../../browser-extension/src/capture-scope.js';
import {applyFilters,timeWindow,productFilter,type Filters} from '../src/filters.js';
import type {Connection} from '../../browser-extension/src/install.js';import type {createAccountHost} from '../../credential-worker/src/extension-host.js';
const query={provider:'delta' as const,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
const row=():DeltaDomOption=>({key:'synthetic',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:query.depart,durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:['BMAIN','BDCP','CFIRST'],segments:[{origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',departureDate:query.depart,arrivalDate:query.depart,durationMinutes:143,connectionMinutes:null,flightNumber:'DL3991',operatingAirline:null}],fares:[{product:'Main Basic',available:true,amount:202,from:true},{product:'Main Classic',available:true,amount:282,from:true},{product:'Comfort Basic',available:true,amount:292,from:true},{product:'First Classic',available:true,amount:500,from:true}]});
const full=():DeltaDomCapture=>({phase:'outbound',options:[row()],selectedOutbound:null});
test('staged sources clone the same effective scope and never constrain an initial search by return windows',()=>{
 const scope:CaptureScope={returnArrival:[[1200,1260]],tiers:['Saver'],outboundDeparture:[[1020,1080]],returnDeparture:[[960,1080]]};
 const initial=effectiveCaptureScope(scope,false)!;assert.equal(serializeCaptureScope(initial),'\u007b"outboundDeparture":[[1020,1080]],"tiers":["Saver"]}');
 const selected=effectiveCaptureScope(scope,true)!;assert.deepEqual(selected,scope);selected.tiers!.pop();assert.deepEqual(scope.tiers,['Saver']);
 initial.outboundDeparture![0]![0]=1;assert.equal(scope.outboundDeparture![0]![0],1020);
 assert.equal(effectiveCaptureScope({returnDeparture:[[960,1080]]},false),undefined);assert.equal(effectiveCaptureScope(undefined,false),undefined);
 assert.throws(()=>effectiveCaptureScope({} as CaptureScope,false));assert.throws(()=>effectiveCaptureScope({tiers:['unknown']} as unknown as CaptureScope,true));
});
test('Delta early predicates match normalized local filters; Main family includes both Saver and Main products',()=>{
 const source=full(),normalized=normalizeDeltaDomCapture(source,query),filters:Filters[]=[];
 for(const w of ['17:53-17:55','17:54-17:54','17:55-17:56','23:00-18:00','18:00-01:00'])filters.push({outboundDeparture:timeWindow(w)});
 for(const w of ['20:16-20:18','20:18-20:20','23:00-20:17'])filters.push({outboundArrival:timeWindow(w)});
 for(const op of ['=','>=','<=','>','<'] as const)for(const value of [0,1])filters.push({stops:{op,value}});
 for(const maxDuration of [142,143,144])filters.push({maxDuration});
 for(const text of ['=Saver','=Main','>=Main','<=Main','>First'])filters.push({product:productFilter(text)});
 for(const f of filters){const scope=captureScope(f),option=row();const early=matchesCaptureLeg(scope,'outbound',option)?{...option,fares:option.fares.filter(f=>matchesCaptureTier(scope,deltaProductTier(f.product)))}:undefined;
  const captured:DeltaDomCapture={...source,options:early?.fares.length?[early]:[],...(scope?{captureFilters:scope}:{})};
  assert.deepEqual(applyFilters(normalizeDeltaDomCapture(captured,query),f).outbound,applyFilters(normalized,f).outbound,JSON.stringify(f));
 }
 assert.deepEqual(deltaCabinProducts('BMAIN','outbound').map(deltaProductTier),['Saver','Main','Main']);
 assert.deepEqual(deltaCabinProducts('BDCP','outbound').map(deltaProductTier),['Main','Main','Main']);
 assert.deepEqual(deltaCabinProducts('CFIRST','outbound').map(deltaProductTier),['First','First','First']);
 assert.deepEqual(deltaCabinProducts('CMAIN','return'),['Main Classic']);assert.deepEqual(deltaCabinProducts('BMAIN','return'),['Main Basic']);
});
test('Delta scoped protocol guards empty captures and preserves scope through normalization',()=>{
 const scope:CaptureScope={tiers:['Saver']},data={...full(),captureFilters:scope};assert.ok(validDeltaDomCapture(data));assert.deepEqual(normalizeDeltaDomCapture(data,query).captureFilters,scope);
 const request={action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:deltaDomQuery(query),captureFilters:scope};assert.ok(validDeltaDomSearchRequest(request));
 for(const captureFilters of [{},null,undefined,{private:'secret'},{tiers:['Other']}]){assert.equal(validDeltaDomCapture({...data,captureFilters}),false);assert.equal(validDeltaDomSearchRequest({...request,captureFilters}),false);}
 assert.equal(validDeltaDomCapture({...full(),options:[]}),false);assert.ok(validDeltaDomCapture({...data,options:[]}));
 const back={phase:'return' as const,options:[],captureFilters:scope,selectedOutbound:row()};assert.ok(validDeltaDomCapture(back));assert.equal(validDeltaDomCapture({...back,selectedOutbound:null}),false);
 assert.equal(normalizeDeltaDomCapture(back,{...query,outboundFlight:'DL3991',outboundFare:'Main Basic'}).outbound.length,0);
 assert.equal(validDeltaDomCapture({...data,password:'secret'}),false);
});
test('Delta source rejects missing or changed scope echoes before returning cacheable data',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delta-scope-')),store=new ProfileStore(path.join(root,'profiles'));
 try{
  store.create('delta','fixture');const directory=store.require('delta','fixture');const connection:Connection={version:2,port:51234,token:'a'.repeat(64),publicKey:'unused synthetic',extensionId:'a'.repeat(32),extensionDirectory:path.join(root,'extension')};
  establishExtensionBinding(directory,'delta','fixture',connection.extensionId,'SYNTHETICACCOUNT',{passwordAttempted:true});store.withLock=async(_source,_profile,work)=>work(directory);
  let change:'same'|'missing'|'changed'='same',request:DeltaDomSearchRequest|undefined;
  const host=(async()=>({wait:async()=>{},close:async()=>{},run:async(r:DeltaDomSearchRequest)=>{request=r;const data=full();if(change==='changed')data.captureFilters={tiers:['Saver']};else if(change==='same'&&r.captureFilters)data.captureFilters=r.captureFilters;return {status:'captured',data};}})) as unknown as typeof createAccountHost;
  const deps={connection:()=>connection,host},scope:CaptureScope={outboundDeparture:[[1020,1080]],returnDeparture:[[960,1080]]};
  const result=await searchDeltaDom(query,store,deps,scope);assert.deepEqual(result.captureFilters,{outboundDeparture:[[1020,1080]]});assert.deepEqual(request?.captureFilters,result.captureFilters);assert.ok(scope.returnDeparture);
  change='missing';await assert.rejects(searchDeltaDom(query,store,deps,scope),{code:'UNEXPECTED_RESPONSE'});change='changed';await assert.rejects(searchDeltaDom(query,store,deps,scope),{code:'UNEXPECTED_RESPONSE'});
  change='same';await searchDeltaDom(query,store,deps,{returnDeparture:[[960,1080]]});assert.equal(request?.captureFilters,undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
