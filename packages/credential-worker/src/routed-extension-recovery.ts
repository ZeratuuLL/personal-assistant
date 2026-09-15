import fs from 'node:fs';
import path from 'node:path';
import {FlightError} from '../../flight-harness/src/errors.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import {readAccountConnection,readAccountProofs,accountHostOptions} from '../../flight-harness/src/browser-transport.js';
import {establishExtensionBinding,extensionAccountMatches} from '../../flight-harness/src/extension-binding.js';
import {validRoutedAccountResult,validAccountResultForRequest,type AccountRequest,type AccountSource,type LoginCredential} from '../../browser-extension/src/account-protocol.js';
import {createAccountHost,AccountHostError,type AccountHost} from './extension-host.js';
import {validRecoveryRoute,type RecoveryRoute} from './recovery-route.js';
import type {RecoveryEvent,RecoveryResult,RecoveryDisposition,RoutedRecoveryEvidence} from './outcome.js';

// This path is deliberately separate from legacy recovery until both browser
// sessions have been considered by the coordinator. No selector is written.
export async function recoverRoutedExtensionAccount(directory:string,source:AccountSource,profile:string,credential:LoginCredential,
 signal:AbortSignal,route:RecoveryRoute,emit:(event:RecoveryEvent)=>void,onVerificationReady?:()=>void,
 dependencies:{host?:typeof createAccountHost;connection?:typeof readAccountConnection;proofs?:typeof readAccountProofs}={}):Promise<{result:RecoveryResult;evidence:RoutedRecoveryEvidence}> {
 let evidence:RoutedRecoveryEvidence={source,route,passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'unknown-error'};
 let result:RecoveryResult='failed',host:AccountHost|undefined,commandStarted=false;
 const fail=(disposition:RecoveryDisposition,status:RecoveryResult='failed')=>{evidence={...evidence,disposition};result=status;};
 try{
  if(!validRecoveryRoute(source,route))throw new FlightError('INVALID_INPUT');
  const connection=(dependencies.connection??readAccountConnection)(directory,undefined,route.browser);
  const proofs=(dependencies.proofs??readAccountProofs)(directory,source,profile,connection);
  host=await(dependencies.host??createAccountHost)(connection,{...accountHostOptions(connection,'headed',signal),routed:true});
  await host.wait(signal);
  // The transport can lose the reply after dispatch. Only complete, validated
  // browser metadata can subsequently reduce unknown back to false.
  commandStarted=true;evidence={...evidence,passwordSubmission:'unknown',cleanup:'unknown'};
  const request:AccountRequest={action:'recover',source,profile,credential,expected:proofs.expected??null,humanPolicy:route.humanPolicy,...(proofs.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{})};
  const response=await host.run(request,signal,undefined,()=>{
   evidence={...evidence,human:'incomplete'};emit('verification-ready');onVerificationReady?.();
  });
  if(!validRoutedAccountResult(response)||!validAccountResultForRequest(response,request))throw new AccountHostError('invalid-response');
  if(evidence.human==='incomplete'&&response.human==='none')throw new AccountHostError('invalid-response');
  evidence={...evidence,passwordSubmission:response.passwordSubmission,cleanup:response.cleanup,human:response.human};
  if(response.passwordSubmission===true)emit('password-form-action');
  if(response.cleanup!=='confirmed'){fail('unknown-error');}
  else if(response.status==='authenticated'){
   const ownMatches=!proofs.binding||extensionAccountMatches(proofs.binding,response.identity);
   const anchorMatches=!proofs.anchor||extensionAccountMatches(proofs.anchor,response.identity);
   if(!ownMatches||!anchorMatches){emit('account-mismatch');fail(proofs.binding&&proofs.anchor&&ownMatches!==anchorMatches?'identity-conflict':'trust-failure');}
   else if(!proofs.binding&&response.passwordSubmission!==true&&!proofs.anchor){emit('unknown-page');fail('trust-failure','unknown-page');}
   else {
    if(!proofs.binding){
     establishExtensionBinding(directory,source,profile,connection.extensionId,response.identity,{passwordAttempted:response.passwordSubmission===true,identityAnchor:proofs.anchor?{salt:proofs.anchor.salt,identityDigest:proofs.anchor.identityDigest}:undefined},undefined,route.browser);
     emit('account-bound');
    }
    emit('account-verified');emit('session-authenticated');
    fs.rmSync(path.join(directory,'.flight-cache',route.browser),{recursive:true,force:true});
    evidence={...evidence,disposition:'authenticated'};result='authenticated';
   }
  }else{
   emit(`extension-${response.stage}`);emit(`extension-page-${response.lastPageState}`);
   if(response.status==='cancelled'){emit('extension-cancelled');fail('cancelled');}
   else if(response.status==='credential-rejected'){emit('credential-rejected');fail('credential-rejected','credential-rejected');}
   else if(response.status==='binding-conflict'){emit('account-mismatch');fail('identity-conflict');}
   else if(response.status==='identity-mismatch'||response.status==='permission-required'){emit('account-mismatch');fail('trust-failure');}
   else if(response.human==='incomplete')fail('human-incomplete',response.status==='verification-required'?'verification-required':'failed');
   else switch(response.status){
    case 'browser-required':emit('extension-browser-required');fail('browser-unavailable');break;
    case 'network-error':case 'ready-timeout':case 'flow-timeout':case 'injection-failed':
     emit(`extension-${response.status}`);fail('network-failure','network-error');break;
    case 'site-error':emit('site-error');fail('provider-failure','unknown-page');break;
    case 'contract-unobserved':emit('extension-contract-unobserved');fail('provider-failure','unknown-page');break;
    case 'credential-field-unusable':emit('extension-credential-field-unusable');fail('provider-failure');break;
    case 'signed-out':case 'account-unbound':case 'login-required':case 'verification-required':emit('unknown-page');fail('provider-failure','unknown-page');break;
    default:fail('unknown-error');
   }
  }
 }catch(error){
  if(signal.aborted)fail('cancelled');
  else if(error instanceof AccountHostError){
   if(error.reason==='busy'){emit('extension-busy');fail('busy');}
   else if(error.reason==='reload-required'){emit('extension-reload-required');fail('setup-missing');}
   else if(error.reason==='connection-required'){emit('extension-connection-required');fail('browser-unavailable');}
   else if(error.reason==='cancelled')fail('cancelled');
   else fail('unknown-error');
  }else if(error instanceof BridgeError){
   if(error.code==='BRIDGE_SETUP_REQUIRED')fail('setup-missing');
   else if(error.code==='BRIDGE_STATE_INVALID')fail('trust-failure');
   else if(error.code==='PROFILE_BUSY'||error.code==='BRIDGE_PORT_BUSY')fail('busy');
   else if(error.code==='CANCELLED')fail('cancelled');
   else if(error.code==='BROWSER_CONNECTION_REQUIRED')fail('browser-unavailable');
   else fail('unknown-error');
  }else if(error instanceof FlightError){
   if(error.code==='ACCOUNT_BINDING_INVALID'||error.code==='IDENTITY_MISMATCH'||error.code==='KEYCHAIN_ACCESS_DENIED')fail('trust-failure');
   else if(error.code==='EXTENSION_SETUP_REQUIRED'||error.code==='EXTENSION_UPDATE_REQUIRED')fail('setup-missing');
   else if(error.code==='BROWSER_NOT_INSTALLED'||error.code==='BROWSER_CONNECTION_REQUIRED')fail('browser-unavailable');
   else if(error.code==='PROFILE_BUSY')fail('busy');
   else fail('unknown-error');
  }else fail('unknown-error');
  // A valid receipt already obtained may remain useful after a local failure;
  // absent evidence from an in-flight command must never be guessed as false.
  if(commandStarted&&evidence.cleanup!=='confirmed')evidence={...evidence,passwordSubmission:'unknown',cleanup:'unknown'};
 }finally{
  try{await host?.close();}catch{evidence={...evidence,cleanup:'unknown',disposition:'unknown-error'};result='failed';}
 }
 return {result,evidence};
}
