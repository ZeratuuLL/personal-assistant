// United's AirlineAccountAdapter for the shared sign-in orchestration
// (flight-harness/src/account/flow.ts). Every answer comes from UnitedAccountPage,
// which uses the same rules as the former extension account page, read through an
// attached view of the flow's bound document. The adapter never opens tabs, waits
// for readiness, handles a credential or decides when to submit.
import type {CredentialTargets} from '../../../../browser-extension/src/primitives/wire.js';
import {AccountTabError} from '../../extension-runtime/account-tabs.js';
import type {AccountControl,AirlineAccountAdapter,BoundPage,CredentialStep,IdentityObservation,SignInPage,SignInTargets,SubmissionOutcome,TargetRefusal} from '../../account/sign-in.js';
import {noteShownPage,noteStructure,structureOf} from '../../account/evidence.js';
import {UnitedAccountPage} from './account.js';
import {UnitedStaleError,UnitedTab,UnitedTabError,pause} from './page.js';

/** United opens sign-in on MyUnited itself, as the legacy flow did. */
export const unitedAccountUrls={entry:'https://www.united.com/en/us/myunited',login:'https://www.united.com/en/us/myunited'} as const;

const pageOf=(page:BoundPage)=>new UnitedAccountPage(UnitedTab.attach(page));
/** Recognition of the bound page; its visible texts are noted for the sign-in evidence. */
async function inspect(account:UnitedAccountPage,page:BoundPage){
 try{return await account.inspect();}finally{noteShownPage(page,account.shown);noteStructure(page,account.why?[`page not known: ${account.why}`]:[]);}
}
/** A replaced document is the flow's cue to bind again; other failures keep their cause. */
async function settle<T>(work:()=>Promise<T>):Promise<T>{
 try{return await work();}
 catch(error){
  if(error instanceof UnitedStaleError)throw new AccountTabError('injection-failed');
  if(error instanceof UnitedTabError)throw new AccountTabError(error.reason);
  throw error;
 }
}
const stepState:Record<CredentialStep,SignInPage>={identifier:'identifier',password:'password',credentials:'credentials'};

export const unitedAccountAdapter:AirlineAccountAdapter<'united'>={
 source:'united',
 urls:unitedAccountUrls,

 // inspect() never reports `submitted`: that is an action's answer, not a page state.
 recognize:page=>settle(async()=>{const state=await inspect(pageOf(page),page);return state==='submitted'?'unknown':state;}),

 signInTexts:async(page,shown)=>{
  const account=pageOf(page);
  noteStructure(page,[...new Set([...structureOf(page),...await account.fieldTexts()])]);
  return account.signInTexts(shown);
 },

 numberFieldEmpty:page=>settle(()=>pageOf(page).numberFieldEmpty()),

 // Saved United proofs hash only the MyUnited account number's own text node; the
 // page digests it with `ownText` and the full-number `require` shape.
 identity:(page,salts)=>settle(async():Promise<IdentityObservation>=>{
  const account=pageOf(page),summary=await account.summaryIdentity();
  if(summary){
   const digests:string[]=[];
   for(const salt of salts){const digest=await summary.digest(salt);if(!digest)return {state:'unavailable'};digests.push(digest);}
   return {state:'authenticated',digests};
  }
  // A greeting or Sign out button alone never establishes account identity.
  const state=await inspect(account,page);
  return state==='identifier'||state==='password'||state==='credentials'?{state:'signed-out'}:{state:'unavailable'};
 }),

 targets:async(page,step):Promise<SignInTargets|TargetRefusal>=>{
  let found;
  try{found=await pageOf(page).credentialTargets();}
  catch(error){if(error instanceof UnitedStaleError)return {refused:'changed'};throw error;}
  if(!found||found.state!==stepState[step])return {refused:'unusable'};
  // United's identifier step has no password field.
  const targets:CredentialTargets=step==='identifier'?{username:found.username,submit:found.submit}:
   step==='password'?{password:found.password,submit:found.submit}:{username:found.username,password:found.password,submit:found.submit};
  if(step!=='password'&&!targets.username||step!=='identifier'&&!targets.password)return {refused:'unusable'};
  // The former page set values with the native setter and input/change events.
  return {targets,mode:'native-set',submit:'click',world:'ISOLATED'};
 },

 classifySubmission:page=>settle(async():Promise<SubmissionOutcome>=>{
  const account=pageOf(page),state=await inspect(account,page);
  if(state==='signed-in'||state==='verification-required'||state==='credential-rejected'||state==='site-error')return state;
  if(state==='identifier'||state==='password'||state==='credentials')return 'next-step';
  // MyUnited after sign-in may show its account summary without a visible Sign out.
  if(await account.summaryIdentity())return 'signed-in';
  return 'pending';
 }),

 control:(page,control:AccountControl)=>settle(async()=>{
  const account=pageOf(page);
  // Sign-in opens by navigation to MyUnited (urls.login); there is no control to press.
  if(control==='open-login')return 'absent';
  // The page's own answer, as the former account page gave it: `password` is a recognized
  // password-only form with no usable account switch (the flow hands that page to the person).
  if(control==='select-account'){const selected=await account.selectAccount();return selected==='submitted'?'performed':selected==='password'?'password':'absent';}
  // Sign out directly, else through the account menu once, as before.
  const direct=await account.signOut();
  if(direct==='submitted')return 'performed';
  if(direct!=='unknown')return 'absent';
  const menu=await account.openAccountMenu();
  if(menu!=='menu-opened'&&menu!=='already-open')return 'absent';
  const deadline=Date.now()+3000;
  while(deadline-Date.now()>=150){
   await pause(150,new AbortController().signal);
   const result=await account.signOut();
   if(result==='submitted')return 'performed';
   if(result!=='unknown')return 'absent';
  }
  return 'absent';
 }),

 // The remembered account on the password-only form, compared with the saved proof, and the fields
 // the password goes into only while it matches.
 rememberedTargets:(page,proof)=>settle(async()=>{
  const account=pageOf(page),found=await account.rememberedTargets(proof);
  if(account.structure.length)noteStructure(page,account.structure);
  return 'refused' in found?found:{targets:{password:found.password,submit:found.submit},mode:'native-set',submit:'click',world:'ISOLATED'};
 }),
};
