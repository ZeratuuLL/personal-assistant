import fs from 'node:fs';
import {FlightError} from '../../flight-harness/src/errors.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import {readAccountConnection,readAccountProofs} from '../../flight-harness/src/browser-transport.js';
import {establishExtensionBinding} from '../../flight-harness/src/extension-binding.js';
import {validAccountOutcome} from '../../flight-harness/src/extension-runtime/account-result.js';
import type {AccountRequest,AccountSource as WireSource,LoginCredential} from '../../flight-transport/src/account-protocol.js';
import {createAccountHost,AccountHostError,type AccountHost} from './extension-host.js';
import {validRecoveryRoute,type RecoveryRoute} from './recovery-route.js';
import type {RecoveryEvent,RecoveryResult,RecoveryDisposition,RoutedRecoveryEvidence} from './outcome.js';
import {withFlightInstallation,flightInstallation,flightCacheDirectory} from '../../flight-harness/src/installation.js';
import {preflightFlightInstallation,flightAdmissionGuard} from '../../flight-harness/src/installation-preflight.js';
import {assertInstallationTarget,type InstallationTarget} from '../../browser-extension/src/installation-target.js';

type RecoveryDependencies={host?:typeof createAccountHost;connection?:typeof readAccountConnection;proofs?:typeof readAccountProofs;preflight?:typeof preflightFlightInstallation};

// Routed recovery, separate from the unrouted path in extension-recovery.ts.
export async function recoverRoutedExtensionAccount(directory:string,source:'alaska'|WireSource,profile:string,credential:LoginCredential,
 signal:AbortSignal,route:RecoveryRoute,emit:(event:RecoveryEvent)=>void,onVerificationReady?:()=>void,
 dependencies:RecoveryDependencies={},target?:InstallationTarget):Promise<{result:RecoveryResult;evidence:RoutedRecoveryEvidence}> {
 if(target)assertInstallationTarget(target);
 if(target?.kind==='joint'){
  const read=()=> (dependencies.preflight??preflightFlightInstallation)(target,directory,source,profile),admission=read();
  const continuity=flightAdmissionGuard(admission,directory,source,profile,read);
  const guard=()=>{if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');continuity();};
  return withFlightInstallation(admission.target,()=>recoverScoped(directory,source,profile,credential,signal,route,emit,onVerificationReady,dependencies,guard),admission.connection,admission.binding,guard);
 }
 return recoverScoped(directory,source,profile,credential,signal,route,emit,onVerificationReady,dependencies);
}
async function recoverScoped(directory:string,source:'alaska'|WireSource,profile:string,credential:LoginCredential,
 signal:AbortSignal,route:RecoveryRoute,emit:(event:RecoveryEvent)=>void,onVerificationReady:(()=>void)|undefined,
 dependencies:RecoveryDependencies,guard?:()=>void):Promise<{result:RecoveryResult;evidence:RoutedRecoveryEvidence}> {
 let evidence:RoutedRecoveryEvidence={source,route,passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'unknown-error'};
 let result:RecoveryResult='failed',host:AccountHost|undefined,commandStarted=false;
 const fail=(disposition:RecoveryDisposition,status:RecoveryResult='failed')=>{evidence={...evidence,disposition};result=status;};
 try{
  if(!validRecoveryRoute(source,route))throw new FlightError('INVALID_INPUT');
  const connection=(dependencies.connection??readAccountConnection)(directory);
  const proofs=(dependencies.proofs??readAccountProofs)(directory,source,profile,connection);
  if(guard&&!proofs.binding)throw new FlightError('ACCOUNT_BINDING_INVALID');
  guard?.();host=await(dependencies.host??createAccountHost)(connection,{routed:true,...(guard?{guard}:{})});
  await host.wait(signal);
  guard?.();
  // The transport can lose the reply after dispatch. Only complete, validated
  // browser metadata can subsequently reduce unknown back to false.
  commandStarted=true;evidence={...evidence,passwordSubmission:'unknown',cleanup:'unknown'};
  const request:AccountRequest={action:'recover',source:source as WireSource,profile,credential,expected:proofs.expected??null,humanPolicy:route.humanPolicy,...(proofs.secondaryExpected?{secondaryExpected:proofs.secondaryExpected}:{})};
  // Only a recovery without its own binding asks the browser for a new proof.
  const options={bind:!proofs.binding};
  const response=await host.run(request,signal,undefined,()=>{
   evidence={...evidence,human:'incomplete'};emit('verification-ready');onVerificationReady?.();
  },options);
  // An authenticated result must name exactly the saved proofs sent, as matched:
  // the binding first, then the managed-browser anchor when both exist.
  if(!validAccountOutcome(response,request,options)||!('cleanup' in response))throw new AccountHostError('invalid-response');
  // The one exception: the joint handoff relays its notice before it shows the tab (r30), so a show that
  // failed (browser-required) began no human phase; that failure is kept, not made an unknown one.
  if(evidence.human==='incomplete'&&response.human==='none'&&response.status!=='browser-required')throw new AccountHostError('invalid-response');
  evidence={...evidence,passwordSubmission:response.passwordSubmission,cleanup:response.cleanup,human:response.human};
  if(response.passwordSubmission===true)emit('password-form-action');
  if(response.cleanup!=='confirmed'){fail('unknown-error');}
  else if(response.status==='authenticated'){
   guard?.();
   if(!proofs.binding&&(response.passwordSubmission!==true&&!proofs.anchor||!response.proof)){emit('unknown-page');fail('trust-failure','unknown-page');}
   else {
    if(!proofs.binding&&response.proof){
     establishExtensionBinding(directory,source,profile,connection.extensionId,response.proof,{passwordAttempted:response.passwordSubmission===true,identityAnchor:proofs.anchor?{salt:proofs.anchor.salt,identityDigest:proofs.anchor.identityDigest}:undefined,verification:response.verification});
     emit('account-bound');
    }
    emit('account-verified');emit('session-authenticated');
    fs.rmSync(flightCacheDirectory(directory,route.browser,flightInstallation()),{recursive:true,force:true});
    evidence={...evidence,disposition:'authenticated'};result='authenticated';
   }
  }else{
   emit(`extension-${response.stage}`);emit(`extension-page-${response.lastPageState}`);
   if(response.status==='cancelled'){emit('extension-cancelled');fail('cancelled');}
   // The person closed the shown sign-in tab (real-par8): its own event and disposition, never the
   // caller's cancellation. The search then continues signed out (route-search.ts).
   else if(response.status==='closed-by-person'){emit('extension-closed-by-person');fail('sign-in-closed');}
   else if(response.status==='credential-rejected'){emit('credential-rejected');fail('credential-rejected','credential-rejected');}
   else if(response.status==='binding-conflict'){emit('account-mismatch');fail('identity-conflict');}
   // identity-mismatch: the account signed in after the sign-in is not this profile's (another account),
   // as binding-conflict; permission-required: the extension lacks this site's permission (setup).
   else if(response.status==='identity-mismatch'){emit('account-mismatch');fail('identity-conflict');}
   else if(response.status==='permission-required'){emit('account-mismatch');fail('trust-failure');}
   else if(response.human==='incomplete')fail('human-incomplete',response.status==='verification-required'?'verification-required':'failed');
   else switch(response.status){
    case 'browser-required':emit('extension-browser-required');fail('browser-unavailable');break;
    case 'network-error':case 'ready-timeout':case 'flow-timeout':case 'injection-failed':
     emit(`extension-${response.status}`);fail('network-failure','network-error');break;
    case 'site-error':emit('site-error');fail('provider-failure','unknown-page');break;
    case 'contract-unobserved':emit('extension-contract-unobserved');fail('provider-failure','unknown-page');break;
    // A site block page (r35): a provider failure whose cause the harness publishes as ACCESS_CHALLENGE.
    case 'access-blocked':emit('extension-access-blocked');fail('provider-failure','unknown-page');break;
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
