import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from './tabs.js';
import {hyattPublicResultsUrl} from './hyatt-public-query.js';
import {hyattTraditionalLoginUrl} from './hyatt-recovery-protocol.js';
import {performHyattAccountCheck} from './hyatt-account-flow.js';
import {hyattAccountHumanTimeoutMs,type HyattAccountManualRequest,type HyattAccountCheckResult,type HyattAccountProgress} from './hyatt-account-protocol.js';

class ManualFailure extends Error {constructor(readonly result:HyattAccountCheckResult){super(result.status);}}
// Keep the active human login/challenge tab untouched. Finite inactive account
// probes establish completion without inferring it from a redirect or logo URL.
export async function performHyattManualAccount(request:HyattAccountManualRequest,api:HotelBrowserApi,signal:AbortSignal,onProgress?:(event:HyattAccountProgress)=>void):Promise<{result:HyattAccountCheckResult;cleanupComplete:boolean}>{
 const controller=new AbortController(),deadline=Date.now()+hyattAccountHumanTimeoutMs,abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,hyattAccountHumanTimeoutMs);
 let owner:HotelTabs|undefined,id:number|undefined,result:HyattAccountCheckResult={status:'timeout'},initialNavigation=false;
 const salt=request.action==='manual-attach'?request.salt:request.expected.salt;
 const check=()=>{if(signal.aborted)throw new ManualFailure({status:'cancelled'});if(controller.signal.aborted||Date.now()>=deadline)throw new ManualFailure({status:'timeout'});};
 const bounded=async<T>(operation:()=>Promise<T>,ms:number):Promise<T>=>{check();const value=await hotelBounded(operation(),Math.min(ms,Math.max(1,deadline-Date.now())),controller.signal);check();return value;};
 const pause=async()=>{let timer:ReturnType<typeof setTimeout>|undefined;try{await bounded(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,500);}),1500);}finally{clearTimeout(timer);}};
 const get=async()=>{let tab;try{tab=await bounded(()=>api.tabs.get(id!),2000);}catch(error){check();if(error instanceof HotelFlowError&&error.reason==='timeout')throw error;throw new ManualFailure({status:'cancelled'});}if(!tab||tab.id!==id)throw new ManualFailure({status:'cancelled'});return tab;};
 // Each existing proof operation has a 60s watchdog and 10s cleanup; retain a
 // further 10s for the active human tab. Check immediately before every dispatch.
 const requireProofBudget=(needed=80000)=>{check();if(deadline-Date.now()<needed)throw new ManualFailure({status:'timeout'});};
 try{
  const now=Date.now(),date=(days:number)=>new Date(now+days*86400000).toISOString().slice(0,10),query={destination:'Miami',checkIn:date(1),checkOut:date(2),adults:1};
  const tabs:HotelBrowserApi['tabs']={onCreated:api.tabs.onCreated,create:options=>api.tabs.create(options),query:options=>api.tabs.query(options),get:tabId=>api.tabs.get(tabId),remove:tabId=>api.tabs.remove(tabId),update:(tabId,options)=>{
   check();if(Object.keys(options).length===1&&options.active===true)return api.tabs.update(tabId,options);
   if(initialNavigation||Object.keys(options).length!==1||options.url!==hyattPublicResultsUrl(query))throw new ManualFailure({status:'site-changed',stage:'manual-route-changed'});
   initialNavigation=true;return api.tabs.update(tabId,{url:hyattTraditionalLoginUrl});
  }};
  owner=new HotelTabs({permissions:api.permissions,windows:api.windows,tabs,scripting:api.scripting,runtime:api.runtime},controller.signal,'hyatt');
  await bounded(()=>owner!.initialize(),6000);id=await bounded(()=>owner!.openHyattResults(query),8000);await bounded(()=>owner!.show(id!),12000);onProgress?.('login-required');
  let unavailableSince:number|undefined,nextProbe=Date.now()+30000,probes=0,initialProof:{salt:string;identityDigest:string}|undefined;
  while(Date.now()<deadline-150000&&probes<12){
   const tab=await get();
   if(!tab.url||tab.url==='about:blank'){
    unavailableSince??=Date.now();if(Date.now()-unavailableSince>=30000)throw new ManualFailure({status:'site-changed',stage:'manual-url-unavailable'});
    await pause();continue;
   }
   unavailableSince=undefined;
   let url:URL;try{url=new URL(tab.url);}catch{throw new ManualFailure({status:'site-changed',stage:'manual-route-changed'});}
   if(url.origin!=='https://www.hyatt.com'||url.username||url.password)throw new ManualFailure({status:'site-changed',stage:'manual-route-changed'});
   // Pending navigation gets time to settle but cannot reset an unreadable URL
   // deadline. No path on this active tab is interpreted as authenticated.
   if(tab.pendingUrl||Date.now()<nextProbe){await pause();continue;}
   requireProofBudget(150000);probes++;
   const first=await performHyattAccountCheck(request.action==='manual-attach'?{source:'hyatt',profile:request.profile,action:'attach',salt}:{source:'hyatt',profile:request.profile,action:'check',expected:request.expected},api,controller.signal);
   check();if(!first.cleanupComplete)throw new ManualFailure({status:'cleanup-failed'});
   if(first.result.status==='authenticated'){initialProof=first.result.proof;break;}
   if(first.result.status!=='signed-out')throw new ManualFailure(first.result);
   nextProbe=Date.now()+30000;
  }
  if(!initialProof)throw new ManualFailure({status:'timeout'});
  // Recheck the human tab after the inactive probe, including a navigation
  // grace period; an unreadable or closed tab cannot silently authorize success.
  let human=await get();const readableEnd=Date.now()+30000;
  while(!human.url||human.url==='about:blank'||human.pendingUrl){
   requireProofBudget();if(Date.now()>=readableEnd)throw new ManualFailure({status:'site-changed',stage:'manual-url-unavailable'});
   await pause();human=await get();
  }
  let humanURL:URL;try{humanURL=new URL(human.url);}catch{throw new ManualFailure({status:'site-changed',stage:'manual-route-changed'});}
  if(humanURL.origin!=='https://www.hyatt.com'||humanURL.username||humanURL.password)throw new ManualFailure({status:'site-changed',stage:'manual-route-changed'});
  requireProofBudget();
  const fresh=await performHyattAccountCheck({source:'hyatt',profile:request.profile,action:'check',expected:initialProof},api,controller.signal);
  check();result=fresh.cleanupComplete?fresh.result:{status:'cleanup-failed'};
 }catch(error){
  result=signal.aborted?{status:'cancelled'}:controller.signal.aborted?{status:'timeout'}:error instanceof ManualFailure?error.result:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?{status:error.reason as 'permission-required'|'browser-required'|'cancelled'|'timeout'}:{status:'network-error'};
 }finally{
  clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();
  const cleanupComplete=owner?await owner.close(10000):true;if(!cleanupComplete)result={status:'cleanup-failed'};
  return {result,cleanupComplete:cleanupComplete&&result.status!=='cleanup-failed'};
 }
}
