import test from 'node:test';import assert from 'node:assert/strict';
import {alaskaAbsentFlightStep,alaskaContinueControl,alaskaExpansionLimit,alaskaFareSelectBudgetMs,alaskaNextOptionChange,alaskaNextPassengerAdjustment,alaskaOptionTargets,alaskaPassengerBudgetMs,alaskaPassengerTargets} from '../src/page-policy/alaska-search.js';
import {alaskaFares,type AlaskaOptionState,type AlaskaPassengerCounts} from '../src/providers/alaska/protocol.js';

// Drives a counter form with the policy, one click per observation, as the
// local flow will: observe, ask the policy, act only if the count is still `from`.
function drivePassengers(start:AlaskaPassengerCounts,targets:AlaskaPassengerCounts){
 const form={...start},clicks:string[]=[];
 for(let step=0;step<50;step++){
  const next=alaskaNextPassengerAdjustment({...form},targets);
  if(!next)return {form,clicks};
  assert.equal(form[next.passenger],next.from);
  form[next.passenger]+=next.direction==='increase'?1:-1;clicks.push(`${next.passenger}${next.direction==='increase'?'+':'-'}`);
 }
 throw new Error('passenger policy did not converge');
}

test('Alaska passenger targets request the query counts and never a lap infant',()=>{
 assert.deepEqual(alaskaPassengerTargets({adults:3,children:2}),{adults:3,children:2,lapInfants:0});
 assert.equal(alaskaPassengerBudgetMs,15000);
});

test('Alaska passenger policy adjusts adults, then children, then lap infants, one click at a time',()=>{
 const targets=alaskaPassengerTargets({adults:2,children:1});
 assert.deepEqual(drivePassengers({adults:1,children:0,lapInfants:1},targets),{form:targets,clicks:['adults+','children+','lapInfants-']});
 assert.deepEqual(drivePassengers({adults:4,children:3,lapInfants:0},targets),{form:targets,clicks:['adults-','adults-','children-','children-']});
 assert.equal(alaskaNextPassengerAdjustment(targets,targets),null);
 // The click carries the observed count so a stale page refuses it.
 assert.deepEqual(alaskaNextPassengerAdjustment({adults:2,children:3,lapInfants:0},targets),{passenger:'children',direction:'decrease',from:3});
 // Every valid query reaches its targets from the form default of one adult.
 for(let adults=1;adults<=7;adults++)for(let children=0;children<=6;children++){
  const goal=alaskaPassengerTargets({adults,children});
  const {form,clicks}=drivePassengers({adults:1,children:0,lapInfants:0},goal);
  assert.deepEqual(form,goal);assert.equal(clicks.length,adults-1+children);
 }
});

test('Alaska option policy sets points as requested, then turns flexible dates off',()=>{
 assert.deepEqual(alaskaOptionTargets({points:true}),{points:true,flexibleDates:false});
 assert.deepEqual(alaskaOptionTargets({points:false}),{points:false,flexibleDates:false});
 const drive=(start:AlaskaOptionState,points:boolean)=>{
  const state={...start},changes:string[]=[];
  for(let next=alaskaNextOptionChange(state,alaskaOptionTargets({points}));next;next=alaskaNextOptionChange(state,alaskaOptionTargets({points}))){
   assert.notEqual(state[next.option],next.checked);state[next.option]=next.checked;changes.push(`${next.option}=${next.checked}`);
   assert.ok(changes.length<=2);
  }
  return {state,changes};
 };
 assert.deepEqual(drive({points:false,flexibleDates:true},true),{state:{points:true,flexibleDates:false},changes:['points=true','flexibleDates=false']});
 assert.deepEqual(drive({points:true,flexibleDates:false},false),{state:{points:false,flexibleDates:false},changes:['points=false']});
 assert.deepEqual(drive({points:true,flexibleDates:false},true).changes,[]);
});

test('Alaska absent flights expand the list up to the cap, then fail without clicking',()=>{
 assert.equal(alaskaExpansionLimit,100);assert.equal(alaskaFareSelectBudgetMs,30000);
 // Drives a result list that lists the flight after `appearsAfter` expansions.
 const select=(appearsAfter:number)=>{
  let expansions=0;
  for(;;){
   if(expansions>=appearsAfter)return {outcome:'selected',expansions};
   const step=alaskaAbsentFlightStep(expansions);
   if(step.action==='fail')return {outcome:step.reason,expansions};
   expansions++;
  }
 };
 assert.deepEqual(select(0),{outcome:'selected',expansions:0});
 assert.deepEqual(select(3),{outcome:'selected',expansions:3});
 assert.deepEqual(select(100),{outcome:'selected',expansions:100});
 assert.deepEqual(select(101),{outcome:'selection-unavailable',expansions:100});
 assert.deepEqual(select(Infinity),{outcome:'selection-unavailable',expansions:100});
});

test('Alaska continue control is Saver only for Saver and flights for every other fare',()=>{
 assert.deepEqual(Object.fromEntries(alaskaFares.map(f=>[f,alaskaContinueControl(f)])),{Saver:'saver',Main:'flights',Premium:'flights',First:'flights'});
});
