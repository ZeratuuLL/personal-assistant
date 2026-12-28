import type {DeltaDomTiming,DeltaInjectionDiagnostic} from '../providers/delta/dom-protocol.js';
import {matchesCaptureLeg,matchesCaptureTier} from '../capture-scope.js';
import {deltaExecutionCauses,type deltaExecutionStages,type DeltaExecutionFailure} from '../providers/delta/dom-protocol.js';
import {deltaResponseSegments} from '../providers/delta/response-segments.js';
import {deltaCurrencyRows,deltaCurrencyIdentities} from '../providers/delta/currency-proof.js';
import {validDeltaCapture,deltaCaptureMatches,type DeltaSearchQuery} from '../providers/delta/search-protocol.js';
import {nothingRead,PanelClock,panelPassedOver,refusedSelection} from '../providers/delta/fare-panels.js';
import {AccountTab,AccountTabError,pause} from './account-tabs.js';
import type {FlightPort} from './port.js';
import {initialAccountIdentity,checkDeltaSession} from './account-flow.js';
import {deltaFormActOutcome,deltaFormBudgetMs,deltaFormPauseMs,deltaFormSubmit,nextDeltaFormStep} from '../page-policy/delta-form.js';
import {deltaDomNativeCatalog,deltaFamilyTiers,deltaProductTiers,deltaCabinProducts,validDeltaDomSearchRequest,validDeltaDomCapture,validDeltaDomPageResult,deltaDomProducts,type DeltaDomSearchRequest,type DeltaDomSearchResult,type DeltaDomSearchFailure,type DeltaDomPageAction,type DeltaDomPageInput,type DeltaDomPageResult,type DeltaDomRow,type DeltaDomOption,type DeltaDomCabin,type DeltaDomProduct,type DeltaCurrencyDiagnostic,type DeltaFarePanelDiagnostic,type DeltaListDiagnostic,type DeltaQueryDiagnostic,type DeltaLayoutDiagnostic} from '../providers/delta/dom-protocol.js';
class SearchFailure extends Error {constructor(readonly reason:DeltaDomSearchFailure,readonly currency?:DeltaCurrencyDiagnostic,readonly list?:DeltaListDiagnostic,readonly query?:DeltaQueryDiagnostic,readonly layout?:DeltaLayoutDiagnostic){super(reason);}}
// Delta's booking form, one observation and at most one guarded act per pass.
// The local policy chooses each act; the page revalidates it before acting. Any
// injection failure propagates: a possibly performed act is never repeated.
export async function prepareDeltaSearchForm(owned:Pick<AccountTab,'ready'|'run'>,query:DeltaSearchQuery,signal:AbortSignal,end:number,now=Date.now,beforePass?:()=>Promise<unknown>):Promise<'submitted'|'provider-error'|'expired'> {
 while(now()<end){
  await owned.ready();await beforePass?.();
  const state=await owned.run('delta-form-step',{step:'state'},query);
  if(typeof state==='string')throw new SearchFailure('invalid-response');
  const decision=nextDeltaFormStep(state);
  if(decision.kind==='provider-error')return 'provider-error';
  if(decision.kind==='act'){
   const result=await owned.run('delta-form-step',decision.command,query);
   if(typeof result!=='string')throw new SearchFailure('invalid-response');
   const outcome=deltaFormActOutcome(result);if(outcome!=='continue')return outcome;
  }
  await pause(deltaFormPauseMs,signal);
 }
 return 'expired';
}
// A Basic fare is acknowledged by at most one click on its own restriction box;
// an already acknowledged one reports `waiting`. One selection follows, which
// rereads the panel and refuses an unacknowledged fare. Nothing is repeated.
export async function selectDeltaFare(product:DeltaDomProduct,call:(action:'acknowledge-basic'|'select')=>Promise<DeltaDomPageResult>,settle:()=>Promise<void>):Promise<void> {
 const refused=(result:DeltaDomPageResult)=>new SearchFailure(refusedSelection(result),undefined,undefined,result.state==='error'?result.query:undefined,result.state==='error'?result.layout:undefined);
 if(product.endsWith(' Basic')){
  const acknowledged=await call('acknowledge-basic');
  if(acknowledged.state==='acted')await settle();else if(acknowledged.state!=='waiting')throw refused(acknowledged);
 }
 const selection=await call('select');
 if(selection.state!=='acted')throw refused(selection);
}
// The clock is injectable for the polling-boundary regression; production keeps
// the same twenty-second preparation allowance and owned-document guards.
export async function submitDeltaSearchForm(owned:Pick<AccountTab,'ready'|'run'>,query:DeltaSearchQuery,signal:AbortSignal,now=Date.now,observeTiming=false):Promise<void> {
 const outcome=await prepareDeltaSearchForm(owned,query,signal,observeTiming?Infinity:now()+deltaFormBudgetMs,now);
 if(outcome==='submitted')return;
 if(outcome==='provider-error')throw new SearchFailure('provider-error');
 const diagnostic=await owned.run('delta-search-form-diagnostic',query);
 if(diagnostic!=='form-ready')throw new SearchFailure(diagnostic);
 // Preparation may have committed the final airport just as the loop expired.
 // This is the first submission, revalidated in the same current document. An
 // injection exception is terminal: never replay a possibly submitted click.
 const final=await owned.run('delta-form-step',deltaFormSubmit(),query);
 if(final!=='submitted')throw new SearchFailure(final==='provider-error'?'provider-error':'form-submit');
}
// Delta paints the result header before mounting its currency tabs. Missing
// controls can settle during initial navigation; a present non-USD or ambiguous
// selection is never a loading state. This does not resubmit the search.
const pendingResults=(reason:DeltaDomSearchFailure)=>['query-mismatch','page-unrecognized','fare-currency-widget-absent','fare-currency-widget-hidden','fare-currency-tabs-absent','fare-currency-selection-absent'].includes(reason);
// This operation accepts criteria and an account proof only. Authentication
// recovery stays in the outer ordinary search request, never inside the parser.
export async function performDeltaDomSearch(request:DeltaDomSearchRequest,port:FlightPort,signal:AbortSignal,timeout=120000,observeTiming=false):Promise<DeltaDomSearchResult> {
 // The legacy port flow has no signed-out mode (only flight lanes do, route-search.ts).
 if(!validDeltaDomSearchRequest(request)||request.expected===null)return {status:'search-error',reason:'query-mismatch'};
 const expected=request.expected;
 const began=performance.now(),timings:DeltaDomTiming[]=[];
 const mark=(stage:DeltaDomTiming['stage'])=>timings.push({stage,elapsedMs:Math.floor(performance.now()-began)});
 const measured=(result:DeltaDomSearchResult):DeltaDomSearchResult=>observeTiming?{...result,timings}:result;
 const scope=request.captureFilters;
 const allowedCabin=(cabin:DeltaDomCabin,phase:'outbound'|'return',row:DeltaDomRow)=>{
  const native=deltaDomNativeCatalog[cabin],mixed=row.mixedCabins?.[cabin];
  return native.product===null?deltaFamilyTiers(native.family,mixed).every(tier=>matchesCaptureTier(scope,tier)):
   deltaCabinProducts(cabin,phase).some(product=>deltaProductTiers(product,mixed).every(tier=>matchesCaptureTier(scope,tier)));
 };
 const controller=new AbortController(),cancel=()=>controller.abort();signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
 let timedOut=false;const timer=observeTiming?undefined:setTimeout(()=>{timedOut=true;controller.abort();},timeout);
 let farePanel:DeltaFarePanelDiagnostic|undefined,panelKey:string|undefined;const panels=new PanelClock();const panelRows=new Map<string,{rowIndex:number;rowCount:number}>();
 let tab:AccountTab|undefined;let executionStage:typeof deltaExecutionStages[number]='account-before';
 let injection:DeltaInjectionDiagnostic|undefined;
 try{
  tab=await AccountTab.open(port,'delta',controller.signal,['airline-identity','delta-search-observer']);const owned=tab;
  const check=await checkDeltaSession(owned,request.profile,expected,controller.signal,observeTiming);
  if(check.status!=='authenticated')return measured({status:'account-required',account:{status:check.status,stage:check.stage,lastPageState:check.lastPageState}});
  mark('account-before');
  const formQuery={origin:request.query.origin,destination:request.query.destination,depart:request.query.depart,returnDate:request.query.returnDate,adults:1};
  owned.observeSearchTiming(observeTiming);executionStage='open-search';await owned.openDeltaSearch(formQuery);mark('search-navigation');executionStage='form';
  await submitDeltaSearchForm(owned,formQuery,controller.signal,Date.now,observeTiming);mark('form-ready');
  const resultsGate=async(phase:'outbound'|'return')=>{
   if(!observeTiming)return;
   const action=phase==='outbound'?'results-gate':'return-gate';executionStage=action;
   try {
    const state=await owned.waitForDeltaResults(phase);
    if(state!=='ready')throw new SearchFailure(state==='provider-error'?'provider-error':'results-gate-unrecognized');
   }catch(error){
    if(error instanceof AccountTabError&&error.reason==='injection-failed'&&error.injection?.point)injection={...error.injection,point:error.injection.point,phase,action,substep:'ready',actionEffect:'not-attempted'};
    throw error;
   }
  };
  await resultsGate('outbound');
  const summaryGuards=new Map<'outbound'|'return',Pick<DeltaDomPageInput,'expectedSummaryKeys'|'cabinSummaryKeys'>>();
  const call=async(action:DeltaDomPageAction,input:DeltaDomPageInput,selectionEvidence?:Pick<DeltaDomPageInput,'currencyKeys'|'currencyRows'>):Promise<DeltaDomPageResult>=>{
   executionStage=action;
   let substep:DeltaInjectionDiagnostic['substep']='ready';
   try{
   input={...input,...summaryGuards.get(input.phase)};
   if(action==='open-fares'){const row=panelRows.get(input.phase+':'+input.key);panelKey=input.phase+':'+input.key+':'+input.cabin;farePanel=row&&input.cabin?{phase:input.phase,...row,cabin:input.cabin,open:null,last:null,pollAttempts:0,elapsedMs:0}:undefined;}
   await owned.ready();
   substep='observer-read';
   const observed=await owned.run('delta-search-observer','delta','read');
   const bridge=(action==='select'||action==='acknowledge-basic')&&input.phase==='outbound'&&observed.state==='watching'?selectionEvidence:undefined;
   const currencyKeys=observed.state==='captured'?deltaCurrencyIdentities(observed.data,formQuery,input.phase):bridge?.currencyKeys;
   const currencyRows=observed.state==='captured'?deltaCurrencyRows(observed.data,formQuery,input.phase):bridge?.currencyRows;
   substep='page-action';
   // The browser supplies the native product catalog; it never travels.
   let result=await owned.run('delta-dom-search-page',action,{...input,...(currencyKeys?{currencyKeys}:{}),...(currencyRows?{currencyRows}:{})});
   if(!validDeltaDomPageResult(result))throw new SearchFailure('invalid-response');
   if(action==='open-fares'&&farePanel&&result.state==='acted'&&result.fareOpen)farePanel.open=result.fareOpen;
   if(action==='read-fares'&&farePanel&&result.state==='waiting'&&result.farePanel)farePanel.last=result.farePanel;
   return result;
   }catch(error){
    if(error instanceof AccountTabError&&error.reason==='injection-failed'&&error.injection?.point){
     injection={...error.injection,point:error.injection.point,phase:input.phase,action,substep,actionEffect:substep==='page-action'?'unknown':'not-attempted'};
    }
    throw error;
   }
  };
  const read=async(action:DeltaDomPageAction,input:DeltaDomPageInput,expected:'rows'|'details'|'fares',loading=false):Promise<DeltaDomPageResult>=>{
   const started=Date.now(),end=observeTiming?Infinity:action==='read-fares'?panels.start(started):started+(loading?20000:5000);let last=new SearchFailure('timed-out');
   const paginationCounts=new Set<number>();let previousPageCount=0;
   // Diagnostics belong to this read only. Return fares have no open action;
   // they must not inherit an outbound row's panel or elapsed time.
   if(action==='read-fares'){
    const key=input.phase+':'+input.key+':'+input.cabin,row=panelRows.get(input.phase+':'+input.key);
    const open=key===panelKey?farePanel?.open??null:null;panelKey=key;
    farePanel=row&&input.cabin?{phase:input.phase,...row,cabin:input.cabin,open,last:null,pollAttempts:0,elapsedMs:0}:undefined;
   }
   try{while(Date.now()<end){
    if(action==='read-fares'&&farePanel)farePanel.pollAttempts++;
    const result=await call(action,input);
    if(result.state===expected)return result;
    if(result.state==='error'){
     last=new SearchFailure(result.reason,result.currency,undefined,result.query,result.layout);
     if(!loading||!pendingResults(result.reason))throw last;
    }else if(result.state!=='waiting')throw new SearchFailure('invalid-response');
    else if(result.reason){
     last=new SearchFailure(result.reason,undefined,result.list);
     if(!observeTiming&&action==='read-fares'&&panelPassedOver(result.reason)&&panels.settled(JSON.stringify([result.reason,result.farePanel]),Date.now()))break;
     const list=result.list;
     if(loading&&action==='state'&&expected==='rows'&&result.reason==='row-count-mismatch'&&list&&!list.truncated&&list.visibleGrids>previousPageCount&&list.visibleGrids<list.total&&list.allGrids===list.visibleGrids&&list.indexedGrids===list.visibleGrids&&list.otherGrids===0&&list.indices.length===list.visibleGrids&&list.indices.every((n,i)=>n===i)&&list.controls.filter(c=>c.label==='see-more').length===1&&list.controls.some(c=>c.label==='see-more'&&c.enabled)&&paginationCounts.size<2&&!paginationCounts.has(list.visibleGrids)){
      paginationCounts.add(list.visibleGrids);previousPageCount=list.visibleGrids; // Mark before injection; never replay a lost click.
      const more=await call('show-more-results',{...input,expectedRows:list.visibleGrids});
      if(more.state!=='acted')throw new SearchFailure(more.state==='error'?more.reason:more.state==='waiting'&&more.reason?more.reason:'invalid-response',more.state==='error'?more.currency:undefined,more.state==='waiting'?more.list:undefined,more.state==='error'?more.query:undefined,more.state==='error'?more.layout:undefined);
     }
    }
    await pause(150,controller.signal);
   }
   throw last;}finally{if(action==='read-fares'&&farePanel)farePanel.elapsedMs=Math.max(0,Date.now()-started);}
  };
  const act=async(action:DeltaDomPageAction,input:DeltaDomPageInput)=>{
   const result=await call(action,input);if(result.state!=='acted')throw new SearchFailure(result.state==='error'?result.reason:'invalid-response',undefined,undefined,result.state==='error'?result.query:undefined,result.state==='error'?result.layout:undefined);
  };
  let selectedOutbound:DeltaDomOption|null=null;
  const rows=async(phase:'outbound'|'return',loading=false,retainedKeys?:string[],summaryOnly=false):Promise<DeltaDomRow[]>=>{
   const r=await read('state',{query:request.query,phase,...(summaryOnly?{summaryOnly:true as const}:{}),...(retainedKeys?{retainedKeys}:{}),...(selectedOutbound?{selected:selectedOutbound}:{})},'rows',loading);if(r.state!=='rows')throw new SearchFailure('invalid-response');return r.rows;
  };
  const capture=async(phase:'outbound'|'return'):Promise<DeltaDomOption[]>=>{
   summaryGuards.delete(phase);
   const filterInput={query:request.query,phase,...(selectedOutbound?{selected:selectedOutbound}:{})};
   // Open the source's filter panel to obtain its explicit unfiltered count.
   const end=observeTiming?Infinity:Date.now()+20000;let last=new SearchFailure('timed-out');
   for(;;){
    const r=await call('open-filter',filterInput);if(r.state==='acted')break;
    if(r.state==='error'){last=new SearchFailure(r.reason,r.currency,undefined,r.query,r.layout);if(!pendingResults(r.reason))throw last;}
    if(Date.now()>=end)throw last;await pause(150,controller.signal);
   }
   const summaries=await rows(phase,true,undefined,true),options:DeltaDomOption[]=[];
   const control=phase==='outbound'&&!!request.query.outboundFlight;
   const relevant=(list:DeltaDomRow[])=>{
    const chosen=list.filter(row=>control?row.flightNumbers.join(',')===request.query.outboundFlight:matchesCaptureLeg(scope,phase,row));
    if(control&&chosen.length!==1)throw new SearchFailure('selection-unavailable');return chosen;
   };
   summaryGuards.set(phase,{expectedSummaryKeys:summaries.map(row=>row.key),cabinSummaryKeys:relevant(summaries).map(row=>row.key)});
   const initial=await rows(phase),relevantKeys=new Set(relevant(initial).map(row=>row.key));
   initial.forEach((row,rowIndex)=>panelRows.set(phase+':'+row.key,{rowIndex,rowCount:initial.length}));
   // Inventory every required cabin before any secondary reads. A supported
   // cabin earlier in the row must not hide a later unquotable family.
   const requiredCabins=new Map<string,DeltaDomCabin[]>();
   const retainedRows=initial.filter(row=>{
    if(!relevantKeys.has(row.key))return false;
    const required=row.cabins.filter(cabin=>control?deltaCabinProducts(cabin,'outbound').includes(request.query.outboundFare!):allowedCabin(cabin,phase,row));
    if(required.some(cabin=>deltaDomNativeCatalog[cabin].product===null))throw new SearchFailure('unsupported-products');
    requiredCabins.set(row.key,required);return control||required.length>0;
   });
   const observed=await owned.run('delta-search-observer','delta','read');
   let responseRefusal:DeltaDomSearchFailure='details-response-unavailable';const responseRefusals=new Map<string,DeltaDomSearchFailure>();
   const responseSegments=observed.state==='captured'?deltaResponseSegments(observed.data,formQuery,phase,retainedRows,(reason,rowKey)=>{if(rowKey)responseRefusals.set(rowKey,reason);else responseRefusal=reason;}):undefined;
   let faresAsked=0,faresRead=0,unread:SearchFailure|undefined;
   for(const row of retainedRows){
    // Full summaries stay in the final checkpoint; only secondary reads are pruned.
    const input={query:request.query,phase,key:row.key,...(selectedOutbound?{selected:selectedOutbound}:{})};
    let segments=responseSegments?.get(row.key);
    if(!segments){
     try {
      await act('open-details',input);const details=await read('read-details',input,'details');
      if(details.state!=='details')throw new SearchFailure('invalid-response');
      segments=details.segments;await act('close-details',input);
     } catch(error) {
      if(error instanceof SearchFailure&&error.layout?.kind==='details')throw new SearchFailure(error.reason,error.currency,error.list,error.query,{...error.layout,responseRefusal:responseRefusals.get(row.key)??responseRefusal});
      throw error;
     }
    }
    // A selected summary is control data only after its details confirm identity.
    if(segments.map(s=>s.flightNumber).join(',')!==row.flightNumbers.join(','))throw new SearchFailure('row-flight-numbers');
    const fares:DeltaDomOption['fares']=[],notRead:NonNullable<DeltaDomOption['faresNotRead']>=[];
    for(const cabin of requiredCabins.get(row.key)!){
     if(phase==='outbound')await act('open-fares',{...input,cabin});
     faresAsked++;
     // The page parser of this flow cannot take part of a panel: a cell that did not become readable is not read at all.
     const result=await read('read-fares',{...input,cabin},'fares').catch((error:unknown)=>{if(!(error instanceof SearchFailure)||!panelPassedOver(error.reason))throw error;panels.unread(Date.now());unread=error;return undefined;});
     if(!result){notRead.push({cabin,products:deltaCabinProducts(cabin,phase)});continue;}
     if(result.state!=='fares')throw new SearchFailure('invalid-response');fares.push(...result.fares);faresRead+=result.fares.length;
    }
    const retained=control?fares:fares.filter(f=>deltaProductTiers(f.product,f.mixedCabins).every(tier=>matchesCaptureTier(scope,tier)));
    if(retained.length||notRead.length)options.push({...row,segments,fares:retained,...(notRead.length?{faresNotRead:notRead}:{})});
   }
   if(unread&&nothingRead(faresAsked,faresRead,unread.reason))throw unread;
   if(JSON.stringify(await rows(phase,false,retainedRows.map(row=>row.key)))!==JSON.stringify(initial))throw new SearchFailure('results-changed');
   return options;
  };
  const outbound=await capture('outbound');mark('outbound-capture');let options=outbound;
  if(request.query.outboundFlight){
   const candidates=outbound.filter(o=>o.segments.map(s=>s.flightNumber).join(',')===request.query.outboundFlight);
   if(candidates.length!==1)throw new SearchFailure('selection-unavailable');selectedOutbound=candidates[0]!;
   const product=request.query.outboundFare!;
   if(!selectedOutbound.fares.some(f=>f.product===product&&f.available))throw new SearchFailure('selection-unavailable');
   if(!matchesCaptureLeg(scope,'outbound',selectedOutbound)){options=[];}else{
   const native=deltaDomProducts[product];
   const family=native.slice(1);
   const cabin=selectedOutbound.cabins.find(c=>c.endsWith(family));if(!cabin)throw new SearchFailure('selection-unavailable');
   const input:DeltaDomPageInput={query:request.query,phase:'outbound',key:selectedOutbound.key,cabin,product};
   await act('open-fares',input);await read('read-fares',input,'fares');
   // Basic's acknowledgement updates the provider form asynchronously. At most one
   // checkbox click for this fare, then one fare selection that rereads the panel
   // and refuses an unacknowledged fare; nothing is repeated on an uncertain result.
   // Carry only this verified selection across the observer reset. New response
   // evidence takes precedence; nothing is carried into return reads.
   const beforeSelection=await owned.run('delta-search-observer','delta','read');
   const selectionEvidence=beforeSelection.state==='captured'?{currencyKeys:deltaCurrencyIdentities(beforeSelection.data,formQuery,'outbound'),currencyRows:deltaCurrencyRows(beforeSelection.data,formQuery,'outbound')}:undefined;
   await owned.run('delta-search-observer','delta','remove');await owned.run('delta-search-observer','delta','install');
   await selectDeltaFare(product,action=>call(action,input,selectionEvidence),()=>pause(150,controller.signal));
   await resultsGate('return');options=await capture('return');
   }
   mark('return-capture');
  }
  if(!options.length&&!scope)throw new SearchFailure('no-results');
  const data={phase:selectedOutbound?'return' as const:'outbound' as const,options,selectedOutbound,...(scope?{captureFilters:scope}:{})};
  if(!validDeltaDomCapture(data))throw new SearchFailure('invalid-response');
  executionStage='account-after';owned.observeSearchTiming(false);await owned.openHome();
  if(observeTiming){
   const final=await checkDeltaSession(owned,request.profile,expected,controller.signal,true);
   if(final.status!=='authenticated')return measured({status:'account-required',account:{status:final.status,stage:final.stage,lastPageState:final.lastPageState}});
  }else{
   const identity=await initialAccountIdentity(owned,'delta',controller.signal);
   if(identity.state!=='authenticated')return measured({status:'account-required',account:{status:identity.state==='signed-out'?'signed-out':'contract-unobserved',stage:'identity',lastPageState:'unobserved'}});
   if(await owned.classify(identity.identity,expected)!=='match')return measured({status:'account-required',account:{status:'identity-mismatch',stage:'identity',lastPageState:'unobserved'}});
  }
  mark('account-after');return measured({status:'captured',data});
 }catch(error){
  // A genuine zero-result response is a successful routed search. Recheck the
  // account before releasing that response, just as for a nonempty capture.
  if(error instanceof SearchFailure&&error.reason==='no-results'&&tab&&!controller.signal.aborted){
   tab.observeSearchTiming(false);await tab.openHome();
   const final=await checkDeltaSession(tab,request.profile,expected,controller.signal,observeTiming);
   if(final.status!=='authenticated')return measured({status:'account-required',account:{status:final.status,stage:final.stage,lastPageState:final.lastPageState}});
  }
  if(error instanceof SearchFailure&&error.currency&&tab&&!controller.signal.aborted){
   let response:DeltaCurrencyDiagnostic['response']='unavailable';
   try{
    const observation=await tab.run('delta-search-observer','delta','read');
    if(observation.state!=='captured')response=observation.state;
    else if(!validDeltaCapture(observation.data))response='invalid-response';
    else if(!deltaCaptureMatches(observation.data,{origin:request.query.origin,destination:request.query.destination,depart:request.query.depart,returnDate:request.query.returnDate,adults:1}))response='query-mismatch';
    else{const codes=[...new Set(observation.data.currencyCodes)];response=!codes.length?'empty':codes.length>1?'mixed':codes[0]==='USD'?'usd':'non-usd';}
   }catch{}
   error.currency.response=response;
  }
  const reason=timedOut?'timed-out':error instanceof SearchFailure?error.reason:error instanceof AccountTabError?(error.reason==='ready-timeout'&&error.readinessCause?`ready-timeout-${error.readinessCause}`:error.reason):'page-unrecognized';
  const failure=deltaExecutionCauses.includes(reason as typeof deltaExecutionCauses[number])?`execution-${executionStage}-${reason}` as DeltaExecutionFailure:reason as DeltaDomSearchFailure;
  return measured({status:'search-error',...(injection&&failure===`execution-${injection.action}-injection-failed`?{injection}:{}),...(error instanceof SearchFailure&&error.layout?{layout:error.layout}:{}),...(failure==='query-mismatch'&&error instanceof SearchFailure&&error.query?{query:error.query}:{}),...(failure==='row-count-mismatch'&&error instanceof SearchFailure&&error.list?{list:error.list}:{}),...(error instanceof SearchFailure&&error.currency?{currency:error.currency}:{}),...(farePanel&&String(failure).startsWith('fare-panel-')?{farePanel}:{}),reason:failure});}
 finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);await tab?.close();}
}
