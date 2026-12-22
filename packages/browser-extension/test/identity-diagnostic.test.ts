import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {airlineIdentity} from '../src/account-page.js';
function fixture() {
 let response=()=>Promise.resolve(new Response('{}',{status:401}));
 class Xhr extends EventTarget {responseType='';responseText='';response:unknown=null;status=200;open(){}send(){}}
 const window={fetch:((..._args:unknown[])=>response()) as typeof fetch};
 const context={window,location:{origin:'https://www.united.com',href:'https://www.united.com/'},XMLHttpRequest:Xhr,Response,Request,URL,AbortSignal,TextDecoder,Uint8Array,Date,SyntaxError,__name:(v:unknown)=>v};
 const run=vm.runInNewContext('('+airlineIdentity.toString()+')',context) as typeof airlineIdentity;
 const passive=async()=>{await window.fetch('https://www.united.com/xapi/myunited/User/profile',{method:'GET'});await new Promise(r=>setTimeout(r,20));};
 return {run,passive,set:(fn:typeof response)=>{response=fn;},context};
}
const json=(v:unknown)=>Promise.resolve(new Response(JSON.stringify(v)));
test('United raw body requires the public data envelope and exactly one valid traveler',async()=>{
 const identity='SYNTHETIC_EXPECTED';
 for(const value of [{profile:{Travelers:[{MileagePlusId:identity}]}},{},{data:[]},{data:{profile:[]}},{data:{profile:{Travelers:[]}}},{data:{profile:{Travelers:[{},{}]}}},...[null,''].map(MileagePlusId=>({data:{profile:{Travelers:[{MileagePlusId}]}}}))]){
  const f=fixture();await f.run('united','install');f.set(()=>json(value));await f.passive();assert.equal((await f.run('united','observe')).state,'unavailable');
 }
 for(const endpoint of ['profile','signin']){
  const f=fixture();await f.run('united','install');f.set(()=>json({data:{profile:{Travelers:[{MileagePlusId:identity}]}}}));
  await f.context.window.fetch(endpoint==='profile'?'https://www.united.com/xapi/myunited/User/profile':'https://www.united.com/xapi/auth/signin',{method:endpoint==='profile'?'GET':'POST'});await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(JSON.parse(JSON.stringify(await f.run('united','observe'))),{state:'authenticated',identity});
 }
});
