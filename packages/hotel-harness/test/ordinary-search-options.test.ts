import test from 'node:test';
import assert from 'node:assert/strict';
import {searchHotels} from '../src/search.js';
import {HotelError} from '../src/errors.js';
import type {HotelQuery} from '../src/types.js';
for(const source of ['ihg','hilton','marriott'] as const)for(const options of [{headed:true},{headed:false},{background:true},{background:false}]){
 test(`${source} refuses browser-mode overrides before account or browser work ${JSON.stringify(options)}`,async()=>{
  const query:HotelQuery={source,profile:'fixture',destination:'Miami, FL, USA',checkIn:'2027-11-23',checkOut:'2027-11-26',occupancy:[{adults:2,childAges:[]}],currency:'USD',payments:['cash']};
  await assert.rejects(searchHotels(query,options),(error:unknown)=>error instanceof HotelError&&error.code==='HOTEL_ORDINARY_BROWSER_REQUIRED');
 });
}
