// The one account-state sample of a signed-out airline search (live lesson so-hilton3: a header
// re-read in a loop after the data was read threw the data away). Small components, known input
// to expected output: the sample's class, its value-free counts, the search's answer, the result
// protocols' marker and the label it becomes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleOrUnknown,visitorControl,visitorCounts,visitorOutcome,visitorPage,type VisitorSample} from '../src/providers/visitor-sample.js';
import {withFlightTrace,type TraceRecord} from '../src/flight-trace.js';
import {validAlaskaSearchResult} from '../src/providers/alaska/protocol.js';
import {validDeltaDomSearchResult} from '../src/providers/delta/dom-protocol.js';
import {validUnitedSearchResult} from '../src/providers/united/protocol.js';
import {labelled,type FlightSearch,type SearchResult} from '../src/types.js';
import {noProfile,signedIn,signInFailed,pricingHeader} from '../src/pricing.js';
import {renderResults} from '../src/render.js';

const sample=(page:VisitorSample['page'],controls=[visitorControl('Sign in',true),visitorControl('Sign out',false),visitorControl('Book',true)]):VisitorSample=>({page,complete:true,controls});

test('each recogniser state is one closed class: only a block or a challenge is not a visitor page',()=>{
 assert.equal(visitorPage('signed-in'),'signed-in');
 for(const state of ['login-entry','identifier','password','credentials'])assert.equal(visitorPage(state),'signed-out');
 for(const state of ['unknown','site-error','credential-rejected','login-entry-unavailable','submitted'])assert.equal(visitorPage(state),'unknown');
 assert.equal(visitorPage('verification-required'),'challenge');
 assert.equal(visitorPage('access-denied'),'blocked');assert.equal(visitorPage('signed-in',true),'blocked');
 assert.deepEqual([visitorControl(' Log  in ',false),visitorControl('LOG OUT',true),visitorControl('Sign in to see more',true),visitorControl(null,true)].map(c=>c.label),['sign-in','sign-out','other','other']);
});

test('the counts say why a sample was unknown, value-free: complete, shown controls, sign-in and sign-out shown or hidden',()=>{
 assert.deepEqual(visitorCounts(sample('unknown')),{complete:1,controls:2,'sign-in-visible':1,'sign-in-hidden':0,'sign-out-visible':0,'sign-out-hidden':1});
 assert.deepEqual(visitorCounts({page:'unknown',complete:false,controls:[]}),{complete:0,controls:0,'sign-in-visible':0,'sign-in-hidden':0,'sign-out-visible':0,'sign-out-hidden':0});
});

test('one sample, one answer: signed out and unknown go on, signed in marks the result, a block or challenge stops',()=>{
 const records:TraceRecord[]=[];
 const answers=withFlightTrace(()=>(['signed-out','unknown','signed-in','blocked','challenge'] as const).map(page=>visitorOutcome('united',sample(page))),r=>{records.push(r);});
 assert.deepEqual(answers.slice(0,3),[{siteShowsSignedIn:false},{siteShowsSignedIn:false},{siteShowsSignedIn:true}]);
 assert.deepEqual(answers[3],{refusal:{status:'access-blocked',stage:'identity',lastPageState:'unknown'}});
 assert.deepEqual(answers[4],{refusal:{status:'access-blocked',stage:'identity',lastPageState:'verification-required'}});
 // One trace point per sample: the class and the counts, never page text.
 const points=records.filter(r=>r.step==='visitor-sample');
 assert.deepEqual(points.map(r=>[r.source,r.cause]),[['united','signed-out'],['united','unknown'],['united','signed-in'],['united','blocked'],['united','challenge']]);
 assert.deepEqual(points[1]!.counts,visitorCounts(sample('unknown')));
 assert.doesNotMatch(JSON.stringify(records),/Sign in|Book/);
});

test('a sample that cannot be read is unknown, never an error',async()=>{
 assert.deepEqual(await sampleOrUnknown(async()=>{throw Error('dom-limit');}),{page:'unknown',complete:false,controls:[]});
 assert.deepEqual(visitorOutcome('alaska',await sampleOrUnknown(async()=>{throw Error('tab-gone');})),{siteShowsSignedIn:false});
});

test('the three result protocols carry the marker only as true',()=>{
 const alaska={status:'captured',data:{results:'{}',returns:null}};
 assert.ok(validAlaskaSearchResult(alaska,false));assert.ok(validAlaskaSearchResult({...alaska,siteShowsSignedIn:true},false));
 assert.equal(validAlaskaSearchResult({...alaska,siteShowsSignedIn:false},false),false);
 // An empty Delta capture is valid only under a capture scope.
 const delta={status:'captured',data:{phase:'outbound',options:[],selectedOutbound:null,captureFilters:{outboundDeparture:[[1020,1022]]}}};
 assert.ok(validDeltaDomSearchResult(delta));assert.ok(validDeltaDomSearchResult({...delta,siteShowsSignedIn:true}));
 assert.equal(validDeltaDomSearchResult({...delta,siteShowsSignedIn:false}),false);
 const united={status:'captured',data:{phase:'outbound',options:[],selectedOutbound:null}};
 assert.ok(validUnitedSearchResult(united));assert.ok(validUnitedSearchResult({...united,siteShowsSignedIn:true}));
 assert.equal(validUnitedSearchResult({...united,siteShowsSignedIn:false}),false);
});

const q:FlightSearch={provider:'united',profile:'',origin:'SEA',destination:'SFO',depart:'2099-02-02',adults:1,children:0,points:false};
const read=(marked:boolean):SearchResult=>({query:q,searchedAt:new Date().toISOString(),outbound:[],coverage:'initial-results',warnings:[],...(marked?{siteShowsSignedIn:true as const}:{})});

test('the marker becomes site_shows_signed_in on a signed-out label only, and is never rendered on its own',()=>{
 const shown=labelled(read(true),noProfile);
 assert.equal(shown.siteShowsSignedIn,undefined);assert.deepEqual(shown.pricing_session,{...noProfile,site_shows_signed_in:true});
 assert.equal(renderResults(shown).split('\n')[0],'Pricing: signed_out no_profile site_shows_signed_in');
 assert.match(shown.pricing_note!,/appeared to be signed in to an account/);
 assert.equal(pricingHeader(labelled(read(true),signInFailed('timed_out')).pricing_session!),'Pricing: signed_out sign_in_failed timed_out site_shows_signed_in');
 // A proven sign-in is never relabelled by it.
 assert.deepEqual(labelled(read(true),signedIn).pricing_session,signedIn);
 assert.deepEqual(labelled(read(false),noProfile).pricing_session,noProfile);
});
