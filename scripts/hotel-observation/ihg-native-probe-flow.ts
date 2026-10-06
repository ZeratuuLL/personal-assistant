import {inspectIhgDirectUrl,validIhgDirectResult,type IhgDirectResult} from './ihg-direct-results-protocol.js';
import {ihgDirectRefusalPage} from './ihg-direct-refusal-page.js';
import {ihgAutocompletePage} from './ihg-autocomplete-page.js';
import {validIhgAutocompleteResult,type IhgAutocompleteResult} from './ihg-autocomplete-protocol.js';
import {createEntryEvidence,entryRoute,entryStatus,entryUrlReason,freezeEvidence,validEntryEvidence,type EntryEvidence,type EntryRecorder,type EntryReason} from './ihg-entry-diagnostics.js';
import {ihgCaptureBridge} from './ihg-capture-bridge.js';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi,type HotelMessageListener,type HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
import {ihgAccountDocument} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {ihgSearchPage,validIhgSearchFormQuery,validIhgSearchFormResult,type IhgSearchFormAction,type IhgSearchFormQuery,type IhgSearchFormResult} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {ihgCaptureObserver,ihgCaptureResources,validIhgCaptureSnapshot,validIhgResourceSummary,type IhgCaptureSnapshot,type IhgResourceSummary} from '../../packages/browser-extension/src/hotel/ihg-capture-observer.js';
import {ihgEmbeddedState,validIhgStateSummary,type IhgStateSummary} from './ihg-state-page.js';
import {ihgListSurfacePage} from './ihg-list-surface-page.js';
import {validIhgListSurfaceResult,type IhgListSurfaceResult} from './ihg-list-surface-protocol.js';
export const ihgNativeProbeVersion=7;
export type IhgNativeProbeRequest={source:'ihg';profile:string;nonce:string}&({mode:'entry-diagnostic'}|{mode:'native-query'|'autocomplete-diagnostic'|'direct-results-diagnostic'|'list-surface-diagnostic';query:IhgSearchFormQuery});
export interface IhgNativeProbeResult extends EntryEvidence {kind:'hotel-ihg-native-probe-v7';source:'ihg';profile:string;mode:IhgNativeProbeRequest['mode'];autocomplete:IhgAutocompleteResult|null;directResults:IhgDirectResult|null;listSurface:IhgListSurfaceResult|null;listSurfaceStep:'reader'|'resettle'|'refusal'|'repin'|'complete'|null;outcome:'surface-observed'|'route-observed'|'autocomplete-observed'|'entry-observed'|'observed'|'form-unavailable'|'context-changed'|'permission-required'|'browser-required'|'cancelled'|'timeout'|'network-error'|'invalid-response'|'cleanup-failed';phase:'initialize'|'entry'|'form'|'autocomplete'|'armed'|'submission'|'results'|'cleanup'|'complete';elapsedMs:number;cleanupComplete:boolean;queryVerified:boolean;observedDocumentChanges:number;lastForm:IhgSearchFormResult|null;entryState:IhgStateSummary|null;resultState:IhgStateSummary|null;resources:IhgResourceSummary|null;captures:{epoch:number;snapshot:IhgCaptureSnapshot}[]}
export function validIhgNativeProbeRequest(v:unknown):v is IhgNativeProbeRequest {
 if(!v||typeof v!=='object'||Array.isArray(v))return false;const value=v as Record<string,unknown>;
 return exactKeys(value,value.mode==='entry-diagnostic'?['source','profile','nonce','mode']:['source','profile','nonce','mode','query'])&&value.source==='ihg'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce)&&(value.mode==='entry-diagnostic'||(value.mode==='native-query'||value.mode==='autocomplete-diagnostic'||value.mode==='direct-results-diagnostic'||value.mode==='list-surface-diagnostic')&&validIhgSearchFormQuery(value.query));
}
export function parseIhgNativeProbeRun(v:unknown):IhgNativeProbeRequest|null {
 if(!v||typeof v!=='object'||Array.isArray(v))return null;const value=v as Record<string,unknown>;
 if(!exactKeys(value,value.mode==='entry-diagnostic'?['type','id','source','profile','mode']:['type','id','source','profile','mode','query'])||value.type!=='probe-run')return null;
 const request=value.mode==='entry-diagnostic'?{source:value.source,profile:value.profile,mode:value.mode,nonce:value.id}:{source:value.source,profile:value.profile,mode:value.mode,nonce:value.id,query:value.query};return validIhgNativeProbeRequest(request)?request:null;
}
export function validIhgNativeProbeResult(v:unknown,request:Pick<IhgNativeProbeRequest,'source'|'profile'|'mode'>):v is IhgNativeProbeResult {
 if(!exactKeys(v,['kind','source','profile','mode','autocomplete','directResults','listSurface','listSurfaceStep','entryDiagnostic','entrySamples','entrySamplesTruncated','outcome','phase','elapsedMs','cleanupComplete','queryVerified','observedDocumentChanges','lastForm','entryState','resultState','resources','captures'])||v.kind!=='hotel-ihg-native-probe-v7'||v.mode!==request.mode||!(v.mode==='entry-diagnostic'||v.mode==='native-query'||v.mode==='autocomplete-diagnostic'||v.mode==='direct-results-diagnostic'||v.mode==='list-surface-diagnostic')||v.source!=='ihg'||request.source!=='ihg'||v.profile!==request.profile||typeof v.outcome!=='string'||!['surface-observed','route-observed','autocomplete-observed','entry-observed','observed','form-unavailable','context-changed','permission-required','browser-required','cancelled','timeout','network-error','invalid-response','cleanup-failed'].includes(v.outcome)||v.listSurfaceStep!==null&&!['reader','resettle','refusal','repin','complete'].includes(v.listSurfaceStep)||typeof v.phase!=='string'||!['initialize','entry','form','autocomplete','armed','submission','results','cleanup','complete'].includes(v.phase)||typeof v.cleanupComplete!=='boolean'||typeof v.queryVerified!=='boolean'||!Number.isInteger(v.elapsedMs)||Number(v.elapsedMs)<0||Number(v.elapsedMs)>130000||!Number.isInteger(v.observedDocumentChanges)||Number(v.observedDocumentChanges)<0||Number(v.observedDocumentChanges)>3)return false;
 if(!validEntryEvidence(v as unknown as IhgNativeProbeResult))return false;
 if(v.directResults!==null&&!validIhgDirectResult(v.directResults)||!['direct-results-diagnostic','list-surface-diagnostic'].includes(String(v.mode))&&v.directResults!==null)return false;
 if(v.listSurface!==null&&!validIhgListSurfaceResult(v.listSurface)||v.mode!=='list-surface-diagnostic'&&v.listSurface!==null)return false;
 if(v.mode==='direct-results-diagnostic'&&(v.queryVerified!==false||v.lastForm!==null||v.entryState!==null||v.resultState!==null||v.resources!==null||v.autocomplete!==null||!Array.isArray(v.captures)||v.captures.length!==0||!['initialize','entry','results','cleanup','complete'].includes(String(v.phase))||['observed','entry-observed','autocomplete-observed'].includes(String(v.outcome))))return false;
 if(v.outcome==='route-observed'&&(v.mode!=='direct-results-diagnostic'||!v.cleanupComplete||v.phase!=='complete'||!validIhgDirectResult(v.directResults)||!['none','url-canonicalized'].includes(v.directResults.reason)||v.directResults.embeddedState?.state!=='ready'))return false;
 if(v.mode==='list-surface-diagnostic'&&(v.queryVerified!==false||v.lastForm!==null||v.entryState!==null||v.resultState!==null||v.resources!==null||v.autocomplete!==null||!Array.isArray(v.captures)||v.captures.length!==0||!['initialize','entry','results','cleanup','complete'].includes(String(v.phase))||['observed','entry-observed','autocomplete-observed','route-observed'].includes(String(v.outcome))))return false;
 if(v.mode!=='list-surface-diagnostic'&&v.listSurfaceStep!==null)return false;
 if(v.outcome==='surface-observed'&&(v.mode!=='list-surface-diagnostic'||v.listSurfaceStep!=='complete'||!v.cleanupComplete||v.phase!=='complete'||!validIhgDirectResult(v.directResults)||!['none','url-canonicalized'].includes(v.directResults.reason)||v.directResults.embeddedState?.state!=='ready'||!validIhgListSurfaceResult(v.listSurface)||v.listSurface.status!=='observed'))return false;
 if(v.autocomplete!==null&&!validIhgAutocompleteResult(v.autocomplete)||v.mode!=='autocomplete-diagnostic'&&v.autocomplete!==null)return false;
 if(v.mode==='autocomplete-diagnostic'&&(v.queryVerified!==false||v.lastForm!==null||v.entryState!==null||v.resultState!==null||v.resources!==null||!Array.isArray(v.captures)||v.captures.length!==0||!['initialize','entry','form','autocomplete','cleanup','complete'].includes(String(v.phase))||['observed','entry-observed'].includes(String(v.outcome))))return false;
 if(v.outcome==='autocomplete-observed'&&(v.mode!=='autocomplete-diagnostic'||!v.cleanupComplete||v.phase!=='complete'||!validIhgAutocompleteResult(v.autocomplete)||v.autocomplete.status!=='observed'))return false;
 if(v.mode==='entry-diagnostic'&&(v.queryVerified!==false||v.lastForm!==null||v.entryState!==null||v.resultState!==null||v.resources!==null||!Array.isArray(v.captures)||v.captures.length!==0||!['initialize','entry','cleanup','complete'].includes(String(v.phase))||v.outcome==='observed'))return false;
 if(v.outcome==='entry-observed'&&(v.mode!=='entry-diagnostic'||!v.cleanupComplete||v.phase!=='complete'||v.entryDiagnostic!==null))return false;
 if(v.lastForm!==null&&!validIhgSearchFormResult(v.lastForm)||v.entryState!==null&&!validIhgStateSummary(v.entryState)||v.resultState!==null&&!validIhgStateSummary(v.resultState)||v.resources!==null&&!validIhgResourceSummary(v.resources))return false;
 if(!Array.isArray(v.captures)||v.captures.length>4||!v.captures.every(c=>exactKeys(c,['epoch','snapshot'])&&Number.isInteger(c.epoch)&&Number(c.epoch)>=0&&Number(c.epoch)<=3&&validIhgCaptureSnapshot(c.snapshot)))return false;
 if(v.outcome==='observed'&&(!v.cleanupComplete||!v.queryVerified||v.phase!=='complete'))return false;
 if((v.outcome==='cleanup-failed')!==!v.cleanupComplete||!v.cleanupComplete&&v.phase!=='cleanup')return false;
 return new TextEncoder().encode(JSON.stringify(v)).byteLength<=160000;
}
function queryMatches(href:string,destination:string,q:IhgSearchFormQuery):boolean {
 try{const u=new URL(href),p=u.searchParams;if(u.origin!=='https://www.ihg.com'||u.pathname!=='/hotels/us/en/find-hotels/hotel-search'||u.username||u.password)return false;
 const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
 const exact:Record<string,string>={qDest:destination,qAdlt:String(q.adults),qRms:'1',qChld:'0',qRtP:'6CBARC',qCiMy:month(q.checkIn),qCoMy:month(q.checkOut)};
 if(!Object.entries(exact).every(([key,value])=>p.getAll(key).length===1&&p.get(key)===value))return false;
 return [['qCiD',q.checkIn],['qCoD',q.checkOut]].every(([key,date])=>p.getAll(key!).length===1&&/^(?:0?[1-9]|[12]\d|3[01])$/.test(p.get(key!)??'')&&Number(p.get(key!))===Number(date!.slice(8)));
 }catch{return false;}
}
class ProbeFailure extends Error {constructor(readonly outcome:IhgNativeProbeResult['outcome']){super(outcome);}}
export type IhgProbePin={href:string;documentId:string;epoch:number};
export interface IhgEntryStability {pin:IhgProbePin;sinceMs:number}
export function advanceIhgEntryStability(state:IhgEntryStability|null,pin:IhgProbePin|null,nowMs:number):{state:IhgEntryStability|null;stable:IhgProbePin|null}{
 if(!pin)return {state:null,stable:null};
 if(!state||state.pin.href!==pin.href||state.pin.documentId!==pin.documentId)return {state:{pin,sinceMs:nowMs},stable:null};
 return nowMs-state.sinceMs>=250?{state,stable:pin}:{state,stable:null};
}
export async function settleIhgEntryPin(read:()=>Promise<IhgProbePin|null>,end:number,signal:AbortSignal):Promise<IhgProbePin>{
 let state:IhgEntryStability|null=null;
 while(Date.now()<end){
  const remainingRead=end-Date.now();if(remainingRead<=0)break;const current=await hotelBounded(read(),remainingRead,signal);if(signal.aborted)throw new HotelFlowError('cancelled');const sampledAt=Date.now();if(sampledAt>=end)break;
  const step=advanceIhgEntryStability(state,current,sampledAt);state=step.state;if(step.stable)return step.stable;
  const needed=state?Math.max(1,250-(Date.now()-state.sinceMs)):250,remaining=end-Date.now();if(remaining<needed)break;await hotelPause(needed,signal);
 }
 throw new ProbeFailure('timeout');
}
type IhgDocumentGuardRow={result?:'ready'|'loading'|'untrusted';documentId?:string};
export type IhgDocumentGuardRead={state:'pending';reason?:'navigation'|'loading-injection'}|{state:'settled';rows:IhgDocumentGuardRow[]};
function acceptedIhgProbeHref(value:unknown):value is string {
 if(typeof value!=='string')return false;try{const url=new URL(value);return url.origin==='https://www.ihg.com'&&!url.username&&!url.password&&['/hotels/us/en/reservation','/hotels/us/en/find-hotels/hotel-search'].includes(url.pathname);}catch{return false;}
}
export type IhgProbeTabState={state:'pending'}|{state:'usable';href:string;status:'loading'|'complete'}|{state:'invalid'};
export function classifyIhgProbeTab(tab:HotelTab):IhgProbeTabState {
 if(tab.pendingUrl!==undefined)return acceptedIhgProbeHref(tab.pendingUrl)?{state:'pending'}:{state:'invalid'};
 if(tab.url===undefined&&tab.status==='loading')return {state:'pending'};
 if(tab.url==='about:blank')return {state:'pending'};
 if(!acceptedIhgProbeHref(tab.url))return {state:'invalid'};
 if(tab.status==='loading'||tab.status==='complete')return {state:'usable',href:tab.url,status:tab.status};
 return {state:'invalid'};
}
export async function readIhgProbeDocument(api:HotelBrowserApi,id:number,href:string,read:<T>(operation:Promise<T>,ms?:number)=>Promise<T>,evidence?:EntryRecorder,onTab?:(tab:HotelTab)=>void):Promise<IhgDocumentGuardRead>{
 let rows:IhgDocumentGuardRow[]|undefined,injectionError:unknown;
 evidence?.stage('document-injection');
 try{rows=await read(api.scripting.executeScript({target:{tabId:id},injectImmediately:true,world:'ISOLATED',func:ihgAccountDocument,args:[href]}),2500);}
 catch(error){if(error instanceof HotelFlowError&&['cancelled','timeout'].includes(error.reason)){evidence?.terminal(error.reason==='cancelled'?'cancelled':'deadline');throw error;}injectionError=error;}
 const malformedRows=rows!==undefined&&!Array.isArray(rows);
 const returnedRow=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
 const injection=injectionError?'rejected':malformedRows?'malformed':rows===undefined?'missing':rows.length===0?'empty':rows.length>1?'multiple':returnedRow?.result==='ready'||returnedRow?.result==='loading'||returnedRow?.result==='untrusted'?returnedRow.result:'malformed';
 evidence?.sample({injection});evidence?.stage('tab-after');
 let after:HotelTab;try{after=await read(api.tabs.get(id),2000);}catch(error){evidence?.terminal(error instanceof HotelFlowError&&error.reason==='cancelled'?'cancelled':error instanceof HotelFlowError&&error.reason==='timeout'?'deadline':'tab-read-failed');throw error;}
 onTab?.(after);
 evidence?.sample({tabStatus:entryStatus(after.status),route:entryRoute(after.pendingUrl??after.url),pending:after.pendingUrl!==undefined});
 const fail=(reason:EntryReason):never=>{evidence?.sample({guard:'terminal'});evidence?.terminal(reason);throw new ProbeFailure('context-changed');};
 evidence?.stage('document-validation');
 if(malformedRows)fail('row-malformed');
 if(rows&&rows.length>0&&(!returnedRow||!['ready','loading'].includes(returnedRow.result??'')||returnedRow.result==='ready'&&(typeof returnedRow.documentId!=='string'||!returnedRow.documentId)))fail(rows.length>1?'rows-multiple':returnedRow?.result==='untrusted'?'document-untrusted':returnedRow?.result==='ready'?'document-id-missing':'row-malformed');
 evidence?.stage('tab-after');
 if(after.pendingUrl!==undefined){if(!acceptedIhgProbeHref(after.pendingUrl))fail('pending-url-rejected');evidence?.sample({guard:'pending'});return {state:'pending',reason:'navigation'};}
 if(after.url!==href){if(!acceptedIhgProbeHref(after.url))fail(entryUrlReason(after.url));evidence?.sample({guard:'pending'});return {state:'pending',reason:'navigation'};}
 if(after.status!=='loading'&&after.status!=='complete')fail(after.status===undefined?'status-missing':'status-unrecognized');
 evidence?.stage('document-validation');
 if(injectionError){if(after.status==='loading'){evidence?.sample({guard:'pending'});return {state:'pending',reason:'loading-injection'};}evidence?.terminal('injection-rejected');throw injectionError;}
 if(rows?.length===0){if(after.status==='loading'){evidence?.sample({guard:'pending'});return {state:'pending',reason:'loading-injection'};}fail('rows-empty');}
 const row=returnedRow;if(!row)fail('rows-missing');
 evidence?.sample({guard:row!.result==='ready'?'ready':'loading'});
 return {state:'settled',rows:rows!};
}
export function advanceIhgLoadingInjectionFailures(count:number,guard:IhgDocumentGuardRead):number {
 if(guard.state!=='pending'||guard.reason!=='loading-injection')return 0;
 if(count>=10)throw new ProbeFailure('context-changed');
 return count+1;
}
export async function performIhgNativeProbe(request:IhgNativeProbeRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<IhgNativeProbeResult>{
 if(!validIhgNativeProbeRequest(request))throw new ProbeFailure('invalid-response');
 const start=Date.now(),deadline=start+110000,controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const timer=setTimeout(abort,110000);
 const out:IhgNativeProbeResult={kind:'hotel-ihg-native-probe-v7',source:'ihg',profile:request.profile,mode:request.mode,autocomplete:null,directResults:null,listSurface:null,listSurfaceStep:null,entryDiagnostic:null,entrySamples:[],entrySamplesTruncated:false,outcome:'network-error',phase:'initialize',elapsedMs:0,cleanupComplete:false,queryVerified:false,observedDocumentChanges:0,lastForm:null,entryState:null,resultState:null,resources:null,captures:[]};
 const evidence=createEntryEvidence(start);
 const owner=new HotelTabs(api,controller.signal,'ihg');let id:number|undefined,active:IhgProbePin|undefined,loadingInjectionFailures=0;const pins=new Map<string,IhgProbePin>();
 const read=async<T>(operation:Promise<T>,ms=4000)=>hotelBounded(operation,Math.min(ms,Math.max(1,deadline-Date.now())),controller.signal);
 const pin=async():Promise<IhgProbePin|null>=>{
  evidence.stage('tab-before');let before:HotelTab;
  try{before=await read(api.tabs.get(id!),2000);}catch(error){evidence.terminal(error instanceof HotelFlowError&&error.reason==='cancelled'?'cancelled':error instanceof HotelFlowError&&error.reason==='timeout'?'deadline':'tab-read-failed');throw error;}
  evidence.sample({tabStatus:entryStatus(before.status),route:entryRoute(before.pendingUrl??before.url),pending:before.pendingUrl!==undefined});
  if(request.mode==='direct-results-diagnostic'||request.mode==='list-surface-diagnostic'){const direct=inspectIhgDirectUrl(before.pendingUrl??before.url,request.query);if(out.phase==='entry'||request.mode==='list-surface-diagnostic'&&out.listSurfaceStep==='resettle')out.directResults=direct;if(['route-mismatch','parameter-mismatch','duplicate-parameter'].includes(direct.reason)){if(!(request.mode==='list-surface-diagnostic'&&out.listSurfaceStep==='resettle')){evidence.stage('direct-url-check');evidence.terminal(direct.reason==='parameter-mismatch'?'direct-parameter-mismatch':direct.reason==='duplicate-parameter'?'direct-duplicate-parameter':entryUrlReason(before.pendingUrl??before.url));}throw new ProbeFailure('context-changed');}}
  const tab=classifyIhgProbeTab(before);if(tab.state==='pending'){evidence.sample({guard:'pending'});return null;}
  if(tab.state==='invalid'){evidence.terminal(before.pendingUrl!==undefined?'pending-url-rejected':!acceptedIhgProbeHref(before.url)?entryUrlReason(before.url):before.status===undefined?'status-missing':'status-unrecognized');throw new ProbeFailure('context-changed');}
  const guard=await readIhgProbeDocument(api,id!,tab.href,read,evidence,request.mode==='direct-results-diagnostic'||request.mode==='list-surface-diagnostic'?after=>{const direct=inspectIhgDirectUrl(after.pendingUrl??after.url,request.query);if(out.phase==='entry'||request.mode==='list-surface-diagnostic'&&out.listSurfaceStep==='resettle')out.directResults=direct;if(['route-mismatch','parameter-mismatch','duplicate-parameter'].includes(direct.reason)){if(!(request.mode==='list-surface-diagnostic'&&out.listSurfaceStep==='resettle')){evidence.sample({tabStatus:entryStatus(after.status),route:entryRoute(after.pendingUrl??after.url),pending:after.pendingUrl!==undefined});evidence.stage('direct-url-check');evidence.terminal(direct.reason==='parameter-mismatch'?'direct-parameter-mismatch':direct.reason==='duplicate-parameter'?'direct-duplicate-parameter':entryUrlReason(after.pendingUrl??after.url));}throw new ProbeFailure('context-changed');}}:undefined);
  try{loadingInjectionFailures=advanceIhgLoadingInjectionFailures(loadingInjectionFailures,guard);evidence.loading(loadingInjectionFailures);}catch(error){evidence.stage('loading-failure-limit');evidence.terminal('loading-failure-limit');throw error;}
  if(guard.state==='pending')return null;const row=guard.rows.length===1?guard.rows[0]:undefined;
  if(row?.result==='loading')return null;if(row?.result!=='ready'||!row.documentId){evidence.terminal('document-id-missing');throw new ProbeFailure('context-changed');}
  const prior=pins.get(row.documentId);if(prior)return {...prior,href:tab.href};
  if(pins.size>=4){evidence.stage('document-limit');evidence.terminal('document-limit');throw new ProbeFailure('context-changed');}const next={href:tab.href,documentId:row.documentId,epoch:pins.size};pins.set(row.documentId,next);out.observedDocumentChanges=Math.max(0,pins.size-1);return next;
 };
 const repin=async(p:IhgProbePin)=>{
  const now=await pin();if(!now||now.documentId!==p.documentId||now.href!==p.href){evidence.stage('pre-action-repin');evidence.terminal(!now?'pin-pending':'pin-changed');throw new ProbeFailure('context-changed');}
 };
 const execute=async<T>(p:IhgProbePin,world:'ISOLATED'|'MAIN',func:(...args:any[])=>T|Promise<T>,args:any[],timeoutMs=6000):Promise<T>=>{
  await repin(p);if(out.phase==='entry')evidence.stage('entry-state');
  const rows=await read(api.scripting.executeScript({target:{tabId:id!,documentIds:[p.documentId]},injectImmediately:true,world,func,args}),timeoutMs);
  if(rows.length!==1||rows[0]?.documentId!==p.documentId)throw new ProbeFailure('context-changed');return rows[0]!.result as T;
 };
 const retain=(p:IhgProbePin,snapshot:unknown)=>{if(!validIhgCaptureSnapshot(snapshot))throw new ProbeFailure('invalid-response');const old=out.captures.find(c=>c.epoch===p.epoch);if(old)old.snapshot=snapshot;else out.captures.push({epoch:p.epoch,snapshot});};
 const listener:HotelMessageListener=(value,sender)=>{
  if(sender.id!==api.runtime.id||sender.tab?.id!==id||sender.frameId!==0||sender.origin!=='https://www.ihg.com'||!sender.documentId||!exactKeys(value,['type','nonce','snapshot'])||value.type!=='hotel-ihg-native-probe-capture'||value.nonce!==request.nonce||!validIhgCaptureSnapshot(value.snapshot))return;
  const p=pins.get(sender.documentId);if(p)retain(p,value.snapshot);
 };
 try{
  await owner.initialize();out.phase='entry';id=request.mode==='direct-results-diagnostic'||request.mode==='list-surface-diagnostic'?await owner.openIhgDirectResults(request.query):await owner.open('home');try{active=await settleIhgEntryPin(pin,Math.min(deadline,Date.now()+30000),controller.signal);}catch(error){if(error instanceof ProbeFailure&&error.outcome==='timeout'){evidence.stage('stability');evidence.terminal('deadline');}throw error;}
  if(request.mode==='entry-diagnostic'){await repin(active);out.outcome='entry-observed';}
  else if(request.mode==='direct-results-diagnostic'||request.mode==='list-surface-diagnostic'){
   out.directResults=inspectIhgDirectUrl(active.href,request.query);if(out.directResults.urlDelta)out.directResults.urlDelta.documentContinuity=active.epoch===0?'same-document':'new-document';
   if(!['none','url-canonicalized'].includes(out.directResults.reason)){evidence.stage('direct-url-check');evidence.terminal(out.directResults.reason==='url-extra-parameters'?'direct-url-extra-parameters':out.directResults.reason==='url-unclassified'?'direct-url-unclassified':out.directResults.reason==='parameter-mismatch'?'direct-parameter-mismatch':out.directResults.reason==='duplicate-parameter'?'direct-duplicate-parameter':entryUrlReason(active.href));throw new ProbeFailure('context-changed');}
   Object.assign(out,evidence.seal());out.phase='results';
   const checkRefusal=async()=>{const value=await execute(active!,'ISOLATED',ihgDirectRefusalPage,[active!.href]);if(!['none','access-denied','rate-limited','challenge','login-context','untrusted','limit'].includes(value))throw new ProbeFailure('invalid-response');if(value!=='none'){out.directResults!.reason=value;throw new ProbeFailure('context-changed');}};
   await checkRefusal();const shapes=await execute(active,'ISOLATED',ihgEmbeddedState,[active.href]);
   if(!validIhgStateSummary(shapes)||shapes.state!=='ready')throw new ProbeFailure('invalid-response');
   await checkRefusal();await repin(active);
   if(request.mode==='direct-results-diagnostic'){out.directResults!.embeddedState=shapes;out.outcome='route-observed';}
   else {
    out.listSurfaceStep='reader';const surface=await execute(active,'ISOLATED',ihgListSurfacePage,[active.href],34000);if(!validIhgListSurfaceResult(surface))throw new ProbeFailure('invalid-response');out.listSurface=surface;
    out.listSurfaceStep='resettle';const settled=await pin();if(!settled||settled.documentId!==active.documentId)throw new ProbeFailure('context-changed');const finalDirect=inspectIhgDirectUrl(settled.href,request.query);if(finalDirect.urlDelta)finalDirect.urlDelta.documentContinuity='same-document';out.directResults=finalDirect;if(!['none','url-canonicalized'].includes(finalDirect.reason))throw new ProbeFailure('context-changed');active=settled;
    out.listSurfaceStep='refusal';await checkRefusal();out.listSurfaceStep='repin';await repin(active);if(surface.status!=='observed')throw new ProbeFailure('context-changed');out.directResults.embeddedState=shapes;out.listSurfaceStep='complete';out.outcome='surface-observed';
   }
  }
  else if(request.mode==='autocomplete-diagnostic'){
   Object.assign(out,evidence.seal());out.phase='form';
   const filled=await execute(active,'ISOLATED',ihgSearchPage,[active.href,{operationId:request.nonce,query:request.query,action:'fill-destination'}]);
   if(!validIhgSearchFormResult(filled,request.query)||filled.status!=='acted')throw new ProbeFailure('form-unavailable');
   out.phase='autocomplete';const observed=await execute(active,'ISOLATED',ihgAutocompletePage,[active.href,request.nonce],16000);
   if(!validIhgAutocompleteResult(observed))throw new ProbeFailure('invalid-response');out.autocomplete=observed;await repin(active);
   out.outcome=observed.status==='observed'?'autocomplete-observed':'form-unavailable';
  }
  else {
  out.entryState=await execute(active,'ISOLATED',ihgEmbeddedState,[active.href]);if(!validIhgStateSummary(out.entryState))throw new ProbeFailure('invalid-response');
  Object.assign(out,evidence.seal());
  out.phase='form';const actions:IhgSearchFormAction[]=['fill-destination','select-destination','open-dates','select-check-in','select-check-out','open-guests','set-guests','close-guests','verify'];
  for(const action of actions){const end=Math.min(deadline-25000,Date.now()+15000);let finished=false;
   while(Date.now()<end){const value=await execute(active,'ISOLATED',ihgSearchPage,[active.href,{operationId:request.nonce,query:request.query,action}]);if(!validIhgSearchFormResult(value,request.query))throw new ProbeFailure('invalid-response');out.lastForm=value;
    if(!['ready','acted','pending'].includes(value.status))throw new ProbeFailure('form-unavailable');
    const dateReady=action==='select-check-in'?value.readiness.checkIn:action==='select-check-out'?value.readiness.checkOut:true;
    if(value.status!=='pending'&&dateReady){finished=true;break;}await hotelPause(250,controller.signal);
   }if(!finished)throw new ProbeFailure('form-unavailable');
  }
  if(out.lastForm?.status!=='ready'||!out.lastForm.resolvedDestination)throw new ProbeFailure('form-unavailable');
  const destination=out.lastForm.resolvedDestination;
  api.runtime.onMessage.addListener(listener);out.phase='armed';
  if(!await execute(active,'ISOLATED',ihgCaptureBridge,['install',request.nonce]))throw new ProbeFailure('context-changed');
  const initial=await execute(active,'MAIN',ihgCaptureObserver,['begin',request.nonce,active.href]);retain(active,initial);
  out.phase='submission';
  // A navigation can destroy the return value after a successful click. Never
  // repeat submission to compensate; inspect the resulting owned document.
  try{const submitted=await execute(active,'ISOLATED',ihgSearchPage,[active.href,{operationId:request.nonce,query:request.query,action:'submit',captureArmed:true}]);if(!validIhgSearchFormResult(submitted,request.query))throw new ProbeFailure('invalid-response');out.lastForm=submitted;if(submitted.status!=='submitted')throw new ProbeFailure('form-unavailable');}catch(error){if(error instanceof ProbeFailure&&error.outcome!=='context-changed')throw error;}
  out.phase='results';const end=Math.min(deadline,Date.now()+25000);let resultPin:IhgProbePin|null=null;
  while(Date.now()<end){const current=await pin();if(current&&queryMatches(current.href,destination,request.query)){resultPin=current;break;}await hotelPause(250,controller.signal);}
  if(!resultPin)throw new ProbeFailure('context-changed');out.queryVerified=true;active=resultPin;
  await hotelPause(5000,controller.signal);
  out.resultState=await execute(active,'ISOLATED',ihgEmbeddedState,[active.href]);out.resources=await execute(active,'MAIN',ihgCaptureResources,[active.href]);
  if(!validIhgStateSummary(out.resultState)||!validIhgResourceSummary(out.resources))throw new ProbeFailure('invalid-response');
  if(out.observedDocumentChanges===0){const current=await execute(active,'MAIN',ihgCaptureObserver,['stop',request.nonce,active.href]);retain(active,current);}
  out.outcome='observed';
  }
 }catch(error){if(out.phase==='entry'||out.phase==='initialize')evidence.terminal(signal.aborted?'cancelled':controller.signal.aborted||error instanceof HotelFlowError&&error.reason==='timeout'?'deadline':'unmapped');out.outcome=signal.aborted?'cancelled':controller.signal.aborted?'timeout':error instanceof ProbeFailure?error.outcome:error instanceof HotelFlowError&&['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as IhgNativeProbeResult['outcome']:'network-error';}
 finally{
  // Closing our owned set destroys any remaining document wrappers. No scans of
  // unrelated tabs or post-timeout attempts to inject into replacements.
  Object.assign(out,evidence.seal());
  clearTimeout(timer);signal.removeEventListener('abort',abort);controller.abort();
  try{out.cleanupComplete=await owner.close(10000);}finally{api.runtime.onMessage.removeListener(listener);}
 }
 if(!out.cleanupComplete){out.outcome='cleanup-failed';out.phase='cleanup';}else if(signal.aborted){out.outcome='cancelled';if(request.mode==='entry-diagnostic'&&!out.entryDiagnostic)out.entryDiagnostic={stage:'pre-action-repin',reason:'cancelled',tabStatus:null,loadingFailures:Math.min(10,loadingInjectionFailures)};}else if(out.outcome==='observed'||out.outcome==='entry-observed'||out.outcome==='autocomplete-observed'||out.outcome==='route-observed'||out.outcome==='surface-observed')out.phase='complete';out.elapsedMs=Math.min(130000,Math.max(0,Date.now()-start));return freezeEvidence(out);
}
