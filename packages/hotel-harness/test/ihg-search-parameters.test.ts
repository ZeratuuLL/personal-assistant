import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchParametersMatch} from '../src/ihg-native-data.js';
import type {HotelQuery} from '../src/types.js';

const query: HotelQuery = {
  source:'ihg', profile:'example', destination:'Miami, FL, United States',
  checkIn:'2026-11-29', checkOut:'2026-12-01',
  occupancy:[{adults:2,childAges:[]}], currency:'USD', payments:['cash'],
};
const observedURL = 'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami%2C+FL%2C+United+States&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC&qCiD=29&qCoD=01&qCiMy=102026&qCoMy=112026';

test('IHG search dates accept padded and unpadded days across month and year boundaries',()=>{
  const stays = [
    {checkIn:'2026-11-29',checkOut:'2026-12-01',inMonth:'102026',outMonth:'112026',inDays:['29'],outDays:['1','01']},
    {checkIn:'2026-11-01',checkOut:'2026-11-09',inMonth:'102026',outMonth:'102026',inDays:['1','01'],outDays:['9','09']},
    {checkIn:'2026-12-31',checkOut:'2027-01-02',inMonth:'112026',outMonth:'002027',inDays:['31'],outDays:['2','02']},
    {checkIn:'2026-11-09',checkOut:'2026-11-10',inMonth:'102026',outMonth:'102026',inDays:['9','09'],outDays:['10']},
  ];
  for(const stay of stays){
    const expected={...query,checkIn:stay.checkIn,checkOut:stay.checkOut};
    for(const checkIn of stay.inDays)for(const checkOut of stay.outDays){
      const url=new URL(observedURL);
      url.searchParams.set('qCiD',checkIn);url.searchParams.set('qCoD',checkOut);
      url.searchParams.set('qCiMy',stay.inMonth);url.searchParams.set('qCoMy',stay.outMonth);
      assert.equal(searchParametersMatch(url,query.destination,expected),true,`${stay.checkIn}/${checkIn} → ${stay.checkOut}/${checkOut}`);
    }
  }
});

test('IHG day normalization rejects malformed, missing and different days',()=>{
  const expected={...query,checkIn:'2026-11-01'};
  const valid=new URL(observedURL);valid.searchParams.set('qCiD','01');
  assert.equal(searchParametersMatch(valid,query.destination,expected),true);
  const invalid = ['', '0', '00', '32', '99', '001', '010', '1.0', '1e0', '+1', '-1', ' 1', '1 ', '1\n', '0x1', 'NaN', 'Infinity', '١', '2', '02', '31'];
  for(const key of ['qCiD','qCoD']){
    for(const day of invalid){
      const url=new URL(valid);url.searchParams.set(key,day);
      assert.equal(searchParametersMatch(url,query.destination,expected),false,`${key}=${JSON.stringify(day)}`);
    }
    const missing=new URL(valid);missing.searchParams.delete(key);
    assert.equal(searchParametersMatch(missing,query.destination,expected),false,`${key} missing`);
  }
});

test('IHG padded days retain exact stay, destination, occupancy, rate and route checks',()=>{
  assert.equal(searchParametersMatch(new URL(observedURL),query.destination,query),true);
  const changes = [
    ['qCiD','30'],['qCoD','02'],['qCiMy','112026'],['qCoMy','102026'],
    ['qCoMy','112027'],['qDest','Different'],['qAdlt','1'],['qRms','2'],
    ['qChld','1'],['qRtP','OTHER'],
  ];
  for(const [key,value] of changes){
    const url=new URL(observedURL);url.searchParams.set(key!,value!);
    assert.equal(searchParametersMatch(url,query.destination,query),false,key);
  }
  const wrongOrigin=new URL(observedURL);wrongOrigin.hostname='example.com';
  assert.equal(searchParametersMatch(wrongOrigin,query.destination,query),false);
  const wrongPath=new URL(observedURL);wrongPath.pathname='/hotels/us/en/find-hotels/select-roomrate';
  assert.equal(searchParametersMatch(wrongPath,query.destination,query),false);
});
