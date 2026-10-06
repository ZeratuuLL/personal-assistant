import path from 'node:path';
import os from 'node:os';
import type {Connection} from '../../browser-extension/src/install.js';
import {createHotelHost} from '../../browser-extension/src/hotel/host.js';
import {hyattAccountCheckMatches,type HyattAccountCheckRequest,type HyattAccountRequest,type HyattAccountCheckResult} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import {clearHyattRecoveryCredential,hyattRecoveryHumanTimeoutMs,hyattRecoveryResultMatches,type HyattRecoveryRequest,type HyattRecoveryResult,type HyattRecoveryScope} from '../../browser-extension/src/hotel/hyatt-recovery-protocol.js';
import {hyattWorkerStateAccess,type HyattWorkerStateAccess} from './hyatt-state.js';
import type {Credential} from './recovery.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';

const automaticBudgetMs=88000,cleanupReserveMs=8000,freshCheckReserveMs=10000,reconnectLimitMs=20000;
export interface HyattRecoveryHost {
 wait(signal:AbortSignal,timeout:number):Promise<void>;
 // Resolves only after the extension has confirmed cleanup of its recovery tab.
 recoverHyatt(request:HyattRecoveryRequest,signal:AbortSignal,onVerificationReady:()=>void):Promise<HyattRecoveryResult>;
 // This is a distinct command which owns a new account-check tab/document.
 checkHyatt(request:HyattAccountRequest,signal:AbortSignal,timeout:number):Promise<HyattAccountCheckResult>;
 close():Promise<void>;
}
type HostFactory=(connection:Connection,options:{cleanupTimeoutMs:number})=>Promise<HyattRecoveryHost>;
interface Runtime {signal:AbortSignal;startedAt:number;onEvent:(event:RecoveryEvent)=>void;onVerificationReady:()=>void;hostFactory?:HostFactory;state?:HyattWorkerStateAccess;now?:()=>number}

// The native accessor must hold both the Hyatt target lock and the selected
// Hilton transport lock for this entire call. A same-tab proof is provisional:
// only a separate check, unchanged state, clean host close and exact suppression
// removal can produce the final authenticated result.
export async function recoverHyattExtensionAccount(directory:string,profile:string,credential:Credential,runtime:Runtime):Promise<RecoveryResult>{
 const expectedDirectory=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','hyatt',profile);
 if(path.resolve(directory)!==path.resolve(expectedDirectory)||!('lastName' in credential))return 'failed';
 const stateAccess=runtime.state??hyattWorkerStateAccess,now=runtime.now??Date.now,controller=new AbortController(),abort=()=>controller.abort();runtime.signal.addEventListener('abort',abort,{once:true});if(runtime.signal.aborted)abort();
 let host:HyattRecoveryHost|undefined,request:HyattRecoveryRequest|undefined,timer:ReturnType<typeof setTimeout>|undefined,result:RecoveryResult='failed',verification=false;
 let initialState:ReturnType<HyattWorkerStateAccess['read']>|undefined,suppressionArmed=false,freshProof=false,hostClosed=false;
 let deadlineAt=runtime.startedAt+automaticBudgetMs-cleanupReserveMs;
 const remaining=()=>Math.floor(deadlineAt-now()),arm=(ms:number)=>{clearTimeout(timer);timer=setTimeout(abort,Math.max(0,ms));},emit=runtime.onEvent;
 const run=async():Promise<RecoveryResult>=>{
  const state=stateAccess.read(directory,profile),stateUnchanged=()=>JSON.stringify(stateAccess.read(directory,profile))===JSON.stringify(state);initialState=state;
  const {binding,connection}=state,scope:HyattRecoveryScope={source:'hyatt',profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest}};
  if(remaining()<1000){emit('hotel-budget-insufficient');return 'network-error';}arm(remaining());
  // The validated connection already pins the Chrome extension ID through the
  // WebSocket origin. Hyatt has no separate 64-hex installation binding, so do
  // not confuse its 32-character extension ID with an installation ID.
  host=await (runtime.hostFactory??createHotelHost)(connection,{cleanupTimeoutMs:cleanupReserveMs}) as HyattRecoveryHost;
  await host.wait(controller.signal,Math.min(reconnectLimitMs,Math.max(0,remaining())));
  // Session reuse is a distinct account-check command. Credential bytes remain
  // in the worker until this exact proof has positively reported signed-out.
  const initialCheck:HyattAccountCheckRequest={source:'hyatt',profile,action:'check',expected:scope.expected};
  const initial=await host.checkHyatt(initialCheck,controller.signal,Math.min(freshCheckReserveMs,Math.max(0,remaining())));
  if(!hyattAccountCheckMatches(initial,initialCheck))return 'failed';
  if(initial.status==='authenticated'){
   if(initial.proof.salt!==scope.expected.salt||initial.proof.identityDigest!==scope.expected.identityDigest||!stateUnchanged())return 'failed';
   freshProof=true;return 'authenticated';
  }
  if(initial.status==='identity-mismatch'){emit('account-mismatch');return 'failed';}
  if(initial.status==='challenge'){emit('verification-ready');return 'verification-required';}
  if(initial.status!=='signed-out')return initial.status==='timeout'||initial.status==='network-error'?'network-error':'failed';
  if(!stateUnchanged())return 'failed';
  if(stateAccess.suppressed(directory,binding)){emit('password-effect-unknown');return 'unknown-page';}
  const automaticTimeoutMs=Math.min(70000,remaining()-freshCheckReserveMs);if(controller.signal.aborted)return 'failed';if(automaticTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
  // This durable marker is written before any credential bytes are dispatched
  // to the extension. Every failure after this point retains it.
  stateAccess.suppress(directory,binding);suppressionArmed=true;
  request={...scope,action:'recover',credential,automaticTimeoutMs};
  const recovered=await host.recoverHyatt(request,controller.signal,()=>{
   if(verification||controller.signal.aborted)throw new Error('invalid recovery progress');clearHyattRecoveryCredential(request);verification=true;
   deadlineAt=now()+hyattRecoveryHumanTimeoutMs+freshCheckReserveMs;arm(remaining());emit('verification-ready');runtime.onVerificationReady();
  });
  clearHyattRecoveryCredential(request);
  if(!hyattRecoveryResultMatches(recovered,scope))return 'failed';
  if(recovered.status==='password-effect-unknown')emit('password-effect-unknown');
  if(recovered.status!=='provisional-authenticated'){
   if(recovered.status==='credential-rejected'){emit('credential-rejected');return 'credential-rejected';}
   if(recovered.status==='challenge')return 'verification-required';
   if(recovered.status==='timeout'||recovered.status==='network-error')return 'network-error';
   if(recovered.status==='identity-mismatch')emit('account-mismatch');else if(recovered.status==='cleanup-failed')emit('hotel-cleanup-failed');else emit('unknown-page');
   return recovered.status==='password-effect-unknown'||recovered.status==='unknown-page'?'unknown-page':'failed';
  }
  if(recovered.proof.salt!==scope.expected.salt||recovered.proof.identityDigest!==scope.expected.identityDigest||!stateUnchanged())return 'failed';
  arm(remaining());const checkTimeoutMs=remaining();if(checkTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
  const check:HyattAccountCheckRequest={source:'hyatt',profile,action:'check',expected:scope.expected};
  const verified=await host.checkHyatt(check,controller.signal,checkTimeoutMs);
  if(!hyattAccountCheckMatches(verified,check)||verified.status!=='authenticated'||verified.proof.salt!==scope.expected.salt||verified.proof.identityDigest!==scope.expected.identityDigest){
   if(hyattAccountCheckMatches(verified,check)&&verified.status==='identity-mismatch')emit('account-mismatch');else if(hyattAccountCheckMatches(verified,check)&&verified.status==='signed-out')emit('password-effect-unknown');else emit('unknown-page');
   return 'unknown-page';
  }
  if(!stateUnchanged())return 'failed';freshProof=true;return 'authenticated';
 };
 try{result=await run();}catch{result='failed';}
 finally{
  clearHyattRecoveryCredential(request??{credential});
  try{await host?.close();hostClosed=true;}catch{emit('hotel-cleanup-failed');result='failed';}
  clearTimeout(timer);runtime.signal.removeEventListener('abort',abort);if(controller.signal.aborted)result='failed';
 }
 if(result==='authenticated'&&freshProof&&hostClosed&&!controller.signal.aborted&&initialState){
  try{
   if(JSON.stringify(stateAccess.read(directory,profile))!==JSON.stringify(initialState))return 'failed';
   if(suppressionArmed&&!stateAccess.clear(directory,initialState.binding))return 'failed';
   try{emit('account-verified');emit('session-authenticated');}catch{}
   return 'authenticated';
  }catch{return 'failed';}
 }
 return result;
}
