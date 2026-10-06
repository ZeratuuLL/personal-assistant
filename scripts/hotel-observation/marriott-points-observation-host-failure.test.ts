import test from 'node:test';
import assert from 'node:assert/strict';
import {pointsObservationFailure} from './marriott-points-observation-host-failure.js';

test('disconnected active observation waits one ten-second cleanup grace and retains first failure',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const errors:Error[]=[],calls:string[]=[];
 const gate=pointsObservationFailure({active:()=>true,cancel:()=>{calls.push('cancel');throw Error('closed');},reject:e=>errors.push(e)});
 gate.fail('disconnected; cleanup unconfirmed');t.mock.timers.tick(9000);gate.fail('later malformed message');
 assert.equal(errors.length,0);t.mock.timers.tick(999);assert.equal(errors.length,0);t.mock.timers.tick(1);
 assert.deepEqual(calls,['cancel']);assert.deepEqual(errors.map(e=>e.message),['disconnected; cleanup unconfirmed']);
 gate.acknowledge(true);t.mock.timers.tick(10000);assert.equal(errors.length,1);gate.dispose();
});
test('trusted late cleanup acknowledgement ends grace but cannot turn failure into success',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const errors:Error[]=[],calls:string[]=[];
 const gate=pointsObservationFailure({active:()=>true,cancel:()=>calls.push('cancel'),reject:e=>errors.push(e)});
 assert.equal(gate.acknowledge(true),false);gate.fail('invalid result; cleanup unconfirmed');
 assert.equal(gate.acknowledge(false),true);assert.equal(errors.length,0);
 assert.equal(gate.acknowledge(true),true);assert.deepEqual(errors.map(e=>e.message),['invalid result; cleanup unconfirmed']);
 t.mock.timers.tick(10000);assert.equal(errors.length,1);assert.deepEqual(calls,['cancel']);gate.dispose();
});
test('pre-request failure ends immediately and disposal suppresses pending cleanup callbacks',t=>{
 t.mock.timers.enable({apis:['setTimeout']});let cancelled=0;const errors:Error[]=[];
 const first=pointsObservationFailure({active:()=>false,cancel:()=>cancelled++,reject:e=>errors.push(e)});
 first.fail('no operation');assert.equal(errors.length,1);assert.equal(cancelled,0);first.dispose();
 const second=pointsObservationFailure({active:()=>true,cancel:()=>cancelled++,reject:e=>errors.push(e)});
 second.fail('cancelled');second.dispose();second.acknowledge(true);t.mock.timers.tick(10000);assert.equal(errors.length,1);assert.equal(cancelled,1);
});
