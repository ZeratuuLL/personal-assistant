import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HotelMessageListener} from './tabs.js';
import {hotelAccountProof} from './proof.js';
import type {HotelAccountStage} from './protocol.js';
import {hiltonRecoveryPage,type HiltonRecoveryPageState} from './recovery-page.js';
import {hiltonRecoveryObserver,hiltonRecoveryBridge,type HiltonRecoveryObservation} from './recovery-observer.js';
import {clearRecoveryCredential,validHiltonRecoveryRequest,recoveryHumanTimeoutMs,type HiltonRecoveryRequest,type HiltonRecoveryResult,type HiltonRecoveryProgress,type HiltonRecoveryPhase} from './recovery-protocol.js';

// Independent allowances, all reserved before either credential field is filled.
export const hiltonRecoveryBudget={submission:3000,observation:12000,navigation:8000,proof:18000,cleanup:8000} as const;
const fillBudget=Object.values(hiltonRecoveryBudget).reduce((sum,n)=>sum+n,0);
type RecoveryTabs=Pick<HotelTabs,'initialize'|'open'|'inspect'|'recoveryDocument'|'freshLoginDocument'|'show'|'close'>;
export interface HiltonRecoveryDependencies {
 now:()=>number;pause:(ms:number,signal:AbortSignal)=>Promise<void>;
 tabs:(api:HotelBrowserApi,signal:AbortSignal)=>RecoveryTabs;
}
const defaults:HiltonRecoveryDependencies={now:Date.now,pause:hotelPause,tabs:(api,signal)=>new HotelTabs(api,signal)};

export async function performHiltonRecovery(request:HiltonRecoveryRequest,api:HotelBrowserApi,signal:AbortSignal,notify:(event:HiltonRecoveryProgress)=>void=()=>{},dependencies:HiltonRecoveryDependencies=defaults):Promise<{result:HiltonRecoveryResult;cleanupComplete:boolean}> {
 if(!validHiltonRecoveryRequest(request)){clearRecoveryCredential(request);return {result:{status:'site-changed'},cleanupComplete:true};}
 const {now,pause}=dependencies,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const automaticEnd=now()+request.automaticTimeoutMs;
 let workEnd=automaticEnd-hiltonRecoveryBudget.cleanup,timedOut=false,submittedOnce=false;
 let phase:HiltonRecoveryPhase='initialization',stage:HotelAccountStage|undefined;
 const at=(next:HiltonRecoveryPhase)=>{phase=next;stage=undefined;};
 let timer:ReturnType<typeof setTimeout>|undefined;
 const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>{timedOut=true;controller.abort();},Math.max(1,workEnd-now()));};arm();
 const tabs=dependencies.tabs(api,controller.signal);
 let tab:number|undefined,documentId:string|undefined,observing=false;
 let observed:HiltonRecoveryObservation='pending';
 const key=[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
 let result:HiltonRecoveryResult={status:'unknown-page'};
 const check=()=>{if(signal.aborted||controller.signal.aborted)throw new HotelFlowError(timedOut?'timeout':'cancelled');if(now()>=workEnd)throw new HotelFlowError('timeout');};
 const bounded=<T>(operation:Promise<T>,ms:number)=>hotelBounded(operation,Math.min(ms,workEnd-now()),controller.signal);
 const listener:HotelMessageListener=(message,sender)=>{
  if(!observing||!message||typeof message!=='object'||Array.isArray(message)||sender.id!==api.runtime.id||sender.tab?.id!==tab||sender.frameId!==0||sender.documentId!==documentId||sender.origin!=='https://www.hilton.com')return;
  let url:URL;try{url=new URL(sender.url??'');}catch{return;}if(url.origin!=='https://www.hilton.com')return;
  const value=message as Record<string,unknown>;
  if(Object.keys(value).sort().join(',')!=='key,state,type'||value.type!=='hotel-hilton-recovery-observation-v1'||value.key!==key||!['accepted','challenge','credential-rejected','access-denied','unknown-page'].includes(String(value.state)))return;
  // A duplicate conflicting observation cannot replace a known outcome with a
  // more permissive one. Account proof remains independently required.
  observed=observed==='pending'?value.state as HiltonRecoveryObservation:observed===value.state?observed:'unknown-page';
 };
 api.runtime.onMessage.addListener(listener);
 async function page(action:'inspect'|'fill-submit'|'clear',doc:string):Promise<HiltonRecoveryPageState>{
  check();if(await bounded(tabs.recoveryDocument(tab!,doc),6500)!==doc)throw new HotelFlowError('site-changed');
  check();
  if(action==='fill-submit'&&automaticEnd-now()<fillBudget)return 'unknown-page';
  // Chrome serializes these args at executeScript entry. Clear our copy as soon
  // as transmission starts; no credential remains in the asynchronous flow.
  let pending:ReturnType<HotelBrowserApi['scripting']['executeScript']>;
  try{pending=api.scripting.executeScript({target:{tabId:tab!,documentIds:[doc]},injectImmediately:true,world:'ISOLATED',func:hiltonRecoveryPage,args:action==='fill-submit'?[action,request.credential]:[action]});}
  finally{if(action==='fill-submit')clearRecoveryCredential(request);}
  const found=await bounded(pending,hiltonRecoveryBudget.submission);
  check();if(found.length!==1||found[0]?.documentId!==doc||!['ready','submitted','challenge','access-denied','unknown-page'].includes(String(found[0].result)))return 'unknown-page';
  return found[0].result as HiltonRecoveryPageState;
 }
 async function observer(action:'install'|'read'|'stop',doc:string):Promise<HiltonRecoveryObservation>{
  check();if(await bounded(tabs.recoveryDocument(tab!,doc,action==='install'),6500)!==doc)throw new HotelFlowError('site-changed');
  const found=await bounded(api.scripting.executeScript({target:{tabId:tab!,documentIds:[doc]},injectImmediately:true,world:'MAIN',func:hiltonRecoveryObserver,args:[action,key]}),2500);
  if(found.length!==1||found[0]?.documentId!==doc||!['installed','pending','accepted','challenge','credential-rejected','access-denied','unknown-page'].includes(String(found[0].result)))return 'unknown-page';
  return found[0].result as HiltonRecoveryObservation;
 }
 async function bridge(doc:string):Promise<boolean>{
  const found=await bounded(api.scripting.executeScript({target:{tabId:tab!,documentIds:[doc]},injectImmediately:true,world:'ISOLATED',func:hiltonRecoveryBridge,args:['install',key]}),2500);
  return found.length===1&&found[0]?.documentId===doc&&found[0].result==='installed';
 }
 async function verified(doc:string,humanCheck=false):Promise<HiltonRecoveryResult|null>{
  const state=await bounded(tabs.inspect(tab!,{human:humanCheck}),hiltonRecoveryBudget.proof);
  stage=state.state==='authenticated'?undefined:state.stage;
  check();if(await bounded(tabs.recoveryDocument(tab!,doc,false),6500)!==doc)throw new HotelFlowError('site-changed');
  if(state.state==='authenticated'){
   const proof=await hotelAccountProof(request.expected.salt,state.identity);
   return proof.identityDigest===request.expected.identityDigest?{status:'authenticated',proof}:{status:'identity-mismatch'};
  }
  if(state.state==='signed-out')return humanCheck?null:{status:'signed-out'};
  if(state.state==='pending')return null;
  return {status:state.state};
 }
 async function humanCompletion():Promise<HiltonRecoveryResult>{
  clearRecoveryCredential(request);check();at('verification');workEnd=now()+recoveryHumanTimeoutMs;arm();
  // Renew the host/helper deadline before any awaited page operation. The
  // genuine challenge is already known and no request credential remains.
  notify('verification-ready');
  // Best-effort removal of the site's remaining autofilled password uses only
  // the original pinned login document, never a human's newly entered fields.
  if(documentId&&submittedOnce){try{await page('clear',documentId);}catch{}}
  await bounded(tabs.show(tab!),12000);check();
  while(now()<workEnd){
   check();let doc:string|null;
   try{doc=await bounded(tabs.recoveryDocument(tab!,undefined,false),6500);}
   catch(error){if(error instanceof HotelFlowError&&error.stage==='origin-mismatch'){await pause(350,controller.signal);continue;}throw error;}
   if(doc){const answer=await verified(doc,true);if(answer)return answer;}
   await pause(350,controller.signal);
  }
  return {status:'timeout'};
 }
 try{
  if(request.automaticTimeoutMs<=hiltonRecoveryBudget.cleanup){result={status:signal.aborted?'cancelled':'budget-insufficient'};}
  else{
   check();
   await bounded(tabs.initialize(),10000);tab=await bounded(tabs.open('home'),10000);
   at('initial-account');
   const initialEnd=Math.min(workEnd,now()+18000);
   let recoverable=false;
   while(now()<initialEnd){
    check();const doc=await bounded(tabs.recoveryDocument(tab,undefined,false),6500);
    if(!doc){await pause(150,controller.signal);continue;}
    const state=await bounded(tabs.inspect(tab),Math.min(hiltonRecoveryBudget.proof,initialEnd-now()));
    stage=state.state==='authenticated'?undefined:state.stage;
    if(await bounded(tabs.recoveryDocument(tab,doc,false),6500)!==doc)throw new HotelFlowError('site-changed');
    if(state.state==='authenticated'){
     const proof=await hotelAccountProof(request.expected.salt,state.identity);result=proof.identityDigest===request.expected.identityDigest?{status:'authenticated',proof}:{status:'identity-mismatch'};break;
    }
    if(state.state==='signed-out'||state.state==='pending'&&state.stage==='native-session-missing'){documentId=doc;recoverable=true;break;}
    if(state.state!=='pending'){result={status:state.state};break;}
    if(!['document-changing','sdk-pending','native-config-pending'].includes(state.stage))break;
    await pause(150,controller.signal);
   }
   if(recoverable&&documentId){
    at('login-document');
    const form=await page('inspect',documentId);
    at('form');
    if(form==='challenge')result=await humanCompletion();
    else if(form==='access-denied')result={status:'access-denied'};
    else if(form==='ready'){
     if(automaticEnd-now()<fillBudget)result={status:'budget-insufficient'};
     else if(!await bridge(documentId)||await observer('install',documentId)!=='installed')result={status:'unknown-page'};
     else{
      observing=true;
      // Recheck after observer setup, then again after the final document pin.
      if(automaticEnd-now()<fillBudget)result={status:'budget-insufficient'};
      else{
       at('submission');
       const submitted=await page('fill-submit',documentId);
       if(submitted==='challenge')result=await humanCompletion();
       else if(submitted==='access-denied')result={status:'access-denied'};
       else if(submitted!=='submitted')result={status:automaticEnd-now()<fillBudget?'budget-insufficient':'unknown-page'};
       else{
        submittedOnce=true;at('response');
        const observationEnd=Math.min(workEnd,now()+hiltonRecoveryBudget.observation);
        while(now()<observationEnd&&observed==='pending'){
         check();
         try{const value=await bounded(observer('read',documentId),observationEnd-now());if(observed==='pending'&&value!=='installed')observed=value;}
         catch(error){if(observed==='pending')throw error;}
         if(observed==='pending')await pause(150,controller.signal);
        }
        if(observed==='challenge')result=await humanCompletion();
        else if(observed==='accepted'){
         at('fresh-document');
         const fresh=await bounded(tabs.freshLoginDocument(tab,documentId,now()+hiltonRecoveryBudget.navigation),hiltonRecoveryBudget.navigation);
         if(fresh===documentId)throw new HotelFlowError('site-changed');
         at('final-account');
         const proofEnd=Math.min(workEnd,now()+hiltonRecoveryBudget.proof);
         while(now()<proofEnd){
          const answer=await bounded(verified(fresh),proofEnd-now());if(answer){result=answer;break;}
          await pause(150,controller.signal);
         }
        }else if(observed==='credential-rejected'||observed==='access-denied')result={status:observed};
       }
      }
     }
    }
   }
  }
 }catch(error){if(error instanceof HotelFlowError&&error.stage)stage=error.stage;result={status:signal.aborted?'cancelled':timedOut||now()>=workEnd?'timeout':error instanceof HotelFlowError?error.reason:'unknown-page'};}
 finally{
  clearRecoveryCredential(request);observing=false;clearTimeout(timer);signal.removeEventListener('abort',abort);api.runtime.onMessage.removeListener(listener);controller.abort();
  // Closing the owned document removes both observers and any site input state.
  // Cleanup remains bounded even after cancellation or the human window ends.
 }
 const cleanupComplete=await tabs.close(hiltonRecoveryBudget.cleanup).catch(()=>false);
 if(result.status!=='authenticated')result={...result,phase,...(stage&&(['initial-account','final-account','verification'] as HiltonRecoveryPhase[]).includes(phase)?{stage}:{})};
 return {result:cleanupComplete?result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete};
}
