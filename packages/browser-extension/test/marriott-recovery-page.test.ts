import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';

const {code}=transformSync(fs.readFileSync(new URL('../src/hotel/providers/marriott/account-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'}),moduleContext=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(code,moduleContext);const pageSource=vm.runInContext('module.exports.marriottRecoveryPage.toString()',moduleContext) as string;
class Element {children:Element[]=[];parent?:Element;connected=true;hidden=false;disabled=false;readOnly=false;clicks=0;constructor(readonly tag:string,readonly attrs:Record<string,string>={},public textContent=''){}append(child:Element){this.children.push(child);child.parent=this;return child;}get isConnected():boolean{return this.connected&&(!this.parent||this.parent.isConnected);}get form():Element|null{return this.tag==='form'?this:this.parent?.form??null;}getClientRects(){return this.hidden?[]:[{}];}getAttribute(name:string){return this.attrs[name]??null;}matches(selector:string){if(selector===':disabled')return this.disabled;const tag=selector.match(/^[a-z0-9]+/i)?.[0];if(tag&&tag!==this.tag)return false;for(const match of selector.matchAll(/\[([^\]=* ]+)(\*?=)?(?:"([^"]*)"|([^\] ]+))?( i)?\]/g)){let value=this.getAttribute(match[1]!);if(value===null)return false;if(match[2]){let expected=match[3]??match[4]??'';if(match[5]){value=value.toLowerCase();expected=expected.toLowerCase();}if(match[2]==='*='?!value.includes(expected):value!==expected)return false;}}return true;}querySelectorAll<T extends Element=Element>(selector:string):T[]{return this.children.flatMap(child=>[...(selector.split(',').some(part=>child.matches(part.trim()))?[child as T]:[]),...child.querySelectorAll<T>(selector)]);}dispatchEvent(){return true;}click(){this.clicks++;}}
class Input extends Element {private stored='';get value(){return this.stored;}set value(value:string){this.stored=value;}get type(){return this.attrs.type??'text';}}
function fixture(){const href='https://www.marriott.com/sign-in.mi',document=new Element('document') as Element&{baseURI:string};document.baseURI=href;const form=document.append(new Element('form')),username=form.append(new Input('input',{type:'text'})) as Input,password=form.append(new Input('input',{type:'password'})) as Input,submit=form.append(new Element('button',{type:'submit'},'Sign In'));const location={href};const clock={offset:0},PageDate={now:()=>Date.now()+clock.offset};const context=vm.createContext({document,location,URL,Event,Date:PageDate,setTimeout,HTMLInputElement:Input,HTMLButtonElement:Element,HTMLElement:Element,getComputedStyle:()=>({visibility:'visible'})});vm.runInContext('window=globalThis;window.top=window',context);const raw=vm.runInContext('('+pageSource+')',context) as (href:string,action:string,credential?:{username:string;password:string},expiry?:unknown)=>Promise<string>;
 // fill-submit gets a normal 3.5s expiry unless a test passes its own; `raw` sends exactly what is given.
 const run=(href:string,action:string,credential?:{username:string;password:string},expiry?:number)=>raw(href,action,credential,action==='fill-submit'&&expiry===undefined?Date.now()+3500:expiry);
 return {href,document,form,username,password,submit,location,context,run,raw,clock};}

test('Marriott fixed sign-in form performs one site-owned submit and clears the transmitted object',async()=>{const f=fixture(),credential={username:'synthetic-member',password:'SYNTHETIC_SECRET'};assert.equal(await f.run(f.href,'inspect'),'ready');assert.equal(await f.run(f.href,'fill-submit',credential),'submitted');assert.equal(f.submit.clicks,1);assert.deepEqual(credential,{username:'',password:''});});
test('Marriott recovery refuses route drift, ambiguous fields and unsafe actions before submission',async()=>{for(const change of [(f:ReturnType<typeof fixture>)=>{f.location.href='https://www.marriott.com/default.mi';},(f:ReturnType<typeof fixture>)=>{f.form.attrs.action='https://other.example/';},(f:ReturnType<typeof fixture>)=>{f.form.append(new Input('input',{type:'password'}));},(f:ReturnType<typeof fixture>)=>{f.password.disabled=true;}]){const f=fixture();change(f);const credential={username:'u',password:'p'};assert.equal(await f.run(f.href,'fill-submit',credential),'unknown-page');assert.equal(f.submit.clicks,0);assert.deepEqual(credential,{username:'',password:''});}});
// Cleanup is scoped to fields this invocation wrote. Prefilled page values and
// event counts survive inspect and refused fills; the credential is always scrubbed.
function prefilled(){
 const f=fixture(),events={username:0,password:0};f.username.value='PREFILLED_USER';f.password.value='PREFILLED_PASS';
 f.username.dispatchEvent=()=>{events.username++;return true;};f.password.dispatchEvent=()=>{events.password++;return true;};
 return {f,events};
}
test('Marriott inspect and refused fills leave prefilled values and events untouched',async()=>{
 {const {f,events}=prefilled(),credential={username:'u',password:'p'};assert.equal(await f.run(f.href,'inspect',credential),'ready');assert.equal(f.username.value,'PREFILLED_USER');assert.equal(f.password.value,'PREFILLED_PASS');assert.deepEqual(events,{username:0,password:0});assert.deepEqual(credential,{username:'',password:''});}
 for(const credential of [{username:'',password:'p'},{username:'u',password:''},{username:'u',password:'p'.repeat(4097)}]){
  const {f,events}=prefilled();assert.equal(await f.run(f.href,'fill-submit',credential),'unknown-page');
  assert.equal(f.username.value,'PREFILLED_USER');assert.equal(f.password.value,'PREFILLED_PASS');assert.deepEqual(events,{username:0,password:0});assert.deepEqual(credential,{username:'',password:''});assert.equal(f.submit.clicks,0);
 }
 // An unstable form is refused before any write.
 {const {f,events}=prefilled();f.password.readOnly=true;assert.equal(await f.run(f.href,'fill-submit',{username:'u',password:'p'}),'unknown-page');assert.equal(f.username.value,'PREFILLED_USER');assert.deepEqual(events,{username:0,password:0});}
 // v4: a disabled button alone is structurally ready; inspect writes nothing.
 {const {f,events}=prefilled();f.submit.disabled=true;assert.equal(await f.run(f.href,'inspect'),'ready');assert.equal(f.username.value,'PREFILLED_USER');assert.equal(f.password.value,'PREFILLED_PASS');assert.deepEqual(events,{username:0,password:0});}
 // A field disabled through fieldset inheritance (:disabled) is never ready.
 {const {f}=prefilled();f.password.matches=(selector:string)=>selector===':disabled'||Element.prototype.matches.call(f.password,selector);assert.equal(await f.run(f.href,'inspect'),'unknown-page');}
});
test('Marriott failed partial fill clears only the fields it wrote',async()=>{
 // The form turns unstable right after the username write: only the username is cleared.
 {const {f,events}=prefilled(),credential={username:'synthetic-member',password:'SYNTHETIC_SECRET'};
  f.username.dispatchEvent=()=>{events.username++;f.password.readOnly=true;return true;};
  assert.equal(await f.run(f.href,'fill-submit',credential),'unknown-page');assert.equal(f.username.value,'');assert.equal(f.password.value,'PREFILLED_PASS');assert.equal(events.password,0);assert.equal(f.submit.clicks,0);assert.deepEqual(credential,{username:'',password:''});}
 // Unstable after both writes: both are cleared and nothing is submitted.
 {const {f}=prefilled(),credential={username:'synthetic-member',password:'SYNTHETIC_SECRET'};
  f.password.dispatchEvent=()=>{f.username.readOnly=true;return true;};
  assert.equal(await f.run(f.href,'fill-submit',credential),'unknown-page');assert.equal(f.username.value,'');assert.equal(f.password.value,'');assert.equal(f.submit.clicks,0);assert.deepEqual(credential,{username:'',password:''});}
});

// v4 submit readiness: the site's own enabling of the same button is awaited for
// at most 1500ms after both values match; exactly one click or none.
const credential=()=>({username:'synthetic-member',password:'SYNTHETIC_SECRET'});
test('Marriott initially disabled submit is clicked once after the site enables it',async()=>{
 // Enabled by the page as soon as both fields are filled.
 {const f=fixture();f.submit.disabled=true;f.password.dispatchEvent=()=>{f.submit.disabled=false;return true;};const value=credential();
  assert.equal(await f.run(f.href,'fill-submit',value),'submitted');assert.equal(f.submit.clicks,1);assert.deepEqual(value,{username:'',password:''});}
 // Enabled after a delay inside the window.
 {const f=fixture();f.submit.disabled=true;f.submit.attrs['aria-disabled']='true';setTimeout(()=>{f.submit.disabled=false;delete f.submit.attrs['aria-disabled'];},400);
  assert.equal(await f.run(f.href,'fill-submit',credential()),'submitted');assert.equal(f.submit.clicks,1);}
});
test('Marriott submit that never becomes enabled is not clicked and touched fields are cleared',async()=>{
 for(const disable of [(f:ReturnType<typeof fixture>)=>{f.submit.disabled=true;},(f:ReturnType<typeof fixture>)=>{f.submit.attrs['aria-disabled']='true';}]){
  const f=fixture();disable(f);const value=credential(),started=Date.now();
  assert.equal(await f.run(f.href,'fill-submit',value),'submit-unavailable');assert.ok(Date.now()-started<2500);
  assert.equal(f.submit.clicks,0);assert.equal(f.username.value,'');assert.equal(f.password.value,'');assert.deepEqual(value,{username:'',password:''});
 }
 // Enabled only after the deadline: still no click.
 {const f=fixture();f.submit.disabled=true;setTimeout(()=>{f.submit.disabled=false;},1700);assert.equal(await f.run(f.href,'fill-submit',credential()),'submit-unavailable');assert.equal(f.submit.clicks,0);
  await new Promise(resolve=>setTimeout(resolve,250));assert.equal(f.submit.clicks,0,'no late click');}
});
test('Marriott changes during the submit wait stop before any click',async()=>{
 const changes:[string,(f:ReturnType<typeof fixture>)=>void,string][]=[
  ['route',f=>{f.location.href='https://www.marriott.com/default.mi';},'unknown-page'],
  ['foreign action',f=>{f.form.attrs.action='https://other.example/';},'unknown-page'],
  ['same-origin action changed',f=>{f.form.attrs.action='/other-endpoint';},'unknown-page'],
  ['button formaction override added',f=>{f.submit.attrs.formaction='/other-endpoint';},'unknown-page'],
  ['inherited base target added',f=>{f.document.append(new Element('base',{target:'_blank'}));},'unknown-page'],
  ['foreign button target',f=>{f.submit.attrs.formtarget='_blank';},'unknown-page'],
  ['new ambiguous password',f=>{f.form.append(new Input('input',{type:'password'}));},'unknown-page'],
  ['submit label changed',f=>{f.submit.textContent='Continue';},'unknown-page'],
  ['submit type changed',f=>{f.submit.attrs.type='button';},'unknown-page'],
  ['button replaced',f=>{f.submit.connected=false;f.form.append(new Element('button',{type:'submit'},'Sign In'));},'unknown-page'],
  ['field became readonly',f=>{f.username.readOnly=true;},'unknown-page'],
  ['value changed by the page',f=>{f.password.value='OTHER';},'unknown-page'],
  ['challenge appeared',f=>{f.document.append(new Element('input',{autocomplete:'one-time-code'}));},'challenge'],
  ['rejection appeared',f=>{f.document.append(new Element('div',{role:'alert'},'Invalid password'));},'credential-rejected'],
 ];
 for(const [name,change,expected] of changes){
  const f=fixture();f.submit.disabled=true;setTimeout(()=>{change(f);f.submit.disabled=false;},250);const value=credential();
  assert.equal(await f.run(f.href,'fill-submit',value),expected,name);assert.equal(f.submit.clicks,0,name);
  assert.equal(f.username.value,'',name);assert.notEqual(f.password.value,'SYNTHETIC_SECRET',name);assert.deepEqual(value,{username:'',password:''},name);
 }
});

// The credential-free shape reads only counts, booleans and a fixed first-failing
// reason, in inspect's order; it never writes, dispatches, clicks or leaks values.
test('Marriott form shape names the first failing check without touching the page',async()=>{
 const base={forms:'one',usernameText:'one',usernameEmail:'none',usernameOther:'none',passwords:'one',submits:'one',signInSubmits:'one',usernameDisabled:false,passwordDisabled:false,submitDisabled:false,actionSameOrigin:true,targetOwn:true};
 const cases:[string,(f:ReturnType<typeof fixture>)=>void,Record<string,unknown>][]=[
  ['ready',()=>{},{reason:'ready'}],
  ['email username',f=>{f.username.attrs.type='email';},{reason:'username-count',usernameText:'none',usernameEmail:'one'}],
  ['tel username',f=>{f.username.attrs.type='tel';},{reason:'username-count',usernameText:'none',usernameOther:'one'}],
  ['two passwords',f=>{f.form.append(new Input('input',{type:'password'}));},{reason:'password-count',passwords:'many'}],
  ['other submit label',f=>{f.submit.textContent='Continue';},{reason:'submit-count',signInSubmits:'none'}],
  ['readonly password',f=>{f.password.readOnly=true;},{reason:'field-disabled',passwordDisabled:true}],
  ['disabled username',f=>{f.username.disabled=true;},{reason:'field-disabled',usernameDisabled:true}],
  ['disabled submit',f=>{f.submit.disabled=true;},{reason:'submit-disabled',submitDisabled:true}],
  ['foreign action',f=>{f.form.attrs.action='https://other.example/PRIVATE';},{reason:'action-foreign',actionSameOrigin:false}],
  ['foreign target',f=>{f.form.attrs.target='_blank';},{reason:'target-foreign',targetOwn:false}],
 ];
 for(const [name,change,expected] of cases){
  const f=fixture();f.username.value='PRIVATE_USER';f.password.value='PRIVATE_PASS';let events=0;f.username.dispatchEvent=()=>{events++;return true;};f.password.dispatchEvent=()=>{events++;return true;};change(f);
  const shape=await vm.runInContext('('+pageSource+')',f.context)(f.href,'shape');
  assert.deepEqual(JSON.parse(JSON.stringify(shape)),{...base,...expected},name);
  assert.doesNotMatch(JSON.stringify(shape),/PRIVATE|other\.example/);assert.equal(events,0);assert.equal(f.submit.clicks,0);
  assert.equal(f.username.value,'PRIVATE_USER');assert.equal(f.password.value,'PRIVATE_PASS');
 }
 // Untrusted route and notices stop before any form read.
 const moved=fixture();moved.location.href='https://www.marriott.com/default.mi';assert.equal((await vm.runInContext('('+pageSource+')',moved.context)(moved.href,'shape')).reason,'untrusted');
 const notice=fixture();notice.document.append(new Element('h1',{},'Access Denied'));assert.equal((await vm.runInContext('('+pageSource+')',notice.context)(notice.href,'shape')).reason,'notice');
 const none=fixture();none.form.hidden=true;assert.equal((await vm.runInContext('('+pageSource+')',none.context)(none.href,'shape')).reason,'forms-none');
});

// The effective action and target are captured at the start and must stay
// exactly equal; an inherited <base target> counts.
test('Marriott effective action and inherited target are fixed for the whole submission',async()=>{
 // A base URI change alone re-resolves a relative action to a new endpoint.
 {const f=fixture();f.form.attrs.action='login';f.submit.disabled=true;setTimeout(()=>{f.document.baseURI='https://www.marriott.com/other/';f.submit.disabled=false;},250);const value=credential();
  assert.equal(await f.run(f.href,'fill-submit',value),'unknown-page');assert.equal(f.submit.clicks,0);assert.equal(f.username.value,'');assert.deepEqual(value,{username:'',password:''});}
 // An inherited non-self <base target> is refused before any write; _self is fine.
 {const f=fixture();f.document.append(new Element('base',{target:'_blank'}));let events=0;f.username.dispatchEvent=()=>{events++;return true;};
  assert.equal(await f.run(f.href,'inspect'),'unknown-page');assert.equal(await f.run(f.href,'fill-submit',credential()),'unknown-page');assert.equal(events,0);assert.equal(f.submit.clicks,0);}
 {const f=fixture();f.document.append(new Element('base',{target:'_self'}));assert.equal(await f.run(f.href,'fill-submit',credential()),'submitted');assert.equal(f.submit.clicks,1);}
 for(const target of [' _self','_self ']){const f=fixture();f.form.attrs.target=target;assert.equal(await f.run(f.href,'fill-submit',credential()),'unknown-page');assert.equal(f.submit.clicks,0);assert.equal(f.username.value,'');}
 // An explicit form target overrides the base, and a button formtarget overrides both.
 {const f=fixture();f.document.append(new Element('base',{target:'_blank'}));f.form.attrs.target='_self';assert.equal(await f.run(f.href,'inspect'),'ready');f.submit.attrs.formtarget='_top';assert.equal(await f.run(f.href,'inspect'),'unknown-page');}
});

// The caller's absolute expiry bounds every step; nothing is written or clicked after it.
test('Marriott fill-submit refuses missing, invalid or expired expiry before any write',async()=>{
 for(const expiry of [undefined,Number.NaN,1.5,'soon',-1,'past','far']){
  const f=fixture();f.username.value='PREFILLED_USER';let events=0;f.username.dispatchEvent=()=>{events++;return true;};f.password.dispatchEvent=()=>{events++;return true;};const value=credential();
  const sent=expiry==='past'?Date.now()-1:expiry==='far'?Date.now()+60000:expiry;
  assert.equal(await f.raw(f.href,'fill-submit',value,sent),'unknown-page',String(expiry));
  assert.equal(events,0);assert.equal(f.username.value,'PREFILLED_USER');assert.equal(f.submit.clicks,0);assert.deepEqual(value,{username:'',password:''});
 }
 // Inspect needs no expiry and is unchanged.
 {const f=fixture();assert.equal(await f.raw(f.href,'inspect'),'ready');}
});
test('Marriott near-deadline submission waits at most until the expiry and never clicks late',async()=>{
 // A short expiry bounds the wait below 1500ms.
 {const f=fixture();f.submit.disabled=true;const started=Date.now(),value=credential();
  assert.equal(await f.run(f.href,'fill-submit',value,Date.now()+300),'submit-unavailable');assert.ok(Date.now()-started<1000);
  assert.equal(f.submit.clicks,0);assert.equal(f.username.value,'');assert.equal(f.password.value,'');assert.deepEqual(value,{username:'',password:''});
  f.submit.disabled=false;await new Promise(resolve=>setTimeout(resolve,200));assert.equal(f.submit.clicks,0,'no late click');}
 // Expiry crossed during the username write (a late-running script): no password write, no click.
 {const f=fixture();let passwordWrites=0;f.username.dispatchEvent=()=>{f.clock.offset=10000;return true;};f.password.dispatchEvent=()=>{passwordWrites++;return true;};
  assert.equal(await f.run(f.href,'fill-submit',credential()),'submit-unavailable');assert.equal(passwordWrites,0);assert.equal(f.submit.clicks,0);assert.equal(f.username.value,'');}
 // Expiry crossed during the final pre-click structural read: no click.
 {const f=fixture(),getAttribute=f.submit.getAttribute.bind(f.submit);let reads=0;
  f.submit.getAttribute=(name:string)=>{if(name==='aria-disabled'&&++reads===2)f.clock.offset=10000;return getAttribute(name);};
  const value=credential();assert.equal(await f.run(f.href,'fill-submit',value),'submit-unavailable');assert.equal(reads,2);assert.equal(f.submit.clicks,0);
  assert.equal(f.username.value,'');assert.equal(f.password.value,'');assert.deepEqual(value,{username:'',password:''});}
});

test('Marriott explicit challenge and rejection are classified without a click',async()=>{for(const [tag,attrs,text,expected] of [['input',{autocomplete:'one-time-code'},'','challenge'],['h1',{},'Access Denied','access-denied'],['div',{role:'alert'},'Invalid password','credential-rejected']] as [string,Record<string,string>,string,string][]){const f=fixture();f.document.append(new Element(tag,attrs,text));assert.equal(await f.run(f.href,'fill-submit',{username:'u',password:'p'}),expected);assert.equal(f.submit.clicks,0);}});

// Both modes share primitives, but diagnostic policy is intentionally not action safety.
test('shape retains its distinct submit, target and action policies without delaying its read',async()=>{
 const cases:[(f:ReturnType<typeof fixture>)=>void,string,string][]=[
  [f=>{f.submit.disabled=true;},'ready','submit-disabled'],
  [f=>{f.document.append(new Element('base',{target:'_blank'}));},'unknown-page','ready'],
  [f=>{f.form.attrs.target='_SELF';},'ready','target-foreign'],
  [f=>{f.form.attrs.target='_blank';f.submit.attrs.formtarget='_self';},'ready','target-foreign'],
  [f=>{f.form.attrs.action='https://other.example/';f.submit.attrs.formaction='/sign-in.mi';},'ready','action-foreign'],
  [f=>{f.form.attrs.action='https://other.example/';f.submit.attrs.formaction='';},'ready','action-foreign'],
 ];
 for(const [change,action,reason] of cases){
  const f=fixture();change(f);
  assert.equal(await f.run(f.href,'inspect'),action);
  const read=vm.runInContext('('+pageSource+')',f.context)(f.href,'shape');
  // An async injection still completes the shape read synchronously before yielding.
  f.form.hidden=true;
  assert.equal((await read).reason,reason);
  assert.equal(f.submit.clicks,0);
 }
});
