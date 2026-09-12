import test from 'node:test';
import assert from 'node:assert/strict';
import {captureScope,validCaptureScope,serializeCaptureScope,scopeCovers,matchesCaptureLeg,matchesCaptureTier,inWindow,compare,tiers,type Window,type Comparison} from '../src/capture-scope.js';
const windows:Window[]=[{start:0,end:1439},{start:0,end:0},{start:1439,end:1439},{start:960,end:1080},{start:1020,end:1022},{start:1380,end:60},{start:1439,end:0},{start:1,end:0},{start:20,end:19}];
test('capture windows match local predicates for every minute; containment includes overnight and equal-minute bounds',()=>{
 for(const a of windows){const scope=captureScope({outboundDeparture:a});
  for(let minute=0;minute<1440;minute++){
   const clock=String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
   assert.equal(matchesCaptureLeg(scope,'outbound',{departureTime:clock,arrivalTime:'23:59',durationMinutes:120,stops:0}),inWindow(minute,a));
  }
  for(const b of windows){let subset=true;for(let minute=0;minute<1440;minute++)if(inWindow(minute,b)&&!inWindow(minute,a))subset=false;
   assert.equal(scopeCovers(scope,captureScope({outboundDeparture:b})),subset,JSON.stringify({a,b}));
  }
 }
});
test('stop comparisons, tier comparisons and duration retain inclusive boundary semantics',()=>{
 for(const op of ['=','>=','<=','>','<'] as const){
  for(const value of [0,1,2,Number.MAX_SAFE_INTEGER]){const c:Comparison={op,value},scope=captureScope({stops:c});
   for(const stops of [0,1,2,3,Number.MAX_SAFE_INTEGER])assert.equal(matchesCaptureLeg(scope,'outbound',{departureTime:'17:00',arrivalTime:'19:00',durationMinutes:120,stops}),compare(stops,c));
  }
  for(const value of tiers)for(const tier of tiers)assert.equal(matchesCaptureTier(captureScope({product:{op,value}}),tier),compare(tiers.indexOf(tier),{op,value:tiers.indexOf(value)}));
 }
 assert.ok(scopeCovers(captureScope({stops:{op:'<=',value:1}}),captureScope({stops:{op:'=',value:0}})));
 assert.equal(scopeCovers(captureScope({stops:{op:'=',value:0}}),captureScope({stops:{op:'<=',value:1}})),false);
 assert.equal(scopeCovers(captureScope({maxDuration:120}),captureScope({maxDuration:121})),false);
 assert.ok(scopeCovers(captureScope({maxDuration:120}),captureScope({maxDuration:119})));
 assert.equal(matchesCaptureLeg({maxDuration:119},'return',{departureTime:'17:00',arrivalTime:'19:00',durationMinutes:120,stops:0}),false);
});
test('scope serialization is canonical and malformed coverage always misses',()=>{
 assert.equal(serializeCaptureScope({tiers:['Main'],stops:[0,1]}),serializeCaptureScope({stops:[0,1],tiers:['Main']}));
 assert.equal(captureScope({product:{op:'>=',value:'Saver'},stops:{op:'>=',value:0}}),undefined);
 for(const v of [null,{},[],{outboundDeparture:[[0,1439]]},{outboundDeparture:[[5,4]]},{outboundDeparture:[[0,4],[5,7]]},{outboundDeparture:[[0,1],[3,4],[6,7]]},{outboundDeparture:undefined},{stops:[0,null]},{stops:[2,1]},{stops:[0,1.5]},{tiers:['Main','Saver']},{tiers:['Saver','Main','First']},{tiers:['Other']},{maxDuration:-1},{private:'data'}]){
  assert.equal(validCaptureScope(v),false,JSON.stringify(v));assert.equal(scopeCovers(v,undefined),false);assert.equal(scopeCovers(undefined,v),false);
 }
 assert.ok(validCaptureScope({tiers:[]}));assert.ok(validCaptureScope({stops:[1,0]}));assert.ok(scopeCovers(undefined,undefined));
});
