import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {validRecoveryRoute,validPasswordSubmission,type RecoveryRoute,type PasswordSubmission} from './recovery-route.js';
import {recoveryPhases} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {hotelAccountStages} from '../../browser-extension/src/hotel/protocol.js';

export const recoveryEvents = [...recoveryPhases.map(phase=>`hilton-recovery-${phase}` as const),...hotelAccountStages.map(stage=>`hilton-account-${stage}` as const),'hotel-cleanup-failed','hotel-budget-insufficient','hotel-access-denied','hotel-login-accepted','hotel-login-unconfirmed','hotel-form-unrecognized','ihg-login-entry-clicked','ihg-form-unrecognized','ihg-login-unconfirmed','extension-form-username-matched','extension-form-username-id-only','extension-form-username-absent','extension-form-username-multiple','extension-form-password-matched','extension-form-password-type-only','extension-form-password-absent','extension-form-password-multiple','extension-form-submit-ready','extension-form-submit-disabled','extension-form-submit-missing','extension-form-submit-multiple','extension-form-invalid-0','extension-form-invalid-1','extension-form-invalid-2','extension-form-invalid-3','extension-form-invalid-4','extension-form-invalid-5','extension-form-invalid-6','extension-form-invalid-7','extension-form-invalid-8','extension-form-error-none','extension-form-error-required','extension-form-error-credential-rejected','extension-form-error-site-error','extension-form-error-verification','worker-started','extension-cancelled','extension-browser-required','extension-connection-required','extension-reload-required','extension-busy','extension-contract-unobserved','extension-browser','extension-session','extension-sign-out','extension-identifier','extension-password','extension-identity','account-verified','account-bound','account-mismatch','login-page-loaded','form-identifier-recognized','form-password-recognized',
  'password-form-action','extension-network-error','extension-ready-timeout','extension-flow-timeout','extension-injection-failed','extension-permission-required',
  'extension-page-login-entry','extension-page-unobserved','extension-page-signed-in','extension-page-identifier','extension-page-password','extension-page-credentials','extension-page-credential-field-unusable','extension-credential-field-unusable','extension-page-submitted','extension-page-verification-required','extension-page-credential-rejected','extension-page-site-error','extension-page-unknown',
  'identifier-submitted','password-submitted','manual-login-completed','verification-ready','site-error','credential-rejected','unknown-page','session-authenticated'] as const;
export type RecoveryEvent = typeof recoveryEvents[number];
export const recoveryResults = ['authenticated','verification-required','credential-rejected','unknown-page','network-error','failed'] as const;
export type RecoveryResult = typeof recoveryResults[number];
interface OutcomeBase {helperPid:number; startedAt:number; result:RecoveryResult; events:RecoveryEvent[]}
export interface LegacyRecoveryOutcome extends OutcomeBase {version:1}
export const recoveryDispositions=['authenticated','session-required','browser-unavailable','setup-missing','provider-failure','network-failure','identity-conflict','trust-failure','busy','locked','cancelled','credential-rejected','human-incomplete','recovery-unavailable','unknown-error'] as const;
export type RecoveryDisposition=typeof recoveryDispositions[number];
export interface RoutedRecoveryEvidence {
 source:'delta'|'united'; route:RecoveryRoute; passwordSubmission:PasswordSubmission;
 cleanup:'confirmed'|'unknown'; human:'none'|'completed'|'incomplete'; disposition:RecoveryDisposition;
}
export interface RoutedRecoveryOutcome extends OutcomeBase,RoutedRecoveryEvidence {version:2}
export type RecoveryOutcome=LegacyRecoveryOutcome|RoutedRecoveryOutcome;
const filename = '.recovery-outcome.json';
const keys = ['events','helperPid','result','startedAt','version'];
export function validOutcome(value:unknown):value is RecoveryOutcome {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v=value as RecoveryOutcome;
  const expectedKeys=v.version===2?[...keys,'source','route','passwordSubmission','cleanup','human','disposition'].sort():keys;
  if(!(JSON.stringify(Object.keys(v).sort())===JSON.stringify(expectedKeys) && (v.version===1||v.version===2) &&
    Number.isSafeInteger(v.helperPid) && v.helperPid>0 && Number.isSafeInteger(v.startedAt) && v.startedAt>0 &&
    recoveryResults.includes(v.result) && Array.isArray(v.events) && v.events.length<=24 &&
    v.events.every(e=>recoveryEvents.includes(e)) && new Set(v.events).size===v.events.length &&
    v.events[0]==='worker-started' &&
    (v.result!=='authenticated' || v.events.includes('session-authenticated'))))return false;
  if(v.version===1)return true;
  if(v.result==='credential-rejected'&&v.disposition!=='credential-rejected')return false;
  if(v.result==='verification-required'&&(v.disposition!=='human-incomplete'||v.human!=='incomplete'))return false;
  if(v.events.includes('verification-ready')&&v.human==='none')return false;
  if(v.passwordSubmission===false&&v.events.some(e=>e==='password-form-action'||e==='password-submitted'))return false;
  return validRoutedRecoveryEvidence(v) &&
    (v.result==='authenticated'?(v.disposition==='authenticated'&&v.cleanup==='confirmed'&&v.human!=='incomplete'):v.disposition!=='authenticated');
}
export function validRoutedRecoveryEvidence(v:RoutedRecoveryEvidence):boolean {
  return (v.source==='delta'||v.source==='united')&&validRecoveryRoute(v.source,v.route)&&validPasswordSubmission(v.passwordSubmission)&&
    (v.cleanup==='confirmed'||v.cleanup==='unknown')&&(v.human==='none'||v.human==='completed'||v.human==='incomplete')&&
    typeof v.disposition==='string'&&recoveryDispositions.includes(v.disposition)&&
    !(v.route.humanPolicy==='after-password'&&v.human!=='none'&&v.passwordSubmission===false);
}
// The native helper holds the source/profile lock through worker exit. Replacing
// an old outcome is atomic; never remove another operation's file before locking.
export function writeRecoveryOutcome(directory:string, outcome:RecoveryOutcome):void {
  if(!validOutcome(outcome)) return;
  const temporary=path.join(directory,filename+'.'+randomUUID());
  try {
    fs.writeFileSync(temporary,JSON.stringify(outcome)+'\n',{mode:0o600,flag:'wx'});
    fs.renameSync(temporary,path.join(directory,filename));
  } catch { /* Method evidence is optional; never leak filesystem errors. */ }
  finally {try {fs.unlinkSync(temporary);} catch {}}
}
// Open first with NOFOLLOW, then validate the actual descriptor to avoid a
// pathname check/read race. A concurrent newer recovery gives no method claim.
export function readRecoveryOutcome(directory:string, expected:{helperPid:number; startedAfter:number; result:string;source?:'delta'|'united';route?:RecoveryRoute}, now=Date.now()):RecoveryOutcome|undefined {
  let fd:number|undefined;
  try {
    fd=fs.openSync(path.join(directory,filename),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const stat=fs.fstatSync(fd);
    if(!stat.isFile() || stat.uid!==process.getuid?.() || (stat.mode&0o077)!==0 || stat.size>4096 || stat.size===0) return;
    const bytes=Buffer.alloc(4097);const size=fs.readSync(fd,bytes,0,bytes.length,null);
    if(size>4096) return;
    const value:unknown=JSON.parse(bytes.subarray(0,size).toString('utf8'));
    if(!validOutcome(value) || value.helperPid!==expected.helperPid || value.startedAt<expected.startedAfter ||
      value.startedAt>now || value.result!==expected.result) return;
    if(expected.route&&(value.version!==2||value.source!==expected.source||value.route.browser!==expected.route.browser||value.route.humanPolicy!==expected.route.humanPolicy))return;
    return value;
  } catch { return; }
  finally {if(fd!==undefined)fs.closeSync(fd);}
}
