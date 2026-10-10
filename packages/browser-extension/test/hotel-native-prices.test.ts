import nativeTest, {type TestContext} from 'node:test';
const test=(name:string,fn:(t:TestContext)=>void|Promise<void>)=>nativeTest(name,{timeout:10000},fn);
const abortedResponse=(signal:AbortSignal)=>new Promise<Response>((_,reject)=>{const abort=()=>reject(Error('synthetic-abort'));signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();});
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {validHiltonNativePriceInput,validHiltonNativePriceResult} from '../src/hotel/providers/hilton/protocol.js';
import type {HiltonNativePriceInput,HiltonNativePriceResult} from '../src/hotel/providers/hilton/protocol.js';

const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/providers/hilton/search-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120',keepNames:false});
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
  if(options.timeout&&requests.length===4)return await abortedResponse(init.signal!);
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

test('service-charge inclusion is exported only from an explicit true rate-plan flag',async()=>{
 const run=(flag:unknown)=>invoke({input:{...input,payments:['points']},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){const p=body.data.hotel.shopPaymentOptions;p.totals.totalServiceCharges=117;if(flag!==undefined)p.totals.roomRates[0].ratePlan.serviceChargesAndTaxesIncluded=flag;}}});
 for(const flag of [undefined,null,false,'true',1]){const {result}=await run(flag);assert.equal(result.quotes[0]!.cash.serviceCharges,117);assert.equal(Object.hasOwn(result.quotes[0]!.cash,'serviceChargesIncluded'),false,`flag ${String(flag)} proves neither inclusion nor exclusion`);}
 const {result}=await run(true);assert.equal(result.quotes[0]!.cash.serviceChargesIncluded,'included');assert.equal(result.quotes[0]!.cash.mandatoryFees,'unverified');
 assert.equal(validHiltonNativePriceResult(result,{...input,payments:['points']}),true);
 const bad=copy(result) as any;bad.quotes[0].cash.serviceChargesIncluded='excluded';assert.equal(validHiltonNativePriceResult(bad,{...input,payments:['points']}),false);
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
 const children=await invoke({input:{...input,occupancy:[{adults:2,childAges:[4]}]}});assert.equal(children.result.status,'invalid-input');assert.equal(children.requests.length,0);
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

test('bounds reject invalid caller data and unsupported occupancy before I/O',async()=>{
 for(const bad of [{...input,extra:privateValue},{...input,occupancy:[]},{...input,timeoutMs:0},{...input,payments:['cash','cash']},{...input,checkOut:'2026-11-22'}]){const {result,requests}=await invoke({input:bad as HiltonNativePriceInput});assert.equal(result.status,'invalid-input');assert.equal(result.phase,'validation');assert.equal(requests.length,0);}
 for(const occupancy of [[{adults:4,childAges:[]}],Array.from({length:9},()=>({adults:1,childAges:[]}))]){const {result,requests}=await invoke({input:{...input,occupancy}});assert.equal(result.status,'invalid-input');assert.equal(requests.length,0);}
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
test('earlier normalization reasons and completed quotes survive an ordinary later timeout',async()=>{
 const {result,requests}=await invoke({input:{...input,timeoutMs:1000},mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'&&r.variables.selectedRoomRateCodes[0].ratePlanCode==='ADV')body.data.hotel.shopPaymentOptions.totals.roomRates=[];},response(r,i){if(i===7)return abortedResponse(r.init.signal!);}});
 assert.equal(result.status,'timeout');assert.equal(result.phase,'shop-availability');assert.equal(requests.length,7);assert.equal(result.quotes.length,1);assert.equal(result.coverage.find(c=>c.strategy==='cash-nonrefundable')!.validationReason,'room-count');
 const empty=await invoke({timeout:true,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates=[];}});
 assert.equal(empty.result.status,'timeout');assert.equal(empty.result.quotes.length,0);assert.equal(empty.result.coverage[0]!.validationReason,'room-count');
});
test('terminal and oversized results strip earlier normalization reasons along with quotes',async()=>{
 for(const response of [()=>new Response('',{status:403}),()=>new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}})]){
  const {result}=await invoke({mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates=[];},response(_r,i){if(i===4)return response();}});
  assert.ok(['access-denied','oversized'].includes(result.status));assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>c.reason===undefined&&c.validationReason===undefined));
 }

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

test('earlier evidence survives a later timeout and is stripped on fatal and response-size failures',async()=>{
 const mutate=(body:any,r:Request)=>{if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee={};};
 const timed=await invoke({timeout:true,mutate});assert.equal(timed.result.status,'timeout');assert.equal(timed.result.coverage[0]!.validationEvidence?.kind,'cancellation');
 for(const response of [()=>new Response('',{status:403}),()=>new Response('x'.repeat(2097153),{headers:{'content-type':'application/json'}})]){const {result}=await invoke({mutate,response(_r,i){if(i===4)return response();}});assert.equal(result.quotes.length,0);assert.ok(result.coverage.every(c=>c.validationEvidence===undefined));}

});

function roomTypes(offered:Record<string,{cash?:string[];award?:boolean}>){
 const typeOf=(code:string)=>({roomTypeCode:code,roomTypeName:code==='K1'?room.roomTypeName:'Synthetic room '+code,roomOccupancy:4});
 const rate=(code:string,plan_:string)=>({roomTypeCode:code,ratePlanCode:plan_,rateAmount:plan_==='FLEX'?200:180,guarantee:policy(plan_==='ADV'),ratePlan:plan(plan_)});
 return (body:any,r:Request)=>{
  const original=r.url.searchParams.get('originalOpName'),shop=body.data.hotel.shopAvail;
  if(original==='getShopAvail')shop.roomTypes=Object.keys(offered).map(typeOf);
  if(original==='getRoomRates'){const code=r.variables.selectedRoomTypeCode,o=offered[code]!;
   shop.roomTypes=[{...typeOf(code),roomOnlyRates:(o.cash??[]).map(p=>rate(code,p)),redemptionRoomRates:o.award?[{...rates().redemptionRoomRates[0],roomTypeCode:code,pamEligibleRoomRate:{roomTypeCode:code,ratePlan:{ratePlanCode:'PAM'}}}]:[]}];}
  if(original==='getShopPaymentOptions')for(const row of body.data.hotel.shopPaymentOptions.totals.roomRates)row.roomType=typeOf(row.roomTypeCode);
 };
}
const roomRateReads=(requests:Request[])=>requests.filter(r=>r.url.searchParams.get('originalOpName')==='getRoomRates').map(r=>r.variables.selectedRoomTypeCode);

test('one-room refundable cash falls back to a later fit room type when the first has none',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:roomTypes({K1:{cash:['ADV']},Q2:{cash:['FLEX']}})});
 assert.deepEqual(roomRateReads(requests),['K1','Q2','K1']);assert.equal(requests.length,7);
 assert.deepEqual(result.quotes.map(q=>[q.strategy,q.rooms[0]!.roomTypeCode,q.rooms[0]!.ratePlanCode,q.cancellation.refundable]),[['cash-refundable','Q2','FLEX',true],['cash-nonrefundable','K1','ADV',false]]);
 assert.equal(result.status,'complete');assert.deepEqual(result.coverage.map(c=>c.status),['quoted','quoted']);
});
test('a strategy is unavailable only after every fit room type was examined',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:roomTypes({K1:{cash:['ADV']},Q2:{cash:['ADV']}})});
 assert.deepEqual(roomRateReads(requests),['K1','Q2','K1']);assert.equal(result.coverage[0]!.status,'unavailable');assert.equal(result.coverage[1]!.status,'quoted');assert.equal(result.quotes.length,1);
});
test('at most three fit room types are tried; remaining types leave the strategy unverified',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:roomTypes({K1:{cash:['ADV']},Q2:{cash:['ADV']},Q3:{cash:['ADV']},Q4:{cash:['FLEX']}})});
 assert.deepEqual(roomRateReads(requests),['K1','Q2','Q3','K1']);assert.equal(result.coverage[0]!.status,'unverified');assert.equal(result.status,'partial');
 assert.deepEqual(result.quotes.map(q=>q.strategy),['cash-nonrefundable']);
});
test('one-room points fall back to a later fit room type with an award',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['points']},mutate:roomTypes({K1:{cash:['FLEX']},Q2:{award:true}})});
 assert.deepEqual(roomRateReads(requests),['K1','Q2']);assert.equal(requests.length,4);
 assert.equal(result.quotes.length,1);assert.equal(result.quotes[0]!.rooms[0]!.roomTypeCode,'Q2');assert.equal(result.quotes[0]!.points,30000);
});

// Cancellation fallback fixtures. Each listed rate has a room-rate refundability
// (true/false known, null unknown) and the refundability its final payment
// guarantee reports. A final non-refundable guarantee is past its deadline.
type Offered={code:string;amount:number;listed:boolean|null;final:boolean};
function cancellationRates(offered:Record<string,Offered[]>,edit?:(totals:any,codes:string[])=>void){
 const typeOf=(code:string)=>({roomTypeCode:code,roomTypeName:code==='K1'?room.roomTypeName:'Synthetic room '+code,roomOccupancy:4});
 const find=(code:string)=>Object.values(offered).flat().find(rate=>rate.code===code)!;
 return (body:any,r:Request)=>{
  const original=r.url.searchParams.get('originalOpName'),shop=body.data.hotel.shopAvail;
  if(original==='getShopAvail')shop.roomTypes=Object.keys(offered).map(typeOf);
  if(original==='getRoomRates'){const type=r.variables.selectedRoomTypeCode;
   shop.roomTypes=[{...typeOf(type),roomOnlyRates:offered[type]!.map(rate=>({roomTypeCode:type,ratePlanCode:rate.code,rateAmount:rate.amount,guarantee:rate.listed===null?{cxlPolicyCode:'SYNTHETIC'}:policy(!rate.listed),ratePlan:plan(rate.code)})),redemptionRoomRates:[]}];}
  if(original==='getShopPaymentOptions'){
   const options=body.data.hotel.shopPaymentOptions,totals=options.totals,codes=r.variables.selectedRoomRateCodes.map((s:any)=>s.ratePlanCode);
   for(const row of totals.roomRates)row.roomType=typeOf(row.roomTypeCode);
   const total=codes.length*300;Object.assign(totals,{totalAmountAfterTax:total,totalAmountAfterTaxInMinorUnits:total*100,totalTaxes:30,totalCostPoints:0});
   options.bookGuarantee=find(codes[0]!).final?policy(false):{...policy(true),isAfterCxlDeadline:true};
   edit?.(totals,codes);
  }
 };
}
const paymentPlans=(requests:Request[])=>requests.filter(r=>r.url.searchParams.get('originalOpName')==='getShopPaymentOptions').map(r=>r.variables.selectedRoomRateCodes.map((s:any)=>s.ratePlanCode).join('+'));

test('an unknown candidate contradicted by its final guarantee is replaced by the next candidate in the same room',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:cancellationRates({K1:[{code:'ADV',amount:150,listed:false,final:false},{code:'U1',amount:160,listed:null,final:false},{code:'U2',amount:170,listed:null,final:true}]})});
 assert.deepEqual(roomRateReads(requests),['K1','K1'],'cached room rates are not read again');assert.deepEqual(paymentPlans(requests),['U1','U2','ADV']);assert.equal(requests.length,7);
 assert.deepEqual(result.quotes.map(q=>[q.strategy,q.rooms[0]!.ratePlanCode,q.cancellation.refundable]),[['cash-refundable','U2',true],['cash-nonrefundable','ADV',false]]);
 assert.equal(result.coverage[0]!.status,'quoted');assert.equal(result.coverage[0]!.validationReason,undefined);
});
test('after the same room has no untried candidate the next fit room type is read',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:cancellationRates({K1:[{code:'U1',amount:160,listed:null,final:false}],Q2:[{code:'FLEX',amount:200,listed:true,final:true}]})});
 assert.deepEqual(roomRateReads(requests),['K1','Q2','K1']);assert.deepEqual(paymentPlans(requests),['U1','FLEX','U1']);
 assert.deepEqual(result.quotes.map(q=>[q.strategy,q.rooms[0]!.roomTypeCode,q.rooms[0]!.ratePlanCode]),[['cash-refundable','Q2','FLEX'],['cash-nonrefundable','K1','U1']]);
});
test('at most three payment attempts per cash strategy; a still-contradicted strategy stays unverified',async()=>{
 const rates=['U1','U2','U3','U4'].map((code,i)=>({code,amount:160+i,listed:null,final:false}));
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:cancellationRates({K1:rates})});
 assert.deepEqual(paymentPlans(requests),['U1','U2','U3','U1']);
 assert.equal(result.coverage[0]!.status,'unverified');assert.equal(result.coverage[0]!.validationReason,'cancellation');assert.deepEqual(result.quotes.map(q=>q.strategy),['cash-nonrefundable']);
});
test('a known candidate or a non-cancellation rejection is never retried',async()=>{
 const known=await invoke({input:{...input,payments:['cash']},mutate:cancellationRates({K1:[{code:'FLEX',amount:150,listed:true,final:false},{code:'U1',amount:160,listed:null,final:true}]})});
 // FLEX is the refundable attempt; the single U1 read belongs to the nonrefundable strategy.
 assert.deepEqual(paymentPlans(known.requests),['FLEX','U1']);assert.equal(known.result.coverage[0]!.validationReason,'cancellation');assert.equal(known.result.coverage[0]!.status,'unverified');
 const other=await invoke({input:{...input,payments:['cash']},mutate:cancellationRates({K1:[{code:'U1',amount:150,listed:null,final:true},{code:'U2',amount:160,listed:null,final:true}]},(totals,codes)=>{if(codes[0]==='U1')totals.currencyCode='EUR';})});
 assert.deepEqual(paymentPlans(other.requests),['U1','U1']);assert.equal(other.result.coverage[0]!.validationReason,'currency');assert.equal(other.result.coverage[0]!.status,'unverified');
});
test('a hard failure on a fallback payment read stays terminal and discards prices',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['cash']},mutate:cancellationRates({K1:[{code:'U1',amount:160,listed:null,final:false},{code:'U2',amount:170,listed:null,final:true}]}),response(_r,i){if(i===4)return new Response('',{status:403});}});
 assert.equal(requests.length,4);assert.equal(result.status,'access-denied');assert.equal(result.quotes.length,0);
});

test('single-room selection evidence rejects mismatched tuples and redacts malformed codes',async()=>{
 const requested={...input,payments:['points'] as HiltonNativePriceInput['payments']};
 for(const code of ['CHANGED',member,'person@example.test',null]){
  const {result}=await invoke({input:requested,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.roomRates[0].ratePlanCode=code;}});
  const evidence=result.coverage[0]!.validationEvidence;
  assert.equal(result.quotes.length,0);assert.equal(evidence?.kind,'room-selection');if(evidence?.kind!=='room-selection')assert.fail();
  assert.equal(evidence.failingIndex,0);assert.equal(evidence.selected.length,1);assert.equal(evidence.returned.length,1);assert.equal(evidence.returned[0]!.ratePlanCode,code==='CHANGED'?'CHANGED':null);
  for(const mutate of [(e:any)=>e.failingIndex=1,(e:any)=>e.selected=[],(e:any)=>e.returned.push(e.returned[0]),(e:any)=>e.selected[0].ratePlanCode=member,(e:any)=>e.private=privateValue]){
   const bad=copy(result);mutate(bad.coverage[0]!.validationEvidence);assert.equal(validHiltonNativePriceResult(bad,requested),false);
  }
 }
});
test('single-room cancellation evidence preserves unknown flags and rejects contradictory scope',async()=>{
 const requested={...input,payments:['cash'] as HiltonNativePriceInput['payments']};
 for(const [nonRefundable,isAfterCxlDeadline,aggregate] of [[true,false,false],[false,true,false],[false,false,true],[undefined,false,null],[privateValue,{},null]] as const){
  const {result}=await invoke({input:requested,mutate(body,r){if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.bookGuarantee={nonRefundable,isAfterCxlDeadline};}});
  for(const row of result.coverage){const desired=row.strategy==='cash-refundable';if(aggregate===desired){assert.equal(row.status,'quoted');continue;}
   assert.equal(row.validationReason,'cancellation');assert.deepEqual(row.validationEvidence,{kind:'cancellation',desiredRefundable:desired,aggregateRefundable:aggregate,selectedRefundable:[desired],nonRefundable:typeof nonRefundable==='boolean'?nonRefundable:null,isAfterCxlDeadline:typeof isAfterCxlDeadline==='boolean'?isAfterCxlDeadline:null});
   for(const mutate of [(e:any)=>e.selectedRefundable=[],(e:any)=>e.selectedRefundable=[true,true],(e:any)=>e.aggregateRefundable=desired,(e:any)=>e.nonRefundable='false',(e:any)=>e.extra=privateValue]){const bad=copy(result);mutate(bad.coverage.find(c=>c.strategy===row.strategy)!.validationEvidence);assert.equal(validHiltonNativePriceResult(bad,requested),false);}
  }
 }
});
// A valid same-room native counterpart can require one full-points correction.
function singleRoomCounterpart(edit?:(p:any,corrective:boolean)=>void):NonNullable<Options['mutate']>{return(body,r)=>{
 if(r.url.searchParams.get('originalOpName')!=='getShopPaymentOptions'||!r.variables.specialRates.hhonors)return;
 const p=body.data.hotel.shopPaymentOptions,selected=r.variables.selectedRoomRateCodes[0],corrective=selected.pamIncrementIndex!==null,row=p.totals.roomRates[0];
 if(!corrective){row.ratePlanCode='PAM';row.ratePlan={...plan('PAM'),redemptionType:null};row.cashRatePlan=true;row.totalCostPoints=0;row.pamEligibleRoomRate={ratePlanCode:'AWARD',ratePlan:{redemptionType:'standard'},cashRatePlan:false,pamIncrements:[{amountBeforeTax:0,totalCostPoints:30000},{amountBeforeTax:100,totalCostPoints:15000}]};p.totals.totalCostPoints=0;p.totals.totalAmountAfterTax=300;p.totals.totalAmountAfterTaxInMinorUnits=30000;p.totals.totalTaxes=0;}
 edit?.(p,corrective);
};}
test('one-room linked cash substitution permits one explicit full-points correction',async()=>{
 const {result,requests}=await invoke({input:{...input,payments:['points']},mutate:singleRoomCounterpart()});
 assert.equal(result.quotes.length,1);assert.equal(result.quotes[0]!.points,30000);assert.equal(result.quotes[0]!.cash.totalMinor,0);
 const payments=requests.filter(r=>r.url.searchParams.get('originalOpName')==='getShopPaymentOptions');assert.equal(payments.length,2);assert.equal(payments[1]!.variables.selectedRoomRateCodes[0].pamIncrementIndex,0);
});
test('one-room correction refuses unlinked codes, nonzero confidential-award cash and changed selected points',async()=>{
 for(const edit of [(p:any,c:boolean)=>{if(!c)p.totals.roomRates[0].pamEligibleRoomRate.ratePlanCode='OTHER';},(p:any,c:boolean)=>{if(c){p.totals.roomRates[0].ratePlan.confidentialRates=true;p.totals.totalAmountAfterTax=1;p.totals.totalAmountAfterTaxInMinorUnits=100;}},(p:any,c:boolean)=>{if(c){p.totals.totalCostPoints=29000;p.totals.roomRates[0].totalCostPoints=29000;}}]){
  const {result,requests}=await invoke({input:{...input,payments:['points']},mutate:singleRoomCounterpart(edit)});
  assert.equal(result.quotes.length,0,edit.toString());assert.ok(requests.filter(r=>r.url.searchParams.get('originalOpName')==='getShopPaymentOptions').length<=2);
 }
});


test('mixed cash-only rows retain provenance, overflow and rejection priority without a payment retry',async()=>{
 for(const [count,returned,totalPoints,badMetadata,reason,evidence] of [[1,'C0',0,false,'payment-amounts',false],[1,'C0',9,false,'points-total',false],[1,'OTHER',9,false,'room-selection',true],[128,'C127',0,false,'payment-amounts',false],[128,'C127',9,true,'room-metadata',false],[129,'C128',9,true,'room-selection',false]] as const){
  const {result,requests}=await invoke({input:{...input,payments:['cash_points']},mutate(body,r){
   if(r.url.searchParams.get('originalOpName')==='getRoomRates')body.data.hotel.shopAvail.roomTypes[0].roomOnlyRates=Array.from({length:count},(_,i)=>({roomTypeCode:'K1',ratePlanCode:'C'+i,ratePlan:plan('C'+i)}));
   if(r.url.searchParams.get('originalOpName')==='getShopPaymentOptions'){
    const t=body.data.hotel.shopPaymentOptions.totals,row=t.roomRates[0];Object.assign(row,{ratePlanCode:returned,ratePlan:plan(returned),amountBeforeTax:100,totalCostPoints:0,pamEligibleRoomRate:null});
    if(badMetadata)row.roomType.roomTypeCode='WRONG';Object.assign(t,{totalAmountAfterTax:100,totalAmountAfterTaxInMinorUnits:10000,totalCostPoints:totalPoints});
   }
  }});
  assert.equal(requests.length,3);assert.deepEqual(result.quotes,[]);assert.equal(result.coverage[0]!.validationReason,reason);assert.equal(!!result.coverage[0]!.validationEvidence,evidence);
 }
});

// Availability-envelope gates: each structural defect has its own finite reason, checked in a fixed order.
const cashInput:HiltonNativePriceInput={...input,payments:['cash']};
const original=(r:Request)=>r.url.searchParams.get('originalOpName');
const shopGates:[string,string,(shop:any,body:any)=>void][]=[
 ['shop-avail-missing','absent',(_s,b)=>{delete b.data.hotel.shopAvail;}],
 ['shop-avail-missing','null',(_s,b)=>{b.data.hotel.shopAvail=null;}],
 ['shop-avail-type','array',(_s,b)=>{b.data.hotel.shopAvail=[];}],
 ['shop-avail-type','string',(_s,b)=>{b.data.hotel.shopAvail=privateValue;}],
 ['currency-mismatch','other currency',s=>{s.currencyCode='EUR';}],
 ['currency-mismatch','non-string',s=>{s.currencyCode=840;}],
 ['currency-mismatch','private text',s=>{s.currencyCode=privateValue;}],
 ['room-types-missing','absent',s=>{delete s.roomTypes;}],
 ['room-types-missing','null',s=>{s.roomTypes=null;}],
 ['room-types-type','object',s=>{s.roomTypes={};}],
 ['room-types-type','string',s=>{s.roomTypes=privateValue;}],
];
test('availability response gates report distinct finite reasons without response values',async()=>{
 for(const [reason,label,mutate] of shopGates){
  const {result,requests}=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail')mutate(body.data.hotel.shopAvail,body);}});
  assert.equal(result.status,'query-unverified',label);assert.equal(result.phase,'shop-availability',label);assert.equal(result.reason,reason,label);assert.equal(requests.length,1,label);
  assert.deepEqual(result.quotes,[],label);assert.ok(result.coverage.every(c=>c.status==='unverified'&&c.reason===undefined),label);
 }
});
test('availability gates keep their order when several defects coexist',async()=>{
 for(const [expected,mutate] of [
  ['shop-avail-missing',(b:any)=>{b.data.hotel.shopAvail=undefined;}],
  ['currency-missing',(b:any)=>{b.data.hotel.shopAvail={roomTypes:'x'};}],
  ['currency-mismatch',(b:any)=>{b.data.hotel.shopAvail={currencyCode:'EUR',roomTypes:'x'};}],
  ['room-types-missing',(b:any)=>{b.data.hotel.shopAvail={currencyCode:'USD'};}],
 ] as const){
  const {result}=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail')mutate(body);}});
  assert.equal(result.reason,expected);
 }
});
test('an exact empty availability list is unavailable even when its unused currency is omitted',async()=>{
 const empty=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail')body.data.hotel.shopAvail.roomTypes=[];}});
 assert.equal(empty.result.status,'unavailable');assert.equal(empty.result.phase,'completed');assert.equal(empty.result.reason,undefined);assert.ok(empty.result.coverage.every(c=>c.status==='unavailable'));
 for(const currencyCode of [null,undefined]){
  const {result,requests}=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail'){body.data.hotel.shopAvail.roomTypes=[];if(currencyCode===undefined)delete body.data.hotel.shopAvail.currencyCode;else body.data.hotel.shopAvail.currencyCode=currencyCode;}}});
  assert.equal(result.status,'unavailable');assert.equal(result.phase,'completed');assert.equal(result.reason,undefined);assert.ok(result.coverage.every(c=>c.status==='unavailable'));assert.equal(requests.length,2);
 }
 const mismatch=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail'){body.data.hotel.shopAvail.currencyCode='EUR';body.data.hotel.shopAvail.roomTypes=[];}}});
 assert.equal(mismatch.result.status,'query-unverified');assert.equal(mismatch.result.phase,'shop-availability');assert.equal(mismatch.result.reason,'currency-mismatch');assert.equal(mismatch.requests.length,1);
});
test('availability may defer an omitted currency only until a later correlated currency proof',async()=>{
 const quoted=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail')delete body.data.hotel.shopAvail.currencyCode;}});
 assert.equal(quoted.result.status,'complete');assert.equal(quoted.result.phase,'completed');assert.equal(quoted.result.quotes.length,2);
 assert.ok(quoted.result.quotes.every(quote=>quote.cash.currency==='USD'));
 const unusable=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail'){delete body.data.hotel.shopAvail.currencyCode;body.data.hotel.shopAvail.roomTypes=[{...room,roomOccupancy:0}];}}});
 assert.equal(unusable.result.status,'query-unverified');assert.equal(unusable.result.phase,'shop-availability');assert.equal(unusable.result.reason,'currency-missing');assert.equal(unusable.requests.length,1);
 for(const roomTypes of [undefined,null,{},privateValue]){
  const malformed=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail'){delete body.data.hotel.shopAvail.currencyCode;if(roomTypes===undefined)delete body.data.hotel.shopAvail.roomTypes;else body.data.hotel.shopAvail.roomTypes=roomTypes;}}});
  assert.equal(malformed.result.status,'query-unverified');assert.equal(malformed.result.reason,'currency-missing');assert.equal(malformed.requests.length,1);
 }
 const mismatched=await invoke({input:cashInput,mutate(body,r){if(original(r)==='getShopAvail')delete body.data.hotel.shopAvail.currencyCode;if(original(r)==='getShopPaymentOptions')body.data.hotel.shopPaymentOptions.totals.currencyCode='EUR';}});
 assert.equal(mismatched.result.status,'partial');assert.equal(mismatched.result.quotes.length,0);assert.ok(mismatched.result.coverage.every(entry=>entry.status==='unverified'&&entry.validationReason==='currency'));
});
test('room-rate response gates report distinct finite reasons for cash and points',async()=>{
 const gates:[string,string,(body:any)=>void][]=[
  ['shop-avail-missing','absent',b=>{delete b.data.hotel.shopAvail;}],
  ['shop-avail-type','array',b=>{b.data.hotel.shopAvail=[];}],
  ['currency-missing','null',b=>{b.data.hotel.shopAvail.currencyCode=null;}],
  ['currency-mismatch','other',b=>{b.data.hotel.shopAvail.currencyCode='EUR';}],
  ['room-types-missing','absent',b=>{delete b.data.hotel.shopAvail.roomTypes;}],
  ['room-types-type','object',b=>{b.data.hotel.shopAvail.roomTypes={};}],
  ['room-types-count','empty',b=>{b.data.hotel.shopAvail.roomTypes=[];}],
  ['room-types-count','two',b=>{b.data.hotel.shopAvail.roomTypes.push(copy(b.data.hotel.shopAvail.roomTypes[0]));}],
  ['room-type-mismatch','other code',b=>{b.data.hotel.shopAvail.roomTypes[0].roomTypeCode='Q2';}],
  ['room-type-mismatch','not an object',b=>{b.data.hotel.shopAvail.roomTypes=[privateValue];}],
 ];
 for(const payments of [['cash'],['points']] as HiltonNativePriceInput['payments'][])for(const [reason,label,mutate] of gates){
  const {result}=await invoke({input:{...input,payments},mutate(body,r){if(original(r)==='getRoomRates')mutate(body);}});
  assert.equal(result.status,'query-unverified',label);assert.equal(result.phase,'room-rates',label);assert.equal(result.reason,reason,label);assert.deepEqual(result.quotes,[],label);
 }
 for(const [payments,field] of [[['cash'],'roomOnlyRates'],[['points'],'redemptionRoomRates']] as const)for(const value of [undefined,null,{},privateValue]){
  const {result}=await invoke({input:{...input,payments:[...payments]},mutate(body,r){if(original(r)==='getRoomRates')body.data.hotel.shopAvail.roomTypes[0][field]=value;}});
  assert.equal(result.status,'query-unverified');assert.equal(result.phase,'room-rates');assert.equal(result.reason,'room-rates-type');
 }
});
test('only the allowlisted structural reasons validate, and only in the phase that reads them',()=>{
 const fatal=(phase:string,reason?:string):any=>({status:'query-unverified',phase,...reason===undefined?{}:{reason},requestCount:1,cacheOrigin:'existing',quotes:[],coverage:[]});
 const shop=['shop-avail-missing','shop-avail-type','currency-missing','currency-mismatch','room-types-missing','room-types-type'],room=['room-types-count','room-type-mismatch','room-rates-type'];
 for(const reason of shop){assert.equal(validHiltonNativePriceResult(fatal('shop-availability',reason)),true,reason);assert.equal(validHiltonNativePriceResult(fatal('room-rates',reason)),true,reason);for(const phase of ['payment-totals','mixed-totals','session','configuration','validation','completed'])assert.equal(validHiltonNativePriceResult(fatal(phase,reason)),false,reason+phase);}
 for(const reason of room){assert.equal(validHiltonNativePriceResult(fatal('room-rates',reason)),true,reason);for(const phase of ['shop-availability','payment-totals','mixed-totals'])assert.equal(validHiltonNativePriceResult(fatal(phase,reason)),false,reason+phase);}
 for(const reason of [privateValue,'room-types','Shop-Avail-Missing','',null,7])assert.equal(validHiltonNativePriceResult(fatal('shop-availability',reason as any)),false);
 assert.equal(validHiltonNativePriceResult({...fatal('shop-availability','currency-missing'),status:'site-changed'}),false);
 assert.equal(validHiltonNativePriceResult({...fatal('shop-availability','currency-missing'),quotes:[{}]}),false);
});
test('structural reasons never validate as payment coverage metadata',async()=>{
 const {result}=await invoke({response(r){if(isMixed(r))return contractFailures[6].response();}});
 assert.equal(validHiltonNativePriceResult(result,input),true);
 for(const reason of ['shop-avail-missing','shop-avail-type','currency-missing','currency-mismatch','room-types-missing','room-types-type','room-types-count','room-type-mismatch','room-rates-type']){
  const bad=copy(result);bad.coverage.at(-1)!.reason=reason as any;assert.equal(validHiltonNativePriceResult(bad,input),false,reason);
 }
});
