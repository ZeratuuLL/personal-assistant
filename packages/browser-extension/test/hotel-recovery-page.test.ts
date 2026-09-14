import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';

function serialized(file:string,name:string){
 const {code}=transformSync(fs.readFileSync(new URL('../src/hotel/'+file,import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120',keepNames:false});
 const context=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(code,context);
 return vm.runInContext('module.exports.'+name+'.toString()',context) as string;
}
const pageSource=serialized('recovery-page.ts','hiltonRecoveryPage');
const observerSource=serialized('recovery-observer.ts','hiltonRecoveryObserver');
const bridgeSource=serialized('recovery-observer.ts','hiltonRecoveryBridge');

// A DOM model for serialized-function regression; no browser or site request.
// Selectors are evaluated against elements rather than returning canned arrays.
class Element {
 children:Element[]=[];parent:Element|undefined;connected=true;hidden=false;disabled=false;readOnly=false;clicks=0;onEvent:(event:Event)=>void=()=>{};
 constructor(readonly tag:string,readonly attrs:Record<string,string>={},public textContent=''){}
 append(child:Element){this.children.push(child);child.parent=this;return child;}
 get isConnected():boolean{return this.connected&&(!this.parent||this.parent.isConnected);}
 get form():Element|null{return this.tag==='form'?this:this.parent?.form??null;}
 getClientRects(){return this.hidden?[]:[{}];}
 getAttribute(name:string){return this.attrs[name]??null;}
 matches(selector:string):boolean{
  if(selector===':disabled')return this.disabled||this.parent?.matches(':disabled')===true;
  const tag=selector.match(/^[a-z0-9]+/i)?.[0];if(tag&&this.tag!==tag)return false;
  for(const match of selector.matchAll(/\[([^\]=* ]+)(\*?=)?(?:"([^"]*)"|([^\] ]+))?( i)?\]/g)){
   const value=this.getAttribute(match[1]!);if(value===null)return false;
   if(match[2]){let a=value,b=match[3]??match[4]??'';if(match[5]){a=a.toLowerCase();b=b.toLowerCase();}if(match[2]==='*='?!a.includes(b):a!==b)return false;}
  }
  return true;
 }
 querySelectorAll<T extends Element=Element>(selector:string):T[]{return this.children.flatMap(child=>[...(selector.split(',').some(part=>child.matches(part.trim()))?[child as T]:[]),...child.querySelectorAll<T>(selector)]);}
 querySelector(selector:string){return this.querySelectorAll(selector)[0]??null;}
 dispatchEvent(event:Event){this.onEvent(event);return true;}
 click(){this.clicks++;this.onEvent(new Event('click'));}
}
class Input extends Element {private stored='';get value(){return this.stored;}set value(value:string){this.stored=value;}}
function formFixture(){
 const document=new Element('document') as Element&{title:string;baseURI:string};document.title='Hilton Honors Login';document.baseURI='https://www.hilton.com/en/hilton-honors/login/';
 const form=document.append(new Element('form'));
 const username=form.append(new Input('input',{name:'username',type:'text'})) as Input;
 const password=form.append(new Input('input',{name:'password',type:'password'})) as Input;
 const submit=form.append(new Element('button',{type:'submit'},'Sign In'));
 const location={origin:'https://www.hilton.com',pathname:'/en/hilton-honors/login/',href:document.baseURI};
 const context=vm.createContext({document,location,URL,Event,HTMLInputElement:Input,HTMLElement:Element,getComputedStyle:()=>({visibility:'visible'})});vm.runInContext('window=globalThis;window.top=window',context);
 const run=vm.runInContext('('+pageSource+')',context) as (action:string,credential?:{username:string;password:string})=>string;
 return {document,form,username,password,submit,location,context,run};
}
test('serialized Hilton form uses native setters, normal events, and exactly one ordinary click',()=>{
 const f=formFixture(),events:string[]=[];f.username.onEvent=e=>events.push('username:'+e.type);f.password.onEvent=e=>events.push('password:'+e.type);
 assert.equal(f.run('inspect'),'ready');assert.equal(f.username.value,'');
 const credential={username:'synthetic-member',password:'synthetic-secret'};
 assert.equal(f.run('fill-submit',credential),'submitted');assert.equal(f.submit.clicks,1);
 assert.deepEqual(events,['username:input','username:change','password:input','password:change']);
 assert.equal(f.username.value,'synthetic-member');assert.equal(f.password.value,'synthetic-secret');assert.deepEqual(credential,{username:'',password:''});
 assert.equal(f.run('clear'),'ready');assert.equal(f.password.value,'');
});
test('untrusted origins, paths, frames, actions, targets and disabled/ambiguous forms cannot receive credentials',()=>{
 const cases=[
  (f:ReturnType<typeof formFixture>)=>{f.location.origin='https://other.example';},
  (f:ReturnType<typeof formFixture>)=>{f.location.pathname='/other/';},
  (f:ReturnType<typeof formFixture>)=>{vm.runInContext('window.top={}',f.context);},
  (f:ReturnType<typeof formFixture>)=>{f.form.attrs.action='https://other.example/submit';},
  (f:ReturnType<typeof formFixture>)=>{f.form.attrs.target='_blank';},
  (f:ReturnType<typeof formFixture>)=>{f.submit.attrs.formaction='https://other.example/submit';},
  (f:ReturnType<typeof formFixture>)=>{f.submit.attrs.formtarget='other-frame';},
  (f:ReturnType<typeof formFixture>)=>{f.document.baseURI='https://other.example/';f.form.attrs.action='relative';},
  (f:ReturnType<typeof formFixture>)=>{f.document.append(new Element('base',{target:'_blank'}));},
  (f:ReturnType<typeof formFixture>)=>{f.username.readOnly=true;},
  (f:ReturnType<typeof formFixture>)=>{f.password.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.form.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.submit.disabled=true;},
  (f:ReturnType<typeof formFixture>)=>{f.form.append(new Input('input',{name:'username',type:'text'}));},
  (f:ReturnType<typeof formFixture>)=>{f.document.append(new Input('input',{name:'other',type:'password'}));},
  (f:ReturnType<typeof formFixture>)=>{f.form.append(new Element('button',{type:'submit'},'Sign In'));},
 ];
 for(const change of cases){const f=formFixture();change(f);const credential={username:'synthetic-user',password:'synthetic-password'};
  assert.equal(f.run('fill-submit',credential),'unknown-page');assert.equal(f.username.value,'');assert.equal(f.password.value,'');assert.equal(f.submit.clicks,0);assert.deepEqual(credential,{username:'',password:''});}
});
test('synchronous input handlers replacing elements or changing actions stop before the next field/submit',()=>{
 for(const phase of ['username','password'])for(const change of ['replace','action','target','origin','value']){
  const f=formFixture();let once=false;
  f[phase as 'username'|'password'].onEvent=()=>{
   if(once)return;once=true;
   if(change==='replace'){const old=f.password;old.connected=false;f.form.children=f.form.children.filter(e=>e!==old);f.form.append(new Input('input',{name:'password',type:'password'}));}
   if(change==='action')f.form.attrs.action='https://other.example';
   if(change==='target')f.submit.attrs.formtarget='_blank';
   if(change==='origin')f.location.origin='https://other.example';
   if(change==='value')f.username.value='changed';
  };
  const result=f.run('fill-submit',{username:'synthetic-user',password:'synthetic-password'});
  assert.equal(result,'unknown-page');assert.equal(f.submit.clicks,0);assert.equal(result.includes('synthetic'),false);
 }
});
test('only explicit visible challenge markers hand over; refusals are terminal and neither fills',()=>{
 for(const [tag,attrs,text,expected] of [
  ['input',{autocomplete:'one-time-code'},'','challenge'],['iframe',{title:'Security CAPTCHA'},'','challenge'],
  ['h1',{},'Verify your identity','challenge'],['h1',{},'Access Denied','access-denied'],
 ] as [string,Record<string,string>,string,string][]){
  const f=formFixture();f.document.append(new Element(tag,attrs,text));assert.equal(f.run('fill-submit',{username:'synthetic-user',password:'synthetic-password'}),expected);assert.equal(f.submit.clicks,0);assert.equal(f.password.value,'');
 }
 const f=formFixture();f.document.title='Hilton Page Reference Code';assert.equal(f.run('inspect'),'access-denied');
});

const key='a'.repeat(32),endpoint='https://www.hilton.com/en/auth2/api/guest/login/example/';
function observerFixture(body:unknown,status=200){
 const messages:unknown[]=[];let fetches=0;
 class XHR extends EventTarget {status=200;responseType='';responseText='';responseURL=endpoint;open(_method:string,_url:string){}send(){}getResponseHeader(){return 'application/json';}}
 const target=new EventTarget(),original=async()=>{fetches++;return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});};
 const context=vm.createContext({location:{origin:'https://www.hilton.com',pathname:'/en/hilton-honors/login/',href:'https://www.hilton.com/en/hilton-honors/login/'},URL,Request,Response,TextDecoder,Uint8Array,XMLHttpRequest:XHR,fetch:original,Event,CustomEvent,chrome:{runtime:{sendMessage:async(value:unknown)=>{messages.push(value);}}},setTimeout,clearTimeout,
  addEventListener:target.addEventListener.bind(target),removeEventListener:target.removeEventListener.bind(target),dispatchEvent:target.dispatchEvent.bind(target)});
 vm.runInContext('window=globalThis;window.top=window',context);
 const run=vm.runInContext('('+observerSource+')',context),bridge=vm.runInContext('('+bridgeSource+')',context);
 const fetch=(url=endpoint,method='POST')=>vm.runInContext('fetch',context)(url,{method});
 return {context,run,bridge,fetch,messages,original,XHR,count:()=>fetches};
}
test('serialized observer only reduces the fixed site POST and restores both hooks',async()=>{
 const f=observerFixture({status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789',privateValue:'synthetic-secret'}}});
 assert.equal(f.bridge('install',key),'installed');assert.equal(f.run('install',key),'installed');assert.equal(f.count(),0);
 for(const [url,method] of [[endpoint,'GET'],[endpoint+'?unexpected=1','POST'],[endpoint.replace('www.hilton.com','other.example'),'POST']])await f.fetch(url,method);
 assert.equal(f.run('read',key),'pending');assert.deepEqual(f.messages,[]);
 const response=await f.fetch();assert.equal((await response.json()).status,'CONTINUE');
 assert.equal(f.run('read',key),'accepted');assert.equal(f.messages.length,1);assert.equal(JSON.stringify(f.messages).includes('synthetic-secret'),false);assert.equal(JSON.stringify(f.messages).includes('123456789'),false);
 assert.equal(f.run('stop',key),'accepted');assert.equal(vm.runInContext('fetch',f.context),f.original);assert.equal(f.bridge('stop',key),'installed');
});
test('explicit response classes, oversized/malformed bodies and duplicate requests remain finite',async()=>{
 for(const [body,status,expected] of [
  [{status:'CHALLENGE'},200,'challenge'],[{status:'SOL'},200,'challenge'],[{error:{status:'invalid_password'}},401,'credential-rejected'],
  [{error:{status:'system_error'}},500,'unknown-page'],[{},403,'access-denied'],[{errors:[{extensions:{code:429}}]},200,'access-denied'],
  [{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'***1234'}}},200,'unknown-page'],[{status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}},padding:'x'.repeat(66000)},200,'unknown-page'],
 ] as [unknown,number,string][]){const f=observerFixture(body,status);assert.equal(f.run('install',key),'installed');await f.fetch();assert.equal(f.run('read',key),expected);f.run('stop',key);}
 const f=observerFixture({status:'CHALLENGE'});f.run('install',key);await f.fetch();await f.fetch();assert.equal(f.run('read',key),'unknown-page');f.run('stop',key);
});
test('XHR observer never reads request bodies and does not export raw responses',()=>{
 const f=observerFixture({});f.bridge('install',key);f.run('install',key);const xhr=new f.XHR();
 xhr.open('POST',endpoint);xhr.send();xhr.responseText=JSON.stringify({error:{status:'invalid_credentials'},privateValue:'synthetic-secret'});xhr.status=401;xhr.dispatchEvent(new Event('loadend'));
 assert.equal(f.run('read',key),'credential-rejected');assert.equal(JSON.stringify(f.messages).includes('synthetic-secret'),false);f.run('stop',key);f.bridge('stop',key);
});
