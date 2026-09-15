import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {validHiltonNativePriceInput,validHiltonNativePriceResult} from '../src/hotel/native-prices-types.js';
import type {HiltonNativePriceInput,HiltonNativePriceResult} from '../src/hotel/native-prices-types.js';

const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/native-prices.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120',keepNames:false});
const compiledContext=vm.createContext({module:{exports:{}},exports:{}});
vm.runInContext(compiled.code,compiledContext);
const serialized=vm.runInContext('module.exports.hiltonNativePrices.toString()',compiledContext) as string;
const input:HiltonNativePriceInput={ctyhocn:'MIABVHX',checkIn:'2026-11-23',checkOut:'2026-11-26',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points','cash_points']};
const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v));
const member='876543219876',guest='123456789123',privateValue='PRIVATE_SYNTHETIC_TOKEN';
const cookie=(id=guest)=>'webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:id,webGuestTokenType:'user',userRealm:'guest',private:privateValue}));
const policy=(nonRefundable=false)=>({nonRefundable,isAfterCxlDeadline:false,cxlPolicyDesc:nonRefundable?'Cancellation is not refundable.':'Cancel before the policy deadline for a refund.',guarPolicyDesc:'A guarantee is required.'});
const room={roomTypeCode:'K1',roomTypeName:'One King Bed',roomOccupancy:4};
const plan=(ratePlanCode:string)=>({ratePlanCode,ratePlanName:ratePlanCode==='AWARD'?'Standard Room Reward':'Room rate',redemptionType:ratePlanCode==='AWARD'?'standard':null,confidentialRates:false,specialRateType:null,serviceChargePeriods:[]});
function rates(){return {...room,roomOnlyRates:[{roomTypeCode:'K1',ratePlanCode:'FLEX',rateAmount:200,guarantee:policy(),ratePlan:plan('FLEX')},{roomTypeCode:'K1',ratePlanCode:'ADV',rateAmount:180,guarantee:policy(true),ratePlan:plan('ADV')}],redemptionRoomRates:[{roomTypeCode:'K1',ratePlanCode:'AWARD',totalCostPoints:30000,ratePlan:{ratePlanName:'Standard Room Reward',redemptionType:'standard'},guarantee:policy(),pamEligibleRoomRate:{roomTypeCode:'K1',ratePlan:{ratePlanCode:'PAM'}}}]};}
type Request={url:URL;init:RequestInit;query:string;operationName:string;variables:Record<string,any>};
function payload(request:Request,currency='USD'):any {
 const original=request.url.searchParams.get('originalOpName'),v=request.variables;
 const hotel:any={ctyhocn:input.ctyhocn,shopAvail:{statusCode:0,currencyCode:currency,roomTypes:[original==='getRoomRates'?rates():room]}};
 if(original==='getShopPaymentOptions'){
  const rows=v.selectedRoomRateCodes.map((r:any)=>({roomTypeCode:r.roomTypeCode,ratePlanCode:r.ratePlanCode,roomType:room,ratePlan:plan(r.ratePlanCode),guarantee:policy(r.ratePlanCode==='ADV'),totalCostPoints:r.ratePlanCode==='AWARD'?(r.pamIncrementIndex===1?15000:30000):0,totalServiceCharges:0,pamEligibleRoomRate:r.ratePlanCode==='AWARD'?{ratePlanCode:'PAM',pamIncrements:[{amountBeforeTax:0,totalCostPoints:30000},{amountBeforeTax:100,totalCostPoints:15000},{amountBeforeTax:300,totalCostPoints:0}]}:null}));
  const total=rows.reduce((sum:number,r:any,i:number)=>sum+(r.ratePlanCode==='FLEX'?660:r.ratePlanCode==='ADV'?594:v.selectedRoomRateCodes[i].pamIncrementIndex===1?110:0),0);
  const exponent=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits!;
  hotel.shopPaymentOptions={statusCode:0,bookGuarantee:policy(rows.some((r:any)=>r.ratePlanCode==='ADV')),disclaimer:{hgfCharge:null,vatCharge:null},totals:{currencyCode:currency,totalAmountAfterTax:total,totalAmountAfterTaxInMinorUnits:Math.round(total*10**exponent),totalCostPoints:rows.reduce((sum:number,r:any)=>sum+r.totalCostPoints,0),totalTaxes:total/11,totalServiceCharges:0,totalAddOnsAmount:0,roomRates:rows},clientAccounts:[{member,token:privateValue}],cardOptions:{secret:privateValue}};
 }
 return {data:{hotel,guest:{member,token:privateValue}},token:privateValue};
}
type Options={input?:HiltonNativePriceInput;setup?:string;heading?:string;hidden?:boolean;mutate?:(body:any,request:Request,index:number)=>void;after?:(state:{cookie:string;href:string},index:number)=>void;response?:(request:Request,index:number)=>Response|Promise<Response>|undefined;cache?:string|null;timeout?:boolean};
async function invoke(options:Options={}){
 const requested=options.input??input,requests:Request[]=[];
 const state={cookie:cookie(),href:'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX'};
 let writes=0,cacheReads=0;
 const document={get cookie(){return state.cookie;},set cookie(_v:string){writes++;throw Error();},querySelectorAll(){return options.heading?[{textContent:options.heading,getClientRects:()=>options.hidden?[]:[{}]}]:[];}};
 const context=vm.createContext({URL,URLSearchParams,Intl,Date,TextDecoder,Uint8Array,AbortController,document,getComputedStyle:()=>({visibility:'visible'}),location:{origin:'https://www.hilton.com',pathname:'/en/book/reservation/rooms/',get href(){return state.href;}},crypto:{randomUUID:()=> '00000000-0000-4000-8000-000000000000'},sessionStorage:{getItem(key:string){assert.equal(key,'ohwCacheId');cacheReads++;return options.cache===undefined?'00000000-0000-4000-8000-000000000001':options.cache;},setItem(){writes++;throw Error();}},setTimeout:(fn:()=>void,ms:number)=>setTimeout(fn,options.timeout?1:ms),clearTimeout,
 fetch:async(url:string,init:RequestInit)=>{
  const body=JSON.parse(String(init.body)),request={url:new URL(url),init,...body} as Request;requests.push(request);
  options.after?.(state,requests.length);
  if(options.timeout&&requests.length===4)return await new Promise<Response>((_,reject)=>init.signal!.addEventListener('abort',()=>reject(Error(privateValue)),{once:true}));
  const response=options.response?.(request,requests.length);if(response)return await response;
  const result=copy(payload(request,requested.currency));options.mutate?.(result,request,requests.length);
  return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
 }});
 vm.runInContext("__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'};"+(options.setup??''),context);
 context.input=copy(requested);
 const result=copy(await vm.runInContext('('+serialized+')(input)',context)) as HiltonNativePriceResult;
 assert.equal(writes,0);assert.ok(cacheReads<=1);
 assert.equal(validHiltonNativePriceResult(result,validHiltonNativePriceInput(requested)?requested:undefined),true,JSON.stringify(result));
 assert.doesNotMatch(JSON.stringify(result),new RegExp([guest,member,privateValue].join('|')));
 return {result,requests};
}

test('serialized function has no runtime imports or closure and returns all native strategies',async()=>{
 assert.doesNotMatch(serialized,/__name|validHiltonNativePrice/);
 const {result,requests}=await invoke();assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(requests.length,10);assert.equal(result.quotes.length,4);
 assert.deepEqual(result.quotes.map(q=>[q.strategy,q.cash.totalMinor,q.points]),[['cash-refundable',66000,0],['cash-nonrefundable',59400,0],['points',0,30000],['cash_points',11000,15000]]);
 assert.ok(result.quotes.every(q=>q.scope==='all_rooms_stay'&&q.cash.mandatoryFees==='unverified'));
});
test('native transport retains exact metadata and query variables without private response selections',async()=>{
 const {requests}=await invoke();
 for(const r of requests){
  assert.equal(r.url.origin+r.url.pathname,'https://www.hilton.com/graphql/customer');
  assert.deepEqual([...r.url.searchParams.keys()],['appName','appVersion','operationName','originalOpName','bl','ctyhocn']);
  assert.equal(r.url.searchParams.get('appName'),'dx-res-ui');assert.equal(r.url.searchParams.get('appVersion'),'dx-res-ui:0.0.1');assert.equal(r.url.searchParams.get('bl'),'en');assert.equal(r.url.searchParams.get('ctyhocn'),'MIABVHX');
  assert.equal(r.init.method,'POST');assert.equal(r.init.credentials,'same-origin');assert.equal(r.init.redirect,'error');assert.equal(r.init.cache,'no-store');assert.deepEqual(copy(r.init.headers),{'Content-Type':'application/json; charset=utf-8','Accept':'application/json; charset=utf-8','dx-platform':'web'});
  assert.doesNotMatch(r.query,/\b(?:digital|clientAccounts|cardOptions|amexContext|scaRequired|scaType|personalinfo|hhonorsNumber|token|mutation)\b/);
  assert.equal(r.variables.guestId,guest);assert.equal(r.variables.arrivalDate,input.checkIn);assert.equal(r.variables.departureDate,input.checkOut);assert.equal(r.variables.numRooms,1);
  assert.deepEqual(Object.keys(r.variables.specialRates),['hhonors']);assert.equal(typeof r.variables.specialRates.hhonors,'boolean');
  const declarations=r.query.slice(0,r.query.indexOf('{'));
  for(const match of declarations.matchAll(/\$(\w+)\s*:/g))assert.ok((r.query.match(new RegExp('\\$'+match[1]+'\\b','g'))??[]).length>=2,'Every native variable must retain its argument site: '+match[1]);
  if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){assert.equal(r.variables.isAddOnsQtySelectorEnabled,false);assert.equal(r.variables.displayInCurrencyCode,'USD');assert.ok(!Object.hasOwn(r.variables,'numChildren'));}
 }
 const mixed=requests.at(-1)!;assert.equal(mixed.variables.selectedRoomRateCodes[0].pamIncrementIndex,1);assert.equal(mixed.variables.selectedRoomRateCodes[0].ratePlanCode,'AWARD');
});
test('each room is independently read but indistinguishable duplicate awards with unequal occupancy stay unverified',async()=>{
 const {result,requests}=await invoke({input:{...input,occupancy:[{adults:1,childAges:[]},{adults:2,childAges:[]}],payments:['points']}});
 assert.equal(result.status,'partial');assert.equal(requests.length,5);assert.equal(requests[0]!.variables.numAdults,1);assert.equal(requests[2]!.variables.numAdults,2);assert.equal(requests[2]!.variables.numRooms,2);assert.deepEqual(requests[2]!.variables.selectedRoomRateCodes,[{numAdults:1,numChildren:0,ratePlanCode:'AWARD',roomTypeCode:'K1',adjoiningRoom:false,addOns:null}]);
 assert.deepEqual(requests[4]!.variables.selectedRoomRateCodes.map((r:any)=>r.numAdults),[1,2]);assert.equal(result.quotes.length,0);assert.equal(result.coverage[0]!.validationReason,'room-selection');
});
test('mixed-only and cash-plus-mixed keep the internal pure award quote private',async()=>{
 for(const payments of [['cash_points'],['cash','cash_points']] as HiltonNativePriceInput['payments'][]){const {result}=await invoke({input:{...input,payments}});assert.ok(result.quotes.every(q=>payments.includes(q.payment)));assert.ok(!result.coverage.some(c=>c.strategy==='points'));assert.equal(result.quotes.at(-1)!.mixed!.splitCoverage,'one-of-multiple');}
});
test('Honors child cannot inherit the parent refundable classification',async()=>{
 const {result}=await invoke({input:{...input,payments:['cash']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getRoomRates')body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates=[{roomTypeCode:'K1',ratePlanCode:'FLEX',rateAmount:200,guarantee:policy(),ratePlan:plan('FLEX'),hhonorsDiscountRate:{roomTypeCode:'K1',ratePlanCode:'HONORS',rateAmount:180,guarantee:{cxlPolicyCode:'SYNTHETIC'},ratePlan:plan('HONORS')}}];if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.selectedRoomRateCodes[0].ratePlanCode==='HONORS')body.data.hotel.shopPaymentOptions.bookGuarantee={cxlPolicyDesc:'Policy is supplied without a refund flag.'};}});
 assert.equal(result.quotes.length,1);assert.equal(result.quotes[0]!.strategy,'cash-refundable');assert.equal(result.coverage[1]!.status,'unverified');
});
test('request tuple, currency and full-stay major/minor mismatches never yield quotes',async()=>{
 const mutations=[(t:any)=>{t.roomRates=[];},(t:any)=>{t.roomRates[0].ratePlanCode='WRONG';},(t:any)=>{t.roomRates[0].roomType.roomTypeCode='WRONG';},(t:any)=>{t.roomRates[0].roomType.roomOccupancy=0;},(t:any)=>{t.currencyCode='EUR';},(t:any)=>{t.totalAmountAfterTax=44;},(t:any)=>{delete t.totalAmountAfterTaxInMinorUnits;},(t:any)=>{t.totalCostPoints=null;},(t:any)=>{t.totalAddOnsAmount=1;}];
 for(const mutate of mutations){const {result}=await invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')mutate(body.data.hotel.shopPaymentOptions.totals);}});assert.equal(result.quotes.length,0);assert.equal(result.coverage[0]!.status,'unverified');}
});
test('unknown fee-period scope stays unverified while numeric native totals survive',async()=>{
 const {result}=await invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){const p=body.data.hotel.shopPaymentOptions;p.totals.totalServiceCharges=30;p.totals.roomRates[0].ratePlan.serviceChargePeriods=[{charges:[{description:'Resort service charge',amount:10}]}];p.bookGuarantee.taxDisclaimers=[{text:'Additional charges may apply.'}];}}});
 assert.equal(result.quotes[0]!.cash.serviceCharges,30);assert.deepEqual(result.quotes[0]!.cash.serviceChargeDetails,[{description:'Resort service charge',amount:10}]);assert.equal(result.quotes[0]!.cash.mandatoryFees,'unverified');
});
test('missing PAM increments remain separate from a valid pure award',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['points','cash_points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')delete body.data.hotel.shopPaymentOptions.totals.roomRates[0].pamEligibleRoomRate;}});
 assert.equal(requests.length,3);assert.equal(result.quotes.length,1);assert.equal(result.quotes[0]!.payment,'points');assert.equal(result.coverage[1]!.status,'unverified');
});
test('non-optional request failures are terminal and discard previous prices',async()=>{
 for(const status of [401,403,429,500]){const {result,requests}=await invoke({response(_r,i){if(i===4)return new Response('',{status});}});assert.equal(requests.length,4);assert.equal(result.quotes.length,0);assert.equal(result.status,({401:'session-required',403:'access-denied',429:'rate-limited',500:'network-error'} as Record<number,string>)[status]);}
 for(const option of [{headers:{'content-type':'text/html'},body:'PRIVATE'}, {headers:{'content-type':'application/json','dx-completeness':'0'},body:'{}'}, {headers:{'content-type':'application/json'},body:'{bad'}, {headers:{'content-type':'application/json'},body:JSON.stringify({errors:[{message:privateValue}],data:{}})}]){const {result,requests}=await invoke({response(){return new Response(option.body,{headers:option.headers as Record<string,string>});}});assert.equal(result.status,'query-unverified');assert.equal(requests.length,1);}
});
test('session and document continuity are checked after every request',async()=>{
 for(const change of [(s:{cookie:string;href:string})=>{s.cookie=cookie('222222222222');},(s:{cookie:string;href:string})=>{s.href+='&changed=1';}]){const {result,requests}=await invoke({after(s,i){if(i===4)change(s);}});assert.equal(requests.length,4);assert.equal(result.quotes.length,0);assert.ok(['account-changed','site-changed'].includes(result.status));}
});
test('ordinary timeout can preserve only a previously completed quote',async()=>{
 const {result,requests}=await invoke({timeout:true});assert.equal(requests.length,4);assert.equal(result.status,'timeout');assert.equal(result.phase,'shop-availability');assert.equal(result.quotes.length,1);assert.equal(result.quotes[0]!.strategy,'cash-refundable');
});
test('visible refusal, configuration failures and unsupported children do no requests',async()=>{
 for(const [heading,status] of [['Access Denied','access-denied'],['Too Many Requests','rate-limited'],['Verify you are human','challenge']]){const {result,requests}=await invoke({heading});assert.equal(result.status,status);assert.equal(requests.length,0);}
 const hidden=await invoke({heading:'Access Denied',hidden:true,input:{...input,payments:['points']}});assert.equal(hidden.result.status,'complete');
 for(const setup of ["__ENV.DX_GRAPHQL_CLIENT_URI='https://evil.example/graphql/customer'","Object.defineProperty(__ENV,'DX_GRAPHQL_CLIENT_URI',{get(){throw Error('MUST NOT RUN')}})","__ENV.APP_VER='bad version'"]){const {result,requests}=await invoke({setup});assert.equal(result.status,'config-unsupported');assert.equal(requests.length,0);}
 const children=await invoke({input:{...input,occupancy:[{adults:2,childAges:[4]}]}});assert.equal(children.result.status,'unsupported');assert.equal(children.requests.length,0);
});
test('memory-only cache fallback and four-digit currency exponent follow native construction',async()=>{
 const {result,requests}=await invoke({cache:null,setup:"__ENV.APP_VER='dx-res-ui:2.5.7'",input:{...input,currency:'CLF',payments:['cash']}});assert.equal(result.cacheOrigin,'ephemeral');assert.equal(result.quotes[0]!.cash.currencyExponent,4);assert.equal(requests[0]!.url.searchParams.get('appVersion'),'dx-res-ui:2.5.7');assert.equal(requests[0]!.variables.cacheId,'00000000-0000-4000-8000-000000000000');
});
test('response body bound terminates at two MiB without exporting body or errors',async()=>{
 const {result,requests}=await invoke({response(){return new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}});}});assert.equal(result.status,'oversized');assert.equal(requests.length,1);assert.equal(result.quotes.length,0);
});
test('positive result boundary rejects private extras, wrong occupancy and contradictory totals',async()=>{
 assert.equal(validHiltonNativePriceInput(input),true);assert.equal(validHiltonNativePriceInput({...input,arbitraryQuery:'secret'}),false);assert.equal(validHiltonNativePriceInput({...input,checkOut:'2026-02-30'}),false);
 const {result}=await invoke();
 for(const mutate of [(r:any)=>r.raw=privateValue,(r:any)=>r.quotes[0].raw=privateValue,(r:any)=>r.quotes[0].cash.totalMinor++,(r:any)=>r.quotes[0].rooms[0].adults=7,(r:any)=>r.quotes[0].cancellation.refundable=false,(r:any)=>r.quotes[0].cash.currencyExponent=0,(r:any)=>r.quotes[0].cash.serviceChargeDetails=[{description:'Fee',amount:1,private:member}],(r:any)=>r.status='access-denied']){const bad=copy(result);mutate(bad);if((bad as any).quotes?.[0]?.cash?.totalMinor===66001){(bad as any).quotes[0].cash.totalMinor+=1;}assert.equal(validHiltonNativePriceResult(bad,input),false);}
});

test('bounds reject invalid caller data before I/O and never truncate nine-room selections',async()=>{
 for(const bad of [{...input,extra:privateValue},{...input,occupancy:[]},{...input,timeoutMs:0},{...input,payments:['cash','cash']},{...input,checkOut:'2026-11-22'}]){const {result,requests}=await invoke({input:bad as HiltonNativePriceInput});assert.equal(result.status,'invalid-input');assert.equal(result.phase,'validation');assert.equal(requests.length,0);}
 const {result,requests}=await invoke({input:{...input,occupancy:Array.from({length:9},()=>({adults:1,childAges:[]}))}});
 assert.equal(requests.length,58);assert.equal(result.quotes.length,4);assert.ok(result.quotes.every(q=>q.rooms.length===9));assert.equal(result.quotes.find(q=>q.payment==='points')!.points,270000);
});
test('allowlisted codes and public text cannot expose long numeric identities',async()=>{
 const {result}=await invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getRoomRates')body.data.hotel.shopAvail.roomTypes[0].redemptionRoomRates[0].ratePlanCode=guest;}});assert.equal(result.quotes.length,0);
 const policyResult=await invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee.cxlPolicyDesc='Private account '+member;}});assert.equal(policyResult.result.quotes.length,0);
});

test('confidential award inventory can publish only an exactly zero cash total',async()=>{
 for(const confidentialRates of [true,null,undefined]){
  const {result}=await invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates[0].ratePlan.confidentialRates=confidentialRates;}});
  assert.equal(result.quotes.length,1);assert.equal(result.quotes[0]!.cash.totalMinor,0);assert.equal(result.quotes[0]!.cash.totalMajor,0);assert.equal(result.quotes[0]!.points,30000);
  for(const [major,minor] of [[1,100],[0.01,0]]){
   const blocked=await invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){const t=body.data.hotel.shopPaymentOptions.totals;t.roomRates[0].ratePlan.confidentialRates=confidentialRates;t.totalAmountAfterTax=major;t.totalAmountAfterTaxInMinorUnits=minor;}}});
   assert.equal(blocked.result.quotes.length,0);assert.equal(blocked.result.coverage[0]!.status,'unverified');
  }
 }
});
test('cash and native mixed prices retain their final confidential-rate guard',async()=>{
 const {result}=await invoke({mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates[0].ratePlan.confidentialRates=true;}});
 assert.deepEqual(result.quotes.map(q=>q.payment),['points']);assert.ok(result.coverage.filter(c=>c.strategy!=='points').every(c=>c.status==='unverified'));
});
test('unknown final cancellation remains unverified coverage, not unavailable inventory',async()=>{
 const {result}=await invoke({input:{...input,payments:['cash']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee={cxlPolicyDesc:'The rate has a cancellation policy.'};}});
 assert.equal(result.quotes.length,0);assert.equal(result.status,'partial');assert.ok(result.coverage.every(c=>c.status==='unverified'));
});
test('a child in any requested room is unsupported before all provider I/O',async()=>{
 const {result,requests}=await invoke({input:{...input,occupancy:[{adults:1,childAges:[]},{adults:2,childAges:[7,11]}]}});
 assert.equal(result.status,'unsupported');assert.equal(requests.length,0);assert.equal(result.requestCount,0);assert.ok(result.coverage.every(c=>c.status==='unsupported'));
});

// The native payment mapper forwards the selected award code and separately
// applies the returned positional index. No replacement with the PAM code.
const isMixed=(r:Request)=>r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.selectedRoomRateCodes.some((s:any)=>s.pamIncrementIndex!==null);
const jsonResponse=(body:unknown)=>new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});
const contractFailures=[
 {reason:'response-metadata',response:()=>new Response('not JSON',{headers:{'content-type':'text/html'}})},
 {reason:'response-metadata',response:()=>new Response('{}',{headers:{'content-type':'application/json','dx-completeness':'0'}})},
 {reason:'response-metadata',response:()=>new Response(null,{headers:{'content-type':'application/json'}})},
 {reason:'malformed-json',response:()=>new Response('{bad',{headers:{'content-type':'application/json'}})},
 {reason:'malformed-envelope',response:()=>jsonResponse(null)},
 {reason:'malformed-envelope',response:()=>jsonResponse({errors:{message:privateValue}})},
 {reason:'graphql-errors',response:()=>jsonResponse({errors:[{message:privateValue,extensions:{code:privateValue}}]})},
 {reason:'property-echo',response:()=>jsonResponse({data:{hotel:{ctyhocn:'OTHERHX'}}})},
 {reason:'graphql-errors',response:()=>jsonResponse({errors:[{message:privateValue}]})},
] as const;
test('optional mixed response contract failures retain requested completed cash and points with a finite reason',async()=>{
 for(const failure of contractFailures){
  const {result,requests}=await invoke({response(r){if(isMixed(r))return failure.response();}});
  assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(result.reason,undefined);assert.equal(requests.length,10);
  assert.deepEqual(result.quotes.map(q=>q.strategy),['cash-refundable','cash-nonrefundable','points']);
  assert.deepEqual(result.coverage.at(-1),{strategy:'cash_points',status:'unverified',reason:failure.reason});
  assert.ok(result.coverage.slice(0,-1).every(c=>c.reason===undefined&&c.status==='quoted'));
  assert.equal(requests.at(-1)!.variables.selectedRoomRateCodes[0].ratePlanCode,'AWARD');
 }
});
test('mixed-only contract failure never exports the internal award or demotes without an earlier requested quote',async()=>{
 for(const payments of [['cash_points'],['cash','cash_points']] as HiltonNativePriceInput['payments'][]){
  const {result,requests}=await invoke({input:{...input,payments},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getRoomRates')body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates=[];},response(r){if(isMixed(r))return contractFailures[6].response();}});
  assert.equal(result.status,'query-unverified');assert.equal(result.phase,'mixed-totals');assert.equal(result.reason,'graphql-errors');assert.equal(result.quotes.length,0);
  assert.ok(result.coverage.every(c=>c.reason===undefined&&c.status!=='quoted'));assert.ok(!result.coverage.some(c=>c.strategy==='points'));assert.ok(isMixed(requests.at(-1)!));
 }
});
test('non-mixed contract failure remains terminal even when an earlier requested cash quote exists',async()=>{
 const {result,requests}=await invoke({response(_r,i){if(i===6)return contractFailures[6].response();}});
 assert.equal(requests.length,6);assert.equal(result.status,'query-unverified');assert.equal(result.phase,'payment-totals');assert.equal(result.reason,'graphql-errors');assert.equal(result.quotes.length,0);
});
test('HTTP and native GraphQL denial codes stay fatal at the optional mixed request',async()=>{
 for(const [code,status] of [[401,'session-required'],[403,'access-denied'],[429,'rate-limited']] as const){
  for(const response of [()=>new Response('',{status:code}),...([code,String(code)] as const).map(value=>()=>jsonResponse({errors:[{extensions:{code:privateValue}},{message:privateValue,extensions:{code:value}}]}))]){
   const {result,requests}=await invoke({response(r){if(isMixed(r))return response();}});
   assert.equal(result.status,status);assert.equal(result.phase,'mixed-totals');assert.equal(requests.length,10);assert.equal(result.quotes.length,0);assert.equal(result.reason,undefined);assert.ok(result.coverage.every(c=>c.reason===undefined));
  }
 }
});
test('mixed oversized, session/document changes and unknown internal reasons cannot be demoted',async()=>{
 for(const [failure,status] of [
  [()=>new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}}),'oversized'],
  [()=>{throw {nativePriceFailure:'query-unverified',nativePriceReason:privateValue};},'query-unverified'],
  [()=>{throw {nativePriceFailure:'query-unverified'};},'query-unverified'],
  [()=>{throw {nativePriceFailure:privateValue};},'site-changed'],
 ] as const){const {result}=await invoke({response(r){if(isMixed(r))return failure();}});assert.equal(result.status,status);assert.equal(result.quotes.length,0);assert.equal(result.reason,undefined);}
 for(const change of [(s:{cookie:string;href:string})=>{s.cookie=cookie('222222222222');},(s:{cookie:string;href:string})=>{s.href+='&changed=1';}]){
  const {result}=await invoke({after(s,i){if(i===10)change(s);},response(r){if(isMixed(r))return contractFailures[6].response();}});assert.ok(['account-changed','site-changed'].includes(result.status));assert.equal(result.quotes.length,0);
 }
});
test('mixed contract reasons are strict partial coverage metadata and fatal reasons cannot carry quotes',async()=>{
 const {result}=await invoke({response(r){if(isMixed(r))return contractFailures[6].response();}});
 for(const mutate of [(r:any)=>r.coverage.at(-1).reason=privateValue,(r:any)=>r.coverage.at(-1).reason=undefined,(r:any)=>r.coverage[0].reason='graphql-errors',(r:any)=>r.quotes=[],(r:any)=>r.status='complete',(r:any)=>r.reason='graphql-errors',(r:any)=>r.coverage.at(-1).status='unavailable']){
  const bad=copy(result);mutate(bad);assert.equal(validHiltonNativePriceResult(bad,input),false);
 }
 const legacy=copy(result);delete legacy.coverage.at(-1)!.reason;assert.equal(validHiltonNativePriceResult(legacy,input),true,'ordinary unverified coverage is still valid, but carries no demotion marker');
 const fatal={status:'query-unverified',phase:'mixed-totals',reason:'graphql-errors',requestCount:4,cacheOrigin:'existing',quotes:[],coverage:[]};assert.equal(validHiltonNativePriceResult(fatal),true);
 for(const bad of [{...fatal,reason:privateValue},{...fatal,reason:undefined},{...fatal,status:'access-denied'},{...fatal,phase:'session'},{...fatal,quotes:result.quotes}])assert.equal(validHiltonNativePriceResult(bad),false);
});

test('normalization reports the first rejected guard without changing malformed-input acceptance',async()=>{
 const cases:[string,(p:any)=>void,HiltonNativePriceInput['payments']?][]=[
  ['totals-shape',p=>{p.totals=null;}],
  ['totals-shape',p=>{p.totals.roomRates=null;}],
  ['room-count',p=>{p.totals.roomRates=[];p.totals.currencyCode='EUR';}],
  ['currency',p=>{p.totals.currencyCode='EUR';p.totals.totalAmountAfterTaxInMinorUnits=null;}],
  ['cash-total',p=>{p.totals.totalAmountAfterTaxInMinorUnits=-1;}],
  ['cash-total',p=>{p.totals.totalAmountAfterTax=null;}],
  ['cash-reconciliation',p=>{p.totals.totalAmountAfterTax=44;p.totals.totalCostPoints=null;}],
  ['points-total',p=>{p.totals.totalCostPoints=null;p.totals.totalAddOnsAmount=1;}],
  ['add-ons',p=>{p.totals.totalAddOnsAmount=1;p.totals.roomRates[0].roomTypeCode='WRONG';}],
  ['room-selection',p=>{p.totals.roomRates[0].ratePlanCode='WRONG';p.totals.roomRates[0].roomType=null;}],
  ['room-metadata',p=>{p.totals.roomRates[0].roomType=null;p.totals.roomRates[0].ratePlan=null;}],
  ['room-metadata',p=>{p.totals.roomRates[0].ratePlan=null;}],
  ['occupancy',p=>{p.totals.roomRates[0].roomType.roomOccupancy=0;p.totals.roomRates[0].ratePlan.confidentialRates=true;}],
  ['confidential-cash',p=>{p.totals.roomRates[0].ratePlan.confidentialRates=true;p.totals.roomRates[0].ratePlan.specialRateType='corporate';},['cash']],
  ['retail-rate',p=>{p.totals.roomRates[0].ratePlan.specialRateType='corporate';p.bookGuarantee=null;},['cash']],
  ['payment-amounts',p=>{p.totals.totalCostPoints=1;p.bookGuarantee=null;},['cash']],
  ['cancellation',p=>{p.bookGuarantee={cxlPolicyDesc:'x'.repeat(513)};},['cash']],
  ['payment-amounts',p=>{p.totals.totalCostPoints=0;p.bookGuarantee.cxlPolicyDesc='x'.repeat(513);}],
  ['policy-text',p=>{p.bookGuarantee.cxlPolicyDesc='Private account '+member;}],
  ['policy-text',p=>{p.totals.roomRates[0].guarantee.guarPolicyDesc='x'.repeat(513);}],
  ['fee-details',p=>{p.totals.roomRates[0].ratePlan.serviceChargePeriods=[{charges:Array.from({length:41},()=>({description:'Public fee description',amount:1}))}];p.totals.roomRates[0].roomType.roomTypeName='';}],
  ['room-name',p=>{p.totals.roomRates[0].roomType.roomTypeName='';}],
 ];
 for(const [reason,mutate,payments=['points'] as HiltonNativePriceInput['payments']] of cases){
  const {result,requests}=await invoke({input:{...input,payments},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')mutate(body.data.hotel.shopPaymentOptions);}});
  assert.equal(result.status,'partial',reason);assert.equal(result.quotes.length,0,reason);assert.ok(result.coverage.every(c=>c.status==='unverified'&&c.validationReason===reason),reason);assert.equal(requests.length,payments.includes('cash')?6:['policy-text','fee-details','room-name'].includes(reason)?4:3,reason);
 }
});
test('unequal-room invalid base award reports its guard and skips mixed without publishing the supporting award',async()=>{
 for(const payments of [['cash','points','cash_points'],['cash_points']] as HiltonNativePriceInput['payments'][]){
  const {result,requests}=await invoke({input:{...input,occupancy:[{adults:2,childAges:[]},{adults:1,childAges:[]}],payments},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.specialRates.hhonors)body.data.hotel.shopPaymentOptions.totals.roomRates[1].ratePlan=null;}});
  assert.equal(result.status,'partial');assert.equal(result.phase,'completed');assert.equal(requests.length,payments.includes('cash')?15:5);assert.ok(!requests.some(isMixed));assert.ok(result.quotes.every(q=>q.payment==='cash'));
  assert.deepEqual(result.coverage.find(c=>c.strategy==='cash_points'),{strategy:'cash_points',status:'unverified',validationReason:'room-metadata'});
  if(payments.includes('points'))assert.equal(result.coverage.find(c=>c.strategy==='points')!.validationReason,'room-metadata');else assert.equal(result.coverage.length,1);
 }
});
test('earlier normalization reasons and completed quotes survive an ordinary later timeout',async()=>{
 const {result,requests}=await invoke({input:{...input,timeoutMs:1000},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.selectedRoomRateCodes[0].ratePlanCode==='ADV')body.data.hotel.shopPaymentOptions.totals.roomRates=[];},response(r,i){if(i===7)return new Promise<Response>((_resolve,reject)=>r.init.signal!.addEventListener('abort',()=>reject(Error(privateValue)),{once:true}));}});
 assert.equal(result.status,'timeout');assert.equal(result.phase,'shop-availability');assert.equal(requests.length,7);assert.equal(result.quotes.length,1);assert.equal(result.coverage.find(c=>c.strategy==='cash-nonrefundable')!.validationReason,'room-count');
 const empty=await invoke({timeout:true,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates=[];}});
 assert.equal(empty.result.status,'timeout');assert.equal(empty.result.quotes.length,0);assert.equal(empty.result.coverage[0]!.validationReason,'room-count');
});
test('terminal and oversized results strip earlier normalization reasons along with quotes',async()=>{
 for(const response of [()=>new Response('',{status:403}),()=>new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}})]){
  const {result}=await invoke({mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates=[];},response(_r,i){if(i===4)return response();}});
  assert.ok(['access-denied','oversized'].includes(result.status));assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>c.reason===undefined&&c.validationReason===undefined));
 }
 const {result}=await invoke({input:{...input,occupancy:Array.from({length:9},()=>({adults:1,childAges:[]}))},mutate(body,r){if(r.url.searchParams.get('originalOpName')!=='getShopPaymentOptions')return;const p=body.data.hotel.shopPaymentOptions;if(r.variables.selectedRoomRateCodes[0].ratePlanCode==='FLEX'){p.totals.currencyCode='EUR';return;}p.totals.roomRates.forEach((row:any,i:number)=>{row.guarantee.cxlPolicyDesc='Public cancellation '.repeat(20)+i;row.guarantee.guarPolicyDesc='Public guarantee '.repeat(25)+i;row.ratePlan.serviceChargePeriods=[{charges:Array.from({length:4},()=>({description:'Public fee '.repeat(45),amount:1}))}];});}});
 assert.equal(result.status,'oversized');assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>c.reason===undefined&&c.validationReason===undefined));
});
test('validation reasons allow zero-quote partial and timeout but reject unknown or misplaced fields',async()=>{
 const {result}=await invoke({input:{...input,payments:['points','cash_points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates=[];}});
 assert.equal(result.quotes.length,0);assert.equal(validHiltonNativePriceResult({...result,status:'timeout',phase:'payment-totals'}),true);
 for(const mutate of [(r:any)=>r.coverage[0].validationReason=privateValue,(r:any)=>r.coverage[0].validationReason=undefined,(r:any)=>r.coverage[0].validationReason='base-award-unverified',(r:any)=>r.coverage[0].status='unavailable',(r:any)=>r.coverage[0].status='unsupported',(r:any)=>r.status='query-unverified',(r:any)=>r.phase='payment-totals']){const bad=copy(result);mutate(bad);assert.equal(validHiltonNativePriceResult(bad),false);}
 const success=(await invoke()).result;success.coverage[0]!.validationReason='cash-total';assert.equal(validHiltonNativePriceResult(success),false);
 const partial=(await invoke({response(r){if(isMixed(r))return contractFailures[6].response();}})).result;
 const timeout={...partial,status:'timeout',phase:'mixed-totals'};assert.equal(validHiltonNativePriceResult(timeout),true,'r3 reason also survives timeout with previously verified quotes');
 assert.equal(validHiltonNativePriceResult({...timeout,quotes:[],coverage:[{strategy:'cash_points',status:'unverified',reason:'graphql-errors'}]}),false,'r3 still requires a nonempty verified quote set');
});

test('mutually exclusive rejection stages and a validated base award cannot contradict diagnostic coverage',async()=>{
 const {result}=await invoke({response(r){if(isMixed(r))return contractFailures[6].response();}});
 const both=copy(result);both.coverage.at(-1)!.validationReason='room-count';assert.equal(validHiltonNativePriceResult(both,input),false);
 const impossibleBase=copy(result);delete impossibleBase.coverage.at(-1)!.reason;impossibleBase.coverage.at(-1)!.validationReason='base-award-unverified';assert.equal(validHiltonNativePriceResult(impossibleBase,input),false);
 const validMixedRejection=copy(result);delete validMixedRejection.coverage.at(-1)!.reason;validMixedRejection.coverage.at(-1)!.validationReason='room-count';assert.equal(validHiltonNativePriceResult(validMixedRejection,input),true,'mixed response normalization can fail after a valid base award');
});

const twoRoomInput:HiltonNativePriceInput={...input,occupancy:[{adults:2,childAges:[]},{adults:1,childAges:[]}],payments:['points']};
test('selection evidence preserves complete ordered code arrays and the first failing duplicate index',async()=>{
 const {result,requests}=await invoke({input:twoRoomInput,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){const row=body.data.hotel.shopPaymentOptions.totals.roomRates[1];row.ratePlanCode='CHANGED';row.roomType.roomTypeCode='NESTEDROOM';row.ratePlan.ratePlanCode='NESTEDRATE';}}});
 assert.equal(requests.length,5);assert.equal(result.quotes.length,0);assert.equal(result.coverage[0]!.validationReason,'room-selection');
 assert.deepEqual(result.coverage[0]!.validationEvidence,{kind:'room-selection',failingIndex:1,selected:[{roomTypeCode:'K1',ratePlanCode:'AWARD'},{roomTypeCode:'K1',ratePlanCode:'AWARD'}],returned:[{roomTypeCode:'K1',ratePlanCode:'AWARD',nestedRoomTypeCode:'K1',nestedRatePlanCode:'AWARD',nativeLinkage:{currentRedemptionKind:'string',counterpartPresent:true,counterpartRatePlanCode:'PAM',counterpartRedemptionKind:'missing'}},{roomTypeCode:'K1',ratePlanCode:'CHANGED',nestedRoomTypeCode:'NESTEDROOM',nestedRatePlanCode:'NESTEDRATE',nativeLinkage:{currentRedemptionKind:'string',counterpartPresent:true,counterpartRatePlanCode:'PAM',counterpartRedemptionKind:'missing'}}]});
 assert.equal(validHiltonNativePriceResult(result,twoRoomInput),true);assert.equal(validHiltonNativePriceResult({...result,status:'timeout',phase:'payment-totals'},twoRoomInput),true);
 for(const r of requests)assert.doesNotMatch(JSON.stringify(r.variables),/candidateRefundable|validationEvidence/);
});
test('selection evidence converts malformed and private-looking codes to null without exporting other values',async()=>{
 for(const malformed of [guest,member,'person@example.test','bad\ncode','X'.repeat(33),123,{token:privateValue},null]){
  const {result}=await invoke({input:twoRoomInput,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){const row=body.data.hotel.shopPaymentOptions.totals.roomRates[1];row.roomTypeCode=malformed;row.ratePlanCode=malformed;row.roomType.roomTypeCode=malformed;row.ratePlan.ratePlanCode=malformed;row.raw=privateValue;}}});
  const e=result.coverage[0]!.validationEvidence;assert.equal(e?.kind,'room-selection');if(e?.kind!=='room-selection')assert.fail();assert.equal(e.failingIndex,1);assert.deepEqual(e.returned[1],{roomTypeCode:null,ratePlanCode:null,nestedRoomTypeCode:null,nestedRatePlanCode:null,nativeLinkage:{currentRedemptionKind:'string',counterpartPresent:true,counterpartRatePlanCode:'PAM',counterpartRedemptionKind:'missing'}});
 }
});
test('cancellation evidence retains selected and final tri-states without inferring missing flags',async()=>{
 for(const [nonRefundable,isAfterCxlDeadline,aggregate] of [[true,false,false],[false,true,false],[false,false,true],[undefined,false,null],[privateValue,{},null]] as const){
  const {result,requests}=await invoke({input:{...twoRoomInput,payments:['cash']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getRoomRates'&&r.variables.numAdults===1)body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates[0].guarantee={cxlPolicyCode:'PUBLIC'};if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee={nonRefundable,isAfterCxlDeadline,private:privateValue};}});
  assert.equal(requests.length,10);
  for(const row of result.coverage){const desired=row.strategy==='cash-refundable';if(aggregate===desired){assert.equal(row.validationEvidence,undefined);continue;}
   assert.equal(row.validationReason,'cancellation');assert.deepEqual(row.validationEvidence,{kind:'cancellation',desiredRefundable:desired,aggregateRefundable:aggregate,selectedRefundable:desired?[true,null]:[false,false],nonRefundable:typeof nonRefundable==='boolean'?nonRefundable:null,isAfterCxlDeadline:typeof isAfterCxlDeadline==='boolean'?isAfterCxlDeadline:null});
  }
  for(const r of requests)assert.doesNotMatch(JSON.stringify(r.variables),/candidateRefundable|validationEvidence/);
 }
});
test('selection evidence rejects malformed shape, unsafe codes, wrong lengths/index and unrelated reasons',async()=>{
 const {result}=await invoke({input:twoRoomInput,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates[1].ratePlanCode='CHANGED';}});
 const mutations=[(e:any)=>e.failingIndex=-1,(e:any)=>e.failingIndex=2,(e:any)=>e.failingIndex=0.5,(e:any)=>e.selected=[],(e:any)=>e.returned.pop(),(e:any)=>e.selected=Array(10).fill(e.selected[0]),(e:any)=>e.selected[0].ratePlanCode=member,(e:any)=>e.returned[0].nestedRatePlanCode=privateValue.repeat(3),(e:any)=>delete e.returned[0].nestedRoomTypeCode,(e:any)=>e.selected[0].amount=1,(e:any)=>e.raw=privateValue];
 for(const mutate of mutations){const bad=copy(result);mutate(bad.coverage[0]!.validationEvidence);assert.equal(validHiltonNativePriceResult(bad,twoRoomInput),false);}
 for(const value of [null,undefined,{},'room-selection']){const bad=copy(result);(bad.coverage[0] as any).validationEvidence=value;assert.equal(validHiltonNativePriceResult(bad,twoRoomInput),false);}
 for(const mutate of [(r:any)=>delete r.coverage[0].validationReason,(r:any)=>r.coverage[0].validationReason='currency',(r:any)=>r.coverage[0].status='unavailable',(r:any)=>r.status='site-changed']){const bad=copy(result);mutate(bad);assert.equal(validHiltonNativePriceResult(bad,twoRoomInput),false);}
 assert.equal(validHiltonNativePriceResult(result,{...twoRoomInput,occupancy:[{adults:2,childAges:[]}]}),false);
 const legacy=copy(result);delete legacy.coverage[0]!.validationEvidence;assert.equal(validHiltonNativePriceResult(legacy,twoRoomInput),true);
});
test('cancellation evidence binds strategy, native flag derivation, disagreement and selected-room count',async()=>{
 const {result}=await invoke({input:{...twoRoomInput,payments:['cash']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee={};}});
 const mutations=[(e:any)=>e.desiredRefundable=false,(e:any)=>e.aggregateRefundable=true,(e:any)=>e.nonRefundable='false',(e:any)=>e.isAfterCxlDeadline=0,(e:any)=>e.selectedRefundable=[],(e:any)=>e.selectedRefundable=[true],(e:any)=>e.selectedRefundable[0]='true',(e:any)=>e.selectedRefundable=Array(10).fill(true),(e:any)=>{e.nonRefundable=false;e.isAfterCxlDeadline=false;e.aggregateRefundable=true;},(e:any)=>e.extra=privateValue];
 for(const mutate of mutations){const bad=copy(result);mutate(bad.coverage[0]!.validationEvidence);assert.equal(validHiltonNativePriceResult(bad,{...twoRoomInput,payments:['cash']}),false);}
 const wrongStrategy=copy(result);wrongStrategy.coverage[0]!.strategy='points';assert.equal(validHiltonNativePriceResult(wrongStrategy),false);
});
test('earlier evidence survives a later timeout and is stripped on fatal and response-size failures',async()=>{
 const mutate=(body:any,r:Request)=>{if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee={};};
 const timed=await invoke({timeout:true,mutate});assert.equal(timed.result.status,'timeout');assert.equal(timed.result.coverage[0]!.validationEvidence?.kind,'cancellation');
 for(const response of [()=>new Response('',{status:403}),()=>new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}})]){const {result}=await invoke({mutate,response(_r,i){if(i===4)return response();}});assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>c.validationEvidence===undefined));}
 const {result}=await invoke({input:{...input,occupancy:Array.from({length:9},()=>({adults:1,childAges:[]}))},mutate(body,r){if(r.url.searchParams.get('originalOpName')!=='getShopPaymentOptions')return;const p=body.data.hotel.shopPaymentOptions;if(r.variables.selectedRoomRateCodes[0].ratePlanCode==='FLEX'){p.bookGuarantee={};return;}p.totals.roomRates.forEach((row:any,i:number)=>{row.guarantee.cxlPolicyDesc='Public cancellation '.repeat(20)+i;row.guarantee.guarPolicyDesc='Public guarantee '.repeat(25)+i;row.ratePlan.serviceChargePeriods=[{charges:Array.from({length:4},()=>({description:'Public fee '.repeat(45),amount:1}))}];});}});
 assert.equal(result.status,'oversized');assert.ok(result.coverage.every(c=>c.validationEvidence===undefined));
});

// Explicit synthetic native counterparts; no balances or live rate values.
const selectionInput:HiltonNativePriceInput={...twoRoomInput,payments:['cash','points','cash_points']};
const selections=(code:string)=>code==='K2'?{award:'AWARD2',cash:'CASH2',points:40000,increments:[{amountBeforeTax:0,totalCostPoints:40000},{amountBeforeTax:140,totalCostPoints:24000},{amountBeforeTax:400,totalCostPoints:0}]}:{award:'AWARD1',cash:'CASH1',points:30000,increments:[{amountBeforeTax:100,totalCostPoints:15000},{amountBeforeTax:0,totalCostPoints:30000},{amountBeforeTax:300,totalCostPoints:0}]};
function selectionFixture({same=false,swap=false,initial=(_p:any)=>{},final=(_p:any,_r:Request)=>{},rate=(_r:any)=>{}}={}):NonNullable<Options['mutate']>{return(body,r)=>{
 if(!r.variables.specialRates.hhonors)return;
 const op=r.url.searchParams.get('originalOpName'),code=same||r.variables.numAdults===2?'K1':'K2';
 if(op==='getShopAvail'){body.data.hotel.shopAvail.roomTypes[0]={...room,roomTypeCode:code};return;}
 if(op==='getRoomRates'){const k=selections(code),row=body.data.hotel.shopAvail.roomTypes[0];row.roomTypeCode=code;row.redemptionRoomRates=[{roomTypeCode:code,ratePlanCode:k.award,totalCostPoints:k.points,ratePlan:{ratePlanName:'Standard Room Reward',redemptionType:'standard'},guarantee:policy(),sufficientPoints:true,pamEligibleRoomRate:{roomTypeCode:code,ratePlan:{ratePlanCode:k.cash}}}];rate(row.redemptionRoomRates[0]);return;}
 if(op!=='getShopPaymentOptions')return;
 const p=body.data.hotel.shopPaymentOptions,explicit=r.variables.selectedRoomRateCodes.some((s:any)=>s.pamIncrementIndex!==null);
 const rows=r.variables.selectedRoomRateCodes.map((s:any,i:number)=>{
  const k=selections(s.roomTypeCode),cash=!explicit&&i===1,points=explicit?k.increments[s.pamIncrementIndex]?.totalCostPoints??0:cash?0:k.points;
  const counterpart={ratePlanCode:cash?k.award:k.cash,ratePlan:{ratePlanName:cash?'Standard Room Reward':'Cash counterpart',redemptionType:cash?'standard':null},cashRatePlan:!cash,pamIncrements:copy(k.increments)};
  return {roomTypeCode:s.roomTypeCode,ratePlanCode:cash?k.cash:k.award,roomType:{...room,roomTypeCode:s.roomTypeCode},ratePlan:{...plan(cash?k.cash:k.award),redemptionType:cash?null:'standard'},cashRatePlan:cash,totalCostPoints:points,totalServiceCharges:0,guarantee:policy(),pamEligibleRoomRate:counterpart};
 });
 const cash=r.variables.selectedRoomRateCodes.reduce((sum:number,s:any,i:number)=>sum+(explicit?(selections(s.roomTypeCode).increments[s.pamIncrementIndex]?.amountBeforeTax??0):i===1?400:0),0);
 p.totals={...p.totals,roomRates:rows,totalCostPoints:rows.reduce((sum:number,row:any)=>sum+row.totalCostPoints,0),totalAmountAfterTax:cash,totalAmountAfterTaxInMinorUnits:cash*100,totalTaxes:0};
 if(explicit)final(p,r);else initial(p);
 if(swap)p.totals.roomRates.reverse();
};}
const explicitPayment=(r:Request)=>r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.selectedRoomRateCodes.some((s:any)=>s.pamIncrementIndex!==null);
const fullCorrection=(r:Request)=>explicitPayment(r)&&r.variables.selectedRoomRateCodes.every((s:any)=>selections(s.roomTypeCode).increments[s.pamIncrementIndex]?.amountBeforeTax===0);

test('linked cash substitution supports one explicit full-points correction and independent native mixed tuples',async()=>{
 const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture({swap:true})});
 assert.equal(requests.length,17);assert.equal(result.quotes.length,4);
 assert.deepEqual(result.quotes.filter(q=>q.payment!=='cash').map(q=>[q.payment,q.points,q.cash.totalMinor,q.rooms.map(r=>r.ratePlanCode)]),[['points',70000,0,['AWARD1','AWARD2']],['cash_points',39000,24000,['AWARD1','AWARD2']]]);
 const corrected=requests.filter(explicitPayment);assert.equal(corrected.length,2);assert.deepEqual(corrected.map(r=>r.variables.selectedRoomRateCodes.map((s:any)=>[s.roomTypeCode,s.ratePlanCode,s.pamIncrementIndex])),[[['K1','AWARD1',1],['K2','AWARD2',0]],[['K1','AWARD1',0],['K2','AWARD2',1]]]);
 assert.ok(result.coverage.every(c=>c.validationReason===undefined&&c.validationEvidence===undefined));assert.doesNotMatch(JSON.stringify(result),/expectedPoints|awardPoints|redemptionType|pamIncrementIndex/);
});
test('native direct award repricing is accepted only with a positive redemption amount in every room and reconciled sum',async()=>{
 const {result,requests}=await invoke({input:{...twoRoomInput,occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}],payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){const p=body.data.hotel.shopPaymentOptions;p.totals.roomRates[0].totalCostPoints=31000;p.totals.roomRates[1].totalCostPoints=32000;p.totals.totalCostPoints=63000;}}});
 assert.equal(requests.length,5);assert.equal(result.quotes[0]?.points,63000);
 for(const edit of [(p:any)=>{p.totals.roomRates[1].totalCostPoints=0;p.totals.totalCostPoints=30000;},(p:any)=>{p.totals.roomRates[1].ratePlan.redemptionType=null;},(p:any)=>{p.totals.totalCostPoints++;},(p:any)=>{p.totals.roomRates.forEach((r:any)=>r.totalCostPoints=Number.MAX_SAFE_INTEGER);p.totals.totalCostPoints=Number.MAX_SAFE_INTEGER;}]){
  const {result}=await invoke({input:{...twoRoomInput,occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')edit(body.data.hotel.shopPaymentOptions);}});assert.equal(result.quotes.length,0);assert.equal(result.coverage[0]!.validationReason,'points-total');
 }
});
test('mixed-only prepares directly from linked intermediate rows and never requests a full-points correction',async()=>{
 for(const payments of [['cash_points'],['cash','cash_points']] as HiltonNativePriceInput['payments'][]){const {result,requests}=await invoke({input:{...selectionInput,payments},mutate:selectionFixture()});assert.equal(requests.length,payments.includes('cash')?16:6);assert.ok(!requests.some(fullCorrection));assert.ok(!result.quotes.some(q=>q.payment==='points'));assert.equal(result.quotes.at(-1)?.payment,'cash_points');assert.ok(!result.coverage.some(c=>c.validationReason==='base-award-unverified'));}
});
test('missing or inconsistent explicit counterpart links never permit arbitrary rate-code adoption',async()=>{
 for(const edit of [(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate=null,(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate.ratePlanCode='OTHER',(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate.ratePlan.redemptionType=null,(p:any)=>p.totals.roomRates[1].ratePlan.ratePlanCode='OTHER',(p:any)=>p.totals.roomRates[1].roomType.roomTypeCode='OTHER',(p:any)=>p.totals.roomRates[1].roomType.roomOccupancy=0,(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate.ratePlanCode=member]){
  const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture({initial:edit})});assert.equal(requests.length,15);assert.ok(result.quotes.every(q=>q.payment==='cash'));assert.equal(result.coverage.find(c=>c.strategy==='points')!.validationEvidence?.kind,'room-selection');assert.equal(result.coverage.at(-1)!.status,'unverified');
 }
});
test('full-points requires the zero-cash maximum of the entire valid native array while mixed remains independent',async()=>{
 for(const edit of [(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate.pamIncrements[0].amountBeforeTax=1,(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate.pamIncrements.push({amountBeforeTax:0,totalCostPoints:41000}),(p:any)=>p.totals.roomRates[1].pamEligibleRoomRate.pamIncrements[0].totalCostPoints=39000]){
  const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture({initial:edit})});assert.equal(requests.length,16);assert.ok(!requests.some(fullCorrection));assert.ok(!result.quotes.some(q=>q.payment==='points'));assert.equal(result.quotes.at(-1)?.payment,'cash_points');
 }
 for(const malformed of [{amountBeforeTax:-1,totalCostPoints:1},{amountBeforeTax:0,totalCostPoints:-1},{amountBeforeTax:null,totalCostPoints:1},{amountBeforeTax:0,totalCostPoints:1.5},{amountBeforeTax:0,totalCostPoints:Number.MAX_SAFE_INTEGER+1},null]){
  const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture({initial(p){p.totals.roomRates[1].pamEligibleRoomRate.pamIncrements.push(malformed);}})});assert.equal(requests.length,15);assert.ok(result.quotes.every(q=>q.payment==='cash'));assert.equal(result.coverage.at(-1)!.status,'unverified');
 }
});
test('a final corrective failure never adopts replacement codes or mismatched chosen per-room points',async()=>{
 for(const edit of [(p:any)=>{p.totals.roomRates[0].ratePlanCode='OTHER';p.totals.roomRates[0].ratePlan.ratePlanCode='OTHER';},(p:any)=>{p.totals.roomRates[0].totalCostPoints--;p.totals.totalCostPoints--;},(p:any)=>{p.totals.roomRates[0].ratePlan.redemptionType=null;},(p:any)=>{p.totals.roomRates[0].totalCostPoints--;p.totals.roomRates[1].totalCostPoints++;}]){
  const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture({final:edit})});assert.equal(requests.length,17);assert.ok(result.quotes.every(q=>q.payment==='cash'));assert.ok(result.coverage.filter(c=>!c.strategy.startsWith('cash-')).every(c=>c.status==='unverified'));assert.ok(!result.coverage.some(c=>c.validationReason==='base-award-unverified'));
 }
 const {result}=await invoke({input:selectionInput,mutate:selectionFixture({final(p,r){if(fullCorrection(r))p.totals.roomRates[0].pamEligibleRoomRate=null;}})});assert.equal(result.quotes.at(-1)?.payment,'cash_points','mixed uses original intermediates, never the corrective response');
});
test('equivalent duplicate selections remain valid, while differing occupancy or chosen points fail ambiguous preparation',async()=>{
 const equivalent={...selectionInput,occupancy:[{adults:2,childAges:[]},{adults:2,childAges:[]}]};
 const good=await invoke({input:equivalent,mutate:selectionFixture({same:true,swap:true})});assert.equal(good.result.quotes.length,4);assert.equal(good.requests.length,17);
 const different=await invoke({input:selectionInput,mutate:selectionFixture({same:true,swap:true})});assert.equal(different.requests.length,15);assert.ok(different.result.quotes.every(q=>q.payment==='cash'));
 const split=await invoke({input:equivalent,mutate:selectionFixture({same:true,initial(p){p.totals.roomRates[1].pamEligibleRoomRate.pamIncrements[0].totalCostPoints=14000;}})});assert.equal(split.requests.length,16);assert.ok(split.result.quotes.some(q=>q.payment==='points'));assert.ok(!split.result.quotes.some(q=>q.payment==='cash_points'));
});
test('corrective cash components retain confidentiality guards including explicit guest cash on full awards',async()=>{
 for(const cash of [0,10]){
  const {result}=await invoke({input:selectionInput,mutate:selectionFixture({final(p,r){p.totals.roomRates[0].ratePlan.confidentialRates=true;if(fullCorrection(r)){p.totals.totalAmountAfterTax=cash;p.totals.totalAmountAfterTaxInMinorUnits=cash*100;}}})});
  assert.equal(result.quotes.some(q=>q.payment==='points'),cash===0);assert.ok(!result.quotes.some(q=>q.payment==='cash_points'));
 }
});
test('only corrective points contract errors demote with earlier requested quotes, clear stale evidence and stop remaining strategies',async()=>{
 for(const failure of contractFailures){const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture(),response(r){if(fullCorrection(r))return failure.response();}});assert.equal(requests.length,16);assert.ok(result.quotes.length===2&&result.quotes.every(q=>q.payment==='cash'));assert.deepEqual(result.coverage.find(c=>c.strategy==='points'),{strategy:'points',status:'unverified',reason:failure.reason});assert.deepEqual(result.coverage.at(-1),{strategy:'cash_points',status:'unverified'});assert.equal(result.status,'partial');}
 for(const payments of [['points'],['points','cash_points']] as HiltonNativePriceInput['payments'][]){const {result,requests}=await invoke({input:{...selectionInput,payments},mutate:selectionFixture(),response(r){if(fullCorrection(r))return contractFailures[6].response();}});assert.equal(requests.length,6);assert.equal(result.status,'query-unverified');assert.equal(result.phase,'payment-totals');assert.equal(result.reason,'graphql-errors');assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>!c.reason&&!c.validationEvidence));}
 const initial=await invoke({input:selectionInput,mutate:selectionFixture(),response(r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.specialRates.hhonors)return contractFailures[6].response();}});assert.equal(initial.requests.length,15);assert.equal(initial.result.status,'query-unverified');assert.equal(initial.result.quotes.length,0);
});
test('corrective denial, oversized, continuity and timeout preserve their existing terminal boundaries',async()=>{
 for(const [response,status] of [[()=>new Response('',{status:403}),'access-denied'],[()=>new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}}),'oversized']] as const){const {result,requests}=await invoke({input:selectionInput,mutate:selectionFixture(),response(r){if(fullCorrection(r))return response();}});assert.equal(requests.length,16);assert.equal(result.status,status);assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>!c.reason&&!c.validationReason&&!c.validationEvidence));}
 const changed=await invoke({input:selectionInput,mutate:selectionFixture(),after(s,i){if(i===16)s.cookie=cookie('222222222222');}});assert.equal(changed.result.status,'account-changed');assert.equal(changed.result.quotes.length,0);
 const timed=await invoke({input:{...selectionInput,timeoutMs:1000},mutate:selectionFixture(),response(r){if(fullCorrection(r))return new Promise<Response>((_,reject)=>r.init.signal!.addEventListener('abort',()=>reject(Error(privateValue)),{once:true}));}});assert.equal(timed.result.status,'timeout');assert.equal(timed.requests.length,16);assert.equal(timed.result.quotes.length,2);assert.equal(timed.result.coverage.find(c=>c.strategy==='points')!.validationEvidence?.kind,'room-selection');
});
test('nine-room all-payment correction stays inside 59 requests with complete-room quotes',async()=>{
 const {result,requests}=await invoke({input:{...selectionInput,occupancy:Array.from({length:9},()=>({adults:2,childAges:[]}))},mutate:selectionFixture({same:true})});
 assert.equal(requests.length,59);assert.equal(result.requestCount,59);assert.equal(result.quotes.length,4);assert.ok(result.quotes.every(q=>q.rooms.length===9));assert.equal(result.quotes.find(q=>q.payment==='points')?.points,270000);
});
test('corrective points reason remains strict nonempty partial metadata and cannot coexist with normalization evidence',async()=>{
 const {result}=await invoke({input:selectionInput,mutate:selectionFixture(),response(r){if(fullCorrection(r))return contractFailures[6].response();}});
 assert.equal(validHiltonNativePriceResult({...result,status:'timeout',phase:'payment-totals'},selectionInput),true);
 for(const mutate of [(r:any)=>r.quotes=[],(r:any)=>r.status='complete',(r:any)=>r.coverage[2].status='unavailable',(r:any)=>r.coverage[2].reason=privateValue,(r:any)=>r.coverage[2].validationReason='room-selection',(r:any)=>r.coverage[2].validationEvidence={kind:'room-selection',failingIndex:0,selected:[],returned:[]},(r:any)=>{delete r.coverage[2].reason;r.coverage[0].reason='graphql-errors';}]){const bad=copy(result);mutate(bad);assert.equal(validHiltonNativePriceResult(bad,selectionInput),false);}
});


test('native linkage exports only structural kinds and safe counterpart codes',async()=>{
 const kinds:[unknown,string][]=[[undefined,'missing'],[null,'null'],['','empty'],[privateValue,'string'],[false,'other'],[0,'other'],[{},'other']];
 for(const [value,kind] of kinds){
  const {result}=await invoke({input:twoRoomInput,mutate(body,r){if(r.url.searchParams.get('originalOpName')!=='getShopPaymentOptions')return;const row=body.data.hotel.shopPaymentOptions.totals.roomRates[1];row.ratePlanCode='CHANGED';row.ratePlan.redemptionType=value;row.pamEligibleRoomRate={ratePlanCode:'AWARD',ratePlan:{redemptionType:value},amount:privateValue,balance:member};}});
  const e=result.coverage[0]!.validationEvidence;if(e?.kind!=='room-selection')assert.fail();
  assert.deepEqual(e.returned[1]!.nativeLinkage,{currentRedemptionKind:kind,counterpartPresent:true,counterpartRatePlanCode:'AWARD',counterpartRedemptionKind:kind});
 }
 for(const counterpart of [undefined,null,[],false,member,{}, {ratePlanCode:member},{ratePlanCode:'person@example.test'}]){
  const {result}=await invoke({input:twoRoomInput,mutate(body,r){if(r.url.searchParams.get('originalOpName')!=='getShopPaymentOptions')return;const row=body.data.hotel.shopPaymentOptions.totals.roomRates[1];row.ratePlanCode='CHANGED';row.pamEligibleRoomRate=counterpart;}});
  const e=result.coverage[0]!.validationEvidence;if(e?.kind!=='room-selection')assert.fail();
  assert.deepEqual(e.returned[1]!.nativeLinkage,{currentRedemptionKind:'string',counterpartPresent:!!counterpart&&typeof counterpart==='object'&&!Array.isArray(counterpart),counterpartRatePlanCode:null,counterpartRedemptionKind:'missing'});
 }
});
test('native linkage validation is exact and accepts legacy evidence without the block',async()=>{
 const {result}=await invoke({input:twoRoomInput,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates[1].ratePlanCode='CHANGED';}});
 for(const value of [null,undefined,{},[],{currentRedemptionKind:['string'],counterpartPresent:true,counterpartRatePlanCode:'AWARD',counterpartRedemptionKind:'missing'},{currentRedemptionKind:'string',counterpartPresent:true,counterpartRatePlanCode:'AWARD',counterpartRedemptionKind:null},{currentRedemptionKind:'string',counterpartPresent:true,counterpartRatePlanCode:'AWARD',counterpartRedemptionKind:'missing',amount:42},{currentRedemptionKind:'secret',counterpartPresent:true,counterpartRatePlanCode:'AWARD',counterpartRedemptionKind:'missing'},{currentRedemptionKind:'string',counterpartPresent:1,counterpartRatePlanCode:'AWARD',counterpartRedemptionKind:'missing'},{currentRedemptionKind:'string',counterpartPresent:true,counterpartRatePlanCode:member,counterpartRedemptionKind:'missing'}]){
  const bad=copy(result),e=bad.coverage[0]!.validationEvidence;if(e?.kind!=='room-selection')assert.fail();(e.returned[1] as any).nativeLinkage=value;assert.equal(validHiltonNativePriceResult(bad,twoRoomInput),false);
 }
 const legacy=copy(result),e=legacy.coverage[0]!.validationEvidence;if(e?.kind!=='room-selection')assert.fail();for(const row of e.returned)delete row.nativeLinkage;assert.equal(validHiltonNativePriceResult(legacy,twoRoomInput),true);
});
