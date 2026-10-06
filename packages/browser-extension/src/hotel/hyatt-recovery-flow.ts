import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi} from './tabs.js';
import {hyattRecoveryPage,type HyattRecoveryPageState} from './hyatt-recovery-page.js';
import {clearHyattRecoveryCredential,hyattRecoveryHumanTimeoutMs,hyattTraditionalLoginUrl,validHyattRecoveryRequest,type HyattLoginPinReason,type HyattRecoveryPhase,type HyattRecoveryProgress,type HyattRecoveryRequest,type HyattRecoveryResult} from './hyatt-recovery-protocol.js';
import type {AccountProof} from './protocol.js';

export type HyattAccountInspection=
 |{state:'authenticated';proof:AccountProof}
 |{state:'signed-out'|'pending'|'challenge'|'access-denied'|'site-changed'|'network-error';stage?:string};
export interface HyattRecoveryPin {documentId:string;href:typeof hyattTraditionalLoginUrl}
export interface HyattRecoveryTabs {
 initialize():Promise<void>;
 openAccount():Promise<number>;
 inspect(id:number,expected:AccountProof,options?:{human?:boolean}):Promise<HyattAccountInspection>;
 navigateTraditional(id:number,url:typeof hyattTraditionalLoginUrl):Promise<void>;
 // `onReason` is an optional, diagnostics-only callback (see HotelTabs.hyattRecoveryPin).
 pinTraditional(id:number,expected?:HyattRecoveryPin,onReason?:(reason:HyattLoginPinReason)=>void):Promise<HyattRecoveryPin|null>;
 show(id:number):Promise<void>;
 close(timeoutMs:number):Promise<boolean>;
}
export interface HyattRecoveryDependencies {
 now:()=>number;
 pause:(ms:number,signal:AbortSignal)=>Promise<void>;
 tabs:(api:HotelBrowserApi,signal:AbortSignal)=>HyattRecoveryTabs;
}
export const hyattRecoveryBudget={initial:16000,form:12000,submission:4000,response:18000,proof:8000,cleanup:8000} as const;
const defaults:HyattRecoveryDependencies={now:Date.now,pause:hotelPause,tabs:(api,signal)=>{const tabs=new HotelTabs(api,signal,'hyatt');return {initialize:()=>tabs.initialize(),openAccount:()=>tabs.openHyattAccount(),inspect:(id,expected,options)=>tabs.inspectHyatt(id,expected,options),navigateTraditional:(id,url)=>tabs.navigateHyattTraditional(id,url),pinTraditional:(id,expected,onReason)=>tabs.hyattRecoveryPin(id,expected,onReason),show:id=>tabs.show(id),close:timeout=>tabs.close(timeout)};}};

// This provider flow owns one inactive tab, uses only Hyatt's exact traditional
// login route, submits the password once, and requires the expected identity.
// The credential worker arms durable replay suppression before dispatching it.
export async function performHyattRecovery(request:HyattRecoveryRequest,api:HotelBrowserApi,signal:AbortSignal,notify:(event:HyattRecoveryProgress)=>void=()=>{},dependencies:HyattRecoveryDependencies=defaults):Promise<{result:HyattRecoveryResult;cleanupComplete:boolean}> {
 if(!validHyattRecoveryRequest(request)){clearHyattRecoveryCredential(request);return {result:{status:'site-changed'},cleanupComplete:true};}
 const {now,pause}=dependencies,controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const automaticEnd=now()+request.automaticTimeoutMs,workEnd=automaticEnd-hyattRecoveryBudget.cleanup;
 let timer:ReturnType<typeof setTimeout>|undefined,timedOut=false,submitted=false,effectKnown=false,phase:HyattRecoveryPhase='initialization',stage:string|undefined,tab:number|undefined;
 let result:HyattRecoveryResult={status:'unknown-page'};
 const at=(next:HyattRecoveryPhase)=>{phase=next;stage=undefined;};
 const arm=(end:number)=>{clearTimeout(timer);timer=setTimeout(()=>{timedOut=true;controller.abort();},Math.max(1,end-now()));};arm(workEnd);
 const tabs=dependencies.tabs(api,controller.signal);
 const check=(end=workEnd)=>{if(signal.aborted||controller.signal.aborted)throw new HotelFlowError(timedOut?'timeout':'cancelled');if(now()>=end)throw new HotelFlowError('timeout');};
 const bounded=<T>(operation:Promise<T>,ms:number,end=workEnd)=>hotelBounded(operation,Math.max(1,Math.min(ms,end-now())),controller.signal);
 async function page(action:'inspect'|'fill-submit'|'clear',pin:HyattRecoveryPin):Promise<HyattRecoveryPageState>{
  check();const current=await bounded(tabs.pinTraditional(tab!,pin),3000);if(!current||current.documentId!==pin.documentId||current.href!==pin.href)throw new HotelFlowError('site-changed');
  let pending:ReturnType<HotelBrowserApi['scripting']['executeScript']>;
  try{pending=api.scripting.executeScript({target:{tabId:tab!,documentIds:[pin.documentId]},injectImmediately:true,world:'MAIN',func:hyattRecoveryPage,args:action==='fill-submit'?[action,request.credential]:[action]});}
  finally{if(action==='fill-submit')clearHyattRecoveryCredential(request);}
  const rows=await bounded(pending,hyattRecoveryBudget.submission),row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==pin.documentId||!['ready','submitted','challenge','credential-rejected','access-denied','unknown-page'].includes(String(row.result)))return 'unknown-page';
  if(action==='fill-submit'&&row.result==='submitted')submitted=true;
  return row.result as HyattRecoveryPageState;
 }
 async function verified(end:number,human=false):Promise<HyattRecoveryResult|null>{
  check(end);const state=await bounded(tabs.inspect(tab!,request.expected,{human}),hyattRecoveryBudget.proof,end);stage=state.state==='authenticated'?undefined:state.stage;
  if(state.state==='authenticated'){
   return state.proof.salt===request.expected.salt&&state.proof.identityDigest===request.expected.identityDigest?{status:'provisional-authenticated',proof:state.proof}:{status:'identity-mismatch'};
  }
  if(state.state==='challenge')return {status:'challenge'};
  if(state.state==='access-denied'||state.state==='site-changed'||state.state==='network-error')return {status:state.state};
  return null;
 }
 async function humanCompletion(pin?:HyattRecoveryPin):Promise<HyattRecoveryResult>{
  clearHyattRecoveryCredential(request);at('verification');const end=now()+hyattRecoveryHumanTimeoutMs;arm(end);notify('verification-ready');
  if(pin&&submitted){try{await page('clear',pin);}catch{}}
  await bounded(tabs.show(tab!),12000,end);
  while(now()<end){const answer=await verified(end,true);if(answer&&answer.status!=='challenge')return answer;await pause(350,controller.signal);}
  return {status:'timeout'};
 }
 try{
  if(request.automaticTimeoutMs<=hyattRecoveryBudget.cleanup+1000)result={status:'budget-insufficient'};
  else{
   await bounded(tabs.initialize(),8000);tab=await bounded(tabs.openAccount(),8000);
   at('initial-account');const initialEnd=Math.min(workEnd,now()+hyattRecoveryBudget.initial);let signedOut=false;
   while(now()<initialEnd){
    const answer=await verified(initialEnd);if(answer){result=answer.status==='challenge'?await humanCompletion():answer;break;}
    const state=await bounded(tabs.inspect(tab,request.expected),Math.min(4000,initialEnd-now()),initialEnd);stage=state.state==='authenticated'?undefined:state.stage;
    if(state.state==='signed-out'){signedOut=true;break;}
    if(state.state==='authenticated')continue;
    if(state.state!=='pending'){result={status:state.state,...(state.stage?{stage:state.stage}:{})};break;}
    await pause(200,controller.signal);
   }
   if(signedOut){
    at('login-document');await bounded(tabs.navigateTraditional(tab,hyattTraditionalLoginUrl),6000);const formEnd=Math.min(workEnd,now()+hyattRecoveryBudget.form);let pin:HyattRecoveryPin|undefined,shape:HyattRecoveryPageState='unknown-page';
    while(now()<formEnd){check(formEnd);pin=await bounded(tabs.pinTraditional(tab),3000,formEnd)??undefined;if(!pin){await pause(200,controller.signal);continue;}shape=await page('inspect',pin);if(shape!=='unknown-page')break;await pause(250,controller.signal);}
    at('form');
    if(shape==='challenge')result=await humanCompletion(pin);
    else if(shape==='access-denied'||shape==='credential-rejected')result={status:shape};
    else if(shape==='ready'&&pin){
     at('submission');const submission=await page('fill-submit',pin);
     if(submission==='challenge')result=await humanCompletion(pin);
     else if(submission==='access-denied'||submission==='credential-rejected')result={status:submission};
     else if(submission==='submitted'){
      at('response');const responseEnd=Math.min(workEnd,now()+hyattRecoveryBudget.response);
      while(now()<responseEnd){
       const answer=await verified(responseEnd);if(answer){effectKnown=true;result=answer.status==='challenge'?await humanCompletion(pin):answer;break;}
       const fresh=await bounded(tabs.pinTraditional(tab),3000,responseEnd);
       if(fresh){const observed=await page('inspect',fresh);if(observed==='credential-rejected'||observed==='access-denied'){effectKnown=true;result={status:observed};break;}if(observed==='challenge'){effectKnown=true;result=await humanCompletion(fresh);break;}}
       await pause(250,controller.signal);
      }
      if(!effectKnown&&result.status==='unknown-page')result={status:'password-effect-unknown'};
     }
    }
   }
  }
 }catch(error){
  const reason=error instanceof HotelFlowError&&['site-changed','network-error','browser-required','permission-required','cancelled','timeout'].includes(error.reason)?error.reason:'unknown-page';
  result=submitted&&!effectKnown?{status:'password-effect-unknown'}:{status:signal.aborted?'cancelled':timedOut||now()>=workEnd?'timeout':reason as 'site-changed'|'network-error'|'browser-required'|'permission-required'|'cancelled'|'timeout'|'unknown-page'};
 }
 finally{clearHyattRecoveryCredential(request);clearTimeout(timer);signal.removeEventListener('abort',abort);controller.abort();}
 const cleanupComplete=await tabs.close(hyattRecoveryBudget.cleanup).catch(()=>false);
 if(result.status!=='provisional-authenticated')result={...result,phase,...(stage?{stage}:{})};
 return {result:cleanupComplete?result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete};
}
