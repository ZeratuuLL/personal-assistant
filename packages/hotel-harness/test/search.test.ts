import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {displayDate, selectStay} from '../src/ihg-form.js';
import {parseHotels,resolveDestination,searchParametersMatch} from '../src/ihg-native-data.js';
import {cacheKey,filterHotels,hotelJSON,waitForSearchNavigation} from '../src/search.js';
import type {HotelQuery} from '../src/types.js';
const query:HotelQuery={source:'ihg',profile:'example',destination:'Seattle, Washington, United States',checkIn:'2026-10-15',checkOut:'2026-10-17',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
const offers={startDate:query.checkIn,endDate:query.checkOut,hotels:[{hotelMnemonic:'TEST1',availabilityStatus:'OPEN',propertyCurrency:'USD',lowestCashOnlyCost:{baseAmount:'171.00',amountAfterTax:'237.65'}}]};
const details={data:{getHotels:{hotelInfo:[{hotelCode:'TEST1',profile:{name:'Example Hotel',averageReview:4.1},brandInfo:{brandName:'Kimpton'},distanceFrom:{kilometers:0.19}}]}}};

test('hotel data is joined by code, never guesses price period, and rejects mismatched stays',()=>{
 const result=parseHotels(offers,details,query);
 assert.equal(result.hotels[0]!.name,'Example Hotel');
 assert.equal(result.hotels[0]!.amountAfterTax,237.65);
 assert.equal(result.hotels[0]!.priceBasis,'unverified');
 assert.throws(()=>parseHotels({...offers,endDate:'2026-10-18'},details,query));
 assert.throws(()=>parseHotels(offers,{data:{getHotels:{hotelInfo:[]}}},query));
 const malformed=structuredClone(offers);malformed.hotels[0]!.lowestCashOnlyCost.baseAmount='';
 assert.equal(parseHotels(malformed,details,query).hotels[0]!.baseAmount,undefined);
});
test('filters retain unfiltered response; cache isolates identity, occupancy, destination and dates',()=>{
 const result=parseHotels(offers,details,query);
 assert.equal(filterHotels(result,{brand:'kimpton'}).length,1);
 assert.equal(filterHotels(result,{name:'unmatched'}).length,0);
 assert.equal(result.hotels.length,1);
 for(const delta of [{profile:'other'},{occupancy:[{adults:1,childAges:[]}]},{destination:'Elsewhere'},{checkOut:'2026-10-18'}])assert.notEqual(cacheKey(query),cacheKey({...query,...delta}));
});
test('invalid calendar dates are rejected',()=>{
 assert.throws(()=>displayDate('2026-02-30'));
 assert.throws(()=>displayDate('2026-2-3'));
});
test('date picker clicks the day control and verifies both resulting values', {skip:process.env.HOTEL_BROWSER_TEST!=='1'},async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  const page=await browser.newPage();
  await page.setContent(`<button aria-label="Stay: Check-in — Check-out">Dates</button><input class="calendar-input" readonly><input class="calendar-input" readonly><div data-pc-section="panel"><table><tr><td role="gridcell"><span data-datestring="10/15/2026">15</span></td><td role="gridcell"><span data-datestring="10/17/2026">17</span></td></tr></table></div><script>let selected=0;document.querySelectorAll('[data-datestring]').forEach(e=>e.addEventListener('click',()=>{document.querySelectorAll('input')[selected++].value=e.dataset.datestring;}));</script>`);
  await selectStay(page,query.checkIn,query.checkOut);
  assert.deepEqual(await page.locator('input').evaluateAll(es=>es.map(e=>(e as HTMLInputElement).value)),['10/15/2026','10/17/2026']);
 }finally{await browser.close();}
});

test('destination text is normalized while distinct city choices remain ambiguous',()=>{
 assert.equal(resolveDestination('Miami, FL, United States',[' \nMiami,  FL, United States\n ']),'Miami, FL, United States');
 assert.throws(()=>resolveDestination('Miami',[' Miami, FL, United States ',' Miami, OK, USA ']));
});
test('search navigation must match stay, destination, occupancy and rate after the response arrives', {skip:process.env.HOTEL_BROWSER_TEST!=='1'},async()=>{
 const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Seattle%2C+Washington%2C+United+States&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC&qCiD=15&qCoD=17&qCiMy=092026&qCoMy=092026');
 assert.equal(searchParametersMatch(url,query.destination,query),true);
 for(const [key,value] of [['qChld','1'],['qCiD','16'],['qRtP','OTHER'],['qDest','Different']]){const wrong=new URL(url);wrong.searchParams.set(key!,value!);assert.equal(searchParametersMatch(wrong,query.destination,query),false);}
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  const page=await browser.newPage();await page.route('https://www.ihg.com/**',route=>route.fulfill({contentType:'text/html',body:'<p>Search loading</p>'}));
  await page.goto('https://www.ihg.com/hotels/us/en/reservation');
  await page.evaluate(destination=>{setTimeout(()=>history.pushState({},'',destination),200);},url.href);
  await waitForSearchNavigation(page,query.destination,query,3000);
  await assert.rejects(waitForSearchNavigation(page,'Different',query,100),{code:'SITE_CHANGED',step:'search-parameters'});
 }finally{await browser.close();}
});

test('name filters use the displayed brand and property name, as consumer requests do',()=>{
 const result=parseHotels(offers,details,query);
 result.hotels[0]!.name='Miami Beach Oceanfront';result.hotels[0]!.brand='Holiday Inn';
 assert.equal(filterHotels(result,{name:'Holiday Inn'}).length,1);
 assert.equal(filterHotels(result,{name:'Holiday Inn Miami Beach'}).length,1);
 assert.equal(filterHotels(result,{name:'Oceanfront'}).length,1);
 assert.equal(filterHotels(result,{name:'Crowne Plaza'}).length,0);
});

test('nearby matches are selected before distant low-price entries without mutating the hotel list',()=>{
 const result=parseHotels(offers,details,query),hotel=result.hotels[0]!;
 result.hotels=[{...hotel,code:'FAR01',distanceKm:46},{...hotel,code:'NEAR1',distanceKm:8},{...hotel,code:'UNK01',distanceKm:undefined}];
 assert.equal(filterHotels(result,{limit:1})[0]!.code,'NEAR1');
 assert.equal(result.hotels[0]!.code,'FAR01');
});


test('JSON output applies display filters and room limits while preserving full result and counts',()=>{
 const result=parseHotels(offers,details,query),base=result.hotels[0]!;
 const rooms=Array.from({length:5},(_,i)=>({code:'ROOM'+i,name:'Room '+i,description:'',currency:'USD'}));
 result.hotels=[{...base,code:'OTHER',brand:'Other',distanceKm:1},
  ...Array.from({length:5},(_,i)=>({...base,code:'HOTL'+i,name:'Airport '+i,brand:'Holiday Inn',distanceKm:10-i,rooms:structuredClone(rooms)}))];
 const original=structuredClone(result);
 const selected=hotelJSON(result,{name:'Airport',brand:'Holiday Inn',limit:1,roomLimit:1});
 assert.equal(selected.totalHotelsReturned,6);
 assert.equal(selected.hotels.length,1);assert.equal(selected.hotels[0]!.code,'HOTL4');
 assert.equal(selected.hotels[0]!.rooms?.length,1);
 assert.equal('totalRoomTypesReturned' in selected.hotels[0]! && selected.hotels[0]!.totalRoomTypesReturned,5);
 const defaults=hotelJSON(result,{brand:'Holiday Inn'});
 assert.equal(defaults.hotels.length,3);assert.equal(defaults.hotels[0]!.rooms?.length,3);
 assert.equal(hotelJSON(result,{name:'Unmatched'}).hotels.length,0);
 assert.deepEqual(result,original);
});
