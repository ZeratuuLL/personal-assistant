import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';

// v2: account inspection uses the v8 member-profile proof on the overview route.
// v3: shares the account v9 response-shape stages.
// v4: shares the account v10 untyped-response rule.
// v5: shares the account v11 MAIN-world member-profile reader.
// v6: shares the account v12 per-document member-profile request bounds.
export const hyattRecoveryVersion=6;
export const hyattTraditionalLoginUrl='https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com';
// Fixed, value-free reasons a traditional-login pin attempt did not pin. Acceptance
// stays the exact URL equality; the URL classes only describe a rejected route.
export const hyattLoginPinReasons=['navigation-pending','blank','url-missing','url-invalid','origin-mismatch','path-mismatch','query-mismatch','fragment-present','route-noncanonical','document-loading','document-unavailable','document-changed','script-failed','context-changed'] as const;
export type HyattLoginPinReason=typeof hyattLoginPinReasons[number];
export const hyattRecoveryFailures=['signed-out','identity-mismatch','challenge','credential-rejected','access-denied','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed','unknown-page','password-effect-unknown','budget-insufficient'] as const;
export const hyattRecoveryPhases=['initialization','initial-account','login-document','form','submission','response','verification','cleanup'] as const;
export type HyattRecoveryFailure=typeof hyattRecoveryFailures[number];
export type HyattRecoveryPhase=typeof hyattRecoveryPhases[number];
export interface HyattRecoveryScope {source:'hyatt';profile:string;expected:AccountProof}
export interface HyattRecoveryRequest extends HyattRecoveryScope {
 action:'recover';credential:{username:string;lastName:string;password:string};automaticTimeoutMs:number;
}
// A recovery-tab account proof is deliberately provisional. Only the native
// worker may upgrade it after a separate account-check operation and clean host
// shutdown while the device binding and route remain unchanged.
export type HyattRecoveryResult={status:'provisional-authenticated';proof:AccountProof}|{status:HyattRecoveryFailure;phase?:HyattRecoveryPhase;stage?:string};
export type HyattRecoveryProgress='verification-ready';
export const hyattRecoveryHumanTimeoutMs=15*60*1000;

export function validHyattRecoveryRequest(value:unknown):value is HyattRecoveryRequest {
 if(!exactKeys(value,['action','source','profile','expected','credential','automaticTimeoutMs'])||value.action!=='recover'||value.source!=='hyatt'||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||!validProof(value.expected)||!Number.isInteger(value.automaticTimeoutMs)||Number(value.automaticTimeoutMs)<1000||Number(value.automaticTimeoutMs)>80000)return false;
 const c=value.credential;
 return exactKeys(c,['username','lastName','password'])&&typeof c.username==='string'&&c.username.length>0&&c.username.length<=1024&&typeof c.lastName==='string'&&c.lastName.length>0&&c.lastName.length<=1024&&typeof c.password==='string'&&c.password.length>0&&c.password.length<=4096;
}
export function validHyattRecoveryResult(value:unknown):value is HyattRecoveryResult {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if(v.status==='provisional-authenticated')return exactKeys(v,['status','proof'])&&validProof(v.proof);
 const phase=Object.hasOwn(v,'phase'),stage=Object.hasOwn(v,'stage');
 return exactKeys(v,['status',...(phase?['phase']:[]),...(stage?['stage']:[])])&&hyattRecoveryFailures.includes(v.status as HyattRecoveryFailure)&&
  (!phase||hyattRecoveryPhases.includes(v.phase as HyattRecoveryPhase))&&(!stage||phase&&typeof v.stage==='string'&&/^[a-z0-9-]{1,64}$/.test(v.stage));
}
export function hyattRecoveryResultMatches(value:unknown,scope:HyattRecoveryScope):value is HyattRecoveryResult {
 return scope.source==='hyatt'&&/^[a-z0-9_-]{1,32}$/.test(scope.profile)&&validProof(scope.expected)&&validHyattRecoveryResult(value)&&
  (value.status!=='provisional-authenticated'||value.proof.salt===scope.expected.salt&&value.proof.identityDigest===scope.expected.identityDigest);
}
// Release intentional JS references. This is not a secure memory erasure claim.
export function clearHyattRecoveryCredential(value:unknown):void {
 if(!value||typeof value!=='object')return;const credential=(value as {credential?:unknown}).credential;
 if(!credential||typeof credential!=='object')return;
 try{const c=credential as {username?:unknown;lastName?:unknown;password?:unknown};c.username='';c.lastName='';c.password='';}catch{}
}
