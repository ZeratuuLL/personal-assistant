import {matchesCaptureLeg,matchesCaptureTier} from './capture-scope.js';
import {matchUnitedResponse} from './united-flight-candidate.js';
import {selectUnitedPhaseObservation} from './united-flight-selection.js';
import {unitedFlightObserver} from './united-flight-observer.js';
import {compareUnitedFlightObservation,type UnitedResponseComparison,type UnitedComparisonRow} from './united-flight-comparison.js';
import {classifyAccountProofs} from './account-protocol.js';
import {AccountTab,AccountTabError,pause,type TabsApi} from './account-tabs.js';
import {airlineIdentity,accountPage,type PageState} from './account-page.js';
import {initialAccountIdentity,runAccountFlow} from './account-flow.js';
import {unitedSearchPage} from './united-search-page.js';
import {unitedProductTier,unitedProductCabin,validUnitedSearchRequest,validUnitedCapture,unitedCaptureFitsTransport,unitedResultFitsTransport,validUnitedPageResult,unitedProducts,type UnitedSearchRequest,type UnitedSearchResult,type UnitedSearchFailure,type UnitedPageAction,type UnitedPageInput,type UnitedPageResult,type UnitedRow,type UnitedOption,type UnitedCabin,type UnitedTiming,type UnitedCost,type UnitedExecution,type UnitedPending,type UnitedListDiagnostic,unitedExecutionCauses} from './united-search-protocol.js';
class SearchFailure extends Error {constructor(readonly reason:UnitedSearchFailure,readonly pending?:UnitedPending,readonly list?:UnitedListDiagnostic){super(reason);}}
// This operation accepts criteria and an account proof only. Authentication
// recovery stays in the outer ordinary search request, never inside the parser.
export async function performUnitedSearch(request:UnitedSearchRequest,api:TabsApi,signal:AbortSignal,timeout=120000,policy:{useResponse?:boolean;observeTiming?:boolean}={useResponse:false}):Promise<UnitedSearchResult> {
 if(!validUnitedSearchRequest(request))return {status:'search-error',reason:'query-mismatch'};
 const observing=policy.observeTiming===true;
 const scope=request.captureFilters;
 const keepFares=(o:UnitedOption):UnitedOption=>({...o,fares:o.fares.filter(f=>matchesCaptureTier(scope,unitedProductTier(f.product)))});
 const allowedCabin=(c:UnitedCabin)=>(Object.keys(unitedProducts) as (keyof typeof unitedProducts)[]).some(p=>unitedProductCabin(p)===c&&matchesCaptureTier(scope,unitedProductTier(p)));
 const controller=new AbortController(),cancel=()=>controller.abort();signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
 let timedOut=false;const timer=observing?undefined:setTimeout(()=>{timedOut=true;controller.abort();},timeout);
 const started=performance.now(),timings:UnitedTiming[]=[],responseComparison:UnitedResponseComparison[]=[];
 const cost:UnitedCost={calls:0,readyMs:0,runMs:0,pollMs:0};
 const measure=async<T>(key:'readyMs'|'runMs'|'pollMs',work:()=>Promise<T>):Promise<T>=>{
  const began=performance.now();try{return await work();}finally{cost[key]+=performance.now()-began;}
 };
 const costSnapshot=():UnitedCost=>({calls:cost.calls,readyMs:Math.floor(cost.readyMs),runMs:Math.floor(cost.runMs),pollMs:Math.floor(cost.pollMs)});
 const poll=()=>measure('pollMs',()=>pause(150,controller.signal));
 const mark=(stage:UnitedTiming['stage'])=>timings.push({stage,elapsedMs:Math.floor(performance.now()-started)});
 let tab:AccountTab|undefined;let executionStage:UnitedExecution['stage']='account-before';
 try{
  tab=await AccountTab.open(api,'united',controller.signal,request.query.returnDate===null?[airlineIdentity]:[airlineIdentity,unitedFlightObserver]);const owned=tab;
  const check=await runAccountFlow({action:'check',source:'united',profile:request.profile,expected:request.expected,...(request.secondaryExpected?{secondaryExpected:request.secondaryExpected}:{})},{
   identity:()=>initialAccountIdentity(owned,'united',controller.signal),
   page:async action=>{if(action!=='inspect')throw new AccountTabError('contract-unobserved');await owned.ready();return owned.run('ISOLATED',accountPage,'united','inspect') as Promise<PageState>;},
   beforePassword:async()=>{throw new AccountTabError('contract-unobserved');},wait:()=>pause(400,controller.signal),
  },controller.signal);
  if(check.status!=='authenticated')return {status:'account-required',account:{status:check.status,stage:check.stage,lastPageState:check.lastPageState}};
  mark('account-before');owned.observeSearchTiming(observing);executionStage='search-navigation';await owned.openUnitedSearch(request.query);mark('search-navigation');
  const call=async(action:UnitedPageAction,input:UnitedPageInput):Promise<UnitedPageResult>=>{
   cost.calls++;executionStage=`${input.phase}-${action}-ready`;await measure('readyMs',()=>owned.ready());
   executionStage=`${input.phase}-${action}-run`;const result=await measure('runMs',async()=>{
    const execution=owned.run('ISOLATED',unitedSearchPage,action,input,observing);
    if(observing||action!=='capture-details'&&action!=='capture-fares')return execution;
    // The background page's cleanup timer may be delayed. Enforce the same
    // panel allowance here, independently of its rendering/timer schedule.
    // Keep late execution rejection inert even after the owned tab is closed.
    void execution.catch(()=>{});
    let deadline:ReturnType<typeof setTimeout>|undefined;
    try{return await Promise.race([execution,new Promise<never>((_,reject)=>{
     deadline=setTimeout(()=>reject(new SearchFailure('timed-out')),5000);
    })]);}finally{clearTimeout(deadline);}
   });
   if(!validUnitedPageResult(result))throw new SearchFailure('invalid-response');return result;
  };
  const read=async(action:UnitedPageAction,input:UnitedPageInput,expected:'rows'|'details'|'fares',loading=false):Promise<UnitedPageResult>=>{
   const readStarted=Date.now();let end=observing?Infinity:readStarted+(loading?20000:5000);let last:UnitedSearchFailure='timed-out';let pending:UnitedPending|undefined;
   let showAllAttempted=false,list:UnitedListDiagnostic|undefined;
   while(Date.now()<end){
    const result=await call(action,input);pending=result.state==='waiting'?result.pending:undefined;
    if(result.state===expected)return result;
    if(result.state==='error'){
     last=result.reason;
     if(loading&&action==='state'&&expected==='rows'&&result.reason==='results-count-partial'){
      list=result.list;
      if(!showAllAttempted){
       showAllAttempted=true; // A lost click result is terminal; never replay it.
       const shown=await call('show-all-results',input);
       if(shown.state!=='acted')throw new SearchFailure(shown.state==='error'?shown.reason:'invalid-response',undefined,shown.state==='error'&&shown.reason==='results-count-partial'?(shown.list??list):undefined);
       // Expansion needs a confirmation read even when the successful click
       // used the initial loading allowance. The overall operation cap remains.
       end=observing?Infinity:Date.now()+20000;
      }
     }else if(!loading||!['query-mismatch','page-unrecognized'].includes(result.reason))throw new SearchFailure(result.reason,undefined,result.list);
    }else if(result.state!=='waiting')throw new SearchFailure('invalid-response');
    await poll();
   }
   // A transient query-mismatch/page-unrecognized recorded earlier (both tolerated
   // mid-load at the throw above) must not become the surfaced reason when the read
   // actually timed out while still loading: report timed-out and let `pending`
   // carry the results-loading detail. A genuine mismatch ends on an error (no
   // pending) and is still reported; results-count-partial keeps its reason/list.
   const stalePending=pending!==undefined&&(last==='query-mismatch'||last==='page-unrecognized');
   throw new SearchFailure(stalePending?'timed-out':last,pending,last==='results-count-partial'?list:undefined);
  };
  // Combined panel calls own their bounded wait. Never replay the click after
  // timeout, a lost injection or an unexpected response.
  const panel=async(action:'capture-details'|'capture-fares',input:UnitedPageInput)=>{
   const result=await call(action,input);
   if(result.state==='error')throw new SearchFailure(result.reason,undefined,result.list);
   if(result.state!==(action==='capture-details'?'details':'fares'))throw new SearchFailure('invalid-response');
   return result;
  };
  const act=async(action:UnitedPageAction,input:UnitedPageInput)=>{
   const result=await call(action,input);if(result.state!=='acted')throw new SearchFailure(result.state==='error'?result.reason:'invalid-response');
  };
  const rows=async(phase:'outbound'|'return',loading=false):Promise<UnitedRow[]>=>{
   const r=await read('state',{query:request.query,phase},'rows',loading);if(r.state!=='rows')throw new SearchFailure('invalid-response');return r.rows;
  };
  const responseCandidate=async(phase:'outbound'|'return',initial:UnitedRow[]):Promise<UnitedOption[]|null>=>{
   const end=performance.now()+1000;
   while(performance.now()<end&&!controller.signal.aborted){
    executionStage='validate-capture';cost.calls++;
    const snapshot=await measure('runMs',()=>owned.snapshotUnitedFlightObservation(phase,end-performance.now()));
    const options=matchUnitedResponse(snapshot,request.query,phase,initial);if(options)return options;
    const selected=selectUnitedPhaseObservation(snapshot,request.query,phase);
    if(selected.reason!=='not-observed'&&!selected.observation?.responses.some(r=>r.state==='pending'))return null;
    const remaining=end-performance.now();if(remaining<=0)break;
    await measure('pollMs',()=>pause(Math.min(100,remaining),controller.signal));
   }
   return null;
  };
  const capture=async(phase:'outbound'|'return'):Promise<UnitedOption[]>=>{
   const initial=await rows(phase,true),options:UnitedOption[]=[],compared:UnitedComparisonRow[]=[];
   if(request.query.returnDate!==null&&policy.useResponse===true){
    const candidate=await responseCandidate(phase,initial);
    if(candidate){
     const final=await rows(phase);executionStage='validate-capture';
     if(JSON.stringify(final)!==JSON.stringify(initial))throw new SearchFailure('results-changed');
     const finalized=matchUnitedResponse(await owned.readUnitedFlightObservation(phase),request.query,phase,final);
     if(finalized&&JSON.stringify(finalized)===JSON.stringify(candidate)){
      // These details/fares came from the response. Never label a comparison
      // against the same data as independent DOM parity.
      if(phase==='outbound'&&request.query.outboundFlight)return finalized.filter(o=>o.segments.map(s=>s.flightNumber).join(',')===request.query.outboundFlight);
      return finalized.filter(o=>matchesCaptureLeg(scope,phase,o)).map(keepFares).filter(o=>o.fares.length>0);
     }
    }
   }
   for(const row of initial){
    // Nearby-airport suggestions are never priced or selected for an exact route.
    if(row.origin!==(phase==='return'?request.query.destination:request.query.origin)||row.destination!==(phase==='return'?request.query.origin:request.query.destination))continue;
    const control=phase==='outbound'&&!!request.query.outboundFlight;
    if(!control&&(!matchesCaptureLeg(scope,phase,row)||!row.cabins.some(allowedCabin)))continue;
    const input={query:request.query,phase,key:row.key};
    const details=await panel('capture-details',input);
    if(details.state!=='details')throw new SearchFailure('invalid-response');
    const observationRow:UnitedComparisonRow={...row,segments:details.segments,fares:null};compared.push(observationRow);
    // Return output retains only the requested outbound. Identify every row from
    // details, but do not expand fares that will be discarded.
    if(phase==='outbound'&&request.query.outboundFlight&&details.segments.map(s=>s.flightNumber).join(',')!==request.query.outboundFlight)continue;
    const fares:UnitedOption['fares']=[];
    for(const cabin of row.cabins){
     // The selected outbound is control data. Its exact requested fare must
     // remain available even when the output cabin filter excludes that tier.
     if(scope&&(control?cabin!==unitedProductCabin(request.query.outboundFare!):!allowedCabin(cabin)))continue;
     const result=await panel('capture-fares',{...input,cabin});
     if(result.state!=='fares')throw new SearchFailure('invalid-response');fares.push(...result.fares);
    }
    observationRow.fares=fares;
    const option={...row,segments:details.segments,fares:control?fares:fares.filter(f=>matchesCaptureTier(scope,unitedProductTier(f.product)))};
    if(option.fares.length)options.push(option);
   }
   const final=await rows(phase);executionStage='validate-capture';
   if(JSON.stringify(final)!==JSON.stringify(initial))throw new SearchFailure('results-changed');
   // Skipped panels cannot establish independent full-response parity.
   if(request.query.returnDate!==null&&!scope)responseComparison.push(compareUnitedFlightObservation(await owned.readUnitedFlightObservation(phase),request.query,phase,compared));
   return options;
  };
  const outbound=await capture('outbound');mark('outbound-capture');let options=outbound,selectedOutbound:UnitedOption|null=null;
  if(request.query.outboundFlight){
   executionStage='validate-capture';
   const candidates=outbound.filter(o=>o.segments.map(s=>s.flightNumber).join(',')===request.query.outboundFlight);
   if(candidates.length!==1)throw new SearchFailure('selection-unavailable');selectedOutbound=candidates[0]!;
   const product=request.query.outboundFare!;
   if(!selectedOutbound.fares.some(f=>f.product===product))throw new SearchFailure('selection-unavailable');
   if(!matchesCaptureLeg(scope,'outbound',selectedOutbound)){options=[];}else{
   const cabin=unitedProductCabin(product);
   const input:UnitedPageInput={query:request.query,phase:'outbound',key:selectedOutbound.key,cabin,product};
   await panel('capture-fares',input);
   // Basic's acknowledgement triggers React state asynchronously. At most one
   // checkbox click, then one fare selection; no repeated submission on timeout.
   const selection=await call('select',input);
   if(selection.state==='waiting'){await poll();await act('select',input);}
   else if(selection.state!=='acted')throw new SearchFailure(selection.state==='error'?selection.reason:'selection-unavailable');
   options=await capture('return');
   }
   mark('return-capture');
  }
  const data={phase:selectedOutbound?'return' as const:'outbound' as const,options,selectedOutbound,...(scope?{captureFilters:scope}:{})};
  executionStage='validate-capture';if(!unitedCaptureFitsTransport(data))throw new SearchFailure('results-limit');if(!validUnitedCapture(data))throw new SearchFailure('invalid-response');
  executionStage='account-after';owned.observeSearchTiming(false);await owned.openHome();const identity=await initialAccountIdentity(owned,'united',controller.signal);
  if(identity.state!=='authenticated')return {status:'account-required',account:{status:identity.state==='signed-out'?'signed-out':'contract-unobserved',stage:'identity',lastPageState:'unobserved'}};
  const proof=await classifyAccountProofs(request.expected,request.secondaryExpected,identity.identity);
  if(proof!=='match')return {status:'account-required',account:{status:proof,stage:'identity',lastPageState:'unobserved'}};
  mark('account-after');const result={status:'captured' as const,data,timings,cost:costSnapshot(),...(responseComparison.length?{responseComparison}:{})};
  if(!unitedResultFitsTransport(result))throw new SearchFailure('results-limit');return result;
 }catch(error){
  if(error instanceof SearchFailure&&error.reason==='no-results'&&tab&&!controller.signal.aborted){
   tab.observeSearchTiming(false);await tab.openHome();
   const identity=await initialAccountIdentity(tab,'united',controller.signal);
   if(identity.state!=='authenticated')return {status:'account-required',account:{status:identity.state==='signed-out'?'signed-out':'contract-unobserved',stage:'identity',lastPageState:'unobserved'}};
   const proof=await classifyAccountProofs(request.expected,request.secondaryExpected,identity.identity);
   if(proof!=='match')return {status:'account-required',account:{status:proof,stage:'identity',lastPageState:'unobserved'}};
  }
  const reason=timedOut?'timed-out':error instanceof SearchFailure?error.reason:error instanceof AccountTabError&&['browser-required','cancelled','network-error'].includes(error.reason)?error.reason as 'browser-required'|'cancelled'|'network-error':'page-unrecognized';
  const rawCause=timedOut?'timed-out':error instanceof SearchFailure?(error.pending??error.reason):error instanceof AccountTabError?(error.reason==='ready-timeout'&&error.readinessCause?`ready-timeout-${error.readinessCause}`:error.reason):'unexpected-error';
  const cause=unitedExecutionCauses.includes(rawCause as UnitedExecution['cause'])?rawCause as UnitedExecution['cause']:'unexpected-error';
  return {status:'search-error',reason,...(!timedOut&&error instanceof AccountTabError&&error.reason==='ready-timeout'&&error.readiness?{readiness:error.readiness}:{}),...(reason==='results-count-partial'&&error instanceof SearchFailure&&error.list?{list:error.list}:{}),execution:{stage:executionStage,cause},timings,cost:costSnapshot(),...(responseComparison.length?{responseComparison}:{})};
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);await tab?.close();}
}
