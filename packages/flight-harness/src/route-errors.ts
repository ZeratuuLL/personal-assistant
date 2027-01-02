import {AccountHostError,LaneUnavailableError} from '../../credential-worker/src/extension-host.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import type {AccountCheck} from '../../flight-transport/src/account-protocol.js';
import {FlightError,IdentityRequiredError,PageRefusalError,SignedOutError,type ErrorCode,type PageRefusalDetail} from './errors.js';
import type {SearchFailure,Reason,RecoveryOutcome} from './provider-routes.js';
import {preDispatchRefusal,type PreDispatchRefusal} from './account/credential-entry.js';
import {flightTrace} from './flight-trace.js';

// A known failure retains route eligibility through cache/recovery wrappers.
// Unknown exceptions never become a generic retryable provider failure.
/** A page's own search failure after a confirmed cleanup: cancelled is terminal (or `terminal`), every other
 * failure lets the next route run. */
export function pageSearchError(code:ErrorCode,page:string,detail?:PageRefusalDetail,terminal=false):RouteSearchError {
 const reason=page==='cancelled'?'cancelled':page==='browser-required'?'browser-unavailable':page==='network-error'?'network-failure':'provider-failure';
 return new RouteSearchError(code,{kind:'failure',phase:'search',reason,eligibility:reason==='cancelled'||terminal?'terminal':'next-route',cleanup:'confirmed'},detail);
}
export class RouteSearchError extends FlightError {
 /** `detail`: a classified page refusal (errors.ts `PageRefusalError`), with code SITE_CHANGED. */
 constructor(code:ErrorCode,readonly failure:SearchFailure,readonly detail?:PageRefusalDetail,
  /** The site showed a different account. Only the words for the person use it; `failure` alone routes. */
  readonly otherAccount=false){super(code);}
}
/** A prepared credential entry refused before any dispatch (M-account's `preDispatchRefusal`).
 * `pairing-required` (no joint worker pairing) and `pairing-ambiguous` (not unique) are setup the
 * person must complete, saved credentials unchanged, and terminal: no other route may recover
 * instead (K7). `update-required` is mapped as EXTENSION_UPDATE_REQUIRED already is. The causes
 * differ in a value-free trace. */
export class JointPairingError extends FlightError {
 constructor(readonly refusal:PreDispatchRefusal){super(refusal==='update-required'?'EXTENSION_UPDATE_REQUIRED':'EXTENSION_SETUP_REQUIRED');}
}
/** The pre-dispatch refusal in `error`, recorded once as a value-free trace. */
export function jointPairingRefusal(error:unknown):PreDispatchRefusal|undefined {
 const refusal=error instanceof JointPairingError?error.refusal:preDispatchRefusal(error);
 if(refusal&&!(error instanceof JointPairingError))flightTrace('sign-in','joint-pairing','point',{outcome:'failed',error:refusal});
 return refusal;
}
/** The coordinator's recovery outcome for a pre-dispatch refusal: nothing was dispatched or
 * submitted. Terminal, as every unavailable recovery is (credential-accessor.ts `unavailable`). */
export function jointPairingRecovery(error:unknown):RecoveryOutcome|undefined {
 return jointPairingRefusal(error)?setupRefused():undefined;
}
const setupRefused=():RecoveryOutcome=>({kind:'failure',reason:'setup-missing',evidence:'unverified',passwordSubmission:false,cleanup:'unknown',human:'none',eligibility:'terminal'});
/** One coordinator run's recovery step with its typed refusals (search).
 * A pre-dispatch refusal or a missing lane (lane-recovery.ts) becomes the terminal setup-missing
 * outcome above, and that attempt's own code is kept: EXTENSION_UPDATE_REQUIRED for update-required
 * and a missing lane, EXTENSION_SETUP_REQUIRED for the pairing refusals. `code` returns it only when
 * the coordinator stopped on exactly that recovery; a cancellation rethrows, so the coordinator's
 * cancelled stop takes precedence. Every other error is rethrown unchanged. */
export function recoveryRefusals<C extends {signal:AbortSignal},R>(recover:(context:C)=>Promise<R>) {
 let latest:{code:ErrorCode}|undefined;
 return {
  recover:async(context:C):Promise<R|RecoveryOutcome>=>{
   latest=undefined;
   try{return await recover(context);}
   catch(error){
    if(context.signal.aborted)throw error;
    if(error instanceof LaneUnavailableError){
     flightTrace('sign-in','joint-pairing','point',{outcome:'failed',error:'lane-unavailable'});
     latest={code:'EXTENSION_UPDATE_REQUIRED'};
    }else{
     const refusal=jointPairingRefusal(error);
     if(!refusal)throw error;
     latest={code:new JointPairingError(refusal).code};
    }
    return setupRefused();
   }
  },
  code:(reason:string,last:{operation:string;reason:string}|undefined):FlightError|undefined=>
   latest&&reason==='setup-missing'&&last?.operation==='recovery'&&last.reason==='setup-missing'?new FlightError(latest.code):undefined,
 };
}
// `prompted` is true once the person was asked to act in this operation: a flow
// timeout after that is the human-login window ending, not a transport failure.
// For Alaska a different signed-in account is a refusal, never a reason to recover:
// recovery would sign that account out and submit this profile's credentials.
export function accountRouteFailure(account:Exclude<AccountCheck,{status:'authenticated'}>,prompted=false,source?:string):RouteSearchError {
 const fail=(code:ErrorCode,reason:Reason,eligibility:SearchFailure['eligibility'])=>new RouteSearchError(code,{kind:'failure',phase:'session',reason,eligibility,cleanup:'confirmed'},undefined,account.status==='identity-mismatch');
 if(prompted&&account.status==='flow-timeout')return fail('LOGIN_TIMEOUT','login-timeout','terminal');
 if(source==='alaska'&&account.status==='identity-mismatch')return fail('IDENTITY_MISMATCH','identity-conflict','terminal');
 switch(account.status){
  case 'signed-out':case 'account-unbound':case 'login-required':case 'identity-mismatch':case 'verification-required':
   return fail('ACCOUNT_VERIFICATION_REQUIRED','session-required','credentials');
  // Delta: a verification page after an unreadable dashboard. The person completes it (human-only).
  case 'sign-in-required':return fail('ACCOUNT_VERIFICATION_REQUIRED','session-required','human');
  case 'credential-rejected':return fail('CREDENTIAL_REJECTED','credential-rejected','terminal');
  case 'binding-conflict':return fail('IDENTITY_MISMATCH','identity-conflict','terminal');
  case 'permission-required':return fail('ACCOUNT_BINDING_INVALID','trust-failure','terminal');
  case 'cancelled':return fail('LOGIN_CANCELLED','cancelled','terminal');
  case 'browser-required':return fail('BROWSER_CONNECTION_REQUIRED','browser-unavailable','next-route');
  case 'network-error':case 'ready-timeout':case 'flow-timeout':case 'injection-failed':return fail('NETWORK_ERROR','network-failure','next-route');
  case 'site-error':case 'contract-unobserved':case 'credential-field-unusable':return fail('SOURCE_CONTRACT_UNOBSERVED','provider-failure','next-route');
  // A site block page (account/site-block.ts, r35): its own error, ending the call; never the person's.
  case 'access-blocked':return fail('ACCESS_CHALLENGE','provider-failure','terminal');
  default:return fail('UNEXPECTED_RESPONSE','unknown-error','terminal');
 }
}
/** An error outside a route as the CLI's FlightError: a joint pairing refusal keeps its cause, every
 * other transport error takes the code a route would give it. */
export function mapExtensionTransport(error:unknown):never {
 if(error instanceof FlightError)throw error;
 const refusal=jointPairingRefusal(error);if(refusal)throw new JointPairingError(refusal);
 throw new FlightError(classifyRouteError(error).code);
}
export function classifyRouteError(error:unknown,commandStarted=false):RouteSearchError {
 if(error instanceof RouteSearchError)return error;
 let code:ErrorCode='UNEXPECTED_RESPONSE',reason:Reason='unknown-error';
 let eligibility:SearchFailure['eligibility']='terminal';
 // A joint pairing refusal is setup, terminal; ordinary setup errors below keep next-route,
 // and a pre-dispatch update-required is mapped as EXTENSION_UPDATE_REQUIRED.
 const refusal=jointPairingRefusal(error);
 if(refusal==='update-required'){code='EXTENSION_UPDATE_REQUIRED';reason='setup-missing';eligibility='next-route';}
 else if(refusal){code='EXTENSION_SETUP_REQUIRED';reason='setup-missing';}
 // No verified binding (first setup not done): terminal before any recovery, so no saved password is
 // used and the typed error survives the route (`routeFailure`, r35 review).
 else if(error instanceof IdentityRequiredError){code='ACCOUNT_VERIFICATION_REQUIRED';reason='credential-setup-required';}
 else if(error instanceof SignedOutError){code='ACCOUNT_VERIFICATION_REQUIRED';reason='session-required';eligibility='credentials';}
 else if(error instanceof FlightError){
  code=error.code;
  switch(code){
   case 'ACCOUNT_VERIFICATION_REQUIRED':reason='session-required';eligibility='credentials';break;
   case 'ACCOUNT_BINDING_INVALID':case 'IDENTITY_MISMATCH':reason='trust-failure';break;
   case 'EXTENSION_SETUP_REQUIRED':case 'EXTENSION_UPDATE_REQUIRED':reason='setup-missing';eligibility='next-route';break;
   case 'BROWSER_CONNECTION_REQUIRED':case 'BROWSER_NOT_INSTALLED':reason='browser-unavailable';eligibility='next-route';break;
   case 'PROFILE_BUSY':reason='busy';break;
   case 'LOGIN_CANCELLED':reason='cancelled';break;
   case 'LOGIN_TIMEOUT':reason='login-timeout';break;
  }
 }else if(error instanceof BridgeError){
  switch(error.code){
   case 'BRIDGE_SETUP_REQUIRED':code='EXTENSION_SETUP_REQUIRED';reason='setup-missing';eligibility='next-route';break;
   case 'BRIDGE_STATE_INVALID':code='ACCOUNT_BINDING_INVALID';reason='trust-failure';break;
   case 'BRIDGE_PORT_BUSY':case 'PROFILE_BUSY':code='PROFILE_BUSY';reason='busy';break;
   case 'BROWSER_CONNECTION_REQUIRED':code='BROWSER_CONNECTION_REQUIRED';reason='browser-unavailable';eligibility='next-route';break;
   case 'CANCELLED':code='LOGIN_CANCELLED';reason='cancelled';break;
  }
 }else if(error instanceof AccountHostError){
  switch(error.reason){
   case 'busy':code='PROFILE_BUSY';reason='busy';break;
   case 'reload-required':code='EXTENSION_UPDATE_REQUIRED';reason='setup-missing';eligibility='next-route';break;
   case 'connection-required':code='BROWSER_CONNECTION_REQUIRED';reason='browser-unavailable';eligibility='next-route';break;
   case 'cancelled':code='LOGIN_CANCELLED';reason='cancelled';break;
  }
 }
 return new RouteSearchError(code,{kind:'failure',phase:reason==='session-required'?'session':commandStarted?'search':'setup',reason,eligibility,
  cleanup:commandStarted?'unknown':reason==='session-required'?'confirmed':'not-owned'},error instanceof PageRefusalError?error.detail:undefined);
}
