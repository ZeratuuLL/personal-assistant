// The United search workflow on an installation with browser primitives
// (capability `browser-primitives.v1`). Same steps, policy and results as the
// legacy workflow (extension-runtime/united-search-flow.ts), with every page step
// done locally through a PrimitiveClient. Legacy installations keep the legacy
// workflow; this one never sends a legacy page operation.
import {matchesCaptureLeg,matchesCaptureTier} from '../../capture-scope.js';
import type {PrimitiveClient} from '../../../../browser-extension/src/primitives/client.js';
import type {Placement} from '../../../../browser-extension/src/primitives/wire.js';
import type {AccountProof,PageState} from '../../../../flight-transport/src/account-protocol.js';
import {runAccountFlow,type ObservedIdentity} from '../../extension-runtime/account-flow.js';
import {unitedCabinColumn,unitedCellCabin,unitedExpectedFareCodes,unitedFareSelection,unitedPanelFares,unitedPanelWaitMs,unitedNamedRow,unitedFirstExcluded,unitedUnreadInScope,unitedCapturedOption,unitedChosenFare,unitedNothingRead,unitedLeftUnread,unitedPanelMayStayUnread} from '../../page-policy/united-fares.js';
import {matchUnitedResponse} from './candidate.js';
import {selectUnitedPhaseObservation} from './selection.js';
import {compareUnitedFlightObservation,type UnitedResponseComparison,type UnitedComparisonRow} from './comparison.js';
import {stripUnitedParserDiagnostic} from './parser-diagnostic.js';
import {flightTrace} from '../../flight-trace.js';
import {unitedProductTier,unitedProductCabin,validUnitedSearchRequest,validUnitedPageResult,unitedProducts,unitedSearchUrl,unitedExecutionCauses,
 type UnitedSearchRequest,type UnitedSearchResult,type UnitedSearchFailure,type UnitedPageAction,type UnitedPageInput,type UnitedPageResult,type UnitedPageRow,type UnitedColumn,type UnitedRow,type UnitedOption,type UnitedFare,type UnitedCabin,type UnitedTiming,type UnitedCost,type UnitedExecution,type UnitedPending,type UnitedListDiagnostic} from './protocol.js';
import {UnitedTab,UnitedTabError,UnitedStaleError,pause} from './page.js';
import {UnitedResultsPage,unitedCodeWords,unitedCodesSeen,unitedSelectTrace} from './search-page.js';
import {UnitedAccountPage,type UnitedSummaryIdentity} from './account.js';
import {UnitedFlightObserver} from './flight-observation.js';
import {sampleOrUnknown,visitorOutcome} from '../visitor-sample.js';

export const unitedAccountUrl='https://www.united.com/en/us/myunited';
export class SearchFailure extends Error {constructor(readonly reason:UnitedSearchFailure,readonly pending?:UnitedPending,readonly list?:UnitedListDiagnostic){super(reason);}}
/** How long a shown fare's Select button may take to become ready (live so-int2). */
export const unitedSelectWaitMs=5000;
/** The one outbound selection: looks again while the page says `waiting` (the button or panel not
 * ready yet; nothing was clicked), stops at the first `acted` (never clicked twice), and keeps any
 * error. A button that never got ready is a time-out, never an unavailable flight. */
export async function selectWhenReady(attempt:()=>Promise<UnitedPageResult>,wait:()=>Promise<unknown>,now:()=>number=()=>performance.now(),windowMs=unitedSelectWaitMs):Promise<void>{
 const end=now()+windowMs;
 for(;;){
  const result=await attempt();
  if(result.state==='acted')return;
  if(result.state!=='waiting')throw new SearchFailure(result.state==='error'?result.reason:'invalid-response');
  if(now()>=end){unitedSelectTrace('not-ready');throw new SearchFailure('timed-out');}
  await wait();
 }
}
/** Reads the fare columns of one search: a column's fares, or its code when it is left unread, which only an
 * open panel may do. One such panel is enough: its column is not opened again, as each waits out its allowance.
 * A click that failed, or whose panel the page does not show as open, still stops the search. */
export function unitedColumnReader(onUnread:(reason:string,codes:readonly string[])=>void) {
 let unread:string|undefined;
 return async(column:string|null,fares:()=>Promise<UnitedFare[]>,openCodes:(column:string)=>Promise<readonly string[]|null>):Promise<UnitedFare[]|string>=>{
  if(column!==null&&column===unread)return column;
  try{return await fares();}
  catch(error){
   if(!(error instanceof SearchFailure)||!unitedPanelMayStayUnread(column,error.reason))throw error;
   const codes=await openCodes(column).catch(()=>null);if(!codes)throw error;
   onUnread(error.reason,codes);return unread=column;
  }
 };
}
const newHandle=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');

/** The account on an owned United tab: the MyUnited summary observed within its
 * window, else the page's own sign-in state. Handles stay local to this call. */
export class UnitedAccountSession {
 private readonly handles=new Map<string,UnitedSummaryIdentity>();
 readonly page:UnitedAccountPage;
 constructor(private readonly tab:UnitedTab,private readonly signal:AbortSignal){this.page=new UnitedAccountPage(tab);}
 async identity(timeout=20000):Promise<ObservedIdentity>{
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){
   if(this.signal.aborted)throw new UnitedTabError('cancelled');
   const remaining=deadline-Date.now();if(remaining<1000)break;
   await this.tab.ready(Math.min(10000,remaining));
   const summary=await this.page.summaryIdentity();
   if(summary){const handle=newHandle();this.handles.set(handle,summary);return {state:'authenticated',identity:handle};}
   // A greeting or Sign out button alone never establishes account identity.
   const state=await this.page.inspect();
   if(state==='identifier'||state==='password'||state==='credentials')return {state:'signed-out'};
   if(state==='verification-required'||state==='credential-rejected'||state==='site-error')return {state:'unavailable'};
   await pause(Math.max(1,Math.min(400,deadline-Date.now())),this.signal);
  }
  return {state:'unavailable'};
 }
 async classify(identity:string,primary:AccountProof,secondary?:AccountProof){
  const observed=this.handles.get(identity);
  return observed?observed.classify(primary,secondary):'identity-mismatch' as const;
 }
 async bind(identity:string):Promise<AccountProof|null>{return await this.handles.get(identity)?.bind()??null;}
}

export interface UnitedPrimitiveOptions {timeout?:number;useResponse?:boolean;placement?:Placement}
export async function performUnitedSearchPrimitive(request:UnitedSearchRequest,client:PrimitiveClient,signal:AbortSignal,options:UnitedPrimitiveOptions={}):Promise<UnitedSearchResult> {
 if(!validUnitedSearchRequest(request))return {status:'search-error',reason:'query-mismatch'};
 const timeout=options.timeout??120000,useResponse=options.useResponse===true;
 const scope=request.captureFilters;
 // The First Base column is skipped whenever the capture excludes First.
 const firstExcluded=unitedFirstExcluded(scope,request.query);
 const keepFares=(o:UnitedOption):UnitedOption=>({...o,fares:o.fares.filter(f=>matchesCaptureTier(scope,unitedProductTier(f.product)))});
 const allowedCabin=(c:UnitedCabin)=>(Object.keys(unitedProducts) as (keyof typeof unitedProducts)[]).some(p=>unitedProductCabin(p)===c&&matchesCaptureTier(scope,unitedProductTier(p)));
 const controller=new AbortController(),cancel=()=>controller.abort();signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
 let timedOut=false;const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeout);
 const started=performance.now(),timings:UnitedTiming[]=[],responseComparison:UnitedResponseComparison[]=[];
 const panelWait=()=>Math.max(1,Math.min(unitedPanelWaitMs,Math.floor(started+timeout-performance.now())));
 const cost:UnitedCost={calls:0,readyMs:0,runMs:0,pollMs:0};
 const measure=async<T>(key:'readyMs'|'runMs'|'pollMs',work:()=>Promise<T>):Promise<T>=>{const began=performance.now();try{return await work();}finally{cost[key]+=performance.now()-began;}};
 const costSnapshot=():UnitedCost=>({calls:cost.calls,readyMs:Math.floor(cost.readyMs),runMs:Math.floor(cost.runMs),pollMs:Math.floor(cost.pollMs)});
 const poll=()=>measure('pollMs',()=>pause(150,controller.signal));
 const mark=(stage:UnitedTiming['stage'])=>timings.push({stage,elapsedMs:Math.floor(performance.now()-started)});
 let tab:UnitedTab|undefined;let executionStage:UnitedExecution['stage']='account-before';
 const expected=request.expected;
 const finalIdentity=async(owned:UnitedTab):Promise<UnitedSearchResult|null>=>{
  // Signed out (expected null, route-search.ts): no account is read; the prices are a visitor's.
  if(expected===null)return null;
  await owned.navigate(unitedAccountUrl);
  const account=new UnitedAccountSession(owned,controller.signal),identity=await account.identity();
  if(identity.state!=='authenticated')return {status:'account-required',account:{status:identity.state==='signed-out'?'signed-out':'contract-unobserved',stage:'identity',lastPageState:'unobserved'}};
  if(await account.classify(identity.identity,expected)!=='match')return {status:'account-required',account:{status:'identity-mismatch',stage:'identity',lastPageState:'unobserved'}};
  return null;
 };
 try{
  // Signed out there is no account page to read first: the tab opens on the search itself.
  tab=await UnitedTab.open(client,expected===null?unitedSearchUrl(request.query):unitedAccountUrl,controller.signal,options.placement);const owned=tab;
  const account=new UnitedAccountSession(owned,controller.signal);
  const check=expected===null?{status:'authenticated' as const}:await runAccountFlow({action:'check',source:'united',profile:request.profile,expected},{
   classify:(primary,secondary,identity)=>account.classify(identity,primary,secondary),
   identity:()=>account.identity(),
   page:async action=>{if(action!=='inspect')throw new UnitedTabError('injection-failed');await owned.ready();return account.page.inspect() as Promise<PageState>;},
   beforePassword:async()=>{throw new UnitedTabError('injection-failed');},wait:()=>pause(400,controller.signal),
  },controller.signal);
  if(check.status!=='authenticated')return {status:'account-required',account:{status:check.status,stage:check.stage,lastPageState:check.lastPageState}};
  mark('account-before');executionStage='search-navigation';
  if(expected!==null)await owned.navigate(unitedSearchUrl(request.query));await owned.ready();mark('search-navigation');
  // Signed out: one sample of the search page, never a loop or a wait (visitor-sample.ts); a block
  // or challenge stops here, anything else goes on as a visitor.
  let siteShowsSignedIn=false;
  if(expected===null){const visitor=visitorOutcome('united',await sampleOrUnknown(()=>account.page.visitorSample()));if(visitor.refusal)return {status:'account-required',account:visitor.refusal};siteShowsSignedIn=visitor.siteShowsSignedIn;}
  const results=new UnitedResultsPage(owned);
  // Only round trips compare the flight stream, as before.
  let observer=request.query.returnDate===null?UnitedFlightObserver.off(owned,'outbound'):await UnitedFlightObserver.start(owned,'outbound');
  let parserLabel:string|undefined;
  const call=async(action:UnitedPageAction,input:UnitedPageInput):Promise<UnitedPageResult>=>{
   cost.calls++;executionStage=`${input.phase}-${action}-ready`;await measure('readyMs',()=>owned.ready());
   executionStage=`${input.phase}-${action}-run`;
   const observed=await measure('runMs',()=>results.observe(action,input));
   const stripped=stripUnitedParserDiagnostic(observed);
   // The closed parser label, once per change: the result itself carries only page-unrecognized.
   if(stripped?.label!==parserLabel){parserLabel=stripped?.label;if(parserLabel)flightTrace('search','united-parser-failure','point',{source:'united',cause:`${executionStage}.${parserLabel}`});}
   if(!stripped||!validUnitedPageResult(stripped.value))throw new SearchFailure('invalid-response');return stripped.value;
  };
  const read=async(action:UnitedPageAction,input:UnitedPageInput,expected:'rows',loading=false):Promise<UnitedPageResult>=>{
   let end=Date.now()+(loading?20000:5000);let last:UnitedSearchFailure='timed-out';let pending:UnitedPending|undefined;
   let showAllAttempted=false,list:UnitedListDiagnostic|undefined;
   while(Date.now()<end){
    const result=await call(action,input);pending=result.state==='waiting'?result.pending:undefined;
    if(result.state===expected)return result;
    if(result.state==='error'){
     last=result.reason;
     if(loading&&action==='state'&&result.reason==='results-count-partial'){
      list=result.list;
      if(!showAllAttempted){
       showAllAttempted=true; // A lost click result is terminal; never replay it.
       const shown=await call('show-all-results',input);
       if(shown.state!=='acted')throw new SearchFailure(shown.state==='error'?shown.reason:'invalid-response',undefined,shown.state==='error'&&shown.reason==='results-count-partial'?(shown.list??list):undefined);
       end=Date.now()+20000;
      }
     }else if(!loading||!['query-mismatch','page-unrecognized'].includes(result.reason))throw new SearchFailure(result.reason,undefined,result.list);
    }else if(result.state!=='waiting')throw new SearchFailure('invalid-response');
    await poll();
   }
   const stalePending=pending!==undefined&&(last==='query-mismatch'||last==='page-unrecognized');
   throw new SearchFailure(stalePending?'timed-out':last,pending,last==='results-count-partial'?list:undefined);
  };
  // Combined panel calls own their bounded wait. Never replay the click.
  const panel=async(action:'capture-details'|'capture-fares',input:UnitedPageInput)=>{
   const result=await call(action,input);
   if(result.state==='error')throw new SearchFailure(result.reason,undefined,result.list);
   if(result.state!==(action==='capture-details'?'details':'fares'))throw new SearchFailure('invalid-response');
   return result;
  };
  const act=async(action:UnitedPageAction,input:UnitedPageInput)=>{
   const result=await call(action,input);if(result.state!=='acted')throw new SearchFailure(result.state==='error'?result.reason:'invalid-response');
  };
  const rows=async(phase:'outbound'|'return',loading=false):Promise<UnitedPageRow[]>=>{
   const r=await read('state',{query:request.query,phase},'rows',loading);if(r.state!=='rows')throw new SearchFailure('invalid-response');return r.rows;
  };
  // The refused row's columns with their states, and the policy branch. Every code is named, also one the
  // policy does not know: until 2026-12-28 those were only counted as `unknown` (commit 23af0dde), which
  // left a new column without the one fact that a fix needs. A code is a public column id in capitals of
  // at most 64 characters, checked by the page parser and validUnitedColumnCode; it says nothing of the account.
  const traceUnsupported=(columns:readonly UnitedColumn[],rowCount:number)=>{
   const codes=columns.map(c=>c.code),counts:Record<string,number>={rows:rowCount,cells:columns.length,'first-excluded':firstExcluded?1:0};
   for(const c of columns){const key=`${c.code.toLowerCase().slice(0,49)}.${c.state}`;counts[key]=(counts[key]??0)+1;}
   counts['cabinless']=columns.filter(c=>!unitedCellCabin(c.code)).length;
   const label=columns.some(c=>c.state==='malformed')?'malformed':new Set(codes).size!==codes.length?'duplicate':counts['cabinless']?'cabinless-code':'no-cabin';
   flightTrace('search','united-unsupported-products','point',{source:'united',cause:`${executionStage}.${label}`,counts});
  };
  const withCabins=(page:UnitedPageRow[]):UnitedRow[]=>page.map(row=>{
   const named=unitedNamedRow(row,firstExcluded);
   if(!named){traceUnsupported(row.columns,page.length);throw new SearchFailure('unsupported-products');}
   return named;
  });
  // Once per phase and column: how many rows have it, and what the page calls it.
  const traceUnread=async(phase:'outbound'|'return',found:readonly UnitedRow[])=>{
   for(const code of new Set(found.flatMap(r=>r.columnsNotRead??[]))){
    const name=await results.columnName(code).catch(()=>'unreadable');
    flightTrace('search','united-fares-unread','point',{source:'united',cause:unitedCodeWords(code,name),counts:{rows:found.filter(r=>r.columnsNotRead?.includes(code)).length,of:found.length,return:phase==='return'?1:0}});
   }
  };
  const outboundColumns=new Map<string,UnitedColumn[]>();
  const fares=async(phase:'outbound'|'return',key:string,columns:UnitedColumn[],cabin:UnitedCabin)=>{
   const column=unitedCabinColumn(columns,cabin),groups=column?unitedExpectedFareCodes({query:request.query,phase,cabin,cellCode:column}):null;
   if(!column||!groups)throw new SearchFailure('fare-unrecognized');
   const result=await panel('capture-fares',{query:request.query,phase,key,column,groups,waitMs:panelWait()});
   if(result.state!=='fares')throw new SearchFailure('invalid-response');
   const interpreted=unitedPanelFares({query:request.query,phase,cabin,cellCode:column,groups:result.groups});
   if(interpreted.state==='error')throw new SearchFailure(interpreted.reason);
   return {column,groups,observed:result.groups,fares:interpreted.fares};
  };
  const readColumn=unitedColumnReader((reason,codes)=>flightTrace('search','united-panel-unread','point',{source:'united',cause:reason,counts:unitedCodesSeen(codes)}));
  const responseCandidate=async(phase:'outbound'|'return',initial:UnitedRow[]):Promise<UnitedOption[]|null>=>{
   const end=performance.now()+1000;
   while(performance.now()<end&&!controller.signal.aborted){
    executionStage='validate-capture';cost.calls++;
    const snapshot=await measure('runMs',()=>observer.read(false));
    const options=matchUnitedResponse(snapshot,request.query,phase,initial);if(options)return options;
    const selected=selectUnitedPhaseObservation(snapshot,request.query,phase);
    if(selected.reason!=='not-observed'&&!selected.observation?.responses.some(r=>r.state==='pending'))return null;
    const remaining=end-performance.now();if(remaining<=0)break;
    await measure('pollMs',()=>pause(Math.min(100,remaining),controller.signal));
   }
   return null;
  };
  const capture=async(phase:'outbound'|'return'):Promise<UnitedOption[]>=>{
   const initialPage=await rows(phase,true),initial=withCabins(initialPage),options:UnitedOption[]=[],compared:UnitedComparisonRow[]=[];let faresRead=0;
   await traceUnread(phase,initial);
   if(phase==='outbound')for(const row of initialPage)outboundColumns.set(row.key,row.columns);
   if(request.query.returnDate!==null&&useResponse){
    const candidate=await responseCandidate(phase,initial);
    if(candidate){
     const finalPage=await rows(phase);executionStage='validate-capture';
     if(JSON.stringify(finalPage)!==JSON.stringify(initialPage))throw new SearchFailure('results-changed');
     const finalized=matchUnitedResponse(await observer.read(true),request.query,phase,withCabins(finalPage));
     if(finalized&&JSON.stringify(finalized)===JSON.stringify(candidate)){
      if(phase==='outbound'&&request.query.outboundFlight)return finalized.filter(o=>o.segments.map(s=>s.flightNumber).join(',')===request.query.outboundFlight);
      return finalized.filter(o=>matchesCaptureLeg(scope,phase,o)).map(keepFares).filter(o=>o.fares.length>0);
     }
    }
   }
   for(const [index,row] of initial.entries()){
    // Nearby-airport suggestions are never priced or selected for an exact route.
    if(row.origin!==(phase==='return'?request.query.destination:request.query.origin)||row.destination!==(phase==='return'?request.query.origin:request.query.destination))continue;
    const control=phase==='outbound'&&!!request.query.outboundFlight;
    if(!control&&(!matchesCaptureLeg(scope,phase,row)||!row.cabins.some(allowedCabin)&&!unitedUnreadInScope(row,scope).length))continue;
    const details=await panel('capture-details',{query:request.query,phase,key:row.key,waitMs:panelWait()});
    if(details.state!=='details')throw new SearchFailure('invalid-response');
    const observationRow:UnitedComparisonRow={...row,segments:details.segments,fares:null};compared.push(observationRow);
    if(phase==='outbound'&&request.query.outboundFlight&&details.segments.map(s=>s.flightNumber).join(',')!==request.query.outboundFlight)continue;
    const rowFares:UnitedOption['fares']=[];let shown=row;
    for(const cabin of row.cabins){
     if(scope&&(control?cabin!==unitedProductCabin(request.query.outboundFare!):!allowedCabin(cabin)))continue;
     const columns=initialPage[index]!.columns;
     const got=await readColumn(unitedCabinColumn(columns,cabin),async()=>(await fares(phase,row.key,columns,cabin)).fares,column=>results.openFareCodes({query:request.query,phase,key:row.key,column}));
     if(typeof got==='string')shown=unitedLeftUnread(shown,got);else rowFares.push(...got);
    }
    // A row with a column that was not read has no complete fares to compare with the response.
    observationRow.fares=shown.columnsNotRead?null:rowFares;faresRead+=rowFares.length;
    const option=unitedCapturedOption(shown,details.segments,rowFares,scope,control);if(option)options.push(option);
   }
   const final=await rows(phase);executionStage='validate-capture';
   if(JSON.stringify(final)!==JSON.stringify(initialPage))throw new SearchFailure('results-changed');
   // Skipped panels cannot establish independent full-response parity.
   if(request.query.returnDate!==null&&!scope)responseComparison.push(compareUnitedFlightObservation(await observer.read(true),request.query,phase,compared));
   // A chosen flight is judged by its chosen fare instead, below.
   if(!(phase==='outbound'&&request.query.outboundFlight)&&unitedNothingRead(faresRead,options))throw new SearchFailure('unsupported-products');
   return options;
  };
  const outbound=await capture('outbound');mark('outbound-capture');let found=outbound,selectedOutbound:UnitedOption|null=null;
  if(request.query.outboundFlight){
   executionStage='validate-capture';
   const candidates=outbound.filter(o=>o.segments.map(s=>s.flightNumber).join(',')===request.query.outboundFlight);
   if(candidates.length!==1)throw new SearchFailure('selection-unavailable');selectedOutbound=candidates[0]!;
   const product=request.query.outboundFare!;
   const chosen=unitedChosenFare(selectedOutbound,product);if(chosen!=='offered')throw new SearchFailure(chosen==='not-read'?'unsupported-products':'selection-unavailable');
   if(!matchesCaptureLeg(scope,'outbound',selectedOutbound)){found=[];}else{
    const target=unitedFareSelection(product),key=selectedOutbound.key;
    const opened=await fares('outbound',key,outboundColumns.get(key)??[],target.cabin);
    const shown=opened.observed.find(g=>g.code===target.code);if(!shown)throw new SearchFailure('selection-unavailable');
    const input:UnitedPageInput={query:request.query,phase:'outbound',key,column:opened.column,groups:opened.groups,group:target.code};
    if(target.acknowledge&&shown.acknowledged!==true){
     if(shown.acknowledged!==false){unitedSelectTrace('acknowledge-absent');throw new SearchFailure('fare-unrecognized');}
     // One acknowledgement click, then fresh observations of the same panel until
     // it shows; React applies it asynchronously. Nothing is clicked twice.
     await act('acknowledge-basic',input);
     const {group:_group,...panelInput}=input,end=performance.now()+unitedPanelWaitMs;let confirmed=false;
     while(!confirmed&&performance.now()<end){
      await poll();const seen=await call('read-fares',panelInput);
      if(seen.state==='waiting')continue;
      if(seen.state!=='fares')throw new SearchFailure(seen.state==='error'?seen.reason:'invalid-response');
      const now=seen.groups.find(g=>g.code===target.code)?.acknowledged;
      if(now===true)confirmed=true;else if(now!==false){unitedSelectTrace('acknowledge-lost');throw new SearchFailure('fare-unrecognized');}
     }
     if(!confirmed){unitedSelectTrace('acknowledge-unconfirmed');throw new SearchFailure('timed-out');}
    }
    // Exactly one selection; an uncertain outcome fails the search.
    const before=await owned.location();
    await selectWhenReady(()=>call('select',input),poll);
    // The selection loads the return page; its own recorder starts there.
    const end=Date.now()+20000;
    while(Date.now()<end&&(await owned.location())?.href===before?.href)await poll();
    await observer.stop();await owned.ready();observer=await UnitedFlightObserver.start(owned,'return');
    found=await capture('return');
   }
   mark('return-capture');
  }
  const data={phase:selectedOutbound?'return' as const:'outbound' as const,options:found,selectedOutbound,...(scope?{captureFilters:scope}:{})};
  // The capture stays in this process: no frame size applies (as Alaska after real-as4).
  executionStage='account-after';await observer.stop();
  const after=await finalIdentity(owned);if(after)return after;
  mark('account-after');const result={status:'captured' as const,data,timings,cost:costSnapshot(),...(responseComparison.length?{responseComparison}:{}),...(siteShowsSignedIn?{siteShowsSignedIn:true as const}:{})};
  return result;
 }catch(error){
  if(error instanceof SearchFailure&&error.reason==='no-results'&&tab&&!controller.signal.aborted){
   const after=await finalIdentity(tab).catch(()=>undefined);if(after)return after;
  }
  const reason:UnitedSearchFailure=timedOut?'timed-out':error instanceof SearchFailure?error.reason:error instanceof UnitedTabError&&['browser-required','cancelled','network-error'].includes(error.reason)?error.reason as 'browser-required'|'cancelled'|'network-error':error instanceof UnitedStaleError?'query-mismatch':'page-unrecognized';
  const rawCause=timedOut?'timed-out':error instanceof SearchFailure?(error.pending??error.reason):error instanceof UnitedTabError?error.reason:'unexpected-error';
  const cause=unitedExecutionCauses.includes(rawCause as UnitedExecution['cause'])?rawCause as UnitedExecution['cause']:'unexpected-error';
  return {status:'search-error',reason,...(reason==='results-count-partial'&&error instanceof SearchFailure&&error.list?{list:error.list}:{}),execution:{stage:executionStage,cause},timings,cost:costSnapshot(),...(responseComparison.length?{responseComparison}:{})};
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);await tab?.close();}
}
