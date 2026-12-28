// The signed-out fallback (signed-out spec, orch78 2026-12-23): with no saved profile, or on request,
// a search runs straight away as a visitor; a sign-in that ends on the person's side is one more run, signed out, with its cause;
// only a proven profile is labelled signed in. Small components, known input to expected output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {signedOutLabel,signInFailureCause,stoppedOn,withoutCashForPoints} from '../src/route-search.js';
import {parseArgs} from '../src/args.js';
import {defaultProfile} from '../src/default-profile.js';
import {failedSignInNote,pricingHeader,pricingNote,sessionLost,sessionLostToOther,signedIn,noProfile,visitorRequested,memberPricingUnavailable,signInFailed,type SignInCause} from '../src/pricing.js';
import {renderResults} from '../src/render.js';
import {pricesNotShownSignedOut} from '../src/providers/signed-out.js';
import type {FlightSearch,SearchResult,FlightOption} from '../src/types.js';
import {accountRouteFailure,classifyRouteError} from '../src/route-errors.js';
import type {Attempt} from '../src/provider-routes.js';

const q:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-02-02',returnDate:'2099-02-09',adults:1,children:0,points:false};
const capture=(query:FlightSearch):SearchResult=>({query,searchedAt:new Date().toISOString(),outbound:[],coverage:'initial-results',warnings:[]});

test('the label and its sentence for every value',()=>{
 const base='These prices were read without a confirmed sign-in, so treat them as prices for a visitor who is not signed in.';
 assert.equal(pricingHeader(signedIn),'Pricing: signed_in profile_verified');assert.equal(pricingNote(signedIn),undefined);
 assert.equal(pricingHeader(noProfile),'Pricing: signed_out no_profile');assert.equal(pricingNote(noProfile),base+' No account for this site is set up on this Mac.');
 assert.equal(pricingHeader(visitorRequested),'Pricing: signed_out visitor_requested');assert.equal(pricingNote(visitorRequested),base+' Visitor prices were requested.');
 assert.equal(pricingHeader(memberPricingUnavailable),'Pricing: not_member_priced service_access');
 assert.equal(pricingNote(memberPricingUnavailable),'Expedia verified access to its search service; these prices are not presented as member prices.');
 const causes:Record<SignInCause,string>={not_set_up:' because this account is not set up on this Mac',tab_closed:' because the sign-in tab was closed',timed_out:' in time',
  not_accepted:' because the site did not accept the sign-in',other_account:' because a different account is signed in',unknown:''};
 for(const [cause,words] of Object.entries(causes) as [SignInCause,string][]){
  assert.equal(pricingHeader(signInFailed(cause)),'Pricing: signed_out sign_in_failed '+cause);
  assert.equal(pricingNote(signInFailed(cause)),base+' Sign-in did not complete'+words+'.');
 }
 const shown=signInFailed('other_account',true);
 assert.equal(pricingHeader(shown),'Pricing: signed_out sign_in_failed other_account site_shows_signed_in');
 assert.equal(pricingNote(shown),base+' Sign-in did not complete because a different account is signed in. The site appeared to be signed in to an account, so the prices may be that account\'s.');
 // The rendered result starts with the header, then the sentence; a verified profile has no sentence.
 const lines=renderResults({...capture({...q,profile:''}),pricing_session:noProfile,pricing_note:pricingNote(noProfile)}).split('\n');
 assert.deepEqual(lines.slice(0,2),['Pricing: signed_out no_profile',base+' No account for this site is set up on this Mac.']);
 assert.match(lines[3]!,/Profile: none$/);
 assert.equal(renderResults({...capture(q),pricing_session:signedIn}).split('\n')[1]!.startsWith('Delta'),true);
});

test('no profile named: the one saved profile, a visitor with none, a refusal with several',()=>{
 const several=(names:readonly string[])=>new Error(names.join(','));
 assert.equal(defaultProfile([],several),undefined);
 assert.equal(defaultProfile(['home'],several),'home');
 assert.throws(()=>defaultProfile(['home','work'],several),{message:'home,work'});
});

test('a search tells an unnamed profile, a named one and an asked-for visitor apart; only a search takes the visitor',()=>{
 const search=(...profile:string[])=>{
  const command=parseArgs(['search','--source','delta',...profile,'--origin','SEA','--destination','SFO','--depart','2099-02-02']);
  return command.kind==='search'?{profile:command.query.profile,visitor:command.visitor}:undefined;
 };
 assert.deepEqual(search(),{profile:'',visitor:undefined});
 assert.deepEqual(search('--profile','home'),{profile:'home',visitor:undefined});
 assert.deepEqual(search('--profile','@visitor'),{profile:'',visitor:true});
 assert.throws(()=>search('--profile','@home'),{code:'INVALID_INPUT'});
 assert.throws(()=>parseArgs(['auth','check','--source','delta','--profile','@visitor']),{code:'INVALID_INPUT'});
});

test('the coordinator reasons that stay errors have no cause',()=>{
 const last=(changes:Partial<Attempt>):Attempt=>({route:'chrome',operation:'recovery',phase:'recovery',outcome:'failure',reason:'provider-failure',eligibility:'terminal',cleanup:'confirmed',durationMs:1,...changes});
 for(const reason of ['cancelled','network-failure','browser-unavailable','setup-missing','busy','cache-provenance-changed'] as const)assert.equal(signInFailureCause(reason,undefined),undefined,reason);
 assert.equal(signInFailureCause('provider-failure',last({cause:'access-blocked'})),undefined);
 assert.equal(signInFailureCause('provider-failure',last({operation:'session-search',phase:'search'})),undefined);
 assert.equal(signInFailureCause('provider-failure',last({})),'unknown');
 // Another account signed in after the recovery (the worker's identity-conflict) is other_account, never not_set_up.
 assert.equal(signInFailureCause('identity-conflict',last({reason:'identity-conflict'})),'other_account');
 assert.equal(signInFailureCause('credential-paths-exhausted',last({reason:'identity-conflict'})),'other_account');
});

test('a different account after a sign-in that worked is said for every airline, and changes no route',()=>{
 const last=(operation:Attempt['operation'],f:ReturnType<typeof accountRouteFailure>['failure']):Attempt=>({route:'chrome',operation,phase:f.phase,outcome:'failure',reason:f.reason,eligibility:f.eligibility,cleanup:'confirmed',durationMs:1});
 for(const source of [undefined,'delta','united'] as const){
  const account=(status:'identity-mismatch'|'signed-out')=>classifyRouteError(accountRouteFailure({status,stage:'identity',lastPageState:'unobserved'},false,source));
  const other=account('identity-mismatch'),out=account('signed-out');
  // Routed as a signed-out session is, key for key: what may start a sign-in is unchanged.
  assert.deepEqual(other.failure,out.failure);assert.deepEqual([other.code,other.failure.reason,other.failure.eligibility],['ACCOUNT_VERIFICATION_REQUIRED','session-required','credentials']);
  const label=(error:typeof other,operation:Attempt['operation'])=>{const attempt=last(operation,error.failure);return signedOutLabel(stoppedOn('password-replay-blocked',attempt),attempt,error.otherAccount);};
  assert.deepEqual(label(other,'recovered-search'),sessionLostToOther);assert.deepEqual(label(out,'recovered-search'),sessionLost);
  assert.deepEqual(label(other,'recovery'),signInFailed('unknown'),'a sign-in that ended itself keeps its own cause');
 }
});

const option=(fares:FlightOption['fares']):FlightOption=>({segments:[],fares} as unknown as FlightOption);
test('a points search read signed out never returns cash in place of points, and says so',()=>{
 const pq={...q,points:true};
 const mixed=withoutCashForPoints({...capture(pq),outbound:[option([{product:'Main',available:true,points:12000} as never,{product:'First',available:true,cash:300} as never])]});
 assert.deepEqual(mixed.outbound[0]!.fares.map(f=>f.product),['Main']);
 assert.equal(mixed.warnings.at(-1),'Some fares in the results read without a confirmed sign-in had only cash prices; they are left out of this points search.');
 const cashOnly=withoutCashForPoints({...capture(pq),outbound:[option([{product:'Main',available:true,cash:200} as never])]});
 assert.deepEqual(cashOnly.outbound,[]);assert.equal(cashOnly.warnings.at(-1),'The results read without a confirmed sign-in showed no points prices; cash prices are not given in their place.');
 const cash=capture(q);assert.equal(withoutCashForPoints(cash),cash,'a cash search is unchanged');
 // The site refusing signed-out prices (an HTTP 401) is an empty result that says so, for that payment type.
 assert.deepEqual(pricesNotShownSignedOut(pq).warnings,['Points prices were not read: the site answered this price request only for a signed-in account.']);
 assert.deepEqual(pricesNotShownSignedOut(pq).outbound,[]);
 assert.deepEqual(pricesNotShownSignedOut(q).warnings,['Cash prices were not read: the site answered this price request only for a signed-in account.']);
});

// Live 2026-12-27: the sign-in worked, the results could not be read, and the person was
// told "Sign-in did not complete".
test('a search that fails after a sign-in that worked is never called a failed sign-in',()=>{
 const last=(changes:Partial<Attempt>):Attempt=>({route:'chrome',operation:'recovered-search',phase:'search',outcome:'failure',reason:'provider-failure',eligibility:'next-route',cleanup:'confirmed',durationMs:1,...changes});
 const ended=(reason:Parameters<typeof signedOutLabel>[0],attempt:Attempt)=>{const about=stoppedOn(reason,attempt);return {about,label:signedOutLabel(about,attempt)};};
 for(const stop of ['password-replay-blocked','credential-paths-exhausted'] as const){
  // Signed in, then the search failed: that failure, and no visitor run.
  assert.deepEqual(ended(stop,last({})),{about:'provider-failure',label:undefined},stop);
  assert.deepEqual(ended(stop,last({reason:'network-failure'})),{about:'network-failure',label:undefined},stop);
  // Signed in, then no longer confirmed: a visitor run that says so.
  assert.deepEqual(ended(stop,last({reason:'session-required',phase:'session',eligibility:'credentials'})),{about:'session-required',label:sessionLost},stop);
 }
 // Signed in, then another account was there: said, but not as a failed sign-in.
 assert.deepEqual(ended('identity-conflict',last({reason:'identity-conflict',eligibility:'terminal'})).label,sessionLostToOther);
 assert.equal(ended('invalid-evidence',last({reason:'invalid-evidence'})).label,undefined);
 for(const reason of ['cancelled','trust-failure'] as const)assert.equal(ended(reason,last({reason})).label,undefined,reason);
 // The sign-in itself failed.
 const recovery={operation:'recovery',phase:'recovery'} as const;
 assert.deepEqual(ended('password-replay-blocked',last({...recovery,reason:'network-failure'})),{about:'password-replay-blocked',label:signInFailed('unknown')});
 assert.deepEqual(ended('credential-rejected',last({...recovery,reason:'credential-rejected'})).label,signInFailed('not_accepted'));
 assert.deepEqual(ended('login-timeout',last({...recovery,reason:'login-timeout'})).label,signInFailed('timed_out'));
 assert.deepEqual(ended('identity-conflict',last({...recovery,reason:'identity-conflict'})).label,signInFailed('other_account',true));
 // The words for a session that was lost.
 assert.equal(pricingHeader(sessionLost),'Pricing: signed_out session_lost');
 assert.equal(pricingNote(sessionLost),'These prices were read without a confirmed sign-in, so treat them as prices for a visitor who is not signed in. Sign-in worked, but it could no longer be confirmed before the search finished.');
 assert.equal(failedSignInNote(sessionLost),'Sign-in worked, but it could no longer be confirmed before the search finished, so the search went on as a visitor who is not signed in. That visitor search did not return results, so no prices are given.');
 assert.equal(pricingHeader(sessionLostToOther),'Pricing: signed_out session_lost other_account site_shows_signed_in');
 assert.match(pricingNote(sessionLostToOther)!,/ Sign-in worked, but it could no longer be confirmed before the search finished because a different account is signed in\. The site appeared to be signed in to an account/);
 assert.match(failedSignInNote(sessionLostToOther)!,/^Sign-in worked, but .* because a different account is signed in, so the search went on as a visitor/);
});
