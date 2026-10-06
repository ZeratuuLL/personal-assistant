import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectNativeOffers} from './ihg-page-fixture.js';
import type {HotelQuery} from '../src/types.js';
const query:HotelQuery={source:'ihg',profile:'example',destination:'Seattle',checkIn:'2026-10-15',checkOut:'2026-10-17',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
function offer(code:string,plan:string,price:number){return {ratePlanCode:plan,availableStatus:'AVAILABLE',productUses:[{inventoryTypeCode:code,isMainProduct:true,quantity:1,period:{start:query.checkIn,end:query.checkOut},guestCounts:[{guestType:'ADULT',count:2}],rates:{pricingFrequency:'PER_NIGHT',pricingMethod:'PER_PRODUCT'}}],totalRate:{average:{baseAmount:String(price),basePlusExcludedFeesAmount:String(price+20),amountAfterTax:String(price+40)},amountAfterTax:String((price+40)*2),feeTaxSubTotals:[{otaCodeType:'FEE',isIncludedInRate:false,amount:'40'},{otaCodeType:'TAX',isIncludedInRate:false,amount:'40'}]},policies:{isRefundable:false}};}
function fixture(){return {startDate:query.checkIn,endDate:query.checkOut,hotels:[{hotelMnemonic:'TEST1',propertyCurrency:'USD',productDefinitions:[{inventoryTypeCode:'KING',inventoryTypeName:'1 King Essential',productCode:'SR',isAvailable:true,isDisplayable:true},{inventoryTypeCode:'QUEEN',inventoryTypeName:'2 Queen Premium',productCode:'SR',isAvailable:true,isDisplayable:true}],ratePlanDefinitions:[{code:'CASH',name:'Advance Saver',isLoyaltyIdRequired:true},{code:'REWARD',name:'Reward Nights',isRewardNight:true}],rateDetails:{offers:[offer('KING','CASH',120),offer('KING','CASH',100),offer('QUEEN','CASH',130),offer('KING','REWARD',0)]}}]};}

test('returns distinct room types with cheapest cash prices and explicit period/taxes',async()=>{
 const rooms=await projectNativeOffers(fixture(),'TEST1',query);
 assert.equal(rooms.length,2);
 assert.equal(rooms[0]!.rooms[0]!.name,'1 King Essential');
 assert.equal(rooms[0]!.cash!.total,280);
 assert.equal(rooms[0]!.cash!.taxesIncluded,'included');assert.equal(rooms[0]!.cash!.feesIncluded,'included');
 assert.equal(rooms[0]!.cancellation.refundable,false);
});
test('rejects a different hotel, dates, occupancy, or inconsistent price period',async()=>{
 await assert.rejects(()=>projectNativeOffers(fixture(),'OTHER',query));
 await assert.rejects(()=>projectNativeOffers(fixture(),'TEST1',{...query,checkOut:'2026-10-18'}));
 await assert.rejects(()=>projectNativeOffers(fixture(),'TEST1',{...query,occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']}));
 const bad=fixture();bad.hotels[0]!.rateDetails.offers[0]!.totalRate.amountAfterTax='1';
 await assert.rejects(()=>projectNativeOffers(bad,'TEST1',query));
});
test('reward and confidential amounts cannot masquerade as cash room prices',async()=>{
 const value=fixture();

 Object.assign(value.hotels[0]!.ratePlanDefinitions[0]!,{areAmountsConfidential:true});
 await assert.rejects(()=>projectNativeOffers(value,'TEST1',query),/unavailable/);
});

test('absent fee-derived field is supported when tax/fee subtotals establish the fee amount',async()=>{
 const value=fixture();
 for(const offer of value.hotels[0]!.rateDetails.offers){
   const total:any=offer.totalRate;
   delete total.average.basePlusExcludedFeesAmount;
   total.feeTaxSubTotals=[{otaCodeType:'TAX',isIncludedInRate:false,amount:'80'}];
 }
 assert.equal((await projectNativeOffers(value,'TEST1',query))[0]!.cash!.total,280);
 delete (value.hotels[0]!.rateDetails.offers[0]!.totalRate as any).feeTaxSubTotals;
 await assert.rejects(()=>projectNativeOffers(value,'TEST1',query));
});

test('keeps refundable, non-refundable and points alternatives without breakfast packages',async()=>{
 const value:any=fixture(), hotel=value.hotels[0];
 hotel.ratePlanDefinitions.push({code:'FLEX',name:'Best Flexible'}, {code:'BREAKFAST',name:'Breakfast Included'}, {code:'PACKAGE',name:'Special',isPackage:true});
 const flexible=offer('KING','FLEX',150);flexible.policies.isRefundable=true;
 const reward:any=offer('KING','REWARD',0);
 reward.rewardNights={pointsOnly:{totalPoints:35000,averageDailyPoints:17500,daily:[{stayDate:query.checkIn,points:15000},{stayDate:'2026-10-16',points:20000}]}};
 hotel.rateDetails.offers.push(flexible,reward,offer('KING','BREAKFAST',1),offer('KING','PACKAGE',1));
 const offers=await projectNativeOffers(value,'TEST1',query);
 assert.equal(offers.find(o=>o.rooms[0]!.code==='KING'&&o.cancellation.refundable===false)!.cash!.total,280);
 assert.equal(offers.find(o=>o.rooms[0]!.code==='KING'&&o.cancellation.refundable===true)!.cash!.total,380);
 assert.equal(offers.find(o=>o.payment==='points')!.points!.amount,35000);
 assert.equal(offers.find(o=>o.payment==='points')!.cash!.mandatoryCharges,'unverified');
 reward.rewardNights.pointsOnly.daily[0].points=1;
 assert.equal((await projectNativeOffers(value,'TEST1',query)).some(o=>o.payment==='points'),false);
});

test('fee breakdown is already in the stay total and preserves calculation rules',async()=>{
 const value:any=fixture(), hotel=value.hotels[0];
 hotel.rateDetails.feeTaxDefinitions=[{id:3,name:'Resort Fee',formattedDescription:'Resort fee 20 USD per night',chargeFrequency:'PER_NIGHT',chargeUnit:'PER_PRODUCT',computationType:'FLAT',currency:'USD',values:[{value:'20'}],otaCodeType:'FEE',isPaidAtHotel:true}];
 for(const offer of hotel.rateDetails.offers)offer.totalRate.feeTaxSubTotals=[{otaCodeType:'FEE',isIncludedInRate:false,amount:'40',feeTaxGroups:[{amount:'40',feeTaxDefIds:[3]}]},{otaCodeType:'TAX',isIncludedInRate:false,amount:'40'}];
 const quote=(await projectNativeOffers(value,'TEST1',query))[0]!.cash!;
 assert.equal(quote.total,280);
 assert.equal(quote.charges[0]!.stayAmount,40);
 assert.equal(quote.charges[0]!.includedInStayTotal,true);
 assert.equal(quote.charges[0]!.includedInBase,false);
 assert.equal(quote.charges[0]!.rules[0]!.frequency,'PER_NIGHT');
 assert.equal(quote.charges[0]!.rules[0]!.paidAtHotel,true);
 hotel.rateDetails.offers[0].totalRate.feeTaxSubTotals[0].feeTaxGroups[0].amount='400';
 await assert.rejects(()=>projectNativeOffers(value,'TEST1',query));
});
