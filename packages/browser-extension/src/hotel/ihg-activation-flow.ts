import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HotelActivationPin} from './tabs.js';
import {hotelAccountProof} from './proof.js';
import type {HotelAccountStage} from './protocol.js';
import {ihgSiteInactiveIdentity} from './ihg-account-page.js';
import {ihgActivationHeader,validIhgActivationPageResult,type IhgActivationPageResult} from './ihg-activation-page.js';
import {validIhgActivationRequest,validIhgActivationResult,emptyIhgActivationResult,type IhgActivationAction,type IhgActivationHeader,type IhgActivationRequest,type IhgActivationResult,type IhgActivationStatus} from './ihg-activation-protocol.js';

const flowMs=75000,defaultVerifyMs=30000,defaultSettleMs=8000,defaultGapMs=1500,defaultSdkMs=10000,observeReserveMs=35000,cleanupMs=8000;
class ActivationStop extends Error {constructor(readonly status:IhgActivationStatus,readonly stage:HotelAccountStage|null=null,readonly header:IhgActivationHeader|null=null){super(status);}}
type HeaderRead=Extract<IhgActivationPageResult,{state:'read'}>;
const facts=(read:HeaderRead):IhgActivationHeader=>({signIn:read.signIn?'visible':'none',signOut:read.signOut?'visible':'none'});

// Developer-only IHG site-session activation (see ihg-activation-protocol.ts). One
// fresh owned inactive tab at the fixed IHG home; no ownership record or session
// anchor is read, adopted, refreshed or closed.
// 1. The existing reader proves the bound SDK account on one settled pinned
//    document (pending keeps waiting; only a confirmed signed-out answer is
//    `not-sdk-authenticated`), and that document's header shows Sign In and no
//    sign-out.
// 2. The existing `ihgAccountPage(href,'login')` injection runs once on that
//    document. `action` is `possible` from just before dispatch; only a valid
//    reply lowers it to `none` or raises it to `clicked`.
// 3. Read-only settling: a challenge stops as `challenge`; `form-shown` needs a
//    visible password on two reads of one document at least 1.5s apart.
// 4. One navigation to the fresh IHG home, then two reads of one document 1.5s
//    apart. `site-session-confirmed` needs the bound SDK identity, a visible
//    sign-out and no Sign In on both; anything else is `unverified`.
// Nothing is clicked again, filled, submitted or signed out.
// `timing` exists for tests only; the extension worker always uses the defaults.
export async function performIhgSignInActivation(request:IhgActivationRequest,api:HotelBrowserApi,signal:AbortSignal,timing:{verifyMs?:number;settleMs?:number;gapMs?:number;sdkMs?:number}={}):Promise<{result:IhgActivationResult;cleanupComplete:boolean}> {
 if(!validIhgActivationRequest(request))return {result:emptyIhgActivationResult('site-changed'),cleanupComplete:true};
 const verifyMs=Math.min(timing.verifyMs??defaultVerifyMs,defaultVerifyMs),settleMs=Math.min(timing.settleMs??defaultSettleMs,defaultSettleMs),gapMs=Math.min(timing.gapMs??defaultGapMs,defaultGapMs),sdkMs=Math.min(timing.sdkMs??defaultSdkMs,defaultSdkMs);
 const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+flowMs,timer=setTimeout(abort,flowMs),tabs=new HotelTabs(api,controller.signal,'ihg');
 const stop=(status:IhgActivationStatus,stage:HotelAccountStage|null=null,header:IhgActivationHeader|null=null):never=>{throw new ActivationStop(status,stage,header);};
 let result:IhgActivationResult|undefined,action:IhgActivationAction='none';
 const inspect=async(id:number)=>{
  const state=await tabs.inspect(id);
  if(state.state==='challenge')stop('challenge',state.stage??null);
  if(state.state==='access-denied')stop(state.stage==='ihg-human-verification'?'challenge':'access-denied',state.stage??null);
  if(state.state==='site-changed'||state.state==='network-error')stop(state.state,state.stage??null);
  return state;
 };
 const samePin=async(id:number,pin:HotelActivationPin)=>{
  try{const after=await tabs.ihgRecoveryPin(id,pin);return !!after&&after.documentId===pin.documentId&&after.href===pin.href;}
  catch(error){if(error instanceof HotelFlowError&&error.reason!=='site-changed')throw error;return false;}
 };
 const settle=async(id:number,end:number):Promise<HotelActivationPin>=>{
  let previous:HotelActivationPin|null=null;
  while(Date.now()<end){
   const current=await tabs.ihgRecoveryPin(id);
   if(current&&previous&&current.documentId===previous.documentId&&current.href===previous.href)return current;
   previous=current;await hotelPause(250,controller.signal);
  }
  return stop('timeout','document-changing');
 };
 // The bound SDK account on one settled document (a replacement settles again).
 const verify=async(id:number,end:number):Promise<HotelActivationPin>=>{
  let pin=await settle(id,end),stage:HotelAccountStage|null=null;
  for(;;){
   if(Date.now()>=end)stop('timeout',stage);
   const state=await inspect(id);
   // v12: the account reader reports exactly this SDK-only state as signed-out
   // `ihg-sdk-site-inactive` with the registered identity; it is still the
   // proved SDK identity this diagnostic starts from.
   const identity=state.state==='authenticated'?state.identity:ihgSiteInactiveIdentity(state);
   if(state.state==='signed-out'&&identity===undefined)stop('not-sdk-authenticated',state.stage??null);
   if(identity!==undefined){
    if((await hotelAccountProof(request.expected.salt,identity)).identityDigest!==request.expected.identityDigest)stop('identity-mismatch');
    if(await samePin(id,pin))return pin;
    pin=await settle(id,end);continue;
   }
   if(state.state==='pending')stage=state.stage;
   await hotelPause(250,controller.signal);
  }
 };
 // One read-only header injection into the pinned document.
 const header=async(id:number,pin:HotelActivationPin):Promise<HeaderRead|null>=>{
  const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgActivationHeader,args:[pin.href]}),3000,controller.signal);
  const row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==pin.documentId||!validIhgActivationPageResult(row.result))return null;
  const read=row!.result as IhgActivationPageResult;
  if(read.state!=='read')return null;
  if(read.challenge)stop('challenge');
  if(read.refusal)stop('access-denied');
  return read;
 };
 // A changed or replaced document (including a rejected injection into a document
 // that no longer exists) is not terminal while settling; stops and aborts are.
 const tolerant=async<T>(work:()=>Promise<T>):Promise<T|null>=>{
  try{return await work();}
  catch(error){
   if(error instanceof ActivationStop||controller.signal.aborted||error instanceof HotelFlowError&&error.reason!=='site-changed')throw error;
   return null;
  }
 };
 try{
  await hotelBounded(tabs.initialize(),6000,controller.signal);
  const id=await hotelBounded(tabs.open('home'),8000,controller.signal);
  const verifyEnd=Math.min(deadline-observeReserveMs,Date.now()+verifyMs);
  const pin=await verify(id,verifyEnd);
  const before=await header(id,pin);
  if(!before||!await samePin(id,pin))stop('site-changed','document-changing');
  const shown=facts(before!);
  if(before!.signOut)stop('sign-out-visible-before',null,shown);
  if(!before!.signIn||before!.password)stop('sign-in-unavailable',before!.password?'ihg-password-visible':null,shown);
  // The one native Sign In injection, on the same proved document.
  const reply=await tabs.ihgSignIn(id,pin,()=>{action='possible';});
  if(reply.state!=='login-opened'){
   action='none';
   if(reply.state==='login-ready')stop('sign-in-unavailable',null,shown);
   if(reply.state==='access-denied')stop(reply.stage==='ihg-human-verification'?'challenge':'access-denied',reply.stage??null);
   if(reply.state==='site-changed'&&reply.stage==='ihg-login-control-unavailable')stop('sign-in-unavailable',null,shown);
   stop(reply.state==='network-error'?'network-error':'site-changed','stage' in reply?reply.stage??null:null);
  }
  action='clicked';
  // Read-only settling: persistent password form or a challenge.
  const settleEnd=Date.now()+settleMs;let password:{pin:HotelActivationPin;since:number}|null=null;
  while(Date.now()<settleEnd||password&&Date.now()<settleEnd+gapMs){
   const current=await tolerant(()=>tabs.ihgRecoveryPin(id));
   const read=current?await tolerant(()=>header(id,current)):null;
   if(current&&read?.password){
    if(password&&password.pin.documentId===current.documentId&&password.pin.href===current.href){
     if(Date.now()-password.since>=gapMs&&await samePin(id,current)){result=emptyIhgActivationResult('form-shown',action);break;}
    }else password={pin:current,since:Date.now()};
   }else if(read)password=null;
   await hotelPause(Math.min(500,gapMs),controller.signal);
  }
  if(!result){
   // A freshly loaded home document: two same-document reads of SDK and header.
   await hotelBounded(tabs.navigate(id,'home'),6000,controller.signal);
   const home=await settle(id,deadline);
   let last:IhgActivationHeader|null=null,stage:HotelAccountStage|null=null,confirmed=0;
   for(let attempt=0;attempt<2;attempt++){
    if(attempt)await hotelPause(gapMs,controller.signal);
    // A loading SDK may stay pending for a bounded time per read; it is never
    // read as signed-out and, if still pending, leaves the result unverified.
    let state=await inspect(id);const pendingEnd=Math.min(deadline-gapMs,Date.now()+sdkMs);
    while(state.state==='pending'&&Date.now()<pendingEnd){stage=state.stage;await hotelPause(350,controller.signal);state=await inspect(id);}
    const identity=state.state==='authenticated'?state.identity:ihgSiteInactiveIdentity(state);
    if(identity!==undefined&&(await hotelAccountProof(request.expected.salt,identity)).identityDigest!==request.expected.identityDigest)stop('identity-mismatch');
    const read=await tolerant(()=>header(id,home));
    if(!read||!await samePin(id,home)){stage='document-changing';break;}
    last=facts(read);
    if(state.state==='signed-out'||state.state==='pending')stage=state.stage??null;
    if(state.state==='authenticated'&&read.signOut&&!read.signIn)confirmed++;
   }
   result=confirmed===2?{status:'site-session-confirmed',action,stage:null,header:last}:{status:'unverified',action,stage,header:last};
  }
 }catch(error){
  result=error instanceof ActivationStop?{...emptyIhgActivationResult(error.status,action,error.stage),header:error.header}:emptyIhgActivationResult(signal.aborted?'cancelled':Date.now()>=deadline||controller.signal.aborted?'timeout':error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout','network-error','access-denied'].includes(error.reason)?error.reason as IhgActivationStatus:'site-changed',action,error instanceof HotelFlowError?error.stage??null:null);
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close(cleanupMs).catch(()=>false);
 // Cleanup failure and invalid results never lower a possible or proven click.
 if(!cleanupComplete)result=emptyIhgActivationResult('cleanup-failed',action);
 if(!validIhgActivationResult(result,request))result=emptyIhgActivationResult(cleanupComplete?'site-changed':'cleanup-failed',action);
 return {result,cleanupComplete};
}
