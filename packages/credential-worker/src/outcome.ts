import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export const recoveryEvents = ['extension-form-username-matched','extension-form-username-id-only','extension-form-username-absent','extension-form-username-multiple','extension-form-password-matched','extension-form-password-type-only','extension-form-password-absent','extension-form-password-multiple','extension-form-submit-ready','extension-form-submit-disabled','extension-form-submit-missing','extension-form-submit-multiple','extension-form-invalid-0','extension-form-invalid-1','extension-form-invalid-2','extension-form-invalid-3','extension-form-invalid-4','extension-form-invalid-5','extension-form-invalid-6','extension-form-invalid-7','extension-form-invalid-8','extension-form-error-none','extension-form-error-required','extension-form-error-credential-rejected','extension-form-error-site-error','extension-form-error-verification','worker-started','extension-cancelled','extension-browser-required','extension-connection-required','extension-reload-required','extension-busy','extension-contract-unobserved','extension-browser','extension-session','extension-sign-out','extension-identifier','extension-password','extension-identity','account-verified','account-bound','account-mismatch','login-page-loaded','form-identifier-recognized','form-password-recognized',
  'password-form-action','extension-network-error','extension-ready-timeout','extension-flow-timeout','extension-injection-failed','extension-permission-required',
  'extension-page-login-entry','extension-page-unobserved','extension-page-signed-in','extension-page-identifier','extension-page-password','extension-page-credentials','extension-page-credential-field-unusable','extension-credential-field-unusable','extension-page-submitted','extension-page-verification-required','extension-page-credential-rejected','extension-page-site-error','extension-page-unknown',
  'identifier-submitted','password-submitted','manual-login-completed','verification-ready','site-error','credential-rejected','unknown-page','session-authenticated'] as const;
export type RecoveryEvent = typeof recoveryEvents[number];
export const recoveryResults = ['authenticated','verification-required','credential-rejected','unknown-page','network-error','failed'] as const;
export type RecoveryResult = typeof recoveryResults[number];
export interface RecoveryOutcome {version:1; helperPid:number; startedAt:number; result:RecoveryResult; events:RecoveryEvent[]}
const filename = '.recovery-outcome.json';
const keys = ['events','helperPid','result','startedAt','version'];
export function validOutcome(value:unknown):value is RecoveryOutcome {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v=value as RecoveryOutcome;
  return JSON.stringify(Object.keys(v).sort())===JSON.stringify(keys) && v.version===1 &&
    Number.isSafeInteger(v.helperPid) && v.helperPid>0 && Number.isSafeInteger(v.startedAt) && v.startedAt>0 &&
    recoveryResults.includes(v.result) && Array.isArray(v.events) && v.events.length<=24 &&
    v.events.every(e=>recoveryEvents.includes(e)) && new Set(v.events).size===v.events.length &&
    v.events[0]==='worker-started' &&
    (v.result!=='authenticated' || v.events.includes('session-authenticated'));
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
export function readRecoveryOutcome(directory:string, expected:{helperPid:number; startedAfter:number; result:string}, now=Date.now()):RecoveryOutcome|undefined {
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
    return value;
  } catch { return; }
  finally {if(fd!==undefined)fs.closeSync(fd);}
}
