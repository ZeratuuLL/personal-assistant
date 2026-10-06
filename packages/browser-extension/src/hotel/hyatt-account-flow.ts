import {performHyattManualAccount} from './hyatt-manual-account-flow.js';
import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from './tabs.js';
import {hyattPublicResultsUrl} from './hyatt-public-query.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
import {hyattAccountPage,validHyattAccountPageResult,hyattAccountReasonStage,hyattAccountReasonRetry,hyattAccountAnomalyDelayMs} from './hyatt-account-page.js';
import {hyattAccountUrl,hyattAccountSignInUrl,hyattAccountRoute,validHyattAccountRequest,type HyattAccountRequest,type HyattAccountCheckResult,type HyattAccountProgress,manualHyattAccountRequest} from './hyatt-account-protocol.js';

export {hyattAccountUrl};
class HyattAccountFailure extends Error {constructor(readonly result:HyattAccountCheckResult){super(result.status);}}
const placeholder=(now:number)=>{const date=(days:number)=>new Date(now+days*86400000).toISOString().slice(0,10);return {destination:'Miami',checkIn:date(1),checkOut:date(2),adults:1} as const;};

// A check owns a new inactive tab on the account overview and two member-profile
// reads of one pinned document. The serialized page function returns only salted
// digests; this flow never receives or logs the underlying Hyatt identifier. The
// exact sign-in route the overview redirects to is pinned the same way; there only
// two explicit `profile: null` reads are signed-out, and an account is a conflict.
export async function performHyattAccountCheck(request:HyattAccountRequest,api:HotelBrowserApi,signal:AbortSignal,onProgress?:(event:HyattAccountProgress)=>void):Promise<{result:HyattAccountCheckResult;cleanupComplete:boolean}> {
 if(!validHyattAccountRequest(request))return {result:{status:'site-changed',stage:'invalid-request'},cleanupComplete:true};
 if(manualHyattAccountRequest(request))return performHyattManualAccount(request,api,signal,onProgress);
 const deadline=Date.now()+60000,controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,60000);
 // `sawReady` records any ready reader result, even one whose post-read pin failed.
 let owner:HotelTabs|undefined,id:number|undefined,navigated=false,sawReady=false,result:HyattAccountCheckResult={status:'network-error'};
 const check=(end=deadline)=>{if(signal.aborted)throw new HyattAccountFailure({status:'cancelled'});if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new HyattAccountFailure({status:'timeout'});};
 const read=async<T>(operation:()=>Promise<T>,budget:number,end=deadline):Promise<T>=>{check(end);const limit=Math.min(end,deadline,Date.now()+budget)-Date.now();if(limit<=0)throw new HyattAccountFailure({status:'timeout'});const value=await hotelBounded(operation(),limit,controller.signal);check(Math.min(end,deadline));return value;};
 const pause=async(ms:number,end=deadline)=>{check(end);let timer:ReturnType<typeof setTimeout>|undefined;try{await hotelBounded(new Promise<void>(resolve=>{timer=setTimeout(resolve,Math.min(ms,Math.max(1,end-Date.now())));}),ms+1000,controller.signal);}finally{clearTimeout(timer);}check(end);};
 type Pin={href:string;documentId:string};
 const tab=async(end:number)=>{const value=await read(()=>api.tabs.get(id!),2000,end);if(!value||value.id!==id)throw new HyattAccountFailure({status:'site-changed',stage:'tab-changed'});return value;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl||!before.url||before.url==='about:blank'){if(original)throw new HyattAccountFailure({status:'site-changed',stage:'document-changed'});return null;}
  // Only the exact overview and exact sign-in routes are pinned; any other route
  // keeps the existing route-changed failure.
  const route=hyattAccountRoute(before.url);
  if(!route||original&&before.url!==original.href)throw new HyattAccountFailure({status:'site-changed',stage:'route-changed'});
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[before.url!]}),2500,end),row=rows.length===1?rows[0]:undefined;
  if(typeof row?.documentId!=='string'||!row.documentId||!['ready','loading'].includes(String(row.result)))throw new HyattAccountFailure({status:'site-changed',stage:'document-unavailable'});
  if(original&&row.documentId!==original.documentId)throw new HyattAccountFailure({status:'site-changed',stage:'document-changed'});
  const after=await tab(end);if(after.pendingUrl||after.url!==before.url||row.result!=='ready'){if(original)throw new HyattAccountFailure({status:'site-changed',stage:'document-changed'});return null;}
  return {href:before.url!,documentId:row.documentId};
 };
 const identity=async(original:Pin,end:number)=>{
  const salt=request.action==='attach'?request.salt:request.expected.salt;
  await pin(original,end);const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original.documentId]},injectImmediately:true,world:'MAIN',func:hyattAccountPage,args:[original.href,salt,hyattAccountRoute(original.href)!]}),8000,end),row=rows.length===1?rows[0]:undefined;
  if(row?.documentId!==original.documentId||!validHyattAccountPageResult(row.result))throw new HyattAccountFailure({status:'site-changed',stage:'identity-invalid'});
  if(row.result.state==='ready')sawReady=true;
  await pin(original,end);return row.result;
 };
 // Two equal consecutive pins of one committed allowed document.
 const settle=async(end:number):Promise<Pin>=>{
  let previous:Pin|null=null;
  while(Date.now()<end){const current=await pin(undefined,end);if(current&&previous&&current.href===previous.href&&current.documentId===previous.documentId)return current;previous=current;await pause(250,end);}
  throw new HyattAccountFailure({status:'timeout'});
 };
 try{
  const query=placeholder(Date.now());
  // Reuse HotelTabs' audited inactive-tab ownership and descendant cleanup.
  // Its sole generated URL is translated locally to the fixed account route.
  const tabs:HotelBrowserApi['tabs']={onCreated:api.tabs.onCreated,create:options=>api.tabs.create(options),query:options=>api.tabs.query(options),get:tabId=>api.tabs.get(tabId),remove:tabId=>api.tabs.remove(tabId),update:(tabId,options)=>{
   check();if(navigated||Object.keys(options).length!==1||options.url!==hyattPublicResultsUrl(query))throw new HyattAccountFailure({status:'site-changed',stage:'route-changed'});navigated=true;return api.tabs.update(tabId,{url:hyattAccountUrl});
  }};
  owner=new HotelTabs({permissions:api.permissions,windows:api.windows,tabs,scripting:api.scripting,runtime:api.runtime},controller.signal,'hyatt');
  await read(()=>owner!.initialize(),6000);id=await read(()=>owner!.openHyattResults(query),8000);
  let original=await settle(Math.min(deadline,Date.now()+12000));
  // Require two stable member-profile observations, including signed-out, in one
  // pinned document before deciding the next authentication tier. All reads are
  // pinned and within one fixed budget.
  const identityEnd=Math.min(deadline-6000,Date.now()+20000);
  // v12: `anomalyUsed` is this pinned document's one extra member-profile read
  // after a response anomaly; it resets only with the one re-settled document.
  let previousIdentity:Awaited<ReturnType<typeof identity>>|undefined,lastStage='account-document-unrecognized',resettled=false,anomalyUsed=false;
  // Exhausting the identity window reports the last observed stage, not timeout.
  const exhausted=(error:unknown)=>!signal.aborted&&!controller.signal.aborted&&Date.now()>=identityEnd&&Date.now()<deadline&&(error instanceof HotelFlowError&&error.reason==='timeout'||error instanceof HyattAccountFailure&&error.result.status==='timeout')?new HyattAccountFailure({status:'site-changed',stage:lastStage}):error;
  while(Date.now()<identityEnd){
   let current:Awaited<ReturnType<typeof identity>>;
   try{current=await identity(original,identityEnd);}
   catch(error){
    // The overview layout may itself move the tab to the exact sign-in route
    // after the first pin. That one transition is re-settled once, and only if no
    // ready identity was ever observed (a ready account leaving the overview
    // fails closed); the sign-in document then needs its own two reads. Anything
    // else fails as before.
    const moved=error instanceof HyattAccountFailure&&error.result.status==='site-changed'&&['route-changed','document-changed'].includes(String(error.result.stage));
    if(moved&&!resettled&&!sawReady&&original.href===hyattAccountUrl){
     resettled=true;let next:Pin;try{next=await settle(identityEnd);}catch(settleError){throw exhausted(settleError);}
     if(next.href!==hyattAccountSignInUrl)throw error;original=next;previousIdentity=undefined;anomalyUsed=false;continue;
    }
    throw exhausted(error);
   }
   if(current.state==='challenge')throw new HyattAccountFailure({status:'challenge'});
   if(current.state==='access-denied')throw new HyattAccountFailure({status:'access-denied'});
   if(previousIdentity?.state==='ready'&&(current.state!=='ready'||current.candidates[0]!==previousIdentity.candidates[0]))throw new HyattAccountFailure({status:'site-changed',stage:'identity-unstable'});
   if(current.state==='ready'&&current.candidates.length>1)throw new HyattAccountFailure({status:'site-changed',stage:'identity-ambiguous'});
   const recognized=current.state==='signed-out'||current.state==='ready'&&current.candidates.length===1;
   if(recognized&&previousIdentity&&previousIdentity.state===current.state&&previousIdentity.candidates[0]===current.candidates[0]){
    if(current.state==='signed-out')throw new HyattAccountFailure({status:'signed-out'});
    result=request.action==='attach'?{status:'authenticated',proof:{salt:request.salt,identityDigest:current.candidates[0]!}}:current.candidates[0]===request.expected.identityDigest?{status:'authenticated',proof:{...request.expected}}:{status:'identity-mismatch'};
    break;
   }
   lastStage=recognized?'identity-unconfirmed':current.state==='ready'?'account-labels-missing':hyattAccountReasonStage(current.reason);
   // v12: an explicit HTTP refusal or definite response ends this check after its
   // one GET; a response anomaly (or a ready read without one identity) gets at
   // most one more GET, at least 3 s later. Neither is signed-out.
   const retry=recognized?'retry':current.state==='ready'?'once':hyattAccountReasonRetry(current.reason);
   if(retry==='stop'||retry==='once'&&anomalyUsed)throw new HyattAccountFailure({status:'site-changed',stage:lastStage});
   if(retry==='once')anomalyUsed=true;
   previousIdentity=recognized?current:undefined;
   const delay=recognized?3000:retry==='once'?hyattAccountAnomalyDelayMs:250;
   if(identityEnd-Date.now()<=delay)throw new HyattAccountFailure({status:'site-changed',stage:lastStage});
   await pause(delay,identityEnd);
  }
  if(result.status==='network-error')throw new HyattAccountFailure({status:'site-changed',stage:lastStage});
 }catch(error){result=error instanceof HyattAccountFailure?error.result:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?{status:error.reason as 'permission-required'|'browser-required'|'cancelled'|'timeout'}:{status:'network-error'};}
 finally{
  clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();
  const cleanupComplete=owner?await owner.close(10000):true;
  if(!cleanupComplete)result={status:'cleanup-failed'};
  return {result,cleanupComplete};
 }
}
