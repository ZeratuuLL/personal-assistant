import {validAlaskaSearchFailureDiagnostic,type AlaskaSearchStage,type AlaskaSearchFailureDiagnostic} from './alaska-search-diagnostic.js';
import {AccountTab,AccountTabError,pause} from './account-tabs.js';
import type {FlightPort} from './port.js';
import {alaskaDriver,runAccountFlow} from './account-flow.js';
import type {AlaskaCapture,AlaskaCaptureKind,AlaskaPageInput,AlaskaPageInputs,AlaskaPageResult,AlaskaPageStep,AlaskaStepOutcome} from '../providers/alaska/protocol.js';
import {type AlaskaDateCategory,validAlaskaAirportObservation,type AlaskaAirportFacts,type AlaskaAirportGuard,validAlaskaResultsData,validAlaskaResultsWaiting,validAlaskaDateObservation,alaskaCaptureFits,validAlaskaSearchRequest,validAlaskaSearchResult,type AlaskaFare,type AlaskaOptionState,type AlaskaPassengerCounts,type AlaskaSearchFailure,type AlaskaSearchRequest,type AlaskaSearchResult} from '../providers/alaska/protocol.js';
import {alaskaAbsentFlightStep,alaskaContinueControl,alaskaFareSelectBudgetMs,alaskaNextOptionChange,alaskaNextPassengerAdjustment,alaskaOptionTargets,alaskaPassengerBudgetMs,alaskaPassengerTargets} from '../page-policy/alaska-search.js';
import type {AlaskaDateReveal} from './operation-observation.js';

class SearchFailure extends Error {constructor(readonly reason:AlaskaSearchFailure){super(reason);}}
const display=(iso:string)=>`${iso.slice(5,7)}/${iso.slice(8,10)}/${iso.slice(0,4)}`;
// One Alaska search in a tab this workflow opens. The account is checked against
// the proofs first; then the form is filled as the person would, and the responses
// the page itself receives are returned. The tab is closed at every ending.
export async function performAlaskaSearch(request:AlaskaSearchRequest,port:FlightPort,signal:AbortSignal,timeout=120000,onFailure?:(failure:AlaskaSearchFailureDiagnostic)=>void,onDateReveal?:(value:AlaskaDateReveal)=>void):Promise<AlaskaSearchResult> {
 let stage:AlaskaSearchStage='request-validation';
 let airportFacts:AlaskaAirportFacts|undefined;
 let airportGuard:AlaskaAirportGuard|undefined;
 let dateCategory:AlaskaDateCategory|undefined;
 let dateStage:AlaskaSearchStage='dates';
 let dateReveal:AlaskaDateReveal|undefined;
 let airportField:'origin'|'destination'|undefined;
 const execute=async():Promise<AlaskaSearchResult>=>{
 // The legacy port flow has no signed-out mode (only flight lanes do, route-search.ts).
 if(!validAlaskaSearchRequest(request)||request.expected===null)return {status:'search-error',reason:'page-unrecognized'};
 const controller=new AbortController(),cancel=()=>controller.abort();signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
 let timedOut=false;const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeout);
 let tab:AccountTab|undefined;
 try{
  stage='tab-open';
  tab=await AccountTab.open(port,'alaska',controller.signal,'alaska-search-observer');const owned=tab;
  const check={action:'check' as const,source:'alaska' as const,profile:request.profile,expected:request.expected,...(request.secondaryExpected?{secondaryExpected:request.secondaryExpected}:{})};
  stage='account-check';
  const account=await runAccountFlow(check,alaskaDriver(owned,check,controller.signal,undefined,()=>{}),controller.signal);
  if(account.status!=='authenticated')return {status:'account-required',account:{status:account.status,stage:account.stage,lastPageState:account.lastPageState}};
  // Each page call is one observation or one guarded action; this flow decides
  // every next step from the local policy.
  const run=async<S extends AlaskaPageStep>(step:S,input:AlaskaPageInputs[S],within?:()=>void):Promise<AlaskaPageResult>=>{
   if(step==='dates')dateReveal=undefined;
   airportFacts=undefined;airportGuard=undefined;dateCategory=undefined;stage=step;within?.();await owned.ready(10000);stage=step;within?.();
   const result=await owned.run('alaska-search-page',step,input as AlaskaPageInput);
   if(step==='pick-airport'&&validAlaskaAirportObservation(result)){airportFacts=result.diagnostic;within?.();if(result.state==='unrecognized')airportGuard=result.guard;return result.state;}
   if(step==='dates'&&validAlaskaDateObservation(result)){
    stage=dateStage=`dates-${result.diagnostic}`;
    if(result.diagnostic==='reveal')dateReveal=result.state==='unrecognized'?'dates-reveal-refused':'dates-reveal-pending';
    within?.();if(result.state==='unrecognized'&&request.query.returnDate===null)dateCategory=result.category;return result.state;
   }
   within?.();
   return result;
  };
  const until=async<S extends AlaskaPageStep>(step:S,input:AlaskaPageInputs[S],limit=10000,accept:readonly AlaskaStepOutcome[]=['done']):Promise<AlaskaStepOutcome>=>{
   const end=Date.now()+limit;
   const within=step==='pick-airport'||step==='dates'?()=>{
    if(controller.signal.aborted)throw new AccountTabError('cancelled');
    if(Date.now()>=end){if(step==='dates')stage=dateStage;else if(airportField)stage=`pick-airport-${airportField}-no-match`;throw new SearchFailure('page-unrecognized');}
   }:undefined;
   for(;;){
    within?.();const result=await run(step,input,within);
    if((accept as readonly unknown[]).includes(result))return result as AlaskaStepOutcome;
    if(result!=='pending'){
     if(result==='unrecognized'&&airportField){
      if(step==='airport')stage=`airport-${airportField}-control-refused`;
      else if(step==='pick-airport')stage=`pick-airport-${airportField}-ambiguous`;
     }
     throw new SearchFailure(result==='unavailable'?'selection-unavailable':'page-unrecognized');
    }
    if(Date.now()>=end){
     if(step==='pick-airport'&&airportField)stage=`pick-airport-${airportField}-no-match`;
     throw new SearchFailure('page-unrecognized');
    }
    await pause(250,controller.signal);
   }
  };
  // Observe, then make the single change the policy names, until none remains.
  // A 'stale' refusal clicked nothing, so the next observation decides again.
  const settle=async<F,S extends 'adjust-passenger'|'set-option'>(observe:'passenger-counts'|'option-state',act:S,next:(facts:F)=>AlaskaPageInputs[S]|null,limit:number)=>{
   const end=Date.now()+limit;
   for(;;){
    const facts=await run(observe,{});
    if(typeof facts!=='object')throw new SearchFailure('page-unrecognized');
    const change=next(facts as F);
    if(!change)return;
    if(Date.now()>=end)throw new SearchFailure('page-unrecognized');
    const acted=await run(act,change);
    if(acted!=='done'&&acted!=='stale')throw new SearchFailure('page-unrecognized');
    await pause(250,controller.signal);
   }
  };
  const {query}=request;
  await until('trip',{roundTrip:query.returnDate!==null});
  for(const [field,code] of [['From',query.origin],['To',query.destination]] as const){
   airportField=field==='From'?'origin':'destination';
   await until('airport',{field,code});await until('pick-airport',{code});
  }
  await until('dates',{dates:[display(query.depart),...(query.returnDate?[display(query.returnDate)]:[])]});
  await until('open-passengers',{});
  const passengers=alaskaPassengerTargets(query);
  await settle('passenger-counts','adjust-passenger',(counts:AlaskaPassengerCounts)=>alaskaNextPassengerAdjustment(counts,passengers),alaskaPassengerBudgetMs);
  await until('close-passengers',{});
  const options=alaskaOptionTargets(query);
  await settle('option-state','set-option',(state:AlaskaOptionState)=>alaskaNextOptionChange(state,options),10000);
  await until('submit',{});
  const capture=async(kind:AlaskaCaptureKind,fallback:boolean):Promise<string>=>{
   const end=Date.now()+60000;let fallbackAt=Date.now()+5000;
   let waitingStage:AlaskaSearchStage|undefined;
   const withinCapture=()=>{if(Date.now()>=end){stage=waitingStage??'results-observer';throw new SearchFailure('timed-out');}};
   for(;;){
    withinCapture();stage='results-observer';
    const records=await owned.run('alaska-search-observer','alaska','read',kind) as AlaskaCapture[];
    withinCapture();
    let found:AlaskaCapture|{status:number;text:string}|null|undefined=records.at(-1);
    if(!found&&fallback&&Date.now()>=fallbackAt){
     withinCapture();stage='results-fallback';const observed=await owned.run('alaska-results-data');
     withinCapture();
     if(!validAlaskaResultsData(observed))throw new SearchFailure('page-unrecognized');
     if(observed===null)waitingStage=undefined; // Legacy null proves no particular route.
     else if(validAlaskaResultsWaiting(observed))waitingStage=observed.route==='search-form'?'results-form':'results-route-other';
     else{fallbackAt=Infinity;waitingStage=undefined;found=observed;}
     // Waiting performed no request. Only the actual attempt spends the single
     // fallback; thrown/uncertain calls leave this flow immediately, never retry.
     stage=waitingStage??'results-fallback';
    }
    if(found){
     if(found.status===429)throw new SearchFailure('rate-limited');
     if(found.status===403)throw new SearchFailure('forbidden');
     if(found.status===0)throw new SearchFailure('network-error');
     if(found.status!==200||!found.text)throw new SearchFailure('page-unrecognized');
     return found.text;
    }
    withinCapture();await pause(500,controller.signal);withinCapture();
    stage='results-observer';await owned.ready(Math.min(10000,end-Date.now()));withinCapture();
   }
  };
  const results=await capture('results',true);
  let returns:string|null=null;
  if(query.outboundFlight){
   const fare=query.outboundFare as AlaskaFare;
   for(let expansions=0;;expansions++){
    if(await until('select-fare',{flight:query.outboundFlight,fare},alaskaFareSelectBudgetMs,['done','absent'])==='done')break;
    const next=alaskaAbsentFlightStep(expansions);
    if(next.action==='fail')throw new SearchFailure(next.reason);
    const shown=await run('show-more-results',{});
    if(shown!=='done')throw new SearchFailure(shown==='unavailable'?'selection-unavailable':'page-unrecognized');
    await pause(500,controller.signal);
   }
   // Saver has its own acknowledgement; Main and Premium may offer an upsell.
   // Continue only with the requested product; never select a return.
   const end=Date.now()+60000;let continued=false;
   for(;;){
    stage='returns-observer';
    const records=await owned.run('alaska-search-observer','alaska','read','returns') as AlaskaCapture[];
    if(records.length){
     const last=records.at(-1)!;
     if(last.status===429)throw new SearchFailure('rate-limited');
     if(last.status===403)throw new SearchFailure('forbidden');
     if(last.status!==200||!last.text)throw new SearchFailure('page-unrecognized');
     returns=last.text;break;
    }
    if(Date.now()>=end)throw new SearchFailure('timed-out');
    // The acknowledgement is clicked at most once.
    if(!continued&&await run('continue-fare',{control:alaskaContinueControl(fare)})==='done')continued=true;
    await pause(500,controller.signal);
   }
  }
  stage='capture-limit';
  if(!alaskaCaptureFits(results,returns))return {status:'search-error',reason:'page-unrecognized'};
  return {status:'captured',data:{results,returns}};
 }catch(error){
  if(timedOut)return {status:'search-error',reason:'timed-out'};
  if(error instanceof SearchFailure)return {status:'search-error',reason:error.reason};
  if(error instanceof AccountTabError){
   const reason:AlaskaSearchFailure=error.reason==='cancelled'?'cancelled':error.reason==='network-error'?'network-error':
    error.reason==='browser-required'||error.reason==='permission-required'?'browser-required':error.reason==='ready-timeout'?'timed-out':'page-unrecognized';
   return {status:'search-error',reason};
  }
  return {status:'search-error',reason:'page-unrecognized'};
 }finally{
  clearTimeout(timer);signal.removeEventListener('abort',cancel);
  try{await tab?.close();}catch{}
 }
 };
 const result=await execute();
 // Cleanup has settled. Only this terminal, validated search failure is reported.
 if(validAlaskaSearchResult(result)&&result.status==='search-error'){
  const base={stage,reason:result.reason},observed={...base,...(airportFacts?{airport:airportFacts}:{}),...(airportGuard?{guard:airportGuard}:{}),...(dateCategory?{dateCategory}:{})};
  const failure=validAlaskaSearchFailureDiagnostic(observed)?observed:base;
  if(validAlaskaSearchFailureDiagnostic(failure))try{void Promise.resolve(onFailure?.(failure)).catch(()=>{});}catch{/* Diagnostics never change the result. */}
  if((stage as AlaskaSearchStage)==='dates-reveal'&&result.reason==='page-unrecognized'&&dateReveal)try{onDateReveal?.(dateReveal);}catch{/* Buffering is optional and never changes the result. */}
 }
 return result;
}
