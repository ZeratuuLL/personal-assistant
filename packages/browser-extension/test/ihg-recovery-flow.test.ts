import test from 'node:test';
import assert from 'node:assert/strict';
import {ihgRecoveryBudget,performIhgRecovery,type IhgRecoveryDependencies} from '../src/hotel/providers/ihg/recovery.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import type {AccountProof} from '../src/hotel/protocol.js';
import type {IhgRecoveryRequest} from '../src/hotel/recovery-protocol.js';
import { HotelFlowError, type HotelBrowserApi, type HotelActivationPin } from '../src/hotel/runtime.js';

// `fill` is the synthetic page's reply to the one fill-submit injection; `reject`,
// `wrong-document` and `missing` model a lost or unusable reply after dispatch.
type Fill='submitted'|'submission-unknown'|'unknown-page'|'challenge'|'reject'|'wrong-document'|'missing'|'cancel';
async function fixture(options:{result?:'authenticated'|'identity-mismatch'|'never'|'sdk-only'|'transient-sdk-only';sdkOnly?:'bound'|'other';initial?:'signed-out'|'authenticated'|'challenge';fill?:Fill;pageAfterSubmit?:'ready'|'credential-rejected'|'challenge';anchorFails?:Error;naturalAuth?:boolean;openError?:Error;confirmBeforeFill?:Error;afterClose?:boolean;controller?:AbortController}={}){
 let time=1000,inspect=0,submits=0,shows=0,closed=0,anchors=0,confirms=0,natural=false;const navigations:('home'|'login'|'search-entry')[]=[],order:string[]=[];const identity='synthetic-ihg-uid',salt='a'.repeat(64),expected=await hotelAccountProof(salt,identity);
 const request:IhgRecoveryRequest={source:'ihg',profile:'synthetic',action:'recover',expected,credential:{username:'member@example.test',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:72000};
 const pin:HotelActivationPin={documentId:'login-document',href:'https://www.ihg.com/hotels/us/en/reservation'};
 const tabs={
  // Recovery opens beside a stale anchor with the ephemeral, continuity-checked option.
  initialize:async()=>{},openIhgAccount:async(...args:unknown[])=>{assert.deepEqual(args[1],{staleAnchor:'ephemeral'});order.push('open');if(options.openError)throw options.openError;return 2;},navigate:async(_id:number,kind:'home'|'login'|'search-entry')=>{navigations.push(kind);},
  confirmIhgStaleAnchor:async()=>{confirms++;order.push('confirm');if(options.confirmBeforeFill)throw options.confirmBeforeFill;},
  confirmIhgStaleAnchorAfterClose:async(ms:number)=>{order.push('confirm-after-close');assert.ok(ms>0&&ms<=ihgRecoveryBudget.cleanup);return options.afterClose??true;},
  inspect:async()=>{
   inspect++;
   // v12: SDK identity beside the site's own visible Sign In (live shape).
   if(inspect<=1&&options.sdkOnly)return {state:'signed-out' as const,stage:'ihg-sdk-site-inactive' as const,identity:options.sdkOnly==='bound'?identity:'other-PRIVATE_UID'};
   if(inspect>1&&options.result==='sdk-only')return {state:'signed-out' as const,stage:'ihg-sdk-site-inactive' as const,identity};
   // v15: a hydrating header may read SDK-only (fallback) once before the session shows.
   if(inspect===2&&options.result==='transient-sdk-only')return {state:'signed-out' as const,stage:'ihg-sdk-site-inactive' as const,identity};
   if(inspect<=1&&options.initial==='authenticated')return {state:'authenticated' as const,identity};
   if(inspect<=1&&options.initial==='challenge')return {state:'access-denied' as const,stage:'ihg-human-verification' as const};
   if(inspect<=1||options.result==='never')return {state:'signed-out' as const};
   return options.result==='identity-mismatch'?{state:'authenticated' as const,identity:'other'}:{state:'authenticated' as const,identity};
  },
  ihgRecoveryPin:async(_id:number,expected?:HotelActivationPin)=>expected??pin,
  ihgUpdateRevision:()=>0,
  waitForIhgUpdate:async(_id:number,after:number,ms:number)=>{time+=ms;if(options.naturalAuth&&!natural){natural=true;return after+1;}return after;},
  ensureIhgSessionAnchor:async(_id:number,scope:{source:'ihg';profile:string;expected:AccountProof})=>{assert.deepEqual(scope,{source:'ihg',profile:'synthetic',expected});anchors++;order.push('anchor');if(options.anchorFails)throw options.anchorFails;},
  show:async()=>{shows++;},close:async()=>{closed++;order.push('close');return true;},
 };
 const api={scripting:{executeScript:async({args}:any)=>{const action=args[1];if(action==='inspect')return [{documentId:pin.documentId,result:submits?(options.pageAfterSubmit??'ready'):'ready'}];if(action==='fill-submit'){
  order.push('fill');assert.equal(args[2].username,'member@example.test');assert.equal(args[2].password,'SYNTHETIC_SECRET');submits++;
  const fill=options.fill??'submitted';
  if(fill==='reject')throw Error('Frame with ID 0 was removed.');
  if(fill==='cancel'){options.controller!.abort();throw Error('Frame with ID 0 was removed.');}
  if(fill==='missing')return [];
  return [{documentId:fill==='wrong-document'?'other-document':pin.documentId,result:fill==='wrong-document'?'submitted':fill}];
 }return [{documentId:pin.documentId,result:'ready'}];}}} as unknown as HotelBrowserApi;
 const dependencies:IhgRecoveryDependencies={now:()=>time,pause:async ms=>{time+=ms;},tabs:()=>tabs};
 const run=(notify:(event:'verification-ready')=>void=()=>{})=>performIhgRecovery(request,api,(options.controller??new AbortController()).signal,notify,dependencies);
 return {api,dependencies,request,expected,order,run,confirms:()=>confirms,counts:()=>({submits,shows,closed,anchors,navigations})};
}
const authenticated=(proof:AccountProof,passwordSubmission:boolean|'unknown',human:'none'|'completed')=>({status:'authenticated',proof,passwordSubmission,human});

test('IHG recovery submits saved credentials once and requires the bound account proof',async()=>{
 const f=await fixture(),result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>assert.fail('human fallback is not needed'),f.dependencies);
 assert.deepEqual(result,{result:authenticated(f.expected,true,'none'),cleanupComplete:true});
 assert.deepEqual(f.counts(),{submits:1,shows:0,closed:1,anchors:1,navigations:['login','home']});assert.deepEqual(f.request.credential,{username:'',password:''});
});

test('IHG recovery accepts natural account proof before any forced home navigation',async()=>{
 const f=await fixture({naturalAuth:true}),result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(result,{result:authenticated(f.expected,true,'none'),cleanupComplete:true});
 assert.deepEqual(f.counts().navigations,['login']);
});

// Beside a stale anchor, continuity is confirmed before the fill, when the proof
// is accepted, and after cleanup; any change is never success.
test('IHG recovery confirms the stale anchor before the fill, at proof acceptance and after cleanup',async()=>{
 const f=await fixture(),result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(result,{result:authenticated(f.expected,true,'none'),cleanupComplete:true});
 assert.deepEqual(f.order,['open','confirm','fill','anchor','close','confirm-after-close']);
});
test('IHG recovery dispatches no credential when the stale anchor changed before the fill',async()=>{
 const f=await fixture({confirmBeforeFill:new HotelFlowError('site-changed','ihg-anchor-stale-changed')}),result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.equal(result.result.status,'site-changed');assert.equal(f.counts().submits,0);assert.equal(f.order.includes('fill'),false);assert.equal(f.order.includes('anchor'),false);
 assert.deepEqual(f.request.credential,{username:'',password:''});assert.equal(result.cleanupComplete,true);
});
test('IHG recovery never accepts a proof when the stale anchor changed at acceptance or during cleanup',async()=>{
 const atAcceptance=await fixture({anchorFails:new HotelFlowError('site-changed','ihg-anchor-stale-changed')});
 assert.deepEqual((await performIhgRecovery(atAcceptance.request,atAcceptance.api,new AbortController().signal,()=>{},atAcceptance.dependencies)).result,{status:'site-changed',phase:'final-account',stage:'ihg-anchor-stale-changed'});
 const afterCleanup=await fixture({afterClose:false});
 const answer=await performIhgRecovery(afterCleanup.request,afterCleanup.api,new AbortController().signal,()=>{},afterCleanup.dependencies);
 assert.deepEqual(answer,{result:{status:'site-changed',phase:'final-account',stage:'ihg-anchor-stale-changed'},cleanupComplete:true});assert.equal(afterCleanup.counts().closed,1);
});
test('IHG ownership refusals at opening keep their stage in the initial-account phase and send no credential',async()=>{
 for(const stage of ['ihg-handoff-stale-live','ihg-anchor-overflow-stale','ihg-ownership-context-mismatch','ihg-ownership-generation-invalid'] as const){
  const f=await fixture({openError:new HotelFlowError('site-changed',stage)}),result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
  assert.deepEqual(result.result,{status:'site-changed',phase:'initial-account',stage},stage);assert.equal(f.counts().submits,0);assert.equal(f.confirms(),0);
 }
});

test('IHG login transition allows both bounded document pins around the observed sign-in click',()=>{
 // openIhgLogin can perform a 2s tab read, 2.5s document read and 2s
 // continuity read both before and after its 3.5s click operation.
 assert.ok(ihgRecoveryBudget.loginDocument>=16500);
});

test('a fresh recovery tab with an SDK-only bound identity takes the native Sign In and submits once',async()=>{
 const f=await fixture({sdkOnly:'bound'}),result=await f.run();
 assert.deepEqual(result,{result:authenticated(f.expected,true,'none'),cleanupComplete:true});
 assert.deepEqual(f.counts(),{submits:1,shows:0,closed:1,anchors:1,navigations:['login','home']});
});
test('an SDK-only identity for a different account stops before Sign In or any credential use',async()=>{
 const f=await fixture({sdkOnly:'other'}),result=await f.run();
 assert.equal(result.result.status,'identity-mismatch');assert.equal(f.counts().submits,0);assert.deepEqual(f.counts().navigations,[]);assert.equal(f.counts().anchors,0);
 assert.deepEqual(f.request.credential,{username:'',password:''});assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});
test('after the one submit, an SDK-only page is never success: the effect stays unknown',async()=>{
 const f=await fixture({sdkOnly:'bound',result:'sdk-only'}),result=await f.run();
 assert.deepEqual(result.result,{status:'password-effect-unknown',phase:'response'});assert.equal(f.counts().submits,1);assert.equal(f.counts().anchors,0);
});
test('a transient SDK-only read after the submit is not terminal: the bound proof still succeeds with one submission',async()=>{
 const f=await fixture({result:'transient-sdk-only'}),result=await f.run();
 assert.deepEqual(result,{result:authenticated(f.expected,true,'none'),cleanupComplete:true});
 assert.equal(f.counts().submits,1);assert.equal(f.counts().shows,0);assert.equal(f.counts().anchors,1);
});

test('IHG recovery never turns a different authenticated account into success',async()=>{
 const f=await fixture({result:'identity-mismatch'}),result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(result,{result:{status:'identity-mismatch',phase:'response'},cleanupComplete:true});assert.equal(f.counts().submits,1);
});

test('IHG recovery cannot acknowledge authentication when anchor persistence fails',async()=>{
 const f=await fixture({anchorFails:Error('PRIVATE storage failure')}),answer=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(answer,{result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete:true});assert.equal(f.counts().anchors,1);
});

test('IHG initial account polling inspects once per iteration before pausing',async()=>{
 const f=await fixture(),events:string[]=[],basePause=f.dependencies.pause;let reads=0;
 f.dependencies.pause=async(ms,signal)=>{events.push('pause');await basePause(ms,signal);};
 f.dependencies.tabs=()=>({
  initialize:async()=>{},openIhgAccount:async()=>2,navigate:async()=>{},
  inspect:async()=>{events.push('inspect');reads++;return reads===1?{state:'pending' as const,stage:'ihg-document-parsing' as const}:reads===2?{state:'signed-out' as const}:{state:'authenticated' as const,identity:'synthetic-ihg-uid'};},
  ihgRecoveryPin:async(_id:number,expected?:HotelActivationPin)=>expected??{documentId:'login-document',href:'https://www.ihg.com/hotels/us/en/reservation'},
  ihgUpdateRevision:()=>0,waitForIhgUpdate:async(_id:number,after:number,ms:number)=>{await basePause(ms,new AbortController().signal);return after;},
  ensureIhgSessionAnchor:async()=>{},confirmIhgStaleAnchor:async()=>{},confirmIhgStaleAnchorAfterClose:async()=>true,show:async()=>{},close:async()=>true,
 });
 const result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.equal(result.result.status,'authenticated');assert.equal(f.counts().submits,1);
 assert.deepEqual(events.slice(0,3),['inspect','pause','inspect']);
});

test('IHG explicit credential rejection is terminal and the owned tab is cleaned',async()=>{
 const f=await fixture({pageAfterSubmit:'credential-rejected'});
 // Keep account proof pending so the fixed page classifier supplies rejection.
 let reads=0;f.dependencies.tabs=()=>({
  initialize:async()=>{},openIhgAccount:async()=>2,navigate:async()=>{},
  inspect:async()=>{reads++;return reads<=2?{state:'signed-out' as const}:{state:'pending' as const,stage:'sdk-missing' as const};},
  ihgRecoveryPin:async(_id:number,expected?:HotelActivationPin)=>expected??{documentId:'login-document',href:'https://www.ihg.com/hotels/us/en/reservation'},
  ihgUpdateRevision:()=>0,waitForIhgUpdate:async(_id:number,after:number,ms:number)=>{await f.dependencies.pause(ms,new AbortController().signal);return after;},
  ensureIhgSessionAnchor:async()=>{},confirmIhgStaleAnchor:async()=>{},confirmIhgStaleAnchorAfterClose:async()=>true,
  show:async()=>{},close:async()=>true,
 });
 const result=await performIhgRecovery(f.request,f.api,new AbortController().signal,()=>{},f.dependencies);
 assert.deepEqual(result,{result:{status:'credential-rejected',phase:'response'},cleanupComplete:true});assert.equal(f.counts().submits,1);
});

// Authenticated evidence: `passwordSubmission` and `human` say how success was reached.
test('IHG recovery evidence distinguishes session reuse, an acknowledged password and human completion',async()=>{
 const reused=await fixture({initial:'authenticated'}),reusedAnswer=await reused.run(()=>assert.fail('no human step'));
 assert.deepEqual(reusedAnswer,{result:authenticated(reused.expected,false,'none'),cleanupComplete:true});assert.equal(reused.counts().submits,0);
 const notified:string[]=[];
 const before=await fixture({initial:'challenge'}),beforeAnswer=await before.run(event=>notified.push(event));
 assert.deepEqual(beforeAnswer.result,authenticated(before.expected,false,'completed'));assert.equal(before.counts().submits,0);assert.deepEqual(notified,['verification-ready']);
 const proven=await fixture({fill:'challenge'}),provenAnswer=await proven.run();
 assert.deepEqual(provenAnswer.result,authenticated(proven.expected,false,'completed'),'a challenge reply proves no dispatch');assert.equal(proven.counts().submits,1);
 const after=await fixture({pageAfterSubmit:'challenge'}),afterAnswer=await after.run();
 assert.deepEqual(afterAnswer.result,authenticated(after.expected,true,'completed'));assert.equal(after.counts().submits,1);
});

test('an unacknowledged or lost fill-submit reply stays unknown and is only observed, never repeated',async()=>{
 for(const fill of ['submission-unknown','reject','wrong-document','missing'] as const){
  const f=await fixture({fill}),answer=await f.run();
  assert.deepEqual(answer,{result:authenticated(f.expected,'unknown','none'),cleanupComplete:true},fill);assert.equal(f.counts().submits,1,fill);
 }
 const unseen=await fixture({fill:'reject',result:'never'}),unseenAnswer=await unseen.run();
 assert.deepEqual(unseenAnswer.result,{status:'password-effect-unknown',phase:'response'});assert.equal(unseen.counts().submits,1);
});

test('a valid no-dispatch reply resets the evidence, and cancellation after dispatch keeps the effect unknown',async()=>{
 const none=await fixture({fill:'unknown-page'}),noneAnswer=await none.run();
 assert.deepEqual(noneAnswer.result,{status:'unknown-page',phase:'submission'});assert.equal(none.counts().submits,1);
 const controller=new AbortController(),cancelled=await fixture({fill:'cancel',controller}),cancelledAnswer=await cancelled.run();
 assert.deepEqual(cancelledAnswer.result,{status:'password-effect-unknown',phase:'submission'});assert.equal(cancelled.counts().submits,1);
 assert.deepEqual(cancelled.request.credential,{username:'',password:''});
});
