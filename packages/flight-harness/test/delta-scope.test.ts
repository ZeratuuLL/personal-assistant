import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeDeltaDomCapture} from '../src/providers/delta-normalize.js';
import {deltaCabinProducts,deltaProductTier,type DeltaDomCapture,type DeltaDomOption} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {captureScope,matchesCaptureLeg,matchesCaptureTier,effectiveCaptureScope,serializeCaptureScope,type CaptureScope} from '../../browser-extension/src/capture-scope.js';
import {applyFilters,timeWindow,productFilter,type Filters} from '../src/filters.js';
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
