// A sign-in form is submitted only when the browser itself cannot send the password in an address.
import test from 'node:test';
import assert from 'node:assert/strict';
import {submitGuard} from '../src/account/submit-guard.js';

/** What the page answers: the form's method (undefined: no form), the button's formmethod, and one set of
 * framework marks per look, the last one repeated. */
const page=(method:string|null|undefined,formmethod:string|null,...looks:Record<string,string>[])=>{
 let look=0;
 return {document:'d',grant:{call:async(command:string,p:{path:[{closest:string}];ownKeyPrefix?:string;node?:string})=>{
  if(command==='dom.read'){
   const form=p.path[0].closest==='form';
   return {rows:form&&method===undefined?[]:[{node:form?'form':'button',attributes:[{name:form?'method':'formmethod',value:form?method:formmethod}]}]};
  }
  assert.equal(p.node,'form');
  const seen=looks[Math.min(look,looks.length-1)]??{};
  if(p.ownKeyPrefix==='__zone_symbol__submitfalse')look++;
  return {result:seen[p.ownKeyPrefix!]??'absent'};
 }}} as unknown as Parameters<typeof submitGuard>[0];
};
const react={__reactProps$:'function'},angular={__zone_symbol__submitfalse:'object'};
const judge=async(seen:ReturnType<typeof page>,waitMs=0)=>(await submitGuard(seen,{password:'p',submit:'s'},Date.now()+waitMs,new AbortController().signal)).proof;

test('a form is safe by POST, by the button that overrides it, or by the handler seen on it',async()=>{
 assert.equal(await judge(page('POST',null)),'post');
 assert.equal(await judge(page(null,'post')),'post');
 assert.equal(await judge(page(undefined,null)),'no-form');
 assert.equal(await judge(page(null,null,react)),'react');
 assert.equal(await judge(page('get',null,angular)),'angular');
});
test('without the handler the form is refused, whatever else the page shows',async()=>{
 assert.equal(await judge(page(null,null)),'none');
 assert.equal(await judge(page('post','get')),'none');
 // React knows the form but has no submit handler on it; zone.js clears its list when the last one goes.
 assert.equal(await judge(page(null,null,{__reactProps$:'undefined',__zone_symbol__submitfalse:'null'})),'none');
});
test('a handler attached within the time allowed is found',async()=>{
 assert.equal(await judge(page(null,null,{},react),1000),'react');
 assert.equal(await judge(page(null,null,{},react)),'none');
});
