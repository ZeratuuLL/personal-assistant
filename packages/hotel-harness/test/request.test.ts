import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HotelError } from '../src/errors.js';
import { comparisonTargets,expandStays,parseMaxDistance,parsePayments } from '../src/request.js';

test('exact and inclusive flexible stays are bounded; weekdays exclude Friday and Saturday nights',()=>{
 for(const checkIn of ['2026-02-30','2026-2-3'])assert.throws(()=>expandStays({checkIn,checkOut:'2026-10-17'}),{code:'INVALID_SEARCH'});
 assert.deepEqual(expandStays({arrivalFrom:'2099-11-23',arrivalThrough:'2099-11-25',nights:2}),[{checkIn:'2099-11-23',checkOut:'2099-11-25'},{checkIn:'2099-11-24',checkOut:'2099-11-26'},{checkIn:'2099-11-25',checkOut:'2099-11-27'}]);
 const weekday=expandStays({arrivalFrom:'2099-11-01',arrivalThrough:'2099-11-07',nights:2,weekdaysOnly:true});
 assert.ok(weekday.length<7);
 for(const stay of weekday)for(let t=Date.parse(stay.checkIn);t<Date.parse(stay.checkOut);t+=86400000)assert.ok(![5,6].includes(new Date(t).getUTCDay()));
 for(const selection of [{checkIn:'2099-11-23',checkOut:'2099-11-25',nights:2},{arrivalFrom:'2099-11-01',arrivalThrough:'2099-12-02',nights:2},{checkIn:'2099-02-30',checkOut:'2099-03-02'},{checkIn:'2099-11-23',checkOut:'2099-11-23'},{arrivalFrom:'2099-11-25',arrivalThrough:'2099-11-23',nights:2}])assert.throws(()=>expandStays(selection),{code:'INVALID_SEARCH'});
});
test('payments, distance and source/profile pairing are explicit',()=>{
 assert.deepEqual(parsePayments(),['cash','points']);assert.deepEqual(parsePayments('cash_points,cash'),['cash','cash_points']);
 assert.throws(()=>parsePayments('certificate'),{code:'PAYMENT_UNSUPPORTED'});
 assert.throws(()=>parsePayments('points,points'),{code:'INVALID_PAYMENT'});
 assert.equal(parseMaxDistance('30','mi'),48.28032);assert.equal(parseMaxDistance('12.5','km'),12.5);assert.equal(parseMaxDistance(undefined,undefined),undefined);
 for(const pair of [[undefined,'mi'],['30',undefined],['0','km'],['-1','km'],['Infinity','km'],['NaN','km'],['1','miles'],['','km']] as const)assert.throws(()=>parseMaxDistance(pair[0],pair[1]),error=>error instanceof HotelError&&error.step==='max-distance'&&/maximum is 100 mi .*IHG and Hilton.*50 mi .*Marriott/.test(error.message));
 assert.deepEqual(comparisonTargets(['ihg','hilton'],['selected']),[{source:'ihg',profile:'selected'},{source:'hilton',profile:'selected'}]);
 assert.deepEqual(comparisonTargets(['ihg','hilton'],['first','second']),[{source:'ihg',profile:'first'},{source:'hilton',profile:'second'}]);
 for(const [sources,profiles] of [[['ihg'],[]],[['ihg','hilton'],['a','b','c']],[['ihg','ihg'],['a']]])assert.throws(()=>comparisonTargets(sources!,profiles!),{code:'INVALID_COMPARISON'});
});
test('connector setup and upgrade errors include every installer-required artifact flag',()=>{
 for(const code of ['HOTEL_BROWSER_SETUP_REQUIRED','HOTEL_BROWSER_BUILD_REQUIRED','HOTEL_BROWSER_UPDATE_REQUIRED'] as const){
  const message=new HotelError(code).message;
  for(const flag of ['--build SHA256','--worker <PersonalAssistantWorker.app>','--worker-sha256 <sha256 of its Contents/Resources/worker/entry.js>'])assert.ok(message.includes(flag),`${code} ${flag}`);
  assert.doesNotMatch(message,/install\|upgrade/);
 }
});
