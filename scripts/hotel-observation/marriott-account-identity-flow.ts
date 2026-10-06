import {HotelTabs,HotelFlowError,hotelBounded,hotelEntryDocument,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {marriottAccountIdentityPage,validMarriottAccountIdentityPageResult} from './marriott-account-identity-page.js';
import {marriottAccountIdentityUrl,validMarriottAccountIdentityRequest,type MarriottAccountIdentityRequest,type MarriottAccountIdentityResult,type MarriottAccountIdentityOutcome} from './marriott-account-identity-protocol.js';

class IdentityFailure extends Error {constructor(readonly outcome:MarriottAccountIdentityOutcome){super(outcome);}}

export function marriottAccountPublicEntry(href:string):boolean {
 try{
  const url=new URL(href);
  if(url.origin!=='https://www.marriott.com'||url.username||url.password||url.search||url.hash)return false;
  return ['/','/default.mi'].includes(url.pathname)||/^\/[a-z]{2}[-_][a-z]{2}\/default\.mi$/i.test(url.pathname);
 }catch{return false;}
}

export async function performMarriottAccountIdentity(request:MarriottAccountIdentityRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<MarriottAccountIdentityResult> {
 if(!validMarriottAccountIdentityRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,60000);
 const result:MarriottAccountIdentityResult={kind:'marriott-account-identity-v1',source:'marriott',profile:request.profile,outcome:'network-error',stage:'initialize',elapsedMs:0,settleObservation:'none',proofs:[],cleanupComplete:false};
 let owner:HotelTabs|undefined,id:number|undefined;
 const check=(end=deadline)=>{if(signal.aborted)throw new IdentityFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new IdentityFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,budget:number,end=deadline):Promise<T>=>{check(end);const operationEnd=Math.min(end,deadline,Date.now()+budget),limit=operationEnd-Date.now();if(limit<=0)throw new IdentityFailure('timeout');const value=await hotelBounded(operation(),limit,controller.signal);check(operationEnd);return value;};
 const pause=async(milliseconds:number,end=deadline)=>{check(end);let timer:ReturnType<typeof setTimeout>|undefined;const delay=Math.min(milliseconds,Math.max(1,end-Date.now()));try{await hotelBounded(new Promise<void>(resolve=>{timer=setTimeout(resolve,delay);}),delay+1000,controller.signal);}finally{clearTimeout(timer);}if(signal.aborted)throw new IdentityFailure('cancelled');if(controller.signal.aborted)throw new IdentityFailure('timeout');};
 type Pin={href:string;documentId:string};
 const tab=async(end:number)=>{const value=await read(()=>api.tabs.get(id!),2000,end);if(!value||value.id!==id)throw new IdentityFailure('context-changed');return value;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl){result.settleObservation='pending';if(original)throw new IdentityFailure('context-changed');return null;}
  if(!before.url||before.url==='about:blank'){result.settleObservation='blank';if(original)throw new IdentityFailure('context-changed');return null;}
  if(!marriottAccountPublicEntry(before.url)||original&&before.url!==original.href){try{result.settleObservation=new URL(before.url).origin==='https://www.marriott.com'?'same-origin-other':'other-origin';}catch{result.settleObservation='other-origin';}throw new IdentityFailure('context-changed');}
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hotelEntryDocument,args:['marriott']}),2500,end);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(typeof row?.documentId!=='string'||!row.documentId||!['ready','loading'].includes(String(row.result))){result.settleObservation='script-unavailable';throw new IdentityFailure('context-changed');}
  if(original&&row.documentId!==original.documentId)throw new IdentityFailure('context-changed');
  result.settleObservation=row.result==='ready'?'exact-ready':'exact-loading';
  const after=await tab(end);if(after.pendingUrl||after.url!==before.url||row.result!=='ready'){if(original)throw new IdentityFailure('context-changed');return null;}
  return {href:before.url,documentId:row.documentId};
 };
 const readIdentity=async(original:Pin,end:number)=>{
  await pin(original,end);const budget=Math.min(28000,end-Date.now());if(budget<26000)throw new IdentityFailure('timeout');
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottAccountIdentityPage,args:[original.href,request.salt]}),budget,end);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;if(row?.documentId!==original.documentId)throw new IdentityFailure('context-changed');
  const value=row.result;if(!validMarriottAccountIdentityPageResult(value))throw new IdentityFailure('invalid-response');await pin(original,end);return value;
 };
 try{
  owner=new HotelTabs(api,controller.signal,'marriott');await read(()=>owner!.initialize(),6000);result.stage='navigation';id=await read(()=>owner!.open('home'),8000);
  result.stage='settle';const settleEnd=Math.min(deadline,Date.now()+12000);let previous:Pin|null=null,original:Pin|null=null;
  while(Date.now()<settleEnd){const found=await pin(undefined,settleEnd);if(found&&previous&&found.href===previous.href&&found.documentId===previous.documentId){original=found;break;}previous=found;await pause(250,settleEnd);}
  if(!original)throw new IdentityFailure('timeout');
  result.stage='first-read';const first=await readIdentity(original,deadline-31000);
  if(first.state!=='ready')throw new IdentityFailure(first.state);
  result.stage='wait';await pause(3000,deadline-28000);
  result.stage='second-read';const second=await readIdentity(original,deadline-1000);
  if(second.state!=='ready')throw new IdentityFailure(second.state);
  if(second.candidate!==first.candidate)throw new IdentityFailure('context-changed');
  result.proofs=[{salt:request.salt,identityDigest:second.candidate!}];result.outcome='stable-unique';
 }catch(error){result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof IdentityFailure?error.outcome:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as MarriottAccountIdentityOutcome:'network-error';}
 finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;}
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';result.proofs=[];}
 else if(signal.aborted){result.outcome='cancelled';result.stage='cleanup';result.proofs=[];}
 else if(['stable-unique','signed-out','access-denied','unavailable'].includes(result.outcome))result.stage='complete';
 if(result.outcome!=='stable-unique')result.proofs=[];
 result.elapsedMs=Math.min(70000,Math.max(0,Math.round(Date.now()-started)));return result;
}
