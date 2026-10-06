import {validIhgNativeOffersScope,validIhgRequestContractSnapshot,type IhgNativeOffersScope,type IhgRequestContractRequest,type IhgRequestContractSnapshot} from '../../packages/browser-extension/src/hotel/ihg-request-contract-protocol.js';
import {validIhgNativeTwoRoomQuery,validIhgSearchFormQuery} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {HotelFlowError} from '../../packages/browser-extension/src/hotel/tabs.js';
import type {IhgSearchFormAction,IhgSearchFormReason,IhgSearchFormStatus} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {validProof} from '../../packages/browser-extension/src/account-protocol.js';
import {exactKeys} from '../../packages/browser-extension/src/protocol.js';

export const ihgRequestContractOutcomes=['observed','prepared','incomplete','signed-out','identity-mismatch','site-changed','timeout','cancelled','cleanup-failed'] as const;
export const ihgRequestContractPhases=['initialization','initial-account','activation','form','observation','final-account','cleanup','completed'] as const;
export type IhgRequestContractOutcome=typeof ihgRequestContractOutcomes[number];
export type IhgRequestContractPhase=typeof ihgRequestContractPhases[number];
export interface IhgRequestContractPin {tabId:number;windowId:number;documentId:string;href:string;priorActiveTabId:number}
export interface IhgRequestContractCleanup {observerStopped:boolean;observerUnregistered:boolean;restoration:'restored'|'user-switched'|'prior-tab-unavailable'|'restore-failed'|'not-activated';tabClosed:boolean}
export interface IhgRequestContractFormRecord {status:IhgSearchFormStatus;reason:IhgSearchFormReason;readiness:{destination:boolean;checkIn:boolean;checkOut:boolean;guests:boolean;bestAvailable:boolean;submit:boolean};calendarAdvances:{checkIn:number;checkOut:number};resolvedDestinationPresent:boolean}
export interface IhgRequestContractPreparation {registration:'not-started'|'active'|'probe-complete';settle:'not-started'|'pending'|'ready';directTargetArmed:boolean;lastAction:IhgSearchFormAction|null;failure:'none'|'signed-out'|'identity-mismatch'|'site-changed'|'timeout'|'cancelled'|'cleanup-failed';form:IhgRequestContractFormRecord|null}
export interface IhgRequestContractPreparationUpdate {settle?:'pending'|'ready';directTargetArmed?:true;lastAction?:IhgSearchFormAction;form?:IhgRequestContractFormRecord}
// Native-two-room (developer only): finite classes of the site's own landed results
// URL, the room link selection, whether the room page issued its own offers request,
// and its closed offers scope (kept only for a completed observation).
export type IhgNativeLandingClasses={path:'results'|'other';dates:'match'|'mismatch';rooms:'two'|'other';adults:'matches-input'|'matches-input-times-rooms'|'other';children:'zero'|'other'};
export interface IhgNativeTwoRoomRecord {landing:{state:'not-reached'|'landed'|'mismatch'|'not-navigated';classes:IhgNativeLandingClasses|null};anchor:'not-reached'|'selected'|'none'|'ambiguous'|'changed';roomPage:'not-reached'|'offers-observed'|'offers-not-observed';scope:IhgNativeOffersScope|null}
export interface IhgRequestContractResult {kind:'hotel-ihg-request-contract-v1';source:'ihg';profile:string;mode:'observe'|'form-only'|'native-two-room';outcome:IhgRequestContractOutcome;phase:IhgRequestContractPhase;cleanupComplete:boolean;cleanup:IhgRequestContractCleanup;preparation:IhgRequestContractPreparation;snapshot:IhgRequestContractSnapshot|null;nativeTwoRoom:IhgNativeTwoRoomRecord|null}
export interface IhgRequestContractRun {id:string;request:IhgRequestContractRequest}
export interface IhgRequestContractFlowApi {
 acquire(request:IhgRequestContractRequest,signal:AbortSignal):Promise<IhgRequestContractPin>;
 prove(pin:IhgRequestContractPin,expected:IhgRequestContractRequest['expected'],signal:AbortSignal):Promise<'authenticated'|'signed-out'|'identity-mismatch'|'changed'>;
 activate(pin:IhgRequestContractPin,signal:AbortSignal):Promise<void>;
 register(request:IhgRequestContractRequest,signal:AbortSignal):Promise<void>;
 arm(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal,report:(update:IhgRequestContractPreparationUpdate)=>void):Promise<void>;
 submit(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<void>;
 read(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<IhgRequestContractSnapshot>;
 stop(pin:IhgRequestContractPin,request:IhgRequestContractRequest):Promise<IhgRequestContractSnapshot|null>;
 unregister(request:IhgRequestContractRequest):Promise<void>;
 activeTab(pin:IhgRequestContractPin):Promise<number|null>;
 priorAvailable(pin:IhgRequestContractPin):Promise<boolean>;
 restore(pin:IhgRequestContractPin):Promise<void>;
 close(pin:IhgRequestContractPin):Promise<void>;
 // Native-two-room only; never activate, focus or issue an offers request.
 landing?(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<{state:'landed'|'mismatch'|'not-navigated';classes:IhgNativeLandingClasses|null}>;
 anchor?(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<'selected'|'none'|'ambiguous'|'changed'>;
 room?(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<void>;
 scope?(pin:IhgRequestContractPin,request:IhgRequestContractRequest,signal:AbortSignal):Promise<IhgNativeOffersScope|null>;
}

const hex32=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const integer=(value:unknown,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max;
export function validIhgRequestContractRequest(value:unknown):value is IhgRequestContractRequest {
 // Old modes reject two rooms; the native-two-room mode accepts only its fixed shape.
 return exactKeys(value,['source','profile','nonce','mode','expected','query'])&&value.source==='ihg'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&hex32(value.nonce)&&['observe','form-only','native-two-room'].includes(value.mode)&&validProof(value.expected)&&(value.mode==='native-two-room'?validIhgNativeTwoRoomQuery(value.query):validIhgSearchFormQuery(value.query));
}
export function parseIhgRequestContractRun(value:unknown):IhgRequestContractRun|null {return exactKeys(value,['type','id','request'])&&value.type==='probe-run'&&hex32(value.id)&&validIhgRequestContractRequest(value.request)?{id:value.id,request:value.request}:null;}
export function validIhgRequestContractResult(value:unknown,request:Pick<IhgRequestContractRequest,'source'|'profile'|'mode'>):value is IhgRequestContractResult {
 if(!exactKeys(value,['kind','source','profile','mode','outcome','phase','cleanupComplete','cleanup','preparation','snapshot','nativeTwoRoom']))return false;const v=value as unknown as IhgRequestContractResult,p=v.preparation;
 const form=(raw:unknown):raw is IhgRequestContractFormRecord=>{if(!exactKeys(raw,['status','reason','readiness','calendarAdvances','resolvedDestinationPresent']))return false;const f=raw as unknown as IhgRequestContractFormRecord;return ['ready','acted','pending','ambiguous','unsupported','access-denied','rate-limited','challenge','site-changed','submitted'].includes(f.status)&&['none','invalid-input','unsupported-query','untrusted-document','document-changed','operation-conflict','step-order','login-context','dom-limit','control-ambiguous','control-disabled','control-changed','destination-input-missing','destination-options-pending','destination-focus-lost','destination-ambiguous','destination-unverified','date-panel-pending','calendar-pending','calendar-limit','date-unverified','guest-fields-pending','guest-values-unverified','guest-close-pending','rate-unverified','form-unverified','capture-not-armed','already-submitted','native-action-failed'].includes(f.reason)&&exactKeys(f.readiness,['destination','checkIn','checkOut','guests','bestAvailable','submit'])&&Object.values(f.readiness).every(item=>typeof item==='boolean')&&exactKeys(f.calendarAdvances,['checkIn','checkOut'])&&Object.values(f.calendarAdvances).every(item=>integer(item,24))&&typeof f.resolvedDestinationPresent==='boolean';};
 if(v.kind!=='hotel-ihg-request-contract-v1'||v.source!==request.source||v.profile!==request.profile||v.mode!==request.mode||!['observe','form-only','native-two-room'].includes(v.mode)||!ihgRequestContractOutcomes.includes(v.outcome)||!ihgRequestContractPhases.includes(v.phase)||typeof v.cleanupComplete!=='boolean'||!exactKeys(v.cleanup,['observerStopped','observerUnregistered','restoration','tabClosed'])||typeof v.cleanup.observerStopped!=='boolean'||typeof v.cleanup.observerUnregistered!=='boolean'||!['restored','user-switched','prior-tab-unavailable','restore-failed','not-activated'].includes(v.cleanup.restoration)||typeof v.cleanup.tabClosed!=='boolean'||!exactKeys(p,['registration','settle','directTargetArmed','lastAction','failure','form'])||!['not-started','active','probe-complete'].includes(p.registration)||!['not-started','pending','ready'].includes(p.settle)||typeof p.directTargetArmed!=='boolean'||p.lastAction!==null&&!['inspect','fill-destination','select-destination','open-dates','select-check-in','select-check-out','open-guests','set-guests','close-guests','verify','submit'].includes(p.lastAction)||!['none','signed-out','identity-mismatch','site-changed','timeout','cancelled','cleanup-failed'].includes(p.failure)||p.form!==null&&!form(p.form)||v.snapshot!==null&&!validIhgRequestContractSnapshot(v.snapshot))return false;
 if(v.cleanupComplete!==(v.cleanup.observerStopped&&v.cleanup.observerUnregistered&&v.cleanup.tabClosed&&v.cleanup.restoration!=='restore-failed')||v.outcome==='cleanup-failed'===v.cleanupComplete)return false;
 const formReady=p.settle==='ready'&&p.lastAction==='verify'&&p.failure==='none'&&p.form?.status==='ready'&&p.form.resolvedDestinationPresent&&Object.values(p.form.readiness).every(Boolean);
 if(v.mode==='native-two-room'){
  const r=v.nativeTwoRoom;if(!validNativeTwoRoomRecord(r))return false;
  // Never activated; evidence only for a ready form and an active capture lease.
  if(v.cleanup.restoration!=='not-activated'||p.directTargetArmed||v.outcome==='prepared'||['observed','incomplete'].includes(v.outcome)&&!(formReady&&p.registration==='active'))return false;
  if(v.outcome==='observed'&&(v.phase!=='completed'||!v.cleanupComplete||!v.snapshot||v.snapshot.state!=='stopped'||v.snapshot.closed||r.roomPage!=='offers-observed'||r.scope?.response.state!=='projected'))return false;
  if(v.outcome!=='observed'&&r.scope!==null||v.snapshot!==null&&!['observed','incomplete'].includes(v.outcome))return false;
  return new TextEncoder().encode(JSON.stringify(v)).byteLength<=14336;
 }
 if(v.nativeTwoRoom!==null)return false;
 if(v.outcome==='observed'&&(v.phase!=='completed'||!v.cleanupComplete||!v.snapshot||v.snapshot.state!=='stopped'||v.snapshot.closed||v.snapshot.observations.some(row=>!row.admitted)))return false;
 if(v.outcome!=='observed'&&v.snapshot?.observations.every(row=>row.admitted))return false;
 const directReady=p.registration==='active'&&p.settle==='ready'&&p.directTargetArmed&&p.lastAction===null&&p.form===null&&p.failure==='none';
 const prepared=p.registration==='probe-complete'&&!p.directTargetArmed&&formReady;
 if(v.outcome==='prepared'!==(v.mode==='form-only'&&v.phase==='completed'&&v.cleanupComplete&&v.snapshot===null&&v.cleanup.restoration==='not-activated'&&prepared)||v.mode==='form-only'&&['observed','incomplete'].includes(v.outcome)||v.mode==='observe'&&v.outcome==='prepared'||v.mode==='observe'&&['observed','incomplete'].includes(v.outcome)&&!directReady)return false;
 return new TextEncoder().encode(JSON.stringify(v)).byteLength<=12288;
}

function validNativeTwoRoomRecord(value:unknown):value is IhgNativeTwoRoomRecord {
 if(!exactKeys(value,['landing','anchor','roomPage','scope']))return false;const r=value as unknown as IhgNativeTwoRoomRecord,l=r.landing;
 if(!exactKeys(l,['state','classes'])||!['not-reached','landed','mismatch','not-navigated'].includes(l.state)||!['not-reached','selected','none','ambiguous','changed'].includes(r.anchor)||!['not-reached','offers-observed','offers-not-observed'].includes(r.roomPage))return false;
 const c=l.classes;
 if(c!==null&&(!exactKeys(c,['path','dates','rooms','adults','children'])||!['results','other'].includes(c.path)||!['match','mismatch'].includes(c.dates)||!['two','other'].includes(c.rooms)||!['matches-input','matches-input-times-rooms','other'].includes(c.adults)||!['zero','other'].includes(c.children)))return false;
 const matching=c!==null&&c.path==='results'&&c.dates==='match'&&c.rooms==='two'&&c.children==='zero'&&c.adults!=='other';
 if(l.state==='landed'?!matching:l.state==='mismatch'?matching:c!==null)return false;
 // Each step is reached only after the previous one succeeded.
 if(l.state!=='landed'&&r.anchor!=='not-reached'||r.anchor!=='selected'&&r.roomPage!=='not-reached')return false;
 if(r.scope!==null&&(r.roomPage!=='offers-observed'||!validIhgNativeOffersScope(r.scope)))return false;
 return true;
}
class Stop extends Error {constructor(readonly outcome:IhgRequestContractOutcome,readonly phase:IhgRequestContractPhase){super(outcome);}}
export async function performIhgRequestContractObservation(request:IhgRequestContractRequest,api:IhgRequestContractFlowApi,outer:AbortSignal):Promise<IhgRequestContractResult>{
 if(!validIhgRequestContractRequest(request))throw Error('invalid-ihg-request-contract-request');
 const controller=new AbortController(),abort=()=>controller.abort();outer.addEventListener('abort',abort,{once:true});if(outer.aborted)abort();
 // The native-two-room path adds landing, room-link and room-page reads (each bounded).
 const timer=setTimeout(()=>controller.abort(),request.mode==='native-two-room'?150000:75000);let pin:IhgRequestContractPin|undefined,activated=false,restorationHandled=false,registered=false,observerBegan=false,phase:IhgRequestContractPhase='initialization',outcome:IhgRequestContractOutcome='site-changed',snapshot:IhgRequestContractSnapshot|null=null;
 const preparation:IhgRequestContractPreparation={registration:'not-started',settle:'not-started',directTargetArmed:false,lastAction:null,failure:'none',form:null};const report=(update:IhgRequestContractPreparationUpdate)=>{if(update.settle)preparation.settle=update.settle;if(update.directTargetArmed)preparation.directTargetArmed=true;if(update.lastAction)preparation.lastAction=update.lastAction;if(update.form)preparation.form=update.form;};
 const cleanup:IhgRequestContractCleanup={observerStopped:true,observerUnregistered:true,restoration:'not-activated',tabClosed:false};
 const nativeTwoRoom:IhgNativeTwoRoomRecord|null=request.mode==='native-two-room'?{landing:{state:'not-reached',classes:null},anchor:'not-reached',roomPage:'not-reached',scope:null}:null;
 const prove=async(which:'initial-account'|'final-account')=>{phase=which;const proof=await api.prove(pin!,request.expected,controller.signal);if(proof!=='authenticated')throw new Stop(proof==='signed-out'?'signed-out':proof==='identity-mismatch'?'identity-mismatch':'site-changed',which);};
 const restoreSelection=async()=>{if(!pin||!activated||restorationHandled)return;restorationHandled=true;const active=await api.activeTab(pin);if(active!==pin.tabId)cleanup.restoration='user-switched';else if(!await api.priorAvailable(pin))cleanup.restoration='prior-tab-unavailable';else{try{await api.restore(pin);cleanup.restoration='restored';}catch{cleanup.restoration='restore-failed';throw new HotelFlowError('cleanup-failed');}}};
 try{
  pin=await api.acquire(request,controller.signal);await prove('initial-account');phase='observation';await api.register(request,controller.signal);registered=true;cleanup.observerUnregistered=false;preparation.registration='active';if(request.mode==='form-only'){await api.unregister(request);registered=false;cleanup.observerUnregistered=true;preparation.registration='probe-complete';}phase='form';await api.arm(pin,request,controller.signal,report);
  if(request.mode==='form-only'){outcome='prepared';phase='completed';}
  else if(nativeTwoRoom){
   // One native form submit in the inactive owned tab; never activate, focus, guess
   // a URL or issue an offers request. Each later step needs the previous one.
   const record=nativeTwoRoom;if(!api.landing||!api.anchor||!api.room||!api.scope)throw new Stop('site-changed','form');
   phase='form';await api.submit(pin,request,controller.signal);
   phase='observation';const landed=await api.landing(pin,request,controller.signal);record.landing={state:landed.state,classes:landed.classes};
   let found:IhgNativeOffersScope|null=null;
   if(landed.state==='landed'){
    observerBegan=true;cleanup.observerStopped=false;record.anchor=await api.anchor(pin,request,controller.signal);
    if(record.anchor==='selected'){
     await api.room(pin,request,controller.signal);snapshot=await api.read(pin,request,controller.signal);if(!validIhgRequestContractSnapshot(snapshot))throw new Stop('site-changed','observation');
     record.roomPage=snapshot.observations[1]!.observed?'offers-observed':'offers-not-observed';
     if(record.roomPage==='offers-observed'){const value=await api.scope(pin,request,controller.signal);found=validIhgNativeOffersScope(value)?value:null;}
    }
    // Stop the observer on the pinned document and drop its lease before the final proof.
    const stopped=await api.stop(pin,request);if(!stopped||!validIhgRequestContractSnapshot(stopped)||stopped.state!=='stopped')throw new Stop('site-changed','observation');cleanup.observerStopped=true;observerBegan=false;
    snapshot=record.anchor==='selected'?stopped:null;
   }
   await api.unregister(request);cleanup.observerUnregistered=true;registered=false;await prove('final-account');
   const observed=record.roomPage==='offers-observed'&&found?.response.state==='projected'&&snapshot!==null&&!snapshot.closed;
   record.scope=observed?found:null;outcome=observed?'observed':'incomplete';phase=observed?'completed':'observation';
  }
  else{observerBegan=true;cleanup.observerStopped=false;phase='activation';await api.activate(pin,controller.signal);activated=true;phase='form';await api.submit(pin,request,controller.signal);phase='observation';snapshot=await api.read(pin,request,controller.signal);if(!validIhgRequestContractSnapshot(snapshot))throw new Stop('site-changed','observation');
   // Stop and unregister while the results document is still pinned. Final
   // account proof may navigate and is deliberately after capture teardown.
   snapshot=await api.stop(pin,request);if(!snapshot||!validIhgRequestContractSnapshot(snapshot)||snapshot.state!=='stopped')throw new Stop('site-changed','observation');cleanup.observerStopped=true;observerBegan=false;
   await api.unregister(request);cleanup.observerUnregistered=true;registered=false;await restoreSelection();await prove('final-account');outcome=snapshot.observations.every(row=>row.admitted)&&!snapshot.closed?'observed':'incomplete';phase=outcome==='observed'?'completed':'observation';}
 }catch(error){outcome=error instanceof Stop?error.outcome:controller.signal.aborted?(outer.aborted?'cancelled':'timeout'):error instanceof HotelFlowError&&error.reason==='timeout'?'timeout':'site-changed';phase=error instanceof Stop?error.phase:phase;preparation.failure=outcome==='incomplete'||outcome==='observed'||outcome==='prepared'?'none':outcome;}
 finally{
  clearTimeout(timer);outer.removeEventListener('abort',abort);const originalOutcome=outcome,originalPhase=phase;phase='cleanup';
  if(pin&&observerBegan){try{const stopped=await api.stop(pin,request);if(stopped&&validIhgRequestContractSnapshot(stopped)&&stopped.state==='stopped'){cleanup.observerStopped=true;snapshot=stopped;}}catch{cleanup.observerStopped=false;}}
  if(registered){try{await api.unregister(request);cleanup.observerUnregistered=true;registered=false;}catch{cleanup.observerUnregistered=false;}}
  if(pin&&activated&&!restorationHandled){try{await restoreSelection();}catch{cleanup.restoration='restore-failed';}}
  if(pin){try{await api.close(pin);cleanup.tabClosed=true;}catch{cleanup.tabClosed=false;}}
  const complete=cleanup.observerStopped&&cleanup.observerUnregistered&&cleanup.tabClosed&&cleanup.restoration!=='restore-failed';if(!complete){outcome='cleanup-failed';phase='cleanup';preparation.failure='cleanup-failed';snapshot=null;}else{outcome=originalOutcome;phase=originalPhase;if(!['observed','incomplete'].includes(outcome))snapshot=null;}
  // Capture is withheld unless the observation completed and cleanup was confirmed.
  if(nativeTwoRoom&&outcome!=='observed')nativeTwoRoom.scope=null;
 }
 return {kind:'hotel-ihg-request-contract-v1',source:'ihg',profile:request.profile,mode:request.mode,outcome,phase,cleanupComplete:cleanup.observerStopped&&cleanup.observerUnregistered&&cleanup.tabClosed&&cleanup.restoration!=='restore-failed',cleanup,preparation,snapshot,nativeTwoRoom};
}
