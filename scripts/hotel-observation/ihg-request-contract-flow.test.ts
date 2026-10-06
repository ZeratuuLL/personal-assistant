import test from 'node:test';
import assert from 'node:assert/strict';
import {performIhgRequestContractObservation,validIhgRequestContractRequest,validIhgRequestContractResult,type IhgRequestContractFlowApi,type IhgRequestContractPin} from './ihg-request-contract-flow.js';
import type {IhgNativeOffersScope,IhgRequestContractRequest,IhgRequestContractSnapshot} from '../../packages/browser-extension/src/hotel/ihg-request-contract-protocol.js';
import {HotelFlowError} from '../../packages/browser-extension/src/hotel/tabs.js';

const request:IhgRequestContractRequest={source:'ihg',profile:'lifeng_wei',nonce:'0123456789abcdef0123456789abcdef',mode:'observe',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:{destination:'Miami, Florida',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rooms:1,children:0,currency:'USD'}};
const verdict=(endpoint:'hotel-info'|'offers',state:'watching'|'stopped')=>({endpoint,observed:true,duplicate:false,malformed:false,redirected:false,responseStatusClass:'2xx' as const,method:'GET' as const,originClass:'same-site-cross-origin' as const,credentialsMode:'include' as const,fields:{queryDerived:1,constantEnum:0,catalogCode:0,opaque:0,absent:0},headers:{standard:0,pageConstant:0,sessionToken:0,unknown:0},graphql:{operationName:'absent' as const,document:'absent' as const,persistedHash:'absent' as const},fieldInventory:{allowlisted:['adults'],safeOther:[],otherCount:0},headerInventory:{allowlisted:[],safeOther:[],otherCount:0},catalogChain:'not-required' as const,unexpectedFieldCount:0,unexpectedHeaderCount:0,queryDerivable:true,authClass:'cookie' as const,admitted:true,state});
const snapshot=(state:'watching'|'stopped'):IhgRequestContractSnapshot=>{const a=verdict('hotel-info',state),b=verdict('offers',state);delete (a as unknown as Record<string,unknown>).state;delete (b as unknown as Record<string,unknown>).state;return {state,observations:[a,b],unexpectedMatchingRequests:0,closed:false};};
function fixture(overrides:Partial<IhgRequestContractFlowApi>={}){
 const calls:string[]=[];const pin:IhgRequestContractPin={tabId:7,windowId:3,documentId:'initial-document',href:'https://www.ihg.com/hotels/us/en/reservation',priorActiveTabId:5};let proofs=0;
 const api:IhgRequestContractFlowApi={
  acquire:async()=>{calls.push('acquire');return pin;},prove:async()=>{calls.push(++proofs===1?'prove-initial':'prove-final');return'authenticated';},register:async()=>{calls.push('register');},arm:async(_pin,activeRequest,_signal,report)=>{calls.push('arm');report({settle:'pending'});if(activeRequest.mode==='observe')report({settle:'ready',directTargetArmed:true});else report({settle:'ready',lastAction:'verify',form:{status:'ready',reason:'none',readiness:{destination:true,checkIn:true,checkOut:true,guests:true,bestAvailable:true,submit:true},calendarAdvances:{checkIn:1,checkOut:1},resolvedDestinationPresent:true}});},activate:async()=>{calls.push('activate');},submit:async()=>{calls.push('submit');},read:async()=>{calls.push('read');return snapshot('watching');},stop:async()=>{calls.push('stop');return snapshot('stopped');},unregister:async()=>{calls.push('unregister');},activeTab:async()=>{calls.push('active');return 7;},priorAvailable:async()=>{calls.push('prior');return true;},restore:async()=>{calls.push('restore');},close:async()=>{calls.push('close');},...overrides};
 return {api,calls};
}

test('stops and unregisters the results observer before final account proof',async()=>{
 const f=fixture(),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);
 assert.equal(validIhgRequestContractResult(result,request),true);assert.equal(result.outcome,'observed');assert.equal(result.cleanupComplete,true);
 assert.deepEqual(f.calls,['acquire','prove-initial','register','arm','activate','submit','read','stop','unregister','active','prior','restore','prove-final','close']);
 assert.ok(f.calls.indexOf('restore')<f.calls.indexOf('prove-final'));
});

test('form-only probes registration before arming and performs no activation or submission',async()=>{const formRequest={...request,mode:'form-only' as const},f=fixture(),result=await performIhgRequestContractObservation(formRequest,f.api,new AbortController().signal);assert.equal(result.outcome,'prepared');assert.equal(result.phase,'completed');assert.equal(result.snapshot,null);assert.deepEqual(f.calls,['acquire','prove-initial','register','unregister','arm','close']);assert.deepEqual(result.preparation,{registration:'probe-complete',settle:'ready',directTargetArmed:false,lastAction:'verify',failure:'none',form:{status:'ready',reason:'none',readiness:{destination:true,checkIn:true,checkOut:true,guests:true,bestAvailable:true,submit:true},calendarAdvances:{checkIn:1,checkOut:1},resolvedDestinationPresent:true}});assert.equal(result.cleanup.restoration,'not-activated');assert.equal(result.cleanupComplete,true);assert.equal(validIhgRequestContractResult(result,formRequest),true);});

test('HotelFlowError timeout maps to timeout at the current form phase',async()=>{const f=fixture({arm:async(_pin,_request,_signal,report)=>{f.calls.push('arm-timeout');report({settle:'pending'});throw new HotelFlowError('timeout');}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);assert.equal(result.outcome,'timeout');assert.equal(result.phase,'form');assert.equal(result.preparation.failure,'timeout');assert.equal(result.preparation.settle,'pending');assert.equal(result.cleanupComplete,true);assert.equal(validIhgRequestContractResult(result,request),true);});

test('account failure stops before registration and still closes the owned tab',async()=>{
 const f=fixture({prove:async()=>{f.calls.push('prove-signed-out');return'signed-out';}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);
 assert.equal(result.outcome,'signed-out');assert.equal(result.snapshot,null);assert.equal(result.cleanupComplete,true);assert.deepEqual(f.calls,['acquire','prove-signed-out','close']);
});

test('document replacement/read failure remains closed and unregisters authoritatively',async()=>{
 const f=fixture({read:async()=>{f.calls.push('read-changed');throw Error('private page failure');}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);
 assert.equal(result.outcome,'site-changed');assert.equal(result.cleanupComplete,true);assert.equal(result.snapshot,null);assert.ok(f.calls.includes('unregister'));assert.equal(validIhgRequestContractResult(result,request),true);
});

test('a partial read is stopped and retained as an incomplete observation',async()=>{const partial=snapshot('watching');partial.observations[1]={...partial.observations[1]!,observed:false,responseStatusClass:'pending',method:'OTHER',originClass:null,credentialsMode:'unknown',fields:{queryDerived:0,constantEnum:0,catalogCode:0,opaque:0,absent:0},fieldInventory:{allowlisted:[],safeOther:[],otherCount:0},queryDerivable:false,authClass:'none',admitted:false};const stopped=structuredClone(partial);stopped.state='stopped';const f=fixture({read:async()=>{f.calls.push('read-partial');return partial;},stop:async()=>{f.calls.push('stop-partial');return stopped;}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);assert.equal(result.outcome,'incomplete');assert.deepEqual(result.snapshot,stopped);assert.ok(f.calls.indexOf('stop-partial')<f.calls.indexOf('prove-final'));assert.equal(validIhgRequestContractResult(result,request),true);});

test('user tab switch is preserved and never restored over',async()=>{
 const f=fixture({activeTab:async()=>{f.calls.push('active-other');return 99;}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);
 assert.equal(result.cleanup.restoration,'user-switched');assert.equal(f.calls.includes('restore'),false);assert.equal(result.cleanupComplete,true);
});
test('disappeared prior tab is reported without a restore attempt',async()=>{const f=fixture({priorAvailable:async()=>{f.calls.push('prior-missing');return false;}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);assert.equal(result.cleanup.restoration,'prior-tab-unavailable');assert.equal(f.calls.includes('restore'),false);assert.equal(result.cleanupComplete,true);});

test('known prior-tab restore failure is cleanup failure, not prior-unavailable',async()=>{
 const f=fixture({restore:async()=>{f.calls.push('restore-failed');throw Error('restore failed');}}),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);
 assert.equal(result.outcome,'cleanup-failed');assert.equal(result.cleanup.restoration,'restore-failed');assert.equal(result.cleanupComplete,false);assert.equal(result.snapshot,null);assert.equal(validIhgRequestContractResult(result,request),true);
});

test('unregister or stop failure takes cleanup precedence and discards evidence',async()=>{
 for(const [name,override] of [['unregister',{unregister:async()=>{throw Error('unregister failed');}}],['stop',{stop:async()=>{throw Error('stop failed');}}]] as const){
  const f=fixture(override),result=await performIhgRequestContractObservation(request,f.api,new AbortController().signal);assert.equal(result.outcome,'cleanup-failed',name);assert.equal(result.cleanupComplete,false,name);assert.equal(result.snapshot,null,name);
 }
});

// Native-two-room developer mode: the site's own form submit, landing and room page.
const nativeRequest:IhgRequestContractRequest={...request,mode:'native-two-room',query:{destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-27',adults:3,rooms:2,children:0,currency:'USD'}};
const landed={path:'results' as const,dates:'match' as const,rooms:'two' as const,adults:'matches-input' as const,children:'zero' as const};
const projected=():IhgNativeOffersScope=>({request:{state:'parsed',products:'1',quantity:{one:0,two:1,other:0},adults:{matchesInput:1,matchesInputTimesRooms:0,other:0},children:'zero'},response:{state:'projected',hotels:'1',offers:2,truncated:false,rewardSkipped:0,quantity:{one:0,two:2,other:0,absent:0},adults:{matchesInput:2,matchesInputTimesRooms:0,other:0,absent:0},frequency:{perNight:2,other:0,absent:0},method:{perProduct:2,other:0,absent:0},stay:{averageTimesNights:0,averageTimesNightsTimesRooms:2,other:0,absent:0},taxDifference:{nights:0,nightsTimesRooms:2,other:0,absent:0},totalRateKeys:{allowlisted:['amountAfterTax','average'],otherCount:0}}});
const roomSnapshot=(state:'watching'|'stopped',offersObserved=true):IhgRequestContractSnapshot=>{const base=snapshot(state),idle={...base.observations[0]!,observed:false,responseStatusClass:'pending' as const,method:'OTHER' as const,originClass:null,credentialsMode:'unknown' as const,fields:{queryDerived:0,constantEnum:0,catalogCode:0,opaque:0,absent:0},fieldInventory:{allowlisted:[],safeOther:[],otherCount:0},queryDerivable:false,authClass:'none' as const,admitted:false};return {...base,observations:[idle,offersObserved?{...base.observations[1]!,method:'POST' as const}:{...idle,endpoint:'offers' as const}]};};
function nativeFixture(overrides:Partial<IhgRequestContractFlowApi>={}){
 const f=fixture({read:async()=>{f.calls.push('read');return roomSnapshot('watching');},stop:async()=>{f.calls.push('stop');return roomSnapshot('stopped');},
  landing:async()=>{f.calls.push('landing');return {state:'landed',classes:landed};},anchor:async()=>{f.calls.push('anchor');return'selected';},room:async()=>{f.calls.push('room');},scope:async()=>{f.calls.push('scope');return projected();},...overrides});
 return f;
}
test('native-two-room submits once without activation and proves the account only after observer teardown',async()=>{
 const f=nativeFixture(),result=await performIhgRequestContractObservation(nativeRequest,f.api,new AbortController().signal);
 assert.equal(validIhgRequestContractResult(result,nativeRequest),true,JSON.stringify(result));assert.equal(result.outcome,'observed');assert.equal(result.phase,'completed');assert.equal(result.cleanupComplete,true);
 assert.deepEqual(f.calls,['acquire','prove-initial','register','arm','submit','landing','anchor','room','read','scope','stop','unregister','prove-final','close']);
 assert.equal(f.calls.includes('activate'),false);assert.equal(f.calls.includes('restore'),false);assert.equal(result.cleanup.restoration,'not-activated');
 assert.deepEqual(result.nativeTwoRoom,{landing:{state:'landed',classes:landed},anchor:'selected',roomPage:'offers-observed',scope:projected()});
 assert.doesNotMatch(JSON.stringify(result),/Miami|2026-11|lifeng|https?:/);
 // Old modes still refuse the two-room shape, and the native mode refuses one room.
 assert.equal(validIhgRequestContractRequest({...nativeRequest,mode:'observe'}),false);assert.equal(validIhgRequestContractRequest({...nativeRequest,mode:'form-only'}),false);assert.equal(validIhgRequestContractRequest({...request,mode:'native-two-room'}),false);
});
test('native-two-room landing mismatch or no navigation is finite incomplete evidence with no capture',async()=>{
 for(const [state,classes] of [['mismatch',{...landed,adults:'other' as const}],['mismatch',{...landed,rooms:'other' as const}],['not-navigated',null]] as const){
  const f=nativeFixture({landing:async()=>{f.calls.push('landing');return {state,classes};}}),result=await performIhgRequestContractObservation(nativeRequest,f.api,new AbortController().signal);
  assert.equal(validIhgRequestContractResult(result,nativeRequest),true,state);assert.equal(result.outcome,'incomplete',state);assert.equal(result.snapshot,null);
  assert.deepEqual(result.nativeTwoRoom,{landing:{state,classes},anchor:'not-reached',roomPage:'not-reached',scope:null});
  for(const call of ['anchor','room','read','scope','activate'])assert.equal(f.calls.includes(call),false,call);
  assert.ok(f.calls.indexOf('unregister')<f.calls.indexOf('prove-final'));assert.equal(f.calls.at(-1),'close');
 }
});
test('native-two-room ambiguous or missing room link stops the results observer without a room navigation',async()=>{
 for(const anchor of ['ambiguous','none','changed'] as const){
  const f=nativeFixture({anchor:async()=>{f.calls.push('anchor');return anchor;}}),result=await performIhgRequestContractObservation(nativeRequest,f.api,new AbortController().signal);
  assert.equal(validIhgRequestContractResult(result,nativeRequest),true,anchor);assert.equal(result.outcome,'incomplete');assert.equal(result.snapshot,null);assert.equal(result.nativeTwoRoom?.anchor,anchor);assert.equal(result.nativeTwoRoom?.roomPage,'not-reached');
  assert.equal(f.calls.includes('room'),false);assert.ok(f.calls.indexOf('stop')<f.calls.indexOf('prove-final'));
 }
});
test('a room page without its own offers request is a diagnostic gap, not success, and keeps no scope',async()=>{
 const f=nativeFixture({read:async()=>{f.calls.push('read');return roomSnapshot('watching',false);},stop:async()=>{f.calls.push('stop');return roomSnapshot('stopped',false);}}),result=await performIhgRequestContractObservation(nativeRequest,f.api,new AbortController().signal);
 assert.equal(validIhgRequestContractResult(result,nativeRequest),true);assert.equal(result.outcome,'incomplete');assert.equal(result.nativeTwoRoom?.roomPage,'offers-not-observed');assert.equal(result.nativeTwoRoom?.scope,null);assert.equal(f.calls.includes('scope'),false);
 // An unprojected response is never claimed either.
 const g=nativeFixture({scope:async()=>{g.calls.push('scope');const value=projected();return {...value,response:{...value.response,state:'too-large',hotels:'0',offers:0,quantity:{one:0,two:0,other:0,absent:0},adults:{matchesInput:0,matchesInputTimesRooms:0,other:0,absent:0},frequency:{perNight:0,other:0,absent:0},method:{perProduct:0,other:0,absent:0},stay:{averageTimesNights:0,averageTimesNightsTimesRooms:0,other:0,absent:0},taxDifference:{nights:0,nightsTimesRooms:0,other:0,absent:0},totalRateKeys:{allowlisted:[],otherCount:0}}};}}),other=await performIhgRequestContractObservation(nativeRequest,g.api,new AbortController().signal);
 assert.equal(other.outcome,'incomplete');assert.equal(other.nativeTwoRoom?.scope,null);assert.equal(validIhgRequestContractResult(other,nativeRequest),true);
});
test('native-two-room cleanup failure, form failure and cancellation withhold every capture',async()=>{
 const broken=nativeFixture({close:async()=>{throw Error('close failed');}}),failed=await performIhgRequestContractObservation(nativeRequest,broken.api,new AbortController().signal);
 assert.equal(failed.outcome,'cleanup-failed');assert.equal(failed.snapshot,null);assert.equal(failed.nativeTwoRoom?.scope,null);assert.equal(validIhgRequestContractResult(failed,nativeRequest),true);
 const form=nativeFixture({arm:async(_pin,_request,_signal,report)=>{form.calls.push('arm');report({settle:'ready',lastAction:'set-guests',form:{status:'pending',reason:'guest-values-unverified',readiness:{destination:true,checkIn:true,checkOut:true,guests:false,bestAvailable:true,submit:false},calendarAdvances:{checkIn:0,checkOut:0},resolvedDestinationPresent:true}});throw new HotelFlowError('site-changed');}}),stopped=await performIhgRequestContractObservation(nativeRequest,form.api,new AbortController().signal);
 assert.equal(stopped.outcome,'site-changed');assert.equal(stopped.preparation.form?.reason,'guest-values-unverified');assert.equal(stopped.nativeTwoRoom?.landing.state,'not-reached');assert.equal(form.calls.includes('submit'),false);assert.equal(validIhgRequestContractResult(stopped,nativeRequest),true);
 const controller=new AbortController(),c=nativeFixture({room:async()=>{c.calls.push('room');controller.abort();throw Error('cancel');}}),cancelled=await performIhgRequestContractObservation(nativeRequest,c.api,controller.signal);
 assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.nativeTwoRoom?.scope,null);assert.ok(c.calls.includes('stop'));assert.ok(c.calls.includes('unregister'));assert.equal(c.calls.at(-1),'close');
});
test('native-two-room result validator refuses activation, false claims and unordered steps',async()=>{
 const good=await performIhgRequestContractObservation(nativeRequest,nativeFixture().api,new AbortController().signal),r=good.nativeTwoRoom!;
 for(const patch of [{cleanup:{...good.cleanup,restoration:'restored'}},{nativeTwoRoom:null},{nativeTwoRoom:{...r,roomPage:'offers-not-observed'}},{nativeTwoRoom:{...r,landing:{state:'mismatch',classes:landed}}},{nativeTwoRoom:{...r,landing:{state:'landed',classes:{...landed,adults:'other'}}}},
  {nativeTwoRoom:{...r,anchor:'none'}},{nativeTwoRoom:{...r,scope:{...r.scope,extra:1}}},{outcome:'incomplete'},{nativeTwoRoom:{...r,landing:{state:'landed',classes:{...landed,raw:'https://www.ihg.com'}}}}])
  assert.equal(validIhgRequestContractResult({...good,...patch},nativeRequest),false,JSON.stringify(patch).slice(0,100));
 const old=await performIhgRequestContractObservation(request,fixture().api,new AbortController().signal);assert.equal(validIhgRequestContractResult({...old,nativeTwoRoom:r},request),false);
});

test('cancellation remains closed and still tears down observer, registration, and tab',async()=>{
 const controller=new AbortController(),f=fixture({submit:async()=>{controller.abort();throw Error('cancel');}}),result=await performIhgRequestContractObservation(request,f.api,controller.signal);
 assert.equal(result.outcome,'cancelled');assert.equal(result.cleanupComplete,true);assert.ok(f.calls.includes('stop'));assert.ok(f.calls.includes('unregister'));assert.ok(f.calls.includes('close'));
});
