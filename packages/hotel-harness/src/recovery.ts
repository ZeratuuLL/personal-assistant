import { credentialStoreUnavailable,hotelCredentials } from './credentials.js';
import { HotelError } from './errors.js';
import { hasHiltonRecoverySuppression,hiltonRecoverySuppressed,readBoundHotelConnection } from './hotel-browser-state.js';
import { hasIhgRecoverySuppression,ihgRecoverySuppressed,readBoundIhgOrdinaryConnection } from './providers/ihg/account.js';
import { Sessions,validate } from './session.js';
import { hotelSourceCatalog,isHotelSource,type HotelSource } from './sources.js';

import { marriottWorkerStateAccess } from '../../credential-worker/src/marriott-state.js';
import type { RecoveryEvent } from '../../credential-worker/src/outcome.js';
import { hasMarriottRecoverySuppression,marriottRecoverySuppressed } from './providers/marriott/state.js';

const hiltonSuppressionEvents=new Set<RecoveryEvent>(['password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized','password-submit-not-ready','password-submit-handler-error']);
// Value-free worker stage events surfaced as the private diagnostic step.
const recoveryStepPrefixes:Record<HotelSource,readonly string[]>={
 hilton:['hilton-recovery-','hilton-account-','hilton-submit-'],
 ihg:['ihg-recovery-','ihg-account-','ihg-proof-'],

 marriott:['marriott-recovery-','marriott-proof-','marriott-response-'],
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

export interface HotelRecoveryOptions {}
export async function recoverHotel(source:HotelSource,profile:string,options?:HotelRecoveryOptions):Promise<void>;
export async function recoverHotel(profile:string):Promise<void>;
export async function recoverHotel(sourceOrProfile:string,selectedProfile?:string,options:HotelRecoveryOptions={}):Promise<void>{
 const source=selectedProfile===undefined?'ihg':sourceOrProfile,profile=selectedProfile??sourceOrProfile;
 if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
 validate(source,profile);

 if(source==='hilton'&&hasHiltonRecoverySuppression(new Sessions().ensure(source,profile))){
  const directory=new Sessions().ensure(source,profile),{binding}=readBoundHotelConnection(directory,source,profile);
  if(hiltonRecoverySuppressed(directory,binding))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
 }
 if(source==='ihg'&&hasIhgRecoverySuppression(new Sessions().ensure(source,profile))){
  const directory=new Sessions().ensure(source,profile),{binding}=readBoundIhgOrdinaryConnection(profile);
  if(ihgRecoverySuppressed(directory,binding))throw new HotelError('CREDENTIAL_RECOVERY_SUPPRESSED');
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
  }else if(source==='marriott'){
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
 },undefined);
  if(source==='ihg'){const message=ihgRecoverySuccessMessage(receipt);if(message)console.error(message);}
  if(source==='hilton'){const message=hiltonRecoverySuccessMessage(receipt);if(message)console.error(message);}
  if(source==='marriott')console.error(marriottRecoverySuccessMessage(receipt));
 }
 catch(error){if(extensionFailure)throw new HotelError(extensionFailure,recoveryStep);
  const notReady=hiltonNotReadyFailure(source,receipt,error,recoveryStep);if(notReady)throw notReady;if(mismatch)throw new HotelError('IDENTITY_MISMATCH',recoveryStep);if(accessDenied)throw new HotelError('ACCESS_DENIED',recoveryStep);if(formMissing)throw new HotelError('LOGIN_FORM_UNRECOGNIZED',recoveryStep);if(recoveryStep&&error instanceof HotelError&&!credentialStoreUnavailable(error))throw new HotelError(error.code,recoveryStep);throw error;}
}
