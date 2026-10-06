import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {Connection} from '../../browser-extension/src/install.js';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {hyattAccountCheckMatches,type HyattAccountRequest} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import {hyattBootstrapResultMatches,type HyattBootstrapRequest} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';
import {clearHyattRecoveryCredential} from '../../browser-extension/src/hotel/hyatt-recovery-protocol.js';
import {hyattWorkerStateAccess,type HyattBootstrapStateAccess,type HyattUnboundWorkerState} from './hyatt-state.js';
import type {HyattSuppressionScope} from './hyatt-suppression.js';
import type {Credential} from './recovery.js';
import {hyattBootstrapRecordedStages,hyattBootstrapFreshStages,type RecoveryEvent,type RecoveryResult} from './outcome.js';

// The production host satisfies this shape directly. Its Hyatt methods are
// optional capabilities, checked before any account work or suppression.
export type HyattBootstrapHost=Pick<HotelHost,'wait'|'close'|'checkHyatt'|'prepareHyattBootstrap'|'bootstrapHyatt'>;
interface Runtime {signal:AbortSignal;startedAt:number;onEvent:(event:RecoveryEvent)=>void;hostFactory?:(connection:Connection,options:{cleanupTimeoutMs:number})=>Promise<HyattBootstrapHost>;state?:HyattBootstrapStateAccess;now?:()=>number}
// The first attach keeps its fixed cap. The browser flow leaves freshReserve for
// the independent fresh attach, which then uses only the actual time remaining
// before the absolute worker deadline; that time is never inflated.
const budget=88000,cleanup=8000,firstAttachMs=15000,freshReserve=20000;

// Host failures map to the same finite events as other ordinary-browser
// recovery workers. Raw error text is never recorded.
function hostEvent(error:unknown,emit:(event:RecoveryEvent)=>void):void{
 if(!(error instanceof HotelHostError))return;
 if(error.reason==='busy')emit('extension-busy');else if(error.reason==='update-required')emit('extension-reload-required');
 else if(error.reason==='connection-required')emit('extension-connection-required');else if(error.reason==='cleanup-failed')emit('hotel-cleanup-failed');
 else if(error.reason==='timeout')emit('extension-network-error');else if(error.reason==='cancelled')emit('extension-cancelled');
}

// Called only for the explicit internal `--hyatt-account bootstrap` mode, which
// the harness selects after a positively signed-out unbound preflight. Both
// target/transport locks remain held by the accessor through worker exit. No worker result instructs
// the harness to write an identity; this layer publishes the first binding.
export async function bootstrapHyattExtensionAccount(directory:string,profile:string,credential:Credential,runtime:Runtime):Promise<RecoveryResult>{
 const expected=path.join(os.homedir(),'Library','Application Support','Personal Assistant','browser-profiles','hyatt',profile);
 if(path.resolve(directory)!==path.resolve(expected)||!('lastName' in credential)){clearHyattRecoveryCredential({credential});return 'failed';}
 const access=runtime.state??hyattWorkerStateAccess,now=runtime.now??Date.now,controller=new AbortController(),abort=()=>controller.abort(),emit=runtime.onEvent;
 runtime.signal.addEventListener('abort',abort,{once:true});if(runtime.signal.aborted)abort();
 const deadline=runtime.startedAt+budget-cleanup,remaining=()=>Math.floor(deadline-now()),timer=setTimeout(abort,Math.max(0,remaining()));
 let host:HyattBootstrapHost|undefined,request:HyattBootstrapRequest|undefined,initial:HyattUnboundWorkerState|undefined,identity:HyattSuppressionScope|undefined,proof:{salt:string;identityDigest:string}|undefined,armed=false,uncertain=false,closed=false,result:RecoveryResult='failed';
 // Unreadable or changed state is a continuity failure, never an exception path.
 const unchanged=()=>{try{return !!initial&&isDeepStrictEqual(access.readUnbound(directory,profile),initial);}catch{return false;}};
 // After arming, every unexpected failure keeps the marker and is reported once
 // as an uncertain password effect; the stage event says where it happened.
 const markUncertain=()=>{if(armed&&!uncertain){uncertain=true;emit('password-effect-unknown');}};
 const stageFailure=(stage:'dispatch-failed'|'result-invalid'|'continuity-changed'|'fresh-attach-failed'|'establish-failed')=>{emit(`hyatt-bootstrap-${stage}`);markUncertain();};
 const attach=async(cap=Number.POSITIVE_INFINITY)=>{
  const request:HyattAccountRequest={source:'hyatt',profile,action:'attach',salt:randomBytes(32).toString('hex')};
  if(controller.signal.aborted)throw Error('budget');
  if(remaining()<1000){emit('hotel-budget-insufficient');throw Error('budget');}
  const value=await host!.checkHyatt!(request,controller.signal,Math.min(cap,remaining()));
  if(!hyattAccountCheckMatches(value,request)||!unchanged())throw Error('proof');return value;
 };
 try{
  initial=access.readUnbound(directory,profile);identity={source:'hyatt',profile,transport:{source:'hilton',profile:initial.route.transport.profile,extensionId:initial.connection.extensionId}};
  if(controller.signal.aborted||remaining()<1000)throw Error('budget');
  host=await (runtime.hostFactory??createHotelHost)(initial.connection,{cleanupTimeoutMs:cleanup});
  if(!host.checkHyatt||!host.prepareHyattBootstrap||!host.bootstrapHyatt){emit('extension-reload-required');throw Error('capability');}
  await host.wait(controller.signal,Math.min(20000,remaining()));
  const first=await attach(firstAttachMs);
  if(first.status==='authenticated'){proof=first.proof;result='authenticated';}
  else if(first.status==='challenge'){emit('verification-ready');result='verification-required';}
  else if(first.status==='signed-out'){
   emit('hyatt-bootstrap-attach-signed-out');
   if(access.suppressed(directory,identity)){emit('password-effect-unknown');result='unknown-page';}
   else{
    // Credential-free capability probe. An old extension fails here, before
    // any suppression marker exists or credential bytes leave this process.
    await host.prepareHyattBootstrap(controller.signal);
    const automaticTimeoutMs=Math.min(60000,remaining()-freshReserve);
    if(controller.signal.aborted||automaticTimeoutMs<1000){emit('hotel-budget-insufficient');throw Error('budget');}
    access.suppress(directory,identity);armed=true;emit('hyatt-bootstrap-armed');
    request={source:'hyatt',profile,action:'bootstrap',credential,automaticTimeoutMs};
    let answer:unknown;
    try{answer=await host.bootstrapHyatt(request,controller.signal);}
    catch(error){stageFailure('dispatch-failed');hostEvent(error,emit);throw Error('dispatch');}
    finally{clearHyattRecoveryCredential(request);}
    if(!hyattBootstrapResultMatches(answer,identity)){stageFailure('result-invalid');throw Error('bootstrap');}
    if(!unchanged()){stageFailure('continuity-changed');throw Error('bootstrap');}
    if(answer.status==='submitted'||answer.status==='session-present')emit(`hyatt-bootstrap-answer-${answer.status}`);
    // Finite diagnostics for a non-submitted answer: status, phase and a fixed
    // stage category. The extension's stage string itself is never recorded.
    if(answer.status!=='submitted'&&answer.status!=='session-present'){
     emit(`hyatt-bootstrap-result-${answer.status}`);
     if(answer.phase)emit(`hyatt-bootstrap-phase-${answer.phase}`);
     if(answer.stage!==undefined)emit(`hyatt-bootstrap-stage-${(hyattBootstrapRecordedStages as readonly string[]).includes(answer.stage)?answer.stage as typeof hyattBootstrapRecordedStages[number]:'other'}`);
    }
    if(answer.status==='submitted'||answer.status==='session-present'){
     let fresh:Awaited<ReturnType<typeof attach>>;
     try{fresh=await attach();}catch(error){stageFailure('fresh-attach-failed');hostEvent(error,emit);throw Error('fresh');}
     if(fresh.status==='authenticated'){proof=fresh.proof;result='authenticated';}
     else{
      // Finite fresh-proof evidence; the stage string is recorded only from the
      // fixed allowlist. Result and marker handling are unchanged.
      emit(`hyatt-bootstrap-fresh-${fresh.status}`);
      if(fresh.stage!==undefined)emit(`hyatt-bootstrap-fresh-stage-${(hyattBootstrapFreshStages as readonly string[]).includes(fresh.stage)?fresh.stage as typeof hyattBootstrapFreshStages[number]:'other'}`);
      markUncertain();result='unknown-page';
     }
    }else if(answer.status==='credential-rejected'){emit('credential-rejected');result='credential-rejected';}
    else if(answer.status==='challenge'){emit('verification-ready');result='verification-required';}
    else if(answer.status==='timeout'||answer.status==='network-error')result='network-error';
    else{if(answer.status==='password-effect-unknown')markUncertain();if(answer.status==='cleanup-failed')emit('hotel-cleanup-failed');result=answer.status==='unknown-page'||answer.status==='password-effect-unknown'?'unknown-page':'failed';}
   }
  }else result=first.status==='timeout'||first.status==='network-error'?'network-error':'failed';
 }catch(error){
  // Dispatch and fresh-attach failures already mapped their host errors.
  if(!(error instanceof Error&&['dispatch','fresh'].includes(error.message)))hostEvent(error,emit);
  markUncertain();result='failed';
 }
 finally{
  clearHyattRecoveryCredential(request??{credential});
  try{await host?.close();closed=!!host;}catch{emit('hotel-cleanup-failed');result='failed';}
  clearTimeout(timer);runtime.signal.removeEventListener('abort',abort);
 }
 if(result==='authenticated'&&proof&&initial&&identity&&closed&&!controller.signal.aborted&&!runtime.signal.aborted){
  if(!unchanged()){stageFailure('continuity-changed');return 'failed';}
  let binding:ReturnType<typeof access.establish>;
  try{binding=access.establish(directory,profile,proof,initial);}catch{stageFailure('establish-failed');return 'failed';}
  try{
   if((armed||access.suppressed(directory,binding))&&!access.clear(directory,binding))return 'failed';
   try{emit('account-bound');emit('account-verified');emit('session-authenticated');}catch{}
   return 'authenticated';
  }catch{return 'failed';}
 }
 if(controller.signal.aborted||runtime.signal.aborted){markUncertain();return 'failed';}
 return result;
}
