import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validProof,type AccountProof} from '../../packages/browser-extension/src/account-protocol.js';
import {hotelAccountProof} from '../../packages/browser-extension/src/hotel/proof.js';
import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
import {ihgDirectResultsUrl} from '../../packages/browser-extension/src/hotel/ihg-direct-results-query.js';
import {validIhgSearchFormQuery,type IhgSearchFormQuery} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {armIhgDocumentCapture,correlateIhgDocumentCapture,registerIhgDocumentCapture,unregisterIhgDocumentCapture,type IhgDocumentCaptureApi,type IhgDocumentCaptureCorrelation,type IhgDocumentCaptureLease} from '../../packages/browser-extension/src/hotel/ihg-document-capture.js';
import {ihgCaptureObserver,validIhgCaptureSnapshot,type IhgCaptureSnapshot} from '../../packages/browser-extension/src/hotel/ihg-capture-observer.js';

export const ihgDocumentCaptureAcceptanceVersion=1;
export const ihgDocumentCaptureOutcomes=['captured','no-correlated-capture','signed-out','identity-mismatch','site-changed','timeout','cancelled','network-error','permission-required','browser-required','cleanup-failed'] as const;
export const ihgDocumentCapturePhases=['initialization','initial-account','registration','arming','navigation','capture','final-account','cleanup','completed'] as const;
export type IhgDocumentCaptureOutcome=typeof ihgDocumentCaptureOutcomes[number];
export type IhgDocumentCapturePhase=typeof ihgDocumentCapturePhases[number];
export interface IhgDocumentCaptureAcceptanceRequest {source:'ihg';profile:string;nonce:string;expected:AccountProof;query:IhgSearchFormQuery}
export interface IhgDocumentCaptureAcceptanceRun {id:string;request:IhgDocumentCaptureAcceptanceRequest}
export interface IhgDocumentCaptureAcceptanceResult {
 kind:'hotel-ihg-document-capture-acceptance-v1';source:'ihg';profile:string;outcome:IhgDocumentCaptureOutcome;phase:IhgDocumentCapturePhase;
 cleanupComplete:boolean;elapsedMs:number;snapshot:IhgCaptureSnapshot|null;correlation:IhgDocumentCaptureCorrelation|null;
}

type CaptureApi=HotelBrowserApi&IhgDocumentCaptureApi;
class CaptureStop extends Error {constructor(readonly outcome:IhgDocumentCaptureOutcome,readonly phase:IhgDocumentCapturePhase){super(outcome);}}
const hex32=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);

export function validIhgDocumentCaptureAcceptanceRequest(value:unknown):value is IhgDocumentCaptureAcceptanceRequest {
 return exactKeys(value,['source','profile','nonce','expected','query'])&&value.source==='ihg'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&hex32(value.nonce)&&validProof(value.expected)&&validIhgSearchFormQuery(value.query);
}
export function parseIhgDocumentCaptureAcceptanceRun(value:unknown):IhgDocumentCaptureAcceptanceRun|null {
 if(!exactKeys(value,['type','id','request'])||value.type!=='probe-run'||!hex32(value.id)||!validIhgDocumentCaptureAcceptanceRequest(value.request))return null;
 return {id:value.id,request:value.request};
}
export function validIhgDocumentCaptureAcceptanceResult(value:unknown,request:Pick<IhgDocumentCaptureAcceptanceRequest,'source'|'profile'>):value is IhgDocumentCaptureAcceptanceResult {
 if(!exactKeys(value,['kind','source','profile','outcome','phase','cleanupComplete','elapsedMs','snapshot','correlation']))return false;
 const result=value as IhgDocumentCaptureAcceptanceResult;
 if(result.kind!=='hotel-ihg-document-capture-acceptance-v1'||result.source!==request.source||result.profile!==request.profile||!ihgDocumentCaptureOutcomes.includes(result.outcome)||!ihgDocumentCapturePhases.includes(result.phase)||typeof result.cleanupComplete!=='boolean'||!Number.isSafeInteger(result.elapsedMs)||result.elapsedMs<0||result.elapsedMs>90000)return false;
 if((result.outcome==='cleanup-failed')!==!result.cleanupComplete)return false;
 if(result.snapshot!==null&&!validIhgCaptureSnapshot(result.snapshot))return false;
 if(result.correlation!==null){
  const c=result.correlation;
  if(!exactKeys(c,['catalogHotelCodes','offersHotelCodes','pairedHotelCodes','startDate','endDate'])||![c.catalogHotelCodes,c.offersHotelCodes,c.pairedHotelCodes].every(values=>Array.isArray(values)&&values.length<=12&&values.every(code=>typeof code==='string'&&/^[A-Z0-9]{5}$/.test(code))&&new Set(values).size===values.length)||typeof c.startDate!=='string'||typeof c.endDate!=='string')return false;
 }
 if(result.outcome==='captured'&&(result.phase!=='completed'||!result.cleanupComplete||result.snapshot===null||result.correlation===null))return false;
 if(result.outcome!=='captured'&&result.correlation!==null)return false;
 if(!result.cleanupComplete&&(result.snapshot!==null||result.correlation!==null))return false;
 return new TextEncoder().encode(JSON.stringify(result)).byteLength<=32768;
}

async function proveAccount(owner:HotelTabs,id:number,expected:AccountProof,deadline:number,phase:'initial-account'|'final-account'):Promise<void>{
 while(Date.now()<deadline){
  const tab=await hotelBounded(owner.api.tabs.get(id),2000,owner.signal);if(tab.active===true)throw new CaptureStop('site-changed',phase);
  const state=await owner.inspect(id);
  if(state.state==='authenticated'){
   const proof=await hotelAccountProof(expected.salt,state.identity);
   if(proof.identityDigest!==expected.identityDigest)throw new CaptureStop('identity-mismatch',phase);
   return;
  }
  if(state.state==='signed-out')throw new CaptureStop('signed-out',phase);
  if(state.state!=='pending')throw new CaptureStop(state.state==='network-error'?'network-error':'site-changed',phase);
  await hotelPause(350,owner.signal);
 }
 throw new CaptureStop('timeout',phase);
}
function resultsUrlMatches(current:string,target:string):boolean {
 try{
  const a=new URL(current),b=new URL(target);
  if(a.origin!==b.origin||a.pathname!==b.pathname||a.username||a.password||a.hash)return false;
  for(const [key,value] of b.searchParams)if(a.searchParams.getAll(key).length!==1||a.searchParams.get(key)!==value)return false;
  return a.searchParams.size<=b.searchParams.size+2;
 }catch{return false;}
}
async function capturePin(api:HotelBrowserApi,tabId:number,target:string,signal:AbortSignal):Promise<{documentId:string;href:string}|null>{
 const tab=await hotelBounded(api.tabs.get(tabId),2000,signal);
 if(tab.active===true)throw new CaptureStop('site-changed','capture');
 if(tab.pendingUrl||!tab.url||!resultsUrlMatches(tab.url,target))return null;
 const reads=await hotelBounded(api.scripting.executeScript({target:{tabId},injectImmediately:true,world:'ISOLATED',func:(href:string)=>window===window.top&&location.href===href&&location.origin==='https://www.ihg.com'&&(document.readyState==='interactive'||document.readyState==='complete'),args:[tab.url]}),2500,signal);
 const row=reads.length===1?reads[0]:undefined;
 return row?.result===true&&typeof row.documentId==='string'?{documentId:row.documentId,href:tab.url}:null;
}
async function readCapture(api:HotelBrowserApi,pin:{tabId:number;documentId:string;href:string},nonce:string,action:'read'|'stop',signal:AbortSignal):Promise<IhgCaptureSnapshot|null>{
 const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:pin.tabId,documentIds:[pin.documentId]},injectImmediately:true,world:'MAIN',func:ihgCaptureObserver,args:[action,nonce,pin.href]}),5000,signal);
 const row=rows.length===1?rows[0]:undefined;
 return row?.documentId===pin.documentId&&validIhgCaptureSnapshot(row.result)?row.result:null;
}

export async function performIhgDocumentCaptureAcceptance(request:IhgDocumentCaptureAcceptanceRequest,api:CaptureApi,signal:AbortSignal):Promise<IhgDocumentCaptureAcceptanceResult>{
 if(!validIhgDocumentCaptureAcceptanceRequest(request))throw new CaptureStop('site-changed','initialization');
 const started=Date.now(),deadline=started+65000,controller=new AbortController();let timedOut=false,lease:IhgDocumentCaptureLease|undefined,owner:HotelTabs|undefined,tabId:number|undefined;
 const abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const timer=setTimeout(()=>{timedOut=true;controller.abort();},deadline-Date.now());
 const result:IhgDocumentCaptureAcceptanceResult={kind:'hotel-ihg-document-capture-acceptance-v1',source:'ihg',profile:request.profile,outcome:'site-changed',phase:'initialization',cleanupComplete:false,elapsedMs:0,snapshot:null,correlation:null};
 let unregisterComplete=true;
 try{
  owner=new HotelTabs(api,controller.signal,'ihg');await owner.initialize();tabId=await owner.open('home');
  result.phase='initial-account';await proveAccount(owner,tabId,request.expected,Math.min(deadline,Date.now()+25000),'initial-account');
  const target=ihgDirectResultsUrl(request.query);if(!target)throw new CaptureStop('site-changed','arming');
  result.phase='registration';lease=await registerIhgDocumentCapture(api,request.nonce);
  const pin=await owner.ihgRecoveryPin(tabId);if(!pin)throw new CaptureStop('site-changed','arming');
  const tab=await hotelBounded(api.tabs.get(tabId),2000,controller.signal);if(tab.active===true)throw new CaptureStop('site-changed','arming');
  result.phase='arming';if(!await armIhgDocumentCapture(api,{tabId,documentId:pin.documentId,href:pin.href},target,request.nonce,Math.min(deadline,Date.now()+120000)))throw new CaptureStop('site-changed','arming');
  result.phase='navigation';await hotelBounded(api.tabs.update(tabId,{url:target}),5000,controller.signal);
  result.phase='capture';let latest:IhgCaptureSnapshot|null=null,correlation:IhgDocumentCaptureCorrelation|null=null,captureDocument:string|undefined;
  while(Date.now()<deadline-15000){
   const pin=await capturePin(api,tabId,target,controller.signal);
   if(pin){if(captureDocument&&captureDocument!==pin.documentId)throw new CaptureStop('site-changed','capture');captureDocument=pin.documentId;latest=await readCapture(api,{tabId,...pin},request.nonce,'read',controller.signal);if(latest){correlation=correlateIhgDocumentCapture(latest,request.query.checkIn,request.query.checkOut);if(correlation)break;}}
   await hotelPause(500,controller.signal);
  }
  const finalPin=await capturePin(api,tabId,target,controller.signal);if(finalPin&&(!captureDocument||finalPin.documentId===captureDocument))latest=await readCapture(api,{tabId,...finalPin},request.nonce,'stop',controller.signal)??latest;
  correlation=latest?correlateIhgDocumentCapture(latest,request.query.checkIn,request.query.checkOut):null;
  result.phase='final-account';await hotelBounded(api.tabs.update(tabId,{url:'https://www.ihg.com/hotels/us/en/reservation'}),5000,controller.signal);await proveAccount(owner,tabId,request.expected,Math.min(deadline,Date.now()+15000),'final-account');
  if(correlation){result.snapshot=latest;result.correlation=correlation;result.outcome='captured';result.phase='completed';}else{result.outcome='no-correlated-capture';result.phase='capture';}
 }catch(error){
  const stopped=error instanceof CaptureStop?error:null;
  result.outcome=signal.aborted?'cancelled':timedOut?'timeout':stopped?.outcome??(error instanceof HotelFlowError&&ihgDocumentCaptureOutcomes.includes(error.reason as IhgDocumentCaptureOutcome)?error.reason as IhgDocumentCaptureOutcome:'network-error');
  result.phase=stopped?.phase??result.phase;
 }finally{
  clearTimeout(timer);signal.removeEventListener('abort',abort);
  if(lease){try{await unregisterIhgDocumentCapture(api,lease);}catch{unregisterComplete=false;}}
  // Cleanup has its own fixed reserve and is not shortened by an expired work
  // deadline; a late operation must still get a real chance to remove its tab.
  const tabsComplete=owner?await owner.close(10000):true;
  result.cleanupComplete=unregisterComplete&&tabsComplete;
  if(!result.cleanupComplete){result.outcome='cleanup-failed';result.phase='cleanup';result.snapshot=null;result.correlation=null;}
  result.elapsedMs=Math.max(0,Math.min(90000,Date.now()-started));controller.abort();
 }
 return result;
}
