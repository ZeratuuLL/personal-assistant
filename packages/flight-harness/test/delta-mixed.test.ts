import test from 'node:test';import assert from 'node:assert/strict';
import {deltaProductTiers,deltaCabinProducts,validDeltaDomRow,validDeltaDomFare,validDeltaDomCapture,type DeltaDomOption,type DeltaDomProduct,type DeltaCabinFamily} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {captureScope,matchesCaptureTier} from '../../browser-extension/src/capture-scope.js';
import {normalizeDeltaDomCapture} from '../src/providers/delta-normalize.js';import {applyFilters,productFilter} from '../src/filters.js';
import type {SearchResult} from '../src/types.js';
const query={provider:'delta' as const,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',adults:1,children:0,points:false};
const row=():DeltaDomOption=>({key:'mixed-row',origin:'SEA',destination:'SFO',departureTime:'23:15',arrivalTime:'09:00',arrivalDate:'2026-11-10',durationMinutes:585,stops:1,flightNumbers:['DL810','DL5216'],cabins:['BMAIN','CDCP','CDPS'],mixedCabins:{CDCP:['Comfort','Main'],CDPS:['First','Premium Select']},segments:[
 {flightNumber:'DL810',origin:'SEA',destination:'DTW',departureDate:'2026-11-09',arrivalDate:'2026-11-10',departureTime:'23:15',arrivalTime:'06:27',durationMinutes:252,connectionMinutes:null,operatingAirline:null},
 {flightNumber:'DL5216',origin:'DTW',destination:'SFO',departureDate:'2026-11-10',arrivalDate:'2026-11-10',departureTime:'07:00',arrivalTime:'09:00',durationMinutes:300,connectionMinutes:33,operatingAirline:null}],fares:[
 {product:'Main Basic',available:true,amount:457,from:true},
 {product:'Comfort Classic',available:true,amount:1067,from:true,mixedCabins:['Comfort','Main']},
 {product:'Premium Select Classic',available:true,amount:2850,from:true,mixedCabins:['First','Premium Select']}]});
test('Delta mixed tiers retain native restrictions and every advertised family without inferring Basic',()=>{
 const cases:[DeltaDomProduct,DeltaCabinFamily[]|undefined,string[]][]=[['Main Basic',undefined,['Saver']],['Main Basic',['Main','First'],['Saver','Main','First']],['Comfort Basic',['Comfort','Main'],['Main']],['First Classic',['First','Comfort'],['Main','First']],['Premium Select Classic',['First','Premium Select'],['Main','First']]];
 for(const [p,m,t]of cases)assert.deepEqual(deltaProductTiers(p,m),t);
 assert.deepEqual(deltaCabinProducts('CDPS','outbound'),['Premium Select Classic','Premium Select Extra']);assert.deepEqual(deltaCabinProducts('EDPS','return'),['Premium Select Extra']);
});
test('mixed cabin comparisons agree before and after capture for all operators, with single-tier regressions',()=>{
 const normalized=normalizeDeltaDomCapture({phase:'outbound',options:[row()],selectedOutbound:null},query);
 assert.match(normalized.outbound[0]!.fares[2]!.indicators![0]!,/First \/ Premium Select/);
 for(const op of ['=','<','>','<=','>='])for(const tier of ['Saver','Main','First']){
  const product=productFilter(op+tier),scope=captureScope({product}),original=row();
  const early=original.fares.filter(f=>deltaProductTiers(f.product,f.mixedCabins).every(t=>matchesCaptureTier(scope,t)));
  assert.deepEqual(applyFilters(normalized,{product}).outbound.flatMap(o=>o.fares.map(f=>f.product)),early.map(f=>f.product),op+tier);
  for(const source of ['alaska','united'] as const){const plain:SearchResult={...normalized,query:{...query,provider:source},outbound:[{...normalized.outbound[0]!,fares:(['Saver','Main','First'] as const).map(tier=>({tier,product:tier,available:true,cash:100,currency:'USD',priceBasis:'per-person'}))}]};
   assert.deepEqual(applyFilters(plain,{product}).outbound.flatMap(o=>o.fares.map(f=>f.tier)),(['Saver','Main','First'] as const).filter(t=>matchesCaptureTier(scope,t)));
  }
 }
 const onlyMixed={...normalized,outbound:[{...normalized.outbound[0]!,fares:[normalized.outbound[0]!.fares[2]!]}]};
 assert.equal(applyFilters(onlyMixed,{product:productFilter('=First')}).outbound.length,0);assert.equal(applyFilters(onlyMixed,{product:productFilter('<=Main')}).outbound.length,0);assert.equal(applyFilters(onlyMixed,{product:productFilter('>=Main')}).outbound.length,1);
});
test('strict mixed metadata refuses extra, absent, duplicate, unknown and incoherent families',()=>{
 const r=row();assert.ok(validDeltaDomCapture({phase:'outbound',options:[r],selectedOutbound:null}));
 const {segments,fares,...summary}=r;assert.ok(validDeltaDomRow({...summary,cabins:[],mixedCabins:undefined})===false);const {mixedCabins,...single}=summary;assert.ok(validDeltaDomRow({...single,cabins:[]}));assert.equal(validDeltaDomCapture({phase:'outbound',options:[{...single,segments,fares:[fares[0]!],cabins:[]}],selectedOutbound:null}),false);
 for(const mix of [undefined,{},null,{UNKNOWN:['Main','First']},{CDCP:['Comfort','Comfort']},{CDCP:['Main','First']},{CDCP:['Comfort','PRIVATE']},{CDCP:['Comfort','Main','First']},{CDCP:['Comfort','Main'],private:'secret'}])assert.equal(validDeltaDomRow({...summary,mixedCabins:mix}),false,JSON.stringify(mix));
 const f=fares[2]!;assert.ok(validDeltaDomFare(f));assert.equal(validDeltaDomFare({...f,mixedCabins:['First','First']}),false);assert.equal(validDeltaDomFare({...f,private:'secret'}),false);assert.equal(validDeltaDomFare({...f,product:'Premium Select Basic'}),false);
 for(const mutate of [(o:DeltaDomOption)=>{delete o.fares[2]!.mixedCabins;},(o:DeltaDomOption)=>{o.fares[2]!.mixedCabins=['Premium Select','Main'];},(o:DeltaDomOption)=>{o.fares[0]!.mixedCabins=['Main','First'];}]){const o=row();mutate(o);assert.equal(validDeltaDomCapture({phase:'outbound',options:[o],selectedOutbound:null}),false);}
});
