import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {ihgDistanceAgreementToleranceKm,ihgDistanceBasis,ihgMaxDistanceKm,type IhgPriceQuery} from '../src/hotel/providers/ihg/protocol.js';
import {validIhgCatalogPageResult} from '../src/hotel/providers/ihg/search-page.js';

const source=serializeHotelPage(new URL('../src/hotel/providers/ihg/search-page.ts',import.meta.url),'ihgCatalogPage');
const query:IhgPriceQuery={destination:'Synthetic City',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash']};
const resolved='Synthetic City, Test Region, United States';
const key='KEY_CANARY_DO_NOT_EXPORT_42';
const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
function resultsHref(){const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search');for(const [name,value] of Object.entries({qDest:resolved,qCiD:'23',qCoD:'26',qCiMy:month(query.checkIn),qCoMy:month(query.checkOut),qAdlt:'2',qRms:'1',qChld:'0',qRtP:'6CBARC'}))url.searchParams.set(name,value);return url.href;}
function response(value:unknown){const body=JSON.stringify(value);return {status:200,ok:true,headers:{get:(name:string)=>name.toLowerCase()==='content-length'?String(body.length):'application/json'},text:async()=>body};}
function row(code:string,distanceFrom:unknown,name='Synthetic Hotel',brand='Holiday Inn'){return {hotelCode:code,address:{street1:'1 Test Street',city:'Synthetic City',state:{code:'TS'},zip:'00000',country:{name:'United States'}},distanceFrom,brandInfo:{SPBrandName:brand},profile:{name}};}
async function run(rows:unknown[],options:{maxDistanceKm?:number;name?:string|null;brand?:string|null;rawResults?:string}={}){
 const dom=new JSDOM('<main></main>',{url:resultsHref(),runScripts:'outside-only'}),w=dom.window,calls:any[]=[];
 Object.defineProperty(w,'APIGEE_ENDPOINT',{value:'https://apis.ihg.com/'});Object.defineProperty(w,'APIGEE_APIKEY_VALUE',{value:key});Object.defineProperty(w,'IHG_Page',{value:{Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}}});
 Object.defineProperty(w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});if(calls.length===1)return response([{clarifiedLocation:resolved,latitude:1,longitude:2,searchContext:{documentId:'public-doc'}}]);if(options.rawResults!==undefined)return {status:200,ok:true,headers:{get:()=>null},text:async()=>options.rawResults};return response({data:{getHotels:{hotelInfo:rows}}});}});
 Object.defineProperty(w,'TextEncoder',{value:TextEncoder});
 try{const fn=vm.runInContext('('+source+')',dom.getInternalVMContext());const maxDistanceKm=options.maxDistanceKm??20,name=options.name??null,brand=options.brand??null;const result=JSON.parse(JSON.stringify(await fn(w.location.href,query,resolved,name,brand,0,maxDistanceKm)));return {result,maxDistanceKm,name,brand,calls};}finally{w.close();}
}

test('catalog prefers kilometers, converts miles, cross-checks dual fields, and includes the boundary',async()=>{
 const rows=[row('H0006',{kilometers:-1}),row('H0005',{}),row('H0004',{kilometers:7,miles:1}),row('H0003',{kilometers:5,miles:3.1}),row('H0002',{miles:2}),row('H0001',{kilometers:10})];
 const out=await run(rows,{maxDistanceKm:10});assert.ok(validIhgCatalogPageResult(out.result,query,resolved,null,null,10),JSON.stringify(out.result));
 assert.deepEqual(out.result.properties.map((hotel:any)=>[hotel.code,hotel.distanceKm]),[['H0002',3.218688],['H0003',5],['H0001',10]]);
 assert.deepEqual(out.result.coverage,{catalogHotels:6,matchingHotels:6,withinDistanceHotels:3,distanceUnknownHotels:3,selectedHotels:3,truncated:false,maxDistanceKm:10,basis:ihgDistanceBasis,extent:'requested-radius'});
 assert.equal(ihgDistanceAgreementToleranceKm,0.2);assert.doesNotMatch(JSON.stringify(out.result),new RegExp(key));
});

test('catalog retains all 27 matching in-range candidates and sorts distance then code deterministically',async()=>{
 const rows=Array.from({length:27},(_,index)=>row(`H${String(26-index).padStart(4,'0')}`,{kilometers:(26-index)%4+1}));
 const out=await run(rows,{maxDistanceKm:5});assert.ok(validIhgCatalogPageResult(out.result,query,resolved,null,null,5));
 assert.equal(out.result.properties.length,27);assert.equal(out.result.coverage!.selectedHotels,27);assert.equal(out.result.coverage!.truncated,false);
 const pairs=out.result.properties.map((hotel:any)=>`${hotel.distanceKm}:${hotel.code}`);assert.deepEqual(pairs,[...pairs].sort((a,b)=>{const [ad,ac]=a.split(':'),[bd,bc]=b.split(':');return Number(ad)-Number(bd)||(ac!<bc!?-1:ac!>bc!?1:0);}));
});

test('catalog requests the complete distance boundary in miles and discloses the 120-row provider cap',async()=>{
 const boundary=80.4672,out=await run([],{maxDistanceKm:boundary});
 const body=JSON.parse(out.calls[1]!.init.body),input=body.variables.detailsInput;
 assert.deepEqual(input.fallbackSearch,{minHotels:120,maxRadius:50,incrementRadiusBy:50});
 const rows=Array.from({length:120},(_,index)=>row(`H${String(index).padStart(4,'0')}`,{kilometers:index===0?1:100},index===0?'Target Hotel':'Other Hotel'));
 const capped=await run(rows,{maxDistanceKm:5,name:'Target'});
 assert.ok(validIhgCatalogPageResult(capped.result,query,resolved,'Target',null,5),JSON.stringify(capped.result));
 assert.deepEqual(capped.result.coverage,{catalogHotels:120,matchingHotels:1,withinDistanceHotels:1,distanceUnknownHotels:0,selectedHotels:1,truncated:true,maxDistanceKm:5,basis:ihgDistanceBasis,extent:'requested-radius'});
 const falselyComplete=structuredClone(capped.result);falselyComplete.coverage!.truncated=false;
 assert.equal(validIhgCatalogPageResult(falselyComplete,query,resolved,'Target',null,5),false);
});

test('catalog applies name and brand before distance, then keeps every in-bound property',async()=>{
 const rows=[...Array.from({length:35},(_,index)=>row(`H${String(index).padStart(4,'0')}`,{kilometers:35-index},index===34?'Target Hotel':'Other Hotel',index===33?'Other Brand':'Holiday Inn')),row('X0001',null,'Target Hotel'),row('X0002',{kilometers:1},'Target Hotel','Other Brand')];
 const all=await run(rows,{maxDistanceKm:ihgMaxDistanceKm});assert.ok(validIhgCatalogPageResult(all.result,query,resolved,null,null,ihgMaxDistanceKm));assert.equal(all.result.properties.length,36);assert.deepEqual(all.result.properties.map((hotel:any)=>hotel.distanceKm),[1,1,...Array.from({length:34},(_,i)=>i+2)]);assert.deepEqual(all.result.coverage,{catalogHotels:37,matchingHotels:37,withinDistanceHotels:36,distanceUnknownHotels:1,selectedHotels:36,truncated:false,maxDistanceKm:ihgMaxDistanceKm,basis:ihgDistanceBasis,extent:'requested-radius'});
 const filtered=await run(rows,{maxDistanceKm:40,name:'Target',brand:'Holiday Inn'});assert.ok(validIhgCatalogPageResult(filtered.result,query,resolved,'Target','Holiday Inn',40));assert.deepEqual(filtered.result.properties.map((hotel:any)=>hotel.code),['H0034']);assert.deepEqual(filtered.result.coverage,{catalogHotels:37,matchingHotels:2,withinDistanceHotels:1,distanceUnknownHotels:1,selectedHotels:1,truncated:false,maxDistanceKm:40,basis:ihgDistanceBasis,extent:'requested-radius'});
});

test('catalog and validator reject oversized, private, malformed, and non-closed projections without leaking values',async()=>{
 const oversized=await run([],{rawResults:JSON.stringify({padding:'x'.repeat(1048577)})});assert.equal(oversized.result.status,'site-changed');assert.equal(oversized.result.phase,'results-response-body');assert.equal(oversized.result.coverage,null);
 const secret='api_key=PRIVATE_CATALOG_VALUE',privateName=await run([row('H0001',{kilometers:1},secret)]);assert.equal(privateName.result.status,'site-changed');assert.equal(privateName.result.phase,'property-projection');assert.doesNotMatch(JSON.stringify(privateName.result),/PRIVATE_CATALOG_VALUE/);
 const good=(await run([row('H0001',{kilometers:1})])).result;for(const mutate of [(value:any)=>value.secret='PRIVATE',(value:any)=>value.coverage.basis='provider-road-distance',(value:any)=>value.coverage.withinDistanceHotels=2,(value:any)=>value.properties[0].distanceKm=-1,(value:any)=>value.properties.push(value.properties[0])]){const copy=structuredClone(good);mutate(copy);assert.equal(validIhgCatalogPageResult(copy,query,resolved,null,null,20),false);}
});

test('catalog closes request bounds before any provider request',async()=>{
 for(const distance of [0,ihgMaxDistanceKm+0.0001,Number.NaN]){const out=await run([],{maxDistanceKm:distance});assert.equal(out.result.status,'site-changed');assert.equal(out.result.phase,'catalog-input-query');assert.equal(out.calls.length,0);}
});
