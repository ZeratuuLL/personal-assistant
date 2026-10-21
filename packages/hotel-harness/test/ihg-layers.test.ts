import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ihgBalance,ihgCard,ihgCashRates,ihgHotelInfo,ihgPointsRates,ihgRateButton,ihgRateDetails,ihgResultsNodes,ihgResultsRead,ihgRoomIndex } from '../src/providers/ihg/layers.js';

const rows=(...texts:string[])=>texts.map(text=>({text}));

test('a hotel page: amenities once each, the address from the contact tile, check-in as a policy, room classes without carousel repeats',()=>{
 // InterContinental Miami hoteldetail, sampled 2026-10-21 (the carousel repeats the room classes; a hidden mobile list repeats the amenities).
 const info=ihgHotelInfo({
  amenities:rows('Fitness center','On-site parking','Pet-friendly (100 USD / stay)','Pool','Fitness center','On-site parking','Wi-Fi'),
  tile:rows('Reservations: 1 888 IC HOTELS (1 888 424 6835)','Front desk: +1-305-5771000','Email: icmiami@ihg.com','100 Chopin Plaza Miami, FL 33131 United States','Check-in: 3:00 PM Check-out: 12:00 PM Minimum check-in age: 21'),
  rooms:rows('Executive Suite','Classic Rooms','Executive Suite','Classic Rooms'),
  text:rows('How much is parking at InterContinental Miami? At InterContinental Miami, valet parking is available for a daily rate of 57 USD .','How much is parking at InterContinental Miami? At InterContinental Miami, valet parking is available for a daily rate of 57 USD .'),
 });
 assert.equal(info.address,'100 Chopin Plaza Miami, FL 33131 United States');
 assert.deepEqual(info.amenities,['Fitness center','On-site parking','Pet-friendly (100 USD / stay)','Pool','Wi-Fi','Check-in: 3:00 PM Check-out: 12:00 PM Minimum check-in age: 21']);
 assert.deepEqual(info.rooms,['Executive Suite','Classic Rooms']);
 assert.equal(info.text.split('\n').length,1);
});

const row=(testid:string|undefined,text:string,extra:{class?:string;href?:string;visible?:boolean}={})=>({text,visible:extra.visible??true,attributes:[...testid?[{name:'data-testid',value:testid}]:[],...extra.class?[{name:'class',value:extra.class}]:[],...extra.href?[{name:'href',value:extra.href}]:[]]});
test('a results card: name, address without the phone, the shown distance, the from-price with its fee split and unit, the dated hotel link',()=>{
 // Kimpton EPIC Hotel, Miami results page, sampled 2026-10-21.
 const href='https://www.ihg.com/kimptonhotels/hotels/us/en/epic-hotel-miami-fl/miaep/hoteldetail?qDest=Miami%2C+FL%2C+United+States&qCiD=23&qCoD=26&qCiMy=102026&qCoMy=102026&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC&qRad=30&qRdU=mi';
 const hotel=ihgCard([row('brandHotelNameSID','Kimpton EPIC Hotel'),row('hotelAddress','270 Biscayne Boulevard Way, Miami, Florida 33131 United States1 800 546 7866'),row(undefined,'270 Biscayne Boulevard Way, Miami, Florida 33131 United States',{class:'address'}),
  row('fromDestinationPrimarySID','0.31 mi (0.51km)'),row('fromDestinationPrimarySID','0.31 mi',{visible:false}),row(undefined,'Hotel website',{href}),row('hotelPriceSID','297 USD'),row('transparent-fees-message','257 room + 40 fees'),row('guest-count-info','per night'),row('selectHotelSID_MIAEP','Select Hotel')]);
 assert.deepEqual(hotel,{name:'Kimpton EPIC Hotel',location:'270 Biscayne Boulevard Way, Miami, Florida 33131 United States',distance:'0.31 mi (0.51km) from destination',ref:{code:'MIAEP',url:href,name:'Kimpton EPIC Hotel'},
  price:{amount:'297 USD',unit:'per night',taxes:'257 room + 40 fees; taxes not shown',label:'as listed'}});
 // Hotel Indigo Miami Brickell shows no fee split.
 assert.equal((ihgCard([row('brandHotelNameSID','Hotel Indigo Miami Brickell'),row(undefined,'x',{href}),row('hotelPriceSID','162 USD'),row('guest-count-info','per night'),row('selectHotelSID_MIABK','Select Hotel')])!.price as {taxes:string}).taxes,'taxes not shown');
});

test('the rooms page: room names with their labelled size, the hidden repeat block ending each room',()=>{
 // InterContinental Miami select-roomrate, sampled 2026-10-21: each card repeats title and attributes hidden before its name.
 assert.deepEqual(ihgRoomIndex([row('hotelTitleSID','Upgraded Classic Room',{visible:false}),row('amenityTextID','2',{visible:false}),row('roomNameTestId','Upgraded Classic Room'),row('amenityTextID','2'),
  row('hotelTitleSID','1 King Classic Skyline View',{visible:false}),row('amenityTextID','405 sqft',{visible:false}),row('roomNameTestId','1 King Classic Skyline View'),row('amenityTextID','3'),row('amenityTextID','405 sqft')]),
  [{name:'Upgraded Classic Room'},{name:'1 King Classic Skyline View',description:'405 sqft'}]);
});
test('cash rate cards: label, member badge, policies, shown price with its fee split; Reward Nights options by requested payment',()=>{
 const cash=ihgCashRates([row('roomNameTestId','1 King Classic Skyline View'),row('rateCard','IHG One Rewards Discount Early Saver With Breakfast 1 night non-refundable deposit Pay in advance Includes breakfast From 413 402 USD 362 room + 40 fees per night Select'),
  row('rateNameOrPolicy','Early Saver With Breakfast'),row('appRatePolicies','1 night non-refundable deposit Pay in advance'),row('priceSID','402 USD'),row('transparent-fees-message','362 room + 40 fees'),row('guest-count-info','per night')]);
 assert.deepEqual(cash.get('1 King Classic Skyline View'),[{label:'Early Saver With Breakfast',qualifier:'Member',amount:{amount:'402 USD',unit:'per night',taxes:'362 room + 40 fees; taxes not shown',label:'as listed'},cancellation:'1 night non-refundable deposit Pay in advance',payment:'cash; includes breakfast',ref:{card:0,label:'Early Saver With Breakfast',member:true,cancellation:'1 night non-refundable deposit Pay in advance'}}]);
 const reward=[row('roomNameTestId','1 King Classic Partial Bay View'),row('rewardNightRateName','Reward Nights'),row('tax-info','*Average price per night. Excludes 40 USD Amenity Fee per night.',{visible:false}),row('final_value','57,333 points*'),row('final_value','47,333 points + 89 USD*')];
 assert.deepEqual(ihgPointsRates(reward,['cash','points']).get('1 King Classic Partial Bay View')!.map(rate=>[rate.label,rate.amount.amount,rate.amount.taxes,rate.payment]),[['Reward Nights','57,333 points','Average price per night. Excludes 40 USD Amenity Fee per night.','points']]);
 assert.deepEqual(ihgPointsRates(reward,['cash_points']).get('1 King Classic Partial Bay View')!.map(rate=>rate.amount.amount),['47,333 points + 89 USD']);
});
test('verify opens the dialog of the card a rate was listed as: two cards with one title stay apart, a changed card is no longer listed',()=>{
 const card=(member:boolean,price:string,node:string)=>[row('rateCard',(member?'IHG One Rewards Discount ':'')+'Best Flexible '+price),{...row('rateNameOrPolicy','Best Flexible'),node:{kind:'node',id:node}},row('priceSID',price)];
 const rows=[...card(false,'300 USD','public'),...card(true,'280 USD','member')] as any[];
 const [open,member]=ihgCashRates([row('roomNameTestId','King'),...rows]).get('King')!.map(rate=>rate.ref as any);
 assert.deepEqual(ihgRateButton(rows,member),{kind:'node',id:'member'});
 assert.deepEqual(ihgRateButton(rows,open),{kind:'node',id:'public'});
 assert.equal(ihgRateButton([...card(true,'280 USD','member'),...card(false,'300 USD','public')] as any[],member),undefined);
});
test('rate details: the stay price parts, complete only when they add up',()=>{
 const price='PRICE FOR 1 ROOM, 3 NIGHTS Room subtotal Display rates for each night 970.97 USD Additional charges 120.00 USD Taxes 141.83 USD Estimated Total Price 1,232.80 USD';
 assert.equal(ihgRateDetails('Early Saver Member Exclusive',price,['1 Night Non Refundable Deposit Required']),'Early Saver Member Exclusive: price for 1 room, 3 nights: room subtotal 970.97 USD, additional charges 120.00 USD, taxes 141.83 USD, estimated total 1,232.80 USD (complete total verified). 1 Night Non Refundable Deposit Required.');
 assert.match(ihgRateDetails('X',price.replace('1,232.80','1,240.00'),[]),/stay amount verified; additional fees unverified/);
});

test('the points balance is the number before "pts" in the signed-in header, never the name',()=>{
 assert.equal(ihgBalance(['My stays','Sign out','Member · 12,345 pts','Destinations']),'12,345');
 assert.equal(ihgBalance(['Sign In']),undefined);
});
test('results-page reads scan 24,000 nodes; a read cut short at the node limit stops the search instead of reading as no cards',async()=>{
 const sent:any[]=[];
 const op=(limit:string|null)=>({call:async(_method:string,params:any)=>{sent.push(params);return {document:params.document,rows:[],total:0,visitedNodes:limit?ihgResultsNodes:11000,complete:limit===null,limit};}}) as any;
 const document={kind:'document',id:'d'} as any;
 assert.equal((await ihgResultsRead(op(null),{document,selector:'x',fields:['count']})).total,0);
 assert.equal(sent[0].maxNodes,24000);
 await assert.rejects(ihgResultsRead(op('nodes'),{document,selector:'x',fields:['count']}),(error:any)=>error.code==='SITE_CHANGED'&&error.step==='ihg-layer-results-nodes');
});
