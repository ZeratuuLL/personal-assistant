import {AccountHostError} from '../../credential-worker/src/extension-host.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import type {AccountCheck} from '../../browser-extension/src/account-protocol.js';
import {FlightError,SignedOutError,type ErrorCode} from './errors.js';
import type {SearchFailure,Reason} from './provider-routes.js';

// A known failure retains route eligibility through cache/recovery wrappers.
// Unknown exceptions never become a generic retryable provider failure.
export class RouteSearchError extends FlightError {
 constructor(code:ErrorCode,readonly failure:SearchFailure){super(code);}
}
// `prompted` is true once the person was asked to act in this operation: a flow
// timeout after that is the human-login window ending, not a transport failure.
// For Alaska a different signed-in account is a refusal, never a reason to recover:
// recovery would sign that account out and submit this profile's credentials.
export function accountRouteFailure(account:Exclude<AccountCheck,{status:'authenticated'}>,prompted=false,source?:string):RouteSearchError {
 const fail=(code:ErrorCode,reason:Reason,eligibility:SearchFailure['eligibility'])=>new RouteSearchError(code,{kind:'failure',phase:'session',reason,eligibility,cleanup:'confirmed'});
 if(prompted&&account.status==='flow-timeout')return fail('LOGIN_TIMEOUT','login-timeout','terminal');
 if(source==='alaska'&&account.status==='identity-mismatch')return fail('IDENTITY_MISMATCH','identity-conflict','terminal');
 switch(account.status){
  case 'signed-out':case 'account-unbound':case 'login-required':case 'identity-mismatch':case 'verification-required':
   return fail('ACCOUNT_VERIFICATION_REQUIRED','session-required','credentials');
  case 'credential-rejected':return fail('CREDENTIAL_REJECTED','credential-rejected','terminal');
  case 'binding-conflict':return fail('IDENTITY_MISMATCH','identity-conflict','terminal');
  case 'permission-required':return fail('ACCOUNT_BINDING_INVALID','trust-failure','terminal');
  case 'cancelled':return fail('LOGIN_CANCELLED','cancelled','terminal');
  case 'browser-required':return fail('BROWSER_CONNECTION_REQUIRED','browser-unavailable','next-route');
  case 'network-error':case 'ready-timeout':case 'flow-timeout':case 'injection-failed':return fail('NETWORK_ERROR','network-failure','next-route');
  case 'site-error':case 'contract-unobserved':case 'credential-field-unusable':return fail('SOURCE_CONTRACT_UNOBSERVED','provider-failure','next-route');
  default:return fail('UNEXPECTED_RESPONSE','unknown-error','terminal');
 }
}
export function classifyRouteError(error:unknown,commandStarted=false):RouteSearchError {
 if(error instanceof RouteSearchError)return error;
 let code:ErrorCode='UNEXPECTED_RESPONSE',reason:Reason='unknown-error';
 let eligibility:SearchFailure['eligibility']='terminal';
 if(error instanceof SignedOutError){code='ACCOUNT_VERIFICATION_REQUIRED';reason='session-required';eligibility='credentials';}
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
  cleanup:commandStarted?'unknown':reason==='session-required'?'confirmed':'not-owned'});
}
