import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import type {Connection} from '../../browser-extension/src/install.js';
import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import type {MarriottReadShape} from '../../browser-extension/src/hotel/providers/marriott/account-page.js';
import {validMarriottAccountProofResult,marriottAccountProofBudgetMs,marriottAccountProofMarginMs,type MarriottAccountProofRequest,type MarriottAccountProofResult} from '../../browser-extension/src/hotel/providers/marriott/account-protocol.js';
import {clearRecoveryCredential,recoveryHumanTimeoutMs,recoveryResultMatchesRequest,marriottFormStages,marriottResponseStages,type MarriottFormStage,type MarriottResponseStage,type MarriottRecoveryRequest,type MarriottRecoveryScope,type HiltonRecoveryResult} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {marriottWorkerStateAccess,type MarriottWorkerStateAccess} from './marriott-state.js';
import type {Credential} from './recovery.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';

const automaticBudgetMs=88000,cleanupReserveMs=8000,proofReserveMs=22000,reconnectLimitMs=20000;
export interface MarriottRecoveryHost {
 wait(signal:AbortSignal,timeout:number):Promise<void>;
 marriottAccountProof(request:MarriottAccountProofRequest,signal:AbortSignal,timeout:number):Promise<MarriottAccountProofResult>;
 recoverMarriott(request:MarriottRecoveryRequest,signal:AbortSignal,onVerificationReady:()=>void):Promise<HiltonRecoveryResult>;
 close():Promise<void>;
}
type HostFactory=(connection:Connection,options:{cleanupTimeoutMs:number})=>Promise<MarriottRecoveryHost>;
interface Runtime {signal:AbortSignal;startedAt:number;onEvent:(event:RecoveryEvent)=>void;onVerificationReady:()=>void;hostFactory?:HostFactory;state?:MarriottWorkerStateAccess;now?:()=>number}

// This worker is invoked while the native accessor holds the Marriott target
// and selected Hilton transport locks. It never launches a browser. A session
// proof is attempted before credential dispatch, and a post-submit proof must
// succeed independently before a new binding is written or an existing binding
// is accepted.
export async function recoverMarriottExtensionAccount(directory:string,profile:string,credential:Credential,runtime:Runtime):Promise<RecoveryResult>{
 const expectedDirectory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','marriott',profile);
 if(path.resolve(directory)!==path.resolve(expectedDirectory)||'lastName' in credential)return 'failed';
 const stateAccess=runtime.state??marriottWorkerStateAccess,now=runtime.now??Date.now,controller=new AbortController(),abort=()=>controller.abort();runtime.signal.addEventListener('abort',abort,{once:true});if(runtime.signal.aborted)abort();
 let host:MarriottRecoveryHost|undefined,request:MarriottRecoveryRequest|undefined,timer:ReturnType<typeof setTimeout>|undefined,result:RecoveryResult='failed',initialState:ReturnType<MarriottWorkerStateAccess['read']>|undefined,proof:{salt:string;identityDigest:string}|undefined,suppressionArmed=false,hostClosed=false;
 let deadlineAt=runtime.startedAt+automaticBudgetMs-cleanupReserveMs;const remaining=()=>Math.floor(deadlineAt-now()),arm=(ms:number)=>{clearTimeout(timer);timer=setTimeout(abort,Math.max(0,ms));},emit=runtime.onEvent;
 const proofRequest=(salt:string):MarriottAccountProofRequest=>({source:'marriott',profile,action:'read-marriott-account-proof-v1',salt});
 const account=async(salt:string,timeout:number)=>{const wanted=proofRequest(salt),answer=await host!.marriottAccountProof(wanted,controller.signal,timeout);return validMarriottAccountProofResult(answer,wanted)?answer:undefined;};
 // The host refuses a proof whose remaining timeout cannot carry the minimum
 // command budget; check first so the receipt names the cause. Budgets unchanged.
 // v8 evidence only: a validated unavailable proof's fixed proof read, fixed read
 // and failure class (initial or fresh). Results are unchanged.
 const unavailableEvidence=(value:MarriottAccountProofResult)=>{if(value.outcome==='unavailable'&&value.unavailable){emit(`marriott-proof-unavailable-proof-${value.unavailable.proofRead}`);emit(`marriott-proof-unavailable-read-${value.unavailable.read}`);emit(`marriott-proof-unavailable-failure-${value.unavailable.failure}`);shapeEvidence(value.unavailable.shape);}};
 // v9 evidence only: the finite read shape, one event per observed field.
 const shapeEvidence=(shape:MarriottReadShape)=>{
  for(const [name,session] of [['s1',shape.session1],['s2',shape.session2]] as const){
   if(session==='unobserved'){emit(`marriott-proof-shape-${name}-unobserved`);continue;}
   emit(`marriott-proof-shape-${name}-cache-consumer-${session.cacheConsumer}`);emit(`marriott-proof-shape-${name}-data-consumer-${session.dataConsumer}`);
   emit(`marriott-proof-shape-${name}-cache-memstate-${session.cacheMemState}`);emit(`marriott-proof-shape-${name}-data-memstate-${session.dataMemState}`);
  }
  emit(`marriott-proof-shape-status-${shape.identityStatus}`);
 };
 const proofTimeout=()=>Math.min(proofReserveMs,Math.max(0,remaining())),proofFits=()=>!controller.signal.aborted&&proofTimeout()>=marriottAccountProofBudgetMs.min+marriottAccountProofMarginMs;
 const run=async():Promise<RecoveryResult>=>{
  const state=stateAccess.read(directory,profile);initialState=state;const unchanged=()=>JSON.stringify(stateAccess.read(directory,profile))===JSON.stringify(state),salt=state.binding?.salt??randomBytes(32).toString('hex'),scope:MarriottRecoveryScope={source:'marriott',profile,salt};
  if(remaining()<proofReserveMs+1000){emit('hotel-budget-insufficient');return 'network-error';}arm(remaining());host=await (runtime.hostFactory??createHotelHost)(state.connection,{cleanupTimeoutMs:cleanupReserveMs}) as MarriottRecoveryHost;await host.wait(controller.signal,Math.min(reconnectLimitMs,Math.max(0,remaining())));
  if(!proofFits()){emit('hotel-budget-insufficient');return 'network-error';}
  const initial=await account(salt,proofTimeout());if(!initial||!unchanged())return 'failed';
  if(initial.outcome==='authenticated'&&initial.cleanupComplete&&initial.proof){if(state.binding&&initial.proof.identityDigest!==state.binding.identityDigest){emit('account-mismatch');return 'failed';}proof=initial.proof;return 'authenticated';}
  if(initial.outcome!=='signed-out'||!initial.cleanupComplete){unavailableEvidence(initial);return initial.outcome==='timeout'||initial.outcome==='network-error'?'network-error':'failed';}
  // Finite evidence only; suppression and results are unchanged.
  if(stateAccess.suppressed(directory,state)||state.binding&&stateAccess.accountSuppressed(directory,state)){emit('marriott-proof-suppressed-before-dispatch');emit('password-effect-unknown');return 'unknown-page';}
  const automaticTimeoutMs=Math.min(70000,remaining()-proofReserveMs);if(controller.signal.aborted||automaticTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
  stateAccess.suppress(directory,state,salt);suppressionArmed=true;emit('marriott-recovery-armed');request={...scope,action:'recover',credential,automaticTimeoutMs};
  const recovered=await host.recoverMarriott(request,controller.signal,()=>{clearRecoveryCredential(request);deadlineAt=now()+recoveryHumanTimeoutMs+proofReserveMs;arm(remaining());emit('verification-ready');runtime.onVerificationReady();});clearRecoveryCredential(request);
  if(!recoveryResultMatchesRequest(recovered,scope)||!unchanged())return 'failed';
  if(recovered.status!=='authenticated'&&recovered.phase)emit(`marriott-recovery-${recovered.phase}`);
  // Pre-fill form refusal: one fixed value-free reason, already validated.
  if(recovered.status!=='authenticated'&&recovered.phase==='form'&&recovered.stage&&(marriottFormStages as readonly string[]).includes(recovered.stage))emit(recovered.stage as MarriottFormStage);
  // v6: how the response observation stopped (not proof of a submitted password).
  if(recovered.status==='password-effect-unknown'&&recovered.phase==='response'&&recovered.stage&&(marriottResponseStages as readonly string[]).includes(recovered.stage))emit(recovered.stage as MarriottResponseStage);
  if(recovered.status==='credential-rejected'){emit('credential-rejected');return 'credential-rejected';}
  if(recovered.status==='access-denied'){emit('hotel-access-denied');return 'network-error';}
  if(recovered.status==='cleanup-failed'){emit('hotel-cleanup-failed');return 'failed';}
  if(recovered.status==='cancelled')return 'failed';
  // Any other post-dispatch outcome is inconclusive. Only a separate account
  // proof may upgrade it; failure retains the suppression marker.
  // After dispatch the marker stays armed; too little time is inconclusive.
  if(!proofFits()){emit('hotel-budget-insufficient');return 'network-error';}
  const fresh=await account(salt,proofTimeout());if(!fresh){emit('marriott-proof-fresh-invalid');return 'failed';}if(!unchanged())return 'failed';
  if(fresh.outcome==='authenticated'&&fresh.cleanupComplete&&fresh.proof){if(state.binding&&fresh.proof.identityDigest!==state.binding.identityDigest){emit('account-mismatch');return 'failed';}proof=fresh.proof;return 'authenticated';}
  // Evidence only: the validated fresh proof's fixed outcome and stage. The
  // branches and results below are unchanged.
  emit(`marriott-proof-fresh-outcome-${fresh.outcome}`);emit(`marriott-proof-fresh-stage-${fresh.stage}`);unavailableEvidence(fresh);
  if(fresh.outcome==='signed-out'||recovered.status==='password-effect-unknown'){
   if(fresh.outcome==='signed-out'){
    emit('marriott-proof-fresh-signed-out');
    // Diagnostic only: the validated fixed branch (proof read + endpoint read).
    if(fresh.branch)emit(`marriott-proof-branch-${fresh.branch.replace(':','-')}` as RecoveryEvent);
   }
   emit('password-effect-unknown');return 'unknown-page';
  }
  return fresh.outcome==='timeout'||fresh.outcome==='network-error'?'network-error':'failed';
 };
 try{result=await run();}catch{result='failed';}
 finally{clearRecoveryCredential(request??{credential});try{await host?.close();hostClosed=true;}catch{emit('hotel-cleanup-failed');result='failed';}clearTimeout(timer);runtime.signal.removeEventListener('abort',abort);if(controller.signal.aborted)result='failed';}
 if(result==='authenticated'&&proof&&hostClosed&&!controller.signal.aborted&&initialState){
  try{if(JSON.stringify(stateAccess.read(directory,profile))!==JSON.stringify(initialState))return 'failed';if(!initialState.binding)stateAccess.establish(directory,profile,initialState,proof);if(suppressionArmed&&!stateAccess.clear(directory,initialState,proof.salt))return 'failed';try{if(!initialState.binding)emit('account-bound');emit('account-verified');emit('session-authenticated');}catch{}return 'authenticated';}catch{return 'failed';}
 }
 return result;
}
