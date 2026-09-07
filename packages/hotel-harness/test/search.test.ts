import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {displayDate, selectStay} from '../src/ihg-form.js';
import {cacheKey,filterHotels,parseHotels,type HotelQuery} from '../src/search.js';
const query:HotelQuery={source:'ihg',profile:'example',destination:'Seattle, Washington, United States',checkIn:'2026-10-15',checkOut:'2026-10-17',adults:2};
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
 for(const delta of [{profile:'other'},{adults:1},{destination:'Elsewhere'},{checkOut:'2026-10-18'}])assert.notEqual(cacheKey(query),cacheKey({...query,...delta}));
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
