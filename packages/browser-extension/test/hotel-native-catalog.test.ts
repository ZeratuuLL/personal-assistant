import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {transform} from 'esbuild';
const source=fs.readFileSync(new URL('../src/hotel/providers/hilton/search-page.ts',import.meta.url),'utf8');
const code=(await transform(source,{loader:'ts',format:'cjs',target:'es2022'})).code;
function fixture(change:{status?:number;country?:string;errors?:boolean;afterIdentity?:boolean;contentType?:string;oversized?:boolean;env?:Record<string,unknown>;waitForAbort?:boolean;fetchReject?:boolean}={}){
 const body:any={data:{geocode:{
  match:{name:change.country?'Miami, Australia':'Miami, Florida, USA',type:'locality',address:{city:'Miami',country:change.country??'US',state:change.country?'QLD':'FL'}},
  hotelSummaryOptions:{brands:[{code:'HX',name:'Hampton Inn & Suites'}],hotels:[{ctyhocn:'MIABVHX',name:'Hampton Inn & Suites Miami/Brickell-Downtown',brandCode:'HX',distance:2.5,distanceFmt:'2.5 mi',address:{city:'Miami',country:'US'},display:{open:true,resEnabled:true},leadRate:{secretUndatedAmount:999},card:'private-payment-data'}]},
  ctyhocnList:{hotelList:[{ctyhocn:'MIABVHX'}]}
 }},guestId:'private-guest-data'};
 if(change.errors)body.errors=[{message:'private vars value'}];
 if(change.oversized)body.padding='x'.repeat(2100000);
 const metadata=(id:string)=>'webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:id,webGuestTokenType:'user',userRealm:'honors'}));
 const document={cookie:metadata('12345')},calls:any[]=[];
 const sandbox:any={exports:{},module:{exports:{}},URL,TextEncoder,TextDecoder,Uint8Array,AbortController,setTimeout,clearTimeout,addEventListener(){},removeEventListener(){},location:{origin:'https://www.hilton.com',href:'https://www.hilton.com/en/search/?query=Miami'},document,
  __ENV:change.env??{APP_NAME:'dx_shop_search_app',BROWSER_DX_GQL_URI:'/graphql/customer',DX_GRAPHQL_CLIENT_URI:'/graphql/customer'},
  fetch:async(url:string,options:any)=>{calls.push({url,options,body:JSON.parse(options.body)});if(change.afterIdentity)document.cookie=metadata('67890');if(change.fetchReject)throw Error('synthetic network failure');if(change.waitForAbort)return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));return new Response(JSON.stringify(body),{status:change.status??200,headers:{'Content-Type':change.contentType??'application/json'}});}};
 vm.runInNewContext(code,sandbox);
 // Execute the serialized function in a fresh world, matching executeScript.
 const fn=sandbox.module.exports.hiltonCatalogPage;
 const context=vm.createContext({...sandbox});const run=vm.runInContext('('+fn.toString()+')',context);
 return {calls,run:(destination='Miami, FL, United States',operation?:{action:'run'|'stop';key:string})=>run(destination,operation),sandbox:context};
}
test('native catalog uses actual address contract and exports no lead rates or private fields',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,'ok');assert.equal(r.hotels[0].code,'MIABVHX');assert.equal(r.hotels[0].brand,'Hampton Inn & Suites');assert.equal(r.hotels[0].distanceKm,2.5*1.609344);assert.equal(r.truncated,false);
 assert.equal(r.bounded,true);assert.equal(f.calls.length,1);
 const call=f.calls[0];assert.deepEqual(call.body.variables,{address:'Miami, FL, United States',language:'en',placeId:null,queryLimit:150});
 assert.deepEqual([...new URL(call.url).searchParams.keys()],['appName','appVersion','operationName','originalOpName','bl']);
 assert.equal(call.options.credentials,'same-origin');assert.equal(call.options.redirect,'error');assert.equal(call.options.headers.Authorization,undefined);
 assert.doesNotMatch(JSON.stringify(r),/private|999|leadRate|guestId|card/);
});
test('explicit country disagreement retains resolved destination but no hotels',async()=>{const f=fixture({country:'AU'}),r=await f.run();assert.equal(r.status,'destination-unverified');assert.equal(r.failure,'destination-mismatch');assert.equal(r.hotels.length,0);assert.equal(r.resolvedDestination,'Miami, Australia');});
for(const [status,outcome]of [[401,'signed-out'],[403,'access-denied'],[429,'rate-limited']] as const)test('HTTP '+status+' returns once without retry',async()=>{const f=fixture({status}),r=await f.run();assert.equal(r.status,outcome);assert.equal(r.failure,'http-response');assert.equal(f.calls.length,1);assert.equal(r.hotels.length,0);});
test('closed progress distinguishes fetch rejection from an HTTP response',async()=>{
 const rejected=await fixture({fetchReject:true}).run();assert.deepEqual({status:rejected.status,progress:rejected.progress,failure:rejected.failure},{status:'network-error',progress:'fetch-sent',failure:'request-failed'});
 const responded=await fixture({status:500}).run();assert.deepEqual({status:responded.status,progress:responded.progress,failure:responded.failure},{status:'network-error',progress:'response-received',failure:'http-response'});
});
test('GraphQL errors export only fixed failure',async()=>{const f=fixture({errors:true}),r=await f.run();assert.equal(r.status,'site-changed');assert.equal(r.failure,'response-contract');assert.doesNotMatch(JSON.stringify(r),/private|vars/);});
test('session continuity change discards catalog',async()=>{const f=fixture({afterIdentity:true}),r=await f.run();assert.equal(r.status,'site-changed');assert.equal(r.failure,'continuity-changed');assert.equal(r.hotels.length,0);});
test('foreign endpoint performs no request',async()=>{const f=fixture({env:{APP_NAME:'dx_shop_search_app',BROWSER_DX_GQL_URI:'https://example.com/graphql/customer',DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}}),r=await f.run();assert.equal(r.status,'site-changed');assert.equal(r.failure,'environment-contract');assert.equal(f.calls.length,0);});
test('oversized body is discarded',async()=>{const f=fixture({oversized:true}),r=await f.run();assert.equal(r.status,'site-changed');assert.equal(r.failure,'response-contract');assert.equal(r.hotels.length,0);});
test('HTML response is not parsed as a normal catalog',async()=>{const f=fixture({contentType:'text/html'}),r=await f.run();assert.equal(r.status,'site-changed');assert.equal(r.failure,'response-contract');});
test('staged catalog is single-flight, returns only the normalized result and stops cleanly',async()=>{
 const f=fixture(),key='a'.repeat(32),operation={action:'run' as const,key};
 const initial=await f.run('Miami, FL, United States',operation);assert.equal(initial.status,'pending');assert.equal(initial.progress,'fetch-sent');
 let result:any;for(let i=0;i<10;i++){await new Promise(resolve=>setImmediate(resolve));result=await f.run('Miami, FL, United States',operation);if(result.status!=='pending')break;}
 assert.equal(result.status,'ok');assert.equal(f.calls.length,1);assert.equal((await f.run('Miami, FL, United States',operation)).status,'ok');assert.equal(f.calls.length,1);
 assert.equal((await f.run('Miami, FL, United States',{action:'stop',key})).status,'ok');
 assert.equal((await f.run('Miami, FL, United States',{action:'stop',key})).status,'site-changed');
});
test('staged catalog rejects another key and stop aborts one in-flight request without replay',async()=>{
 const f=fixture({waitForAbort:true}),key='b'.repeat(32);
 const initial=await f.run('Miami, FL, United States',{action:'run',key});assert.equal(initial.status,'pending');assert.equal(initial.progress,'fetch-sent');
 assert.equal((await f.run('Miami, FL, United States',{action:'run',key})).status,'pending');assert.equal(f.calls.length,1);
 assert.equal((await f.run('Miami, FL, United States',{action:'run',key:'c'.repeat(32)})).status,'site-changed');assert.equal(f.calls.length,1);
 assert.equal((await f.run('Miami, FL, United States',{action:'stop',key})).status,'pending');await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls.length,1);
});
