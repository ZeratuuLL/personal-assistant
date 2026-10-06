import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium,type Page} from 'playwright-core';
import {renderHotels,type HotelResult} from '../src/search.js';
import type {RoomOption} from '../src/rooms.js';
const room:RoomOption={code:'KING',name:'King',description:'',currency:'USD'};
test('partial points failure stays explicit while confirmed absence can be reported',()=>{
 const result:HotelResult={version:5,query:{source:'ihg',profile:'fixture',destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-25',occupancy:[{adults:1,childAges:[]}],currency:'USD',payments:['cash','points']},capturedAt:'2026-09-12T22:00:00Z',coverage:'fixture',cached:false,
 hotels:[{code:'TEST1',name:'Fixture',address:'',brand:'Holiday Inn',currency:'USD',availability:'OPEN',priceBasis:'unverified',rooms:[room],pointsChecked:false,pointsError:'POINTS_DATA_UNVERIFIED'}]};
 assert.match(renderHotels(result,{}),/Points: availability unverified/);
 assert.doesNotMatch(renderHotels(result,{}),/no reward-night offer/);
 result.hotels[0]!.pointsChecked=true;delete result.hotels[0]!.pointsError;
 assert.match(renderHotels(result,{}),/no reward-night offer returned/);
});
