import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi} from './tabs.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
import {hyattRoomQuotesPage} from './hyatt-room-quotes-page.js';
import {hyattRoomQuotesUrl,validHyattRoomQuotesRequest,validHyattRoomQuotesPage,emptyHyattRoomQuotes,type HyattRoomQuotesRequest,type HyattRoomQuotesResult} from './hyatt-room-quotes-protocol.js';

// One request owns exactly its inactive room tab and any descendants. Existing
// account tabs are neither borrowed nor closed, and no action activates Chrome.
export async function performHyattRoomQuotes(request:HyattRoomQuotesRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HyattRoomQuotesResult;cleanupComplete:boolean}>{
 if(!validHyattRoomQuotesRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+45000,controller=new AbortController(),abort=()=>controller.abort(),href=hyattRoomQuotesUrl(request.query)!;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const watchdog=setTimeout(abort,45000);
 let owner:HotelTabs|undefined,id:number|undefined,result=emptyHyattRoomQuotes(request,'site-changed'),cleanupComplete=false;
 const check=(end=deadline)=>{if(signal.aborted)throw new HotelFlowError('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new HotelFlowError('timeout');};
 const read=async<T>(operation:()=>Promise<T>,ms:number,end=deadline,floor=1):Promise<T>=>{
  check(end);const until=Math.min(Date.now()+ms,end,deadline),remaining=until-Date.now();if(remaining<floor)throw new HotelFlowError('timeout');
  const value=await hotelBounded(operation(),remaining,controller.signal);check(until);return value;
 };
 const pause=async(end:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,Math.min(250,Math.max(1,end-Date.now())));}),end-Date.now(),end);}finally{clearTimeout(timer);}};
 type Pin={href:string;documentId:string};
 const tab=async(end:number)=>{const current=await read(()=>api.tabs.get(id!),2000,end);if(!current||current.id!==id)throw new HotelFlowError('site-changed');return current;};
 const pin=async(original?:Pin,end=deadline):Promise<Pin|null>=>{
  const before=await tab(end);if(before.pendingUrl||!before.url||before.url==='about:blank'){if(original)throw new HotelFlowError('site-changed');return null;}
  if(before.url!==href||original&&before.url!==original.href)throw new HotelFlowError('site-changed');
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},injectImmediately:true,world:'ISOLATED',func:hyattNativeResultDocument,args:[href]}),2500,end);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(typeof row?.documentId!=='string'||!row.documentId||!['ready','loading'].includes(String(row.result))||original&&row.documentId!==original.documentId)throw new HotelFlowError('site-changed');
  const after=await tab(end);if(after.pendingUrl||after.url!==href||row.result!=='ready'){if(original)throw new HotelFlowError('site-changed');return null;}
  return {href,documentId:row.documentId};
 };
 try{
  owner=new HotelTabs(api,controller.signal,'hyatt');await read(()=>owner!.initialize(),6000);
  const navigationEnd=Math.min(deadline,Date.now()+10000);id=await read(()=>owner!.openHyattRooms(request.query),8000,navigationEnd);
  let previous:Pin|null=null,original:Pin|null=null;
  while(Date.now()<navigationEnd){const found=await pin(undefined,navigationEnd);if(found&&previous&&found.documentId===previous.documentId&&found.href===previous.href){original=found;break;}previous=found;await pause(navigationEnd);}
  if(!original)throw new HotelFlowError('timeout');await pin(original);
  // Reserve time for post-read document validation; a page timeout never starts
  // another fetch or a new tab. Closing this tab aborts any remaining MAIN work.
  const lease=Math.min(35000,deadline-3000-Date.now());
  if(lease<5000)throw new HotelFlowError('timeout');
  const pageBudget=Math.min(32000,Math.floor(lease)-1000);
  const rows=await read(()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[original!.documentId]},injectImmediately:true,world:'MAIN',func:hyattRoomQuotesPage,args:['quotes',request.query,pageBudget]}),lease,deadline-3000,5000);
  const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
  if(row?.documentId!==original.documentId||!validHyattRoomQuotesPage(row?.result,request.query))throw new HotelFlowError('site-changed');
  await pin(original);check();result={...emptyHyattRoomQuotes(request,row.result.state),page:row.result};
 }catch(error){
  const status=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout','site-changed'].includes(error.reason)?error.reason:'network-error';
  result=emptyHyattRoomQuotes(request,status as HyattRoomQuotesResult['status']);
 }finally{clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();cleanupComplete=owner?await owner.close(8000):true;}
 if(!cleanupComplete)result=emptyHyattRoomQuotes(request,'cleanup-failed');
 else if(signal.aborted)result=emptyHyattRoomQuotes(request,'cancelled');
 result.cleanupComplete=cleanupComplete;
 return {result,cleanupComplete};
}
