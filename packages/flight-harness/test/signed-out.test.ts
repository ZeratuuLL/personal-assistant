// The signed-out fallback (signed-out spec, orch78 2026-12-23): no profile searches straight away as
// a visitor; a sign-in that ends on the person's side is one more run, signed out, with its cause;
// only a proven profile is labelled signed in. Small components, known input to expected output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {signInFailureCause,withoutCashForPoints} from '../src/route-search.js';
import {pricingHeader,pricingNote,signedIn,noProfile,memberPricingUnavailable,signInFailed,type SignInCause} from '../src/pricing.js';
import {renderResults} from '../src/render.js';
import {pricesNotShownSignedOut} from '../src/providers/signed-out.js';
import type {FlightSearch,SearchResult,FlightOption} from '../src/types.js';
import type {Attempt} from '../src/provider-routes.js';

const q:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-02-02',returnDate:'2099-02-09',adults:1,children:0,points:false};
const capture=(query:FlightSearch):SearchResult=>({query,searchedAt:new Date().toISOString(),outbound:[],coverage:'initial-results',warnings:[]});

test('the label and its sentence for every value',()=>{
 const base='These prices were read without a confirmed sign-in, so treat them as prices for a visitor who is not signed in.';
 assert.equal(pricingHeader(signedIn),'Pricing: signed_in profile_verified');assert.equal(pricingNote(signedIn),undefined);
 assert.equal(pricingHeader(noProfile),'Pricing: signed_out no_profile');assert.equal(pricingNote(noProfile),base+' No account profile was given.');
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
 assert.deepEqual(lines.slice(0,2),['Pricing: signed_out no_profile',base+' No account profile was given.']);
 assert.match(lines[3]!,/Profile: none$/);
 assert.equal(renderResults({...capture(q),pricing_session:signedIn}).split('\n')[1]!.startsWith('Delta'),true);
});

test('the coordinator reasons that stay errors have no cause',()=>{
 const last=(changes:Partial<Attempt>):Attempt=>({route:'chrome',operation:'recovery',phase:'recovery',outcome:'failure',reason:'provider-failure',eligibility:'terminal',cleanup:'confirmed',durationMs:1,...changes});
 for(const reason of ['cancelled','network-failure','browser-unavailable','setup-missing','busy','cache-provenance-changed'] as const)assert.equal(signInFailureCause(reason,undefined),undefined,reason);
 assert.equal(signInFailureCause('provider-failure',last({cause:'access-blocked'})),undefined);
 assert.equal(signInFailureCause('provider-failure',last({operation:'session-search',phase:'search'})),undefined);
 assert.equal(signInFailureCause('provider-failure',last({})),'unknown');
 // A session lost again after its recovery (mid-read) goes on signed out too.
 assert.equal(signInFailureCause('session-required',last({operation:'recovered-search',phase:'search'})),'unknown');
 // Another account signed in after the recovery (the worker's identity-conflict) is other_account, never not_set_up.
 assert.equal(signInFailureCause('identity-conflict',last({reason:'identity-conflict'})),'other_account');
 assert.equal(signInFailureCause('credential-paths-exhausted',last({reason:'identity-conflict'})),'other_account');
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
