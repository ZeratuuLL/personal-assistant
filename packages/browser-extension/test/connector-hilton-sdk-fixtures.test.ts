import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {originalProviderCases,type FixtureDriver} from './fixtures/hotel-provider-replay.js';
import {bundledPrimitiveRecords} from './fixtures/hotel-primitives.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';
import {sdkOperations} from '../src/hotel/connector/security-registry.js';
import {bounds} from '../src/hotel/connector/contract.js';
const salt='a'.repeat(64), url='https://www.hilton.com/en/hilton-honors/login/';
// The source fixture creates HOST-native promises before inspect(). Start the
// fixed serialized kernel synchronously, before those microtasks mutate its
// original globals. This tests capture + projection; executor gates cover routing.
const captureSource=bundledPrimitiveRecords.find(r=>r.kind==='capture')!.text;
const capture=new Function('return ('+captureSource+')')() as (request:any)=>Promise<any>;
const documentSource=bundledPrimitiveRecords.find(r=>r.kind==='document')!.text;
const seen=new WeakSet(),hash=(x:string)=>createHash('sha256').update(salt+'\0'+x).digest('hex');let sdk=0,shapeCalls=0;
// 2.10.1b (plan change 9): the connector's Hilton login facts are usable at readyState
// `interactive`; the legacy oracle still gates on `complete`. An interactive replay must equal
// the same document probed at `complete`, and only that legacy gate assertion is replaced.
const usableAtInteractive=new WeakMap<object,object>();
const answer=(state:string,stage?:string,identity?:string)=>{const r={state,...(stage?{stage}:{}),...(identity?{identity}:{})};seen.add(r);return r};
const driver:FixtureDriver={names:['hiltonPage','hiltonLoginShape'],assertions:original=>new Proxy(original,{get(target,key){if(key==='deepEqual')return(actual:any,expected:any,...rest:any[])=>{if(usableAtInteractive.has(actual)){target.deepEqual(expected,{shape:'none',submit:'none',settled:false},'2.10.1b: only the legacy readyState gate diverges');expected=usableAtInteractive.get(actual)}return target.deepEqual(actual,seen.has(actual)&&expected?.identity?{...expected,identity:hash(expected.identity)}:expected,...rest)};return Reflect.get(target,key)}}),dispatch(name,args,context,dom,original,input){
 if(name==='hiltonLoginShape'){
  shapeCalls++;assert.ok(dom);const kernel=new Function('return ('+documentSource+')')(),document={kind:'document',id:'1'.repeat(32)},base={document,owner:'test',href:dom.window.location.href,origin:'https://www.hilton.com',deadline:Date.now()+30000,maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
  const probe=()=>{assert.equal(kernel({...base,operation:'pin',params:{}}).ok,true);const out=kernel({...base,operation:'document.probe',params:{facts:['login.shape','login.submit','login.settled']}});assert.equal(out.ok,true);assert.equal(out.result.complete,true);kernel({...base,operation:'release',params:{}});const f=(id:string)=>out.result.facts.find((f:any)=>f.id===id).value;return {shape:f('login.shape')==='denied'?'access-denied':f('login.shape'),submit:f('login.submit'),settled:f('login.settled')==='true'};};
  const result=probe();if(dom.window.document.readyState!=='interactive')return result;
  Object.defineProperty(dom.window.document,'readyState',{value:'complete',configurable:true});const complete=probe();assert.deepEqual(result,complete,'interactive equals complete');usableAtInteractive.set(result,complete);return result;
 }
 sdk++;assert.ok(input);assert.equal(input.binding,'inspect');const options=input.args[1]??{},originalDocument=globalThis.document;
 const bridge=new JSDOM('<!doctype html><html><head></head><body></body></html>');const doc=bridge.window.document;
 const originalMatches=bridge.window.Element.prototype.matches;bridge.window.Element.prototype.matches=function(selector:string){if(selector==='script#__NEXT_DATA__,script[src*="/_next/static/"]')originalDocument.querySelector(selector);return originalMatches.call(this,selector)};
 if(options.app){const script=doc.createElement('script');script.id='__NEXT_DATA__';doc.head.append(script);}
 if(options.signIn){const control=doc.createElement(options.password?'input':'button');if(options.password)control.setAttribute('type','password');else control.append(doc.createTextNode('Sign in'));doc.body.append(control)}
 bridge.window.HTMLElement.prototype.getClientRects=function(){return [{width:1,height:1}] as unknown as DOMRectList};
 Object.defineProperty(originalDocument,'createTreeWalker',{value:(_root:unknown,...args:any[])=>Reflect.apply(doc.createTreeWalker,doc,[doc,...args])});Object.defineProperty(window,'top',{value:window});Object.assign(location,{href:url,pathname:'/en/hilton-honors/login/'});
 const pending=capture({href:url,origin:'https://www.hilton.com',deadline:Date.now()+4500,source:'hilton.session'});
 return (async()=>{try{const reply=await pending;if(!reply.ok){assert.ok(['unauthorized-origin','document-changed'].includes(reply.code));return answer('site-changed','origin-mismatch')}
 const rule=sdkOperations['hilton.session'];const {observation:r}=await projectCapture(reply.capture,{source:'hilton.session',projection:{publicPaths:rule.publicPaths,privatePaths:[],maxEntries:8,maxTextLength:128},identities:rule.identities,facts:rule.facts},salt,{kind:'private-result',id:'2'.repeat(32)});assert.equal(r.complete,true);assert.deepEqual(r.public,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|123456789/);
 const f=(id:string)=>{const value=r.facts.find(f=>f.id===id)?.value;assert.ok(value===undefined||typeof value==='string');return value??'unobserved';},negative=()=>f('page.password-visible')==='true'?answer('signed-out','sdk-false-password-field'):f('page.signin-visible')==='true'?answer('signed-out','sdk-false-signin-control'):undefined;
 if(f('page.refusal')==='true')return answer('access-denied');const phase=f('sdk.error-phase');if(['method-before','call-before'].includes(phase))return answer('site-changed','login-state-error');if(f('sdk.method-before-kind')==='other')return answer('site-changed','login-state-unavailable');
 if(f('sdk.login-before')!=='true'){
  if(f('sdk.login-before')==='false'){const n=negative();if(n)return n}
  if(f('sdk.present')==='false')return answer('pending',f('reference-page.present')==='true'?'sdk-missing-reference-page':f('login-title.present')==='true'&&(f('page.signin-visible')==='true'||f('page.password-visible')==='true')?f('app-shell.present')==='true'?'sdk-missing-login-app':'sdk-missing-login-page':f('app-shell.present')==='true'?'sdk-missing-app-shell':'sdk-missing');
  return answer('pending',['absent','null'].includes(f('sdk.method-before-kind'))?'login-state-unavailable':'sdk-pending');
 }
 if(f('sdk.promise-before-descriptor')==='absent')return answer('site-changed','guest-promise-missing');if(f('sdk.promise-before-descriptor')==='accessor')return answer('site-changed','guest-promise-accessor');if(f('sdk.promise-before-kind')==='null')return answer('pending','guest-promise-pending');if(f('sdk.promise-before-kind')!=='native-promise')return answer('site-changed','guest-promise-non-native');
 if(phase==='await')return answer('network-error','guest-promise-error');if(phase==='receiver-after')return answer('site-changed','scripting-failure');if(f('sdk.receiver-same')==='false')return answer('pending','sdk-changed');if(['method-after','call-after'].includes(phase))return answer('site-changed','login-state-error');
 if(['absent','null'].includes(f('sdk.method-after-kind')))return answer('pending','login-state-unavailable');if(f('sdk.method-after-kind')==='other')return answer('site-changed','login-state-unavailable');if(f('sdk.login-after')!=='true'){if(f('sdk.login-after')==='false'){const n=negative();if(n)return n}return answer('pending','sdk-pending')}
 if(phase==='descriptor-after')return answer('site-changed','guest-promise-error');if(f('sdk.promise-after-descriptor')==='absent')return answer('site-changed','guest-promise-missing');if(f('sdk.promise-after-descriptor')==='accessor')return answer('site-changed','guest-promise-accessor');if(f('sdk.promise-same')==='false')return answer('pending','guest-promise-changed');
 const identity=r.identities.find((i:any)=>i.id==='hilton.member-sdk');assert.ok(identity);if(identity.shape==='valid'){assert.equal(typeof identity.digest,'string');return answer('authenticated',undefined,identity.digest!);}
 return answer('site-changed',f('sdk.member-nullish')==='true'?'member-identity-missing':'member-identity-invalid');
 }finally{bridge.window.close()}})();
 }};
const file=new URL('./hotel-page.test.ts',import.meta.url);
const witness=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8')).browser['hotel-page.test.ts'];
test('N3b all original Hilton SDK and login-shape fixtures preserve native promises mutation order and forbidden reads',async t=>{
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),witness.sha256);
 const legacy=await originalProviderCases(file),actual=await originalProviderCases(file,undefined,driver);
 assert.deepEqual(legacy.map(c=>c.name),witness.cases.map((c:any)=>c.name));assert.deepEqual(actual.map(c=>c.name),legacy.map(c=>c.name));
 for(let i=0;i<legacy.length;i++)await t.test(legacy[i]!.name,async child=>{
  await child.test('original assertions',legacy[i]!.options,async ctx=>{await legacy[i]!.run(ctx)});
  await child.test('fresh fixed capture and projection',actual[i]!.options,async ctx=>{await actual[i]!.run(ctx)});
  legacy[i]!.traces.length=0;actual[i]!.traces.length=0;
 });
 assert.equal(sdk,73);assert.equal(shapeCalls,16);
});
