import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeIhgHotel } from '../src/providers/ihg/normalize.js';
import { ihgPriceFixture,ihgQuery } from './fixtures/ihg-price.js';

// Restored from the deleted native-host search test: they exercise the surviving normalizer
// that the connector engine's projection uses.
test('native IHG fee arithmetic preserves its rounding tolerance and never adds a listed charge twice',async()=>{
 for(const [fee,verified] of [[40,true],[40.04,true],[40.06,false]] as const){
  const native=ihgPriceFixture();native.hotels[0]!.quotes[0]!.charges[0]!.stayAmount=fee;
  const cash=normalizeIhgHotel(ihgQuery,native).offers.find(o=>o.payment==='cash')!.cash!;
  assert.equal(cash.amount,240);assert.equal(cash.total,verified?240:undefined);
  assert.equal(cash.feesIncluded,verified?'included':'unverified');
  assert.equal(cash.charges[0]!.includedInStayTotal,verified?true:'unverified');
 }
});

const roomQuery={...ihgQuery,payments:['cash','points'] as typeof ihgQuery.payments};

test('returns distinct room types with cheapest cash prices and explicit period/taxes',()=>{
 const native=ihgPriceFixture(),hotel=native.hotels[0]!,quote=hotel.quotes[0]!;
 hotel.rewards.offers=[];
 hotel.quotes=[
  {...quote,refundable:false,rateCode:'HIGH',averageNightlyBase:130,averageNightlyWithFees:130,averageNightlyWithTaxes:150,stayTotalWithTaxes:300},
  {...quote,refundable:false,rateCode:'LOW'},
  {...quote,refundable:false,roomCode:'QUEEN',roomName:'2 Queen Premium',averageNightlyBase:110,averageNightlyWithFees:110,averageNightlyWithTaxes:130,stayTotalWithTaxes:260},
 ];
 const rooms=normalizeIhgHotel(roomQuery,native).offers;
 assert.equal(rooms.length,2);
 assert.deepEqual(rooms.map(room=>room.rooms[0]!.code),['KING','QUEEN']);
 assert.equal(rooms[0]!.rooms[0]!.name,'1 King Standard');
 assert.equal(rooms[0]!.cash!.total,240);assert.equal(rooms[1]!.cash!.total,260);
 assert.equal(rooms[0]!.cash!.taxesIncluded,'included');assert.equal(rooms[0]!.cash!.feesIncluded,'included');
 assert.equal(rooms[0]!.cancellation.refundable,false);
});

test('keeps refundable, non-refundable and points alternatives from filtered native quotes',()=>{
 const native=ihgPriceFixture(),hotel=native.hotels[0]!,quote=hotel.quotes[0]!;
 hotel.quotes.push({...quote,refundable:false,rateCode:'ADVANCE',averageNightlyBase:80,averageNightlyWithFees:80,averageNightlyWithTaxes:100,stayTotalWithTaxes:200});
 const offers=normalizeIhgHotel(roomQuery,native).offers;
 assert.equal(offers.find(o=>o.payment==='cash'&&o.cancellation.refundable===false)!.cash!.total,200);
 assert.equal(offers.find(o=>o.payment==='cash'&&o.cancellation.refundable===true)!.cash!.total,240);
 assert.equal(offers.find(o=>o.payment==='points')!.points!.amount,41000);
 assert.equal(offers.find(o=>o.payment==='points')!.cash!.mandatoryCharges,'unverified');
});

test('fee breakdown is already in the stay total and preserves calculation rules',()=>{
 const native=ihgPriceFixture(),quote=native.hotels[0]!.quotes[0]!;
 quote.averageNightlyWithFees=110;
 quote.charges=[
  {name:'Resort Fee',kind:'FEE',stayAmount:20,includedInBase:false,rules:[{name:'Resort Fee',description:'Resort fee 10 USD per night',frequency:'PER_NIGHT',unit:'PER_PRODUCT',computation:'FLAT',currency:'USD',values:['10'],paidAtHotel:true}]},
  {name:'Tax',kind:'TAX',stayAmount:20,includedInBase:false,rules:[]},
 ];
 const cash=normalizeIhgHotel(roomQuery,native).offers.find(o=>o.payment==='cash')!.cash!;
 assert.equal(cash.total,240);assert.equal(cash.charges[0]!.stayAmount,20);
 assert.equal(cash.charges[0]!.includedInStayTotal,true);assert.equal(cash.charges[0]!.includedInBase,false);
 assert.equal(cash.charges[0]!.rules[0]!.frequency,'PER_NIGHT');assert.equal(cash.charges[0]!.rules[0]!.paidAtHotel,true);
});

