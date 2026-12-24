import {readAccountConnection,readAccountBinding} from '../../flight-harness/src/browser-transport.js';
import fs from 'node:fs';
import path from 'node:path';
import {createAccountHost,AccountHostError} from './extension-host.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {validAccountOutcome} from '../../flight-harness/src/extension-runtime/account-result.js';
import type {AccountSource,LoginCredential} from '../../flight-transport/src/account-protocol.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';
import {withFlightInstallation,flightCacheDirectory} from '../../flight-harness/src/installation.js';
import {preflightFlightInstallation,flightAdmissionGuard} from '../../flight-harness/src/installation-preflight.js';
import {assertInstallationTarget,type InstallationTarget} from '../../browser-extension/src/installation-target.js';
export async function recoverExtensionAccount(directory:string,source:AccountSource,profile:string,credential:LoginCredential,
 signal:AbortSignal,emit:(event:RecoveryEvent)=>void,onVerificationReady?:()=>void,target?:InstallationTarget):Promise<RecoveryResult> {
 if(target)assertInstallationTarget(target);
 if(target?.kind==='joint'){
  const read=()=>preflightFlightInstallation(target,directory,source,profile),admission=read();
  const continuity=flightAdmissionGuard(admission,directory,source,profile,read);
  const guard=()=>{if(signal.aborted)throw new AccountHostError('cancelled');continuity();};
  return withFlightInstallation(admission.target,()=>recoverScoped(directory,source,profile,credential,signal,emit,onVerificationReady,target,guard),admission.connection,admission.binding,guard);
 }
 return recoverScoped(directory,source,profile,credential,signal,emit,onVerificationReady);
}
async function recoverScoped(directory:string,source:AccountSource,profile:string,credential:LoginCredential,
 signal:AbortSignal,emit:(event:RecoveryEvent)=>void,onVerificationReady?:()=>void,target?:InstallationTarget,guard?:()=>void):Promise<RecoveryResult> {
 const connection=readAccountConnection(directory);
 const saved=readAccountBinding(directory,source,profile,connection);
 if(guard&&!saved)throw new AccountHostError('invalid-response');
 guard?.();const host=await createAccountHost(connection,guard?{guard}:{});
 try {
  await host.wait(signal);
  guard?.();
  const request={action:'recover' as const,source,profile,credential,expected:saved?{salt:saved.salt,identityDigest:saved.identityDigest}:null};
  // Without a saved binding the browser is asked for a new proof of the account.
  const options={bind:!saved};
  const result=await host.run(request,signal,undefined,onVerificationReady?()=>{emit('verification-ready');onVerificationReady();}:undefined,options);
  // An authenticated result must name exactly the saved proof sent, as matched.
  if(!validAccountOutcome(result,request,options))return 'failed';
  if(result.passwordAttempted)emit('password-form-action');
  if(result.status==='authenticated'){
   guard?.();
   if(!saved){
    if(!result.passwordAttempted||!result.proof){emit('unknown-page');return 'unknown-page';}
    establishExtensionBinding(directory,source,profile,connection.extensionId,result.proof,{passwordAttempted:result.passwordAttempted});emit('account-bound');
   }
   emit('account-verified');emit('session-authenticated');
   fs.rmSync(target?.kind==='joint'?flightCacheDirectory(directory,'chrome',target):path.join(directory,'.flight-cache'),{recursive:true,force:true});return 'authenticated';
  }
  if('formShape' in result && result.formShape){
   const shape=result.formShape;
   emit(`extension-form-username-${shape.usernameSelector}`);emit(`extension-form-password-${shape.passwordSelector}`);
   emit(`extension-form-submit-${shape.submit}`);emit(`extension-form-error-${shape.providerError}`);
   const counts=["extension-form-invalid-0","extension-form-invalid-1","extension-form-invalid-2","extension-form-invalid-3","extension-form-invalid-4","extension-form-invalid-5","extension-form-invalid-6","extension-form-invalid-7","extension-form-invalid-8"] as const;
   emit(counts[shape.requiredInvalid]!);
  }
  if('stage' in result){emit(`extension-${result.stage}`);emit(`extension-page-${result.lastPageState}`);}
  switch(result.status){
   case 'cancelled':emit('extension-cancelled');return 'failed';
   case 'closed-by-person':emit('extension-closed-by-person');return 'failed';
   case 'browser-required':emit('extension-browser-required');return 'failed';
   case 'contract-unobserved':emit('extension-contract-unobserved');emit('unknown-page');return 'unknown-page';
   case 'verification-required':emit('verification-ready');return 'verification-required';
   case 'credential-field-unusable':emit('extension-credential-field-unusable');return 'failed';
   case 'credential-rejected':emit('credential-rejected');return 'credential-rejected';
   case 'identity-mismatch':emit('account-mismatch');return 'failed';
   case 'network-error':case 'ready-timeout':case 'flow-timeout':case 'injection-failed':
    emit(`extension-${result.status}`);return 'network-error';
   case 'permission-required':emit('extension-permission-required');return 'failed';
   case 'site-error':emit('site-error');return 'unknown-page';
   default:emit('unknown-page');return 'unknown-page';
  }
 }catch(error){
  if(error instanceof AccountHostError){
   if(error.reason==='busy')emit('extension-busy');
   else if(error.reason==='reload-required')emit('extension-reload-required');
   else if(error.reason==='connection-required')emit('extension-connection-required');
  }
  return 'failed';
 }finally{await host.close();}
}
