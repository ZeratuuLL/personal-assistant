import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SearchStaysResponse,StayResult } from '../../expedia/src/types.js';
import { HotelError } from '../src/errors.js';
import type { LayerQuery } from '../src/layers/request.js';
import { toPage,toRequest,unsupported } from '../src/providers/expedia/map.js';

const query=(extra:Partial<LayerQuery>={}):LayerQuery=>({destination:'Seattle',checkIn:'2027-02-10',checkOut:'2027-02-12',adults:2,currency:'USD',payments:['cash'],...extra});
const stay=(name:string,extra:Partial<StayResult>={}):StayResult=>({property_id:'p',name,property_type:'HOTEL',neighborhood:'Downtown',star_rating:4,guest_rating:{score:8,scale:10,review_count:10},
 price:{amount_per_night:100,amount_total:200,amount_total_inclusive:251.37,currency:'USD'},free_cancellation:false,amenities:[],thumbnail_url:'',deeplink_url:'https://www.expedia.com/r/abc',geo:{lat:0,lng:0},...extra});
const response=(results:StayResult[],extra:Partial<SearchStaysResponse>={}):SearchStaysResponse=>({request_id:'r',trace_id:'t',cached:false,cache_ttl_seconds:60,check_in:'2027-02-10',check_out:'2027-02-12',nights:2,
 party:{adults:2,children:0},currency:'USD',result_count:results.length,total_available:results.length,warnings:[],results,...extra});
const price=(result:StayResult,extra:Partial<SearchStaysResponse>={})=>toPage(query(),response([result],extra)).hotels[0]!.price;

test('the request carries the stay and a hotel name asks for 100 candidates; no other filters',()=>{
 assert.deepEqual(toRequest(query()),{destination:'Seattle',check_in:'2027-02-10',check_out:'2027-02-12',adults:2,currency:'USD'});
 assert.deepEqual(toRequest(query({name:'Hyatt',maxDistance:25,distanceUnit:'km'})),{destination:'Seattle',check_in:'2027-02-10',check_out:'2027-02-12',adults:2,currency:'USD',hotel_name:'Hyatt',limit:100,radius_km:25});
});

test('only whole kilometres from 1 to 200 are accepted, unchanged; miles, fractions and out-of-range are refused',()=>{
 for(const km of [1,25,200]){assert.equal(unsupported(query({maxDistance:km,distanceUnit:'km'})),undefined);assert.equal(toRequest(query({maxDistance:km,distanceUnit:'km'})).radius_km,km);}
 for(const refused of [{maxDistance:5,distanceUnit:'mi'},{maxDistance:12.5,distanceUnit:'km'},{maxDistance:0.5,distanceUnit:'km'},{maxDistance:201,distanceUnit:'km'}] as const)
  assert.match(unsupported(query(refused))??'',/whole number from 1 to 200 with --distance-unit km/,JSON.stringify(refused));
});

test('a name over 100 characters and any brand are refused; a 100-character name is accepted',()=>{
 assert.equal(unsupported(query({name:'x'.repeat(100)})),undefined);
 assert.match(unsupported(query({name:'x'.repeat(101)}))??'',/at most 100 characters/);
 assert.match(unsupported(query({brand:'Hilton'}))??'',/no brand filter/);
 assert.equal(unsupported(query()),undefined);
});

test('only a positive inclusive total is a price, labelled with the returned currency or as unverified',()=>{
 assert.deepEqual(price(stay('A')),{amount:'251.37',unit:'USD total for the stay',taxes:'taxes and fees included per Expedia',label:'as listed'});
 assert.equal((price(stay('A',{price:{amount_total_inclusive:300,currency:null}}),{currency:'EUR'}) as {unit:string}).unit,'EUR total for the stay','response currency when the price has none');
 assert.equal((price(stay('A',{price:{amount_total_inclusive:300,currency:'GBP'}}),{currency:'EUR'}) as {unit:string}).unit,'GBP total for the stay','the price currency first');
 for(const [given,top] of [[undefined,undefined],[null,null],['usd','USD'],['US$',undefined]] as const)
  assert.equal((price(stay('A',{price:{amount_total_inclusive:300,currency:given}}),{currency:top}) as {unit:string}).unit,'total for the stay (currency unverified)',`${given}/${top}: never assumed USD`);
 for(const missing of [null,undefined,0,-5,Number.NaN,Number.POSITIVE_INFINITY])
  assert.equal(price(stay('A',{price:{amount_per_night:100,amount_total:200,amount_total_inclusive:missing,currency:'USD'}})),'no price shown',`${missing}: no nightly or base fallback`);
 assert.equal(price(stay('A',{price:null})),'no price shown');
 const unpriced=toPage(query(),response([stay('A',{price:null})])).hotels[0]!;
 assert.equal(unpriced.link,'https://www.expedia.com/r/abc','a hotel without a price keeps its link');
});

test('cards keep name, neighborhood and a safe https link exactly; no distance or other provider fields',()=>{
 const [card]=toPage(query(),response([stay('The Hotel',{deeplink_url:'https://www.expedia.com/r/abc?x=1'})])).hotels;
 assert.deepEqual(Object.keys(card!).sort(),['link','location','name','price']);
 assert.equal(card!.link,'https://www.expedia.com/r/abc?x=1');
 assert.equal(card!.location,'Downtown');
 for(const bad of ['http://www.expedia.com/r/abc','javascript:alert(1)','https://user:pw@www.expedia.com/r/abc','https://www.expedia.com/r/a b','not a url',null,undefined])
  assert.equal(toPage(query(),response([stay('A',{deeplink_url:bad})])).hotels[0]!.link,undefined,String(bad));
 assert.equal(toPage(query(),response([stay('A',{neighborhood:' '})])).hotels[0]!.location,undefined);
});

test('a hotel name keeps only returned hotels whose name contains it, and coverage counts returned, matching and available',()=>{
 const page=toPage(query({name:'marriott'}),response([stay('Seattle Marriott Waterfront'),stay('Inn at the Market'),stay('Courtyard by MARRIOTT')],{total_available:340}));
 assert.deepEqual(page.hotels.map(hotel=>hotel.name),['Seattle Marriott Waterfront','Courtyard by MARRIOTT']);
 assert.match(page.coverage,/Expedia returned 3 of 340 available hotels for "Seattle"; the rest were not returned, so the list is not exhaustive\./);
 assert.match(page.coverage,/matched "marriott" against hotel names, descriptions, addresses and amenities; 2 of the 3 returned have it in their name/);
});

test('coverage says when the total is missing, the radius, provider warnings and cache time',()=>{
 const page=toPage(query({maxDistance:10,distanceUnit:'km'}),response([stay('A')],{total_available:undefined as unknown as number,warnings:['Results limited'],cached:true,cached_at:'2027-01-01T00:00:00Z'}));
 assert.match(page.coverage,/Expedia returned 1 hotel for "Seattle" within 10 km and did not report how many are available, so the list may not be exhaustive\./);
 assert.match(page.coverage,/Expedia warnings: Results limited\./);
 assert.match(page.coverage,/answered from its own cache saved at 2027-01-01T00:00:00Z\./);
 const whole=toPage(query(),response([stay('A'),stay('B')],{total_available:2})).coverage;
 assert.equal(whole,'Expedia returned 2 of 2 available hotels for "Seattle".');
});

test('a synthetic or malformed response is unexpected, not a result',()=>{
 for(const bad of [response([stay('A')],{synthetic:true}),response([stay('')]),{...response([]),results:undefined as unknown as StayResult[]}])
  assert.throws(()=>toPage(query(),bad),(error:unknown)=>error instanceof HotelError&&error.code==='UNEXPECTED_RESPONSE');
});
