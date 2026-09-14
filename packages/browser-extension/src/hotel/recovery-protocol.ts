import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelFailures} from './protocol.js';

export interface HiltonRecoveryScope {source:'hilton';profile:string;expected:AccountProof}
export interface HiltonRecoveryRequest extends HiltonRecoveryScope {
 action:'recover';credential:{username:string;password:string};automaticTimeoutMs:number;
}
export const recoveryFailures=[...hotelFailures,'credential-rejected','unknown-page','budget-insufficient'] as const;
export type HiltonRecoveryResult={status:'authenticated';proof:AccountProof}|{status:typeof recoveryFailures[number]};
export type HiltonRecoveryProgress='verification-ready';
export const recoveryHumanTimeoutMs=15*60*1000;
export function validHiltonRecoveryRequest(value:unknown):value is HiltonRecoveryRequest {
 if(!exactKeys(value,['action','source','profile','expected','credential','automaticTimeoutMs'])||value.action!=='recover'||value.source!=='hilton'||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!validProof(value.expected)||!Number.isInteger(value.automaticTimeoutMs)||Number(value.automaticTimeoutMs)<1000||Number(value.automaticTimeoutMs)>72000)return false;
 const c=value.credential;
 return exactKeys(c,['username','password'])&&typeof c.username==='string'&&c.username.length>0&&c.username.length<=1024&&typeof c.password==='string'&&c.password.length>0&&c.password.length<=4096;
}
export function validHiltonRecoveryResult(value:unknown):value is HiltonRecoveryResult {
 if(!value||typeof value!=='object')return false;
 const v=value as Record<string,unknown>;
 return v.status==='authenticated'?exactKeys(v,['status','proof'])&&validProof(v.proof):exactKeys(v,['status'])&&recoveryFailures.includes(v.status as typeof recoveryFailures[number]);
}
// This matcher deliberately needs no credential or serialized request.
export function recoveryResultMatchesRequest(value:unknown,scope:HiltonRecoveryScope):value is HiltonRecoveryResult {
 return scope.source==='hilton'&&/^[a-z0-9_-]{1,32}$/.test(scope.profile)&&validProof(scope.expected)&&validHiltonRecoveryResult(value)&&
  (value.status!=='authenticated'||value.proof.salt===scope.expected.salt&&value.proof.identityDigest===scope.expected.identityDigest);
}
// Release intentional JS references. This is not a secure memory erasure claim.
export function clearRecoveryCredential(value:unknown):void {
 if(!value||typeof value!=='object')return;
 const credential=(value as {credential?:unknown}).credential;
 if(!credential||typeof credential!=='object')return;
 try{(credential as {username?:unknown}).username='';(credential as {password?:unknown}).password='';}catch{}
}
