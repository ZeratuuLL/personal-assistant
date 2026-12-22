import test from 'node:test';
import assert from 'node:assert/strict';
import {endpoints,publicValueAllowed} from '../src/hotel/connector/security-registry.js';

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
