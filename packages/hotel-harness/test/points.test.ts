import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Page} from 'playwright-core';
import {verifyPointsAvailability} from '../src/points.js';
import {renderHotels,type HotelResult} from '../src/search.js';
import type {RoomOption} from '../src/rooms.js';
const room:RoomOption={code:'KING',name:'King',description:'',currency:'USD'};
test('existing parsed reward quotes are retained without requiring another click or response',async()=>{
 const quoted={...room,points:{rateCode:'REWARD',rateName:'Reward Nights',totalPoints:40000,averageNightlyPoints:20000,additionalCashCharges:'unverified' as const,feeInformation:[]}};
 // Any attempted page access fails: a parsed quote must not depend on a UI click.
 const page=new Proxy({},{get(){throw Error('unexpected page access');}}) as Page;
 assert.deepEqual(await verifyPointsAvailability(page,[quoted]),{pointsChecked:true});
});
test('an empty points response requires the exact message in the pressed Points view',
 {skip:process.env.HOTEL_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
 try{
  const page=await browser.newPage();
  await page.setContent(`<button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true');document.querySelector('p').hidden=false">Points</button><p hidden>Pay with points is not available for the selected dates.</p>`);
  assert.deepEqual(await verifyPointsAvailability(page,[room]),{pointsChecked:true});
  await page.setContent(`<script>setTimeout(()=>{document.body.innerHTML='<button aria-pressed="false" onclick="this.setAttribute(\\'aria-pressed\\',\\'true\\')">Points</button><p>Pay with points is not available for the selected dates.</p>';},200);</script>`);
  assert.deepEqual(await verifyPointsAvailability(page,[room]),{pointsChecked:true});
  await page.setContent('<p>Pay with points is not available for the selected dates.</p>');
  assert.deepEqual(await verifyPointsAvailability(page,[room]),{pointsChecked:false,pointsError:'POINTS_CONTROL_UNAVAILABLE'});
  await page.setContent('<button aria-pressed="false">Points</button><p>Pay with points is not available for the selected dates.</p>');
  assert.deepEqual(await verifyPointsAvailability(page,[room]),{pointsChecked:false,pointsError:'POINTS_VIEW_UNVERIFIED'});
  await page.setContent(`<button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true')">Points</button><p>No rooms match your filters.</p>`);
  assert.deepEqual(await verifyPointsAvailability(page,[room]),{pointsChecked:false,pointsError:'POINTS_DATA_UNVERIFIED'});
 }finally{await browser.close();}
});
test('partial points failure stays explicit while confirmed absence can be reported',()=>{
 const result:HotelResult={version:5,query:{source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']},capturedAt:'2026-09-12T22:00:00Z',coverage:'fixture',cached:false,
 hotels:[{code:'TEST1',name:'Fixture',address:'',brand:'Holiday Inn',currency:'USD',availability:'OPEN',priceBasis:'unverified',rooms:[room],pointsChecked:false,pointsError:'POINTS_DATA_UNVERIFIED'}]};
 assert.match(renderHotels(result,{}),/Points: availability unverified/);
 assert.doesNotMatch(renderHotels(result,{}),/no reward-night offer/);
 result.hotels[0]!.pointsChecked=true;delete result.hotels[0]!.pointsError;
 assert.match(renderHotels(result,{}),/no reward-night offer returned/);
});
