import test from 'node:test';
import assert from 'node:assert/strict';
import {endpoints,publicValueAllowed} from '../src/hotel/connector/security-registry.js';
import {primitiveFixture,salt} from './fixtures/hotel-primitives.js';

// Existing negative fixtures: hotel-native-prices.test.ts:140–143,229,382.
// Source code()/publicText() at 27d525f are intentionally different grammars.
test('R2 Hilton pricing identity exclusions preserve code and prose boundaries on exact paths',()=>{
 for(const endpoint of ['hilton.availability','hilton.rooms','hilton.payment'] as const){
  const codes=endpoints[endpoint].projection.publicPaths.filter(path=>/(?:^|\.)(?:roomTypeCode|ratePlanCode)$/.test(path));assert.ok(codes.length);
  for(const path of codes){const p=path.split('.').map(v=>v==='*'?0:v);assert.equal(publicValueAllowed(endpoint,p,'A1234567B'),true);assert.equal(publicValueAllowed(endpoint,p,'12345678'),false);assert.equal(publicValueAllowed(endpoint,p,'A12345678B'),false);for(const value of [876543219876,true,false,{},[], '', 'bad code','a'.repeat(33)])assert.equal(publicValueAllowed(endpoint,p,value),false);assert.equal(publicValueAllowed(endpoint,p,null),true);}
 }
 for(const [endpoint,path]of [
  ['hilton.availability','data.hotel.shopAvail.roomTypes.0.roomTypeName'],
  ['hilton.rooms','data.hotel.shopAvail.roomTypes.0.roomOnlyRates.0.hhonorsDiscountRate.ratePlan.ratePlanName'],
  ['hilton.payment','data.hotel.shopPaymentOptions.bookGuarantee.cxlPolicyDesc'],
  ['hilton.payment','data.hotel.shopPaymentOptions.totals.roomRates.0.ratePlan.serviceChargePeriods.0.charges.0.description'],
 ] as const){const p=path.split('.').map(v=>/^\d+$/.test(v)?Number(v):v);for(const [value,allowed]of [['Account 1234567',true],['Account 12345678',false],['A12345678B',true]] as const)assert.equal(publicValueAllowed(endpoint,p,value),allowed);for(const value of [876543219876,true,false,{},[]])assert.equal(publicValueAllowed(endpoint,p,value),false);assert.equal(publicValueAllowed(endpoint,p,null),true);}
 for(const [source,path,value]of [['hilton.payment',['data','hotel','shopPaymentOptions','totals','totalAmountAfterTax'],12345678],['hilton.payment',['data','hotel','ctyhocn'],'12345678'],['hilton.payment',['data','hotel','shopPaymentOptions','totals','roomRates',0,'cashRatePlan'],true],['ihg.offers',['hotels',0,'ratePlanDefinitions',0,'code'],'12345678'],['hilton.catalog',['data','geocode','address'],'12345678']] as const)assert.equal(publicValueAllowed(source,path,value),true);
});

test('R2 fixed pricing fetch excludes native private policy and rate codes including GraphQL aliases',async()=>{
 const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=MIABVHX',html:''});try{
  f.win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}");f.win.document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'42',webGuestTokenType:'user',userRealm:'guest'}));
  const document=await f.pin();
  for(const alias of [false,true])for(const value of ['Private account 876543219876','Public policy 1234567',876543219876]){
   f.win.fetch=async()=>new Response(JSON.stringify({data:{hotel:{shopPaymentOptions:{bookGuarantee:{[alias?'policy':'cxlPolicyDesc']:value},totals:{roomRates:[{[alias?'code':'ratePlanCode']:typeof value==='number'?value:'876543219876',roomTypeCode:876543219876,roomType:{roomTypeName:876543219876}}]}}}}}),{headers:{'content-type':'application/json'}});
   const query=(await import('../src/hotel/connector/graphql-registry.js')).readDocuments['hilton.payment'].replace('cxlPolicyDesc cxlPolicyCode',alias?'policy: cxlPolicyDesc cxlPolicyCode':'cxlPolicyDesc cxlPolicyCode').replace('cashRatePlan ratePlanCode roomTypeCode amountBeforeTax',alias?'cashRatePlan code: ratePlanCode roomTypeCode amountBeforeTax':'cashRatePlan ratePlanCode roomTypeCode amountBeforeTax');
   const r=await f.execute('fetch.read',{document,endpoint:'hilton.payment',input:{ctyhocn:'MIABVHX',arrivalDate:'2026-11-23',departureDate:'2026-11-26',language:'en'},query,salt});
   assert.equal(r.complete,false);assert.equal(r.limit,'bytes');assert.doesNotMatch(JSON.stringify(r),/876543219876/);assert.ok(r.structure.some((v:any)=>v.path.at(-1)==='ratePlanCode'&&v.kind===typeof value));
   const policy=r.public.find((v:any)=>v.path.at(-1)==='cxlPolicyDesc');assert.equal(policy?.value,typeof value==='string'&&value.startsWith('Public')?value:undefined);if(policy&&alias)assert.equal(policy.responsePath.at(-1),'policy');
  }
 }finally{f.close();}
});
