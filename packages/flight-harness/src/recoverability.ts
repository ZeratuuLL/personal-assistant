import {FlightError,SignedOutError,IdentityRequiredError} from './errors.js';
// Source-owned allowlist, not a classification of every unknown page as logout.
export function accountRecoveryAllowed(source:string,error:unknown):boolean {
 return error instanceof SignedOutError||error instanceof IdentityRequiredError||
  error instanceof FlightError&&((source==='delta'||source==='united')&&['IDENTITY_MISMATCH','VERIFICATION_REQUIRED'].includes(error.code)||source==='delta'&&error.code==='SESSION_UNCONFIRMED');
}
