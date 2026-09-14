import {AccountTab,AccountTabError,pause,type TabsApi} from './account-tabs.js';
import {accountPage,airlineIdentity,unitedAccountMenu,deltaLoginEntryUnavailable,type PageAction,type PageState,type PageInspection} from './account-page.js';
import {diagnoseUnitedSummary,observeUnitedSummary,unitedAccountSummaryIdentity} from './united-account-summary.js';
import {matchesAccount,type AccountProof,type AccountDiagnostic,type AccountObservation,type FormShape,type LastPageState,type AccountFailure,type AccountStage,type AccountRequest,type AccountResult,type AccountCheck,type LoginCredential} from './account-protocol.js';
export interface AccountDriver {
 observeIdentity?():Promise<{state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'}>;
 recoveryEntryUnavailable?():Promise<boolean>;
 identity():Promise<{state:'authenticated';identity:string}|{state:'signed-out'|'unavailable'}>;
 page(action:PageAction,credential?:LoginCredential):Promise<PageState>;
 formShape?():FormShape|null;
 diagnostic?():Promise<AccountObservation>;
 openAccountMenu?():Promise<'authenticated'|'unavailable'>;
 beforePassword():Promise<void>;
 rememberedAccount?(proof:AccountProof):Promise<'bound-match'|'no-match'|'not-recognized'>;
 rememberedPassword?(proof:AccountProof,password:string):Promise<PageState>;
 verifyWithHuman?(expected?:AccountProof|null):Promise<{state:'authenticated';identity:string}>;
 wait():Promise<void>;
}
export async function runAccountFlow(request:Exclude<AccountRequest,{action:'diagnose'}>,driver:AccountDriver,signal:AbortSignal,timeout=45000,observeDeltaSession=false):Promise<AccountResult> {
 const observingSession=observeDeltaSession&&request.source==='delta'&&request.action==='check';
 let stage:AccountStage='session',passwordAttempted=false,lastPageState:LastPageState='unobserved';
 const fail=(status:AccountFailure):AccountResult=>({status,stage,passwordAttempted,lastPageState});
 let handedOff=false;
 const handoff=async():Promise<AccountResult>=>{
  if(handedOff||!driver.verifyWithHuman||request.action==='check'||(!request.expected&&!passwordAttempted))return fail('account-unbound');
  handedOff=true;stage='identity';
  // No automatic credential action is permitted after the human takes over.
  if(request.action==='recover'){request.credential.username='';request.credential.password='';}
  const after=await driver.verifyWithHuman(request.expected);
  if(request.expected&&!await matchesAccount(request.expected,after.identity))return fail('identity-mismatch');
  return {status:'authenticated',identity:after.identity,passwordAttempted};
 };
 const finish=async(status:AccountFailure):Promise<AccountResult>=>{
  const eligible=['verification-required','credential-rejected','credential-field-unusable','site-error'].includes(status)||
   status==='flow-timeout'&&['login-entry','identifier','password','credentials','submitted'].includes(lastPageState);
  if(request.action==='recover'&&eligible&&driver.verifyWithHuman&&(request.expected||passwordAttempted))return handoff();
  return fail(status);
 };
 const started=Date.now(),deadline=started+timeout;
 const stateFailure=(state:PageState):AccountFailure|undefined=>['verification-required','credential-rejected','credential-field-unusable','site-error'].includes(state)?state as AccountFailure:undefined;
 const observe=async()=>{if(signal.aborted)throw new AccountTabError('cancelled');lastPageState=await driver.page('inspect');return lastPageState;};
 try {
  const identity=await driver.identity();
  if(identity.state==='authenticated'){
   if(request.expected && await matchesAccount(request.expected,identity.identity))return {status:'authenticated',identity:identity.identity,passwordAttempted:false};
   if(request.action==='check')return fail(request.expected?'identity-mismatch':'account-unbound');
  }
  if(request.action==='manual')return await handoff();
  let state=await observe();
  if(stateFailure(state))return await finish(stateFailure(state)!);
  if(request.action==='check'){
   const observationEnd=Math.min(deadline,started+20000);let sessionLoginOpened=false;
   while(request.source==='delta'&&identity.state!=='signed-out'&&(state==='unknown'||observingSession&&(state==='signed-in'||state==='login-entry'))&&driver.observeIdentity&&(observingSession||observationEnd-Date.now()>=1000)){
    await driver.wait();
    const restored=await driver.observeIdentity();
    if(restored.state==='authenticated'){
     if(!request.expected)return fail('account-unbound');
     if(!await matchesAccount(request.expected,restored.identity))return fail('identity-mismatch');
     return {status:'authenticated',identity:restored.identity,passwordAttempted:false};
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
   if(state==='login-entry')return fail('login-required');
   if(state==='identifier'||state==='password'||state==='credentials'||identity.state==='signed-out')return fail('signed-out');
   if(!observingSession&&request.source==='delta'&&identity.state==='unavailable'&&state==='unknown'&&await driver.recoveryEntryUnavailable?.())return fail('login-required');
   return fail('contract-unobserved');
  }
  // The cookie jar is shared by all aliases. A positive existing session must
  // actually sign out before selecting this alias; no account adoption from SSO.
  if(identity.state==='authenticated'||state==='signed-in'){
   stage='sign-out';
   if(await driver.page('sign-out')!=='submitted')return fail('contract-unobserved');
   let cleared=false,loginOpened=false;
   while(Date.now()<deadline){
    await driver.wait();state=await observe();
    if(stateFailure(state))return await finish(stateFailure(state)!);
    const after=await driver.identity();
    if(after.state==='signed-out' || after.state!=='authenticated' && (state==='identifier'||state==='password'||state==='credentials')){cleared=true;break;}
    // An unavailable dashboard is not evidence of sign-out. Open the observed
    // Sign in control once, then require either a signed-out response or form.
    if((state==='unknown'||state==='login-entry')&&!loginOpened){loginOpened=true;await driver.page('open-login');}
   }
   if(!cleared)return await finish('flow-timeout');
  }
  let identifierSubmitted=false,opened=false,accountSelectionAttempted=false,rememberedAttempted=false;
  while(Date.now()<deadline){
   state=await observe();
   if(stateFailure(state))return await finish(stateFailure(state)!);
   if(passwordAttempted){
    stage='identity';const after=await driver.identity();
    if(after.state==='authenticated'){
     if(request.expected&&!await matchesAccount(request.expected,after.identity))return fail('identity-mismatch');
     return {status:'authenticated',identity:after.identity,passwordAttempted:true};
    }
   } else if(state==='password'||request.source==='united'&&state==='credentials'){
    // A displayed full account target can authorize one bound password attempt;
    // it never counts as an identifier submission or authenticated identity.
    if(request.source==='united'&&state==='password'&&!identifierSubmitted){
     if(!rememberedAttempted&&request.expected&&driver.rememberedAccount&&driver.rememberedPassword){
      rememberedAttempted=true;
      if(await driver.rememberedAccount(request.expected)==='bound-match'){
       stage='password';await driver.beforePassword();
       const submitted=await driver.rememberedPassword(request.expected,request.credential.password);
       if(submitted!=='submitted')return await finish(stateFailure(submitted)??'contract-unobserved');
       passwordAttempted=true;await driver.wait();continue;
      }
     }
     if(!accountSelectionAttempted){
      accountSelectionAttempted=true;stage='identifier';
      const selected=await driver.page('select-account');
      if(selected!=='submitted'){
       if(selected==='password'&&request.expected&&driver.verifyWithHuman)return await handoff();
       return await finish(stateFailure(selected)??'contract-unobserved');
      }
     }
     await driver.wait();continue;
    }
    stage='password';await driver.beforePassword();
    // A thrown submission RPC exits this flow, so an ambiguous reply is never
    // retried. A completed click is only a form-action attempt, not proof
    // of network transmission or provider password acceptance.
    const submitted=await driver.page('password',request.credential);
    if(submitted!=='submitted')return await finish(stateFailure(submitted)??'contract-unobserved');
    passwordAttempted=true;
   } else if(state==='identifier'&&!identifierSubmitted){
    stage='identifier';identifierSubmitted=true;
    const submitted=await driver.page('identifier',{username:request.credential.username,password:''});
    if(submitted!=='submitted')return await finish(stateFailure(submitted)??'contract-unobserved');
   } else if((state==='unknown'||state==='login-entry')&&!opened&&!accountSelectionAttempted){
    opened=true;const openedState=await driver.page('open-login');
    if(state==='login-entry'&&openedState!=='submitted')return fail('contract-unobserved');
   }
   await driver.wait();
  }
  return await finish('flow-timeout');
 }catch(error){return fail(error instanceof AccountTabError?error.reason:'injection-failed');}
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
export async function performAccount(request:AccountRequest,api:TabsApi,signal:AbortSignal,onVerificationReady?:()=>void,observeDeltaSession=false):Promise<AccountResult|AccountCheck|AccountDiagnostic> {
 let tab:AccountTab|undefined;
 let result:AccountResult|AccountDiagnostic;
 let lastFormShape:FormShape|null=null;
 const failed=(status:AccountFailure):AccountResult|AccountDiagnostic=>request.action==='diagnose'?
  {lastPageState:'unobserved',readyOutcome:'failed',failureCause:status,formShape:null,observation:null}:
  {status,stage:'browser',passwordAttempted:false,lastPageState:'unobserved'};
 try {
  const summary=request.action==='diagnose'&&request.source==='united';
  tab=await AccountTab.open(api,request.source,signal,summary?undefined:airlineIdentity,summary?'united-summary':'default');
  if(summary){result=await diagnoseUnitedSummary(tab,signal);}
  else if(observeDeltaSession&&request.source==='delta'&&request.action==='check'){
   result=await checkDeltaSession(tab,request.profile,request.expected,signal,true);
  }else {
  const owned=tab;let initialIdentityRead=true;
  let rememberedDocument:string|undefined;
  const driver:AccountDriver={
   observeIdentity:request.source==='delta'?()=>owned.run('MAIN',airlineIdentity,'delta','observe'):undefined,
   recoveryEntryUnavailable:request.source==='delta'?()=>owned.run('ISOLATED',deltaLoginEntryUnavailable):undefined,
   identity:async()=>{
    if(!initialIdentityRead)return readAccountIdentity(owned,request.source);
    initialIdentityRead=false;
    const identity=await initialAccountIdentity(owned,request.source,signal);
    return request.source==='delta'?restoreDeltaAccountEntry(owned,identity,request.action):identity;
   },
   page:async(action,credential)=>{
    // Refresh only at inspection. Subsequent form actions/hooks must stay on
    // exactly that inspected document, including through navigation races.
    if(action==='inspect'){
     await owned.ready(10000);
     const inspection=await owned.run('ISOLATED',accountPage,request.source,'inspect-shape') as PageInspection;
     lastFormShape=inspection.formShape;return inspection.state;
    }
    if(request.source==='united'&&action==='sign-out')return signOutUnited(owned,signal);
    if(request.source==='united'&&action==='open-login'){await owned.openLogin();return 'submitted';}
    if(request.source==='delta'&&request.action==='recover'&&action==='open-login'&&
       await owned.run('ISOLATED',accountPage,'delta','inspect')==='login-entry'){
     await owned.openLogin();return 'submitted';
    }
    return owned.run('ISOLATED',accountPage,request.source,action,credential) as Promise<PageState>;
   },
   rememberedAccount:async proof=>{
    rememberedDocument=undefined;
    const document=owned.currentDocument();
    const digest=await owned.run('ISOLATED',accountPage,request.source,'remembered-proof',null,{salt:proof.salt});
    if(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))return 'not-recognized';
    if(digest!==proof.identityDigest)return 'no-match';
    if(!document||owned.currentDocument()!==document)throw new AccountTabError('injection-failed');
    rememberedDocument=document;return 'bound-match';
   },
   rememberedPassword:async(proof,password)=>{
    const permit=rememberedDocument;rememberedDocument=undefined;
    await owned.ready(10000);
    if(!permit||owned.currentDocument()!==permit)throw new AccountTabError('injection-failed');
    return owned.run('ISOLATED',accountPage,request.source,'remembered-password',null,{salt:proof.salt,identityDigest:proof.identityDigest,password}) as Promise<PageState>;
   },
   formShape:()=>lastFormShape,
   diagnostic:async()=>{
    const origin=await owned.diagnosticOrigin();let identity:AccountObservation['identity']=null;
    if(origin==='allowed')try{identity=await owned.run('MAIN',airlineIdentity as (source:'delta'|'united',action:'diagnose')=>Promise<NonNullable<AccountObservation['identity']>>,request.source,'diagnose');}catch{}
    return {origin,identity,menu:null,sessionRequest:null,sessionRequestFailure:'none'};
   },
   beforePassword:async()=>{await owned.run('MAIN',airlineIdentity,request.source,'install');},
   verifyWithHuman:onVerificationReady?async expected=>{
    await owned.showForVerification();onVerificationReady();
    return waitForHumanVerification({
     ready:()=>owned.humanPageReady(),
     inspect:async()=>owned.run('ISOLATED',accountPage,request.source,'inspect') as Promise<PageState>,
     identity:async()=>{
      await owned.run('MAIN',airlineIdentity,request.source,'install');
      return readAccountIdentity(owned,request.source);
     },
     wait:()=>pause(1000,signal),
    },signal,15*60*1000,expected??undefined);
   }:undefined,
   wait:async()=>{await pause(400,signal);await owned.ready(10000);},
  };
  result=request.action==='diagnose'?await diagnoseAccount(driver,signal):await runAccountFlow(request,driver,signal);
  }
 }catch(error){result=failed(error instanceof AccountTabError?error.reason:'injection-failed');}
 finally {try{await tab?.close();}catch{result=failed('browser-required');}}
 if(request.action==='diagnose')return result;
 if(!('status' in result))throw new AccountTabError('contract-unobserved');
 if(result.status!=='authenticated'&&lastFormShape)result={...result,formShape:lastFormShape};
 if(request.action==='check'||request.action==='manual')return result.status==='authenticated'?{status:'authenticated',verified:true}:{status:result.status,stage:result.stage,lastPageState:result.lastPageState,...(result.formShape?{formShape:result.formShape}:{})};
 request.credential.username='';request.credential.password='';
 return result;
}

export async function waitForHumanVerification(driver:{ready():Promise<boolean>;inspect():Promise<PageState>;identity:AccountDriver['identity'];wait():Promise<void>},signal:AbortSignal,timeout=15*60*1000,expected?:AccountProof):Promise<{state:'authenticated';identity:string}> {
 const deadline=Date.now()+timeout;let mismatch=false;
 while(Date.now()<deadline){
  if(signal.aborted)throw new AccountTabError('cancelled');
  try{
   if(await driver.ready()){
    const state=await driver.inspect();
    if(state!=='verification-required'){
     // A human can correct form errors or switch away from a different account.
     if(state!=='credential-rejected'&&state!=='site-error'){
      const identity=await driver.identity();if(identity.state==='authenticated'){
       if(!expected||await matchesAccount(expected,identity.identity))return identity;
       mismatch=true;
      }
     }
    }
   }
  }catch(error){
   // The human may navigate between inspection and read. Only read-only
   // transient document errors retry; cancellation and transport still stop.
   if(!(error instanceof AccountTabError)||!['injection-failed','ready-timeout'].includes(error.reason))throw error;
  }
  await driver.wait();
 }
 throw new AccountTabError(mismatch?'identity-mismatch':'flow-timeout');
}

export async function initialAccountIdentity(owned:AccountTab,source:'delta'|'united',signal:AbortSignal):ReturnType<AccountDriver['identity']> {
    if(source==='united'){
     const summary=await observeUnitedSummary(owned,signal);
     if(summary.failureCause&&['cancelled','network-error','ready-timeout','injection-failed','permission-required','browser-required'].includes(summary.failureCause))throw new AccountTabError(summary.failureCause as ConstructorParameters<typeof AccountTabError>[0]);
     if(summary.identity)return {state:'authenticated',identity:summary.identity};
     if(['identifier','password','credentials'].includes(summary.lastPageState))return {state:'signed-out'};
     if(['verification-required','credential-rejected','site-error'].includes(summary.lastPageState))return {state:'unavailable'};
     return owned.run('MAIN',airlineIdentity,'united','observe');
    }
    // Both providers retain ownership of SDK requests and auth headers.
    await owned.run('MAIN',airlineIdentity,source,'install');
    const first=await owned.run('MAIN',airlineIdentity,source,'read');
    if(first.state==='authenticated')return first;
    // The normal page restores its session asynchronously. Wait for its own
    // response, rather than repeatedly sending a cold dashboard request.
    const deadline=Date.now()+10000;
    while(Date.now()<deadline){
     await pause(Math.min(400,deadline-Date.now()),signal);
     // Do not close a healthy tab by giving readiness an expiring poll budget.
     // The final identity read below still consumes any late response evidence.
     const remaining=deadline-Date.now();if(remaining<1000)break;
     await owned.ready(Math.min(2000,remaining));
     await owned.run('MAIN',airlineIdentity,source,'install');
     const restored=await owned.run('MAIN',airlineIdentity,source,'observe');
     if(restored.state==='authenticated')return restored;
    }
    return owned.run('MAIN',airlineIdentity,source,'read');
}

export async function readAccountIdentity(owned:AccountTab,source:'delta'|'united'):ReturnType<AccountDriver['identity']> {
 if(source==='delta')return owned.run('MAIN',airlineIdentity,source,'read');
 const summary=await owned.run('ISOLATED',unitedAccountSummaryIdentity);if(summary.state==='authenticated')return summary;
 const page=await owned.run('ISOLATED',accountPage,'united','inspect');
 if(page==='identifier'||page==='password'||page==='credentials')return {state:'signed-out'};
 if(['verification-required','credential-rejected','site-error'].includes(page as string))return {state:'unavailable'};
 return owned.run('MAIN',airlineIdentity,'united','observe');
}
async function signOutUnited(owned:AccountTab,signal:AbortSignal):Promise<PageState> {
 const direct=await owned.run('ISOLATED',accountPage,'united','sign-out') as PageState;
 if(direct!=='unknown')return direct;
 const menu=await owned.run('ISOLATED',unitedAccountMenu);
 if(menu!=='menu-opened'&&menu!=='already-open')return 'unknown';
 const deadline=Date.now()+3000;
 while(deadline-Date.now()>=1000){
  await pause(150,signal);const remaining=deadline-Date.now();if(remaining<1000)break;await owned.ready(Math.min(1000,remaining));
  const result=await owned.run('ISOLATED',accountPage,'united','sign-out') as PageState;
  if(result!=='unknown')return result;
 }
 return 'unknown';
}

export async function restoreDeltaAccountEntry(owned:AccountTab,identity:Awaited<ReturnType<AccountDriver['identity']>>,action:AccountRequest['action']):ReturnType<AccountDriver['identity']> {
 // Unavailable identity is not sign-out evidence. A check must not visit the
 // login route, which can perform guest-state cleanup. Only recovery may do so.
 if(action!=='recover'&&action!=='manual')return identity;
 if(identity.state!=='unavailable'||!await owned.run('ISOLATED',deltaLoginEntryUnavailable))return identity;
 await owned.openLogin();
 return readAccountIdentity(owned,'delta');
}

// Session checks share the same proof observation before and after a search.
// Firefox observation never turns an empty login shell into credential permission.
export async function checkDeltaSession(owned:AccountTab,profile:string,expected:AccountProof|null,signal:AbortSignal,observeTiming=false):Promise<AccountResult> {
 owned.observeSearchTiming(observeTiming);let loginOpened=false;
 try{return await runAccountFlow({action:'check',source:'delta',profile,expected},{
  observeIdentity:()=>owned.run('MAIN',airlineIdentity,'delta','observe'),
  recoveryEntryUnavailable:()=>owned.run('ISOLATED',deltaLoginEntryUnavailable),
  identity:()=>initialAccountIdentity(owned,'delta',signal),
  page:async action=>{
   if(action==='inspect'){await owned.ready();return owned.run('ISOLATED',accountPage,'delta','inspect') as Promise<PageState>;}
   if(action==='open-login'&&observeTiming&&!loginOpened){
    loginOpened=true;
    // Use the previously inspected document, never the standalone login URL.
    return owned.run('ISOLATED',accountPage,'delta','open-login') as Promise<PageState>;
   }
   throw new AccountTabError('contract-unobserved');
  },
  beforePassword:async()=>{throw new AccountTabError('contract-unobserved');},wait:()=>pause(400,signal),
 },signal,undefined,observeTiming);}finally{owned.observeSearchTiming(false);}
}
