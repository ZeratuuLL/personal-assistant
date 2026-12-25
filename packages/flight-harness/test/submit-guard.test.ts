// A sign-in form is submitted only when the browser itself cannot send the password in an address.
import test from 'node:test';
import assert from 'node:assert/strict';
import {CredentialEntries} from '../src/account/credential-entry.js';
import {preparedByPost,submitByPost,submitGuard} from '../src/account/submit-guard.js';

/** What the page answers: the form's method (undefined: no form), the button's formmethod, and one set of
 * framework marks per look, the last one repeated. */
const page=(method:string|null|undefined,formmethod:string|null,...looks:Record<string,string>[])=>answers(method,{formmethod},looks);
const answers=(method:string|null|undefined,attributes:{formmethod?:string|null;form?:string},looks:Record<string,string>[],probeMs=0)=>{
 let look=0;
 return {document:'d',grant:{call:async(command:string,p:{path:[{closest:string}];ownKeyPrefix?:string;node?:string})=>{
  if(command==='dom.read'){
   const closest=p.path[0].closest;
   if(closest==='form')return {rows:method===undefined?[]:[{node:'form',attributes:[{name:'method',value:method}]}]};
   const name=closest==='input'?'form':'formmethod';
   return {rows:[{node:closest,attributes:[{name,value:attributes[name]??null}]}]};
  }
  if(probeMs)await new Promise(resolve=>setTimeout(resolve,probeMs));
  assert.equal(p.node,'form');
  const seen=looks[Math.min(look,looks.length-1)]??{};
  if(p.ownKeyPrefix==='__zone_symbol__submitfalse')look++;
  return {result:seen[p.ownKeyPrefix!]??'absent'};
 }}} as unknown as Parameters<typeof submitGuard>[0];
};
const react={__reactProps$:'function'},angular={__zone_symbol__submitfalse:'object'};
const judge=async(seen:ReturnType<typeof page>,waitMs=100)=>(await submitGuard(seen,{password:'p',submit:'s'},Date.now()+waitMs,new AbortController().signal)).proof;

test('a form is safe by POST, by the button that overrides it, or by the handler seen on it',async()=>{
 assert.equal(await judge(page('POST',null)),'post');
 assert.equal(await judge(page(null,'post')),'post');
 assert.equal(await judge(page(undefined,null)),'no-form');
 assert.equal(await judge(page(null,null,react)),'react');
 assert.equal(await judge(page('get',null,angular)),'angular');
});
test('a field tied to a form elsewhere is not a field without a form',async()=>{
 assert.equal(await judge(answers(undefined,{form:'login'},[])),'none');
});
test('without the handler the form is refused, whatever else the page shows',async()=>{
 assert.equal(await judge(page(null,null)),'none');
 assert.equal(await judge(page('post','get')),'none');
 // React knows the form but has no submit handler on it; zone.js clears its list when the last one goes.
 assert.equal(await judge(page(null,null,{__reactProps$:'undefined',__zone_symbol__submitfalse:'null'})),'none');
});
test('a handler attached within the time allowed is found',async()=>{
 assert.equal(await judge(page(null,null,{},react),1000),'react');
 // Not one found after it, nor one whose answer came too late.
 assert.equal(await judge(page(null,null,{},react)),'none');
 assert.equal(await judge(answers(null,{},[react],50),10),'none');
});

/** One form and its button, by attribute; `set` is how the extension answers the attribute action. What
 * `credential.prepare` reports is the form as it stands, or `prepared` where the page changed it or tied
 * field and button elsewhere. */
type Prepared=Parameters<typeof preparedByPost>[1];
type Shape={form:Record<string,string>;button?:Record<string,string>;handler?:string;prepared?:Prepared};
const seen=(method:string,submitMethod?:'get'|'post'|'dialog'|null,sameForm=true)=>({facts:{form:{present:true,method},submitTarget:{sameForm}},...submitMethod===undefined?{}:{submitMethod}}) as unknown as Prepared;
const formPage=(shape:Shape,set:'known'|string='known')=>{
 const calls:string[]=[],form={...shape.form};
 const grant={id:'g',call:async(command:string,p:{root:string;path:[{closest:string}];attributes:[string];action:{name:string;value:string}})=>{
  if(command==='dom.act'){calls.push('set');if(set!=='known')throw Object.assign(new Error(set),{code:set});form[p.action.name]=p.action.value;return {performed:true};}
  if(command==='credential.prepare'){calls.push('prepare');return {targets:'t',factsDigest:'d',...shape.prepared??seen(form.method??'get',set==='known'?(shape.button?.formmethod??form.method??'get').toLowerCase() as 'get'|'post':undefined)};}
  if(command==='props.probe')return {result:shape.handler??'function'};
  const closest=p.path[0].closest,at=closest==='form'?form:closest==='input'?{}:shape.button??{};
  return {rows:[{node:closest,attributes:[{name:p.attributes[0],value:at[p.attributes[0]]??null}]}]};
 }};
 return {page:{document:'d',grant} as unknown as Parameters<CredentialEntries['enter']>[0],calls,form};
};
const method=async(shape:Shape,set?:string,known?:boolean)=>{const {page,calls}=formPage(shape,set);return [await submitByPost(page,{field:'p',submit:'s'},new Set(),known),calls.length];};

test('a form that is not POST is made one; a POST form is left untouched',async()=>{
 assert.deepEqual(await method({form:{}}),['set',1]);
 assert.deepEqual(await method({form:{method:'POST'}}),['post',0]);
 assert.deepEqual(await method({form:{method:'get'},button:{formmethod:'post'}}),['post',0]);
});
test('the prepared form decides: POST by the browser\'s rule, with field and button in one form',()=>{
 assert.equal(preparedByPost('post',seen('post','post')),true);
 // The button's own method outranks the form's, either way.
 assert.equal(preparedByPost('set',seen('post','get')),false);
 assert.equal(preparedByPost('post',seen('get','post')),true);
 assert.equal(preparedByPost('post',seen('post','post',false)),false);
 // `unsupported` is an older extension's answer; one that reports the method is judged by it.
 assert.equal(preparedByPost('unsupported',seen('get','get')),false);
 // An older extension: the form's method, unless it could not be set.
 assert.equal(preparedByPost('post',seen('post')),true);
 assert.equal(preparedByPost('post',seen('get')),false);
 assert.equal(preparedByPost('unsupported',seen('get')),true);
 assert.equal(preparedByPost('no-form',{facts:{form:{present:false}},submitMethod:null} as unknown as Prepared),true);
});
test('only an extension that does not know the action falls back; any other failure but a refusal ends the entry',async()=>{
 assert.deepEqual(await method({form:{}},'invalid-input'),['unsupported',1]);
 assert.deepEqual(await method({form:{}},'known',false),['unsupported',0]);
 for(const code of ['document-changed','timeout','internal-error'])await assert.rejects(method({form:{}},code),{code});
 await assert.rejects(method({form:{}},'invalid-input',true),{code:'invalid-input'});
});
test('the method is set before the preparation, and a form not provably POST is never entered',async()=>{
 const enter=async(shape:Shape,set?:string,steps:('identifier'|'password')[]=['password'])=>{
  const {page,calls}=formPage(shape,set),outcomes:string[]=[];
  const entries=new CredentialEntries({enter:async()=>{calls.push('enter');return {filled:true,submitted:'dispatched',stage:'done'};}},{source:'delta',profile:'p',operation:'o'});
  for(const step of steps)outcomes.push(await entries.enter(page,{targets:async()=>({targets:step==='identifier'?{username:'u',submit:'s'}:{password:'p',submit:'s'},mode:'native-set',submit:'click',world:'ISOLATED'})},step,new AbortController().signal,Date.now()+100));
  return [outcomes.join(),calls.join()];
 };
 assert.deepEqual(await enter({form:{}}),['dispatched','set,prepare,enter']);
 assert.deepEqual(await enter({form:{}},'invalid-input'),['dispatched','set,prepare,enter']);
 assert.deepEqual(await enter({form:{},button:{formmethod:'get'}}),['unusable','set,prepare']);
 assert.deepEqual(await enter({form:{},prepared:seen('get')},'unauthorized-action'),['unusable','set,prepare']);
 // A form read as POST, but field and button tied to a GET form elsewhere, or switched back before the preparation.
 assert.deepEqual(await enter({form:{method:'post'},prepared:seen('get','get')}),['unusable','prepare']);
 assert.deepEqual(await enter({form:{method:'post'},prepared:seen('get')}),['unusable','prepare']);
 assert.deepEqual(await enter({form:{},handler:'undefined'}),['unusable','']);
 // The form made POST for the identifier still needs the page's own handler before the password.
 assert.deepEqual(await enter({form:{},handler:'undefined'},'known',['identifier','password']),['dispatched,unusable','set,prepare,enter']);
});
