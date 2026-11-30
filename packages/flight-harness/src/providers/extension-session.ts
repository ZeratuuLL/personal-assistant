import {accountBrowser,readAccountConnection,readAccountBinding,accountHostOptions} from '../browser-transport.js';
import {accountRecoveryAllowed} from '../recoverability.js';
import {profiles,type ProfileStore} from '../profile.js';
import {extensionBindingProvenance} from '../extension-binding.js';
import {recoverCredentials} from '../credential-accessor.js';
import {diagnosticStep} from '../diagnostics.js';
import {FlightError,SignedOutError,IdentityRequiredError,type ErrorCode} from '../errors.js';
import {BridgeError} from '../../../browser-extension/src/errors.js';
import {defaultStateRoot} from '../../../browser-extension/src/install.js';
import {createAccountHost,AccountHostError} from '../../../credential-worker/src/extension-host.js';
import type {AccountCheck,AccountSource} from '../../../browser-extension/src/account-protocol.js';
import type {LoginOptions} from './airline-session.js';
export function mapExtensionTransport(error:unknown):never {
 if(error instanceof FlightError)throw error;
 if(error instanceof BridgeError){
  const code:ErrorCode=error.code==='BRIDGE_SETUP_REQUIRED'?'EXTENSION_SETUP_REQUIRED':error.code==='BRIDGE_STATE_INVALID'?'ACCOUNT_BINDING_INVALID':(error.code==='BRIDGE_PORT_BUSY'||error.code==='PROFILE_BUSY')?'PROFILE_BUSY':error.code==='CANCELLED'?'LOGIN_CANCELLED':error.code==='BROWSER_CONNECTION_REQUIRED'?'BROWSER_CONNECTION_REQUIRED':'UNEXPECTED_RESPONSE';
  throw new FlightError(code);
 }
 if(error instanceof AccountHostError){
  const code:ErrorCode=error.reason==='busy'?'PROFILE_BUSY':error.reason==='reload-required'?'EXTENSION_UPDATE_REQUIRED':error.reason==='connection-required'?'BROWSER_CONNECTION_REQUIRED':error.reason==='cancelled'?'LOGIN_CANCELLED':'UNEXPECTED_RESPONSE';
  throw new FlightError(code);
 }
 throw new FlightError('UNEXPECTED_RESPONSE');
}
// `prompted`: the person was asked to act, so a flow timeout is the login window ending.
export function requireVerifiedAccount(result:AccountCheck,prompted=false):void {
 if(result.status==='authenticated'){diagnosticStep('account-verified');return;}
 diagnosticStep(`extension-${result.stage}-${result.status}`);
 diagnosticStep(`extension-page-${result.lastPageState}`);
 if(result.status==='signed-out')throw new SignedOutError();
 if(result.status==='account-unbound')throw new IdentityRequiredError();
 const codes:Partial<Record<AccountCheck['status'],ErrorCode>>={
  'identity-mismatch':'IDENTITY_MISMATCH','verification-required':'VERIFICATION_REQUIRED','credential-rejected':'CREDENTIAL_REJECTED','credential-field-unusable':'CREDENTIAL_FIELD_UNUSABLE',
  'login-required':'SESSION_UNCONFIRMED','site-error':'LOGIN_FLOW_FAILED','contract-unobserved':'SOURCE_CONTRACT_UNOBSERVED','network-error':'NETWORK_ERROR',
  'ready-timeout':'NETWORK_ERROR','flow-timeout':prompted?'LOGIN_TIMEOUT':'LOGIN_INCOMPLETE','injection-failed':'NETWORK_ERROR','permission-required':'BROWSER_CONNECTION_REQUIRED','cancelled':'LOGIN_CANCELLED','browser-required':'BROWSER_CONNECTION_REQUIRED',
 };
 throw new FlightError(codes[result.status]??'UNEXPECTED_RESPONSE');
}
export function extensionSession(source:AccountSource,store:ProfileStore=profiles,dependencies:{stateRoot?:string;check?: (profile:string)=>Promise<void>;recover?:typeof recoverCredentials;manual?:(profile:string,onReady:()=>void)=>Promise<void>}={}) {
 const stateRoot=dependencies.stateRoot??defaultStateRoot();
 const cacheProvenance=(directory:string,profile:string):string|undefined=>{
  try {
   const connection=readAccountConnection(directory,stateRoot);
   const binding=readAccountBinding(directory,source,profile,connection);
   return binding?extensionBindingProvenance(binding):undefined;
  }catch(error){mapExtensionTransport(error);}
 };
 const accountOperation=async(profile:string,action:'check'|'manual',onReady?:()=>void)=>{
  try {await store.withLock(source,profile,async directory=>{
   const connection=readAccountConnection(directory,stateRoot);
   const binding=readAccountBinding(directory,source,profile,connection);
   if(!binding)throw new IdentityRequiredError();
   const controller=new AbortController();const cancel=()=>controller.abort();
   process.once('SIGTERM',cancel);process.once('SIGINT',cancel);
   let host:Awaited<ReturnType<typeof createAccountHost>>|undefined,prompted=false;
   try {
    host=await createAccountHost(connection,accountHostOptions(connection,'headed',controller.signal));await host.wait(controller.signal);
    const result=await host.run({action,source,profile,expected:{salt:binding.salt,identityDigest:binding.identityDigest}},controller.signal,accountBrowser(connection)==='firefox'&&source==='delta'&&action==='check'?null:undefined,onReady&&(()=>{prompted=true;onReady();}));
    // The transport enforces the check-only response schema, which excludes IDs.
    requireVerifiedAccount(result as AccountCheck,prompted);
   }finally {await host?.close();process.off('SIGTERM',cancel);process.off('SIGINT',cancel);}
  });}catch(error){mapExtensionTransport(error);}
 };
 const checkAuthentication=dependencies.check??((profile:string)=>accountOperation(profile,'check'));
 const manual=dependencies.manual??((profile:string,onReady:()=>void)=>accountOperation(profile,'manual',onReady));
 return {cacheProvenance,checkAuthentication,login:async(profile:string,options:LoginOptions={})=>{
  const onReady=options.onVerificationReady??options.onManualLoginReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
  const finishManual=async()=>{await manual(profile,onReady);diagnosticStep('session-reopen');await checkAuthentication(profile);};
  if(options.interactive){await finishManual();return;}
  try {await checkAuthentication(profile);diagnosticStep('saved-session-reused');return;}
  catch(error){
   // A recognized challenge cannot be answered by replaying a password. The
   // credential-free operation still requires this alias's existing proof.
   if(error instanceof FlightError&&error.code==='VERIFICATION_REQUIRED'){await finishManual();return;}
   if(!accountRecoveryAllowed(source,error))throw error;
  }
  // The first check has released its owned tab, listener and profile lock.
  // Recover owns any same-tab human continuation; do not replay it on failure.
  try {
   const recovered=await (dependencies.recover??recoverCredentials)(source,profile,{allowEnrollment:false,onEvidence:options.onRecoveryEvidence,onVerificationReady:onReady});
   if(recovered==='verification-required')throw new FlightError('VERIFICATION_REQUIRED');
  }catch(error){
   // Availability only. Missing enrollment, ACL denial and invalid helper or
   // connection state remain actionable errors; manual login cannot fix them.
   if(!(error instanceof FlightError)||error.code!=='KEYCHAIN_LOCKED')throw error;
   await finishManual();return;
  }
  diagnosticStep('session-reopen');await checkAuthentication(profile);
 }};
}
