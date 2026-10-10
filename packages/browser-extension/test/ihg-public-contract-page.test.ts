import { serializeHotelPage } from './fixtures/hotel-page.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {ihgUsStateAliasSpec,validIhgPublicRouteResult} from '../src/hotel/providers/ihg/search-page.js';
import {validIhgCatalogPageResult} from '../src/hotel/providers/ihg/search-page.js';
import {validIhgPropertyPageResult,type IhgPropertyProjection} from '../src/hotel/providers/ihg/search-page.js';
import {validIhgOffersBatchPageResult,validIhgOffersPageResult} from '../src/hotel/providers/ihg/search-page.js';
import {ihgPriceResponseLimit,ihgPriceRewardLimit,type IhgPriceQuery} from '../src/hotel/providers/ihg/protocol.js';
import fs from 'node:fs';

const query:IhgPriceQuery={destination:'Miami',checkIn:'2099-11-23',checkOut:'2099-11-26',adults:2,currency:'USD',payments:['cash']};
const resolved='Miami, Florida, United States',keyCanary='KEY_CANARY_DO_NOT_EXPORT_7a6d16f9';
const month=(value:string)=>String(Number(value.slice(5,7))-1).padStart(2,'0')+value.slice(0,4);
function resultsHref(destination=resolved,q=query){const u=new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search');for(const [k,v] of Object.entries({qDest:destination,qCiD:String(Number(q.checkIn.slice(8))),qCoD:String(Number(q.checkOut.slice(8))),qCiMy:month(q.checkIn),qCoMy:month(q.checkOut),qAdlt:String(q.adults),qRms:'1',qChld:'0',qRtP:'6CBARC'}))u.searchParams.set(k,v);return u.href;}
function roomHref(code='MIABC',destination=resolved,q=query){const u=new URL('https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate');for(const [k,v] of Object.entries({qDest:destination,qCiD:String(Number(q.checkIn.slice(8))),qCoD:String(Number(q.checkOut.slice(8))),qCiMy:month(q.checkIn),qCoMy:month(q.checkOut),qAdlt:String(q.adults),qRms:'1',qChld:'0',qAAR:'6CBARC',qSlH:code}))u.searchParams.set(k,v);return u.href;}
function serialized(file:string,name:string){
 const source=serializeHotelPage(new URL('../src/hotel/'+file,import.meta.url),name);
 assert.doesNotMatch(source,/__name|kernel\./);
 return source;
}

const routeSource=serialized('providers/ihg/search-page.ts','ihgDestinationRedirectPage');
const catalogSource=serialized('providers/ihg/search-page.ts','ihgCatalogPage');
const offersSource=serialized('providers/ihg/search-page.ts','ihgOffersPage');
function response(status:number,value:unknown,headers:Record<string,string>={}){const text=JSON.stringify(value);return {status,ok:status>=200&&status<300,headers:{get:(name:string)=>headers[name.toLowerCase()]??(name.toLowerCase()==='content-length'?String(text.length):name.toLowerCase()==='content-type'?'application/json':null)},text:async()=>text};}
function page(html:string,url:string){const dom=new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;Object.defineProperty(w,'TextEncoder',{value:TextEncoder});Object.defineProperty(w,'APIGEE_ENDPOINT',{value:'https://apis.ihg.com/',configurable:true});Object.defineProperty(w,'APIGEE_APIKEY_VALUE',{value:keyCanary,configurable:true});Object.defineProperty(w,'IHG_Page',{value:{Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}},configurable:true});return {dom,w,fn:(source:string)=>vm.runInContext('('+source+')',dom.getInternalVMContext())};}

test('MAIN route issues exactly one clarify and redirect request, omits credentials, and never exports the page key',async()=>{
 const f=page('<main></main>','https://www.ihg.com/'),calls:{url:string;init:any}[]=[];Object.defineProperty(f.w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});return calls.length===1?response(200,[{clarifiedLocation:resolved,private:keyCanary}]):response(200,{redirectURL:resultsHref(),private:keyCanary});}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(routeSource)(f.w.location.href,query)));assert.ok(validIhgPublicRouteResult(result,query));assert.deepEqual(result,{status:'ready',phase:'ready',resolvedDestination:resolved,redirectUrl:resultsHref()});assert.equal(calls.length,2);assert.deepEqual(calls.map(call=>new URL(call.url).pathname),['/locations/v1/destinations','/channels/direct/redirect/v1/getRedirect']);for(const call of calls){assert.equal(call.init.credentials,'omit');assert.equal(call.init.redirect,'error');assert.equal(call.init.cache,'no-store');assert.equal(call.init.headers['x-ihg-api-key'],keyCanary);}assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}
});

// v15: throwing page configuration is a finite input-config failure, never a rejection.
test('route config getters that throw give input-config with no request and no exception text',async()=>{
 for(const name of ['IHG_Page','APIGEE_ENDPOINT','APIGEE_APIKEY_VALUE'])for(const kind of ['getter','proxy'] as const){
  const f=page('<main></main>','https://www.ihg.com/');let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;throw Error('no request');}});
  if(kind==='getter')Object.defineProperty(f.w,name,{get(){throw Error('PRIVATE getter');},configurable:true});
  else Object.defineProperty(f.w,name,{value:new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE trap');}}),configurable:true});
  try{
   const result=JSON.parse(JSON.stringify(await f.fn(routeSource)(f.w.location.href,query)));
   // A proxy value for the endpoint or key is simply not a string: the finite input-config path still applies.
   assert.equal(result.status,'site-changed',name+' '+kind);assert.equal(result.phase,'input-config',name+' '+kind);assert.equal(calls,0);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  }finally{f.w.close();}
 }
});

test('route MAIN-world state aliases stay identical to the audited exported table',()=>{
 const embedded=/const stateSpec\s*=\s*["']([^"']+)["']/.exec(routeSource)?.[1];assert.equal(embedded,ihgUsStateAliasSpec);assert.equal(ihgUsStateAliasSpec.split(',').length,51);
});

test('route resolves only closed US aliases and retains the provider canonical destination',async()=>{
 const cases:[string,string[],string|null][]= [
  ['Miami, FL, USA',[resolved],resolved],
  ['Miami, Florida, United States',['Miami, FL, United States'],'Miami, FL, United States'],
  ['Miami, FL, USA',['Miami, FL, United States'],'Miami, FL, United States'],
  ['miami, fl, u.s.a.',[resolved],resolved],
  ['Miami, FL',[resolved],resolved],
  ['Miami, OH, USA',[resolved],null],
  ['Portland, OR, USA',['Portland, Maine, United States','Portland, Oregon, United States'],'Portland, Oregon, United States'],
  ['Mia',[resolved],null],
  ['Miami, Fla, USA',[resolved],null],
  ['Toronto, ON, CA',['Toronto, Ontario, Canada'],null],
  ['Miami',['Miami, International Airport, Florida, United States'],null],
  ['Miami, FL, USA',['Miami, FL, USA',resolved],null],
  ['Paris, France',['Paris, France'],'Paris, France'],
 ];
 for(const [destination,labels,expected] of cases){
  const requested={...query,destination},f=page('<main></main>','https://www.ihg.com/');let calls=0;
  Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;return calls===1?response(200,labels.map(clarifiedLocation=>({clarifiedLocation}))):response(200,{redirectURL:resultsHref(expected!,requested)});}});
  try{const result=JSON.parse(JSON.stringify(await f.fn(routeSource)(f.w.location.href,requested)));assert.ok(validIhgPublicRouteResult(result,requested),destination+': '+JSON.stringify(result));if(expected){assert.equal(result.status,'ready',destination);assert.equal(result.resolvedDestination,expected);assert.equal(new URL(result.redirectUrl!).searchParams.get('qDest'),expected);assert.equal(calls,2);}else{assert.equal(result.status,'destination-ambiguous',destination);assert.equal(result.phase,'destination-selection');assert.equal(calls,1);}}
  finally{f.w.close();}
 }
});

test('route ambiguity, HTTP refusal, changed document and bad redirect are terminal without retry',async()=>{
 for(const kind of ['ambiguous','denied','changed','redirect'] as const){const f=page('<main></main>','https://www.ihg.com/');let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;if(kind==='denied')return response(403,{});if(calls===1){if(kind==='changed')f.w.document.replaceChild(f.w.document.createElement('html'),f.w.document.documentElement);return response(200,kind==='ambiguous'?[{clarifiedLocation:'Miami, Florida'},{clarifiedLocation:'Miami, Ohio'}]:[{clarifiedLocation:resolved}]);}return response(200,{redirectURL:kind==='redirect'?resultsHref('Other City'):resultsHref()});}});try{const result=JSON.parse(JSON.stringify(await f.fn(routeSource)(f.w.location.href,query)));assert.ok(validIhgPublicRouteResult(result,query));assert.equal(result.status,kind==='ambiguous'?'destination-ambiguous':kind==='denied'?'access-denied':kind==='redirect'?'query-unverified':'site-changed');assert.equal(result.phase,kind==='ambiguous'?'destination-selection':kind==='denied'?'destination-response-4xx':kind==='redirect'?'redirect-proof':'destination-response-document');assert.equal(calls,kind==='redirect'?2:1);}finally{f.w.close();}}
});

test('route response failures expose only their closed response phase',async()=>{
 for(const kind of ['destination-5xx','destination-length','destination-body','destination-json','redirect-5xx','redirect-length','redirect-body','redirect-json'] as const){
  const f=page('<main></main>','https://www.ihg.com/');let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;const redirect=kind.startsWith('redirect');if(calls===1&&redirect)return response(200,[{clarifiedLocation:resolved}]);if(kind.endsWith('5xx'))return response(500,{});if(kind.endsWith('length'))return response(200,{}, {'content-length':'131073'});return {status:200,ok:true,headers:{get:()=>null},text:async()=>{if(kind.endsWith('body'))throw Error('PRIVATE response failure');return 'PRIVATE not json';}};}});
  try{const result=JSON.parse(JSON.stringify(await f.fn(routeSource)(f.w.location.href,query)));assert.ok(validIhgPublicRouteResult(result,query));assert.equal(result.status,kind.endsWith('body')?'network-error':'site-changed');assert.equal(result.phase,`${kind.startsWith('redirect')?'redirect':'destination'}-response-${kind.endsWith('5xx')?'5xx':kind.endsWith('length')?'length':kind.endsWith('body')?'body':'json'}`);assert.equal(result.resolvedDestination,null);assert.equal(result.redirectUrl,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);}finally{f.w.close();}
 }
});

test('MAIN catalog uses the route-resolved destination among multiple rows and returns only a closed hotel projection',async()=>{
 const f=page('<main></main>','https://www.ihg.com/hotels/us/en/reservation'),calls:{url:string;init:any}[]=[];Object.defineProperty(f.w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});return calls.length===1?response(200,[{clarifiedLocation:'Miami, Ohio, United States',searchContext:{destinationsIndexVersion:'v2',documentId:'other-doc'}},{clarifiedLocation:resolved,searchContext:{destinationsIndexVersion:'v2',documentId:'public-doc'}}]):response(200,{data:{getHotels:{hotelInfo:[{hotelCode:'MIABC',address:{street1:'1 Test Street',city:'Miami',state:{code:'FL'},zip:'33101',country:{name:'United States'}},distanceFrom:{kilometers:1.2},brandInfo:{SPBrandName:'Holiday Inn'},profile:{name:'Holiday Inn Miami'}}]}}});}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(f.w.location.href,query,resolved,'Holiday Inn',null,0)));assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null),JSON.stringify(result));assert.equal(result.status,'ready');assert.equal(result.coverage!.catalogHotels,1);assert.equal(result.coverage!.extent,'provider-defined');assert.equal(result.coverage!.truncated,true);assert.equal(result.properties[0]!.code,'MIABC');assert.equal(calls.length,2);assert.deepEqual(calls.map(call=>new URL(call.url).pathname),['/locations/v1/destinations','/graphql/v1/hotels']);assert.equal(calls[0]!.init.credentials,'omit');assert.equal(calls[1]!.init.credentials,'include');for(const call of calls){assert.equal(call.init.redirect,'error');assert.equal(call.init.headers['x-ihg-api-key'],keyCanary);assert.equal(call.init.headers['ihg-destinations-index-v2'],undefined);}const body=JSON.parse(calls[1]!.init.body);assert.equal(body.operationName,'GetHotelDetails');assert.deepEqual(Object.keys(body.variables),['detailsInput']);assert.doesNotMatch(body.query,/mediaArgs|MediaArgs/);assert.deepEqual(body.variables.detailsInput.destinationsSearchContext,{destinationsIndexVersion:'v2',documentId:'public-doc'});assert.equal(body.variables.detailsInput.geoLocation,undefined);assert.equal(body.variables.detailsInput.fallbackSearch,undefined);assert.equal(body.variables.detailsInput.size,120);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}
});

function catalogPayload(){return {data:{getHotels:{hotelInfo:[{hotelCode:'MIABC',address:{street1:'1 Test Street',city:'Miami',state:{code:'FL'},zip:'33101',country:{name:'United States'}},distanceFrom:{kilometers:1.2},brandInfo:{SPBrandName:'Holiday Inn'},profile:{name:'Holiday Inn Miami'}}]}}};}

test('catalog tolerates same-document root replacement and query-equivalent href rewrites',async()=>{
 for(const [kind,when] of [['root','results'],['href','results'],['href','destination']] as const){const href=resultsHref(),f=page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;if(calls===(when==='destination'?1:2)){if(kind==='root')f.w.document.replaceChild(f.w.document.createElement('html'),f.w.document.documentElement);else{const rewritten=new URL(href);rewritten.searchParams.sort();rewritten.searchParams.set('setPMCookies','true');f.w.history.replaceState(null,'',rewritten.href);}}return calls===1?response(200,[{clarifiedLocation:resolved,searchContext:{documentId:'public-doc'}}]):response(200,catalogPayload());}});try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(href,query,resolved,'Holiday Inn',null,0)));assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null),JSON.stringify(result));assert.equal(result.status,'ready');assert.equal(calls,2);}finally{f.w.close();}}
});

test('catalog rejects query or path drift after the results request with a closed href phase',async()=>{
 for(const kind of ['destination','date','path'] as const){const href=resultsHref(),f=page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;if(calls===2){const changed=new URL(href);if(kind==='destination')changed.searchParams.set('qDest','Other City');else if(kind==='date')changed.searchParams.set('qCoD','27');else changed.pathname='/hotels/us/en/reservation';f.w.history.replaceState(null,'',changed.href);}return calls===1?response(200,[{clarifiedLocation:resolved,searchContext:{documentId:'public-doc'}}]):response(200,catalogPayload());}});try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(href,query,resolved,'Holiday Inn',null,0)));assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null));assert.deepEqual(result,{status:'site-changed',phase:'results-response-href',resolvedDestination:null,resultsHref:null,properties:[],coverage:null});assert.equal(calls,2);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}}
});

test('catalog checks href continuity again after reading the results response body',async()=>{
 const href=resultsHref(),f=page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;if(calls===1)return response(200,[{clarifiedLocation:resolved,searchContext:{documentId:'public-doc'}}]);const payload=JSON.stringify(catalogPayload());return {status:200,ok:true,headers:{get:()=>null},text:async()=>{const changed=new URL(href);changed.searchParams.set('qDest','Other City');f.w.history.replaceState(null,'',changed.href);return payload;}};}});try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(href,query,resolved,'Holiday Inn',null,0)));assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null));assert.equal(result.status,'site-changed');assert.equal(result.phase,'results-response-href');assert.equal(calls,2);}finally{f.w.close();}
});

test('catalog prefers explicit coordinates so the requested radius governs extent even when opaque context is present',async()=>{
 const f=page('<main></main>','https://www.ihg.com/hotels/us/en/reservation'),calls:{url:string;init:any}[]=[];Object.defineProperty(f.w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});return calls.length===1?response(200,[{clarifiedLocation:resolved,type:'CITY',latitude:25.76,longitude:-80.19,rank:1,documentId:'public-doc',source:'public',searchRadius:{distance:1},searchContext:{documentId:'opaque-doc'}}]):response(200,{data:{getHotels:{hotelInfo:[{hotelCode:'MIABC',address:{city:'Miami',state:{code:'FL'},country:{name:'United States'}},distanceFrom:{kilometers:1.2},brandInfo:{SPBrandName:'Holiday Inn'},profile:{name:'Holiday Inn Miami'}}]}}});}});try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(f.w.location.href,query,resolved,'Holiday Inn',null,0,48.28032,1)));assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null,48.28032),JSON.stringify(result));assert.equal(result.status,'ready');assert.equal(result.coverage!.extent,'requested-radius');assert.equal(result.coverage!.truncated,false);assert.equal(calls.length,2);const body=JSON.parse(calls[1]!.init.body);assert.deepEqual(body.variables.detailsInput.geoLocation,{lat:25.76,lon:-80.19,radius:30});assert.deepEqual(body.variables.detailsInput.fallbackSearch,{minHotels:120,maxRadius:30,incrementRadiusBy:30});assert.equal(body.variables.detailsInput.destinationsSearchContext,undefined);assert.doesNotMatch(JSON.stringify(result),/public-doc|opaque-doc|"source"/);}finally{f.w.close();}
});

test('catalog keeps opaque destination context in-page and rejects unsafe content before GraphQL',async()=>{
 const f=page('<main></main>','https://www.ihg.com/hotels/us/en/reservation');let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;return response(200,[{clarifiedLocation:resolved,searchContext:{cursor:'Bearer private-canary'}}]);}});try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(f.w.location.href,query,resolved,null,null,0)));assert.equal(result.status,'site-changed');assert.equal(calls,1);assert.deepEqual(result.properties,[]);assert.doesNotMatch(JSON.stringify(result),/private-canary/);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}
});

test('catalog destination lookup failures report closed catalog phases with unchanged statuses and no GraphQL request',async()=>{
 type Case={name:string;status:string;phase:string;calls:number;query?:unknown;setup?:(w:any)=>void;fetch?:(w:any,href:string)=>unknown};
 const throwing=(name:string,kind:'getter'|'proxy')=>(w:any)=>kind==='getter'?Object.defineProperty(w,name,{get(){throw Error('PRIVATE getter');},configurable:true}):Object.defineProperty(w,name,{value:new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE trap');}}),configurable:true});
 const raw=(text:string,headers:Record<string,string>={})=>({status:200,ok:true,headers:{get:(name:string)=>headers[name.toLowerCase()]??null},text:async()=>text});
 const cases:Case[]=[
  {name:'invalid query',status:'site-changed',phase:'catalog-input-query',calls:0,query:{...query,adults:9}},
  {name:'href left the results route',status:'site-changed',phase:'catalog-input-document',calls:0,setup:w=>w.history.replaceState(null,'','/hotels/us/en/reservation')},
  {name:'page data missing',status:'site-changed',phase:'catalog-config-timeout-page',calls:0,setup:w=>Object.defineProperty(w,'IHG_Page',{value:{},configurable:true})},
  {name:'endpoint changed',status:'site-changed',phase:'catalog-config-invalid-endpoint',calls:0,setup:w=>Object.defineProperty(w,'APIGEE_ENDPOINT',{value:'https://other.example/',configurable:true})},
  {name:'key missing',status:'site-changed',phase:'catalog-config-timeout-key',calls:0,setup:w=>Object.defineProperty(w,'APIGEE_APIKEY_VALUE',{value:undefined,configurable:true})},
  // Own accessors are never invoked; a throwing trap is `threw`; an opaque proxy value is simply not a valid endpoint or key.
  ...['IHG_Page','APIGEE_ENDPOINT','APIGEE_APIKEY_VALUE'].map(name=>({name:`${name} getter`,status:'site-changed',phase:'catalog-config-accessor',calls:0,setup:throwing(name,'getter')})),
  {name:'IHG_Page proxy',status:'site-changed',phase:'catalog-config-threw',calls:0,setup:throwing('IHG_Page','proxy')},
  {name:'APIGEE_ENDPOINT proxy',status:'site-changed',phase:'catalog-config-invalid-endpoint',calls:0,setup:throwing('APIGEE_ENDPOINT','proxy')},
  {name:'APIGEE_APIKEY_VALUE proxy',status:'site-changed',phase:'catalog-config-invalid-key',calls:0,setup:throwing('APIGEE_APIKEY_VALUE','proxy')},
  {name:'request rejected',status:'network-error',phase:'catalog-destination-request',calls:1,fetch:()=>{throw Error('PRIVATE fetch failure');}},
  {name:'href moved',status:'site-changed',phase:'catalog-destination-response-document',calls:1,fetch:w=>{w.history.replaceState(null,'','/hotels/us/en/reservation?moved=1');return response(200,[{clarifiedLocation:resolved}]);}},
  {name:'400',status:'site-changed',phase:'catalog-destination-response-4xx',calls:1,fetch:()=>response(400,{})},
  {name:'403',status:'access-denied',phase:'catalog-destination-response-4xx',calls:1,fetch:()=>response(403,{})},
  {name:'429',status:'rate-limited',phase:'catalog-destination-response-4xx',calls:1,fetch:()=>response(429,{})},
  {name:'500',status:'site-changed',phase:'catalog-destination-response-5xx',calls:1,fetch:()=>response(500,{})},
  {name:'unexpected status',status:'site-changed',phase:'catalog-destination-response-status',calls:1,fetch:()=>response(302,{})},
  {name:'declared length',status:'site-changed',phase:'catalog-destination-response-body',calls:1,fetch:()=>raw('[]',{'content-length':'131073'})},
  {name:'invalid JSON',status:'site-changed',phase:'catalog-destination-response-body',calls:1,fetch:()=>raw('PRIVATE not json')},
  {name:'non-list',status:'destination-ambiguous',phase:'catalog-destination-shape',calls:1,fetch:()=>response(200,{private:'PRIVATE'})},
  {name:'unsafe label',status:'site-changed',phase:'catalog-destination-shape',calls:1,fetch:()=>response(200,[{clarifiedLocation:'<b>PRIVATE</b>'}])},
  {name:'empty list',status:'destination-ambiguous',phase:'catalog-destination-match',calls:1,fetch:()=>response(200,[])},
  {name:'no unique match',status:'destination-ambiguous',phase:'catalog-destination-match',calls:1,fetch:()=>response(200,[{clarifiedLocation:'Miami, Ohio, United States'}])},
 ];
 for(const item of cases){
  const href=resultsHref(),f=page('<main></main>',href),paths:string[]=[];item.setup?.(f.w);
  Object.defineProperty(f.w,'fetch',{value:async(url:string)=>{paths.push(new URL(url).pathname);if(!item.fetch)throw Error('no request expected');return item.fetch(f.w,href);}});
  try{
   const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(href,item.query??query,resolved,'Holiday Inn',null,0)));
   assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null),item.name);
   assert.deepEqual(result,{status:item.status,phase:item.phase,resolvedDestination:null,resultsHref:null,properties:[],coverage:null},item.name);
   assert.equal(paths.length,item.calls,item.name);assert.ok(paths.every(path=>path==='/locations/v1/destinations'),item.name+': no GraphQL request');
   assert.doesNotMatch(JSON.stringify(result),new RegExp('PRIVATE|'+keyCanary),item.name);
  }finally{f.w.close();}
 }
 // The superseded helper phase is no longer a valid catalog result.
 assert.equal(validIhgCatalogPageResult({status:'site-changed',phase:'destination-clarify',resolvedDestination:null,resultsHref:null,properties:[],coverage:null},query,resolved,'Holiday Inn',null),false);
});

// v18: bounded public configuration readiness before any request.
const configNames=['IHG_Page','APIGEE_ENDPOINT','APIGEE_APIKEY_VALUE'] as const;
async function configRun(setup:(f:ReturnType<typeof page>,href:string)=>void,waitMs:number,respond?:(call:number,f:ReturnType<typeof page>)=>unknown){
 const href=resultsHref(),f=page('<main></main>',href),calls:{url:string;init:any}[]=[];setup(f,href);
 Object.defineProperty(f.w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});if(!respond)throw Error('no request expected');return respond(calls.length,f);}});
 const started=Date.now();
 try{const result=JSON.parse(JSON.stringify(await f.fn(catalogSource)(href,query,resolved,'Holiday Inn',null,waitMs)));return {result,calls,elapsed:Date.now()-started};}finally{f.w.close();}
}
const failedCatalog=(phase:string)=>({status:'site-changed',phase,resolvedDestination:null,resultsHref:null,properties:[],coverage:null});

test('catalog waits for delayed public configuration, then makes exactly one destinations GET and one GraphQL request from one snapshot',async()=>{
 const later='KEY_LATER_CHANGED_0123456789';
 const {result,calls,elapsed}=await configRun(f=>{for(const name of configNames)delete (f.w as any)[name];setTimeout(()=>{
  Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:'6c',language:'en',country:'us',locale:'us/en'}},configurable:true});Object.defineProperty(f.w,'APIGEE_ENDPOINT',{value:'https://apis.ihg.com/',configurable:true});Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:keyCanary,configurable:true});
 },600);},3000,(call,f)=>{if(call===1){Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:later,configurable:true});Object.defineProperty(f.w,'APIGEE_ENDPOINT',{value:'https://other.example/',configurable:true});return response(200,[{clarifiedLocation:resolved,searchContext:{documentId:'public-doc'}}]);}return response(200,catalogPayload());});
 assert.ok(validIhgCatalogPageResult(result,query,resolved,'Holiday Inn',null),JSON.stringify(result));assert.equal(result.status,'ready');assert.ok(elapsed>=500,'it waited');
 assert.deepEqual(calls.map(call=>new URL(call.url).origin+new URL(call.url).pathname),['https://apis.ihg.com/locations/v1/destinations','https://apis.ihg.com/graphql/v1/hotels']);
 for(const call of calls)assert.equal(call.init.headers['x-ihg-api-key'],keyCanary,'the snapshot key, not a later value');
 assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary+'|'+later));
});

test('catalog configuration that never becomes ready makes no request and names the missing part within the bound',async()=>{
 const cases:[string,(f:ReturnType<typeof page>)=>void,string][]=[
  ['all absent',f=>{for(const name of configNames)delete (f.w as any)[name];},'catalog-config-timeout-absent'],
  ['page data blank',f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:'6c',language:' ',country:'us',locale:'us/en'}},configurable:true}),'catalog-config-timeout-page'],
  ['endpoint absent',f=>{delete (f.w as any).APIGEE_ENDPOINT;},'catalog-config-timeout-endpoint'],
  ['key null',f=>Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:null,configurable:true}),'catalog-config-timeout-key'],
  ['endpoint only a script-scope binding',f=>{delete (f.w as any).APIGEE_ENDPOINT;vm.runInContext('const APIGEE_ENDPOINT="PRIVATE_LEXICAL_VALUE";',f.dom.getInternalVMContext());},'catalog-config-lexical'],
  ['everything absent but a script-scope key',f=>{for(const name of configNames)delete (f.w as any)[name];vm.runInContext('let APIGEE_APIKEY_VALUE="PRIVATE_LEXICAL_VALUE";',f.dom.getInternalVMContext());},'catalog-config-lexical'],
 ];
 for(const [name,setup,phase] of cases){
  const {result,calls,elapsed}=await configRun(setup,400);
  assert.deepEqual(result,failedCatalog(phase),name);assert.equal(calls.length,0,name);assert.ok(elapsed>=350&&elapsed<2500,name+': bounded wait '+elapsed);
  assert.doesNotMatch(JSON.stringify(result),new RegExp('PRIVATE|'+keyCanary),name);
 }
});

test('malformed configuration, accessors and throwing reads fail at once without waiting or requesting',async()=>{
 const cases:[string,(f:ReturnType<typeof page>)=>void,string][]=[
  ['unsupported endpoint',f=>Object.defineProperty(f.w,'APIGEE_ENDPOINT',{value:'https://apis.ihg.com/v2/',configurable:true}),'catalog-config-invalid-endpoint'],
  ['short key',f=>Object.defineProperty(f.w,'APIGEE_APIKEY_VALUE',{value:'PRIVATE',configurable:true}),'catalog-config-invalid-key'],
  ['non-string page field',f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:7,language:'en',country:'us',locale:'us/en'}},configurable:true}),'catalog-config-invalid-page'],
  ['unsafe page field',f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{brand:'<b>PRIVATE</b>',language:'en',country:'us',locale:'us/en'}},configurable:true}),'catalog-config-invalid-page'],
  ['Data accessor',f=>Object.defineProperty(f.w,'IHG_Page',{value:{get Data(){throw Error('PRIVATE accessor invoked');}},configurable:true}),'catalog-config-accessor'],
  ['field accessor',f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:{get brand(){throw Error('PRIVATE accessor invoked');},language:'en',country:'us',locale:'us/en'}},configurable:true}),'catalog-config-accessor'],
  ['throwing Data trap',f=>Object.defineProperty(f.w,'IHG_Page',{value:{Data:new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE trap');}})},configurable:true}),'catalog-config-threw'],
 ];
 for(const [name,setup,phase] of cases){
  // Page configuration is otherwise missing, so only an immediate failure can return before the 5 s bound.
  const {result,calls,elapsed}=await configRun(f=>{if(!name.includes('page')&&!name.includes('Data')&&!name.includes('field'))delete (f.w as any).IHG_Page;setup(f);},5000);
  assert.deepEqual(result,failedCatalog(phase),name);assert.equal(calls.length,0,name);assert.ok(elapsed<1000,name+': no wait '+elapsed);
  assert.doesNotMatch(JSON.stringify(result),new RegExp('PRIVATE|'+keyCanary),name);
 }
});

test('a document or href move during the configuration wait stops it with no request',async()=>{
 const {result,calls}=await configRun(f=>{delete (f.w as any).IHG_Page;setTimeout(()=>f.w.history.replaceState(null,'','/hotels/us/en/reservation'),300);},3000);
 assert.deepEqual(result,failedCatalog('catalog-config-document'));assert.equal(calls.length,0);
});

test('the configuration wait bound is a closed input',async()=>{
 for(const waitMs of [-1,10001,1.5,Number.NaN,undefined as unknown as number]){
  const {result,calls}=await configRun(()=>{},waitMs);assert.deepEqual(result,failedCatalog('catalog-input-query'),String(waitMs));assert.equal(calls.length,0);
 }
});

function offersPayload(){const use={inventoryTypeCode:'KING',isMainProduct:true,quantity:1,period:{start:query.checkIn,end:query.checkOut},guestCounts:[{guestType:'ADULT',count:2}],rates:{pricingFrequency:'PER_NIGHT',pricingMethod:'PER_PRODUCT'}};return {startDate:query.checkIn,endDate:query.checkOut,private:keyCanary,hotels:[{hotelMnemonic:'MIABC',propertyCurrency:'USD',productDefinitions:[{inventoryTypeCode:'KING',inventoryTypeName:'1 King Standard',description:'Room only',productCode:'SR',isAvailable:true,isDisplayable:true}],ratePlanDefinitions:[{code:'FLEX',name:'Best Flexible',isLoyaltyIdRequired:true}],rateDetails:{feeTaxDefinitions:[{id:3,name:'Destination fee',formattedDescription:'USD 10 per night',chargeFrequency:'PER_NIGHT',chargeUnit:'PER_ROOM',computationType:'FLAT',currency:'USD',values:[{value:'10'}],otaCodeType:'FEE',isPaidAtHotel:true}],offers:[{ratePlanCode:'FLEX',availableStatus:'AVAILABLE',productUses:[use],policies:{isRefundable:true,cancellationNoShow:{description:'Cancel before arrival.',deadline:{dateTime:'2099-11-22T18:00:00'}}},totalRate:{average:{baseAmount:'100',basePlusExcludedFeesAmount:'110',amountAfterTax:'120'},amountAfterTax:'360',feeTaxSubTotals:[{otaCodeType:'FEE',isIncludedInRate:false,amount:'30',feeTaxGroups:[{amount:'30',feeTaxDefIds:[3]}]}]}}]}}]};}
const property:IhgPropertyProjection={code:'MIABC',name:'Holiday Inn Miami',address:'1 Test Street, Miami',brand:'Holiday Inn',availability:'AVAILABLE',distanceKm:1.2,rating:null,roomLink:roomHref()};

test('MAIN offers request is a single session-preserving POST with bounded cash, fee, tax and cancellation projection',async()=>{
 const href=resultsHref(),f=page('<main></main>',href),calls:{url:string;init:any}[]=[];Object.defineProperty(f.w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});return response(200,offersPayload());}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));assert.ok(validIhgOffersPageResult(result,query,resolved,property),JSON.stringify(result));assert.equal(result.status,'ready');assert.equal(calls.length,1);const requested=new URL(calls[0]!.url);assert.equal(requested.origin+requested.pathname,'https://apis.ihg.com/availability/v3/hotels/offers');assert.equal(requested.searchParams.get('fieldset'),'rateDetails,rateDetails.policies,rateDetails.bonusRates,rateDetails.upsells,alternatePayments');assert.equal([...requested.searchParams].length,1);assert.equal(calls[0]!.init.method,'POST');assert.equal(calls[0]!.init.credentials,'include');assert.equal(calls[0]!.init.redirect,'error');assert.equal(calls[0]!.init.headers['x-ihg-api-key'],keyCanary);const body=JSON.parse(calls[0]!.init.body);assert.deepEqual(body.hotelMnemonics,['MIABC']);assert.deepEqual(body.products[0].guestCounts,[{otaCode:'AQC10',count:2},{otaCode:'AQC8',count:0}]);assert.equal(body.options.includeTaxDetails,true);const quote=result.hotel!.quotes[0]!;assert.equal(quote.averageNightlyBase,100);assert.equal(quote.averageNightlyWithFees,110);assert.equal(quote.averageNightlyWithTaxes,120);assert.equal(quote.stayTotalWithTaxes,360);assert.equal(quote.refundable,true);assert.equal(quote.cancellation,'Cancel before arrival.');assert.equal(quote.charges[0]!.stayAmount,30);assert.equal(quote.charges[0]!.rules[0]!.paidAtHotel,true);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}
});

test('MAIN offers singleton envelope keeps the proven one-mnemonic provider request',async()=>{
 const href=resultsHref(),properties=[property],payload=offersPayload();
 const f=page('<main></main>',href),calls:{url:string;init:any}[]=[];Object.defineProperty(f.w,'fetch',{value:async(url:string,init:any)=>{calls.push({url,init});return response(200,payload);}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,properties)));assert.ok(validIhgOffersBatchPageResult(result,query,resolved,properties),JSON.stringify(result).slice(0,1000));assert.equal(calls.length,1);assert.deepEqual(JSON.parse(calls[0]!.init.body).hotelMnemonics,['MIABC']);assert.deepEqual(result.outcomes.map((row:any)=>row.code),['MIABC']);assert.deepEqual(result.outcomes.map((row:any)=>row.result.hotel.code),['MIABC']);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}
});

test('MAIN offers rejects multiple mnemonics before a provider request',async()=>{
 const href=resultsHref(),second={...property,code:'MIABD',name:'Holiday Inn Miami Two',distanceKm:2.4,roomLink:roomHref('MIABD')},properties=[property,second],f=page('<main></main>',href);let calls=0;
 Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;return response(200,offersPayload());}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,properties)));assert.deepEqual(result,{status:'site-changed',phase:'offers-input-property',outcomes:[]});assert.equal(validIhgOffersBatchPageResult(result,query,resolved,properties),false);assert.equal(calls,0);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}
});

test('offers tolerate same-document root replacement and query-equivalent href rewrites',async()=>{
 for(const kind of ['root','href'] as const){const href=resultsHref(),f=page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;if(kind==='root')f.w.document.replaceChild(f.w.document.createElement('html'),f.w.document.documentElement);else{const rewritten=new URL(href);rewritten.searchParams.sort();rewritten.searchParams.set('setPMCookies','true');f.w.history.replaceState(null,'',rewritten.href);}return response(200,offersPayload());}});try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));assert.ok(validIhgOffersPageResult(result,query,resolved,property),JSON.stringify(result));assert.equal(result.status,'ready');assert.equal(calls,1);}finally{f.w.close();}}
});

test('offers reject query or path drift after fetch with a closed href phase',async()=>{
 for(const kind of ['destination','date','path'] as const){const href=resultsHref(),f=page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;const changed=new URL(href);if(kind==='destination')changed.searchParams.set('qDest','Other City');else if(kind==='date')changed.searchParams.set('qCoD','27');else changed.pathname='/hotels/us/en/reservation';f.w.history.replaceState(null,'',changed.href);return response(200,offersPayload());}});try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));assert.ok(validIhgOffersPageResult(result,query,resolved,property));assert.deepEqual(result,{status:'site-changed',phase:'offers-response-href',hotel:null,rewardSummary:null});assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}}
});

test('offers mismatch, refusal and canary in a selected field fail closed with one request',async()=>{
 for(const kind of ['date','code','denied','selected-canary'] as const){const href=resultsHref(),f=page('<main></main>',href);let calls=0;Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;const payload=offersPayload();if(kind==='date')payload.endDate='2099-11-27';if(kind==='code')payload.hotels[0]!.hotelMnemonic='OTHER';if(kind==='selected-canary')payload.hotels[0]!.productDefinitions[0]!.inventoryTypeName='api_key='+keyCanary;return kind==='denied'?response(429,{}):response(200,payload);}});try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));assert.equal(result.status,kind==='denied'?'rate-limited':kind==='selected-canary'?'site-changed':'query-unverified');assert.equal(result.hotel,null);assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(result),new RegExp(keyCanary));}finally{f.w.close();}}
});

async function projectionRun(mutate:(hotel:any)=>void){
 const href=resultsHref(),f=page('<main></main>',href),payload=offersPayload();mutate(payload.hotels[0]);
 Object.defineProperty(f.w,'fetch',{value:async()=>response(200,payload)});
 try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));assert.ok(validIhgOffersPageResult(result,query,resolved,property),JSON.stringify(result));return result;}finally{f.w.close();}
}
const projectionFailure=(status:string,phase:string)=>({status,phase,hotel:null,rewardSummary:null});
test('offers projection reports a distinct value-free phase for each currency gate',async()=>{
 for(const [value,phase] of [[undefined,'offers-projection-currency-absent'],[null,'offers-projection-currency-absent'],['EUR','offers-projection-currency-unsupported'],['usd','offers-projection-currency-unsupported'],[840,'offers-projection-currency-unsupported'],[{},'offers-projection-currency-unsupported'],['PRIVATE_SYNTHETIC_CURRENCY','offers-projection-currency-unsupported']] as const){
  const result=await projectionRun(hotel=>{if(value===undefined)delete hotel.propertyCurrency;else hotel.propertyCurrency=value;});
  assert.deepEqual(result,projectionFailure('query-unverified',phase),String(value));assert.ok(!JSON.stringify(result).includes('PRIVATE_SYNTHETIC'));
 }
});
const projectionLists=[
 {name:'products',cap:100,phases:['absent','type','limit'].map(kind=>'offers-projection-products-'+kind),set:(hotel:any,value:unknown)=>{if(value===undefined)delete hotel.productDefinitions;else hotel.productDefinitions=value;}},
 {name:'rate-plans',cap:100,phases:['absent','type','limit'].map(kind=>'offers-projection-rate-plans-'+kind),set:(hotel:any,value:unknown)=>{if(value===undefined)delete hotel.ratePlanDefinitions;else hotel.ratePlanDefinitions=value;}},
 {name:'offers',cap:1000,phases:['absent','type','limit'].map(kind=>'offers-projection-offers-'+kind),set:(hotel:any,value:unknown)=>{if(value===undefined)delete hotel.rateDetails.offers;else hotel.rateDetails.offers=value;}},
];
test('offers projection reports a distinct value-free phase for each definitions and offers list gate',async()=>{
 for(const list of projectionLists){
  for(const value of [undefined,null])assert.deepEqual(await projectionRun(hotel=>list.set(hotel,value)),projectionFailure('site-changed',list.phases[0]!),list.name+String(value));
  for(const value of [{},'rows',7,true])assert.deepEqual(await projectionRun(hotel=>list.set(hotel,value)),projectionFailure('site-changed',list.phases[1]!),list.name+String(value));
  assert.deepEqual(await projectionRun(hotel=>list.set(hotel,Array.from({length:list.cap+1},()=>({})))),projectionFailure('site-changed',list.phases[2]!),list.name+' cap+1');
 }
 assert.deepEqual(await projectionRun(hotel=>{delete hotel.rateDetails;}),projectionFailure('site-changed','offers-projection-offers-absent'));
 assert.deepEqual(await projectionRun(hotel=>{hotel.rateDetails='rows';}),projectionFailure('site-changed','offers-projection-offers-absent'));
});
test('offers projection accepts each list exactly at its cap with unchanged cash parsing',async()=>{
 const baseline=await projectionRun(()=>{});assert.equal(baseline.status,'ready');
 assert.ok(baseline.hotel);
 for(const list of projectionLists){
  const result=await projectionRun(hotel=>list.set(hotel,[...(list.name==='products'?hotel.productDefinitions:list.name==='rate-plans'?hotel.ratePlanDefinitions:hotel.rateDetails.offers),...Array.from({length:list.cap-1},()=>({}))]));
  assert.equal(result.status,'ready',list.name);assert.ok(result.hotel);assert.deepEqual(result.hotel.quotes,baseline.hotel.quotes,list.name);
 }
});
test('offers projection gates run in a fixed order: currency, products, rate plans, offers',async()=>{
 assert.deepEqual(await projectionRun(hotel=>{delete hotel.propertyCurrency;delete hotel.productDefinitions;}),projectionFailure('query-unverified','offers-projection-currency-absent'));
 assert.deepEqual(await projectionRun(hotel=>{delete hotel.productDefinitions;delete hotel.ratePlanDefinitions;delete hotel.rateDetails.offers;}),projectionFailure('site-changed','offers-projection-products-absent'));
 assert.deepEqual(await projectionRun(hotel=>{delete hotel.ratePlanDefinitions;delete hotel.rateDetails.offers;}),projectionFailure('site-changed','offers-projection-rate-plans-absent'));
});
test('offers page validator allows each projection phase only with its own status',()=>{
 const currency=['offers-projection-currency-absent','offers-projection-currency-unsupported'],lists=projectionLists.flatMap(list=>list.phases);
 for(const phase of currency){assert.equal(validIhgOffersPageResult(projectionFailure('query-unverified',phase),query,resolved,property),true,phase);for(const status of ['site-changed','unavailable','ready','access-denied'])assert.equal(validIhgOffersPageResult(projectionFailure(status,phase),query,resolved,property),false,phase+status);}
 for(const phase of lists){assert.equal(validIhgOffersPageResult(projectionFailure('site-changed',phase),query,resolved,property),true,phase);for(const status of ['query-unverified','unavailable','ready','access-denied'])assert.equal(validIhgOffersPageResult(projectionFailure(status,phase),query,resolved,property),false,phase+status);}
 for(const phase of ['offers-projection-products','offers-projection-offers-missing','offers-projection-','offers-projection-currency','offers-projection-products-absent\n','api_key='+keyCanary])assert.equal(validIhgOffersPageResult(projectionFailure('site-changed',phase),query,resolved,property),false,phase);
});

test('cash parser excludes cheaper breakfast and package plans',async()=>{
 const href=resultsHref(),f=page('<main></main>',href),payload=offersPayload(),hotel=payload.hotels[0]!;
 for(const plan of [{code:'BREAKFAST',name:'Breakfast Included'},{code:'PACKAGE',name:'Special',isPackage:true}]){
  hotel.ratePlanDefinitions.push({...plan,isLoyaltyIdRequired:false});
  const offer=structuredClone(hotel.rateDetails.offers[0]!);
  offer.ratePlanCode=plan.code;
  offer.totalRate={average:{baseAmount:'1',basePlusExcludedFeesAmount:'1',amountAfterTax:'1'},amountAfterTax:'3',feeTaxSubTotals:[]};
  hotel.rateDetails.offers.push(offer);
 }
 Object.defineProperty(f.w,'fetch',{value:async()=>response(200,payload)});
 try{
  const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));
  assert.ok(validIhgOffersPageResult(result,query,resolved,property));assert.equal(result.status,'ready');
  assert.ok(result.hotel);assert.deepEqual(result.hotel.quotes.map(quote=>quote.rateCode),['FLEX']);
 }finally{f.w.close();}
});

test('cash parser refuses occupancy, period, confidential plan and fee-group inconsistencies',async()=>{
 for(const kind of ['occupancy','period','confidential','fee-group'] as const){
  const href=resultsHref(),f=page('<main></main>',href),payload=offersPayload(),hotel=payload.hotels[0]!,offer=hotel.rateDetails.offers[0]!;
  if(kind==='occupancy')offer.productUses[0]!.guestCounts[0]!.count=1;
  if(kind==='period')offer.totalRate.amountAfterTax='1';
  if(kind==='confidential')Object.assign(hotel.ratePlanDefinitions[0]!,{areAmountsConfidential:true});
  if(kind==='fee-group')offer.totalRate.feeTaxSubTotals[0]!.feeTaxGroups[0]!.amount='400';
  Object.defineProperty(f.w,'fetch',{value:async()=>response(200,payload)});
  try{
   const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));
   assert.ok(validIhgOffersPageResult(result,query,resolved,property),kind);
   assert.equal(result.hotel?.quotes.length??0,0,kind);
  }finally{f.w.close();}
 }
});

test('cash parser derives absent fee-inclusive average only from usable subtotals',async()=>{
 for(const missingSubtotals of [false,true]){
  const href=resultsHref(),f=page('<main></main>',href),payload=offersPayload(),total=payload.hotels[0]!.rateDetails.offers[0]!.totalRate;
  delete (total.average as Partial<typeof total.average>).basePlusExcludedFeesAmount;
  // Three nights: 300 base plus 60 tax reproduces the 360 stay total.
  Object.assign(total,{feeTaxSubTotals:[{otaCodeType:'TAX',isIncludedInRate:false,amount:'60'}]});
  if(missingSubtotals)delete (total as Partial<typeof total>).feeTaxSubTotals;
  Object.defineProperty(f.w,'fetch',{value:async()=>response(200,payload)});
  try{
   const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));
   assert.ok(validIhgOffersPageResult(result,query,resolved,property));
   if(missingSubtotals)assert.equal(result.hotel?.quotes.length??0,0);
   else{assert.equal(result.status,'ready');const quote=result.hotel?.quotes[0];assert.ok(quote);assert.equal(quote.averageNightlyWithFees,100);assert.equal(quote.stayTotalWithTaxes,360);}
  }finally{f.w.close();}
 }
});

test('offers response failures expose only their closed response stage',async()=>{
 for(const kind of ['4xx','5xx','length','body','size','html','json'] as const){
  const href=resultsHref(),f=page('<main></main>',href);
  Object.defineProperty(f.w,'fetch',{value:async()=>{
   if(kind==='4xx')return response(401,{});if(kind==='5xx')return response(500,{});if(kind==='length')return response(200,{}, {'content-length':'2097153'});
   return {status:200,ok:true,headers:{get:(name:string)=>kind==='html'&&name.toLowerCase()==='content-type'?'text/html; charset=utf-8':null},text:async()=>{if(kind==='body')throw Error('PRIVATE response failure');if(kind==='size')return 'x'.repeat(2097153);return 'PRIVATE not json';}};
  }});
  try{
   const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));
   assert.ok(validIhgOffersPageResult(result,query,resolved,property));
   assert.equal(result.status,kind==='body'?'network-error':'site-changed',kind+': '+JSON.stringify(result));
   assert.equal(result.phase,kind==='size'?'offers-response-size-lt4m':`offers-response-${kind}`,kind+': '+JSON.stringify(result));assert.equal(result.hotel,null);
   assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  }finally{f.w.close();}
 }
});

test('ordinary prepayment cancellation text is retained without weakening credential canaries',async()=>{
 const href=resultsHref(),f=page('<main></main>',href);Object.defineProperty(f.w,'fetch',{value:async()=>{const payload=offersPayload();payload.hotels[0]!.rateDetails.offers[0]!.policies.cancellationNoShow.description='Full prepayment is required and is non-refundable.';delete (payload.hotels[0]!.rateDetails.feeTaxDefinitions[0] as any).values;payload.hotels[0]!.productDefinitions.push(structuredClone(payload.hotels[0]!.productDefinitions[0]!),{} as any);payload.hotels[0]!.ratePlanDefinitions.push(structuredClone(payload.hotels[0]!.ratePlanDefinitions[0]!),{} as any);payload.hotels[0]!.rateDetails.feeTaxDefinitions.push(structuredClone(payload.hotels[0]!.rateDetails.feeTaxDefinitions[0]!));payload.hotels[0]!.rateDetails.offers.push(structuredClone(payload.hotels[0]!.rateDetails.offers[0]!));return response(200,payload);}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,query,resolved,property)));assert.ok(validIhgOffersPageResult(result,query,resolved,property));assert.equal(result.hotel!.quotes.length,1);assert.equal(result.hotel!.quotes[0]!.cancellation,'Full prepayment is required and is non-refundable.');assert.deepEqual(result.hotel!.quotes[0]!.charges[0]!.rules[0]!.values,[]);}finally{f.w.close();}
});

test('closed validators reject extra fields and key canaries',()=>{
 assert.equal(validIhgPublicRouteResult({status:'ready',phase:'ready',resolvedDestination:resolved,redirectUrl:resultsHref(),key:keyCanary},query),false);
 assert.equal(validIhgPublicRouteResult({status:'site-changed',phase:'ready',resolvedDestination:null,redirectUrl:null},query),false);
 assert.equal(validIhgPropertyPageResult({status:'ready',reason:'ready',candidateCount:1,property:{...property,name:'api_key='+keyCanary}},query,resolved,null,null),false);
 assert.equal(validIhgOffersPageResult({status:'ready',hotel:{...property,quotes:[],key:keyCanary}},query,resolved,property),false);
});

// v19 Reward Night pass. The reward fields are the actual native one-room/two-adult
// capture (2026-09-14); the surrounding envelope is synthetic.
const observed=JSON.parse(fs.readFileSync(new URL('../../hotel-harness/test/fixtures/ihg-points-cash-reward.json',import.meta.url),'utf8'));
const rewardQuery:IhgPriceQuery={destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',adults:2,currency:'USD',payments:['cash','points','cash_points']};
const rewardProperty:IhgPropertyProjection={...property,roomLink:roomHref('MIABC',resolved,rewardQuery)};
function rewardPayload(patch:(offer:any,hotel:any)=>void=()=>{}){
 const q=rewardQuery,use={inventoryTypeCode:'KING',isMainProduct:true,quantity:1,period:{start:q.checkIn,end:q.checkOut},guestCounts:[{guestType:'ADULT',count:2}],rates:{pricingFrequency:'PER_NIGHT',pricingMethod:'PER_PRODUCT'}};
 const hotel={hotelMnemonic:'MIABC',propertyCurrency:'USD',productDefinitions:[{inventoryTypeCode:'KING',inventoryTypeName:'1 King Standard',description:'Room only',productCode:'SR',isAvailable:true,isDisplayable:true}],
  ratePlanDefinitions:[{code:'FLEX',name:'Best Flexible'},{code:'IVANI',name:'REWARD NIGHTS',isRewardNight:true,areAmountsConfidential:true}],
  rateDetails:{feeTaxDefinitions:[{id:3,name:'Resort fee',formattedDescription:'Reward applicability has not been verified',otaCodeType:'FEE',values:[{value:'25'}],currency:'USD',chargeFrequency:'PER_NIGHT'}],offers:[
   {ratePlanCode:'FLEX',availableStatus:'AVAILABLE',productUses:[structuredClone(use)],policies:{isRefundable:true},totalRate:{average:{baseAmount:'100',basePlusExcludedFeesAmount:'100',amountAfterTax:'120'},amountAfterTax:'240',feeTaxSubTotals:[]}},
   {ratePlanCode:'IVANI',availableStatus:'AVAILABLE',productUses:[structuredClone(use)],rewardNights:structuredClone(observed.rewardNights),policies:{isRefundable:observed.isRefundable,cancellationNoShow:structuredClone(observed.cancellation)},totalRate:{average:{baseAmount:'99999',amountAfterTax:'99999'},amountAfterTax:'199998'}},
  ]}};
 patch(hotel.rateDetails.offers[1],hotel);
 return {startDate:q.checkIn,endDate:q.checkOut,hotels:[hotel]};
}
async function rewardRun(payments:IhgPriceQuery['payments'],payload:unknown=rewardPayload()){
 const q={...rewardQuery,payments},href=resultsHref(resolved,q),f=page('<main></main>',href);let calls=0;
 Object.defineProperty(f.w,'fetch',{value:async()=>{calls++;return response(200,payload);}});
 try{const result=JSON.parse(JSON.stringify(await f.fn(offersSource)(href,href,q,resolved,rewardProperty)));assert.ok(validIhgOffersPageResult(result,q,resolved,rewardProperty),JSON.stringify(result).slice(0,600));assert.equal(calls,1,'no extra request');return result;}finally{f.w.close();}
}

test('reward pass projects the observed pure points and every Points & Cash split without the confidential totalRate',async()=>{
 const result=await rewardRun(['cash','points','cash_points']);
 assert.equal(result.status,'ready');assert.ok(result.hotel);assert.deepEqual(result.rewardSummary,result.hotel.rewards.summary);
 assert.deepEqual(result.hotel.rewards.summary,{status:'captured',rewardPlans:'1-9',rewardOffers:'1-9',correlated:'1-9',pointsOnly:'1-9',pointsCash:'1-9',options:'1-9',reasons:[],mixedDropped:false});
 const offer=result.hotel.rewards.offers[0];assert.ok(offer);assert.equal(offer.rateCode,'IVANI');assert.equal(offer.roomCode,'KING');assert.equal(offer.refundable,observed.isRefundable);assert.equal(offer.cancellation,observed.cancellation.description.normalize('NFKC').replace(/\s+/g,' ').trim());
 assert.deepEqual(offer.pointsOnly,{totalPoints:41000,averageDailyPoints:20500,daily:[{stayDate:'2026-11-23',points:21000},{stayDate:'2026-11-24',points:20000}]});
 assert.ok(offer.pointsCash);assert.equal(offer.pointsCash.options.length,6);assert.equal(offer.pointsCash.nonRefundable,observed.rewardNights.pointsCash.nonRefundable);assert.equal(offer.pointsCash.invalid,false);
 for(const [index,option] of offer.pointsCash.options.entries()){const native=observed.rewardNights.pointsCash.options[index];for(const key of ['depositId','totalPoints','totalCash','averageDailyCash','totalPointsPurchased','totalPointsRedeemed','consent'] as const)assert.equal(option[key],typeof native[key]==='string'?native[key].normalize('NFKC').replace(/\s+/g,' ').trim():native[key],key);}
 assert.deepEqual(result.hotel.rewards.fees.map((fee:any)=>fee.name),['Resort fee']);
 assert.doesNotMatch(JSON.stringify(result),/99999|originalTotalPoints|originalPoints/);
});

test('cash quote values and order are identical whether or not rewards are requested; unrequested cash is never projected',async()=>{
 const cash=await rewardRun(['cash']),all=await rewardRun(['cash','points','cash_points']),points=await rewardRun(['points']);
 assert.ok(all.hotel);assert.ok(cash.hotel);assert.deepEqual(all.hotel.quotes,cash.hotel.quotes);assert.equal(cash.hotel.quotes.length,1);
 assert.equal(cash.hotel.rewards.summary.status,'not-requested');assert.deepEqual(cash.hotel.rewards.offers,[]);
 assert.equal(points.status,'ready');assert.ok(points.hotel);assert.deepEqual(points.hotel.quotes,[]);assert.ok(points.hotel.rewards.offers[0]);assert.equal(points.hotel.rewards.offers[0].pointsCash,null,'Points & Cash only when requested');
});

test('uncorrelated or absent reward data gives an unavailable reward request a closed reason',async()=>{
 const occupancy=await rewardRun(['points'],rewardPayload(offer=>{offer.productUses[0].guestCounts=[{guestType:'ADULT',count:1}];}));
 assert.equal(occupancy.status,'unavailable');assert.ok(occupancy.rewardSummary);assert.equal(occupancy.hotel,null);assert.equal(occupancy.rewardSummary.status,'uncorrelated');assert.deepEqual(occupancy.rewardSummary.reasons,['occupancy']);
 const absent=await rewardRun(['points','cash_points'],rewardPayload((_offer,hotel)=>{hotel.rateDetails.offers.pop();hotel.ratePlanDefinitions.pop();}));
 assert.equal(absent.status,'unavailable');assert.ok(absent.rewardSummary);assert.equal(absent.rewardSummary.status,'absent');assert.equal(absent.rewardSummary.rewardOffers,'none');
 for(const [patch,reason] of [[(offer:any)=>{offer.availableStatus='CLOSED';},'availability'],[(offer:any)=>{offer.productUses[0].period.end='2026-11-26';},'period'],[(offer:any)=>{offer.productUses[0].inventoryTypeCode='OTHER';},'room'],[(offer:any)=>{offer.rewardNights.pointsOnly.daily[1].stayDate='2026-11-25';},'period'],[(offer:any)=>{offer.policies.cancellationNoShow.description='<b>x</b>';},'text']] as const){
  const result=await rewardRun(['cash','points'],rewardPayload(patch));
  assert.equal(result.status,'ready',reason);assert.ok(result.hotel);assert.equal(result.hotel.quotes.length,1,reason+': cash kept');assert.equal(result.hotel.rewards.summary.status,'uncorrelated',reason);assert.deepEqual(result.hotel.rewards.summary.reasons,[reason]);
 }
});

test('a malformed Points & Cash block keeps pure points and cash and is marked invalid',async()=>{
 for(const [patch,reason] of [[(offer:any)=>{offer.rewardNights.pointsCash.options='broken';},'shape'],[(offer:any)=>{offer.rewardNights.pointsCash.options[0].currency='EUR';},'shape'],[(offer:any)=>{offer.rewardNights.pointsCash.options=Array.from({length:21},()=>offer.rewardNights.pointsCash.options[0]);},'limit'],[(offer:any)=>{offer.rewardNights.pointsCash.options[0].consent='api_key=PRIVATE';},'text']] as const){
  const result=await rewardRun(['cash','points','cash_points'],rewardPayload(patch));
  assert.equal(result.status,'ready',reason);assert.ok(result.hotel);assert.equal(result.hotel.quotes.length,1);const offer=result.hotel.rewards.offers[0];assert.ok(offer);
  assert.ok(offer.pointsOnly);assert.equal(offer.pointsOnly.totalPoints,41000,reason);assert.deepEqual(offer.pointsCash,{nonRefundable:null,options:[],invalid:true},reason);assert.deepEqual(result.hotel.rewards.summary.reasons,[reason]);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }
});

test('the reward budget drops Points & Cash first, then every reward offer, and never touches cash',async()=>{
 const many=(consent:number,text:number)=>rewardPayload((offer,hotel)=>{
  offer.rewardNights.pointsCash.options=offer.rewardNights.pointsCash.options.map((option:any)=>({...option,consent:'Purchase '+'x'.repeat(consent)}));
  hotel.productDefinitions=Array.from({length:20},(_,index)=>({...hotel.productDefinitions[0],inventoryTypeCode:'R'+index,description:'d'.repeat(text)}));
  hotel.rateDetails.offers.pop();
  for(let index=0;index<20;index++){const copy=structuredClone(offer);copy.productUses[0].inventoryTypeCode='R'+index;copy.policies.cancellationNoShow.description='c'.repeat(text);hotel.rateDetails.offers.push(copy);}
  hotel.rateDetails.offers[0].productUses[0].inventoryTypeCode='R0';
 });
 const mixedDropped=await rewardRun(['cash','points','cash_points'],many(1500,10));
 assert.equal(mixedDropped.status,'ready');assert.ok(mixedDropped.hotel);assert.equal(mixedDropped.hotel.quotes.length,1);assert.equal(mixedDropped.hotel.rewards.summary.status,'captured');assert.equal(mixedDropped.hotel.rewards.summary.mixedDropped,true);
 assert.equal(mixedDropped.hotel.rewards.offers.length,20);assert.ok(mixedDropped.hotel.rewards.offers.every((offer:any)=>offer.pointsCash===null&&offer.pointsOnly.totalPoints===41000));
 const summaryOnly=await rewardRun(['cash','points','cash_points'],many(10,4000));
 assert.equal(summaryOnly.status,'ready');assert.ok(summaryOnly.hotel);assert.equal(summaryOnly.hotel.quotes.length,1);assert.equal(summaryOnly.hotel.rewards.summary.status,'budget');assert.deepEqual(summaryOnly.hotel.rewards.offers,[]);
 const cashOnly=await rewardRun(['cash'],many(10,4000));assert.ok(cashOnly.hotel);assert.deepEqual(summaryOnly.hotel.quotes,cashOnly.hotel.quotes,'cash is unchanged by the reward budget');
 const pointsOnly=await rewardRun(['points'],many(10,4000));assert.equal(pointsOnly.status,'unavailable');assert.ok(pointsOnly.rewardSummary);assert.equal(pointsOnly.rewardSummary.status,'budget');
});

test('reward cancellation terms keep up to 8192 characters intact and are never truncated',async()=>{
 const long=await rewardRun(['points'],rewardPayload(offer=>{offer.policies.cancellationNoShow.description='Refund terms '+'x'.repeat(5000);}));
 assert.equal(long.status,'ready');assert.ok(long.hotel);assert.ok(long.hotel.rewards.offers[0]);assert.equal(long.hotel.rewards.offers[0].cancellation,'Refund terms '+'x'.repeat(5000));
 const over=await rewardRun(['points'],rewardPayload(offer=>{offer.policies.cancellationNoShow.description='x'.repeat(8193);}));
 assert.equal(over.status,'unavailable');assert.ok(over.rewardSummary);assert.deepEqual(over.rewardSummary.reasons,['text']);assert.doesNotMatch(JSON.stringify(over),/x{100}/);
});

test('page literals retain the provider-response and reward budgets independently of the aggregate result budget',()=>{
 assert.match(offersSource,/4\s*\*\s*1024\s*\*\s*1024|4194304/);assert.match(offersSource,/96\s*\*\s*1024|98304/);assert.equal(ihgPriceResponseLimit,256*1024);assert.equal(ihgPriceRewardLimit,96*1024);
});


test('missing requested reward data is uncorrelated rather than captured',async()=>{
 for(const patch of [(offer:any)=>{delete offer.rewardNights;},(offer:any)=>{delete offer.rewardNights.pointsOnly;}]){
  const result=await rewardRun(['points'],rewardPayload(patch));
  assert.equal(result.status,'unavailable');assert.equal(result.hotel,null);assert.ok(result.rewardSummary);
  assert.equal(result.rewardSummary.status,'uncorrelated');assert.deepEqual(result.rewardSummary.reasons,['shape']);
 }
});


test('an empty mixed-only block is missing reward data, not a captured invalid quote',async()=>{
 for(const block of [{},{options:[]}]){
  const result=await rewardRun(['cash_points'],rewardPayload(offer=>{delete offer.rewardNights.pointsOnly;offer.rewardNights.pointsCash=block;}));
  assert.equal(result.status,'unavailable');assert.equal(result.hotel,null);assert.ok(result.rewardSummary);
  assert.equal(result.rewardSummary.status,'uncorrelated');assert.deepEqual(result.rewardSummary.reasons,['shape']);
 }
});
