import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {airlineIdentity} from '../src/account-page.js';
import {validAccountDiagnostic,validIdentityDiagnostic} from '../src/account-protocol.js';
function fixture(source:'delta'|'united'='united') {
 let response=()=>Promise.resolve(new Response('{}',{status:401})),calls=0;
 class Xhr extends EventTarget {responseType='';responseText='';response:unknown=null;status=200;open(){}send(){}}
 const window={fetch:((..._args:unknown[])=>{calls++;return response();}) as typeof fetch};
 const context={window,location:{origin:source==='united'?'https://www.united.com':'https://www.delta.com',href:source==='united'?'https://www.united.com/':'https://www.delta.com/'},XMLHttpRequest:Xhr,Response,Request,URL,AbortSignal,TextDecoder,Uint8Array,Date,SyntaxError,__name:(v:unknown)=>v};
 const run=vm.runInNewContext('('+airlineIdentity.toString()+')',context) as typeof airlineIdentity;
 const read=async()=>JSON.parse(JSON.stringify(await run(source,'diagnose')));
 const endpoint=context.location.origin+(source==='united'?'/xapi/myunited/User/profile':'/login/login/getDashBrdData');
 const passive=async()=>{await window.fetch(endpoint,{method:source==='united'?'GET':'POST'});await new Promise(r=>setTimeout(r,20));};
 return {run,read,passive,source,calls:()=>calls,set:(fn:typeof response)=>{response=fn;},context,Xhr};
}
const json=(v:unknown)=>Promise.resolve(new Response(JSON.stringify(v)));
test('diagnostics distinguish passive missing/multiple identities and cold HTTP failure without consuming proof',async()=>{
 const f=fixture();await f.run('united','install');
 const empty=await f.read();assert.equal(empty.passive.transport,'unobserved');assert.equal(f.calls(),0);
 await f.run('united','read');let result=await f.read();assert.equal(result.direct.transport,'http-error');assert.equal(result.direct.endpoint,'profile');assert.equal(result.passive.transport,'unobserved');
 for(const [travelers,bucket]of [[[], 'zero'],[[{},{}],'multiple'],[[{}],'one']] as const){
  f.set(()=>json({data:{profile:{Travelers:travelers}}}));await f.passive();result=await f.read();
  assert.equal(result.passive.transport,'ok');assert.equal(result.passive.endpoint,'profile');assert.equal(result.passive.travelers,bucket);assert.equal(result.passive.identityState,'unavailable');
 }
 f.set(()=>json({data:{profile:{Travelers:[{MileagePlusId:'PRIVATE_SENTINEL'}]}}}));await f.passive();const before=f.calls();
 result=await f.read();assert.equal(result.passive.identityState,'authenticated');assert.equal(validIdentityDiagnostic(result),true);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|MileagePlus/);
 assert.equal((await f.run('united','observe')).state,'authenticated');assert.equal((await f.run('united','observe')).state,'unavailable');
 assert.deepEqual(await f.read(),result);assert.equal(f.calls(),before,'diagnostic reads never request or consume identity');
});
test('XHR responses expose only finite diagnostic buckets; exact schemas reject private extras',async()=>{
 const f=fixture();await f.run('united','install');const x=new f.Xhr();
 (x.open as Function).call(x,'GET','https://www.united.com/xapi/myunited/User/profile');x.send();x.responseType='json';x.response={data:{profile:{Travelers:[{MileagePlusId:'PRIVATE_SENTINEL'},{}]}}};x.dispatchEvent(new Event('load'));
 const identity=await f.read();assert.equal(identity.passive.travelers,'multiple');assert.equal(identity.passive.endpoint,'profile');assert.equal(identity.passive.identityState,'unavailable');
 const result={lastPageState:'unknown',readyOutcome:'ready',failureCause:'contract-unobserved',formShape:null,observation:{sessionRequest:null,sessionRequestFailure:'none',menu:null,origin:'allowed',identity}};
 assert.equal(validAccountDiagnostic(result),true);
 for(const bad of [{...result,observation:{...result.observation,origin:['allowed']}},{...result,identity:'PRIVATE'}, {...result,observation:{...result.observation,url:'PRIVATE'}},{...result,observation:{...result.observation,identity:{...identity,direct:{...identity.direct,raw:'PRIVATE'}}}}])assert.equal(validAccountDiagnostic(bad),false);
});

test('United raw body requires the public data envelope and exactly one valid traveler',async()=>{
 const identity='SYNTHETIC_EXPECTED';
 for(const value of [{profile:{Travelers:[{MileagePlusId:identity}]}},{},{data:[]},{data:{profile:[]}},{data:{profile:{Travelers:[]}}},{data:{profile:{Travelers:[{},{}]}}},{data:{profile:{Travelers:[[]]}}},...[null,17,'',' bad ','bad\nvalue'].map(MileagePlusId=>({data:{profile:{Travelers:[{MileagePlusId}]}}}))]){
  const f=fixture();await f.run('united','install');f.set(()=>json(value));await f.passive();assert.equal((await f.run('united','observe')).state,'unavailable');
 }
 for(const endpoint of ['profile','signin']){
  const f=fixture();await f.run('united','install');f.set(()=>json({data:{profile:{Travelers:[{MileagePlusId:identity}]}}}));
  await f.context.window.fetch(endpoint==='profile'?'https://www.united.com/xapi/myunited/User/profile':'https://www.united.com/xapi/auth/signin',{method:endpoint==='profile'?'GET':'POST'});await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(JSON.parse(JSON.stringify(await f.run('united','observe'))),{state:'authenticated',identity});
 }
});
