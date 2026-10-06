import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {validRecoveryRoute,validPasswordSubmission,type RecoveryRoute,type PasswordSubmission} from './recovery-route.js';
import {recoveryPhases,marriottFormStages,marriottResponseStages,hiltonSubmitReadinessReasons,hiltonSubmitCheckBuckets} from '../../browser-extension/src/hotel/recovery-protocol.js';
import {marriottAccountProofOutcomes,marriottAccountProofStages,marriottAccountProofReads} from '../../browser-extension/src/hotel/marriott-account-protocol.js';
import {hotelAccountStages} from '../../browser-extension/src/hotel/protocol.js';
import {hyattRecoveryFailures,hyattRecoveryPhases} from '../../browser-extension/src/hotel/hyatt-recovery-protocol.js';
import {hyattAccountInspectionStages,hyattAccountProfileStages,hyattLoginPinStages} from '../../browser-extension/src/hotel/hyatt-bootstrap-protocol.js';
import {marriottSignedOutReasons,marriottUnavailableReads,marriottUnavailableFailures,marriottConsumerClasses,marriottMemStateClasses,marriottIdentityStatusClasses} from '../../browser-extension/src/hotel/marriott-account-page.js';

export const hyattBootstrapStages=['attach-signed-out','armed','dispatch-failed','result-invalid','continuity-changed','fresh-attach-failed','establish-failed','answer-submitted','answer-session-present'] as const;
// Finite outcome of the independent fresh attach after a bootstrap answer.
export const hyattBootstrapFreshStatuses=['signed-out','identity-mismatch','challenge','access-denied','site-changed','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'] as const;
// Fixed account-flow stages that may be recorded for that fresh attach; any
// other stage string is recorded as `other`, never verbatim.
export const hyattBootstrapFreshStages=['identity-unconfirmed','account-labels-missing','account-document-unrecognized','identity-ambiguous','identity-unstable','identity-invalid','document-changed','document-unavailable','route-changed','tab-changed','invalid-request',
 'account-pin-invalid','account-traversal-limit','account-controls-missing','account-identity-label-ambiguous','account-identity-value-invalid','account-identity-read-failed',
 'account-signin-unanchored','account-state-conflict','account-banner-signin-ambiguous','account-banner-signin-disabled','account-menu-collapsed','account-menu-expanded','account-menu-ambiguous','account-menu-disabled','account-menu-open-ineffective','account-menu-unsafe-control','account-menu-absent','account-menu-pin-invalid','account-menu-traversal-limit','account-menu-read-failed','account-menu-invalid',...hyattAccountProfileStages,'other'] as const;
// Fixed Hyatt bootstrap stages that may be recorded; anything else is `other`.
// The extension's free-form stage string itself is never recorded.
// v6 adds the account inspection's fixed reason stages (shared with the probe).
export const hyattBootstrapRecordedStages=['document-changing','route-changed','login-form-unavailable','account-navigation','identity-invalid','identity-ambiguous','identity-unavailable','login-form-unpinned','login-form-unrecognized','submit-still-disabled',...hyattAccountInspectionStages,...hyattLoginPinStages,'other'] as const;
// Value-free IHG post-recovery proof branches; each is emitted at most once.
export const ihgProofStages=['recovered','same-host-signed-out','same-host-failed','settle-retry','independent-signed-out','independent-failed','independent-error','suppressed-before-dispatch'] as const;
// Exactly one per fully proven IHG recovery (after both proofs, closures, state
// continuity and the guard clear). `password-verified` means a site-acknowledged
// password action followed by fresh proofs, not independent causal proof;
// `unclassified` is an authenticated run whose dispatch stayed unknown. Receipts
// without one predate this evidence and are unclassified.
export const ihgSuccessCategories=['session-reused','password-verified','human-completed','unclassified'] as const;
export type IhgSuccessCategory=typeof ihgSuccessCategories[number];
// Exactly one per fully proven Hilton recovery (after the proof, clean close,
// continuity and the guard clear). `password-accepted` means the page's single
// login request was classified `accepted` by the response observer, then the
// fresh account proof matched; a submit event alone is `unclassified`.
export const hiltonSuccessCategories=['session-reused','password-accepted','human-completed','unclassified'] as const;
export type HiltonSuccessCategory=typeof hiltonSuccessCategories[number];
// Value-free Marriott branches. Recovery phases come from the extension result.
export const marriottProofStages=['suppressed-before-dispatch','fresh-signed-out','fresh-invalid'] as const;

export const recoveryEvents = [...recoveryPhases.map(phase=>`hilton-recovery-${phase}` as const),...hotelAccountStages.map(stage=>`hilton-account-${stage}` as const),...recoveryPhases.map(phase=>`ihg-recovery-${phase}` as const),...hotelAccountStages.map(stage=>`ihg-account-${stage}` as const),'password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized','password-submit-not-ready','password-submit-handler-error','hotel-cleanup-failed','hotel-budget-insufficient','hotel-access-denied','hotel-login-accepted','hotel-login-unconfirmed','hotel-form-unrecognized','ihg-login-entry-clicked','ihg-form-unrecognized','ihg-login-unconfirmed','extension-form-username-matched','extension-form-username-id-only','extension-form-username-absent','extension-form-username-multiple','extension-form-password-matched','extension-form-password-type-only','extension-form-password-absent','extension-form-password-multiple','extension-form-submit-ready','extension-form-submit-disabled','extension-form-submit-missing','extension-form-submit-multiple','extension-form-invalid-0','extension-form-invalid-1','extension-form-invalid-2','extension-form-invalid-3','extension-form-invalid-4','extension-form-invalid-5','extension-form-invalid-6','extension-form-invalid-7','extension-form-invalid-8','extension-form-error-none','extension-form-error-required','extension-form-error-credential-rejected','extension-form-error-site-error','extension-form-error-verification','worker-started','extension-cancelled','extension-browser-required','extension-connection-required','extension-reload-required','extension-busy','extension-contract-unobserved','extension-browser','extension-session','extension-sign-out','extension-identifier','extension-password','extension-identity','account-verified','account-bound','account-mismatch','login-page-loaded','form-identifier-recognized','form-password-recognized',
  'password-form-action','extension-network-error','extension-ready-timeout','extension-flow-timeout','extension-injection-failed','extension-permission-required',
  'extension-page-login-entry','extension-page-unobserved','extension-page-signed-in','extension-page-identifier','extension-page-password','extension-page-credentials','extension-page-credential-field-unusable','extension-credential-field-unusable','extension-page-submitted','extension-page-verification-required','extension-page-credential-rejected','extension-page-site-error','extension-page-unknown',
  'identifier-submitted','password-submitted','manual-login-completed','verification-ready','site-error','credential-rejected','unknown-page','session-authenticated',
  // Value-free Hyatt first-login stages; each is emitted at most once per run.
  ...hyattBootstrapStages.map(stage=>`hyatt-bootstrap-${stage}` as const),
  ...hyattRecoveryFailures.map(status=>`hyatt-bootstrap-result-${status}` as const),
  ...hyattRecoveryPhases.map(phase=>`hyatt-bootstrap-phase-${phase}` as const),
  ...hyattBootstrapRecordedStages.map(stage=>`hyatt-bootstrap-stage-${stage}` as const),
  ...hyattBootstrapFreshStatuses.map(status=>`hyatt-bootstrap-fresh-${status}` as const),
  ...hyattBootstrapFreshStages.map(stage=>`hyatt-bootstrap-fresh-stage-${stage}` as const),
  ...ihgProofStages.map(stage=>`ihg-proof-${stage}` as const),
  ...ihgSuccessCategories.map(category=>`ihg-success-${category}` as const),
  ...hiltonSuccessCategories.map(category=>`hilton-success-${category}` as const),
  ...marriottProofStages.map(stage=>`marriott-proof-${stage}` as const),'marriott-recovery-armed',
  // Fixed branch of a fresh signed-out Marriott proof (proof read x endpoint read).
  ...(['first-read','second-read'] as const).flatMap(read=>marriottSignedOutReasons.map(reason=>`marriott-proof-branch-${read}-${reason}` as const)),
  // Emitted only after a Hilton attempt proven pre-submission released its own marker.
  'hilton-recovery-pre-submit-no-effect',
  // Hilton v16 never-ready submit check: first and last fixed reasons and a count bucket.
  ...hiltonSubmitReadinessReasons.map(reason=>`hilton-submit-first-${reason}` as const),
  ...hiltonSubmitReadinessReasons.map(reason=>`hilton-submit-last-${reason}` as const),
  ...hiltonSubmitCheckBuckets.map(bucket=>`hilton-submit-checks-${bucket}` as const),
  ...recoveryPhases.map(phase=>`marriott-recovery-${phase}` as const),
  // Marriott v6: the response observation exit and the validated fresh proof's
  // fixed outcome and stage (evidence only).
  ...marriottResponseStages,
  ...marriottAccountProofOutcomes.map(outcome=>`marriott-proof-fresh-outcome-${outcome}` as const),
  ...marriottAccountProofStages.map(stage=>`marriott-proof-fresh-stage-${stage}` as const),
  // Marriott v8: an unavailable proof's fixed proof read, fixed read and failure class.
  ...marriottAccountProofReads.map(read=>`marriott-proof-unavailable-proof-${read}` as const),
  ...marriottUnavailableReads.map(read=>`marriott-proof-unavailable-read-${read}` as const),
  ...marriottUnavailableFailures.map(failure=>`marriott-proof-unavailable-failure-${failure}` as const),
  // Marriott v9: the finite read shape of an unavailable proof.
  ...(['s1','s2'] as const).flatMap(name=>[`marriott-proof-shape-${name}-unobserved` as const,
   ...(['cache','data'] as const).flatMap(path=>[...marriottConsumerClasses.map(value=>`marriott-proof-shape-${name}-${path}-consumer-${value}` as const),...marriottMemStateClasses.map(value=>`marriott-proof-shape-${name}-${path}-memstate-${value}` as const)])]),
  ...marriottIdentityStatusClasses.map(value=>`marriott-proof-shape-status-${value}` as const),
  // Fixed pre-fill Marriott form reasons (`marriott-form-*`), never values.
  ...marriottFormStages] as const;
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
