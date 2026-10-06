import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {validIhgNativeOffersScope,validIhgRequestContractSnapshot} from '../src/hotel/ihg-request-contract-protocol.js';
import type {IhgSearchFormQuery} from '../src/hotel/ihg-search-page.js';
import type {IhgRequestContractSnapshot} from '../src/hotel/ihg-request-contract-protocol.js';

const compiled=await transform(fs.readFileSync(new URL('../src/hotel/ihg-request-contract-observer.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const href='https://www.ihg.com/hotels/us/en/reservation',info='https://api.ihg.com/graphql/v1/hotels',offers='https://api.ihg.com/availability/v3/hotels/offers',nonce='0123456789abcdef0123456789abcdef';
const query:IhgSearchFormQuery={destination:'Miami, Florida',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rooms:1,children:0,currency:'USD'};
const flush=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};

function environment(responseUrl:string|null=offers,redirected=false,status=200,reject=false,bodies:Record<string,string>={}){
 const target=new EventTarget(),timers=new Map<number,()=>void>(),metas=new Map<string,string>();let next=0;
 class Xhr extends EventTarget {withCredentials=false;responseURL=responseUrl??offers;responseText='';responseType='';status=status;open(..._args:unknown[]){}setRequestHeader(..._args:unknown[]){}send(..._args:unknown[]){}complete(){this.dispatchEvent(new Event('loadend'));}}
 const nativeFetch=(input:string|URL|Request)=>{if(reject)return Promise.reject(Error('PRIVATE_FETCH_FAILURE'));const inputUrl=typeof input==='string'?new URL(input,href):input instanceof URL?input:new URL(input.url),final=responseUrl??inputUrl.href,response=new Response(bodies[inputUrl.pathname]??'',{status});Object.defineProperty(response,'url',{value:final});Object.defineProperty(response,'redirected',{value:redirected});return Promise.resolve(response);};
 const window={fetch:nativeFetch as typeof fetch,top:null as unknown,addEventListener:target.addEventListener.bind(target),removeEventListener:target.removeEventListener.bind(target)};window.top=window;
 const location={href,origin:'https://www.ihg.com'};
 const document={documentElement:{lang:'en-US'},querySelector:(selector:string)=>{const match=/^meta\[name="([^"]+)"\]$/.exec(selector),content=match?metas.get(match[1]!):undefined;return content===undefined?null:{content};}};
 const context=vm.createContext({window,location,document,navigator:{language:'en-US'},XMLHttpRequest:Xhr,URL,URLSearchParams,Request,Response,Headers,TextEncoder,TextDecoder,Symbol,exports:{},module:{exports:{}},setTimeout:(callback:()=>void)=>{const id=++next;timers.set(id,callback);return id;},clearTimeout:(id:number)=>timers.delete(id)});
 vm.runInContext(compiled.code,context);
 const invoke=(action:'begin'|'read'|'stop',q:IhgSearchFormQuery=query,resolved='Miami, Florida, USA'):IhgRequestContractSnapshot|null=>{context.args=[action,nonce,href,q,resolved];return JSON.parse(JSON.stringify(vm.runInContext('module.exports.ihgRequestContractObserver(...args)',context)));};
 const scope=()=>{context.args=[nonce,href];return JSON.parse(JSON.stringify(vm.runInContext('module.exports.ihgRequestContractScope(...args)',context)));};
 return {invoke,scope,window,Xhr,setMeta:(name:string,value:string)=>metas.set(name,value),cleanup:()=>{invoke('stop');timers.clear();}};
}

test('exact validated query values are derivable and unrelated form state is ignored',async()=>{
 const e=environment();try{
  assert.equal(e.invoke('begin')?.state,'watching');
  await e.window.fetch(offers+'?destination='+encodeURIComponent(query.destination)+'&checkIn='+query.checkIn+'&checkOut='+query.checkOut+'&adults=2&rooms=1&children=0&currency=USD',{credentials:'include'});
  await flush();const snapshot=e.invoke('read')!,row=snapshot.observations[1]!;
  assert.equal(validIhgRequestContractSnapshot(snapshot),true);assert.equal(row.fields.queryDerived,7);assert.equal(row.fields.opaque,0);assert.equal(row.originClass,'same-site-cross-origin');assert.equal(row.credentialsMode,'include');assert.equal(row.authClass,'cookie');assert.equal(row.admitted,true);
  assert.doesNotMatch(JSON.stringify(snapshot),/Miami|2026-11|api\.ihg|https:/);
 }finally{e.cleanup();}
 const stale=environment();try{stale.invoke('begin');await stale.window.fetch(offers+'?destination=Orlando',{credentials:'include'});await flush();const row=stale.invoke('read')!.observations[1]!;assert.equal(row.fields.opaque,1);assert.equal(row.queryDerivable,false);assert.equal(row.admitted,false);}finally{stale.cleanup();}
});

test('bounded GraphQL constants and exact canaries admit without exporting request data',async()=>{
 const e=environment(info);try{
  e.invoke('begin');const body=JSON.stringify({operationName:'Hotels',query:'query Hotels($destination:String!){hotels(destination:$destination){id}}',variables:{destination:query.destination,currency:'USD'}});
  await e.window.fetch(info,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body});await flush();const snapshot=e.invoke('read')!,row=snapshot.observations[0]!;
  assert.deepEqual(row.graphql,{operationName:'constant-enum',document:'constant-enum',persistedHash:'absent'});assert.equal(row.admitted,true);assert.equal(validIhgRequestContractSnapshot(snapshot),true);assert.doesNotMatch(JSON.stringify(snapshot),/Hotels|Miami/);
 }finally{e.cleanup();}
 const oversized=environment(info);try{oversized.invoke('begin');await oversized.window.fetch(info,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({operationName:'Hotels',query:'x'.repeat(8193),variables:{destination:query.destination}})});await flush();const row=oversized.invoke('read')!.observations[0]!;assert.equal(row.graphql.document,'opaque');assert.equal(row.admitted,false);}finally{oversized.cleanup();}
 const short=environment(info);try{short.invoke('begin');await short.window.fetch(info,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({operationName:'USD_2_11_2026',query:'query USD_2_11_2026 { hotels { id } }',variables:{destination:query.destination}})});await flush();const row=short.invoke('read')!.observations[0]!;assert.equal(row.graphql.operationName,'constant-enum');assert.equal(row.graphql.document,'constant-enum');assert.equal(row.admitted,true);}finally{short.cleanup();}
});

test('redirects, duplicate matching requests, and session headers stop closed',async()=>{
 const redirected=environment(offers,true);try{redirected.invoke('begin');await redirected.window.fetch(offers+'?adults=2',{credentials:'include'});await flush();const row=redirected.invoke('read')!.observations[1]!;assert.equal(row.redirected,true);assert.equal(row.admitted,false);}finally{redirected.cleanup();}
 const duplicate=environment();try{duplicate.invoke('begin');await duplicate.window.fetch(offers+'?adults=2',{credentials:'include'});await duplicate.window.fetch(offers+'?adults=2',{credentials:'include'});await flush();const snapshot=duplicate.invoke('read')!;assert.equal(snapshot.unexpectedMatchingRequests,1);assert.equal(snapshot.closed,true);assert.equal(snapshot.observations[1]!.duplicate,true);}finally{duplicate.cleanup();}
 const token=environment();try{token.invoke('begin');await token.window.fetch(offers+'?adults=2',{credentials:'include',headers:{authorization:'Bearer PRIVATE_SENTINEL'}});await flush();const snapshot=token.invoke('read')!,row=snapshot.observations[1]!;assert.equal(row.headers.sessionToken,1);assert.equal(row.authClass,'session-token');assert.equal(row.admitted,false);assert.doesNotMatch(JSON.stringify(snapshot),/Bearer|PRIVATE/);}finally{token.cleanup();}
});

test('XHR redirect classification is conservative and cleanup restores wrappers',()=>{
 const e=environment('https://api.ihg.com/account');try{e.invoke('begin');const xhr=new e.Xhr();xhr.withCredentials=true;xhr.open('GET',offers+'?adults=2');xhr.send();xhr.complete();const row=e.invoke('read')!.observations[1]!;assert.equal(row.redirected,true);assert.equal(row.admitted,false);const stopped=e.invoke('stop')!;assert.equal(stopped.state,'stopped');assert.equal(validIhgRequestContractSnapshot(stopped),true);}finally{e.cleanup();}
});

test('XHR catalog parse failure preserves its real HTTP and redirect classes',async()=>{const e=environment(null);try{e.invoke('begin');const xhr=new e.Xhr();xhr.withCredentials=true;xhr.responseURL=info;xhr.responseText='{not-json';xhr.open('GET',info+'?destination='+encodeURIComponent(query.destination));xhr.send();xhr.complete();await e.window.fetch(offers+'?hotelCode=MIABC',{credentials:'include'});await flush();const snapshot=e.invoke('read')!,catalog=snapshot.observations[0]!,offer=snapshot.observations[1]!;assert.equal(catalog.responseStatusClass,'2xx');assert.equal(catalog.redirected,false);assert.equal(catalog.admitted,true);assert.equal(offer.catalogChain,'unmatched');assert.equal(offer.admitted,false);}finally{e.cleanup();}});

test('invalid query never installs an observer',()=>{
 const e=environment();try{assert.equal(e.invoke('begin',{...query,destination:'unrelated@example.com'}),null);assert.equal(e.invoke('begin',{...query,checkIn:'2026-01-01',checkOut:'2027-01-02'}),null);assert.equal(e.invoke('read'),null);}finally{e.cleanup();}
});

test('response status class is terminal and only 2xx may admit',async()=>{for(const [status,expected] of [[302,'3xx'],[403,'4xx'],[503,'5xx']] as const){const e=environment(offers,false,status);try{e.invoke('begin');await e.window.fetch(offers+'?adults=2',{credentials:'include'});await flush();const row=e.invoke('read')!.observations[1]!;assert.equal(row.responseStatusClass,expected);assert.equal(row.admitted,false);}finally{e.cleanup();}}const failed=environment(offers,false,200,true);try{failed.invoke('begin');await failed.window.fetch(offers+'?adults=2',{credentials:'include'}).catch(()=>{});await flush();const row=failed.invoke('read')!.observations[1]!;assert.equal(row.responseStatusClass,'failed');assert.equal(row.admitted,false);}finally{failed.cleanup();}});

test('lazy page constant lookup, inventories, derived date parts, and URLSearchParams remain value-free',async()=>{
 const e=environment();try{e.invoke('begin');e.setMeta('x-client-id','PRIVATE_PUBLIC_CLIENT');const body=new URLSearchParams({destination:'Miami, Florida, USA',month:'11',day:'23',year:'2026',nights:'3',adults:'32'});await e.window.fetch(offers,{method:'POST',credentials:'include',headers:{'x-client-id':'PRIVATE_PUBLIC_CLIENT'},body});await flush();const snapshot=e.invoke('read')!,row=snapshot.observations[1]!;assert.equal(row.responseStatusClass,'2xx');assert.equal(row.headers.pageConstant,1);assert.equal(row.authClass,'cookie-page-constant');assert.deepEqual(row.headerInventory,{allowlisted:['x-client-id'],safeOther:[],otherCount:0});assert.deepEqual(row.fieldInventory.allowlisted,['destination','month','day','year','nights','adults']);assert.equal(row.fields.queryDerived,5);assert.equal(row.fields.constantEnum,1);assert.equal(row.admitted,true);assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE_PUBLIC_CLIENT|Miami, Florida|2026|112026/);}finally{e.cleanup();}
 const unknown=environment();try{unknown.invoke('begin');await unknown.window.fetch(offers+'?privateField=PRIVATE_FIELD_VALUE&bad-name=PRIVATE_OTHER',{credentials:'include',headers:{'x-private-header':'PRIVATE_HEADER_VALUE'}});await flush();const snapshot=unknown.invoke('read')!,row=snapshot.observations[1]!;assert.deepEqual(row.fieldInventory.safeOther,['privateField']);assert.equal(row.fieldInventory.otherCount,1);assert.deepEqual(row.headerInventory.safeOther,['x-private-header']);assert.equal(row.headerInventory.otherCount,0);assert.equal(row.headers.unknown,1);assert.equal(row.admitted,false);assert.equal(validIhgRequestContractSnapshot(snapshot),true);assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE_|bad-name/);}finally{unknown.cleanup();}
});

test('offers catalog codes admit only when projected from admitted hotel-info',async()=>{for(const [offered,expected] of [['MIABC','matched'],['OTHER','unmatched']] as const){const e=environment(null,false,200,false,{'/graphql/v1/hotels':JSON.stringify({data:{getHotels:{hotelInfo:[{hotelCode:'MIABC'}]}}})});try{e.invoke('begin');await e.window.fetch(info+'?destination='+encodeURIComponent(query.destination),{credentials:'include'});await flush();await e.window.fetch(offers+'?hotelCode='+offered,{credentials:'include'});await flush();const snapshot=e.invoke('read')!,row=snapshot.observations[1]!;assert.equal(snapshot.observations[0]!.admitted,true);assert.equal(row.fields.catalogCode,1);assert.equal(row.catalogChain,expected);assert.equal(row.admitted,expected==='matched');assert.equal(validIhgRequestContractSnapshot(snapshot),true);assert.doesNotMatch(JSON.stringify(snapshot),/MIABC|OTHER|hotelInfo/);}finally{e.cleanup();}}});

test('guest OTA codes are constants rather than hotel catalog codes',async()=>{
 const e=environment(null,false,200,false,{'/graphql/v1/hotels':JSON.stringify({data:{getHotels:{hotelInfo:[{hotelCode:'MIABC'}]}}})});try{
  e.invoke('begin');await e.window.fetch(info+'?destination='+encodeURIComponent(query.destination),{credentials:'include'});await flush();
  await e.window.fetch(offers,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({hotelMnemonics:['MIABC'],products:[{guestCounts:[{otaCode:'AQC10',count:2},{otaCode:'AQC8',count:0}]}]})});await flush();
  const snapshot=e.invoke('read')!,row=snapshot.observations[1]!;
  assert.equal(row.fields.catalogCode,1);assert.equal(row.fields.constantEnum,2);assert.equal(row.catalogChain,'matched');assert.equal(row.admitted,true);assert.equal(validIhgRequestContractSnapshot(snapshot),true);assert.doesNotMatch(JSON.stringify(snapshot),/MIABC|AQC10|AQC8/);
 }finally{e.cleanup();}
});

// Native-two-room scope: numeric relations to the form input only, never amounts or text.
const twoRoom:IhgSearchFormQuery={destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-27',adults:3,rooms:2,children:0,currency:'USD'};
const nativeBody=JSON.stringify({products:[{productCode:'SR',guestCounts:[{otaCode:'AQC10',count:3},{otaCode:'AQC8',count:0}],startDate:twoRoom.checkIn,endDate:twoRoom.checkOut,quantity:2}],startDate:twoRoom.checkIn,endDate:twoRoom.checkOut,hotelMnemonics:['PRIVX']});
const cashOffer=(stay='896.00')=>({ratePlanCode:'PRIVATE_RATE',productUses:[{isMainProduct:true,quantity:2,inventoryTypeCode:'PRIVATE_ROOM',guestCounts:[{guestType:'ADULT',count:3}],rates:{pricingFrequency:'PER_NIGHT',pricingMethod:'PER_PRODUCT'}}],totalRate:{average:{baseAmount:'100.00',amountAfterTax:'112.00'},amountAfterTax:stay,feeTaxSubTotals:[{otaCodeType:'TAX',amount:'96.00'}],privateSecretField:'PRIVATE'}});
const offersPath='/availability/v3/hotels/offers';
const post=(e:ReturnType<typeof environment>,body=nativeBody)=>e.window.fetch(offers,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body});
test('native-two-room scope classifies the site request and response relations without exporting values',async()=>{
 const payload=JSON.stringify({hotels:[{hotelMnemonic:'PRIVX',rateDetails:{offers:[cashOffer(),cashOffer('448.00'),{...cashOffer(),rewardNights:{pointsOnly:{totalPoints:99999}}}]}}]});
 const e=environment(offers,false,200,false,{[offersPath]:payload});try{
  assert.equal(e.invoke('begin',twoRoom,'Miami, FL, United States')?.state,'watching');assert.equal(e.scope().response.state,'pending');
  await post(e);await flush();await flush();const scope=e.scope();
  assert.equal(validIhgNativeOffersScope(scope),true,JSON.stringify(scope));
  assert.deepEqual(scope.request,{state:'parsed',products:'1',quantity:{one:0,two:1,other:0},adults:{matchesInput:1,matchesInputTimesRooms:0,other:0},children:'zero'});
  const r=scope.response;assert.equal(r.state,'projected');assert.equal(r.hotels,'1');assert.equal(r.offers,2);assert.equal(r.rewardSkipped,1);assert.equal(r.truncated,false);
  assert.deepEqual(r.quantity,{one:0,two:2,other:0,absent:0});assert.deepEqual(r.adults,{matchesInput:2,matchesInputTimesRooms:0,other:0,absent:0});assert.deepEqual(r.frequency,{perNight:2,other:0,absent:0});assert.deepEqual(r.method,{perProduct:2,other:0,absent:0});
  assert.deepEqual(r.stay,{averageTimesNights:1,averageTimesNightsTimesRooms:1,other:0,absent:0});assert.deepEqual(r.taxDifference,{nights:0,nightsTimesRooms:2,other:0,absent:0});
  // Other key names are only counted (one per offer here), never exported.
  assert.deepEqual(r.totalRateKeys,{allowlisted:['amountAfterTax','average','feeTaxSubTotals'],otherCount:2});
  assert.doesNotMatch(JSON.stringify(scope),/PRIV|Miami|896|448|112|99999|2026|privateSecret|https?:/);
 }finally{e.cleanup();}
 // A total adult count in the request is its own relation, not a semantic claim.
 const total=environment(offers,false,200,false,{[offersPath]:JSON.stringify({hotels:[]})});try{total.invoke('begin',twoRoom,'Miami, FL, United States');await post(total,nativeBody.replace('"count":3','"count":6'));await flush();await flush();const s=total.scope();assert.deepEqual(s.request.adults,{matchesInput:0,matchesInputTimesRooms:1,other:0});assert.equal(s.response.state,'projected');assert.equal(s.response.offers,0);assert.equal(s.response.hotels,'0');}finally{total.cleanup();}
});
test('native-two-room scope caps offers, refuses large or failed responses, and claims nothing unprojected',async()=>{
 const many=environment(offers,false,200,false,{[offersPath]:JSON.stringify({hotels:[{rateDetails:{offers:Array.from({length:25},()=>cashOffer())}}]})});try{many.invoke('begin',twoRoom,'Miami, FL, United States');await post(many);await flush();await flush();const s=many.scope();assert.equal(s.response.offers,20);assert.equal(s.response.truncated,true);assert.equal(validIhgNativeOffersScope(s),true);}finally{many.cleanup();}
 for(const [status,body,state] of [[200,'x'.repeat(2097153),'too-large'],[500,'{}','non-2xx'],[200,'{not json','failed'],[200,JSON.stringify({hotels:'PRIVATE'}),'failed']] as const){
  const e=environment(offers,false,status,false,{[offersPath]:body});try{e.invoke('begin',twoRoom,'Miami, FL, United States');await post(e);await flush();await flush();const s=e.scope();assert.equal(s.response.state,state,state);assert.equal(s.response.offers,0);assert.equal(validIhgNativeOffersScope(s),true,state);assert.doesNotMatch(JSON.stringify(s),/PRIVATE/);}finally{e.cleanup();}
 }
 const broken=environment(offers,false,200,false,{[offersPath]:'{}'});try{broken.invoke('begin',twoRoom,'Miami, FL, United States');await post(broken,'{not json');await flush();await flush();assert.equal(broken.scope().request.state,'unparsed');}finally{broken.cleanup();}
 // Validator: an unprojected response cannot carry tallies, and every tally must sum to the offer count.
 const base={request:{state:'absent',products:'0',quantity:{one:0,two:0,other:0},adults:{matchesInput:0,matchesInputTimesRooms:0,other:0},children:'absent'},response:{state:'pending',hotels:'0',offers:0,truncated:false,rewardSkipped:0,quantity:{one:0,two:0,other:0,absent:0},adults:{matchesInput:0,matchesInputTimesRooms:0,other:0,absent:0},frequency:{perNight:0,other:0,absent:0},method:{perProduct:0,other:0,absent:0},stay:{averageTimesNights:0,averageTimesNightsTimesRooms:0,other:0,absent:0},taxDifference:{nights:0,nightsTimesRooms:0,other:0,absent:0},totalRateKeys:{allowlisted:[],otherCount:0}}};
 assert.equal(validIhgNativeOffersScope(base),true);
 for(const patch of [{offers:1,quantity:{one:1,two:0,other:0,absent:0}},{state:'projected',offers:1},{totalRateKeys:{allowlisted:['PRIVATE'],otherCount:0}},{offers:21},{extra:1}])assert.equal(validIhgNativeOffersScope({...base,response:{...base.response,...patch}}),false,JSON.stringify(patch));
});
test('one-room observation remains unchanged and refuses a two-room shape other than the fixed probe',()=>{
 const e=environment();try{assert.equal(e.invoke('begin',{...twoRoom,adults:2}),null);assert.equal(e.invoke('begin',query)?.state,'watching');}finally{e.cleanup();}
});
