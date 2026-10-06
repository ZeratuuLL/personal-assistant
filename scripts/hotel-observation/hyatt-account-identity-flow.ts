import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {hyattPublicResultsUrl} from '../../packages/browser-extension/src/hotel/hyatt-public-query.js';
import {hyattNativeResultDocument} from '../../packages/browser-extension/src/hotel/hyatt-native-result-document.js';
import {hyattAccountIdentityPage,validHyattAccountIdentityPageResult} from './hyatt-account-identity-page.js';
import {hyattAccountIdentityUrl,validHyattAccountIdentityRequest,type HyattAccountIdentityRequest,type HyattAccountIdentityResult,type HyattAccountIdentityOutcome} from './hyatt-account-identity-protocol.js';

class IdentityFailure extends Error {constructor(readonly outcome:HyattAccountIdentityOutcome){super(outcome);}}

function placeholderQuery(now:number){
 const date=(offset:number)=>new Date(now+offset*86400000).toISOString().slice(0,10);
 return {destination:'Miami',checkIn:date(1),checkOut:date(2),adults:1} as const;
}

export async function performHyattAccountIdentity(request:HyattAccountIdentityRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<HyattAccountIdentityResult> {
 if(!validHyattAccountIdentityRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,60000);
 const result:HyattAccountIdentityResult={kind:'hyatt-account-identity-v1',source:'hyatt',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,settleObservation:'none',firstCandidateCount:0,secondCandidateCount:0,proofs:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined,navigated=false;
 const check=(end=deadline)=>{if(signal.aborted)throw new IdentityFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new IdentityFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,budget:number,end=deadline):Promise<T>=>{check(end);const operationEnd=Math.min(end,deadline,Date.now()+budget),limit=operationEnd-Date.now();if(limit<=0)throw new IdentityFailure('timeout');const value=await hotelBounded(operation(),limit,controller.signal);check(operationEnd);return value;};
 const pause=async(milliseconds:number,end=deadline)=>{check(end);let timer:ReturnType<typeof setTimeout>|undefined;const delay=Math.min(milliseconds,Math.max(1,end-Date.now()));try{await hotelBounded(new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);}),delay+1000,controller.signal);}finally{clearTimeout(timer);}if(signal.aborted)throw new IdentityFailure('cancelled');if(controller.signal.aborted)throw new IdentityFailure('timeout');};
 type Pin={href:string;documentId:string};
 const tab=async(end:number)=>{const value=await read(()=>api.tabs.get(id!),2000,end);if(!value||value.id!==id)throw new IdentityFailure('context-changed');return value;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl){result.settleObservation='pending';if(original)throw new IdentityFailure('context-changed');return null;}
  if(!before.url||before.url==='about:blank'){result.settleObservation='blank';if(original)throw new IdentityFailure('context-changed');return null;}
  if(before.url!==hyattAccountIdentityUrl||original&&before.url!==original.href){try{result.settleObservation=new URL(before.url).origin==='https://www.hyatt.com'?'same-origin-other':'other-origin';}catch{result.settleObservation='other-origin';}throw new IdentityFailure('context-changed');}
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[hyattAccountIdentityUrl]}),2500,end);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(typeof row?.documentId!=='string'||!row.documentId||!['ready','loading'].includes(String(row.result))){result.settleObservation='script-unavailable';throw new IdentityFailure('context-changed');}
  if(original&&row.documentId!==original.documentId)throw new IdentityFailure('context-changed');
  result.settleObservation=row.result==='ready'?'exact-ready':'exact-loading';
  const after=await tab(end);if(after.pendingUrl||after.url!==before.url||row.result!=='ready'){if(original)throw new IdentityFailure('context-changed');return null;}
  return {href:hyattAccountIdentityUrl,documentId:row.documentId};
 };
 const readIdentity=async(original:Pin,end:number)=>{
  await pin(original,end);
  const budget=Math.min(8000,end-Date.now());if(budget<3000)throw new IdentityFailure('timeout');
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original.documentId]},injectImmediately:true,world:'ISOLATED',func:hyattAccountIdentityPage,args:[hyattAccountIdentityUrl,request.salt]}),budget,end);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(row?.documentId!==original.documentId)throw new IdentityFailure('context-changed');
  const value=row.result;
  if(!validHyattAccountIdentityPageResult(value))throw new IdentityFailure('invalid-response');
  await pin(original,end);return value;
 };
 try{
  // HotelTabs owns the inactive about:blank tab lifecycle. A fresh, always-valid
  // placeholder search URL is translated locally to the fixed account route;
  // neither the placeholder destination nor its dates reach Chrome.
  const query=placeholderQuery(started);
  // Reuse HotelTabs' unchanged blank ownership/pending-creation lifecycle. Its
  // one generated, fixed search update is translated before reaching Chrome;
  // this adapter permits no other update and never visits the search route.
  const tabs:HotelBrowserApi['tabs']={onCreated:api.tabs.onCreated,create:options=>api.tabs.create(options),query:options=>api.tabs.query(options),get:tabId=>api.tabs.get(tabId),remove:tabId=>api.tabs.remove(tabId),update:(tabId,options)=>{
   check();if(navigated||Object.keys(options).length!==1||options.url!==hyattPublicResultsUrl(query))throw new IdentityFailure('context-changed');
   navigated=true;return api.tabs.update(tabId,{url:hyattAccountIdentityUrl});
  }};
  owner=new HotelTabs({permissions:api.permissions,windows:api.windows,tabs,scripting:api.scripting,runtime:api.runtime},controller.signal,'hyatt');
  await read(()=>owner!.initialize(),6000);result.stage='navigation';id=await read(()=>owner!.openHyattResults(query),8000);
  result.stage='settle';const settleEnd=Math.min(deadline,Date.now()+12000);let previous:Pin|null=null,original:Pin|null=null;
  while(Date.now()<settleEnd){const found=await pin(undefined,settleEnd);if(found&&previous&&found.href===previous.href&&found.documentId===previous.documentId){original=found;break;}previous=found;await pause(250,settleEnd);}
  if(!original)throw new IdentityFailure('timeout');
  result.stage='first-read';const first=await readIdentity(original,deadline-15000);
  if(first.state==='signed-out')throw new IdentityFailure('signed-out');
  if(first.state==='challenge')throw new IdentityFailure('challenge');
  if(first.state==='access-denied')throw new IdentityFailure('access-denied');
  if(first.state!=='ready')throw new IdentityFailure('context-changed');
  result.firstCandidateCount=Math.min(8,first.candidates.length);
  if(first.candidates.length===0)throw new IdentityFailure('unavailable');
  if(first.candidates.length>1)throw new IdentityFailure('ambiguous');
  result.stage='wait';await pause(3000,deadline-6000);
  result.stage='second-read';const second=await readIdentity(original,deadline-2000);
  if(second.state==='signed-out')throw new IdentityFailure('signed-out');
  if(second.state==='challenge')throw new IdentityFailure('challenge');
  if(second.state==='access-denied')throw new IdentityFailure('access-denied');
  if(second.state!=='ready')throw new IdentityFailure('context-changed');
  result.secondCandidateCount=Math.min(8,second.candidates.length);
  if(second.candidates.length===0)throw new IdentityFailure('unavailable');
  if(second.candidates.length>1||second.candidates[0]!==first.candidates[0])throw new IdentityFailure('ambiguous');
  result.proofs=[{salt:request.salt,identityDigest:second.candidates[0]!}];result.outcome='stable-unique';
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof IdentityFailure?error.outcome:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as HyattAccountIdentityOutcome:'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';result.proofs=[];result.firstCandidateCount=0;result.secondCandidateCount=0;}
 else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';result.proofs=[];}
 else if(['stable-unique','signed-out','access-denied','challenge','unavailable','ambiguous'].includes(result.outcome))result.stage='complete';
 if(result.outcome!=='stable-unique')result.proofs=[];
 result.elapsedMs=Math.min(70000,Math.max(0,Math.round(Date.now()-started)));return result;
}
