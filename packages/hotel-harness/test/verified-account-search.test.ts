import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {withVerifiedHyattAccount} from '../src/hyatt-account-connect.js';
import {withVerifiedMarriottAccount} from '../src/marriott-account-connect.js';
import {establishHyattAccountBinding,readHyattAccountBinding,hasHyattRecoverySuppression,hyattAccountBindingName} from '../src/hyatt-account-state.js';
import {establishMarriottAccountBinding,readMarriottAccountBinding,hasMarriottRecoverySuppression,marriottAccountBindingName} from '../src/marriott-account-state.js';
import {hyattPublicRouteName} from '../src/hyatt-public-route.js';
import {marriottPublicRouteName} from '../src/marriott-public-route.js';
import {HotelError} from '../src/errors.js';
import {HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import type {HyattAccountCheckResult} from '../../browser-extension/src/hotel/hyatt-account-protocol.js';
import {emptyMarriottAccountProof,type MarriottAccountProofResult} from '../../browser-extension/src/hotel/marriott-account-protocol.js';
import {hyattFixture} from './fixtures/hyatt-public.js';
import {marriottFixture} from './fixtures/marriott-public.js';
const profile='personal',identity={salt:'b'.repeat(64),identityDigest:'c'.repeat(64)};
const denied=(promise:Promise<unknown>,code:HotelError['code'])=>assert.rejects(promise,error=>error instanceof HotelError&&error.code===code);
const forbidden=async()=>{assert.fail('Unexpected credentials, recovery, or browser operation');};
type Outcome='ready'|'signed-out'|'mismatch'|'malformed';
async function fixture(t:TestContext,source:'hyatt'|'marriott',bound=true){
 const f=source==='hyatt'?hyattFixture(t):marriottFixture(t);
 fs.writeFileSync(path.join(f.bridge,'hotel.json'),JSON.stringify({version:2,source:'hilton',profile:'transport'}),{mode:0o600});await f.route();
 const establish=()=>source==='hyatt'?establishHyattAccountBinding(profile,identity,f.sessions):establishMarriottAccountBinding(profile,identity,f.sessions);if(bound)establish();
 const binding=()=>source==='hyatt'?readHyattAccountBinding(profile,f.sessions).binding:readMarriottAccountBinding(profile,f.sessions).binding;
 const suppressed=()=>source==='hyatt'?hasHyattRecoverySuppression(profile,f.sessions):hasMarriottRecoverySuppression(profile,f.sessions);
 const events:string[]=[],hooks:{outcome:Outcome;close?:(id:number)=>Promise<void>}={outcome:'ready'};let hosts=0;
 const hostFactory=async()=>{
  const id=++hosts;
  const host:HotelHost={run:forbidden,recover:forbidden,search:forbidden,observe:forbidden,discover:forbidden,cacheAssets:forbidden,marriottDestination:forbidden,marriottNativeSearch:forbidden,marriottPublicPrices:forbidden,
   wait:async()=>{events.push(`wait:${id}`);},close:async()=>{events.push(`close:${id}`);await hooks.close?.(id);},
   checkHyatt:async request=>{
    events.push(`proof:${id}`);if(hooks.outcome==='signed-out')return {status:'signed-out'};
    if(hooks.outcome==='malformed')return {status:'signed-out',extra:true} as unknown as HyattAccountCheckResult;
    return {status:'authenticated',proof:{salt:request.action==='attach'||request.action==='manual-attach'?request.salt:request.expected.salt,identityDigest:hooks.outcome==='mismatch'?'d'.repeat(64):identity.identityDigest}};
   },
   marriottAccountProof:async request=>{
    events.push(`proof:${id}`);const empty=emptyMarriottAccountProof(request,'signed-out');if(hooks.outcome==='signed-out')return empty;
    if(hooks.outcome==='malformed')return {...empty,extra:true} as MarriottAccountProofResult;
    return {...empty,outcome:'authenticated',stage:'complete',settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:hooks.outcome==='mismatch'?'d'.repeat(64):identity.identityDigest}};
   }};return host;
 };
 const run=source==='hyatt'?withVerifiedHyattAccount:withVerifiedMarriottAccount,options={sessions:f.sessions,hostFactory,credentials:forbidden,recover:forbidden};
 const mutate=(kind:'route'|'connection'|'binding')=>{
  const file=kind==='connection'?path.join(f.bridge,'connection.json'):path.join(f.sessions.directory(source,profile),kind==='route'?(source==='hyatt'?hyattPublicRouteName:marriottPublicRouteName):(source==='hyatt'?hyattAccountBindingName:marriottAccountBindingName)),value=JSON.parse(fs.readFileSync(file,'utf8'));
  if(kind==='route')value.transport.profile='changed';else value[kind==='connection'?'token':'identityDigest']='e'.repeat(64);fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
 };return {...f,run,options,events,hooks,establish,binding,suppressed,mutate,hosts:()=>hosts};
}
for(const source of ['hyatt','marriott'] as const){
 for(const bound of [false,true])test(`${source} verified search ${bound?'bound':'bootstrap'} holds both locks until post-proof closes`,async t=>{
  const f=await fixture(t,source,bound),controller=new AbortController(),value={prices:[123]};
  const result=await f.run(profile,async(context,signal)=>{
   assert.equal(signal,controller.signal);assert.equal(f.events.at(-1),'close:1');assert.equal(context.targetDirectory,f.sessions.directory(source,profile));
   assert.ok(Object.isFrozen(context));assert.ok(Object.isFrozen(context.route.transport));assert.ok(Object.isFrozen(context.connection));
   await denied(f.sessions.locked(source,profile,async()=>{}),'PROFILE_BUSY');await denied(f.sessions.locked('hilton','transport',async()=>{}),'PROFILE_BUSY');
   f.events.push('price-open','price-close');return value;
  },{...f.options,signal:controller.signal});
  assert.equal(result.value,value);assert.deepEqual(f.events,['wait:1','proof:1',...(!bound&&source==='marriott'?['proof:1']:[]),'close:1','price-open','price-close','wait:2','proof:2','close:2']);
  assert.deepEqual({...result.provenance,provedBefore:undefined,provedAfter:undefined},{method:'same-source-identity-proof',source,profile,transport:{source:'hilton',profile:'transport'},bindingEstablishedAt:f.binding().establishedAt,provedBefore:undefined,provedAfter:undefined});
  assert.ok(result.provenance.bindingEstablishedAt<=Date.parse(result.provenance.provedBefore));assert.ok(Date.parse(result.provenance.provedBefore)<=Date.parse(result.provenance.provedAfter));
  assert.equal(JSON.stringify(result.provenance).includes(identity.identityDigest),false);await f.sessions.locked(source,profile,async()=>{});await f.sessions.locked('hilton','transport',async()=>{});
 });
 for(const bound of [false,true])test(`${source} signed-out ${bound?'bound':'bootstrap'} recovery releases both locks`,async t=>{
  const f=await fixture(t,source,bound);f.hooks.outcome='signed-out';let statuses=0,recoveries=0,work=0;
  const result=await f.run(profile,async()=>{work++;return 123;},{...f.options,credentials:async operation=>{
   assert.equal(operation,'status');statuses++;assert.equal(f.events.at(-1),'close:1');await f.sessions.locked(source,profile,async()=>{});await f.sessions.locked('hilton','transport',async()=>{});return 'enrolled';
  },recover:async()=>{recoveries++;await f.sessions.locked(source,profile,async()=>{});await f.sessions.locked('hilton','transport',async()=>{});if(!bound)f.establish();f.hooks.outcome='ready';}});
  assert.equal(result.value,123);assert.deepEqual([statuses,recoveries,work],[1,1,1]);assert.equal(f.hosts(),3);assert.equal(f.suppressed(),false);
 });
 for(const recovered of [false,true])for(const failure of ['signed-out','mismatch','malformed','cleanup','work-error'] as const)test(`${source} ${recovered?'recovered':'warm'} retrieval ${failure} neither retries nor suppresses`,async t=>{
  const f=await fixture(t,source);let statuses=0,recoveries=0,work=0;if(recovered)f.hooks.outcome='signed-out';const postHost=recovered?3:2;
  f.hooks.close=async id=>{if(id===postHost&&failure==='cleanup')throw new HotelHostError('cleanup-failed');};
  await denied(f.run(profile,async()=>{work++;if(failure==='work-error')throw new HotelError('SIGNED_OUT');if(failure!=='cleanup')f.hooks.outcome=failure;return {mustNotEscape:true};},
   {...f.options,credentials:async()=>{statuses++;return 'enrolled';},recover:async()=>{recoveries++;f.hooks.outcome='ready';}}),failure==='mismatch'?'IDENTITY_MISMATCH':failure==='malformed'?'UNEXPECTED_RESPONSE':failure==='cleanup'?'HOTEL_CLEANUP_FAILED':'SIGNED_OUT');
  assert.deepEqual([statuses,recoveries,work],[Number(recovered),Number(recovered),1]);assert.equal(f.suppressed(),false);assert.equal(f.hosts(),postHost-(failure==='work-error'?1:0));assert.equal(f.events.at(-1),`close:${f.hosts()}`);
 });
 for(const phase of ['work','post-close'] as const)for(const kind of ['route','connection','binding'] as const)test(`${source} ${kind} mutation at ${phase} discards retrieval`,async t=>{
  const f=await fixture(t,source);if(phase==='post-close')f.hooks.close=async id=>{if(id===2)f.mutate(kind);};
  await denied(f.run(profile,async()=>{if(phase==='work')f.mutate(kind);return 123;},f.options),'PROFILE_MISMATCH');assert.equal(f.hosts(),phase==='work'?1:2);assert.equal(f.suppressed(),false);
 });
 test(`${source} work cannot mutate the frozen account snapshot`,async t=>{
  const f=await fixture(t,source);const result=await f.run(profile,async context=>{
   assert.throws(()=>{context.connection.token='e'.repeat(64);},TypeError);assert.throws(()=>{context.route.transport.profile='changed';},TypeError);return 123;
  },f.options);assert.equal(result.value,123);assert.equal(f.hosts(),2);
 });
 for(const lock of ['target','transport'] as const)test(`${source} busy ${lock} refuses proof and work`,async t=>{
  const f=await fixture(t,source);await f.sessions.locked(lock==='target'?source:'hilton',lock==='target'?profile:'transport',async()=>{await denied(f.run(profile,forbidden,f.options),'PROFILE_BUSY');});assert.equal(f.hosts(),0);
 });
 for(const phase of ['before','work','post-close'] as const)test(`${source} cancellation ${phase} refuses value release`,async t=>{
  const f=await fixture(t,source),controller=new AbortController();let work=0;if(phase==='before')controller.abort();if(phase==='post-close')f.hooks.close=async id=>{if(id===2)controller.abort();};
  await denied(f.run(profile,async(_context,signal)=>{work++;assert.equal(signal,controller.signal);if(phase==='work')controller.abort();return 123;},{...f.options,signal:controller.signal}),'LOGIN_CANCELLED');assert.equal(work,phase==='before'?0:1);assert.equal(f.hosts(),phase==='before'?0:phase==='work'?1:2);assert.equal(f.suppressed(),false);
 });
}

for(const source of ['hyatt','marriott'] as const)for(const bound of [false,true])for(const post of ['ready','signed-out','mismatch'] as const)test(`${source} manual ${bound?'bound':'bootstrap'} retrieval ${post} never enrolls or recovers`,async t=>{
 const f=await fixture(t,source,bound);f.hooks.outcome='signed-out';let statuses=0,manuals=0,work=0;
 const manual=async()=>{
  manuals++;await denied(f.sessions.locked(source,profile,async()=>{}),'PROFILE_BUSY');await denied(f.sessions.locked('hilton','transport',async()=>{}),'PROFILE_BUSY');f.hooks.outcome='ready';
 };
 const hostFactory=async()=>{
  const host=await f.options.hostFactory(),check=host.checkHyatt!;
  host.checkHyatt=async(request,...args)=>{
   if(request.action==='manual-check'||request.action==='manual-attach'){
    assert.equal(request.action,bound?'manual-check':'manual-attach');assert.equal(Object.hasOwn(request,'credential'),false);await manual();
   }
   return check(request,...args);
  };
  host.recoverMarriott=async request=>{assert.equal(request.action,'manual');assert.equal(Object.hasOwn(request,'credential'),false);await manual();return {status:'password-effect-unknown'};};
  return host;
 };
 const result=f.run(profile,async()=>{
  work++;assert.equal(f.events.at(-1),'close:2');
  await denied(f.sessions.locked(source,profile,async()=>{}),'PROFILE_BUSY');await denied(f.sessions.locked('hilton','transport',async()=>{}),'PROFILE_BUSY');
  f.hooks.outcome=post;return {prices:[179]};
 },{...f.options,hostFactory,credentials:async operation=>{assert.equal(operation,'status');statuses++;return 'not-enrolled';}});
 if(post==='ready'){
  const verified=await result;assert.deepEqual(verified.value,{prices:[179]});
  assert.equal(verified.provenance.bindingEstablishedAt,f.binding().establishedAt);assert.ok(verified.provenance.bindingEstablishedAt<=Date.parse(verified.provenance.provedBefore));
 }else await denied(result,post==='signed-out'?'SIGNED_OUT':'IDENTITY_MISMATCH');
 assert.deepEqual([statuses,manuals,work],[1,1,1]);assert.equal(f.hosts(),3);assert.equal(f.events.at(-1),'close:3');assert.equal(f.suppressed(),false);
});
