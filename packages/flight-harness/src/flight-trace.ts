// Flight side of the shared request trace. One scope per tool call names its source
// and operation; every record is closed slugs and integers only. Tracing never
// throws into, waits for, or changes the traced work.
import {AsyncLocalStorage} from 'node:async_hooks';
import {trace,type TraceStage} from '../../domain_api/request-trace.js';
import type {AccountObserver} from './extension-runtime/operation-observation.js';
import type {SearchResult} from './types.js';

export type TraceRecord=Parameters<typeof trace>[0];
type Outcome=NonNullable<TraceRecord['outcome']>;
export type TraceDetail=Omit<TraceRecord,'source'|'operation'|'stage'|'step'|'phase'>&{source?:string};
type Scope={source:string;operation:string;sink:(record:TraceRecord)=>void};
const scopes=new AsyncLocalStorage<Scope>();
const unscoped='flight';

/** One tool call. A nested scope keeps the enclosing sink (tests supply one). */
export function withFlightTrace<T>(work:()=>T,sink?:(record:TraceRecord)=>void):T {
 return scopes.run({source:unscoped,operation:unscoped,sink:sink??scopes.getStore()?.sink??trace},work);
}
/** Names the call once its arguments are parsed. */
export function describeFlightTrace(source:string|undefined,operation:string):void {
 const scope=scopes.getStore();if(!scope)return;
 if(source)scope.source=source;if(operation)scope.operation=operation;
}
export function flightTrace(stage:TraceStage,step:string,phase:TraceRecord['phase'],detail:TraceDetail={}):void {
 try{
  const scope=scopes.getStore(),{source,...rest}=detail,sink=scope?.sink??trace;
  const record:TraceRecord={source:source??scope?.source??unscoped,operation:scope?.operation??unscoped,stage,step,phase,...rest};
  held(()=>sink(record));
 }catch{/* Observation only. */}
}
// A repeated poll's records, held until the poller decides: released in full (the poll saw
// something new) or dropped and only counted. Live delta-handoff-r6d: a ten-minute human wait
// traced about ten records per 1.3 s poll and filled the call's record cap before it ended.
type Hold={emits:(()=>void)[]|undefined};
const holds=new AsyncLocalStorage<Hold>();
/** Writes now, or holds the write while a held poll is still running. */
const held=(emit:()=>void)=>{const hold=holds.getStore();if(hold?.emits)hold.emits.push(emit);else emit();};
export type HeldTrace<T>={settled:{value:T}|{error:unknown};records:number;release():void};
/** Runs `work` with every flight trace record it makes held, the primitive client's included
 * (`heldTraceHooks`). Nothing is written until `release`; never calling it drops them. A record
 * made after `work` settled (a late callback) is written as usual. */
export async function holdFlightTrace<T>(work:()=>Promise<T>):Promise<HeldTrace<T>> {
 const hold:Hold={emits:[]};
 const settled=await holds.run(hold,()=>work().then(value=>({value}),(error:unknown)=>({error})));
 const emits=hold.emits!;hold.emits=undefined;
 return {settled,records:emits.length,release(){for(const emit of emits)try{emit();}catch{/* Observation only. */}}};
}
/** Primitive client trace hooks that honour `holdFlightTrace`. */
export function heldTraceHooks<H extends {trace(record:TraceRecord):void}>(hooks:H):H {
 return {...hooks,trace(record:TraceRecord){held(()=>hooks.trace(record));}};
}
/** An error code or closed label as a trace slug, e.g. LOGIN_TIMEOUT -> login-timeout. */
export const traceSlug=(value:string)=>value.toLowerCase().replace(/[_/]/g,(c)=>c==='_'?'-':'.');
export const elapsed=(started:number)=>Math.max(0,Math.round(performance.now()-started));

/** Where a typed diagnostic step belongs in the request lifecycle. */
export function diagnosticStage(step:string):TraceStage {
 if(/^(operation-started|profile-lock|united-lock-acquired|united-connect-start|united-connected|browser-launch|cache-|forced-refresh)/.test(step))return 'admission';
 if(/^(response-|expedia-response-|alaska-date-category-|alaska-airport-|united-browser-result)/.test(step)||step.endsWith('-captured'))return 'read';
 if(/^(search-submit|search-resumed|search-network-retry|return-|navigation|http-forbidden|network-|alaska-stage-|alaska-search-|united-execution-|united-search-|delta-search-|delta-dom-search-|browser-native-crash|browser-disconnected)/.test(step))return 'search';
 if(step==='manual-browser-close')return 'cleanup';
 return 'sign-in';
}

// The extension host's own lifecycle events, as trace records.
const observedStages:Record<Parameters<AccountObserver>[0],[TraceStage,string]>={
 admission:['admission','extension-operation'],presentation:['sign-in','human-presentation'],'human-wait':['sign-in','human-wait'],
 'account-proof':['sign-in','account-proof'],search:['search','extension-search'],parse:['read','parse'],cleanup:['cleanup','operation-end'],
 'manual-browser':['sign-in','manual-browser'],'manual-workflow-close':['cleanup','manual-workflow-close'],
 'dates-reveal-refused':['search','dates-reveal-refused'],'dates-reveal-pending':['search','dates-reveal-pending'],
};
const observedOutcomes:Partial<Record<Parameters<AccountObserver>[2],Outcome>>={
 acknowledged:'completed',completed:'completed',authenticated:'completed',refused:'refused',cancelled:'cancelled',timeout:'timeout',
};
export function traceAccountEvent(...[step,phase,outcome,error]:Parameters<AccountObserver>):void {
 try{
  const [stage,name]=observedStages[step]??['sign-in',step];
  // Every other end outcome (signed-out, challenge, unknown, failed) is a failure.
  const result=phase==='start'?undefined:observedOutcomes[outcome]??'failed';
  const cause=error&&error!=='none'?traceSlug(error):outcome==='signed-out'||outcome==='challenge'?outcome:undefined;
  flightTrace(stage,name,phase,{...(result?{outcome:result}:{}),...(cause?{cause}:{})});
 }catch{/* Observation only. */}
}

const slugPattern=/^[a-z][a-z0-9.-]{0,63}$/;
/** A closed label as given, or `unrecognized`: never a free value. */
export const closedLabel=(value:unknown)=>typeof value==='string'&&slugPattern.test(value)?value:'unrecognized';
/** A fixed label of a page (never an amount or account data) as a trace word: lower case, a space as `.`, any
 * other mark as `-`, so `One-Way` and `One Way` stay apart; `absent` when nothing is shown. */
export const labelWord=(v:string,most=24):string=>v.toLowerCase().replace(/ /g,'.').replace(/[^a-z0-9.]/g,'-').slice(0,most)||'absent';
/** The closed code or reason an error carries (FlightError, host, tab or transport), never its message. */
export function errorSlug(error:unknown):string {
 try{
  if(error&&typeof error==='object'){
   for(const key of ['code','reason']){
    const field=Object.getOwnPropertyDescriptor(error,key);
    if(field&&'value' in field&&typeof field.value==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(field.value))return traceSlug(field.value);
   }
  }
 }catch{/* Fall through. */}
 return 'unclassified';
}
const errorOutcome=(slug:string):Outcome=>slug==='cancelled'||slug==='login-cancelled'?'cancelled':slug.includes('timeout')||slug==='timed-out'?'timeout':'failed';

/** The extension host request of one search: sent, then the validated status it returned. */
export async function traceHostRequest<R>(run:()=>Promise<R>,detail:(result:R)=>TraceDetail=hostResultDetail):Promise<R> {
 const started=performance.now();flightTrace('search','host-request','start');
 let result:R;
 try{result=await run();}
 catch(error){const slug=errorSlug(error);flightTrace('search','host-request','end',{outcome:errorOutcome(slug),error:slug,dur:elapsed(started)});throw error;}
 let described:TraceDetail;try{described=detail(result);}catch{described={outcome:'failed',error:'unclassified'};}
 flightTrace('search','host-request','end',{...described,dur:elapsed(started)});
 return result;
}
/** A search envelope's status; an account refusal names the flow's status, stage and last page state. */
export function hostResultDetail(result:unknown,cause?:string):TraceDetail {
 const r=(result&&typeof result==='object'?result:{}) as {status?:unknown;reason?:unknown;account?:{status?:unknown;stage?:unknown;lastPageState?:unknown}};
 if(r.status==='captured')return {outcome:'completed'};
 if(r.status==='account-required')return {outcome:'refused',error:'account-required',cause:[r.account?.status,r.account?.stage,r.account?.lastPageState].map(closedLabel).join('.')};
 if(r.status==='search-error'){const reason=closedLabel(r.reason);return {outcome:errorOutcome(reason),error:reason,...(cause?{cause}:{})};}
 return {outcome:'failed',error:'invalid-result'};
}
/** What a result holds, as counts only. */
export function resultCounts(result:SearchResult):TraceDetail {
 const fares=result.outbound.reduce((n,option)=>n+option.fares.length,0);
 return {cause:result.coverage??'unknown',coverage:{returned:result.outbound.length},
  counts:{outbound:result.outbound.length,inbound:result.inbound?.length??0,fares,warnings:result.warnings.length}};
}
/** Result reading: parsing a captured response into flights. */
export function traceParsed<T extends SearchResult>(work:()=>T):T {
 flightTrace('read','parse','start');
 try{const result=work();flightTrace('read','parse','end',{outcome:'completed',...resultCounts(result)});return result;}
 catch(error){flightTrace('read','parse','end',{outcome:'failed',error:errorSlug(error)});throw error;}
}
/** The final read the caller receives: how many are shown of how many found, and from where. */
export function traceResults(result:SearchResult):void {
 try{
  const shown=Math.min(result.displayLimit??result.outbound.length,result.outbound.length);
  flightTrace('read','results','point',{outcome:'completed',...resultCounts(result),coverage:{returned:shown,total:result.outbound.length},cause:result.cache?.source??'live'});
 }catch{/* Observation only. */}
}
