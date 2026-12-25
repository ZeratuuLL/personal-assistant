import {AccountTab,AccountTabError,observeManualPort,pause} from './account-tabs.js';
import type {FlightPort,PortPageArgs,ProofOutcome} from './port.js';
import type {PageAction,PageState,PageInspection} from '../../../flight-transport/src/account-protocol.js';
import {diagnoseUnitedSummary,observeUnitedSummary} from './united-account-summary.js';
import type {AccountOptions,AccountOutcome,FailedAccount,ProofVerification,SealedAccountResult as SealedResult} from './account-result.js';
import {observeAccount,observeAccountStep,type AccountObserver} from './operation-observation.js';
import {flightTrace,errorSlug,elapsed,holdFlightTrace,closedLabel} from '../flight-trace.js';
import type {AccountSource,AccountProof,AccountDiagnostic,AccountObservation,IdentityDiagnostic,FormShape,LastPageState,AccountFailure,AccountStage,AccountRequest,AccountRecoveryMetadata,AccountCheck,LoginCredential} from '../../../flight-transport/src/account-protocol.js';
import type {Id} from '../../../flight-transport/src/wire.js';
import type {UnavailableReason} from '../account/sign-in.js';
import {signInNotice,signInNoticeDeadline} from './sign-in-notice.js';
import {humanLoginWindowMs} from '../errors.js';
import {profiles} from '../profile.js';
import {settleSavedLogin} from '../account/saved-login.js';
class AccountProofConflictError extends Error {readonly reason='binding-conflict';constructor(){super('binding-conflict');}}
// real-par8 (the user's rule): the person closing the sign-in tab shown to them ends that sign-in at
// once as its own outcome, `closed-by-person`: no replacement tab, no further attempt, no waiting out
// the window. Only the shown tab's confirmed removal is a close (`tab-closed`, account-tabs.ts and
// primitive-tab.ts); our own cleanup and any other tab (a site's popup) never are.
const accountFailure=(error:unknown):AccountFailure=>error instanceof AccountTabError&&error.tabCause==='tab-closed'?'closed-by-person':
 error instanceof AccountTabError||error instanceof AccountProofConflictError?error.reason:'injection-failed';
// An observed account is an identity handle: the browser keeps the identifier and
// compares it with saved proofs on request. Equal handles do not imply one account.
export type ObservedIdentity={state:'authenticated';identity:Id}|{state:'signed-out'}|{state:'unavailable';reason?:UnavailableReason};
export interface AccountDriver {
 observeIdentity?():Promise<ObservedIdentity>;
 recoveryEntryUnavailable?():Promise<boolean>;
 /** `before` (Date.now()): no direct identity request starts at or after it; the read then reports
  * unavailable. The flow passes it to its first read on the Delta recovery path (the gate's deadline). */
 identity(before?:number):Promise<ObservedIdentity>;
 /** When (Date.now()) each provider identity request the driver sent so far started: on Delta, each
  * dashboard request. The Delta recovery gate bounds the requests by these. */
 identityRequests?():readonly number[];
 // Compares the account behind a handle with saved proofs, in the browser.
 classify(primary:AccountProof,secondary:AccountProof|undefined,identity:Id):Promise<ProofOutcome>;
 // A new proof of the account behind a handle, or null when the browser refuses.
 bind?(identity:Id):Promise<AccountProof|null>;
 /** `controlOnly` (open-login): use only the page's own sign-in control; when it is gone, report
  * `unknown` instead of navigating to the login page. */
 page(action:PageAction,credential?:LoginCredential,options?:{controlOnly?:boolean}):Promise<PageState>;
 formShape?():FormShape|null;
 diagnostic?():Promise<AccountObservation>;
 openAccountMenu?():Promise<'authenticated'|'unavailable'>;
 /** Before the one password entry. `handoff`: the driver could not prepare the submission (r37:
  * no front turn in time to show the tab), so the person is asked and nothing is entered. */
 beforePassword():Promise<void|'handoff'>;
 rememberedAccount?(proof:AccountProof):Promise<'bound-match'|'no-match'|'not-recognized'>;
 rememberedPassword?(proof:AccountProof,password:string):Promise<PageState>;
 /** After the account switch (United): whether the form now shown has a number field proven empty. */
 numberFieldEmpty?():Promise<boolean>;
 /** `alreadySignedIn`: the first poll after the show already matched, so no poll saw the account
  * signed out or another account (waitForHumanVerification): nobody had to act. */
 verifyWithHuman?(expected?:AccountProof|null,onReady?:()=>void):Promise<{state:'authenticated';identity:Id;alreadySignedIn?:boolean}>;
 wait():Promise<void>;
 /** The saved password may not be submitted (account/saved-login.ts): the site refused it earlier, or
  * its last answer is unknown. The person is asked instead, before any form action. */
 savedLoginHeld?():boolean;
 /** Keeps readable evidence of the page last seen, with why the flow asked for the person or ended
  * (account/evidence.ts). Bounded, and never throws. */
 evidence?(step:'handoff'|'sign-in-end',reason:string,details?:readonly string[]):Promise<void>;
}
export async function runAccountFlow(request:Exclude<AccountRequest,{action:'diagnose'}>,driver:AccountDriver,signal:AbortSignal,timeout=45000,observeDeltaSession=false,options:AccountOptions={}):Promise<AccountOutcome> {
 return runAccountFlowTracked(request,driver,signal,timeout,observeDeltaSession,recoveryProgress(),options);
}
/** How long a password form may stay after the automatic submission before the tab is handed
 * to the person. Not measured: Delta's post-submission timing is still to be observed live. */
export const postSubmissionPasswordMs=8000;
/** The sign-in pages that, persisting `postSubmissionPasswordMs` after the one submission, hand the
 * tab to the person (r35). An unrecognized page is not among them. */
const postSubmissionLoginPages:readonly PageState[]=['password','credentials','login-entry','identifier','submitted'];
/** Recognized sign-in pages: seeing one establishes a sign-in context (r35). */
const signInEvidence:readonly PageState[]=['login-entry','identifier','password','credentials'];
/** How long recovery leaves an unrecognized first page to render before opening login (real-fl4
 * United: the check's page took 0.93 s from binding to its sign-in form). */
export const firstLookSettleMs=2000;
/** The shortest spacing of recovery's account re-reads on an unrecognized or signed-in page (live C1). */
export const restoreReadMs=3000;
/** How long the page may take after the account switch to show the ordinary form (`afterSwitch`). */
export const accountSwitchMs=8000;
/** What the first pages after the one press of the account switch mean: the ordinary form, the page still
 * changing, or anything else, which ends the automatic part. */
export const afterSwitch=(state:PageState,elapsedMs:number):'form'|'wait'|'stop'=>
 state==='identifier'||state==='credentials'?'form':(state==='password'||state==='unknown')&&elapsedMs<accountSwitchMs?'wait':'stop';
/** The pages on which the flow would start a saved attempt (an identifier or a password entry). */
const savedAttemptPages:readonly PageState[]=['identifier','password','credentials'];
/** `alreadySignedIn`: trace only; the human wait matched without any poll seeing the account not signed in. */
export type RecoveryProgress=Omit<AccountRecoveryMetadata,'cleanup'> & {passwordAttempted:boolean;alreadySignedIn?:boolean};
export const recoveryProgress=():RecoveryProgress=>({passwordSubmission:false,passwordAttempted:false,human:'none'});
export function recoveryMetadata(progress:RecoveryProgress,cleanup:AccountRecoveryMetadata['cleanup']='unknown'):AccountRecoveryMetadata {
 return {passwordSubmission:progress.passwordSubmission,cleanup,human:progress.human};
}
// One account flow in the trace: its start, then its status with the stage and last
// page state it ended on.
export async function runAccountFlowTracked(request:Exclude<AccountRequest,{action:'diagnose'}>,driver:AccountDriver,signal:AbortSignal,timeout:number,observeDeltaSession:boolean,progress:RecoveryProgress,options:AccountOptions):Promise<AccountOutcome> {
 const started=performance.now(),step=`account-${request.action}`,source=request.source;
 flightTrace('sign-in',step,'start',{source});
 let outcome:AccountOutcome|undefined;
 try{
  outcome=await accountFlow(request,driver,signal,timeout,observeDeltaSession,progress,options);
  // An ordinary check settles an unclear saved submission too: the slow login had worked.
  if(outcome.status==='authenticated'&&(request.expected||progress.passwordSubmission===true))settleSavedLogin(profiles.directory(source,request.profile));
  return outcome;
 }
 finally{
  const status=outcome?.status,failed=outcome&&outcome.status!=='authenticated'?outcome:undefined;
  flightTrace('sign-in',step,'end',{source,outcome:status==='authenticated'?'completed':status==='cancelled'?'cancelled':status==='flow-timeout'||status==='ready-timeout'?'timeout':'failed',
   ...(status==='authenticated'?{}:{error:status??'unclassified'}),...(failed?{cause:`${failed.stage}.${failed.lastPageState}`}:{}),dur:elapsed(started),
   counts:{'password-attempted':progress.passwordAttempted?1:0,'password-unknown':progress.passwordSubmission==='unknown'?1:0,'human-completed':progress.human==='completed'&&!progress.alreadySignedIn?1:0,'human-incomplete':progress.human==='incomplete'?1:0,
    ...(progress.alreadySignedIn?{'human-already-signed-in':1}:{})}});
  // A check is not a sign-in: its refusal leads to one, which leaves its own evidence.
  if(request.action!=='check'&&status!=='authenticated')await driver.evidence?.('sign-in-end',status??'unclassified',[
   `ended at stage ${failed?.stage??'unknown'}`,`password submitted: ${progress.passwordSubmission===true?'yes':progress.passwordSubmission==='unknown'?'not confirmed':'no'}`,
   `person: ${progress.human==='none'?'not asked':progress.human==='completed'?'finished':'did not finish'}`]);
 }
}
/** Delta recovery's evidence gate. At most `maxRequests` dashboard requests in all, counted as the
 * driver sent them (`identityRequests`), the flow's first identity read included: a retry is due from
 * `retryAtMs` after the flow started (by how many were sent) and at least `spacingMs` after the last
 * request started, all within `windowMs` of the start; a read still running then is ignored. Between
 * reads the page is inspected (DOM only), never navigated. It ends on the first evidence: a readable
 * identity, or a login entry or sign-in form; a signed-in page while the identity is unavailable is
 * not evidence. Otherwise `contract-unobserved` at the deadline. `deadline` (r35): the call's sign-in
 * notice deadline, which ends the window earlier when it comes first; `read`: the flow's identity
 * reader, which keeps the last read for the flow. */
export const deltaRecoverGateBounds={windowMs:20_000,retryAtMs:[6_000,15_000],spacingMs:3_000,maxRequests:3};
const gateEvidencePages:readonly PageState[]=['login-entry','identifier','password','credentials'];
type GateResult={kind:'identity';identity:ObservedIdentity}|{kind:'page';state:PageState}|{kind:'failure';status:AccountFailure};
async function deltaRecoverGate(driver:AccountDriver,observe:()=>Promise<PageState>,started:number,signal:AbortSignal,step='delta-recover-gate',
 deadline=Infinity,read:()=>Promise<ObservedIdentity>=()=>driver.identity()):Promise<GateResult> {
 const {windowMs,retryAtMs,spacingMs,maxRequests}=deltaRecoverGateBounds,end=Math.min(started+windowMs,deadline);
 // A driver without its own record: one request per identity read, the flow's first at its start.
 const counted:number[]=[started],requests=()=>driver.identityRequests?.()??counted;
 let cause='deadline';
 const done=(result:GateResult)=>{
  flightTrace('sign-in',step,'point',{source:'delta',outcome:result.kind==='failure'?'refused':'completed',cause,counts:{'dashboard-posts':requests().length}});
  return result;
 };
 /** `work`'s result, or undefined when the window ends first (its later result is ignored). */
 const within=async<T>(work:Promise<T>):Promise<T|undefined>=>{
  work.catch(()=>{});let timer:ReturnType<typeof setTimeout>|undefined;
  const late=new Promise<undefined>(resolve=>{timer=setTimeout(resolve,Math.max(0,end-Date.now()),undefined);});
  try{return await Promise.race([work,late]);}finally{clearTimeout(timer);}
 };
 while(Date.now()<end){
  if(signal.aborted)throw new AccountTabError('cancelled');
  const now=Date.now(),sent=requests(),due=started+(retryAtMs[Math.max(0,sent.length-1)]??Infinity);
  if(sent.length<maxRequests&&now>=due&&now-(sent.at(-1)??started)>=spacingMs){
   if(!driver.identityRequests)counted.push(now);
   const restored=await within(read());
   if(!restored)break;
   if(restored.state!=='unavailable'){cause=`identity-${restored.state}`;return done({kind:'identity',identity:restored});}
  }
  await driver.wait();
  if(Date.now()>=end)break;
  const state=await within(observe());
  if(state===undefined)break;
  if(['verification-required','credential-rejected','credential-field-unusable','site-error'].includes(state)){cause=`page-${state}`;return done({kind:'failure',status:state as AccountFailure});}
  if(gateEvidencePages.includes(state)){cause=`page-${state}`;return done({kind:'page',state});}
 }
 return done({kind:'failure',status:'contract-unobserved'});
}
async function accountFlow(request:Exclude<AccountRequest,{action:'diagnose'}>,driver:AccountDriver,signal:AbortSignal,timeout:number,observeDeltaSession:boolean,progress:RecoveryProgress,options:AccountOptions):Promise<AccountOutcome> {
 const observingSession=observeDeltaSession&&request.source==='delta'&&request.action==='check';
 const routed=request.action==='recover'&&request.humanPolicy!==undefined;
 // A human-only recovery (Delta, after a check's sign-in-required): the person signs in. It never
 // signs out, opens login or acts on a form; it hands off only on page evidence of sign-in.
 const humanOnly=request.action==='recover'&&request.humanPolicy==='human-only';
 const secondaryExpected=request.action==='manual'?undefined:request.secondaryExpected;
 let stage:AccountStage='session',passwordAttempted=false,lastPageState:LastPageState='unobserved';
 const measured=(result:SealedResult):AccountOutcome=>routed?{...result,...recoveryMetadata(progress)}:result;
 const fail=(status:AccountFailure):AccountOutcome=>measured({status,stage,passwordAttempted,lastPageState} satisfies FailedAccount);
 // A match is recorded with the handle and the exact proofs the browser compared.
 let matched:{identity:Id;verification:ProofVerification}|undefined;
 const classify=async(expected:AccountProof,identity:Id):Promise<ProofOutcome>=>{
  const outcome=await driver.classify(expected,secondaryExpected,identity);
  matched=outcome==='match'?{identity,verification:{primary:expected,...(secondaryExpected?{secondary:secondaryExpected}:{}),outcome}}:undefined;
  return outcome;
 };
 // With saved proofs, only the latest match of this very handle authenticates.
 const authenticated=async(identity:Id,attempted:boolean):Promise<AccountOutcome>=>{
  const verification=request.expected?matched?.identity===identity&&matched.verification.primary===request.expected?matched.verification:undefined:null;
  if(verification===undefined)return fail('identity-mismatch');
  let proof:AccountProof|undefined;
  // The browser grants a proof only after a password submission or a matched
  // saved proof; asking in any other case would only be refused.
  if(options.bind&&request.action==='recover'&&driver.bind&&(verification||attempted)){
   const bound=await driver.bind(identity);
   if(!bound)return fail('account-unbound');
   proof=bound;
  }
  return measured({status:'authenticated',passwordAttempted:attempted,verification,...(proof?{proof}:{})});
 };
 let handedOff=false;
 const canHandoff=()=>!handedOff&&!!driver.verifyWithHuman&&request.action!=='check'&&(!!request.expected||passwordAttempted)&&
  !(request.action==='recover'&&request.humanPolicy==='after-password'&&progress.passwordSubmission===false);
 // `reason`: why the flow asks for a person (a failure status or a fixed page case).
 const handoff=async(reason:string):Promise<AccountOutcome>=>{
  if(!canHandoff()){flightTrace('sign-in','handoff','point',{source:request.source,outcome:'refused',cause:reason});return fail('account-unbound');}
  // One account read right before the person is asked (real-fl4 United): a session the provider
  // restored itself ends the flow with no notice. Another account still goes to the person, who
  // may switch; a binding conflict stays terminal.
  const restored=await restoredSession('before-handoff');
  if(restored!=='none'&&restored!=='other')return restored;
  flightTrace('sign-in','handoff','point',{source:request.source,outcome:'completed',cause:reason});
  await driver.evidence?.('handoff',reason);
  handedOff=true;stage='identity';
  // No automatic credential action is permitted after the human takes over.
  if(request.action==='recover'){request.credential.username='';request.credential.password='';}
  const after=await driver.verifyWithHuman!(request.expected,()=>{progress.human='incomplete';});
  if(request.expected){const proof=await classify(request.expected,after.identity);if(proof!=='match')return fail(proof);}
  // The protocol's human phase ended with the account signed in: `human` is 'completed' (the routed
  // result must not carry 'none' after a notice, nor 'incomplete' when authenticated). The trace's
  // human-completed counts a person only when a poll after the show saw the account not signed in
  // (real-fl4: a match on the first poll, 18 ms after the show, with nobody at the device).
  progress.human='completed';
  if(after.alreadySignedIn){progress.alreadySignedIn=true;flightTrace('sign-in','human-result','point',{source:request.source,outcome:'completed',cause:'already-signed-in-at-show'});}
  return authenticated(after.identity,passwordAttempted);
 };
 /** r35 (real-fl4 United): one account read in recovery. Only this profile's proven account ends the
  * flow ('match'); `other` is a readable different account, `none` no readable account. The read
  * is not the flow's last identity read (`lastRead`), so it never turns a handoff into a failure. */
 const restoredSession=async(at:string):Promise<AccountOutcome|'none'|'other'>=>{
  // After an unknown submission an authenticated result needs the person's completion (account-result.ts
  // validMetadata), so the person is still asked.
  if(request.action!=='recover'||!request.expected||progress.passwordSubmission==='unknown')return 'none';
  let seen:ObservedIdentity;
  // A failed read is no evidence either way: the person is still asked.
  try{seen=await driver.identity();}catch(error){if(signal.aborted)throw error;return 'none';}
  if(seen.state!=='authenticated')return 'none';
  const proof=await classify(request.expected,seen.identity);
  flightTrace('sign-in','session-restored','point',{source:request.source,outcome:proof==='match'?'completed':'refused',cause:`${at}.${proof}`});
  if(proof==='match'){stage='identity';return await authenticated(seen.identity,passwordAttempted);}
  return proof==='binding-conflict'?fail(proof):'other';
 };
 const finish=async(status:AccountFailure):Promise<AccountOutcome>=>{
  const eligible=['verification-required','credential-rejected','credential-field-unusable','site-error'].includes(status)||
   status==='flow-timeout'&&['login-entry','identifier','password','credentials','submitted'].includes(lastPageState)||
   routed&&progress.passwordSubmission==='unknown'&&['injection-failed','contract-unobserved'].includes(status);
  // Human-only, before any handoff: a rejected-credential or site-error page is its own plain
  // failure and the tab is never presented; a verification page still goes to the person.
  if(humanOnly&&!handedOff&&(status==='credential-rejected'||status==='site-error'))return fail(status);
  if(request.action==='recover'&&eligible&&canHandoff())return handoff(status);
  return fail(status);
 };
 // Which of this flow's own deadlines ended it.
 const timedOut=(site:string)=>{flightTrace('sign-in','flow-timeout','point',{source:request.source,cause:site});return finish('flow-timeout');};
 const started=Date.now(),deadline=started+timeout;
 // r35: the call's one sign-in notice deadline (sign-in-notice.ts), shared by Delta's gates and the
 // wait after a saved submission. The last identity read is kept: a failed request (`network`) is
 // its own failure, never a reason to hand the tab to the person.
 const noticeBy=signInNoticeDeadline(started);
 let lastRead:ObservedIdentity|undefined;
 const read=async(before?:number)=>lastRead=await driver.identity(before);
 const networkFailed=()=>lastRead?.state==='unavailable'&&lastRead.reason==='network';
 const stateFailure=(state:PageState):AccountFailure|undefined=>['verification-required','credential-rejected','credential-field-unusable','site-error'].includes(state)?state as AccountFailure:undefined;
 const observe=async()=>{if(signal.aborted)throw new AccountTabError('cancelled');lastPageState=await driver.page('inspect');return lastPageState;};
 try {
  // On the Delta recovery path the first read already counts toward the gate's window, and its
  // result (a direct read or a passive observation) arriving at or after the window's end is
  // ignored, as the gate ignores late results: the flow goes on as for an unavailable identity.
  const gateEnd=request.action==='recover'&&request.source==='delta'?started+deltaRecoverGateBounds.windowMs:undefined;
  let identity=await read(gateEnd);
  if(gateEnd!==undefined&&Date.now()>=gateEnd&&identity.state!=='unavailable'){
   flightTrace('sign-in','delta-first-read-late','point',{source:'delta',outcome:'refused',cause:`identity-${identity.state}`});
   identity={state:'unavailable'};
  }
  if(identity.state==='authenticated'){
   if(request.expected){
    const proof=await classify(request.expected,identity.identity);
    if(proof==='match')return await authenticated(identity.identity,false);
    if(proof==='binding-conflict')return fail(proof);
    // The everyday Chrome is shared: a different Alaska account signed in there is
    // refused, never signed out or replaced. No form action follows.
    if(request.source==='alaska'||humanOnly)return fail('identity-mismatch');
   }
   if(request.action==='check')return fail(request.expected?'identity-mismatch':'account-unbound');
  }
  if(request.action==='manual')return await handoff('manual');
  let state=await observe();
  // Principle 1 (r35; first set in orch78-r6-delta, a project rule): on Delta without a passive observer, a
  // verification page while the identity is unavailable (live: a 401) is sign-in-required, on the
  // first look as in the gate's wait: the person completes it in a human-only recovery, never a
  // saved password. The flow never enters codes.
  const humanVerification=(page:PageState)=>request.action==='check'&&request.source==='delta'&&!driver.observeIdentity&&identity.state==='unavailable'&&page==='verification-required';
  if(humanVerification(state))return fail('sign-in-required');
  if(stateFailure(state))return await finish(stateFailure(state)!);
  if(request.action==='check'){
   // Delta without a passive observer (the primitive build): an unreadable dashboard (a 401
   // included) on an unknown or signed-in page is not evidence of either state; Delta restores
   // its session slowly after load. Wait for evidence with the recovery gate's bounds (at most
   // three dashboard reads in 20 s, DOM-only inspection between, never a navigation or an
   // action). A signed-in page is not evidence; without any the check is contract-unobserved.
   // Only a readable signed-out identity is signed-out: a sign-in form or login entry seen in the
   // wait while the identity is still unavailable is login-required (r35). A restored identity is
   // classified as on the first read: a binding conflict stays terminal.
   if(request.source==='delta'&&!driver.observeIdentity&&identity.state==='unavailable'&&(state==='unknown'||state==='signed-in')){
    const gate=await deltaRecoverGate(driver,observe,started,signal,'delta-check-gate',Infinity,read);
    if(gate.kind==='failure')return fail(humanVerification(gate.status as PageState)?'sign-in-required':gate.status);
    if(gate.kind==='identity'){
     identity=gate.identity;
     if(identity.state==='authenticated'){
      if(!request.expected)return fail('account-unbound');
      const proof=await classify(request.expected,identity.identity);
      if(proof==='match')return await authenticated(identity.identity,false);
      return fail(proof==='binding-conflict'?proof:'identity-mismatch');
     }
    }else{
     // Principle 1 (r35): a login entry or sign-in form first seen in this wait (the gate's only
     // evidence pages), after an unreadable dashboard (live: a 401) with the identity still
     // unavailable, is login-required, as on the first inspection: the recovery tries the saved
     // login once, then hands off. The gate's point records which (cause page-<state>).
     // Verification pages stay sign-in-required (human-only), above.
     state=gate.state;
     return fail('login-required');
    }
   }
   const observationEnd=Math.min(deadline,started+20000);let sessionLoginOpened=false;
   while(request.source==='delta'&&identity.state!=='signed-out'&&(state==='unknown'||observingSession&&(state==='signed-in'||state==='login-entry'))&&driver.observeIdentity&&(observingSession||observationEnd-Date.now()>=1000)){
    await driver.wait();
    const restored=await driver.observeIdentity();
    if(restored.state==='authenticated'){
     if(!request.expected)return fail('account-unbound');
     if(await classify(request.expected,restored.identity)!=='match')return fail('identity-mismatch');
     return await authenticated(restored.identity,false);
    }
    if(restored.state==='signed-out')return fail('signed-out');
    state=await observe();if(stateFailure(state))return fail(stateFailure(state)!);
    // Opening a known in-page control only reveals the next state. It is not
    // sign-out evidence or permission to submit credentials during this check.
    if(observingSession&&state==='login-entry'&&!sessionLoginOpened){
     sessionLoginOpened=true;
     if(await driver.page('open-login')!=='submitted')return fail('contract-unobserved');
    }
   }
   if(request.source==='alaska'&&identity.state==='signed-out')return fail('signed-out');
   // Principle 1 (r35): a recognized login entry is login-required on every airline, whether the
   // identity read was readable or unavailable (Delta live: a 401; Alaska: unconfirmed after its
   // recheck): the recovery tries the saved login once, then hands off. Opening login acts on no
   // signed-in account: a session the provider restores is re-read and must match this profile.
   if(state==='login-entry')return fail('login-required');
   // Principle 1 (r35): a Delta sign-in form after an unavailable identity read (live: a 401) is
   // login-required, as in the gate's wait; it is not called signed-out without a readable identity.
   if((state==='identifier'||state==='password'||state==='credentials')&&request.source==='delta'&&!driver.observeIdentity&&identity.state==='unavailable')return fail('login-required');
   if(state==='identifier'||state==='password'||state==='credentials'||identity.state==='signed-out')return fail('signed-out');
   if(!observingSession&&request.source==='delta'&&identity.state==='unavailable'&&state==='unknown'&&await driver.recoveryEntryUnavailable?.())return fail('login-required');
   return fail('contract-unobserved');
  }
  // Delta recovery: an unreadable dashboard on an unknown or signed-in page is not evidence of
  // either account state; a slow session restore looks the same. Before any sign-out, login
  // navigation or credential entry, wait for evidence (deltaRecoverGate). A login entry or sign-in
  // form reached in the wait keeps the unknown-page login fallback closed.
  // A login entry the gate saw is the only evidence: opening login uses that control alone, so a
  // control gone by then ends the flow instead of navigating to the login page.
  let unknownOpenClosed=false,gateLoginEntry=false;
  if(request.action==='recover'&&request.source==='delta'&&identity.state==='unavailable'&&(state==='unknown'||state==='signed-in')){
   const gate=await deltaRecoverGate(driver,observe,started,signal,undefined,noticeBy,read);
   if(gate.kind==='failure'){
    // r35: the wait ran out without page evidence. A failed dashboard request is its own failure.
    // At the notice deadline, with the dashboard answering that no one is signed in (401), the
    // bound handoff is established: the person is asked now rather than after another wait.
    if(gate.status==='contract-unobserved'&&networkFailed())return fail('network-error');
    if(gate.status==='contract-unobserved'&&Date.now()>=noticeBy&&lastRead?.state==='unavailable'&&lastRead.reason==='unauthenticated'&&canHandoff())return await handoff('notice-deadline');
    return await finish(gate.status);
   }
   if(gate.kind==='identity'){
    identity=gate.identity;
    if(identity.state==='authenticated'&&request.expected){
     const proof=await classify(request.expected,identity.identity);
     if(proof==='match')return await authenticated(identity.identity,false);
     return fail(proof==='binding-conflict'?proof:'identity-mismatch');
    }
   }else{state=gate.state;unknownOpenClosed=true;gateLoginEntry=gate.state==='login-entry';}
  }
  // Human-only: after the identity read and the gate, before any sign-out, login navigation or
  // form action. Only a login entry or sign-in form is evidence the person must sign in.
  if(humanOnly)return ['login-entry','identifier','password','credentials'].includes(state)?await handoff('human-only'):fail('contract-unobserved');
  // The everyday Chrome is shared: a page that shows a signed-in account this flow could not read
  // (an unavailable identity, or a signed-out read the page disagrees with) is never signed out by
  // the tool, on every airline (r35 review); the tab goes to the person under the binding.
  if(identity.state!=='authenticated'&&state==='signed-in')return networkFailed()?fail('network-error'):canHandoff()?await handoff(`${request.source}-signed-in-unconfirmed`):fail('contract-unobserved');
  // The cookie jar is shared by all aliases. Only a readable signed-in account that is not this
  // profile's (a match returned above) is signed out before selecting this alias; no account
  // adoption from SSO.
  if(identity.state==='authenticated'){
   stage='sign-out';
   if(await driver.page('sign-out')!=='submitted')return fail('contract-unobserved');
   let cleared=false,loginOpened=false;
   while(Date.now()<deadline){
    await driver.wait();state=await observe();
    if(stateFailure(state))return await finish(stateFailure(state)!);
    const after=await read();
    if(after.state==='authenticated'&&request.expected&&secondaryExpected){
     const proof=await classify(request.expected,after.identity);
     if(proof==='binding-conflict')return fail(proof);
     if(proof==='match')return await authenticated(after.identity,false);
    }
    if(after.state==='signed-out' || after.state!=='authenticated' && (state==='identifier'||state==='password'||state==='credentials')){cleared=true;break;}
    // An unavailable dashboard is not evidence of sign-out. Open the observed
    // Sign in control once, then require either a signed-out response or form.
    if((state==='unknown'||state==='login-entry')&&!loginOpened){loginOpened=true;await driver.page('open-login');}
   }
   if(!cleared)return await timedOut('sign-out-not-cleared');
  }
  let identifierSubmitted=false,opened=false,openAttempted=false,accountSelectionAttempted=false,rememberedAttempted=false,identityReadAt=0;
  let firstUnknownAt:number|undefined;
  let passwordPageSince:number|undefined,switchedAt:number|undefined;
  // r35 (option (a) and the 30 s notice): a sign-in context is positively established once this
  // flow has seen a recognized sign-in page, opened the provider's login (its control or its login
  // address), or submitted. In it, under the binding, the tab goes to the person once when an
  // unrecognized page stays `signInNotice.unknownPageMs`, when the call's notice deadline is
  // reached, or instead of starting a saved attempt with less than `signInNotice.reserveMs` left.
  // A failed identity request ends the flow as its own failure instead. Outside a sign-in context
  // an unrecognized page keeps its classification. The context is current only: a signed-in site
  // page (the tab left login) ends it until a sign-in page is seen again; after the one saved
  // submission it stays, so the notice still reaches the person in time.
  let signInSeen=unknownOpenClosed||signInEvidence.includes(state),leftLogin=false,unknownSince:number|undefined;
  while(Date.now()<deadline){
   state=await observe();
   if(switchedAt!==undefined){
    // The press is never repeated: only the ordinary form with an empty number field goes on.
    const next=afterSwitch(state,Date.now()-switchedAt);
    if(next==='wait'){await driver.wait();continue;}
    const cause=next==='stop'?`page-${state}`:driver.numberFieldEmpty&&!await driver.numberFieldEmpty()?'number-not-empty':'form-ready';
    flightTrace('sign-in','after-account-switch','point',{source:request.source,outcome:cause==='form-ready'?'completed':'refused',cause,dur:Date.now()-switchedAt});
    if(cause!=='form-ready')return canHandoff()?await handoff(`account-switch-${cause}`):fail(stateFailure(state)??'contract-unobserved');
    switchedAt=undefined;
   }
   if(stateFailure(state))return await finish(stateFailure(state)!);
   if(passwordAttempted){
    stage='identity';const after=await read();
    if(after.state==='authenticated'){
     if(request.expected){const proof=await classify(request.expected,after.identity);if(proof!=='match')return fail(proof);}
     return await authenticated(after.identity,true);
    }
   }
   if(request.action==='recover'){
    if(signInEvidence.includes(state)){signInSeen=true;leftLogin=false;}else if(state==='signed-in')leftLogin=true;
    const context=!leftLogin&&(opened||identifierSubmitted||signInSeen)||passwordAttempted,now=Date.now();
    unknownSince=context&&state==='unknown'?unknownSince??now:undefined;
    const due=!context?undefined:now>=noticeBy?'notice-deadline':unknownSince!==undefined&&now-unknownSince>=signInNotice.unknownPageMs?'unknown-sign-in-page':
     !passwordAttempted&&savedAttemptPages.includes(state)&&noticeBy-now<signInNotice.reserveMs?'notice-reserve':undefined;
    if(due&&canHandoff())return networkFailed()?fail('network-error'):await handoff(due);
   }
   if(!passwordAttempted&&['identifier','password','credentials'].includes(state)&&driver.savedLoginHeld?.()){
    stage='password';return canHandoff()?await handoff('saved-login-held'):fail('credential-rejected');
   }
   if(passwordAttempted){
    // C2 (Delta): after the one automatic submission the background tab stayed on a password
    // form and the person began signing in there without any notice. The submission is never
    // repeated; once the form persists, present the tab and give the ordinary readiness notice
    // instead of waiting out the flow deadline. r35 (the 30 s notice rule): a page that stays on the
    // login entry, the identifier step or a submitted sign-in page is handed over the same way, not
    // at the 45 s flow deadline. Nothing is submitted again.
    if(postSubmissionLoginPages.includes(state)){
     passwordPageSince??=Date.now();
     // A failed identity request after the submission is its own failure, as at every handoff.
     if(request.action==='recover'&&Date.now()-passwordPageSince>=postSubmissionPasswordMs&&canHandoff())return networkFailed()?fail('network-error'):await handoff(state==='password'||state==='credentials'?'password-page-after-submission':'login-page-after-submission');
    }else passwordPageSince=undefined;
   } else if(state==='password'||state==='credentials'){
    // A displayed full account target can authorize one bound password attempt;
    // it never counts as an identifier submission or authenticated identity.
    if(request.source==='united'&&state==='password'&&!identifierSubmitted){
     if(!rememberedAttempted&&request.expected&&driver.rememberedAccount&&driver.rememberedPassword){
      rememberedAttempted=true;
      // r35: value-free record of the remembered-account outcome (bound-match, no-match, not-recognized).
      const remembered=await driver.rememberedAccount(request.expected);
      flightTrace('sign-in','remembered-account','point',{source:request.source,outcome:remembered==='bound-match'?'completed':'refused',cause:remembered});
      if(remembered==='bound-match'){
       stage='password';
       if(await driver.beforePassword()==='handoff')return canHandoff()?await handoff('no-front-turn'):fail('flow-timeout');
       progress.passwordSubmission='unknown';
       const submitted=await driver.rememberedPassword(request.expected,request.credential.password);
       if(submitted!=='submitted')return await finish(stateFailure(submitted)??'contract-unobserved');
       progress.passwordSubmission=true;progress.passwordAttempted=passwordAttempted=true;await driver.wait();continue;
      }
     }
     if(!accountSelectionAttempted){
      accountSelectionAttempted=true;stage='identifier';
      const selected=await driver.page('select-account');
      if(selected!=='submitted'){
       if(selected==='password'&&request.expected&&canHandoff())return await handoff('account-selection-password');
       return await finish(stateFailure(selected)??'contract-unobserved');
      }
      switchedAt=Date.now();
     }
     await driver.wait();continue;
    }
    // Alaska types a password only beside the identifier it submitted in this flow,
    // or in the same form as that identifier ('credentials'). Its proof is a server
    // id that no sign-in page shows, so a remembered account cannot be verified and
    // a password-only form is never answered automatically.
    if(request.source==='alaska'&&state==='password'&&!identifierSubmitted){
     stage='identifier';
     if(request.expected&&canHandoff())return await handoff('alaska-password-only');
     return fail('contract-unobserved');
    }
    // Delta, the same rule (r35 review): the password goes only into the combined form that
    // receives the saved identifier ('credentials'), or into a password step that follows the
    // identifier this flow submitted. A password-only form shows an account nothing here proves.
    if(request.source==='delta'&&state==='password'&&!identifierSubmitted){
     stage='identifier';
     if(request.expected&&canHandoff())return await handoff('delta-password-only');
     return fail('contract-unobserved');
    }
    stage='password';
    // r37: a driver that shows the tab for the submission and gets no front turn in time asks for
    // the person instead; nothing was entered, so no attempt is counted.
    if(await driver.beforePassword()==='handoff')return canHandoff()?await handoff('no-front-turn'):fail('flow-timeout');
    // A thrown submission RPC exits this flow, so an ambiguous reply is never
    // retried. A completed click is only a form-action attempt, not proof
    // of network transmission or provider password acceptance.
    progress.passwordSubmission='unknown';
    const submitted=await driver.page('password',request.credential);
    if(submitted!=='submitted')return await finish(stateFailure(submitted)??'contract-unobserved');
    progress.passwordSubmission=true;progress.passwordAttempted=passwordAttempted=true;
   } else if(state==='identifier'&&!identifierSubmitted){
    stage='identifier';identifierSubmitted=true;
    const submitted=await driver.page('identifier',{username:request.credential.username,password:''});
    if(submitted!=='submitted')return await finish(stateFailure(submitted)??'contract-unobserved');
   } else if(state==='unknown'&&!unknownOpenClosed&&!openAttempted&&!accountSelectionAttempted&&Date.now()-(firstUnknownAt??=Date.now())<firstLookSettleMs){
    // real-fl4 United: the first look came 14 ms after binding, before the page had rendered, and
    // the login navigation reloaded it. An unrecognized first page gets a short settle window
    // before login is opened; the notice deadline is unchanged.
   } else if((state==='login-entry'||state==='unknown'&&!unknownOpenClosed)&&!openAttempted&&!accountSelectionAttempted){
    // Opened once; only an open the driver reports as performed is a sign-in context.
    openAttempted=true;const openedState=await driver.page('open-login',undefined,gateLoginEntry?{controlOnly:true}:undefined);
    opened=openedState==='submitted';
    if(state==='login-entry'&&!opened)return fail('contract-unobserved');
   } else if(request.expected&&!passwordAttempted&&progress.passwordSubmission!=='unknown'&&(opened||identifierSubmitted||signInSeen)&&(state==='unknown'||state==='signed-in')&&Date.now()-identityReadAt>=restoreReadMs){
    // Live C1 (Alaska) and real-fl4 (United): after login was opened the provider's own session
    // returned the tab to the site signed in, without any form, and the flow saw only an
    // unrecognized page until it handed off. On every airline, re-read the site's identity (at
    // most every `restoreReadMs`) and accept only this profile's proven account; a readable other
    // account ends the flow, never signed out here.
    identityReadAt=Date.now();
    const restored=await read();
    if(restored.state==='authenticated'){
     stage='identity';const proof=await classify(request.expected,restored.identity);
     flightTrace('sign-in','session-restored','point',{source:request.source,outcome:proof==='match'?'completed':'refused',cause:`loop.${proof}`});
     if(proof==='match')return await authenticated(restored.identity,false);
     return fail(proof==='binding-conflict'?proof:'identity-mismatch');
    }
   }
   await driver.wait();
  }
  return await timedOut('login-deadline');
 }catch(error){
  const status=accountFailure(error);
  // Only an explicit routed request may continue an uncertain submission in
  // its existing bound tab. A closed tab cannot be reopened by this driver.
  if(routed&&progress.passwordSubmission==='unknown'&&!signal.aborted){
   try{return await finish(status);}catch(humanError){return fail(progress.human==='none'?status:accountFailure(humanError));}
  }
  return fail(status);
 }
}
export async function diagnoseAccount(driver:AccountDriver,signal:AbortSignal,timeout=10000):Promise<AccountDiagnostic> {
 const state=await diagnoseAccountState(driver,signal,timeout);
 let observation:AccountObservation|null=null;try{observation=await driver.diagnostic?.()??null;}catch{}
 return {...state,observation};
}
async function diagnoseAccountState(driver:AccountDriver,signal:AbortSignal,timeout:number):Promise<Omit<AccountDiagnostic,'observation'>> {
 let lastPageState:LastPageState='unobserved',readyOutcome:'ready'|'failed'='failed';
 try {
  // Read only the fixed identity reducer. Its private value is never returned.
  const identity=await driver.identity();
  if(identity.state==='authenticated')return {lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null};
  const deadline=Date.now()+timeout;let opened=false,menuTried=false;
  while(Date.now()<deadline){
   if(signal.aborted)throw new AccountTabError('cancelled');
   if(driver.observeIdentity&&(await driver.observeIdentity()).state==='authenticated')return {lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null};
   lastPageState=await driver.page('inspect');readyOutcome='ready';
   if(lastPageState!=='unknown')return {lastPageState,readyOutcome,formShape:driver.formShape?.()??null,failureCause:['verification-required','credential-rejected','site-error'].includes(lastPageState)?lastPageState as AccountFailure:null};
   if(!menuTried&&driver.openAccountMenu){menuTried=true;if(await driver.openAccountMenu()==='authenticated')return {lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null};}
   if(!opened){opened=true;await driver.page('open-login');}
   await driver.wait();
  }
  return {lastPageState,readyOutcome,formShape:driver.formShape?.()??null,failureCause:'contract-unobserved'};
 }catch(error){return {lastPageState,readyOutcome,formShape:driver.formShape?.()??null,failureCause:error instanceof AccountTabError?error.reason:'injection-failed'};}
}
// Where each account's identity is read and compared, over one owned tab.
function identityDriver(owned:AccountTab):Pick<AccountDriver,'classify'|'bind'> {
 return {classify:(primary,secondary,identity)=>owned.classify(identity,primary,secondary),bind:identity=>owned.bind(identity)};
}
export interface PerformAccountOptions extends AccountOptions {observeDeltaSession?:boolean;observe?:AccountObserver}
export async function performAccount(request:AccountRequest,port:FlightPort,signal:AbortSignal,onVerificationReady?:()=>void,options:PerformAccountOptions={}):Promise<AccountOutcome|AccountCheck|AccountDiagnostic> {
 const manualObserver=request.source==='united'&&request.action==='manual'?options.observe:undefined;
 if(manualObserver)port=observeManualPort(port,manualObserver);
 let tab:AccountTab|undefined;
 let result:AccountOutcome|AccountDiagnostic;
 const routed=request.action==='recover'&&request.humanPolicy!==undefined,progress=recoveryProgress();
 const flowOptions:AccountOptions=options.bind?{bind:true}:{};
 let cleanup:AccountRecoveryMetadata['cleanup']='unknown';
 let creationStarted=false,createdId:Id|undefined,removalConfirmed=false;
 // close() also tolerates a tab already gone. Routed replay needs stronger
 // evidence: no creation dispatched, or its removal acknowledged by the port.
 const ownedPort:FlightPort=routed?{...port,request:(async(kind,params,timeoutMs)=>{
  if(kind==='tab.open')creationStarted=true;
  const value=await port.request(kind,params,timeoutMs);
  if(kind==='tab.open')createdId=(value as {tab:Id}).tab;
  if(kind==='tab.close'&&(params as {tab:Id}).tab===createdId)removalConfirmed=true;
  return value;
 }) as FlightPort['request']}:port;
 let lastFormShape:FormShape|null=null;
 const failed=(status:AccountFailure):AccountOutcome|AccountDiagnostic=>request.action==='diagnose'?
  {lastPageState:'unobserved',readyOutcome:'failed',failureCause:status,formShape:null,observation:null}:
  {status,stage:'browser',passwordAttempted:routed?progress.passwordAttempted:false,lastPageState:'unobserved',...(routed?recoveryMetadata(progress):{})};
 try {
  const summary=request.action==='diagnose'&&request.source==='united';
  // Alaska has no page initializer: its identity is a same-origin server read.
  tab=await AccountTab.open(ownedPort,request.source,signal,summary||request.source==='alaska'?undefined:'airline-identity',summary?'united-summary':'default');
  if(summary){result=await diagnoseUnitedSummary(tab,signal);}
  else if(request.source==='alaska'){
   const driver=alaskaDriver(tab,request,signal,onVerificationReady,shape=>{lastFormShape=shape;},options.observe);
   result=request.action==='diagnose'?await diagnoseAccount(driver,signal):await runAccountFlowTracked(request,driver,signal,45000,false,progress,flowOptions);
  }
  else if(options.observeDeltaSession&&request.source==='delta'&&request.action==='check'){
   result=await checkDeltaSession(tab,request.profile,request.expected,signal,true);
  }else {
  const owned=tab;let initialIdentityRead=true;
  // Each direct identity request (a Delta dashboard request), for the recovery gate's bounds.
  const identityRequests:number[]=[],sent=()=>{identityRequests.push(Date.now());};
  // Delta and United only: Alaska took its own driver above.
  const wireSource=request.source as 'delta'|'united';
  let rememberedDocument:Id|undefined;
  const driver:AccountDriver={
   ...identityDriver(owned),
   observeIdentity:request.source==='delta'?()=>airlineIdentity(owned,'delta','observe'):undefined,
   recoveryEntryUnavailable:request.source==='delta'?()=>owned.run('delta-login-entry-unavailable'):undefined,
   identityRequests:()=>identityRequests,
   identity:async before=>{
    if(!initialIdentityRead)return readAccountIdentity(owned,wireSource,undefined,sent);
    initialIdentityRead=false;
    const identity=await initialAccountIdentity(owned,wireSource,signal,sent,before);
    return request.source==='delta'?restoreDeltaAccountEntry(owned,identity,request.action):identity;
   },
   page:async(action,credential)=>{
    // Refresh only at inspection. Subsequent form actions/hooks must stay on
    // exactly that inspected document, including through navigation races.
    if(action==='inspect'){
     await owned.ready(10000);
     const inspection=await owned.run('account-page',wireSource,'inspect-shape') as PageInspection;
     lastFormShape=inspection.formShape;return inspection.state;
    }
    if(request.source==='united'&&action==='sign-out')return signOutUnited(owned,signal);
    if(request.source==='united'&&action==='open-login'){await owned.openLogin();return 'submitted';}
    if(request.source==='delta'&&request.action==='recover'&&action==='open-login'&&
       await owned.run('account-page','delta','inspect')==='login-entry'){
     await owned.openLogin();return 'submitted';
    }
    // From here a submission may be dispatched: a later tab loss is not a close.
    if(action==='identifier'||action==='password')owned.markSubmitted();
    // A credential travels only with the fill actions; the wire checks the pair.
    const args=(credential?[wireSource,action,credential]:[wireSource,action]) as PortPageArgs<'account-page'>;
    return owned.run('account-page',...args) as Promise<PageState>;
   },
   rememberedAccount:async proof=>{
    rememberedDocument=undefined;
    const document=owned.currentDocument();
    // The browser compares the page's remembered account with the saved proof
    // and returns only the comparison.
    const comparison=await owned.run('account-page',wireSource,'remembered-proof',null,{salt:proof.salt,identityDigest:proof.identityDigest});
    if(comparison===null)return 'not-recognized';
    if(comparison!=='match')return 'no-match';
    if(!document||owned.currentDocument()!==document)throw new AccountTabError('injection-failed');
    rememberedDocument=document;return 'bound-match';
   },
   rememberedPassword:async(proof,password)=>{
    const permit=rememberedDocument;rememberedDocument=undefined;
    await owned.ready(10000);
    if(!permit||owned.currentDocument()!==permit)throw new AccountTabError('injection-failed');
    owned.markSubmitted();
    return owned.run('account-page',wireSource,'remembered-password',null,{salt:proof.salt,identityDigest:proof.identityDigest,password}) as Promise<PageState>;
   },
   formShape:()=>lastFormShape,
   diagnostic:async()=>{
    const origin=await owned.diagnosticOrigin();let identity:AccountObservation['identity']=null;
    if(origin==='allowed')try{identity=await owned.run('airline-identity',wireSource,'diagnose') as IdentityDiagnostic;}catch{}
    return {origin,identity,menu:null,sessionRequest:null,sessionRequestFailure:'none'};
   },
   beforePassword:async()=>{await owned.run('airline-identity',wireSource,'install');},
   verifyWithHuman:onVerificationReady?async(expected,onReady)=>{
    await observeAccountStep(options.observe,'presentation',()=>owned.showForVerification());onReady?.();onVerificationReady();
    // Which read answered each poll, summarized once the wait ends.
    const answered:Record<string,number>={};
    try{
     return await observeAccountStep(options.observe,'human-wait',()=>waitForHumanVerification({
      ready:()=>owned.humanPageReady(),
      inspect:async()=>owned.run('account-page',wireSource,'inspect') as Promise<PageState>,
      identity:async()=>{
       await owned.run('airline-identity',wireSource,'install');
       return readAccountIdentity(owned,wireSource,by=>{answered[by]=(answered[by]??0)+1;});
      },
      classify:driver.classify,
      wait:()=>pause(1000,signal),
      source:wireSource,
     },signal,humanLoginWindowMs,expected??undefined));
    }finally{flightTrace('sign-in','human-wait-identity-reads','point',{source:wireSource,counts:answered});}
   }:undefined,
   wait:async()=>{await pause(400,signal);await owned.ready(10000);},
  };
  result=request.action==='diagnose'?await diagnoseAccount(driver,signal):await runAccountFlowTracked(request,driver,signal,45000,false,progress,flowOptions);
  }
 }catch(error){result=failed(accountFailure(error));}
 finally {
  try{await tab?.close();}catch{observeAccount(manualObserver,'manual-workflow-close','end','refused','close-before-end');result=failed('browser-required');}
  if(routed&&(!creationStarted||removalConfirmed))cleanup='confirmed';
  if(routed&&tab&&cleanup==='unknown')result=failed('browser-required');
 }
 if(request.action==='diagnose')return result;
 if(!('status' in result))throw new AccountTabError('contract-unobserved');
 if(result.status!=='authenticated'&&lastFormShape)result={...result,formShape:lastFormShape};
 if(request.action==='check'||request.action==='manual')return result.status==='authenticated'?{status:'authenticated',verified:true}:{status:result.status,stage:result.stage,lastPageState:result.lastPageState,...(result.formShape?{formShape:result.formShape}:{})};
 request.credential.username='';request.credential.password='';
 return routed?{...result,...recoveryMetadata(progress,cleanup)}:result;
}

// One human login or verification step (errors.ts, the one setting): counted from the moment the
// owned tab is shown to the person; polling and page changes never extend it.
export {humanLoginWindowMs,signInHandoffCapMs} from '../errors.js';
// Unchanged polls in a human wait between two progress points (about a minute and a half live).
export const humanWaitProgressPolls=60;
// `source` names the trace records only. The wait ends with one summary of what each
// poll saw, as counts: never which page or account, only its closed state.
export async function waitForHumanVerification(driver:{ready():Promise<boolean>;inspect():Promise<PageState>;identity:AccountDriver['identity'];classify:AccountDriver['classify'];wait():Promise<void>;source?:AccountSource},signal:AbortSignal,timeout=humanLoginWindowMs,expected?:AccountProof,secondaryExpected?:AccountProof):Promise<{state:'authenticated';identity:Id;alreadySignedIn:boolean}> {
 const started=performance.now(),deadline=Date.now()+timeout;let mismatch=false,ended:string|undefined;
 // Whether any poll saw the account not signed in: a sign-in or verification page, an unreadable
 // or signed-out identity, or another account. Without one, nobody had to act (`alreadySignedIn`).
 let notSignedIn=false;
 const polls:Record<string,number>={polls:0,'not-ready':0},pages:Record<string,number>={};
 const count=(into:Record<string,number>,key:string)=>{into[key]=(into[key]??0)+1;};
 // Main's ruling (orch78-r6-delta, live delta-handoff-r6d): a poll that sees what the previous
 // poll saw is not traced; its records are dropped and counted (`quiet`, `quiet-records`), with
 // one progress point every `humanWaitProgressPolls` of them. The first poll, any poll whose
 // page, identity or proof differs, and any poll that ends the wait or fails are traced in full.
 let lastSeen:string|undefined,quiet=0;
 // One poll; `seen` names what it observed (closed states only).
 const poll=async(seen:string[]):Promise<{state:'authenticated';identity:Id}|undefined>=>{
  try{
   if(await driver.ready()){
    const state=await driver.inspect();count(pages,state);seen.push(`page-${state}`);
    if(state==='verification-required'||state==='credential-rejected'||state==='site-error')notSignedIn=true;
    if(state!=='verification-required'){
     // A human can correct form errors or switch away from a different account.
     // The refusal of the saved password can stay on the page while the person signs in, so the
     // account is read on that page too.
     if(state!=='site-error'){
      const identity=await driver.identity();count(polls,`identity-${identity.state}`);seen.push(`identity-${identity.state}`);if(identity.state!=='authenticated')notSignedIn=true;
      if(identity.state==='authenticated'){
       if(!expected){ended='authenticated';return identity;}
       // Compared on every poll: the person may switch away from a wrong account.
       const proof=await driver.classify(expected,secondaryExpected,identity.identity);count(polls,`proof-${proof}`);seen.push(`proof-${proof}`);
       if(proof==='match'){ended='match';return identity;}
       if(proof==='binding-conflict')throw new AccountProofConflictError();
       mismatch=true;notSignedIn=true;
      }
     }
    }
   }else{count(polls,'not-ready');seen.push('not-ready');}
  }catch(error){
   // The human may navigate between inspection and read. Only read-only
   // transient document errors retry; cancellation and transport still stop.
   if(!(error instanceof AccountTabError)||!['injection-failed','ready-timeout'].includes(error.reason))throw error;
   count(polls,`retry-${error.reason}`);seen.push(`retry-${error.reason}`);
  }
  return undefined;
 };
 try{
  // Each held unit is the wait before a poll and the poll itself (live r6f: the Delta wait's own
  // page-readiness reads were traced on every quiet poll), so a quiet poll writes nothing and a
  // poll traced in full brings its preceding wait with it.
  let first=true;
  while(first||Date.now()<deadline){
   const seen:string[]=[];
   const held=await holdFlightTrace(async()=>{
    if(!first)await driver.wait();
    if(Date.now()>=deadline)return 'deadline' as const;
    if(signal.aborted)throw new AccountTabError('cancelled');
    count(polls,'polls');
    return poll(seen);
   });
   first=false;
   const now=seen.join('.');
   if('error' in held.settled||held.settled.value||now!==lastSeen)held.release();
   else{
    quiet++;polls.quiet=quiet;polls['quiet-records']=(polls['quiet-records']??0)+held.records;
    if(quiet%humanWaitProgressPolls===0)flightTrace('sign-in','human-wait-progress','point',{...(driver.source?{source:driver.source}:{}),cause:closedLabel(now),dur:elapsed(started),counts:{...polls}});
   }
   lastSeen=now;
   if('error' in held.settled)throw held.settled.error;
   if(held.settled.value==='deadline')break;
   if(held.settled.value)return {...held.settled.value,alreadySignedIn:!notSignedIn};
  }
  ended=mismatch?'window-identity-mismatch':'window-flow-timeout';
  throw new AccountTabError(mismatch?'identity-mismatch':'flow-timeout');
 }catch(error){ended??=errorSlug(error);throw error;}
 finally{
  const outcome=ended==='match'||ended==='authenticated'?'completed':ended==='cancelled'?'cancelled':ended?.startsWith('window-')?'timeout':'failed';
  flightTrace('sign-in','human-wait-summary','point',{...(driver.source?{source:driver.source}:{}),outcome,cause:ended??'unclassified',dur:elapsed(started),counts:polls});
  flightTrace('sign-in','human-wait-pages','point',{...(driver.source?{source:driver.source}:{}),counts:pages});
 }
}

// Alaska's driver: the same flow rules as Delta and United, with its own page
// adapter and identity read. The login page is reached by navigating to it; the
// human step uses the same 10-minute window.
export function alaskaDriver(owned:AccountTab,request:Exclude<AccountRequest,{action:'diagnose'}>|Extract<AccountRequest,{action:'diagnose'}>,signal:AbortSignal,onVerificationReady:(()=>void)|undefined,onShape:(shape:FormShape|null)=>void,observer?:AccountObserver):AccountDriver {
 const checking=request.action==='check';
 let observationEnd:number|undefined;
 const live=()=>{
  if(!checking)return;
  if(signal.aborted)throw new AccountTabError('cancelled');
  if(observationEnd!==undefined&&Date.now()>=observationEnd){
   flightTrace('sign-in','flow-timeout','point',{source:'alaska',cause:'alaska-check-window'});
   throw new AccountTabError('flow-timeout');
  }
 };
 const identity=async():Promise<ObservedIdentity>=>{
  if(!checking)return owned.run('alaska-identity') as Promise<ObservedIdentity>;
  // One fixed window starts before the first sealed read, including readiness.
  observationEnd??=Date.now()+10000;live();
  let found=await owned.run('alaska-identity') as ObservedIdentity;live();
  if(found.state==='unavailable'&&observationEnd-Date.now()>=6400){
   await pause(400,signal);live();
   await owned.ready(Math.min(2000,observationEnd-Date.now()),undefined,'alaska-identity');live();
   // Preserve the existing full 6 s operation allowance; never dispatch late.
   if(observationEnd-Date.now()>=6000){found=await owned.run('alaska-identity') as ObservedIdentity;live();}
  }
  return found;
 };
 const proofs=identityDriver(owned);
 return {
  ...proofs,
  identity,
  classify:async(primary,secondary,identity)=>{live();const outcome=await proofs.classify(primary,secondary,identity);live();return outcome;},
  page:async(action,credential)=>{
   if(action==='inspect'){
    live();
    await owned.ready(checking?Math.min(2000,observationEnd!-Date.now()):10000,undefined,checking?'alaska-identity':undefined);live();
    const inspection=await owned.run('alaska-account-page','inspect-shape') as PageInspection;live();
    onShape(inspection.formShape);return inspection.state;
   }
   if(action==='open-login'){await owned.openLogin();return 'submitted';}
   if(action==='identifier'||action==='password')owned.markSubmitted();
   return owned.run('alaska-account-page',...[action,credential??null] as PortPageArgs<'alaska-account-page'>) as Promise<PageState>;
  },
  diagnostic:async()=>({origin:await owned.diagnosticOrigin(),identity:null,menu:null,sessionRequest:null,sessionRequestFailure:'none'}),
  beforePassword:async()=>{},
  verifyWithHuman:onVerificationReady?async(expected,onReady)=>{
   await observeAccountStep(observer,'presentation',()=>owned.showForVerification());onReady?.();onVerificationReady();
   return observeAccountStep(observer,'human-wait',()=>waitForHumanVerification({
    ready:()=>owned.humanPageReady(),
    inspect:async()=>owned.run('alaska-account-page','inspect') as Promise<PageState>,
    identity,
    classify:proofs.classify,
    wait:()=>pause(1000,signal),
    source:'alaska',
   },signal,humanLoginWindowMs,expected??undefined,request.action==='recover'?request.secondaryExpected:undefined));
  }:undefined,
  wait:async()=>{await pause(400,signal);await owned.ready(10000);},
 };
}

// The website's own identity response, as an identity handle.
export const airlineIdentity=(owned:Pick<AccountTab,'run'>,source:'delta'|'united',action:'read'|'observe')=>owned.run('airline-identity',source,action) as Promise<ObservedIdentity>;
// Which branch decided the first identity of a flow, and what it found.
const decided=(source:'delta'|'united',branch:string,identity:ObservedIdentity,polls?:number):ObservedIdentity=>{
 flightTrace('sign-in','initial-identity','point',{source,outcome:'completed',cause:`${branch}.${identity.state}`,...(polls===undefined?{}:{counts:{polls}})});
 return identity;
};
/** `sent`: called as each direct identity request starts (`read`; `observe` only reads the page's own
 * responses). `before`: no direct request starts at or after it, and the observation window ends there. */
export async function initialAccountIdentity(owned:AccountTab,source:'delta'|'united',signal:AbortSignal,sent?:()=>void,before?:number):Promise<ObservedIdentity> {
    const open=()=>before===undefined||Date.now()<before;
    const read=async():Promise<ObservedIdentity>=>{if(!open())return {state:'unavailable'};sent?.();return airlineIdentity(owned,source,'read');};
    if(source==='united'){
     const summary=await observeUnitedSummary(owned,signal);
     if(summary.failureCause&&['cancelled','network-error','ready-timeout','injection-failed','permission-required','browser-required'].includes(summary.failureCause)){
      flightTrace('sign-in','initial-identity','point',{source,outcome:'failed',error:summary.failureCause,cause:'united-summary'});
      throw new AccountTabError(summary.failureCause as ConstructorParameters<typeof AccountTabError>[0]);
     }
     if(summary.identity)return decided(source,'united-summary',{state:'authenticated',identity:summary.identity});
     if(['identifier','password','credentials'].includes(summary.lastPageState))return decided(source,`united-summary-page-${summary.lastPageState}`,{state:'signed-out'});
     if(['verification-required','credential-rejected','site-error'].includes(summary.lastPageState))return decided(source,`united-summary-page-${summary.lastPageState}`,{state:'unavailable'});
     return decided(source,'united-observe',await airlineIdentity(owned,'united','observe'));
    }
    // Both providers retain ownership of SDK requests and auth headers.
    await owned.run('airline-identity',source,'install');
    const first=await read();
    if(first.state==='authenticated')return decided(source,'first-read',first);
    // The normal page restores its session asynchronously. Wait for its own
    // response, rather than repeatedly sending a cold dashboard request.
    const deadline=Math.min(Date.now()+10000,before??Infinity);let polls=0;
    while(Date.now()<deadline){
     await pause(Math.min(400,deadline-Date.now()),signal);
     // Do not close a healthy tab by giving readiness an expiring poll budget.
     // The final identity read below still consumes any late response evidence.
     const remaining=deadline-Date.now();if(remaining<1000)break;
     await owned.ready(Math.min(2000,remaining));
     await owned.run('airline-identity',source,'install');
     const restored=await airlineIdentity(owned,source,'observe');polls++;
     if(restored.state==='authenticated')return decided(source,'restored-observe',restored,polls);
    }
    if(!open())return decided(source,'flow-deadline',{state:'unavailable'},polls);
    return decided(source,'final-read',await read(),polls);
}

// `answered` receives which read decided the identity; without it, each read is one trace point.
export async function readAccountIdentity(owned:AccountTab,source:'delta'|'united',answered?:(by:string)=>void,sent?:()=>void):Promise<ObservedIdentity> {
 const by=(read:string,identity:ObservedIdentity)=>{
  if(answered)answered(read);else flightTrace('sign-in','identity-read','point',{source,outcome:'completed',cause:`${read}.${identity.state}`});
  return identity;
 };
 if(source==='delta'){sent?.();return by('delta-read',await airlineIdentity(owned,source,'read'));}
 const summary=await owned.run('united-account-summary') as ObservedIdentity;if(summary.state==='authenticated')return by('united-summary',summary);
 const page=await owned.run('account-page','united','inspect');
 if(page==='identifier'||page==='password'||page==='credentials')return by('united-page-signed-out',{state:'signed-out'});
 if(['verification-required','credential-rejected','site-error'].includes(page as string))return by('united-page-unavailable',{state:'unavailable'});
 return by('united-observe',await airlineIdentity(owned,'united','observe'));
}
async function signOutUnited(owned:AccountTab,signal:AbortSignal):Promise<PageState> {
 const direct=await owned.run('account-page','united','sign-out') as PageState;
 if(direct!=='unknown')return direct;
 const menu=await owned.run('united-account-menu');
 if(menu!=='menu-opened'&&menu!=='already-open')return 'unknown';
 const deadline=Date.now()+3000;
 while(deadline-Date.now()>=1000){
  await pause(150,signal);const remaining=deadline-Date.now();if(remaining<1000)break;await owned.ready(Math.min(1000,remaining));
  const result=await owned.run('account-page','united','sign-out') as PageState;
  if(result!=='unknown')return result;
 }
 return 'unknown';
}

export async function restoreDeltaAccountEntry(owned:AccountTab,identity:ObservedIdentity,action:AccountRequest['action']):Promise<ObservedIdentity> {
 // Unavailable identity is not sign-out evidence. A check must not visit the
 // login route, which can perform guest-state cleanup. Only a manual sign-in may do
 // so here; recovery waits for evidence in the flow first (deltaRecoverGate).
 if(action!=='manual')return identity;
 if(identity.state!=='unavailable'||!await owned.run('delta-login-entry-unavailable'))return identity;
 await owned.openLogin();
 return readAccountIdentity(owned,'delta');
}

// Session checks share the same proof observation before and after a search.
// Timed observation never turns an empty login shell into credential permission.
export async function checkDeltaSession(owned:AccountTab,profile:string,expected:AccountProof|null,signal:AbortSignal,observeTiming=false):Promise<AccountOutcome> {
 owned.observeSearchTiming(observeTiming);let loginOpened=false;
 try{return await runAccountFlow({action:'check',source:'delta',profile,expected},{
  ...identityDriver(owned),
  observeIdentity:()=>airlineIdentity(owned,'delta','observe'),
  recoveryEntryUnavailable:()=>owned.run('delta-login-entry-unavailable'),
  identity:()=>initialAccountIdentity(owned,'delta',signal),
  page:async action=>{
   if(action==='inspect'){await owned.ready();return owned.run('account-page','delta','inspect') as Promise<PageState>;}
   if(action==='open-login'&&observeTiming&&!loginOpened){
    loginOpened=true;
    // Use the previously inspected document, never the standalone login URL.
    return owned.run('account-page','delta','open-login') as Promise<PageState>;
   }
   throw new AccountTabError('contract-unobserved');
  },
  beforePassword:async()=>{throw new AccountTabError('contract-unobserved');},wait:()=>pause(400,signal),
 },signal,undefined,observeTiming);}finally{owned.observeSearchTiming(false);}
}
