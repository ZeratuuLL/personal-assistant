import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottAccountPublicEntry,performMarriottAccountIdentity} from './marriott-account-identity-flow.js';
import {marriottAccountIdentityUrl,validMarriottAccountIdentityRequest,validMarriottAccountIdentityResult,type MarriottAccountIdentityRequest} from './marriott-account-identity-protocol.js';
import {marriottAccountIdentityPage} from './marriott-account-identity-page.js';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';

const salt='a'.repeat(64),digest='c'.repeat(64),request:MarriottAccountIdentityRequest={source:'marriott',profile:'probe_test',salt,nonce:'b'.repeat(32)};
function fixture(){
 const calls:string[]=[],owned=new Map<number,HotelTab>(),user={id:91,url:'https://example.invalid/private'};let doc='original',reads=0,state='ready',candidate:string|null=digest;
 const hooks={permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);},identity:async():Promise<any[]>=>{reads++;return [{documentId:doc,result:{state,candidate}}];}};
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.marriott.com/*']});calls.push('permission');return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No focus');}},
  tabs:{onCreated:{addListener:()=>calls.push('listen'),removeListener:()=>calls.push('unlisten')},create:async options=>{assert.deepEqual(options,{windowId:3,url:'about:blank',active:false});const value={id:37,url:'about:blank'};owned.set(37,value);calls.push('create');return value;},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(options,{url:marriottAccountIdentityUrl});const value={id:37,url:marriottAccountIdentityUrl,status:'complete'};owned.set(37,value);calls.push('navigate');return value;},get:async id=>{assert.equal(id,37);calls.push('get');const value=owned.get(id);if(!value)throw Error(`No tab with id: ${id}.`);return {...value};},query:async()=>[user,...owned.values()],remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);if(options.func===hotelEntryDocument){assert.deepEqual(options.args,['marriott']);calls.push('pin');return [{documentId:doc,result:'ready'}] as any;}assert.equal(options.func,marriottAccountIdentityPage);assert.deepEqual(options.args,[marriottAccountIdentityUrl,salt]);assert.deepEqual(options.target.documentIds,['original']);calls.push('identity');return hooks.identity() as any;}},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,setState:(value:string)=>{state=value;candidate=value==='ready'?digest:null;},setCandidate:(value:string|null)=>{candidate=value;},run:(signal=new AbortController().signal)=>performMarriottAccountIdentity(request,api,signal)};
}
async function flush(){for(let i=0;i<200;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>){let done=false;const pending=f.run().finally(()=>{done=true;});for(let i=0;i<285&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow must be bounded');const result=await pending;assert.ok(validMarriottAccountIdentityResult(result,request),JSON.stringify(result));return result;}

test('two matching digest-only reads on the pinned Marriott document yield one proof and confirmed cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-23T00:00:00Z')});const f=fixture(),result=await drive(t,f);
 assert.equal(result.outcome,'stable-unique');assert.deepEqual(result.proofs,[{salt,identityDigest:digest}]);assert.equal(f.calls.filter(call=>call==='identity').length,2);assert.ok(f.calls.includes('remove-37'));
});

test('signed-out and access-denied reads are finite and never return proof',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-23T00:00:00Z')});
 for(const state of ['signed-out','access-denied'] as const){const f=fixture();f.setState(state);const result=await drive(t,f);assert.equal(result.outcome,state);assert.deepEqual(result.proofs,[]);}
});

test('digest drift and cleanup failure discard already observed identity',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-23T00:00:00Z')});
 const drift=fixture(),original=drift.hooks.identity;let first=true;drift.hooks.identity=async()=>{const rows=await original();if(!first)rows[0].result={state:'ready',candidate:'d'.repeat(64)};first=false;return rows;};
 const changed=await drive(t,drift);assert.equal(changed.outcome,'context-changed');assert.deepEqual(changed.proofs,[]);
 const cleanup=fixture();cleanup.hooks.remove=async()=>{throw Error('PRIVATE');};const failed=await drive(t,cleanup);assert.equal(failed.outcome,'cleanup-failed');assert.deepEqual(failed.proofs,[]);assert.doesNotMatch(JSON.stringify(failed),/PRIVATE/);
});

test('invalid requests and corrupted results are rejected exactly',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-23T00:00:00Z')});const f=fixture(),good=await drive(t,f);
 for(const invalid of [{...request,salt:'bad'},{...request,profile:'../private'},{...request,nonce:'bad'},{...request,extra:'x'}])assert.equal(validMarriottAccountIdentityRequest(invalid),false);
 for(const patch of [{proofs:[]},{stage:'settle'},{settleObservation:'pending'},{outcome:'unavailable'},{cleanupComplete:false},{profile:'other'},{proofs:[{salt:'bad',identityDigest:digest}]}])assert.equal(validMarriottAccountIdentityResult({...good,...patch},request),false);
});

test('only query-free public Marriott home redirects are eligible account documents',()=>{
 for(const href of ['https://www.marriott.com/','https://www.marriott.com/default.mi','https://www.marriott.com/en-us/default.mi','https://www.marriott.com/en_US/default.mi'])assert.equal(marriottAccountPublicEntry(href),true);
 for(const href of ['https://www.marriott.com/sign-in.mi','https://www.marriott.com/en-us/default.mi?account=private','https://www.marriott.com/en-us/default.mi#private','https://user@www.marriott.com/','https://example.com/en-us/default.mi'])assert.equal(marriottAccountPublicEntry(href),false);
});
