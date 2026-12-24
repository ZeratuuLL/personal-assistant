import {AccountTab,AccountTabError,pause} from './account-tabs.js';
import type {PageInspection} from '../../../flight-transport/src/account-protocol.js';
import type {AccountDiagnostic,AccountFailure} from '../../../flight-transport/src/account-protocol.js';

export async function observeUnitedSummary(owned:Pick<AccountTab,'ready'|'run'>,signal:AbortSignal,timeout=20000):Promise<AccountDiagnostic & {identity:string|null}> {
 let snapshot:AccountDiagnostic & {identity:string|null}={identity:null,lastPageState:'unobserved',readyOutcome:'failed',failureCause:'contract-unobserved',formShape:null,observation:null};
 let ended=false,timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=Date.now()+timeout;
 const observe=async():Promise<AccountDiagnostic & {identity:string|null}>=>{
  while(!ended&&Date.now()<deadline){
   if(signal.aborted)throw new AccountTabError('cancelled');
   const remaining=deadline-Date.now();if(remaining<1000)break;
   await owned.ready(Math.min(10000,remaining));if(ended)break;
   // An identity handle: the account identifier stays in the browser.
   const identity=await owned.run('united-account-summary');if(ended)break;
   if(identity.state==='authenticated')return {identity:identity.identity,lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null,observation:null};
   const inspection=await owned.run('account-page','united','inspect-shape') as PageInspection;if(ended)break;
   // A greeting or Sign out button alone never establishes account identity.
   const state=inspection.state==='signed-in'?'unknown':inspection.state;
   snapshot={identity:null,lastPageState:state,readyOutcome:'ready',failureCause:'contract-unobserved',formShape:inspection.formShape,observation:null};
   if(['identifier','password','credentials','verification-required','credential-rejected','site-error'].includes(state))return {...snapshot,failureCause:['verification-required','credential-rejected','site-error'].includes(state)?state as AccountFailure:null};
   await pause(Math.max(1,Math.min(400,deadline-Date.now())),signal);
  }
  return {...snapshot};
 };
 try{return await Promise.race([observe(),new Promise<AccountDiagnostic & {identity:string|null}>(resolve=>{timer=setTimeout(()=>{ended=true;resolve({...snapshot});},timeout);})]);}
 catch(error){return {...snapshot,failureCause:error instanceof AccountTabError?error.reason:'injection-failed'};}
 finally{ended=true;clearTimeout(timer);}
}

export async function diagnoseUnitedSummary(owned:Pick<AccountTab,'ready'|'run'>,signal:AbortSignal,timeout=20000):Promise<AccountDiagnostic> {
 const {identity:_privateIdentity,...diagnostic}=await observeUnitedSummary(owned,signal,timeout);return diagnostic;
}
