import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelRecoveryStep,hiltonNotReadyFailure,ihgRecoverySuccessMessage,hiltonRecoverySuccessMessage,marriottRecoverySuccessMessage} from '../src/recovery.js';
import {HotelError} from '../src/errors.js';
import {recoveryEvents,ihgProofStages,ihgSuccessCategories,hiltonSuccessCategories,marriottProofStages,validOutcome,type RecoveryEvent} from '../../credential-worker/src/outcome.js';
import {recoveryPhases} from '../../browser-extension/src/hotel/recovery-protocol.js';

test('IHG and Marriott proof stages reach the private diagnostic step; other events do not',()=>{
 assert.equal(hotelRecoveryStep('ihg',['worker-started','ihg-proof-recovered','ihg-proof-settle-retry','ihg-proof-same-host-signed-out','password-effect-unknown']),'ihg-proof-recovered:ihg-proof-settle-retry:ihg-proof-same-host-signed-out');
 assert.equal(hotelRecoveryStep('marriott',['worker-started','marriott-recovery-armed','marriott-recovery-response','marriott-proof-fresh-signed-out','password-effect-unknown']),'marriott-recovery-armed:marriott-recovery-response:marriott-proof-fresh-signed-out');
 assert.equal(hotelRecoveryStep('hyatt',['worker-started','hyatt-bootstrap-armed','password-effect-unknown']),'hyatt-bootstrap-armed');
 // Hilton keeps its existing prefixes only.
 assert.equal(hotelRecoveryStep('hilton',['worker-started','password-submit-unhandled','hilton-recovery-final-account','ihg-proof-recovered','unknown-page']),'hilton-recovery-final-account');
 assert.equal(hotelRecoveryStep('ihg',['worker-started','password-effect-unknown']),undefined);
});

test('LOGIN_NOT_READY applies only to Hilton with the exact incomplete-document pre-submission receipt',()=>{
 const receipt:RecoveryEvent[]=['worker-started','hilton-recovery-initial-account','hilton-account-sdk-false-document-incomplete','unknown-page','hilton-recovery-pre-submit-no-effect'];
 const timeoutReceipt:RecoveryEvent[]=['worker-started','hilton-recovery-initial-account','hilton-account-sdk-false-document-incomplete','extension-network-error','hilton-recovery-pre-submit-no-effect'];
 const step='hilton-recovery-initial-account:hilton-account-sdk-false-document-incomplete:hilton-recovery-pre-submit-no-effect';
 for(const [events,code] of [[receipt,'LOGIN_UNCONFIRMED'],[timeoutReceipt,'NETWORK_ERROR']] as const){
  const mapped=hiltonNotReadyFailure('hilton',events,new HotelError(code),step);
  assert.equal(mapped?.code,'LOGIN_NOT_READY',code);assert.equal(mapped?.step,step);
  assert.match(mapped!.message,/no saved password was entered/);assert.doesNotMatch(mapped!.message,/auth login|human|manual/i);
 }
 // Every other combination keeps its original error.
 const without=(event:RecoveryEvent)=>receipt.filter(item=>item!==event);
 const kept:[string,RecoveryEvent[],unknown][]=[
  ['other source',receipt,new HotelError('LOGIN_UNCONFIRMED')],
  ['no pre-submission release',without('hilton-recovery-pre-submit-no-effect'),new HotelError('LOGIN_UNCONFIRMED')],
  ['no stage',without('hilton-account-sdk-false-document-incomplete'),new HotelError('LOGIN_UNCONFIRMED')],
  ['no phase',without('hilton-recovery-initial-account'),new HotelError('LOGIN_UNCONFIRMED')],
  ['different stage',[...without('hilton-account-sdk-false-document-incomplete'),'hilton-account-sdk-false-branch-changed'],new HotelError('LOGIN_UNCONFIRMED')],
  ['password evidence',[...receipt,'password-effect-unknown'],new HotelError('LOGIN_UNCONFIRMED')],
  ['other result code',receipt,new HotelError('CREDENTIAL_REJECTED')],
  ['not a HotelError',receipt,new Error('PRIVATE')],
 ];
 for(const [label,events,error] of kept)assert.equal(hiltonNotReadyFailure(label==='other source'?'ihg':'hilton',events,error,step),undefined,label);
});

test('new stage events are allowlisted, value-free and fit the persisted outcome bound',()=>{
 const added=[...ihgProofStages.map(stage=>`ihg-proof-${stage}`),...marriottProofStages.map(stage=>`marriott-proof-${stage}`),'marriott-recovery-armed',...recoveryPhases.map(phase=>`marriott-recovery-${phase}`)];
 for(const event of added){assert.ok((recoveryEvents as readonly string[]).includes(event),event);assert.match(event,/^[a-z0-9-]+$/);}
 assert.equal(new Set(recoveryEvents).size,recoveryEvents.length,'allowlist has no duplicates');
 // The largest possible IHG run: start, every proof stage, and its generic events.
 const ihg:RecoveryEvent[]=['worker-started',...ihgProofStages.map(stage=>`ihg-proof-${stage}` as RecoveryEvent),'password-effect-unknown','unknown-page','account-mismatch','extension-network-error','hotel-cleanup-failed'];
 assert.ok(ihg.length<=24);assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'unknown-page',events:ihg}),true);
 // The largest possible Marriott run: one phase is emitted per result.
 const marriott:RecoveryEvent[]=['worker-started','marriott-recovery-armed','marriott-recovery-response','marriott-proof-fresh-signed-out','password-effect-unknown','verification-ready','hotel-cleanup-failed'];
 assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'unknown-page',events:marriott}),true);
 assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'unknown-page',events:['worker-started','ihg-proof-PRIVATE']}),false);
});

test('IHG success categories fit the v1 receipt and never become a failure step',()=>{
 for(const category of ihgSuccessCategories){
  const events:RecoveryEvent[]=['worker-started','ihg-proof-recovered','account-verified','session-authenticated',`ihg-success-${category}`];
  assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'authenticated',events}),true,category);
  assert.equal(hotelRecoveryStep('ihg',events),'ihg-proof-recovered');
 }
 // A receipt from before this evidence (no category) stays valid and is simply unclassified.
 assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'authenticated',events:['worker-started','ihg-proof-recovered','account-verified','session-authenticated']}),true);
 assert.equal(validOutcome({version:1,helperPid:1,startedAt:1,result:'authenticated',events:['worker-started','session-authenticated','ihg-success-PRIVATE' as RecoveryEvent]}),false);
});

 test('IHG recovery messages distinguish proven password use from reused or unclassified sessions',()=>{
  assert.match(ihgRecoverySuccessMessage(['ihg-success-password-verified'])!,/using saved credentials/);
  assert.match(ihgRecoverySuccessMessage(['ihg-success-session-reused'])!,/no password submission was verified/);
  assert.match(ihgRecoverySuccessMessage(['ihg-success-human-completed'])!,/human assistance/);
  assert.match(ihgRecoverySuccessMessage(['ihg-success-unclassified'])!,/method was not verified/);
  assert.equal(ihgRecoverySuccessMessage(['session-authenticated','account-verified']),undefined);
  assert.equal(ihgRecoverySuccessMessage(['ihg-success-session-reused','ihg-success-password-verified']),undefined);
 });

 test('Hilton recovery messages state saved-credential use only for the password-accepted category',()=>{
  // Every message key is an allowlisted worker event.
  for(const category of hiltonSuccessCategories)assert.ok(recoveryEvents.includes(`hilton-success-${category}` as RecoveryEvent));
  assert.match(hiltonRecoverySuccessMessage(['hilton-success-password-accepted'])!,/^Hilton signed in automatically using saved credentials\.$/);
  assert.match(hiltonRecoverySuccessMessage(['hilton-success-session-reused'])!,/no password submission was verified/);
  assert.match(hiltonRecoverySuccessMessage(['hilton-success-human-completed'])!,/human assistance/);
  assert.match(hiltonRecoverySuccessMessage(['hilton-success-unclassified'])!,/method was not verified/);
  for(const category of ['session-reused','human-completed','unclassified'])assert.doesNotMatch(hiltonRecoverySuccessMessage([`hilton-success-${category}` as RecoveryEvent])!,/using saved credentials/);
  assert.equal(hiltonRecoverySuccessMessage(['session-authenticated','account-verified']),undefined);
  assert.equal(hiltonRecoverySuccessMessage(['hilton-success-session-reused','hilton-success-password-accepted']),undefined);
  assert.equal(hiltonRecoverySuccessMessage(['ihg-success-password-verified']),undefined,'another source never prints a Hilton claim');
 });

 test('Marriott recovery summary requires acknowledged submission and subsequent account proof without human assistance',()=>{
  const evidence:RecoveryEvent[]=['marriott-recovery-armed','marriott-recovery-response','account-verified','session-authenticated'];
  assert.match(marriottRecoverySuccessMessage(evidence),/submission was acknowledged.*verified afterwards/);
  for(const missing of evidence)assert.match(marriottRecoverySuccessMessage(evidence.filter(event=>event!==missing)),/method was not verified/);
  assert.match(marriottRecoverySuccessMessage([...evidence,'verification-ready']),/human assistance/);
  assert.match(marriottRecoverySuccessMessage(['session-authenticated','account-verified']),/method was not verified/);
  assert.match(marriottRecoverySuccessMessage(['ihg-success-password-verified']),/method was not verified/);
 });
