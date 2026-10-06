import {HotelError} from './errors.js';
import {hotelCredentials,credentialStoreUnavailable} from './credentials.js';
import {Sessions,connect,validate} from './session.js';
import {isHotelSource,hotelSourceCatalog,type HotelSource} from './sources.js';
import {hotelProvider} from './providers/registry.js';
import {connectHotelBrowser} from './browser-connection.js';
import {readBoundHotelConnection,hiltonRecoverySuppressed,hasHiltonRecoverySuppression} from './hotel-browser-state.js';
import {connectIhgOrdinaryBrowser,assertIhgOrdinaryContext,type IhgOrdinaryContext,readBoundIhgOrdinaryConnection,ihgRecoverySuppressed,hasIhgRecoverySuppression,retainIhgRecoverySuppression} from './ihg-browser-account.js';
import {readHyattAccountBinding,readHyattRecoveryIdentity,hyattRecoverySuppressed,hasHyattRecoverySuppression} from './hyatt-account-state.js';
import {connectHyattAccount,retainHyattRecoverySuppression} from './hyatt-account-connect.js';
import {connectMarriottAccount,retainMarriottRecoverySuppression} from './marriott-account-connect.js';
import {hasMarriottRecoverySuppression,marriottRecoverySuppressed} from './marriott-account-state.js';
import {marriottWorkerStateAccess} from '../../credential-worker/src/marriott-state.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

const hiltonSuppressionEvents=new Set<RecoveryEvent>(['password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized','password-submit-not-ready','password-submit-handler-error']);
// Value-free worker stage events surfaced as the private diagnostic step.
const recoveryStepPrefixes:Record<HotelSource,readonly string[]>={
 hilton:['hilton-recovery-','hilton-account-','hilton-submit-'],
 ihg:['ihg-recovery-','ihg-account-','ihg-proof-'],
 hyatt:['hyatt-recovery-','hyatt-account-','hyatt-bootstrap-','marriott-recovery-','marriott-proof-','marriott-response-'],
 marriott:['hyatt-recovery-','hyatt-account-','hyatt-bootstrap-','marriott-recovery-','marriott-proof-','marriott-response-'],
};
export function hotelRecoveryStep(source:HotelSource,events:readonly RecoveryEvent[]):string|undefined{
 const prefixes=recoveryStepPrefixes[source];return events.filter(event=>prefixes.some(prefix=>event.startsWith(prefix))).join(':')||undefined;
}
export const hasHiltonSuppressionEvidence=(events:readonly RecoveryEvent[])=>events.some(event=>hiltonSuppressionEvents.has(event));
// Hilton recovery that ended at the initial account check on a still-incomplete
// document, with the worker's proven pre-submission release: no password was entered.
const hiltonNotReadyEvents:readonly RecoveryEvent[]=['hilton-recovery-initial-account','hilton-account-sdk-false-document-incomplete','hilton-recovery-pre-submit-no-effect'];
// Narrow: only Hilton, only that exact receipt, and only its two worker results
// (unknown-page, or a structured timeout reported as network-error).
export function hiltonNotReadyFailure(source:HotelSource,events:readonly RecoveryEvent[],error:unknown,step?:string):HotelError|undefined{
 if(source!=='hilton'||!(error instanceof HotelError)||(error.code!=='LOGIN_UNCONFIRMED'&&error.code!=='NETWORK_ERROR'))return undefined;
 return hiltonNotReadyEvents.every(event=>events.includes(event))&&!hasHiltonSuppressionEvidence(events)?new HotelError('LOGIN_NOT_READY',step):undefined;
}

// Surface only the worker's final, value-free recovery category. A successful
// session check alone never becomes a saved-password acceptance claim.
export function ihgRecoverySuccessMessage(events:readonly RecoveryEvent[]):string|undefined {
 const messages:Record<string,string>={
  'ihg-success-password-verified':'IHG signed in automatically using saved credentials.',
  'ihg-success-session-reused':'IHG restored access using an existing session; no password submission was verified.',
  'ihg-success-human-completed':'IHG sign-in completed with human assistance.',
  'ihg-success-unclassified':'IHG account access restored; the login method was not verified.',
 };
 const matches=events.filter(event=>Object.hasOwn(messages,event));
 return matches.length===1?messages[matches[0]!]:undefined;
}
// Hilton's worker emits the same kind of final category after every proof;
// `password-accepted` alone states that saved credentials were used.
export function hiltonRecoverySuccessMessage(events:readonly RecoveryEvent[]):string|undefined {
 const messages:Record<string,string>={
  'hilton-success-password-accepted':'Hilton signed in automatically using saved credentials.',
  'hilton-success-session-reused':'Hilton restored access using an existing session; no password submission was verified.',
  'hilton-success-human-completed':'Hilton sign-in completed with human assistance.',
  'hilton-success-unclassified':'Hilton account access restored; the login method was not verified.',
 };
 const matches=events.filter(event=>Object.hasOwn(messages,event));
 return matches.length===1?messages[matches[0]!]:undefined;
}

// Called only after a successful worker result. Marriott's response phase is
// reached after an acknowledged submit or human observation; exclude the latter.
export function marriottRecoverySuccessMessage(events:readonly RecoveryEvent[]):string {
 if(events.includes('verification-ready'))return 'Marriott sign-in completed with human assistance.';
 const evidence:RecoveryEvent[]=['marriott-recovery-armed','marriott-recovery-response','account-verified','session-authenticated'];
 if(evidence.every(event=>events.includes(event)))return 'Marriott saved-credential submission was acknowledged and the selected account was verified afterwards.';
 return 'Marriott account access restored; the login method was not verified.';
}

// hyattAccount:'bootstrap' is chosen only by the Hyatt connector after a
// positively signed-out unbound preflight. Every other caller recovers bound.
export interface HotelRecoveryOptions {hyattAccount?:'bootstrap'}
export async function recoverHotel(source:HotelSource,profile:string,options?:HotelRecoveryOptions):Promise<void>;
export async function recoverHotel(profile:string):Promise<void>;
export async function recoverHotel(sourceOrProfile:string,selectedProfile?:string,options:HotelRecoveryOptions={}):Promise<void>{
 const source=selectedProfile===undefined?'ihg':sourceOrProfile,profile=selectedProfile??sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 validate(source,profile);
 if(options.hyattAccount!==undefined&&(source!=='hyatt'||options.hyattAccount!=='bootstrap'))throw new HotelError('INVALID_INPUT');
 const bootstrap=options.hyattAccount==='bootstrap';
 if(source==='hilton'&&hasHiltonRecoverySuppression(new Sessions().ensure(source,profile))){
  const directory=new Sessions().ensure(source,profile),{binding}=readBoundHotelConnection(directory,source,profile);
  if(hiltonRecoverySuppressed(directory,binding))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
 }
 if(source==='ihg'&&hasIhgRecoverySuppression(new Sessions().ensure(source,profile))){
  const directory=new Sessions().ensure(source,profile),{binding}=readBoundIhgOrdinaryConnection(profile);
  if(ihgRecoverySuppressed(directory,binding))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
 }
 if(source==='hyatt'&&hasHyattRecoverySuppression(profile)){
  // Bootstrap has no binding yet; its suppression scope is the unbound transport.
  const identity=bootstrap?readHyattRecoveryIdentity(profile):readHyattAccountBinding(profile).binding;
  if(hyattRecoverySuppressed(profile,identity))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
 }
 if(source==='marriott'){
  const directory=new Sessions().ensure(source,profile);let state;
  try{state=marriottWorkerStateAccess.read(directory,profile);}catch{throw new HotelError('HOTEL_BROWSER_STATE_INVALID');}
  if(marriottWorkerStateAccess.suppressed(directory,state)||state.binding&&hasMarriottRecoverySuppression(profile)&&marriottRecoverySuppressed(profile,state.binding))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
 }
 let mismatch=false,formMissing=false,accessDenied=false,receipt:readonly RecoveryEvent[]=[],extensionFailure:HotelError['code']|undefined,recoveryStep:string|undefined;
 try{await hotelCredentials('recover',source,profile,()=>console.error(`${hotelSourceCatalog[source].label} requires human verification in its login page.`),events=>{
  mismatch=events.includes('account-mismatch');accessDenied=events.includes('hotel-access-denied');formMissing=events.some(event=>event==='hotel-form-unrecognized'||String(event)===`${source}-form-unrecognized`)&&!events.includes('password-form-action');
  if(source==='hilton'){
   recoveryStep=hotelRecoveryStep(source,events);receipt=events;
   if(events.includes('hotel-cleanup-failed'))extensionFailure='HOTEL_CLEANUP_FAILED';
   else if(events.includes('hotel-budget-insufficient'))extensionFailure='RECOVERY_BUDGET_INSUFFICIENT';
   else if(events.includes('extension-reload-required'))extensionFailure='HOTEL_BROWSER_UPDATE_REQUIRED';
   else if(events.includes('extension-browser-required')||events.includes('extension-connection-required'))extensionFailure='HOTEL_BROWSER_CONNECTION_REQUIRED';
   else if(events.includes('extension-permission-required'))extensionFailure='HOTEL_BROWSER_PERMISSION_REQUIRED';
   else if(events.includes('extension-busy'))extensionFailure='PROFILE_BUSY';
   else if(events.includes('extension-cancelled'))extensionFailure='LOGIN_CANCELLED';
   else if(hasHiltonSuppressionEvidence(events))extensionFailure='CREDENTIAL_RECOVERY_SUPPRESSED';
  }else if(source==='ihg'){
   receipt=events;
   recoveryStep=hotelRecoveryStep(source,events);
   if(events.includes('hotel-cleanup-failed'))extensionFailure='HOTEL_CLEANUP_FAILED';
   else if(events.includes('hotel-budget-insufficient'))extensionFailure='RECOVERY_BUDGET_INSUFFICIENT';
   else if(events.includes('extension-reload-required'))extensionFailure='HOTEL_BROWSER_UPDATE_REQUIRED';
   else if(events.includes('extension-browser-required')||events.includes('extension-connection-required'))extensionFailure='HOTEL_BROWSER_CONNECTION_REQUIRED';
   else if(events.includes('extension-permission-required'))extensionFailure='HOTEL_BROWSER_PERMISSION_REQUIRED';
   else if(events.includes('extension-busy'))extensionFailure='PROFILE_BUSY';
   else if(events.includes('extension-cancelled'))extensionFailure='LOGIN_CANCELLED';
   else if(events.includes('password-effect-unknown'))extensionFailure='CREDENTIAL_RECOVERY_SUPPRESSED';
  }else if(source==='hyatt'||source==='marriott'){
   if(source==='marriott')receipt=events;
   recoveryStep=hotelRecoveryStep(source,events);
   if(events.includes('hotel-cleanup-failed'))extensionFailure='HOTEL_CLEANUP_FAILED';
   else if(events.includes('hotel-budget-insufficient'))extensionFailure='RECOVERY_BUDGET_INSUFFICIENT';
   else if(events.includes('extension-reload-required'))extensionFailure='HOTEL_BROWSER_UPDATE_REQUIRED';
   else if(events.includes('extension-browser-required')||events.includes('extension-connection-required'))extensionFailure='HOTEL_BROWSER_CONNECTION_REQUIRED';
   else if(events.includes('extension-permission-required'))extensionFailure='HOTEL_BROWSER_PERMISSION_REQUIRED';
   else if(events.includes('extension-busy'))extensionFailure='PROFILE_BUSY';
   else if(events.includes('extension-cancelled'))extensionFailure='LOGIN_CANCELLED';
   else if(events.includes('password-effect-unknown'))extensionFailure='CREDENTIAL_RECOVERY_SUPPRESSED';
  }
 },bootstrap?{hyattAccount:'bootstrap'}:undefined);
  if(source==='ihg'){const message=ihgRecoverySuccessMessage(receipt);if(message)console.error(message);}
  if(source==='hilton'){const message=hiltonRecoverySuccessMessage(receipt);if(message)console.error(message);}
  if(source==='marriott')console.error(marriottRecoverySuccessMessage(receipt));
 }
 catch(error){if(extensionFailure)throw new HotelError(extensionFailure,recoveryStep);
  const notReady=hiltonNotReadyFailure(source,receipt,error,recoveryStep);if(notReady)throw notReady;if(mismatch)throw new HotelError('IDENTITY_MISMATCH',recoveryStep);if(accessDenied)throw new HotelError('ACCESS_DENIED',recoveryStep);if(formMissing)throw new HotelError('LOGIN_FORM_UNRECOGNIZED',recoveryStep);if(recoveryStep&&error instanceof HotelError&&!credentialStoreUnavailable(error))throw new HotelError(error.code,recoveryStep);throw error;}
}
// Ordinary IHG operations retain their exact account/installation across the
// unlocked native-helper tier. Only a parsed unavailable-store result permits
// manual login; suppression and ambiguous password outcomes remain terminal.
interface IhgRecoveryOptions {sessions?:Sessions;signal?:AbortSignal;recover?:()=>Promise<void>;hostFactory?:NonNullable<Parameters<typeof connectIhgOrdinaryBrowser>[2]>['hostFactory'];onHumanLogin?:(message:string)=>void}
type IhgRecoveryWork<T>=(context:IhgOrdinaryContext|undefined,signal:AbortSignal)=>Promise<T>;
export function withIhgRecovery(profile:string,work:IhgRecoveryWork<void>,options:IhgRecoveryOptions&{completeAfterManual:true}):Promise<void>;
export function withIhgRecovery<T>(profile:string,work:IhgRecoveryWork<T>,options?:IhgRecoveryOptions&{completeAfterManual?:false}):Promise<T>;
export async function withIhgRecovery<T>(profile:string,work:IhgRecoveryWork<T>,options:IhgRecoveryOptions&{completeAfterManual?:boolean}={}):Promise<T|void>{
 validate('ihg',profile);const sessions=options.sessions??new Sessions();
 const controller=new AbortController(),signal=options.signal??controller.signal,interrupt=()=>controller.abort();
 if(!options.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 const cancelled=()=>{if(signal.aborted)throw new HotelError('LOGIN_CANCELLED');};
 try{
  cancelled();let context:IhgOrdinaryContext|undefined;
  try{context=readBoundIhgOrdinaryConnection(profile,sessions);}catch(error){if(!(error instanceof HotelError)||error.code!=='HOTEL_ACCOUNT_CONNECT_REQUIRED')throw error;}
  // First-time setup retains its existing explicit account-confirmation path.
  if(!context)return await work(undefined,signal);
  try{return await work(context,signal);}catch(error){
   if(!(error instanceof HotelError)||!['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(error.code))throw error;
  }
  cancelled();assertIhgOrdinaryContext(profile,context,sessions);
  let manualCompleted=false;
  try{await (options.recover??(()=>recoverHotel('ihg',profile)))();}
  catch(error){
   const unavailable=credentialStoreUnavailable(error);if(!unavailable)throw error;
   cancelled();assertIhgOrdinaryContext(profile,context,sessions);
   let notified=false;
   await connectIhgOrdinaryBrowser(profile,'manual',{sessions,signal,expectedContext:context,hostFactory:options.hostFactory,onProgress:event=>{
    if(event!=='login-required'||notified)return;notified=true;
    const why={'not-enrolled':'No saved IHG credentials are available','vault-locked':'The credential store is locked','access-denied':'The credential store denied access'}[unavailable];
    (options.onHumanLogin??console.error)(why+'. Complete IHG sign-in in the owned Chrome tab. Completion is detected automatically.');
   }});
   manualCompleted=true;
  }
  cancelled();assertIhgOrdinaryContext(profile,context,sessions);
  // A verified manual account operation already completes setup/check.
  if(manualCompleted&&options.completeAfterManual)return;
  try{return await work(context,signal);}catch(error){
   if(error instanceof HotelError&&['SIGNED_OUT','IDENTITY_UNVERIFIED','IDENTITY_MISMATCH'].includes(error.code)){
    // Unavailable saved credentials never caused a saved-password action.
    // A search that loses the human session must not invent such evidence.
    if(manualCompleted){if(error.code==='IDENTITY_MISMATCH')throw error;throw new HotelError('RECOVERY_FAILED',error.step);}
    await retainIhgRecoverySuppression(profile,sessions);throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
   }
   throw error;
  }
 }finally{if(!options.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}

// Work closes its browser and releases the shared OS lock before recovery.
export function withHotelRecovery<T>(source:HotelSource,profile:string,work:()=>Promise<T>,recover?:()=>Promise<void>):Promise<T>;
export function withHotelRecovery<T>(profile:string,work:()=>Promise<T>,recover?:()=>Promise<void>):Promise<T>;
export async function withHotelRecovery<T>(sourceOrProfile:string,profileOrWork:string|(()=>Promise<T>),workOrRecover?:(()=>Promise<T>)|(()=>Promise<void>),selectedRecover?:()=>Promise<void>):Promise<T>{
 const explicit=typeof profileOrWork==='string';
 const source=explicit?sourceOrProfile:'ihg',profile=explicit?profileOrWork:sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 validate(source,profile);
 const work=(explicit?workOrRecover:profileOrWork) as ()=>Promise<T>;
 const recover=(explicit?selectedRecover:workOrRecover) as (()=>Promise<void>)|undefined;
 // Hilton recovery requires the private, validated ordinary-browser context.
 // A generic error code from another caller must not migrate credentials.
 if(source==='hilton')return work();
 try{return await work();}catch(error){
  if(!(error instanceof HotelError)||!['SIGNED_OUT','IDENTITY_UNVERIFIED'].includes(error.code))throw error;
  await (recover??(()=>recoverHotel(source,profile)))();
  try{return await work();}catch(next){
   if(next instanceof HotelError&&['SIGNED_OUT','IDENTITY_UNVERIFIED','IDENTITY_MISMATCH'].includes(next.code)){
    if(source==='ihg')await retainIhgRecoverySuppression(profile);
    if(source==='hyatt')await retainHyattRecoverySuppression(profile);
    if(source==='marriott')await retainMarriottRecoverySuppression(profile);
    throw new HotelError(source==='ihg'||source==='hyatt'||source==='marriott'?'CREDENTIAL_RECOVERY_SUPPRESSED':'RECOVERY_FAILED');
   }
   throw next;
  }
 }
}
export async function setupHotel(source:HotelSource,profile:string):Promise<void>;
export async function setupHotel(profile:string):Promise<void>;
export async function setupHotel(sourceOrProfile:string,selectedProfile?:string):Promise<void>{
 const source=selectedProfile===undefined?'ihg':sourceOrProfile,profile=selectedProfile??sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 validate(source,profile);
 if(source==='hilton')return connectHotelBrowser(source,profile,'setup');
 if(source==='hyatt')return connectHyattAccount(profile,'setup');
 if(source==='marriott'){
  return connectMarriottAccount(profile,'setup');
 }
 hotelProvider(source);
 new Sessions().ensure(source,profile);
 const status=await hotelCredentials('status',source,profile);
 if(status==='not-enrolled'){
  console.error(`Enter your ${hotelSourceCatalog[source].label} sign-in in the native Keychain dialog. Credentials stay on this device.`);
  await hotelCredentials('enroll',source,profile);
 }
 await withHotelRecovery(source,profile,()=>connect(source,profile,false,new Sessions(),false,true));
}
