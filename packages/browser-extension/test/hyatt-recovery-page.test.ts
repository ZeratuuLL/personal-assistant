import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';

const {code}=transformSync(fs.readFileSync(new URL('../src/hotel/hyatt-recovery-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const moduleContext=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(code,moduleContext);
const pageSource=vm.runInContext('module.exports.hyattRecoveryPage.toString()',moduleContext) as string;

class Element {
 children:Element[]=[];parent:Element|undefined;connected=true;hidden=false;disabled=false;readOnly=false;clicks=0;onEvent:(event:Event)=>void=()=>{};
 // When set, models rendered innerText that excludes hidden markup.
 inner:string|undefined;
 constructor(readonly tag:string,readonly attrs:Record<string,string>={},public textContent=''){}
 append(child:Element){this.children.push(child);child.parent=this;return child;}
 get isConnected():boolean{return this.connected&&(!this.parent||this.parent.isConnected);}
 get form():Element|null{return this.tag==='form'?this:this.parent?.form??null;}
 get innerText():string|undefined{return this.inner;}
 root():Element{return this.parent?this.parent.root():this;}
 getElementById(id:string){return this.root().querySelectorAll('*').find(element=>element.attrs.id===id)??null;}
 get control():Element|null{if(this.tag!=='label')return null;if(this.attrs.for)return this.getElementById(this.attrs.for);return this.querySelector('input');}
 getClientRects(){return this.hidden?[]:[{}];}
 getAttribute(name:string){return this.attrs[name]??null;}
 matches(selector:string):boolean{
  if(selector===':disabled')return this.disabled||this.parent?.matches(':disabled')===true;
  const tag=selector.match(/^[a-z0-9]+/i)?.[0];if(tag&&this.tag!==tag)return false;
  for(const match of selector.matchAll(/\[([^\]=* ]+)(\*?=)?(?:"([^"]*)"|([^\] ]+))?( i)?\]/g)){
   const value=this.getAttribute(match[1]!);if(value===null)return false;
   if(match[2]){let a=value,b=match[3]??match[4]??'';if(match[5]){a=a.toLowerCase();b=b.toLowerCase();}if(match[2]==='*='?!a.includes(b):a!==b)return false;}
  }return true;
 }
 querySelectorAll<T extends Element=Element>(selector:string):T[]{return this.children.flatMap(child=>[...(selector.split(',').some(part=>child.matches(part.trim()))?[child as T]:[]),...child.querySelectorAll<T>(selector)]);}
 querySelector(selector:string){return this.querySelectorAll(selector)[0]??null;}
 dispatchEvent(event:Event){this.onEvent(event);return true;}
 click(){this.clicks++;this.onEvent(new Event('click'));}
}
class Input extends Element {private stored='';get value(){return this.stored;}set value(value:string){this.stored=value;}get type(){return (this.attrs.type??'text').toLowerCase();}}
// A <button> with no type attribute is a submit button, as in the DOM.
class Button extends Element {constructor(attrs:Record<string,string>={},text=''){super('button',attrs,text);}get type(){const value=(this.attrs.type??'submit').toLowerCase();return value==='button'||value==='reset'?value:'submit';}}
type Fixture=ReturnType<typeof fixture>;
function fixture(build?:(form:Element,document:Element)=>{username:Input;lastName:Input;password:Input;submit:Element}){
 const href='https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com';
 const document=new Element('document') as Element&{baseURI:string};document.baseURI=href;
 const form=document.append(new Element('form'));
 const field=(label:string,type='text')=>{const wrapper=form.append(new Element('label',{},label));return wrapper.append(new Input('input',{type})) as Input;};
 const parts=build?build(form,document):{username:field('Membership Number or Username'),lastName:field('Last Name / Surname Providing your last name adds another layer of security'),password:field('Password','password'),submit:form.append(new Button({type:'submit'},'Sign In'))};
 const {username,lastName,password,submit}=parts;
 const location={origin:'https://www.hyatt.com',pathname:'/en-US/member/sign-in/traditional',href};
 const context=vm.createContext({document,location,URL,Event,setTimeout,HTMLInputElement:Input,HTMLButtonElement:Button,HTMLLabelElement:Element,HTMLElement:Element,getComputedStyle:()=>({visibility:'visible'})});vm.runInContext('window=globalThis;window.top=window',context);
 // The injected function is async (bounded post-fill wait); every call awaits.
 const run=vm.runInContext('('+pageSource+')',context) as (action:string,credential?:{username:string;lastName:string;password:string})=>Promise<unknown>;
 // Normalized out of the vm realm so nested objects compare structurally.
 const shape=async()=>JSON.parse(JSON.stringify(await run('shape'))) as Record<string,any>;
 return {document,form,username,lastName,password,submit,location,context,run,shape};
}
const field=(labelExact:string,labelPrefix:string,matchedBy:string,type:string,control='nested',ariaExact='none')=>({labelExact,labelPrefix,ariaExact,autocomplete:'none',control,type,matchedBy});
const credential=()=>({username:'123456789',lastName:'Fixture',password:'synthetic-secret'});
test('Hyatt shape evidence is finite, matches the canonical form and never fills or clicks',async()=>{
 const f=fixture();f.username.value='typed-by-human';const events:string[]=[];for(const input of [f.username,f.lastName,f.password])input.onEvent=e=>events.push(e.type);
 assert.deepEqual(await f.shape(),{trusted:true,notice:'none',username:field('one','one','label-exact','text'),lastName:field('none','one','label-prefix','text'),password:field('one','one','label-exact','password'),
  passwordInputs:'one',submit:{typeAttr:'one',effective:'one',textExact:'one',ariaExact:'none',matched:'one',disabled:false},passwordInForm:true,sameForm:true,fieldsDisabled:false,ready:true});
 // `ready` is structural: a disabled submit is reported but still safe to fill.
 f.submit.disabled=true;const disabled=await f.shape();assert.equal(disabled.submit.disabled,true);assert.equal(disabled.ready,true);
 assert.equal(await f.run('inspect'),'ready');
 assert.equal(f.submit.clicks,0);assert.deepEqual(events,[]);assert.equal(f.username.value,'typed-by-human');
 assert.doesNotMatch(JSON.stringify([await f.shape(),disabled]),/typed-by-human|Membership|Surname|Password|Sign In|hyatt\.com/);
});
test('Hyatt shape on an untrusted origin returns no form evidence; notices are classified',async()=>{
 const f=fixture();f.location.origin='https://other.example';const s=await f.shape();
 assert.equal(s.trusted,false);assert.equal(s.ready,false);assert.equal(s.username.matchedBy,'none');assert.equal(s.submit.matched,'none');
 const g=fixture();g.document.append(new Element('div',{role:'alert'},'Invalid password'));assert.equal((await g.shape()).notice,'credential-rejected');assert.equal((await g.shape()).ready,false);assert.equal(g.submit.clicks,0);
});
// Real-page variants the shared matcher must recognize, each fill clicking once.
const accepted:[string,(form:Element,document:Element)=>{username:Input;lastName:Input;password:Input;submit:Element},string,string][]=[
 ['hidden required marker; visible innerText is exact',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username *Required'));u.inner='Membership Number or Username';const username=u.append(new Input('input',{type:'text'})) as Input;
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit'},'Sign In'))};},'label-exact','label-exact'],
 ['help text without innerText falls back to a bounded prefix; password label holds a Show toggle',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username (required)'));const username=u.append(new Input('input',{type:'text'})) as Input;
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password Show'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit'},'Sign In'))};},'label-prefix','label-prefix'],
 ['for-linked labels and a default-type submit button',(form)=>{
  form.append(new Element('label',{for:'u'},'Membership Number or Username'));const username=form.append(new Input('input',{type:'email',id:'u'})) as Input;
  form.append(new Element('label',{for:'l'},'Last Name / Surname'));const lastName=form.append(new Input('input',{type:'text',id:'l'})) as Input;
  form.append(new Element('label',{for:'p'},'Password'));const password=form.append(new Input('input',{type:'password',id:'p'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({},'Sign In'))};},'label-exact','label-exact'],
 ['aria-labelledby names and an icon button named by aria-label',(form,document)=>{
  document.append(new Element('span',{id:'un'},'Membership Number or Username'));document.append(new Element('span',{id:'pw'},'Password'));
  const username=form.append(new Input('input',{type:'text','aria-labelledby':'un'})) as Input;
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const password=form.append(new Input('input',{type:'password','aria-labelledby':'pw'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit','aria-label':'Sign In'},'→'))};},'aria','aria'],
];
test('Hyatt shared matcher recognizes observable label, aria and default-submit variants and fills once',async()=>{
 for(const [label,build,usernameBy,passwordBy] of accepted){
  const f=fixture(build),s=await f.shape();
  assert.equal(s.ready,true,label);assert.equal(s.username.matchedBy,usernameBy,label);assert.equal(s.password.matchedBy,passwordBy,label);
  assert.equal(await f.run('inspect'),'ready',label);
  const secret=credential();assert.equal(await f.run('fill-submit',secret),'submitted',label);assert.equal(f.submit.clicks,1,label);
  assert.equal(f.username.value,'123456789');assert.equal(f.password.value,'synthetic-secret');assert.deepEqual(secret,{username:'',lastName:'',password:''});
 }
});
const refused:[string,(form:Element,document:Element)=>{username:Input;lastName:Input;password:Input;submit:Element}][]=[
 ['exact label and aria name identify different controls',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));const username=u.append(new Input('input',{type:'text'})) as Input;
  form.append(new Input('input',{type:'text','aria-label':'Membership Number or Username'}));
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit'},'Sign In'))};}],
 ['two canonical labels share one input',(form)=>{
  const username=form.append(new Input('input',{id:'shared',type:'text'})) as Input;
  form.append(new Element('label',{for:'shared'},'Membership Number or Username'));
  form.append(new Element('label',{for:'shared'},'Last Name / Surname'));
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName:username,password,submit:form.append(new Button({type:'submit'},'Sign In'))};}],
 ['label and aria assign two roles to one input',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));
  const username=u.append(new Input('input',{type:'text','aria-label':'Last Name / Surname'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName:username,password,submit:form.append(new Button({type:'submit'},'Sign In'))};}],
 ['two prefix labels for different usernames',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));const username=u.append(new Input('input',{type:'text'})) as Input;
  const v=form.append(new Element('label',{},'Membership Number or Username (alternate)'));v.append(new Input('input',{type:'text'}));
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit'},'Sign In'))};}],
 ['a Password-prefixed label on a text input is not a password field',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));const username=u.append(new Input('input',{type:'text'})) as Input;
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password hint'));const password=p.append(new Input('input',{type:'text'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit'},'Sign In'))};}],
 ['fields split across forms',(form,document)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));const username=u.append(new Input('input',{type:'text'})) as Input;
  const other=document.append(new Element('form'));const l=other.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'submit'},'Sign In'))};}],
 ['submit outside the form or a role=button element only',(form,document)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));const username=u.append(new Input('input',{type:'text'})) as Input;
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  form.append(new Element('div',{role:'button'},'Sign In'));
  return {username,lastName,password,submit:document.append(new Button({type:'submit'},'Sign In'))};}],
 ['a type=button control is not a submit',(form)=>{
  const u=form.append(new Element('label',{},'Membership Number or Username'));const username=u.append(new Input('input',{type:'text'})) as Input;
  const l=form.append(new Element('label',{},'Last Name / Surname'));const lastName=l.append(new Input('input',{type:'text'})) as Input;
  const p=form.append(new Element('label',{},'Password'));const password=p.append(new Input('input',{type:'password'})) as Input;
  return {username,lastName,password,submit:form.append(new Button({type:'button'},'Sign In'))};}],
];
test('Hyatt shared matcher refuses conflicts, ambiguity, wrong types, split forms and non-submit controls without filling',async()=>{
 for(const [label,build] of refused){
  const f=fixture(build),s=await f.shape();assert.equal(s.ready,false,label);
  const secret=credential();assert.equal(await f.run('fill-submit',secret),'unknown-page',label);
  assert.equal(f.submit.clicks,0,label);assert.equal(f.username.value,'',label);assert.equal(f.password.value,'',label);assert.deepEqual(secret,{username:'',lastName:'',password:''});
 }
 const conflict=await fixture(refused[0]![1]).shape();assert.equal(conflict.username.matchedBy,'conflict');assert.equal(conflict.username.labelExact,'one');assert.equal(conflict.username.ariaExact,'one');
 const typed=await fixture(refused.find(([label])=>label==='a Password-prefixed label on a text input is not a password field')![1]).shape();assert.equal(typed.password.matchedBy,'none');assert.equal(typed.password.type,'text');
});
test('Hyatt traditional form fills all three fields and submits once',async()=>{
 const f=fixture(),events:string[]=[];for(const [name,input] of [['username',f.username],['lastName',f.lastName],['password',f.password]] as const)input.onEvent=e=>events.push(name+':'+e.type);
 assert.equal(await f.run('inspect'),'ready');const credential={username:'123456789',lastName:'Fixture',password:'synthetic-secret'};
 assert.equal(await f.run('fill-submit',credential),'submitted');assert.equal(f.submit.clicks,1);assert.deepEqual(events,['username:input','username:change','lastName:input','lastName:change','password:input','password:change']);assert.deepEqual(credential,{username:'',lastName:'',password:''});
});
test('Hyatt recovery refuses noncanonical routes and ambiguous or unsafe forms',async()=>{
 const changes=[
  (f:ReturnType<typeof fixture>)=>{f.location.origin='https://other.example';},
  (f:ReturnType<typeof fixture>)=>{f.location.pathname='/en-US/member/sign-in';},
  (f:ReturnType<typeof fixture>)=>{f.location.href+='&extra=1';},
  (f:ReturnType<typeof fixture>)=>{vm.runInContext('window.top={}',f.context);},
  (f:ReturnType<typeof fixture>)=>{f.form.attrs.action='https://other.example/submit';},
  (f:ReturnType<typeof fixture>)=>{f.form.attrs.target='_blank';},
  (f:ReturnType<typeof fixture>)=>{f.password.disabled=true;},
  (f:ReturnType<typeof fixture>)=>{f.form.append(new Input('input',{type:'password'}));},
  (f:ReturnType<typeof fixture>)=>{const label=f.form.append(new Element('label',{},'Last Name / Surname'));label.append(new Input('input',{type:'text'}));},
 ];
 for(const change of changes){const f=fixture();change(f);const credential={username:'123456789',lastName:'Fixture',password:'synthetic-secret'};assert.equal(await f.run('fill-submit',credential),'unknown-page');assert.equal(f.submit.clicks,0);assert.deepEqual(credential,{username:'',lastName:'',password:''});}
});
test('Hyatt challenge and explicit rejection are classified before fill',async()=>{
 for(const [tag,attrs,text,expected] of [['input',{autocomplete:'one-time-code'},'','challenge'],['h1',{},'Access Denied','access-denied'],['div',{role:'alert'},'Invalid password','credential-rejected']] as [string,Record<string,string>,string,string][]){const f=fixture();f.document.append(new Element(tag,attrs,text));assert.equal(await f.run('fill-submit',{username:'u',lastName:'n',password:'p'}),expected);assert.equal(f.submit.clicks,0);}
});

// Post-fill submit readiness: the site may enable its own button after input.
const filledValues=(f:Fixture)=>[f.username.value,f.lastName.value,f.password.value];
test('Hyatt v4 waits for a site-enabled submit after fill and clicks it once',async()=>{
 const f=fixture();f.submit.disabled=true;
 f.password.onEvent=event=>{if(event.type==='input')f.submit.disabled=false;};
 const secret=credential();assert.equal(await f.run('fill-submit',secret),'submitted');assert.equal(f.submit.clicks,1);
 assert.deepEqual(filledValues(f),['123456789','Fixture','synthetic-secret']);assert.deepEqual(secret,{username:'',lastName:'',password:''});
 // Enabled asynchronously, after a few polls but within the bound.
 const g=fixture();g.submit.disabled=true;setTimeout(()=>{g.submit.disabled=false;},350);
 assert.equal(await g.run('fill-submit',credential()),'submitted');assert.equal(g.submit.clicks,1);
});
test('Hyatt v4 permanently disabled submit is never clicked and the values are cleared',async()=>{
 const f=fixture();f.submit.disabled=true;const started=Date.now(),secret=credential();
 assert.equal(await f.run('fill-submit',secret),'submit-unavailable');const elapsed=Date.now()-started;
 assert.ok(elapsed>=1900&&elapsed<3500,String(elapsed));assert.equal(f.submit.clicks,0);
 assert.deepEqual(filledValues(f),['','','']);assert.deepEqual(secret,{username:'',lastName:'',password:''});
});
test('Hyatt v4 refuses replacement, drift, disabling or a notice during the wait without clicking',async()=>{
 const cases:[string,(f:Fixture)=>void,string][]=[
  ['button replaced',f=>{f.submit.connected=false;f.form.append(new Button({type:'submit'},'Sign In'));},'unknown-page'],
  ['field replaced',f=>{f.password.connected=false;const label=f.form.append(new Element('label',{},'Password'));label.append(new Input('input',{type:'password'}));},'unknown-page'],
  ['value changed',f=>{f.username.value='changed-by-page';},'unknown-page'],
  ['field disabled',f=>{f.lastName.disabled=true;},'unknown-page'],
  ['form action moved',f=>{f.form.attrs.action='https://other.example/submit';},'unknown-page'],
  ['challenge appears',f=>{f.document.append(new Element('input',{autocomplete:'one-time-code'}));},'challenge'],
  ['rejection appears',f=>{f.document.append(new Element('div',{role:'alert'},'Invalid password'));},'credential-rejected'],
 ];
 for(const [label,change,expected] of cases){
  const f=fixture();f.submit.disabled=true;setTimeout(()=>{change(f);},250);
  const secret=credential();assert.equal(await f.run('fill-submit',secret),expected,label);
  assert.equal(f.submit.clicks,0,label);assert.deepEqual(secret,{username:'',lastName:'',password:''});
  for(const input of [f.username,f.lastName,f.password])if(input.isConnected&&label!=='value changed')assert.equal(input.value,'',label);
 }
});

// A late timer wake must not accept an enabled button after the wait budget.
test('Hyatt v4 never clicks when a delayed timer wakes beyond the deadline',async()=>{
 const f=fixture();f.submit.disabled=true;let clock=0;
 f.context.Date={now:()=>clock};
 f.context.setTimeout=(resolve:()=>void)=>{clock=5000;f.submit.disabled=false;resolve();};
 const secret=credential();
 assert.equal(await f.run('fill-submit',secret),'submit-unavailable');
 assert.equal(f.submit.clicks,0);assert.deepEqual(filledValues(f),['','','']);
 assert.deepEqual(secret,{username:'',lastName:'',password:''});
});
