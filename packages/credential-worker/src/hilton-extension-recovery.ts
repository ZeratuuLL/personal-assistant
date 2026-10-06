import {hotelAccountStages,type HotelAccountStage} from '../../browser-extension/src/hotel/protocol.js';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {clearRecoveryCredential,recoveryResultMatchesRequest,recoveryHumanTimeoutMs,type HiltonRecoveryRequest,type HiltonRecoveryScope} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {hiltonState,type HiltonRecoverySuppression} from '../../hotel-state/src/hilton.js';
const {readBoundHotelConnection,hiltonRecoverySuppressed,suppressHiltonRecovery,clearHiltonRecoverySuppression}=hiltonState;
import type {Credential} from './recovery.js';
import type {HiltonSuccessCategory,RecoveryEvent,RecoveryResult} from './outcome.js';

const automaticBudgetMs=88000,cleanupReserveMs=8000,reconnectLimitMs=20000;
// Pre-submission evidence. The extension advances its phase only forward and
// places the credential in the page only after entering `submission`, so a
// validated result whose last phase is one of these never filled or submitted.
// Only these failure statuses may release the attempt's own marker;
// identity-mismatch (a different signed-in account) is conservatively excluded.
const preSubmissionPhases=['initialization','initial-account','login-document','form'] as const;
const noEffectStatuses=['unknown-page','site-changed','access-denied','budget-insufficient','timeout','network-error','browser-required','permission-required'] as const;
interface Runtime {
 signal:AbortSignal;startedAt:number;onEvent:(event:RecoveryEvent)=>void;onVerificationReady:()=>void;
 hostFactory?:typeof createHotelHost;now?:()=>number;
}
// The native helper already holds the source/profile lock. This path reads only
// the existing Hotels connection and never starts or attaches a managed browser.
export async function recoverHiltonExtensionAccount(directory:string,profile:string,credential:Credential,runtime:Runtime):Promise<RecoveryResult>{
 const now=runtime.now??Date.now,controller=new AbortController();
 const abort=()=>controller.abort();
 runtime.signal.addEventListener('abort',abort,{once:true});
 if(runtime.signal.aborted)abort();
 let host:HotelHost|undefined,request:HiltonRecoveryRequest|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 let verification=false,result:RecoveryResult='failed',hostClosed=false,proven=false,preSubmission=false;
 let initial:ReturnType<typeof readBoundHotelConnection>|undefined,marker:HiltonRecoverySuppression|undefined,success:HiltonSuccessCategory|undefined;
 const remaining=()=>Math.floor(runtime.startedAt+automaticBudgetMs-cleanupReserveMs-now());
 const arm=(milliseconds:number)=>{clearTimeout(timer);timer=setTimeout(abort,Math.max(0,milliseconds));};
 const emit=runtime.onEvent;
 const run=async():Promise<RecoveryResult>=>{
  if(controller.signal.aborted)return 'failed';
  initial=readBoundHotelConnection(directory,'hilton',profile);
  const {connection,binding}=initial;
  if(hiltonRecoverySuppressed(directory,binding)){emit('password-effect-unknown');return 'unknown-page';}
  const scope:HiltonRecoveryScope={source:'hilton',profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest}};
  if(remaining()<1000){emit('hotel-budget-insufficient');return 'network-error';}
  arm(remaining());
  host=await (runtime.hostFactory??createHotelHost)(connection,{cleanupTimeoutMs:cleanupReserveMs});
  await host.wait(controller.signal,Math.min(reconnectLimitMs,Math.max(0,remaining())));
  if(controller.signal.aborted)return 'failed';
  if(remaining()<1000){emit('hotel-budget-insufficient');return 'network-error';}
  // Credential-free v13 capability probe before any credential dispatch, bounded
  // by its own timer and the absolute deadline abort. An older extension or host
  // fails here; no credential request is built and nothing is armed.
  if(!host.prepareHiltonRecovery){emit('extension-reload-required');return 'failed';}
  await host.prepareHiltonRecovery(controller.signal);
  // The extension is promised only the time actually left after the probe.
  const automaticTimeoutMs=Math.min(80000,remaining());
  if(controller.signal.aborted)return 'failed';
  if(automaticTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
  // Arm before the credential leaves this process. Only a verified exact proof
  // with a clean close and unchanged state clears it; every other outcome keeps it.
  marker=suppressHiltonRecovery(directory,binding);
  request={...scope,action:'recover',credential,automaticTimeoutMs};
  const recovered=await host.recover(request,controller.signal,()=>{
   if(verification||controller.signal.aborted)throw new HotelHostError('invalid-response');
   clearRecoveryCredential(request);
   verification=true;arm(recoveryHumanTimeoutMs);
   emit('verification-ready');runtime.onVerificationReady();
  });
  if(!recoveryResultMatchesRequest(recovered,scope))return 'failed';
  // Only a structured, validated result can carry pre-submission evidence.
  preSubmission=recovered.status!=='authenticated'&&!verification&&(preSubmissionPhases as readonly string[]).includes(recovered.phase??'')&&(noEffectStatuses as readonly string[]).includes(recovered.status);
  if(['password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized','password-submit-not-ready','password-submit-handler-error'].includes(recovered.status)||recovered.status==='identity-mismatch'&&recovered.phase==='final-account'){
   // Already armed before dispatch; record the finite category.
   emit(recovered.status==='password-submit-not-ready'?'password-submit-not-ready':recovered.status==='password-submit-handler-error'?'password-submit-handler-error':recovered.status==='password-native-invalid'?'password-native-invalid':recovered.status==='password-submit-not-reached'?'password-submit-not-reached':recovered.status==='password-submit-unhandled'?'password-submit-unhandled':recovered.status==='password-request-unobserved'?'password-request-unobserved':recovered.status==='password-akamai-replay'?'password-akamai-replay':recovered.status==='password-rhf-invalid'?'password-rhf-invalid':recovered.status==='password-rhf-reset'?'password-rhf-reset':recovered.status==='password-submit-no-request'?'password-submit-no-request':recovered.status==='password-response-unfinished'?'password-response-unfinished':recovered.status==='password-response-unrecognized'?'password-response-unrecognized':'password-effect-unknown');
  }
  if(recovered.status!=='authenticated'){
   if(recovered.phase)emit(`hilton-recovery-${recovered.phase}`);
   if(recovered.stage&&hotelAccountStages.includes(recovered.stage as HotelAccountStage))emit(`hilton-account-${recovered.stage as HotelAccountStage}`);
   // Already validated: only a never-ready submit check in `submission` carries it.
   if(recovered.readiness){emit(`hilton-submit-first-${recovered.readiness.first}`);emit(`hilton-submit-last-${recovered.readiness.last}`);emit(`hilton-submit-checks-${recovered.readiness.checks}`);}
  }
  switch(recovered.status){
   case 'authenticated':
    // Explicit exact proof; success events wait for close, continuity and clear.
    if(recovered.proof.salt!==scope.expected.salt||recovered.proof.identityDigest!==scope.expected.identityDigest)return 'failed';
    // The extension's human marker must agree with this worker's own verification
    // callback; a contradiction is never success and keeps the marker.
    if((recovered.human==='completed')!==verification)return 'failed';
    success=recovered.human==='completed'?'human-completed':recovered.passwordSubmission===true?'password-accepted':recovered.passwordSubmission===false?'session-reused':'unclassified';
    proven=true;return 'authenticated';
   case 'identity-mismatch':emit('account-mismatch');return 'failed';
   case 'credential-rejected':emit('credential-rejected');return 'credential-rejected';
   case 'access-denied':emit('hotel-access-denied');return 'failed';
   case 'password-effect-unknown':case 'password-native-invalid':case 'password-submit-not-reached':case 'password-submit-unhandled':case 'password-request-unobserved':case 'password-akamai-replay':case 'password-rhf-invalid':case 'password-rhf-reset':case 'password-submit-no-request':case 'password-response-unfinished':case 'password-response-unrecognized':case 'password-submit-not-ready':case 'password-submit-handler-error':emit('unknown-page');return 'unknown-page';
   case 'challenge':emit('verification-ready');return 'verification-required';
   case 'unknown-page':case 'site-changed':emit('unknown-page');return 'unknown-page';
   case 'budget-insufficient':emit('hotel-budget-insufficient');return 'network-error';
   case 'timeout':case 'network-error':emit('extension-network-error');return 'network-error';
   case 'browser-required':emit('extension-browser-required');return 'failed';
   case 'permission-required':emit('extension-permission-required');return 'failed';
   case 'cancelled':emit('extension-cancelled');return 'failed';
   case 'cleanup-failed':emit('hotel-cleanup-failed');return 'failed';
   default:emit('unknown-page');return 'unknown-page';
  }
 };
 try{result=await run();}catch(error){
  if(error instanceof HotelHostError){
   if(error.reason==='busy')emit('extension-busy');
   else if(error.reason==='update-required')emit('extension-reload-required');
   else if(error.reason==='connection-required')emit('extension-connection-required');
   else if(error.reason==='cleanup-failed')emit('hotel-cleanup-failed');
   else if(error.reason==='timeout'){emit('extension-network-error');result='network-error';}
   else if(error.reason==='cancelled')emit('extension-cancelled');
  }
 }finally{
  clearRecoveryCredential(request??{credential});
  try{await host?.close();hostClosed=!!host;}catch{emit('hotel-cleanup-failed');result='failed';}
  clearTimeout(timer);runtime.signal.removeEventListener('abort',abort);
  if(controller.signal.aborted)result='failed';
 }
 if(result!=='authenticated'){
  // A failure proven to have happened before any credential reached the page
  // releases exactly this attempt's marker: no human verification, a clean host
  // close, no abort, and unchanged connection and binding. The original failure
  // result is kept; the receipt event follows only a successful exact clear.
  // Every other failure keeps the marker.
  if(preSubmission&&!verification&&hostClosed&&!controller.signal.aborted&&initial&&marker){
   let cleared=false;
   try{
    const current=readBoundHotelConnection(directory,'hilton',profile);
    cleared=JSON.stringify(current)===JSON.stringify(initial)&&clearHiltonRecoverySuppression(directory,initial.binding,marker);
   }catch{cleared=false;}
   if(cleared){try{emit('hilton-recovery-pre-submit-no-effect');}catch{}}
  }
  return result;
 }
 // Success requires the exact proof, a clean host close, unchanged connection and
 // binding, and a successful clear of this attempt's own marker. Any failure here
 // keeps the marker.
 if(!proven||!hostClosed||!initial||!marker)return 'failed';
 try{
  const current=readBoundHotelConnection(directory,'hilton',profile);
  if(JSON.stringify(current)!==JSON.stringify(initial))return 'failed';
  if(!clearHiltonRecoverySuppression(directory,initial.binding,marker))return 'failed';
 }catch{return 'failed';}
 // Exactly one success category, only after the proof, clean close, continuity and clear.
 try{emit('account-verified');emit('session-authenticated');emit(`hilton-success-${success??'unclassified'}`);}catch{}
 return 'authenticated';
}
