import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { HotelHost } from '../../browser-extension/src/hotel/host.js';
import { emptyMarriottAccountProof,type MarriottAccountProofRequest,type MarriottAccountProofResult } from '../../browser-extension/src/hotel/providers/marriott/account-protocol.js';
import { marriottState } from '../src/providers/marriott/state.js';
import { HotelError } from '../src/errors.js';
import { connectMarriottAccount,reauthorizeMarriottRecovery } from '../src/providers/marriott/account.js';
import { marriottPublicRouteName } from '../src/providers/marriott/state.js';
import { establishMarriottAccountBinding,hasMarriottRecoverySuppression,marriottAccountBindingName,readMarriottAccountBinding,suppressMarriottRecovery } from '../src/providers/marriott/state.js';
import { marriottFixture } from './fixtures/marriott-public.js';

const digest='c'.repeat(64),denied=(value:Promise<unknown>,code:HotelError['code'])=>assert.rejects(value,error=>error instanceof HotelError&&error.code===code);
function double(options:{result?:(request:MarriottAccountProofRequest,index:number)=>MarriottAccountProofResult;close?:()=>void}={}){
 const requests:MarriottAccountProofRequest[]=[],events:string[]=[];const unavailable=async()=>{assert.fail('Marriott binding must not use unrelated hotel operations');};
 const host:HotelHost={marriottPublicPrices:unavailable,run:unavailable,search:unavailable,recover:unavailable,
  wait:async()=>{events.push('wait');},marriottAccountProof:async request=>{events.push('proof');requests.push(structuredClone(request));return options.result?.(request,requests.length)??{kind:'marriott-account-proof-v1',source:'marriott',profile:request.profile,outcome:'authenticated',stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:digest},cleanupComplete:true,branch:null,unavailable:null};},
  close:async()=>{events.push('close');options.close?.();}};
 return {host,hostFactory:async()=>host,requests,events};
}
function bindingFile(sessions:ReturnType<typeof marriottFixture>['sessions']){return path.join(sessions.directory('marriott','personal'),marriottAccountBindingName);}

test('attach reads two stable salted proofs and writes one private route-bound binding',async t=>{
 const f=marriottFixture(t);await f.route();const d=double();await connectMarriottAccount('personal','attach',{sessions:f.sessions,hostFactory:d.hostFactory});
 assert.deepEqual(d.events,['wait','proof','proof','close']);assert.equal(d.requests.length,2);assert.equal(d.requests[0]!.salt,d.requests[1]!.salt);assert.match(d.requests[0]!.salt,/^[a-f0-9]{64}$/);assert.deepEqual(d.requests[0],{source:'marriott',profile:'personal',action:'read-marriott-account-proof-v1',salt:d.requests[0]!.salt});
 const file=bindingFile(f.sessions),saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(saved.identityDigest,digest);assert.equal(saved.transport.profile,'transport');assert.equal(saved.transport.extensionId,f.connection.extensionId);assert.doesNotMatch(JSON.stringify(saved),/member|accountNumber|username/i);
});

test('check reuses the saved salt once, compares the digest and never rewrites the binding',async t=>{
 const f=marriottFixture(t);await f.route();const proof={salt:'b'.repeat(64),identityDigest:digest};establishMarriottAccountBinding('personal',proof,f.sessions);const before=fs.readFileSync(bindingFile(f.sessions),'utf8'),d=double();
 await connectMarriottAccount('personal','check',{sessions:f.sessions,hostFactory:d.hostFactory});assert.deepEqual(d.events,['wait','proof','close']);assert.equal(d.requests[0]!.salt,proof.salt);assert.equal(fs.readFileSync(bindingFile(f.sessions),'utf8'),before);
 const wrong=double({result:request=>({...emptyMarriottAccountProof(request,'signed-out'),outcome:'authenticated',stage:'complete',settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:'d'.repeat(64)}})});
 await denied(connectMarriottAccount('personal','check',{sessions:f.sessions,hostFactory:wrong.hostFactory}),'IDENTITY_MISMATCH');assert.equal(fs.readFileSync(bindingFile(f.sessions),'utf8'),before);
});

test('attach refuses unstable proof, existing binding and all proof failures without changing account state',async t=>{
 const expectedCodes={unstable:'IDENTITY_MISMATCH',existing:'PROFILE_ALREADY_EXISTS','signed-out':'SIGNED_OUT',cleanup:'HOTEL_CLEANUP_FAILED'} satisfies Record<'unstable'|'existing'|'signed-out'|'cleanup',HotelError['code']>;
 for(const scenario of ['unstable','existing','signed-out','cleanup'] as const)await t.test(scenario,async child=>{
  const f=marriottFixture(child);await f.route();if(scenario==='existing')establishMarriottAccountBinding('personal',{salt:'b'.repeat(64),identityDigest:digest},f.sessions);
  const d=double({result:(request,index)=>scenario==='unstable'&&index===2?{kind:'marriott-account-proof-v1',source:'marriott',profile:'personal',outcome:'authenticated',stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:'d'.repeat(64)},cleanupComplete:true,branch:null,unavailable:null}:scenario==='signed-out'?emptyMarriottAccountProof(request,'signed-out'):scenario==='cleanup'?emptyMarriottAccountProof(request,'cleanup-failed',false):{kind:'marriott-account-proof-v1',source:'marriott',profile:'personal',outcome:'authenticated',stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:digest},cleanupComplete:true,branch:null,unavailable:null}});
  await denied(connectMarriottAccount('personal','attach',{sessions:f.sessions,hostFactory:d.hostFactory}),expectedCodes[scenario]);
  assert.equal(fs.existsSync(bindingFile(f.sessions)),scenario==='existing');if(scenario==='existing')assert.deepEqual(d.events,[]);
 });
});

test('route, connection and binding are revalidated only after host close before attach or check succeeds',async t=>{
 for(const scenario of ['attach-route','attach-connection','attach-binding','check-binding'] as const)await t.test(scenario,async child=>{
  const f=marriottFixture(child);await f.route();const proof={salt:'b'.repeat(64),identityDigest:digest};if(scenario==='check-binding')establishMarriottAccountBinding('personal',proof,f.sessions);
  const d=double({close:()=>{
   if(scenario==='attach-route'){const file=path.join(f.sessions.directory('marriott','personal'),marriottPublicRouteName),route=JSON.parse(fs.readFileSync(file,'utf8'));route.transport.profile='changed';fs.writeFileSync(file,JSON.stringify(route),{mode:0o600});}
   if(scenario==='attach-connection'){const file=path.join(f.bridge,'connection.json'),connection=JSON.parse(fs.readFileSync(file,'utf8'));connection.token='d'.repeat(64);fs.writeFileSync(file,JSON.stringify(connection),{mode:0o600});}
   if(scenario==='attach-binding')fs.writeFileSync(bindingFile(f.sessions),JSON.stringify({version:1,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'transport',extensionId:f.connection.extensionId},salt:proof.salt,identityDigest:proof.identityDigest,establishedAt:1}),{mode:0o600});
   if(scenario==='check-binding'){const saved=JSON.parse(fs.readFileSync(bindingFile(f.sessions),'utf8'));saved.identityDigest='d'.repeat(64);fs.writeFileSync(bindingFile(f.sessions),JSON.stringify(saved),{mode:0o600});}
  }});
  await denied(connectMarriottAccount('personal',scenario==='check-binding'?'check':'attach',{sessions:f.sessions,hostFactory:d.hostFactory}),'PROFILE_MISMATCH');assert.equal(d.events.at(-1),'close');
  if(scenario!=='attach-binding'&&scenario!=='check-binding')assert.equal(fs.existsSync(bindingFile(f.sessions)),false);
 });
});

test('missing binding check attaches a verified session and missing proof transport fails closed',async t=>{
 const f=marriottFixture(t);await f.route();const d=double();await connectMarriottAccount('personal','check',{sessions:f.sessions,hostFactory:d.hostFactory});assert.deepEqual(d.events,['wait','proof','proof','close']);fs.unlinkSync(bindingFile(f.sessions));
 const unsupported=double(),factory=async()=>{delete unsupported.host.marriottAccountProof;return unsupported.host;};
 await denied(connectMarriottAccount('personal','attach',{sessions:f.sessions,hostFactory:factory}),'HOTEL_BROWSER_UPDATE_REQUIRED');assert.deepEqual(unsupported.events,['wait','close']);
});

test('setup proves the ordinary session before consulting Keychain and skips credentials when already authenticated',async t=>{
 const f=marriottFixture(t);await f.route();const d=double(),order:string[]=[];const original=d.host.marriottAccountProof!;d.host.marriottAccountProof=async(...args)=>{order.push('proof');return original(...args);};d.host.close=async()=>{order.push('close');};
 await connectMarriottAccount('personal','setup',{sessions:f.sessions,hostFactory:d.hostFactory,credentials:async()=>{order.push('status');return 'enrolled';},recover:async()=>{order.push('recover');}});
 assert.deepEqual(order,['proof','proof','close']);assert.ok(readMarriottAccountBinding('personal',f.sessions).binding);
});

test('setup reaches credential status and recovery only after a positive signed-out proof',async t=>{
 const f=marriottFixture(t);await f.route();const order:string[]=[],signedOut=double({result:request=>{order.push('signed-out-proof');return emptyMarriottAccountProof(request,'signed-out');}}),verified=double({result:request=>{order.push('bound-proof');return {kind:'marriott-account-proof-v1',source:'marriott',profile:request.profile,outcome:'authenticated',stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:digest},cleanupComplete:true,branch:null,unavailable:null};}}),hosts=[signedOut.host,verified.host];
 await connectMarriottAccount('personal','setup',{sessions:f.sessions,hostFactory:async()=>hosts.shift()!,credentials:async()=>{order.push('status');return 'enrolled';},recover:async()=>{order.push('recover');establishMarriottAccountBinding('personal',{salt:'e'.repeat(64),identityDigest:digest},f.sessions);}});
 assert.deepEqual(order,['signed-out-proof','status','recover','bound-proof']);assert.equal(hosts.length,0);
});

// v8: an unavailable detail names the SESSION_UNKNOWN step; without one the stage is kept.
test('an unavailable proof detail is the SESSION_UNKNOWN step',async t=>{
 const shape={session1:{cacheConsumer:'string',dataConsumer:'absent',cacheMemState:'authenticated',dataMemState:'absent'},identityStatus:'success',session2:'unobserved'} as const;
 const detailed=(request:MarriottAccountProofRequest):MarriottAccountProofResult=>({...emptyMarriottAccountProof(request,'unavailable'),unavailable:{proofRead:'first-read',read:'identity',failure:'member-number',shape}});
 const f=marriottFixture(t);await f.route();
 await assert.rejects(connectMarriottAccount('personal','attach',{sessions:f.sessions,hostFactory:double({result:detailed}).hostFactory}),
  error=>error instanceof HotelError&&error.code==='SESSION_UNKNOWN'&&error.step==='marriott-account-unavailable-first-read-identity-member-number-s1-cc-string-dc-absent-cm-authenticated-dm-absent-st-success-s2-unobserved');
 const plain=marriottFixture(t);await plain.route();
 await assert.rejects(connectMarriottAccount('personal','attach',{sessions:plain.sessions,hostFactory:double({result:request=>emptyMarriottAccountProof(request,'unavailable')}).hostFactory}),
  error=>error instanceof HotelError&&error.code==='SESSION_UNKNOWN'&&error.step==='marriott-account-complete');
});

// Diagnostic only: the signed-out branch names the step, and a suppression error
// raised after that signed-out keeps the same step. No credential path is reached.
test('the signed-out branch is the SIGNED_OUT step and survives into the suppression error',async t=>{
 const branched=(request:MarriottAccountProofRequest):MarriottAccountProofResult=>({...emptyMarriottAccountProof(request,'signed-out'),branch:'first-read:session-1-401'});
 const attach=marriottFixture(t);await attach.route();
 await assert.rejects(connectMarriottAccount('personal','attach',{sessions:attach.sessions,hostFactory:double({result:branched}).hostFactory}),
  error=>error instanceof HotelError&&error.code==='SIGNED_OUT'&&error.step==='marriott-account-first-read-session-1-401');
 // Without a branch the existing stage step is kept.
 const plain=marriottFixture(t);await plain.route();
 await assert.rejects(connectMarriottAccount('personal','attach',{sessions:plain.sessions,hostFactory:double({result:request=>emptyMarriottAccountProof(request,'signed-out')}).hostFactory}),
  error=>error instanceof HotelError&&error.code==='SIGNED_OUT'&&error.step==='marriott-account-complete');
 // An armed marker after the fresh signed-out: suppressed, with the same step, before any credential use.
 const f=marriottFixture(t);await f.route();const directory=f.sessions.ensure('marriott','personal'),state=marriottState.read(directory,'personal');
 marriottState.suppress(directory,state,'f'.repeat(64));const order:string[]=[];
 await assert.rejects(connectMarriottAccount('personal','setup',{sessions:f.sessions,hostFactory:double({result:branched}).hostFactory,credentials:async()=>{order.push('status');return 'enrolled';},recover:async()=>{order.push('recover');}}),
  error=>error instanceof HotelError&&error.code==='CREDENTIAL_RECOVERY_SUPPRESSED'&&error.step==='marriott-account-first-read-session-1-401');
 assert.deepEqual(order,[],'no credential status or recovery');assert.equal(marriottState.suppressed(directory,marriottState.read(directory,'personal')),true);
});

test('verified attach promotes an unbound unknown-effect marker by clearing it only after binding and cleanup',async t=>{
 const f=marriottFixture(t);await f.route();const directory=f.sessions.ensure('marriott','personal'),state=marriottState.read(directory,'personal');
 marriottState.suppress(directory,state,'f'.repeat(64));assert.equal(marriottState.suppressed(directory,state),true);
 const d=double();await connectMarriottAccount('personal','attach',{sessions:f.sessions,hostFactory:d.hostFactory});
 const current=marriottState.read(directory,'personal');assert.ok(current.binding);assert.equal(marriottState.suppressed(directory,current),false);assert.equal(d.events.at(-1),'close');
});

test('verified check clears both Marriott suppression records while identity mismatch clears neither',async t=>{
 for(const mismatch of [false,true])await t.test(mismatch?'mismatch':'verified',async child=>{
  const f=marriottFixture(child);await f.route();const directory=f.sessions.ensure('marriott','personal');
  const binding=establishMarriottAccountBinding('personal',{salt:'b'.repeat(64),identityDigest:digest},f.sessions),state=marriottState.read(directory,'personal');
  marriottState.suppress(directory,state,binding.salt);suppressMarriottRecovery('personal',binding,f.sessions);
  assert.equal(marriottState.suppressed(directory,state),true);assert.equal(marriottState.accountSuppressed(directory,state),true);
  const d=double({result:request=>({kind:'marriott-account-proof-v1',source:'marriott',profile:request.profile,outcome:'authenticated',stage:'complete',elapsedMs:1,settleObservation:'exact-ready',proof:{salt:request.salt,identityDigest:mismatch?'d'.repeat(64):digest},cleanupComplete:true,branch:null,unavailable:null})});
  if(mismatch)await denied(connectMarriottAccount('personal','check',{sessions:f.sessions,hostFactory:d.hostFactory}),'IDENTITY_MISMATCH');
  else await connectMarriottAccount('personal','check',{sessions:f.sessions,hostFactory:d.hostFactory});
  const current=marriottState.read(directory,'personal');
  assert.equal(marriottState.suppressed(directory,current),mismatch);assert.equal(hasMarriottRecoverySuppression('personal',f.sessions),mismatch);
 });
});

test('explicit reauthorization clears bootstrap and bound suppression records under the route locks',async t=>{
 for(const bound of [false,true])await t.test(bound?'bound':'bootstrap',async child=>{
  const f=marriottFixture(child);await f.route();const directory=f.sessions.ensure('marriott','personal');
  if(bound){
   const binding=establishMarriottAccountBinding('personal',{salt:'b'.repeat(64),identityDigest:digest},f.sessions),state=marriottState.read(directory,'personal');
   marriottState.suppress(directory,state,binding.salt);suppressMarriottRecovery('personal',binding,f.sessions);
  }else{
   const state=marriottState.read(directory,'personal');marriottState.suppress(directory,state,'f'.repeat(64));
  }
  assert.equal(await reauthorizeMarriottRecovery('personal',f.sessions),true);
  const current=marriottState.read(directory,'personal');assert.equal(marriottState.suppressed(directory,current),false);assert.equal(hasMarriottRecoverySuppression('personal',f.sessions),false);
  assert.equal(await reauthorizeMarriottRecovery('personal',f.sessions),false);
 });
});


test('malformed Marriott bootstrap suppression preserves the recovery error boundary and marker', async t => {
 const f = marriottFixture(t);
 await f.route();
 establishMarriottAccountBinding('personal', {salt:'b'.repeat(64), identityDigest:digest}, f.sessions);
 const file = path.join(f.sessions.directory('marriott', 'personal'), '.marriott-bootstrap-suppression.json');
 fs.writeFileSync(file, '{}\n', {mode:0o600});
 await denied(connectMarriottAccount('personal', 'check', {sessions:f.sessions, hostFactory:double().hostFactory}), 'BROWSER_ERROR');
 assert.equal(fs.readFileSync(file, 'utf8'), '{}\n');
});
