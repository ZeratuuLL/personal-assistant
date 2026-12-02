import {diagnosticStep} from '../diagnostics.js';
import {FlightError,SignedOutError,IdentityRequiredError,type ErrorCode} from '../errors.js';
import {BridgeError} from '../../../browser-extension/src/errors.js';
import {AccountHostError} from '../../../credential-worker/src/extension-host.js';
import type {AccountCheck} from '../../../browser-extension/src/account-protocol.js';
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
