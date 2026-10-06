import {hotelAccountStages,type HotelAccountStage} from '../../browser-extension/src/hotel/protocol.js';
import path from 'node:path';
import os from 'node:os';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {clearRecoveryCredential,recoveryResultMatchesRequest,recoveryHumanTimeoutMs,type IhgRecoveryRequest,type IhgRecoveryScope} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {resultMatchesRequest,type HotelAccountRequest} from '../../browser-extension/src/hotel/protocol.js';
import {ihgState,type IhgBinding as IhgWorkerBinding} from '../../hotel-state/src/ihg.js';
const {readIhgState:readIhgWorkerState,ihgRecoverySuppressed:ihgWorkerRecoverySuppressed,suppressIhgRecovery:suppressIhgWorkerRecovery,clearIhgVerifiedRecoverySuppression:clearIhgWorkerRecoverySuppression}=ihgState;
import type {Credential} from './recovery.js';
import type {IhgSuccessCategory,RecoveryEvent,RecoveryResult} from './outcome.js';

const automaticBudgetMs=88000,cleanupReserveMs=8000,freshCheckReserveMs=10000,reconnectLimitMs=20000;
// One credential-free settling re-read after an exact same-host signed-out,
// only if it fits before the independent check's reserved window.
const settlePauseMs=3000,minSettleCheckMs=5000;
interface Runtime {signal:AbortSignal;startedAt:number;onEvent:(event:RecoveryEvent)=>void;onVerificationReady:()=>void;hostFactory?:typeof createHotelHost;now?:()=>number;pause?:(ms:number,signal:AbortSignal)=>Promise<void>}
const sleep=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
 if(signal.aborted){reject(Error('aborted'));return;}
 const stop=()=>{clearTimeout(timer);reject(Error('aborted'));},timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
 signal.addEventListener('abort',stop,{once:true});
});

// The native accessor holds both the IHG target lock and its selected Hotels
// transport lock before this worker receives credential bytes.
export async function recoverIhgExtensionAccount(directory:string,profile:string,credential:Credential,runtime:Runtime):Promise<RecoveryResult>{
 const expectedDirectory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','ihg',profile);
 if(path.resolve(directory)!==path.resolve(expectedDirectory))return 'failed';
 const now=runtime.now??Date.now,pause=runtime.pause??sleep,controller=new AbortController(),abort=()=>controller.abort();runtime.signal.addEventListener('abort',abort,{once:true});if(runtime.signal.aborted)abort();
 let host:HotelHost|undefined,request:IhgRecoveryRequest|undefined,timer:ReturnType<typeof setTimeout>|undefined,verification=false,result:RecoveryResult='failed';
 let binding:IhgWorkerBinding|undefined,initialState:ReturnType<typeof readIhgWorkerState>|undefined,suppressionArmed=false,freshProof=false,hostClosed=false,preSubmissionNoEffect=false;
 let success:IhgSuccessCategory|undefined;
 let deadlineAt=runtime.startedAt+automaticBudgetMs-cleanupReserveMs;
 const remaining=()=>Math.floor(deadlineAt-now()),arm=(ms:number)=>{clearTimeout(timer);timer=setTimeout(abort,Math.max(0,ms));},emit=runtime.onEvent;
 const run=async():Promise<RecoveryResult>=>{
  const state=readIhgWorkerState(directory,profile),stateUnchanged=()=>JSON.stringify(readIhgWorkerState(directory,profile))===JSON.stringify(state);initialState=state;binding=state.binding;
  const {connection}=state,scope:IhgRecoveryScope={source:'ihg',profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest}};
  // An earlier attempt's guard: no new dispatch happens in this run.
  if(ihgWorkerRecoverySuppressed(directory,binding)){emit('ihg-proof-suppressed-before-dispatch');emit('password-effect-unknown');return 'unknown-page';}
  if(remaining()<1000){emit('hotel-budget-insufficient');return 'network-error';}arm(remaining());
  host=await (runtime.hostFactory??createHotelHost)(connection,{cleanupTimeoutMs:cleanupReserveMs,expectedInstallationId:binding.installationId});
  await host.wait(controller.signal,Math.min(reconnectLimitMs,Math.max(0,remaining())));
  const automaticTimeoutMs=Math.min(70000,remaining()-freshCheckReserveMs);if(controller.signal.aborted)return 'failed';if(automaticTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
  if(!host.recoverIhg||!host.prepareIhgAccount){emit('extension-reload-required');return 'failed';}
  // Credential-free account-version probe first: an extension that does not
  // speak this worker's IHG account protocol is refused before suppression is
  // armed or any credential is dispatched.
  await host.prepareIhgAccount(controller.signal);
  // A password attempt is unsafe to replay until a fresh, independent account
  // operation proves the expected identity and this host closes cleanly.
  suppressIhgWorkerRecovery(directory,binding);suppressionArmed=true;
  request={...scope,action:'recover',credential,automaticTimeoutMs};
  const recovered=await host.recoverIhg(request,controller.signal,()=>{
   if(verification||controller.signal.aborted)throw new HotelHostError('invalid-response');clearRecoveryCredential(request);verification=true;
   deadlineAt=now()+recoveryHumanTimeoutMs+freshCheckReserveMs;arm(remaining());emit('verification-ready');runtime.onVerificationReady();
  });
  clearRecoveryCredential(request);
  if(!recoveryResultMatchesRequest(recovered,scope))return 'failed';
  preSubmissionNoEffect=recovered.status!=='authenticated'&&!!recovered.phase&&['initialization','initial-account','login-document','form'].includes(recovered.phase);
  if(recovered.status==='authenticated'&&(recovered.proof.salt!==scope.expected.salt||recovered.proof.identityDigest!==scope.expected.identityDigest))return 'failed';
  if(recovered.status==='password-effect-unknown'||recovered.status==='identity-mismatch'&&recovered.phase==='response')emit('password-effect-unknown');
  if(recovered.status!=='authenticated'){if(recovered.phase)emit(`ihg-recovery-${recovered.phase}`);if(recovered.stage&&hotelAccountStages.includes(recovered.stage as HotelAccountStage))emit(`ihg-account-${recovered.stage as HotelAccountStage}`);}
  switch(recovered.status){
   case 'authenticated':{
    // The extension's in-tab proof matched; this is still provisional. Its
    // evidence becomes a success category only after every later proof.
    emit('ihg-proof-recovered');
    success=recovered.human==='completed'?'human-completed':recovered.passwordSubmission===true?'password-verified':recovered.passwordSubmission===false?'session-reused':'unclassified';
    if(!stateUnchanged())return 'failed';
    arm(remaining());
    const checkTimeoutMs=remaining();if(checkTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
    const check:HotelAccountRequest={source:'ihg',profile,action:'check',expected:scope.expected};
    let verified=await host.run(check,controller.signal,checkTimeoutMs);
    // Cookie settling: one read-only re-check after an exact signed-out, never
    // another credential dispatch. Its window ends where the independent check's
    // reserve begins, within the absolute worker deadline.
    if(resultMatchesRequest(verified,check)&&verified.status==='signed-out'){
     const sameHostEnd=deadlineAt-freshCheckReserveMs;
     if(sameHostEnd-now()>=settlePauseMs+minSettleCheckMs){
      emit('ihg-proof-settle-retry');
      await pause(settlePauseMs,controller.signal);
      if(!stateUnchanged())return 'failed';
      const retryTimeoutMs=Math.floor(sameHostEnd-now());
      if(retryTimeoutMs>=minSettleCheckMs)verified=await host.run(check,controller.signal,retryTimeoutMs);
     }
    }
    if(!resultMatchesRequest(verified,check)||verified.status!=='authenticated'||verified.proof.salt!==scope.expected.salt||verified.proof.identityDigest!==scope.expected.identityDigest){
     if(resultMatchesRequest(verified,check)&&verified.status==='identity-mismatch')emit('account-mismatch');
     else if(resultMatchesRequest(verified,check)&&verified.status==='signed-out'){emit('ihg-proof-same-host-signed-out');emit('password-effect-unknown');}
     else{emit('ihg-proof-same-host-failed');emit('unknown-page');}
     return 'unknown-page';
    }
    if(!stateUnchanged())return 'failed';freshProof=true;return 'authenticated';
   }
   case 'identity-mismatch':emit('account-mismatch');return 'failed';
   case 'credential-rejected':emit('credential-rejected');return 'credential-rejected';
   case 'access-denied':emit('hotel-access-denied');return 'failed';
   case 'challenge':emit('verification-ready');return 'verification-required';
   case 'password-effect-unknown':case 'unknown-page':case 'site-changed':emit('unknown-page');return 'unknown-page';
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
  if(error instanceof HotelHostError){if(error.reason==='busy')emit('extension-busy');else if(error.reason==='update-required')emit('extension-reload-required');else if(error.reason==='connection-required')emit('extension-connection-required');else if(error.reason==='cleanup-failed')emit('hotel-cleanup-failed');else if(error.reason==='timeout'){emit('extension-network-error');result='network-error';}else if(error.reason==='cancelled')emit('extension-cancelled');}
 }finally{
  clearRecoveryCredential(request??{credential});
  try{await host?.close();hostClosed=true;}catch{emit('hotel-cleanup-failed');result='failed';}
  clearTimeout(timer);runtime.signal.removeEventListener('abort',abort);if(controller.signal.aborted)result='failed';
 }
 if(preSubmissionNoEffect&&hostClosed&&!controller.signal.aborted&&suppressionArmed&&binding&&initialState){
  try{
   if(JSON.stringify(readIhgWorkerState(directory,profile))!==JSON.stringify(initialState))return 'failed';
   if(!clearIhgWorkerRecoverySuppression(directory,binding))return 'failed';
  }catch{return 'failed';}
 }
 if(result==='authenticated'&&freshProof&&hostClosed&&!controller.signal.aborted&&suppressionArmed&&binding&&initialState){
  // The recovery socket and its immediately following account operation share
  // one extension connection.  Do not treat that as durable session reuse.
  // Recreate the host after the first one has closed and require the exact
  // bound account proof again before clearing the single-attempt guard.
  let independent:HotelHost|undefined,independentClosed=false;
  try{
   if(JSON.stringify(readIhgWorkerState(directory,profile))!==JSON.stringify(initialState))return 'failed';
   const checkTimeoutMs=Math.min(freshCheckReserveMs,remaining());if(checkTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
   // The independent window is fixed here and never extended; no retry.
   const independentEnd=now()+checkTimeoutMs;
   arm(checkTimeoutMs);
   independent=await (runtime.hostFactory??createHotelHost)(initialState.connection,{cleanupTimeoutMs:cleanupReserveMs,expectedInstallationId:binding.installationId});
   await independent.wait(controller.signal,Math.min(reconnectLimitMs,checkTimeoutMs));
   const check:HotelAccountRequest={source:'ihg',profile,action:'check',expected:{salt:binding.salt,identityDigest:binding.identityDigest}};
   // Host creation and wait may consume the fixed window; never start a check
   // after it or the absolute deadline is exhausted.
   const runTimeoutMs=Math.floor(Math.min(independentEnd-now(),remaining()));
   if(controller.signal.aborted||runTimeoutMs<=0){emit('hotel-budget-insufficient');return 'network-error';}
   const verified=await independent.run(check,controller.signal,runTimeoutMs);
   if(!resultMatchesRequest(verified,check)||verified.status!=='authenticated'||verified.proof.salt!==check.expected.salt||verified.proof.identityDigest!==check.expected.identityDigest){
    if(resultMatchesRequest(verified,check)&&verified.status==='identity-mismatch')emit('account-mismatch');
    else{emit(resultMatchesRequest(verified,check)&&verified.status==='signed-out'?'ihg-proof-independent-signed-out':'ihg-proof-independent-failed');emit('password-effect-unknown');}
    return 'unknown-page';
   }
  }catch(error){
   emit('ihg-proof-independent-error');
   if(error instanceof HotelHostError&&error.reason==='timeout')emit('extension-network-error');
   else emit('password-effect-unknown');
   return error instanceof HotelHostError&&error.reason==='timeout'?'network-error':'unknown-page';
  }finally{
   try{await independent?.close();independentClosed=true;}catch{emit('hotel-cleanup-failed');}
   clearTimeout(timer);
  }
  if(!independentClosed||controller.signal.aborted)return 'failed';
  try{
   if(JSON.stringify(readIhgWorkerState(directory,profile))!==JSON.stringify(initialState))return 'failed';
   if(!clearIhgWorkerRecoverySuppression(directory,binding))return 'failed';
   // Exactly one success category, only after both proofs, both closures, state
   // continuity and the guard clear.
   try{emit('account-verified');emit('session-authenticated');emit(`ihg-success-${success??'unclassified'}`);}catch{}
   return 'authenticated';
  }catch{return 'failed';}
 }
 return result;
}
