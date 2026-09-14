import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {clearRecoveryCredential,recoveryResultMatchesRequest,recoveryHumanTimeoutMs,type HiltonRecoveryRequest,type HiltonRecoveryScope} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {readBoundHotelConnection} from '../../hotel-harness/src/hotel-browser-state.js';
import type {Credential} from './recovery.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';

const automaticBudgetMs=80000,cleanupReserveMs=8000,reconnectLimitMs=20000;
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
 let verification=false,result:RecoveryResult='failed';
 const remaining=()=>Math.floor(runtime.startedAt+automaticBudgetMs-cleanupReserveMs-now());
 const arm=(milliseconds:number)=>{clearTimeout(timer);timer=setTimeout(abort,Math.max(0,milliseconds));};
 const emit=runtime.onEvent;
 const run=async():Promise<RecoveryResult>=>{
  if(controller.signal.aborted)return 'failed';
  const {connection,binding}=readBoundHotelConnection(directory,'hilton',profile);
  const scope:HiltonRecoveryScope={source:'hilton',profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest}};
  if(remaining()<1000){emit('hotel-budget-insufficient');return 'network-error';}
  arm(remaining());
  host=await (runtime.hostFactory??createHotelHost)(connection,{cleanupTimeoutMs:cleanupReserveMs});
  await host.wait(controller.signal,Math.min(reconnectLimitMs,Math.max(0,remaining())));
  const automaticTimeoutMs=Math.min(72000,remaining());
  if(controller.signal.aborted)return 'failed';
  if(automaticTimeoutMs<1000){emit('hotel-budget-insufficient');return 'network-error';}
  request={...scope,action:'recover',credential,automaticTimeoutMs};
  const recovered=await host.recover(request,controller.signal,()=>{
   if(verification||controller.signal.aborted)throw new HotelHostError('invalid-response');
   clearRecoveryCredential(request);
   verification=true;arm(recoveryHumanTimeoutMs);
   emit('verification-ready');runtime.onVerificationReady();
  });
  if(!recoveryResultMatchesRequest(recovered,scope))return 'failed';
  if(recovered.status!=='authenticated'){
   if(recovered.phase)emit(`hilton-recovery-${recovered.phase}`);
   if(recovered.stage)emit(`hilton-account-${recovered.stage}`);
  }
  switch(recovered.status){
   case 'authenticated':emit('account-verified');emit('session-authenticated');return 'authenticated';
   case 'identity-mismatch':emit('account-mismatch');return 'failed';
   case 'credential-rejected':emit('credential-rejected');return 'credential-rejected';
   case 'access-denied':emit('hotel-access-denied');return 'failed';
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
  try{await host?.close();}catch{emit('hotel-cleanup-failed');result='failed';}
  clearTimeout(timer);runtime.signal.removeEventListener('abort',abort);
  if(controller.signal.aborted)result='failed';
 }
 return result;
}
