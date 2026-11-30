// P1r9 B revision5. Pure routing; fixed-route adapters own browser, filesystem,
// credential, cache and identity verification.
export type Route = 'firefox' | 'chrome';
export type AccountSource = 'delta' | 'united';
export type HumanPolicy = 'after-password' | 'allow';
export type PasswordSubmission = false | true | 'unknown';
export type Cleanup = 'confirmed' | 'not-owned' | 'unknown';
export type Eligibility = 'next-route' | 'credentials' | 'terminal';
export type Phase = 'setup' | 'session' | 'search' | 'cache-guard' | 'recovery';
export const routePolicy = {delta:['firefox','chrome'],united:['chrome']} as const;
export const reasons = ['credential-access-denied','credential-setup-required','session-required','browser-unavailable','setup-missing','provider-failure','network-failure','identity-conflict','trust-failure','busy','locked','cancelled','cache-provenance-changed','credential-rejected','human-incomplete','recovery-unavailable','unknown-error','invalid-evidence','login-timeout'] as const;
export type Reason = typeof reasons[number];
const terminalReasons = new Set<Reason>(['credential-access-denied','credential-setup-required','identity-conflict','trust-failure','busy','locked','cancelled','cache-provenance-changed','credential-rejected','human-incomplete','recovery-unavailable','unknown-error','invalid-evidence','login-timeout']);
export interface SearchFailure {
 kind:'failure'; phase:Exclude<Phase,'recovery'>; reason:Reason;
 eligibility:Eligibility; cleanup:Cleanup;
}
export interface SearchSuccess<T> {
 kind:'success'; value:T; cleanup:'confirmed'; provenance:'verified'; cache:'live'|'cache';
}
export type SearchOutcome<T> = SearchSuccess<T> | SearchFailure;
export interface RecoveryOutcome {
 kind:'authenticated'|'failure'; reason:'none'|Reason;
 evidence:'validated-v2'|'unverified'; passwordSubmission:PasswordSubmission;
 cleanup:'confirmed'|'unknown'; human:'none'|'completed'|'incomplete';
 eligibility:'next-route'|'terminal';
}
export interface FixedRouteCandidate<T> {
 readonly route:Route;
 // Must perform no credential recovery or human handoff. It owns its immutable
 // route-specific cache partition and binding checks before AND after capture.
 searchSession(context:{signal:AbortSignal;afterRecovery:boolean}):Promise<SearchOutcome<T>>;
 // The adapter invokes the explicit-route helper. It verifies the v2 receipt's
 // exact PID/start/result/route before claiming evidence:'validated-v2'.
 recover?(context:{signal:AbortSignal;humanPolicy:HumanPolicy}):Promise<RecoveryOutcome>;
}
export interface Attempt {
 route:Route; operation:'session-search'|'recovery'|'recovered-search'; phase:Phase;
 outcome:'success'|'failure'; reason:'none'|Reason; eligibility:Eligibility;
 cleanup:Cleanup; durationMs:number;
 cache?:'live'|'cache'; humanPolicy?:HumanPolicy;
 evidence?:RecoveryOutcome['evidence']; passwordSubmission?:PasswordSubmission;
 human?:RecoveryOutcome['human'];
}
export type CoordinatorReason = Reason | 'unverified-cleanup' | 'password-replay-blocked' | 'no-eligible-credential-path' | 'credential-paths-exhausted' | 'invalid-route-policy';
export type RoutedResult<T> = {ok:true;value:T;route:Route;cache:'live'|'cache';attempts:Attempt[]} | {ok:false;reason:CoordinatorReason;attempts:Attempt[]};

const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const oneOf=(v:unknown,values:readonly string[])=>typeof v==='string'&&values.includes(v);
function validSearch<T>(value:unknown):value is SearchOutcome<T> {
 if(exact(value,['kind','value','cleanup','provenance','cache'])&&value.kind==='success')return value.cleanup==='confirmed'&&value.provenance==='verified'&&oneOf(value.cache,['live','cache']);
 if(!exact(value,['kind','phase','reason','eligibility','cleanup'])||value.kind!=='failure'||!oneOf(value.phase,['setup','session','search','cache-guard'])||!oneOf(value.reason,reasons)||!oneOf(value.eligibility,['next-route','credentials','terminal'])||!oneOf(value.cleanup,['confirmed','not-owned','unknown']))return false;
 if(value.cleanup==='not-owned'&&value.phase!=='setup')return false;
 if(value.phase==='cache-guard'&&value.reason!=='cache-provenance-changed')return false;
 if(terminalReasons.has(value.reason as Reason))return value.eligibility==='terminal';
 if(value.eligibility==='credentials')return value.reason==='session-required';
 return value.eligibility==='terminal'||value.eligibility==='next-route'&&value.reason!=='session-required';
}
function validRecovery(value:unknown):value is RecoveryOutcome {
 if(!exact(value,['kind','reason','evidence','passwordSubmission','cleanup','human','eligibility'])||!oneOf(value.kind,['authenticated','failure'])||!oneOf(value.reason,['none',...reasons])||!oneOf(value.evidence,['validated-v2','unverified'])||!(value.passwordSubmission===false||value.passwordSubmission===true||value.passwordSubmission==='unknown')||!oneOf(value.cleanup,['confirmed','unknown'])||!oneOf(value.human,['none','completed','incomplete'])||!oneOf(value.eligibility,['next-route','terminal']))return false;
 if(value.kind==='authenticated')return value.reason==='none'&&value.human!=='incomplete';
 if(value.reason==='none')return false;
 return !terminalReasons.has(value.reason as Reason)||value.eligibility==='terminal';
}
const safeCleanup=(cleanup:Cleanup)=>cleanup==='confirmed'||cleanup==='not-owned';

export async function coordinateRoutes<T>(source:AccountSource,candidates:readonly FixedRouteCandidate<T>[],options:{signal:AbortSignal;now?:()=>number}):Promise<RoutedResult<T>> {
 const {signal}=options,now=options.now??Date.now,attempts:Attempt[]=[];
 const stop=(reason:CoordinatorReason):RoutedResult<T>=>({ok:false,reason,attempts:[...attempts]});
 const expected=routePolicy[source];
 if(!expected||candidates.length!==expected.length||candidates.some((c,i)=>c.route!==expected[i]))return stop('invalid-route-policy');
 const elapsed=(start:number)=>{const n=now()-start;return Number.isFinite(n)?Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.floor(n))):0;};
 const runSearch=async(candidate:FixedRouteCandidate<T>,afterRecovery:boolean):Promise<SearchOutcome<T>>=>{
  const start=now();let result:SearchOutcome<T>;
  try{
   const value:unknown=await candidate.searchSession({signal,afterRecovery});
   result=validSearch<T>(value)?value:{kind:'failure',phase:'search',reason:'invalid-evidence',eligibility:'terminal',cleanup:'unknown'};
  }catch{result={kind:'failure',phase:'search',reason:signal.aborted?'cancelled':'unknown-error',eligibility:'terminal',cleanup:'unknown'};}
  attempts.push(result.kind==='success'?{route:candidate.route,operation:afterRecovery?'recovered-search':'session-search',phase:'search',outcome:'success',reason:'none',eligibility:'terminal',cleanup:result.cleanup,durationMs:elapsed(start),cache:result.cache}:{route:candidate.route,operation:afterRecovery?'recovered-search':'session-search',phase:result.phase,outcome:'failure',reason:result.reason,eligibility:result.eligibility,cleanup:result.cleanup,durationMs:elapsed(start)});
  return result;
 };
 const success=(candidate:FixedRouteCandidate<T>,result:SearchSuccess<T>):RoutedResult<T>=>({ok:true,value:result.value,route:candidate.route,cache:result.cache,attempts:[...attempts]});
 const eligible:FixedRouteCandidate<T>[]=[];
 const setupUnavailable=new Set<Route>();
 // Pass 1: finish all relevant session-backed routes before any helper call.
 for(const candidate of candidates){
  if(signal.aborted)return stop('cancelled');
  const result=await runSearch(candidate,false);
  if(signal.aborted)return stop('cancelled');
  if(result.kind==='success')return success(candidate,result); // Empty is success.
  if(result.eligibility==='terminal')return stop(result.reason);
  if(!safeCleanup(result.cleanup))return stop('unverified-cleanup');
  if(result.phase==='setup'&&result.cleanup==='not-owned'&&['browser-unavailable','setup-missing'].includes(result.reason))setupUnavailable.add(candidate.route);
  if(result.eligibility==='credentials'&&candidate.recover)eligible.push(candidate);
 }
 if(!eligible.length)return stop('no-eligible-credential-path');
 // Pass 2: only candidates specifically classified as needing credentials.
 for(const candidate of eligible){
  if(signal.aborted)return stop('cancelled');
  const humanPolicy:HumanPolicy=candidate.route==='firefox'&&!setupUnavailable.has('chrome')?'after-password':'allow';
  const start=now();let recovered:RecoveryOutcome;
  try{
   const value:unknown=await candidate.recover!({signal,humanPolicy});
   recovered=validRecovery(value)?value:{kind:'failure',reason:'invalid-evidence',evidence:'unverified',passwordSubmission:'unknown',cleanup:'unknown',human:'none',eligibility:'terminal'};
  }catch{recovered={kind:'failure',reason:signal.aborted?'cancelled':'unknown-error',evidence:'unverified',passwordSubmission:'unknown',cleanup:'unknown',human:'none',eligibility:'terminal'};}
  // A first-route human handoff without any password dispatch contradicts policy.
  if(humanPolicy==='after-password'&&recovered.human!=='none'&&recovered.passwordSubmission===false)recovered={...recovered,kind:'failure',reason:'invalid-evidence',eligibility:'terminal'};
  attempts.push({route:candidate.route,operation:'recovery',phase:'recovery',outcome:recovered.kind==='authenticated'?'success':'failure',reason:recovered.reason,eligibility:recovered.eligibility,cleanup:recovered.cleanup,durationMs:elapsed(start),humanPolicy,evidence:recovered.evidence,passwordSubmission:recovered.passwordSubmission,human:recovered.human});
  if(signal.aborted)return stop('cancelled');
  // A terminal OS/setup/cancellation result needs no replay permission. Preserve
  // its useful reason even when no worker ran to write a v2 receipt.
  if(recovered.kind==='failure'&&recovered.eligibility==='terminal')return stop(recovered.reason as Reason);
  if(recovered.evidence!=='validated-v2')return stop('invalid-evidence');
  if(recovered.cleanup!=='confirmed')return stop('unverified-cleanup');
  if(recovered.kind==='authenticated'){
   const result=await runSearch(candidate,true);
   if(signal.aborted)return stop('cancelled');
   if(result.kind==='success')return success(candidate,result);
   if(result.eligibility==='terminal')return stop(result.reason);
   if(!safeCleanup(result.cleanup))return stop('unverified-cleanup');
  }else if(recovered.eligibility==='terminal')return stop(recovered.reason as Reason);
  // Missing evidence was rejected above. Neither a lost submission response nor
  // a completed/incomplete human handoff permits another automated password.
  if(recovered.passwordSubmission!==false||recovered.human!=='none')return stop('password-replay-blocked');
 }
 return stop('credential-paths-exhausted');
}

// Alaska deliberately stays outside the account-route algorithm: its existing
// adapter owns its cache, recovery and cancellation behavior unchanged.
export function dispatchSource<T>(request:{source:'alaska';legacy:()=>Promise<T>}|{source:AccountSource;candidates:readonly FixedRouteCandidate<T>[];signal:AbortSignal;now?:()=>number}):Promise<T|RoutedResult<T>> {
 return request.source==='alaska'?request.legacy():coordinateRoutes(request.source,request.candidates,request);
}
