import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseRooms} from '../src/rooms.js';
import {resolveDestination,roomURL} from '../src/ihg-native-data.js';
import type {HotelQuery} from '../src/types.js';
const query:HotelQuery={source:'ihg',profile:'example',destination:'Seattle',checkIn:'2026-10-15',checkOut:'2026-10-17',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
function offer(code:string,plan:string,price:number){return {ratePlanCode:plan,availableStatus:'AVAILABLE',productUses:[{inventoryTypeCode:code,isMainProduct:true,quantity:1,period:{start:query.checkIn,end:query.checkOut},guestCounts:[{guestType:'ADULT',count:2}],rates:{pricingFrequency:'PER_NIGHT',pricingMethod:'PER_PRODUCT'}}],totalRate:{average:{baseAmount:String(price),basePlusExcludedFeesAmount:String(price+20),amountAfterTax:String(price+40)},amountAfterTax:String((price+40)*2)},policies:{isRefundable:false}};}
function fixture(){return {startDate:query.checkIn,endDate:query.checkOut,hotels:[{hotelMnemonic:'TEST1',propertyCurrency:'USD',productDefinitions:[{inventoryTypeCode:'KING',inventoryTypeName:'1 King Essential',productCode:'SR',isAvailable:true,isDisplayable:true},{inventoryTypeCode:'QUEEN',inventoryTypeName:'2 Queen Premium',productCode:'SR',isAvailable:true,isDisplayable:true}],ratePlanDefinitions:[{code:'CASH',name:'Advance Saver',isLoyaltyIdRequired:true},{code:'REWARD',name:'Reward Nights',isRewardNight:true}],rateDetails:{offers:[offer('KING','CASH',120),offer('KING','CASH',100),offer('QUEEN','CASH',130),offer('KING','REWARD',0)]}}]};}

test('returns distinct room types with cheapest cash prices and explicit period/taxes',()=>{
 const rooms=parseRooms(fixture(),'TEST1',query);
 assert.equal(rooms.length,2);
 assert.equal(rooms[0]!.name,'1 King Essential');
 assert.equal(rooms[0]!.cashNonRefundable!.averageNightlyBase,100);
 assert.equal(rooms[0]!.cashNonRefundable!.averageNightlyWithFees,120);
 assert.equal(rooms[0]!.cashNonRefundable!.stayTotalWithTaxes,280);
 assert.equal(rooms[0]!.cashNonRefundable!.memberRate,true);
 assert.equal(rooms[0]!.cashNonRefundable!.refundable,false);
});
test('rejects a different hotel, dates, occupancy, or inconsistent price period',()=>{
 assert.throws(()=>parseRooms(fixture(),'OTHER',query));
 assert.throws(()=>parseRooms(fixture(),'TEST1',{...query,checkOut:'2026-10-18'}));
 assert.throws(()=>parseRooms(fixture(),'TEST1',{...query,occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']}));
 const bad=fixture();bad.hotels[0]!.rateDetails.offers[0]!.totalRate.amountAfterTax='1';
 assert.throws(()=>parseRooms(bad,'TEST1',query));
});
test('reward and confidential amounts cannot masquerade as cash room prices',()=>{
 const value=fixture();
 
 Object.assign(value.hotels[0]!.ratePlanDefinitions[0]!,{areAmountsConfidential:true});
 assert.deepEqual(parseRooms(value,'TEST1',query),[]);
});
test('city resolution is explicit and room links preserve hotel and zero-based calendar month',()=>{
 assert.equal(resolveDestination('Seattle',['Seattle, Washington, United States','Seattle/Tacoma Airport']),'Seattle, Washington, United States');
 assert.throws(()=>resolveDestination('Portland',['Portland, Maine, United States','Portland, Oregon, United States']));
 const link=new URL(roomURL(query,'TEST1'));
 assert.equal(link.searchParams.get('qSlH'),'TEST1');
 assert.equal(link.searchParams.get('qCiMy'),'092026');
 assert.equal(link.searchParams.get('qAdlt'),'2');
 assert.equal(link.searchParams.get('qChld'),'0');
});


test('absent fee-derived field is supported when tax/fee subtotals establish the fee amount',()=>{
 const value=fixture();
 for(const offer of value.hotels[0]!.rateDetails.offers){
   const total:any=offer.totalRate;
   delete total.average.basePlusExcludedFeesAmount;
   total.feeTaxSubTotals=[{otaCodeType:'TAX',isIncludedInRate:false,amount:'80'}];
 }
 assert.equal(parseRooms(value,'TEST1',query)[0]!.cashNonRefundable!.averageNightlyWithFees,100);
 delete (value.hotels[0]!.rateDetails.offers[0]!.totalRate as any).feeTaxSubTotals;
 assert.throws(()=>parseRooms(value,'TEST1',query));
});


test('keeps refundable, non-refundable and points alternatives without breakfast packages',()=>{
 const value:any=fixture(), hotel=value.hotels[0];
 hotel.ratePlanDefinitions.push({code:'FLEX',name:'Best Flexible'}, {code:'BREAKFAST',name:'Breakfast Included'}, {code:'PACKAGE',name:'Special',isPackage:true});
 const flexible=offer('KING','FLEX',150);flexible.policies.isRefundable=true;
 const reward:any=offer('KING','REWARD',0);
 reward.rewardNights={pointsOnly:{totalPoints:35000,averageDailyPoints:17500,daily:[{stayDate:query.checkIn,points:15000},{stayDate:'2026-10-16',points:20000}]}};
 hotel.rateDetails.offers.push(flexible,reward,offer('KING','BREAKFAST',1),offer('KING','PACKAGE',1));
 const room=parseRooms(value,'TEST1',query)[0]!;
 assert.equal(room.cashNonRefundable!.averageNightlyBase,100);
 assert.equal(room.cashRefundable!.averageNightlyBase,150);
 assert.equal(room.points!.totalPoints,35000);
 assert.equal(room.points!.additionalCashCharges,'unverified');
 reward.rewardNights.pointsOnly.daily[0].points=1;
 assert.throws(()=>parseRooms(value,'TEST1',query));
});


test('fee breakdown is already in the stay total and preserves calculation rules',()=>{
 const value:any=fixture(), hotel=value.hotels[0];
 hotel.rateDetails.feeTaxDefinitions=[{id:3,name:'Resort Fee',formattedDescription:'Resort fee 20 USD per night',chargeFrequency:'PER_NIGHT',chargeUnit:'PER_PRODUCT',computationType:'FLAT',currency:'USD',values:[{value:'20'}],otaCodeType:'FEE',isPaidAtHotel:true}];
 for(const offer of hotel.rateDetails.offers)offer.totalRate.feeTaxSubTotals=[{otaCodeType:'FEE',isIncludedInRate:false,amount:'40',feeTaxGroups:[{amount:'40',feeTaxDefIds:[3]}]}];
 const quote=parseRooms(value,'TEST1',query)[0]!.cashNonRefundable!;
 assert.equal(quote.stayTotalWithTaxes,280);
 assert.equal(quote.charges[0]!.stayAmount,40);
 assert.equal(quote.charges[0]!.includedInStayTotal,true);
 assert.equal(quote.charges[0]!.includedInBase,false);
 assert.equal(quote.charges[0]!.rules[0]!.frequency,'PER_NIGHT');
 assert.equal(quote.charges[0]!.rules[0]!.paidAtHotel,true);
 hotel.rateDetails.offers[0].totalRate.feeTaxSubTotals[0].feeTaxGroups[0].amount='400';
 assert.throws(()=>parseRooms(value,'TEST1',query));
});
