import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HotelActivationPin} from './tabs.js';
import {hiltonDocument} from './page.js';
import {hotelAccountProof} from './proof.js';
import type {HotelAccountStage} from './protocol.js';
import {hiltonSignOutPage,validHiltonSignOutPageResult,type HiltonSignOutPageMode,type HiltonSignOutPageResult} from './hilton-prepare-page.js';
import {validHiltonPrepareRequest,validHiltonPrepareResult,emptyHiltonPrepareResult,type HiltonPrepareAction,type HiltonPrepareRequest,type HiltonPrepareResult,type HiltonPrepareStatus} from './hilton-prepare-protocol.js';

const flowMs=90000,defaultVerifyMs=30000,defaultReverifyMs=15000,defaultSettleMs=15000,defaultConfirmMs=25000,settleMinimumMs=1500,cleanupMs=8000;
class PrepareStop extends Error {constructor(readonly status:HiltonPrepareStatus,readonly stage:HotelAccountStage|null){super(status);}}

// Developer-only Hilton recovery preparation (see hilton-prepare-protocol.ts),
// in one fresh owned inactive tab at the fixed Hilton account home.
// - The existing Hilton reader proves the bound account on one committed
//   document; that document is pinned before and after the read.
// - `inspect`: one zero-click classification of that document.
// - `sign-out`: at most one `expand` injection (it never clicks a sign-out
//   control), then the same pin and bound account are proved again, then one
//   `click` injection. A replaced document after the first proof stops.
// - After an acknowledged click the site's own logout navigation is observed
//   read-only until the tab is idle and stable; a pending navigation is never
//   interrupted. Only then is the home page opened once and read until the
//   reader confirms signed-out. Nothing is clicked or retried again.
// - `action` covers only the sign-out control: `possible` from just before the
//   click injection until a valid reply; a lost reply stays `possible`.
// `timing` exists for tests only; the extension worker always uses the defaults.
export async function performHiltonPrepareRecovery(request:HiltonPrepareRequest,api:HotelBrowserApi,signal:AbortSignal,timing:{verifyMs?:number;settleMs?:number;confirmMs?:number;settleMinimumMs?:number}={}):Promise<{result:HiltonPrepareResult;cleanupComplete:boolean}> {
 if(!validHiltonPrepareRequest(request))return {result:emptyHiltonPrepareResult('site-changed'),cleanupComplete:true};
 const verifyMs=Math.min(timing.verifyMs??defaultVerifyMs,defaultVerifyMs),settleMs=Math.min(timing.settleMs??defaultSettleMs,defaultSettleMs),confirmMs=Math.min(timing.confirmMs??defaultConfirmMs,defaultConfirmMs),settleMinimum=Math.min(timing.settleMinimumMs??settleMinimumMs,settleMinimumMs);
 const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+flowMs,timer=setTimeout(abort,flowMs),tabs=new HotelTabs(api,controller.signal,'hilton');
 const stop=(status:HiltonPrepareStatus,stage:HotelAccountStage|null=null):never=>{throw new PrepareStop(status,stage);};
 let result:HiltonPrepareResult|undefined,action:HiltonPrepareAction='none';
 const classified=(status:'inspected'|'control-unavailable'|'expanded-control-unavailable',page:HiltonSignOutPageResult):HiltonPrepareResult=>({status,control:page.control,menu:page.menu,action,stage:null});
 // One committed, idle Hilton document; null while navigating or replaced.
 const readPin=async(id:number):Promise<HotelActivationPin|null>=>{
  try{
   const tab=await hotelBounded(api.tabs.get(id),2000,controller.signal);
   if(tab.pendingUrl||!tab.url)return null;
   const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,controller.signal);
   if(rows.length!==1||!rows[0]?.documentId||rows[0].result!=='ready')return null;
   const again=await hotelBounded(api.tabs.get(id),2000,controller.signal);
   return again.pendingUrl||again.url!==tab.url?null:{documentId:rows[0].documentId,href:tab.url};
  }catch(error){if(error instanceof HotelFlowError&&error.reason!=='site-changed')throw error;return null;}
 };
 const same=(a:HotelActivationPin|null,b:HotelActivationPin|null)=>!!a&&!!b&&a.documentId===b.documentId&&a.href===b.href;
 const inspect=async(id:number)=>{
  const state=await tabs.inspect(id);
  if(state.state==='challenge'||state.state==='access-denied'||state.state==='site-changed'||state.state==='network-error')stop(state.state,state.stage??null);
  return state;
 };
 // The existing reader proves the bound account between two equal pins.
 // Initially a replacement is read again; later (`fixed`) it stops.
 const verify=async(id:number,end:number,fixed?:HotelActivationPin):Promise<HotelActivationPin>=>{
  let stage:HotelAccountStage|null=null;
  for(;;){
   if(Date.now()>=end)stop('timeout',stage);
   const before=await readPin(id);
   if(fixed&&!same(before,fixed))stop('site-changed','document-changing');
   const state=await inspect(id);
   if(state.state==='signed-out')stop('signed-out-before');
   if(state.state==='authenticated'){
    const proof=await hotelAccountProof(request.expected.salt,state.identity);
    if(proof.identityDigest!==request.expected.identityDigest)stop('identity-mismatch');
    const after=await readPin(id);
    if(same(before,after))return after!;
    if(fixed)stop('site-changed','document-changing');
    continue;
   }
   if(state.state==='pending')stage=state.stage;
   await hotelPause(250,controller.signal);
  }
 };
 // One injection into the pinned document; the reply must come from that document.
 const page=async(id:number,pin:HotelActivationPin,mode:HiltonSignOutPageMode,ms:number):Promise<HiltonSignOutPageResult>=>{
  const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:hiltonSignOutPage,args:[pin.href,mode]}),ms,controller.signal);
  const row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==pin.documentId||!validHiltonSignOutPageResult(row.result,mode))stop('site-changed','document-discovery');
  if(row!.result!.state==='site-changed')stop('site-changed','document-changing');
  return row!.result!;
 };
 // Read-only: the tab is idle (no pending URL, load complete) at the same URL on
 // two consecutive reads. A navigation in progress is waited for, never replaced.
 const settled=async(id:number,end:number):Promise<boolean>=>{
  await hotelPause(settleMinimum,controller.signal);
  let previous:string|undefined;
  while(Date.now()<end){
   const tab=await hotelBounded(api.tabs.get(id),2000,controller.signal);
   const idle=!tab.pendingUrl&&tab.status==='complete'&&!!tab.url&&tab.url!=='about:blank';
   if(idle&&previous===tab.url)return true;
   previous=idle?tab.url:undefined;
   await hotelPause(500,controller.signal);
  }
  return false;
 };
 try{
  await hotelBounded(tabs.initialize(),6000,controller.signal);
  const id=await hotelBounded(tabs.open('home'),8000,controller.signal);
  const verifyEnd=Math.min(deadline-settleMs-confirmMs,Date.now()+verifyMs);
  let pin=await verify(id,verifyEnd);
  if(request.mode==='inspect')result=classified('inspected',await page(id,pin,'inspect',4000));
  else{
   const prepared=await page(id,pin,'expand',6000),expanded=prepared.state==='expanded';
   if(prepared.control!=='one')result=classified(expanded?'expanded-control-unavailable':'control-unavailable',prepared);
   else{
    // Same pinned document and the same bound account, immediately before the one click.
    pin=await verify(id,Math.min(deadline-settleMs-confirmMs,Date.now()+defaultReverifyMs),pin);
    action='possible';
    const final=await page(id,pin,'click',4000);
    if(final.state!=='clicked'){action='none';result=classified(expanded?'expanded-control-unavailable':'control-unavailable',final);}
    else{
     action='clicked';
     if(!await settled(id,Math.min(deadline-confirmMs,Date.now()+settleMs)))result=emptyHiltonPrepareResult('sign-out-unconfirmed',action,'document-changing');
     else{
      // One fresh home read; only the existing reader may confirm.
      await tabs.navigate(id,'home');
      const confirmEnd=Math.min(deadline,Date.now()+confirmMs);let lastStage:HotelAccountStage|null=null;
      while(Date.now()<confirmEnd){
       let state;try{state=await inspect(id);}catch(error){
        // The site may still redirect after logout: keep reading, never acting.
        const changed=error instanceof PrepareStop&&error.status==='site-changed'||error instanceof HotelFlowError&&error.reason==='site-changed';
        if(changed){lastStage=error instanceof PrepareStop?error.stage:(error as HotelFlowError).stage??null;await hotelPause(350,controller.signal);continue;}throw error;
       }
       if(state.state==='signed-out'){result=emptyHiltonPrepareResult('signed-out',action);break;}
       lastStage=state.state==='pending'?state.stage:null;
       await hotelPause(350,controller.signal);
      }
      result??=emptyHiltonPrepareResult('sign-out-unconfirmed',action,lastStage);
     }
    }
   }
  }
 }catch(error){
  result=error instanceof PrepareStop?emptyHiltonPrepareResult(error.status,action,error.stage):emptyHiltonPrepareResult(signal.aborted?'cancelled':Date.now()>=deadline||controller.signal.aborted?'timeout':error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout','network-error'].includes(error.reason)?error.reason as HiltonPrepareStatus:'site-changed',action,error instanceof HotelFlowError?error.stage??null:null);
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close(cleanupMs).catch(()=>false);
 // Cleanup failure and invalid results never lower a possible or proven click.
 if(!cleanupComplete)result=emptyHiltonPrepareResult('cleanup-failed',action);
 if(!validHiltonPrepareResult(result,request))result=emptyHiltonPrepareResult(cleanupComplete?'site-changed':'cleanup-failed',action);
 return {result,cleanupComplete};
}
