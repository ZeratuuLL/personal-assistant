import {readAccountConnection,accountHostOptions,readAccountBinding,readAccountIdentityAnchor,accountBrowser} from '../../flight-harness/src/browser-transport.js';
import fs from 'node:fs';
import path from 'node:path';
import {createAccountHost,AccountHostError} from './extension-host.js';
import {establishExtensionBinding,extensionAccountMatches} from '../../flight-harness/src/extension-binding.js';
import type {AccountSource,LoginCredential} from '../../browser-extension/src/account-protocol.js';
import type {RecoveryEvent,RecoveryResult} from './outcome.js';
export async function recoverExtensionAccount(directory:string,source:AccountSource,profile:string,credential:LoginCredential,
 signal:AbortSignal,emit:(event:RecoveryEvent)=>void,onVerificationReady?:()=>void):Promise<RecoveryResult> {
 const connection=readAccountConnection(directory);
 const saved=readAccountBinding(directory,source,profile,connection);
 const anchor=readAccountIdentityAnchor(directory,source,profile,connection);
 const expected=saved??anchor;
 const host=await createAccountHost(connection,accountHostOptions(connection,'headed',signal));
 try {
  await host.wait(signal);
  const result=await host.run({action:'recover',source,profile,credential,expected:expected?{salt:expected.salt,identityDigest:expected.identityDigest}:null},signal,undefined,onVerificationReady?()=>{emit('verification-ready');onVerificationReady();}:undefined);
  if(!('passwordAttempted' in result))return 'failed';
  if(result.passwordAttempted)emit('password-form-action');
  if(result.status==='authenticated'&&'identity' in result){
   if(expected&&!extensionAccountMatches(expected,result.identity)){emit('account-mismatch');return 'failed';}
   if(!saved){
    if(!result.passwordAttempted&&!anchor){emit('unknown-page');return 'unknown-page';}
    establishExtensionBinding(directory,source,profile,connection.extensionId,result.identity,{passwordAttempted:result.passwordAttempted,identityAnchor:anchor?{salt:anchor.salt,identityDigest:anchor.identityDigest}:undefined},undefined,accountBrowser(connection));emit('account-bound');
   }
   emit('account-verified');emit('session-authenticated');
   fs.rmSync(path.join(directory,'.flight-cache'),{recursive:true,force:true});return 'authenticated';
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
