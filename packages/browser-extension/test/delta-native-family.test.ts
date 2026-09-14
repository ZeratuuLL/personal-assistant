import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performDeltaDomSearch} from '../src/delta-dom-search-flow.js';
import {deltaDomNativeCatalog,deltaDomProducts,deltaDomCabins,deltaCabinProducts,deltaFamilyTiers,deltaProductFamily,deltaProductTiers,validDeltaDomRow,validDeltaDomFare,validDeltaDomQuery,validDeltaDomSearchResult,type DeltaDomRow,type DeltaDomSearchRequest,type DeltaDomPageInput} from '../src/delta-dom-search-protocol.js';
import type {CaptureScope} from '../src/capture-scope.js';
import type {TabsApi} from '../src/account-tabs.js';
const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:null,outboundFlight:null,outboundFare:null};
const base:DeltaDomRow={key:'fixture-row',origin:'SEA',destination:'SFO',departureTime:'17:54',arrivalTime:'20:17',arrivalDate:'2026-11-09',durationMinutes:143,stops:0,flightNumbers:['DL3991'],cabins:['BMAIN','CD1']};
test('native Delta One inventory remains separate from exact products and includes all mixed tiers',()=>{
 assert.equal(deltaDomCabins.length,12);assert.equal(Object.keys(deltaDomProducts).length,11);
 for(const [product,code] of Object.entries(deltaDomProducts)){assert.deepEqual(deltaDomNativeCatalog[code],{family:deltaProductFamily(product as keyof typeof deltaDomProducts),product});assert.ok(deltaCabinProducts(code,'return').includes(product as keyof typeof deltaDomProducts));}
 assert.deepEqual(deltaDomNativeCatalog.CD1,{family:'One',product:null});assert.deepEqual(deltaCabinProducts('CD1','outbound'),[]);assert.deepEqual(deltaCabinProducts('CD1','return'),[]);
 assert.ok(validDeltaDomRow(base));assert.ok(validDeltaDomRow({...base,stops:1,flightNumbers:['DL3991','DL111'],mixedCabins:{CD1:['First','One']}}));
 for(const mixed of [['First','Main'],['One','One'],['One','PRIVATE']])assert.equal(validDeltaDomRow({...base,stops:1,flightNumbers:['DL3991','DL111'],mixedCabins:{CD1:mixed}}),false);
 assert.equal(validDeltaDomRow({...base,cabins:['CD1','CD1']}),false);assert.equal(validDeltaDomRow({...base,cabins:['ED1']}),false);
 assert.deepEqual(deltaFamilyTiers('One',['First','One']),['First']);assert.deepEqual(deltaFamilyTiers('One',['Main','One']),['Main','First']);assert.deepEqual(deltaProductTiers('Main Basic',['Main','One']),['Saver','Main','First']);
 for(const product of ['One Classic','Delta One','First','CD1']){assert.equal(validDeltaDomFare({product,available:true,amount:100,from:true}),false);assert.equal(validDeltaDomQuery({...query,returnDate:'2026-11-11',outboundFlight:'DL3991',outboundFare:product}),false);}
});
async function run(rows:DeltaDomRow[],scope?:CaptureScope,drift=false){
 const identity='SYNTHETIC_ACCOUNT',salt='a'.repeat(64),reads:string[]=[];
 const request:DeltaDomSearchRequest={action:'delta-dom-search',source:'delta',profile:'fixture',expected:{salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')},query,...(scope?{captureFilters:scope}:{})};
 let url='about:blank',document=0,states=0;
 const api:TabsApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},tabs:{create:async()=>({id:2}),update:async(_id,o)=>{if(o.url){url=o.url;document++;}return{id:2};},get:async()=>({id:2,url}),remove:async()=>{}},scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  let result:unknown;
  if(!o.target.documentIds)result='ready';else if(o.func.name==='airlineIdentity')result={state:'authenticated',identity};else if(o.func.name==='deltaSearchObserver')result={state:'unavailable'};else if(o.func.name==='deltaSearchForm')result='submitted';
  else if(o.func.name==='deltaDomSearchPage'){
   assert.deepEqual(o.args[2],deltaDomNativeCatalog,'Serialized parser receives the shared catalog');const action=o.args[0] as string,input=o.args[1] as DeltaDomPageInput;
   if(action==='open-filter')result={state:'acted'};
   else if(action==='state'){
    states++;
    const inventory=drift&&states>2?rows.map(r=>({...r,cabins:['BMAIN']})):rows;
    const summaries=rows.map(({key,mixedCabins,...r})=>{const row={...r,cabins:[]};return {key:JSON.stringify(row),...row};});
    result={state:'rows',rows:input.summaryOnly?summaries:inventory.map((r,i)=>input.cabinSummaryKeys?.includes(summaries[i]!.key)?r:summaries[i])};
   }
   else {reads.push(action+':'+input.key+(input.cabin?':'+input.cabin:''));const row=rows.find(r=>r.key===input.key)!;
    if(action==='read-details')result={state:'details',segments:row.flightNumbers.map((flightNumber,i)=>({origin:i===0?row.origin:'LAX',destination:i===row.flightNumbers.length-1?row.destination:'LAX',departureDate:query.depart,arrivalDate:row.arrivalDate,departureTime:row.departureTime,arrivalTime:row.arrivalTime,durationMinutes:row.durationMinutes,connectionMinutes:i?0:null,flightNumber,operatingAirline:null}))};
    else if(action==='read-fares')result={state:'fares',fares:[{product:'Main Classic',available:true,amount:100,from:false}]};else result={state:'acted'};
   }
  }else throw Error('Unexpected fixture operation '+o.func.name);
  return [{result:result as T,documentId:'fixture-'+document}];
 }}};
 const result=await performDeltaDomSearch(request,api,new AbortController().signal,5000);assert.ok(validDeltaDomSearchResult(result),JSON.stringify(result));return {result,reads};
}
test('all required native families preflight before any secondary reads, including a later row',async()=>{
 for(const scope of [undefined,{tiers:['First']},{tiers:['Main','First']}] as (CaptureScope|undefined)[]){
  const {result,reads}=await run([{...base,key:'supported-first-row',cabins:['BMAIN']},base],scope);assert.deepEqual(result,{status:'search-error',reason:'unsupported-products'});assert.deepEqual(reads,[]);
 }
});
test('Main-only captures exclude native Delta One but preserve inventory and scope',async()=>{
 const {result,reads}=await run([base],{tiers:['Main']});assert.equal(result.status,'captured');if(result.status!=='captured')throw Error('Expected capture');assert.deepEqual(result.data.options[0]!.cabins,['BMAIN','CD1']);assert.deepEqual(result.data.captureFilters,{tiers:['Main']});assert.ok(reads.includes('read-fares:fixture-row:BMAIN'));assert.ok(reads.every(r=>!r.includes(':CD1')));
});
test('leg restrictions exclude unsupported rows before cabin preflight; mixed families require every tier',async()=>{
 const excluded={...base,key:'excluded',departureTime:'23:15',durationMinutes:585,stops:1,flightNumbers:['DL810','DL5216']};
 for(const scope of [{stops:[0,0]},{maxDuration:200},{outboundDeparture:[[1074,1074]]},{outboundArrival:[[0,100]]}] as CaptureScope[]){const {result,reads}=await run([excluded],scope);assert.equal(result.status,'captured');assert.deepEqual(reads,[]);}
 for(const tiers of [['Main'],['First']] as CaptureScope['tiers'][]){const {result,reads}=await run([{...excluded,cabins:['CD1'],mixedCabins:{CD1:['Main','One']}}],{tiers});assert.equal(result.status,'captured');assert.deepEqual(reads,[]);}
 const {result,reads}=await run([{...excluded,cabins:['CD1'],mixedCabins:{CD1:['Main','One']}}],{tiers:['Main','First']});assert.deepEqual(result,{status:'search-error',reason:'unsupported-products'});assert.deepEqual(reads,[]);
});
test('retained native inventory still participates in the complete final row checkpoint',async()=>{
 const {result}=await run([base],{tiers:['Main']},true);assert.deepEqual(result,{status:'search-error',reason:'results-changed'});
});
