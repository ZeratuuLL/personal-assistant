import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ihgCard,ihgHotelInfo } from '../src/providers/ihg/layers.js';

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
 assert.deepEqual(hotel,{name:'Kimpton EPIC Hotel',location:'270 Biscayne Boulevard Way, Miami, Florida 33131 United States',distance:'0.31 mi (0.51km) from destination',ref:{code:'MIAEP',url:href},
  price:{amount:'297 USD',unit:'per night',taxes:'includes taxes and fees (257 room + 40 fees)',label:'as listed'}});
 // Hotel Indigo Miami Brickell shows no fee split.
 assert.equal((ihgCard([row('brandHotelNameSID','Hotel Indigo Miami Brickell'),row(undefined,'x',{href}),row('hotelPriceSID','162 USD'),row('guest-count-info','per night'),row('selectHotelSID_MIABK','Select Hotel')])!.price as {taxes:string}).taxes,'includes taxes and fees');
});
