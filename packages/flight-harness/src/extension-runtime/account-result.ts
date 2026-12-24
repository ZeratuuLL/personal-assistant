import {exactKeys} from '../../../browser-extension/src/protocol.js';
import {validAccountCheck,validProof,type AccountProof,type AccountRecoveryMetadata,type AccountRequest,type LegacyAccountResult} from '../../../flight-transport/src/account-protocol.js';
// What an account workflow reports in place of the account identifier, which
// never leaves the browser: which saved proofs the signed-in account matched,
// and, when the caller asked to bind and the browser permitted it, a new proof.
export interface ProofVerification {primary:AccountProof;secondary?:AccountProof;outcome:'match'}
export type AuthenticatedAccount={status:'authenticated';passwordAttempted:boolean;verification:ProofVerification|null;proof?:AccountProof};
export type FailedAccount=Exclude<LegacyAccountResult,{status:'authenticated'}>;
export type SealedAccountResult=AuthenticatedAccount|FailedAccount;
export type SealedRoutedAccountResult=SealedAccountResult & AccountRecoveryMetadata;
export type AccountOutcome=SealedAccountResult|SealedRoutedAccountResult;
// The recovery caller's choice: request a new proof only when it holds no binding.
export interface AccountOptions {bind?:boolean}

const sameProof=(a:AccountProof|undefined,b:AccountProof|undefined):boolean=>a===undefined||b===undefined?a===b:a.salt===b.salt&&a.identityDigest===b.identityDigest;
function validVerification(v:unknown):v is ProofVerification {
 const paired=!!v&&typeof v==='object'&&Object.hasOwn(v,'secondary');
 return exactKeys(v,['primary','outcome',...(paired?['secondary']:[])])&&v.outcome==='match'&&validProof(v.primary)&&(!paired||validProof(v.secondary));
}
function validMetadata(r:Record<string,unknown>):boolean {
 return (r.passwordSubmission===false||r.passwordSubmission===true||r.passwordSubmission==='unknown')&&
  (r.cleanup==='confirmed'||r.cleanup==='unknown')&&(r.human==='none'||r.human==='completed'||r.human==='incomplete')&&
  r.passwordAttempted===(r.passwordSubmission===true)&&
  (r.status!=='authenticated'||r.human!=='incomplete'&&(r.passwordSubmission!=='unknown'||r.human==='completed'));
}
// A recovery result for exactly this request. An authenticated result must name
// the same saved proofs the request supplied; a new proof appears only when asked
// for, and only after a password submission or a matched saved proof.
// The request was validated before it ran; its credential is cleared by then.
export function validAccountOutcome(v:unknown,request:AccountRequest,options:AccountOptions={}):v is AccountOutcome {
 if(request.action!=='recover'||!v||typeof v!=='object')return false;
 const r=v as Record<string,unknown>,routed=request.humanPolicy!==undefined;
 const metadata=routed?['passwordSubmission','cleanup','human']:[];
 if(routed&&!validMetadata(r))return false;
 if(!routed&&['passwordSubmission','cleanup','human'].some(key=>Object.hasOwn(r,key)))return false;
 if(r.status!=='authenticated'){
  const {passwordSubmission:_p,cleanup:_c,human:_h,...failure}=r;
  // A failure has the same shape as before, without any identity.
  if(!validAccountCheck({status:failure.status,stage:failure.stage,lastPageState:failure.lastPageState,...('formShape' in failure?{formShape:failure.formShape}:{})}))return false;
  if(!exactKeys(failure,['status','stage','passwordAttempted','lastPageState',...('formShape' in failure?['formShape']:[])])||typeof failure.passwordAttempted!=='boolean')return false;
 }else{
  const bound=Object.hasOwn(r,'proof');
  if(!exactKeys(r,['status','passwordAttempted','verification',...(bound?['proof']:[]),...metadata])||typeof r.passwordAttempted!=='boolean')return false;
  if(request.expected===null?r.verification!==null:!validVerification(r.verification)||!sameProof(r.verification.primary,request.expected)||!sameProof(r.verification.secondary,request.secondaryExpected))return false;
  if(bound&&(!options.bind||!validProof(r.proof)||!r.passwordAttempted&&r.verification===null))return false;
  if(routed&&request.expected===null&&r.passwordSubmission!==true)return false;
 }
 if(!routed)return true;
 if(request.humanPolicy==='after-password'&&r.passwordSubmission===false&&r.human!=='none')return false;
 // A human-only recovery has no credential channel: any password evidence contradicts it.
 if(request.humanPolicy==='human-only'&&r.passwordSubmission!==false)return false;
 return r.human==='none'||request.expected!==null||r.passwordSubmission===true;
}
