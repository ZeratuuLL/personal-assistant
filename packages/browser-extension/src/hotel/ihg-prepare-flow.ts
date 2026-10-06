import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HotelActivationPin} from './tabs.js';
import {hotelAccountProof} from './proof.js';
import {ihgSiteInactiveIdentity} from './ihg-account-page.js';
import type {HotelAccountStage} from './protocol.js';
import {ihgSignOutPage,validIhgSignOutPageResult,type IhgSignOutPageMode,type IhgSignOutPageResult} from './ihg-prepare-page.js';
import {validIhgPrepareRequest,validIhgPrepareResult,emptyIhgPrepareResult,type IhgPrepareAction,type IhgPrepareRequest,type IhgPrepareResult,type IhgPrepareStatus} from './ihg-prepare-protocol.js';

const flowMs=75000,defaultVerifyMs=30000,defaultReverifyMs=12000,defaultConfirmMs=20000,cleanupMs=8000;
class PrepareStop extends Error {constructor(readonly status:IhgPrepareStatus,readonly stage:HotelAccountStage|null){super(status);}}

// Developer-only recovery preparation (see ihg-prepare-protocol.ts). One fresh
// owned inactive tab at the fixed IHG home; no human-ownership record or session
// anchor is read, adopted, refreshed or closed.
// - The bound account is proved on one settled, pinned document.
// - `inspect`: one zero-click classification of that document.
// - v5 `inspect` + `structure`: a header diagnostic that does not require that
//   proof (see `observeAccount`); it records the reader's last stage instead.
// - `sign-out`: one `expand` injection (it opens at most one linked menu and never
//   clicks a sign-out control), then the same document pin and the bound account
//   are proved again, then one `click` injection that never opens a menu. A
//   replaced document after the first proof stops; it is never adopted.
// - `action` covers only the sign-out control: `possible` from just before the
//   click injection until a valid reply. Nothing is retried, and `signed-out`
//   needs the existing reader's confirmed negative.
// `timing` exists for tests only; the extension worker always uses the defaults.
export async function performIhgPrepareRecovery(request:IhgPrepareRequest,api:HotelBrowserApi,signal:AbortSignal,timing:{verifyMs?:number;confirmMs?:number}={}):Promise<{result:IhgPrepareResult;cleanupComplete:boolean}> {
 if(!validIhgPrepareRequest(request))return {result:emptyIhgPrepareResult('site-changed'),cleanupComplete:true};
 const verifyMs=Math.min(timing.verifyMs??defaultVerifyMs,defaultVerifyMs),confirmMs=Math.min(timing.confirmMs??defaultConfirmMs,defaultConfirmMs);
 const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+flowMs,timer=setTimeout(abort,flowMs),tabs=new HotelTabs(api,controller.signal,'ihg');
 const stop=(status:IhgPrepareStatus,stage:HotelAccountStage|null=null):never=>{throw new PrepareStop(status,stage);};
 let result:IhgPrepareResult|undefined,action:IhgPrepareAction='none';
 // v3: only an `inspected` result carries the inspect-mode topology.
 // v4: a structure request carries the page's structure on `inspected` (else null).
 const structure=request.structure===true;
 const classified=(status:'inspected'|'control-unavailable'|'expanded-control-unavailable',page:IhgSignOutPageResult):IhgPrepareResult=>({status,control:page.control,menu:page.menu,hiddenReason:page.hiddenReason,action,stage:null,topology:status==='inspected'?page.topology:null,...(structure?{structure:status==='inspected'?page.structure??null:null}:{})});
 // One account inspection mapped to the prepare statuses; pending keeps its stage.
 // v8: only the structure diagnostic (`unknownIdentity`) lets exactly
 // `site-changed`/`member-identity-invalid` through, recorded as its stage (never
 // a proof); every other mode and every other answer keeps the stops below.
 const inspect=async(id:number,unknownIdentity=false)=>{
  const state=await tabs.inspect(id);
  if(state.state==='challenge')stop('challenge',state.stage??null);
  if(state.state==='access-denied')stop(state.stage==='ihg-human-verification'?'challenge':'access-denied',state.stage??null);
  if(unknownIdentity&&state.state==='site-changed'&&state.stage==='member-identity-invalid')return state;
  if(state.state==='site-changed'||state.state==='network-error')stop(state.state,state.stage??null);
  return state;
 };
 // The pinned document is still committed at the pinned URL. A rejected read of a
 // no-longer-existing document is a replacement, not a terminal error.
 const samePin=async(id:number,pin:HotelActivationPin)=>{
  try{const after=await tabs.ihgRecoveryPin(id,pin);return !!after&&after.documentId===pin.documentId&&after.href===pin.href;}
  catch(error){if(error instanceof HotelFlowError&&error.reason!=='site-changed')throw error;return false;}
 };
 // Two equal consecutive pins of one committed document on the fixed IHG origin.
 const settle=async(id:number,end:number):Promise<HotelActivationPin>=>{
  let previous:HotelActivationPin|null=null;
  while(Date.now()<end){
   const current=await tabs.ihgRecoveryPin(id);
   if(current&&previous&&current.documentId===previous.documentId&&current.href===previous.href)return current;
   previous=current;await hotelPause(250,controller.signal);
  }
  return stop('timeout','document-changing');
 };
 // The existing reader proves the bound account, and the pin holds after the read.
 // Initially a replacement settles and verifies again; later (`fixed`) it stops.
 const verify=async(id:number,start:HotelActivationPin,end:number,fixed:boolean):Promise<HotelActivationPin>=>{
  let pin=start,stage:HotelAccountStage|null=null;
  for(;;){
   if(Date.now()>=end)stop('timeout',stage);
   if(fixed&&!await samePin(id,pin))stop('site-changed','document-changing');
   const state=await inspect(id);
   if(state.state==='signed-out')stop('signed-out-before');
   if(state.state==='authenticated'){
    const proof=await hotelAccountProof(request.expected.salt,state.identity);
    if(proof.identityDigest!==request.expected.identityDigest)stop('identity-mismatch');
    if(await samePin(id,pin))return pin;
    if(fixed)stop('site-changed','document-changing');
    pin=await settle(id,end);continue;
   }
   if(state.state==='pending')stage=state.stage;
   await hotelPause(250,controller.signal);
  }
 };
 // v5 structure diagnostic: one settled pinned document and the account reader's
 // answer on it, with no session requirement. A different available SDK identity
 // (authenticated or SDK-only) stops; a still-loading SDK or document is read
 // again within the budget; any other answer is recorded as its stage (null only
 // when `authenticated`) and never treated as an account proof.
 const loading=['ihg-sdk-missing-loading','ihg-sdk-accounts-missing','sdk-missing','ihg-pending-navigation','ihg-document-blank','ihg-same-document-href-churn','ihg-document-replacement-repeated','document-changing','scripting-failure'];
 const observeAccount=async(id:number,end:number):Promise<{pin:HotelActivationPin;stage:HotelAccountStage|null}>=>{
  let pin=await settle(id,end),stage:HotelAccountStage|null=null;
  for(;;){
   if(Date.now()>=end)stop('timeout',stage);
   const state=await inspect(id,true);
   const identity=state.state==='authenticated'?state.identity:ihgSiteInactiveIdentity(state);
   if(identity!==undefined&&(await hotelAccountProof(request.expected.salt,identity)).identityDigest!==request.expected.identityDigest)stop('identity-mismatch');
   stage=state.state==='authenticated'?null:state.stage??null;
   if(!(state.state==='pending'&&loading.includes(state.stage))){
    if(await samePin(id,pin))return {pin,stage};
    pin=await settle(id,end);continue;
   }
   await hotelPause(250,controller.signal);
  }
 };
 // One injection into the pinned document; the reply must come from that document.
 const page=async(id:number,pin:HotelActivationPin,mode:IhgSignOutPageMode,ms:number):Promise<IhgSignOutPageResult>=>{
  const observe=structure&&mode==='inspect';
  const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:ihgSignOutPage,args:observe?[pin.href,mode,true]:[pin.href,mode]}),ms,controller.signal);
  const row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==pin.documentId||!validIhgSignOutPageResult(row.result,mode,observe))stop('site-changed','document-discovery');
  return row!.result!;
 };
 const refused=(value:IhgSignOutPageResult)=>{if(value.state==='challenge'||value.state==='access-denied'||value.state==='site-changed')stop(value.state);};
 try{
  await hotelBounded(tabs.initialize(),6000,controller.signal);
  const id=await hotelBounded(tabs.open('home'),8000,controller.signal);
  const verifyEnd=Math.min(deadline-confirmMs,Date.now()+verifyMs);
  if(structure){
   // v5 structure diagnostic: no site-session proof is required. The account
   // reader's last stage is recorded on the same pinned document; a different
   // available SDK identity stops before any page injection.
   const observed=await observeAccount(id,verifyEnd);
   const read=await page(id,observed.pin,'inspect',8000);refused(read);
   if(!await samePin(id,observed.pin))stop('site-changed','document-changing');
   result={...classified('inspected',read),stage:observed.stage};
  }
  else{
  let pin=await verify(id,await settle(id,verifyEnd),verifyEnd,false);
  if(request.mode==='inspect'){const read=await page(id,pin,'inspect',4000);refused(read);result=classified('inspected',read);}
  else{
   const prepared=await page(id,pin,'expand',6000);refused(prepared);
   const expanded=prepared.state==='expanded';
   if(prepared.control!=='one')result=classified(expanded?'expanded-control-unavailable':'control-unavailable',prepared);
   else{
    // Same pinned document and the same bound account again, immediately before the one click.
    pin=await verify(id,pin,Math.min(deadline-confirmMs,Date.now()+defaultReverifyMs),true);
    action='possible';
    const final=await page(id,pin,'click',4000);
    if(final.state!=='clicked'){action='none';refused(final);result=classified(expanded?'expanded-control-unavailable':'control-unavailable',final);}
    else{
     action='clicked';
     // Never click again: only the existing reader may confirm.
     const confirmEnd=Math.min(deadline,Date.now()+confirmMs);let lastStage:HotelAccountStage|null=null;
     while(Date.now()<confirmEnd){
      // Sign-out may pass through another document or origin: keep reading (never clicking).
      let state;try{state=await inspect(id);}catch(error){
       const changed=error instanceof PrepareStop&&error.status==='site-changed'||error instanceof HotelFlowError&&error.reason==='site-changed';
       if(changed){lastStage=error instanceof PrepareStop?error.stage:(error as HotelFlowError).stage??null;await hotelPause(250,controller.signal);continue;}throw error;
      }
      if(state.state==='signed-out'){result=emptyIhgPrepareResult('signed-out',action);break;}
      lastStage=state.state==='pending'?state.stage:null;
      await hotelPause(350,controller.signal);
     }
     result??=emptyIhgPrepareResult('sign-out-unconfirmed',action,lastStage);
    }
   }
  }
  }
 }catch(error){
  result=error instanceof PrepareStop?emptyIhgPrepareResult(error.status,action,error.stage):emptyIhgPrepareResult(signal.aborted?'cancelled':Date.now()>=deadline||controller.signal.aborted?'timeout':error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout','network-error','signed-out'].includes(error.reason)?(error.reason==='signed-out'?'site-changed':error.reason as IhgPrepareStatus):'site-changed',action,error instanceof HotelFlowError?error.stage??null:null);
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close(cleanupMs).catch(()=>false);
 // Cleanup failure and invalid results never lower a possible or proven click.
 if(!cleanupComplete)result=emptyIhgPrepareResult('cleanup-failed',action);
 if(!validIhgPrepareResult(result,request))result=emptyIhgPrepareResult(cleanupComplete?'site-changed':'cleanup-failed',action);
 return {result,cleanupComplete};
}
