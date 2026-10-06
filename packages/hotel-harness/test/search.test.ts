import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {displayDate, selectStay} from '../src/ihg-form.js';
import {filterHotels,hotelJSON} from '../src/search.js';
import type {HotelQuery} from '../src/types.js';
const query:HotelQuery={source:'ihg',profile:'example',destination:'Seattle, Washington, United States',checkIn:'2026-10-15',checkOut:'2026-10-17',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash','points']};
const offers={startDate:query.checkIn,endDate:query.checkOut,hotels:[{hotelMnemonic:'TEST1',availabilityStatus:'OPEN',propertyCurrency:'USD',lowestCashOnlyCost:{baseAmount:'171.00',amountAfterTax:'237.65'}}]};
const details={data:{getHotels:{hotelInfo:[{hotelCode:'TEST1',profile:{name:'Example Hotel',averageReview:4.1},brandInfo:{brandName:'Kimpton'},distanceFrom:{kilometers:0.19}}]}}};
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
