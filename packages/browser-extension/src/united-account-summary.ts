import {AccountTab,AccountTabError,pause} from './account-tabs.js';
import {accountPage,type PageInspection} from './account-page.js';
import type {AccountDiagnostic,AccountFailure} from './account-protocol.js';

// Serialized into the owned document. Public MyUnited's AccountSummary renders
// this full number only after its authenticated accountStatus request succeeds.
export function unitedAccountSummaryIdentity():{state:'authenticated';identity:string}|{state:'unavailable'} {
 const unavailable={state:'unavailable'} as const;
 if(location.origin!=='https://www.united.com'||!/^\/en\/us\/myunited\/?$/.test(location.pathname))return unavailable;
 const visible=(e:Element)=>e.getClientRects().length>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
 if([...document.querySelectorAll('[class*="app-components-Ciam-styles__innerContainer"],input#MPIDEmailField,input[autocomplete="username"],input[type="password"],input[autocomplete="one-time-code"],input[name="otp"]')].some(visible))return unavailable;
 const prefix='app-components-MyUnited-AccountSummaryDetails-AccountSummary-accountSummary__';
 const selector=(name:string)=>'[class*="'+prefix+name+'--"]';
 const roots=[...document.querySelectorAll(selector('accountSummaryContainer'))].filter(visible);
 if(roots.length!==1)return unavailable;
 const root=roots[0]!;
 const headings=[...root.querySelectorAll(selector('accountNumberHeading'))];
 const numbers=[...root.querySelectorAll(selector('mpNumber'))];
 if(headings.length!==1||numbers.length!==1)return unavailable;
 const heading=headings[0]!,number=numbers[0]!;
 if(heading.tagName!=='H3'||!visible(heading)||(heading.textContent??'').trim()!=='ACCOUNT'||!visible(number))return unavailable;
 const parts=[...number.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>(n.textContent??'').trim()).filter(Boolean);
 if(parts.length!==1||!/^[A-Za-z0-9]{2,32}$/.test(parts[0]!))return unavailable;
 return {state:'authenticated',identity:parts[0]!};
}

export async function observeUnitedSummary(owned:AccountTab,signal:AbortSignal,timeout=20000):Promise<AccountDiagnostic & {identity:string|null}> {
 let snapshot:AccountDiagnostic & {identity:string|null}={identity:null,lastPageState:'unobserved',readyOutcome:'failed',failureCause:'contract-unobserved',formShape:null,observation:null};
 let ended=false,timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=Date.now()+timeout;
 const observe=async():Promise<AccountDiagnostic & {identity:string|null}>=>{
  while(!ended&&Date.now()<deadline){
   if(signal.aborted)throw new AccountTabError('cancelled');
   const remaining=deadline-Date.now();if(remaining<1000)break;
   await owned.ready(Math.min(10000,remaining));if(ended)break;
   const identity=await owned.run('ISOLATED',unitedAccountSummaryIdentity);if(ended)break;
   if(identity.state==='authenticated')return {identity:identity.identity,lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null,observation:null};
   const inspection=await owned.run('ISOLATED',accountPage,'united','inspect-shape') as PageInspection;if(ended)break;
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

export async function diagnoseUnitedSummary(owned:AccountTab,signal:AbortSignal,timeout=20000):Promise<AccountDiagnostic> {
 const {identity:_privateIdentity,...diagnostic}=await observeUnitedSummary(owned,signal,timeout);return diagnostic;
}
