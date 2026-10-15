import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {originalProviderCases,type FixtureDriver} from './fixtures/hotel-provider-replay.js';
import {primitiveFixture,bundledPrimitiveRecords} from './fixtures/hotel-primitives.js';
import {marriottLoginShapeFields} from '../src/hotel/connector/security-registry.js';
import {bounds} from '../src/hotel/connector/contract.js';

const href='https://www.marriott.com/sign-in.mi',html='<form><input type="text"><input type="password"><button type="submit">Sign In</button></form>';
// The original 13 shape fields; N1d appends the N1a form keys after them.
const facts=marriottLoginShapeFields.slice(0,13).map(field=>`marriott.login-shape.${field}` as const);
const source=bundledPrimitiveRecords.find(r=>r.kind==='document')!.text;
const file=new URL('./marriott-recovery-page.test.ts',import.meta.url);
const names=['Marriott form shape names the first failing check without touching the page','shape retains its distinct submit, target and action policies without delaying its read'];
const property=(name:string)=>name.replace(/-([a-z])/g,(_m,c:string)=>c.toUpperCase());
function shape(observation:any){assert.equal(observation.complete,true);assert.equal(observation.facts.length,13);return Object.fromEntries(observation.facts.map((v:any)=>[property(v.id.slice('marriott.login-shape.'.length)),v.value==='true'?true:v.value==='false'?false:v.value]));}

test('N3b all 19 original Marriott read-only shape variants preserve counts first failure and synchronous capture',async t=>{
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),'b87ff6175546e8ce3b26dd6894152c9212a376226dd2624e04f6e5e846bd384a');
 let reads=0,refused=0;
 const driver:FixtureDriver={names:['marriottRecoveryPage'],dispatch(_name,args,context,_dom,original){
  if(args[1]!=='shape'){assert.equal(args[1],'inspect');return original();}
  reads++;const f=primitiveFixture({href:context.location.href,html:''});try{
   // Translate the original minimal synthetic Element fixture into native DOM.
   // Copy structural inputs only, never the source result or credential values.
   const copy=(input:any):Element=>{const el=f.win.document.createElement(input.tag);for(const [key,value]of Object.entries(input.attrs))el.setAttribute(key,String(value));if(input.hidden)el.setAttribute('hidden','');if(input.disabled)el.setAttribute('disabled','');if(input.readOnly)el.setAttribute('readonly','');if(input.textContent)el.appendChild(f.win.document.createTextNode(input.textContent));for(const child of input.children)el.appendChild(copy(child));return el;};
   for(const child of context.document.children)f.win.document.body.appendChild(copy(child));
   for(const input of f.win.document.querySelectorAll('input:not([type="submit"])'))Object.defineProperty(input,'value',{get(){assert.fail('shape cannot read credentials')},set(){assert.fail('shape cannot write credentials')}});
   for(const event of ['input','change','click','submit'])f.win.document.addEventListener(event,()=>assert.fail('shape has no effects'));
   const kernel=f.win.eval('('+source+')') as (...args:any[])=>any,base={owner:'shape-fixture',document:{kind:'document',id:'6'.repeat(32)},href:args[0],origin:'https://www.marriott.com',deadline:Date.now()+30000,maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
   const pin=kernel({...base,operation:'pin',params:{}});
   if(!pin.ok){assert.equal(pin.code,'document-changed');refused++;return {reason:'untrusted'};}
   const r=kernel({...base,operation:'document.probe',params:{facts}});assert.equal(r.ok,true);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|other.example/);return shape(r.result);
  }finally{f.close();}
 }};
 const legacy=(await originalProviderCases(file)).filter(c=>names.includes(c.name)),actual=(await originalProviderCases(file,undefined,driver)).filter(c=>names.includes(c.name));assert.deepEqual(legacy.map(c=>c.name),names);assert.deepEqual(actual.map(c=>c.name),names);
 for(let i=0;i<2;i++)await t.test(names[i]!,async child=>{await child.test('original assertions',async ctx=>{await legacy[i]!.run(ctx)});await child.test('source-shaped primitive capture',async ctx=>{await actual[i]!.run(ctx)});});assert.equal(reads,19);assert.equal(refused,1);
});

test('R2 Marriott shape is a fixed read-only recipe with exact route guards and explicit bounds',async()=>{
 for(const [provider,url]of [['marriott',href+'?private=1'],['marriott','https://www.marriott.com/'],['hilton','https://www.hilton.com/en/hilton-honors/login/']] as const){const f=primitiveFixture({provider,href:url,html});try{await assert.rejects(async()=>f.execute('document.probe',{document:await f.pin(),facts}),(e:any)=>e.code==='unauthorized-origin');}finally{f.close();}}
 const f=primitiveFixture({href,html});try{
  let clicks=0;f.win.document.addEventListener('click',()=>clicks++);const r=shape(await f.execute('document.probe',{document:await f.pin(),facts}));assert.equal(r.reason,'ready');assert.equal(clicks,0);
 }finally{f.close();}
 for(const markup of ['<section>'.repeat(66)+html+'</section>'.repeat(66),'<span></span>'.repeat(12001)+html]){const f=primitiveFixture({href,html:markup});try{const r=await f.execute('document.probe',{document:await f.pin(),facts});assert.equal(r.complete,false);assert.equal(r.limit,'nodes');assert.deepEqual(r.facts,[]);}finally{f.close();}}
});

test('R2 Marriott shape retains independent diagnostic policies without exporting private exception or label text',async()=>{
 for(const scenario of ['many','count-precedence','detached','input-submit','exception']){
  const f=primitiveFixture({href,html});try{
   const form=f.win.document.querySelector('form')!,username=f.win.document.querySelector('input')!,button=f.win.document.querySelector('button')!;
   if(scenario==='many')form.insertAdjacentHTML('afterend',html);
   if(scenario==='count-precedence'){username.setAttribute('type','email');button.setAttribute('disabled','');form.setAttribute('action','https://other.example/PRIVATE');}
   if(scenario==='detached')username.setAttribute('form','missing');
   if(scenario==='input-submit')button.outerHTML='<input type="submit" value=" Sign   In ">';
   if(scenario==='exception')Object.defineProperty(username,'readOnly',{get(){throw Error('PRIVATE_EXCEPTION')}});
   const r=await f.execute('document.probe',{document:await f.pin(),facts});const result=shape(r);assert.equal(result.reason,({many:'forms-many','count-precedence':'username-count',detached:'detached','input-submit':'ready',exception:'read-failed'} as any)[scenario]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|other.example/);
  }finally{f.close();}
 }
});

test('R2 Marriott shape reports the exact submit-label byte boundary without inventing node exhaustion',async()=>{
 for(const size of [8192,8193])for(const kind of ['button','input']){
  const f=primitiveFixture({href,html});try{
   const button=f.win.document.querySelector('button')!;
   if(kind==='button')button.textContent='x'.repeat(size);
   else button.outerHTML='<input type="submit" value="'+'x'.repeat(size)+'">';
   const r=await f.execute('document.probe',{document:await f.pin(),facts});
   if(size===8192){assert.equal(shape(r).reason,'submit-count');assert.equal(r.limit,null);}
   else{assert.equal(r.complete,false);assert.equal(r.limit,'bytes');assert.deepEqual(r.facts,[]);assert.ok(r.visitedNodes>0&&r.visitedNodes<20);}
  }finally{f.close();}
 }
});

// N1a: closed sign-in facts from the same read, the event recorder and the MAIN-world control facts.
import {transformSync} from 'esbuild';
import vm from 'node:vm';
import {marriottLoginFormFacts,marriottLoginEventFacts,validMarriottLoginControls} from '../src/hotel/recovery-protocol.js';
// Chrome receives only func.toString(): evaluate exactly that text in the page realm.
const pageModule=vm.createContext({module:{exports:{}},exports:{}});vm.runInContext(transformSync(readFileSync(new URL('../src/hotel/providers/marriott/account-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'}).code,pageModule);
const pageFunction=(name:string)=>{const text=vm.runInContext(`module.exports.${name}.toString()`,pageModule) as string;assert.doesNotMatch(text,/\b__name\b/);return text;};
const formIds=[...new Set([...marriottLoginShapeFields,...Object.keys(marriottLoginFormFacts)])].map(f=>`marriott.login-shape.${f}`),eventIds=Object.keys(marriottLoginEventFacts).map(f=>`marriott.login-event.${f}`);
const declared:Record<string,readonly string[]>={...marriottLoginFormFacts,...marriottLoginEventFacts};
function reader(f:ReturnType<typeof primitiveFixture>){
 const kernel=f.win.eval('('+source+')') as (...args:any[])=>any,base={owner:'n1a-fixture',document:{kind:'document',id:'7'.repeat(32)},href:f.win.location.href,origin:'https://www.marriott.com',maxNodes:bounds.domDefaultNodes,maxRows:bounds.documentRows,maxBytes:bounds.domExportBytes};
 assert.equal(kernel({...base,deadline:Date.now()+30000,operation:'pin',params:{}}).ok,true);
 return (ids:string[]=formIds)=>{const r=kernel({...base,deadline:Date.now()+30000,operation:'document.probe',params:{facts:ids}});assert.equal(r.ok,true,JSON.stringify(r));assert.doesNotMatch(JSON.stringify(r),/SYNTHETIC|PRIVATE/);
  const out:Record<string,string>=Object.fromEntries(r.result.facts.map((v:any)=>[v.id.replace(/^marriott\.login-(?:shape|event)\./,''),v.value]));
  for(const [k,v]of Object.entries(out))if(declared[k])assert.ok(declared[k]!.includes(v),k+'='+v);return out;};
}
const login=(form:string,extra='')=>`${extra}<form${form}><input type="text" name="userid"><input type="password" autocomplete="current-password"><button type="submit">Sign In</button></form>`;

test('N1a locked remembered username is compatible with fill and its classes stay value-free',()=>{
 for(const [attr,state] of [['readonly','readonly'],['disabled','disabled']] as const){
  const f=primitiveFixture({href,html:login('')});try{
   const user=f.win.document.querySelector('input[type="text"]') as HTMLInputElement;user.setAttribute(attr,'');user.value='SYNTHETIC_MEMBER_0042';
   const r=reader(f)();assert.equal(r.reason,'ready');assert.equal(r['username-disabled'],'true');assert.equal(r['username-state'],state);assert.equal(r['username-prefill'],'prefilled');
   assert.equal(r['password-role'],'current-password');assert.equal(r['password-fill'],'empty');assert.equal(r['submit-enabled'],'enabled');assert.equal(r['notice-class'],'none');
  }finally{f.close();}
 }
 // Locked but empty is still refused, as the fill refuses it.
 {const f=primitiveFixture({href,html:login('')});try{f.win.document.querySelector('input[type="text"]')!.setAttribute('readonly','');const r=reader(f)();assert.equal(r.reason,'field-disabled');assert.equal(r['username-prefill'],'empty');}finally{f.close();}}
 // A filled password is reported only as filled.
 {const f=primitiveFixture({href,html:login('')});try{(f.win.document.querySelector('input[type="password"]') as HTMLInputElement).value='SYNTHETIC_SECRET';assert.equal(reader(f)()['password-fill'],'filled');}finally{f.close();}}
});

test('N1a inherited disabled state, effective native method, action, target and hidden identifier classes',()=>{
 const cases:[string,string,Record<string,string>][]=[
  [login(' method="post"'),'',{'form-method':'post','effective-action':'same-origin','effective-target':'own','hidden-identifier':'absent'}],
  [login(' method="post"').replace('<button','<button formmethod="get"'),'',{'form-method':'get'}],
  [login(' method="post"').replace('<button','<button formmethod="bogus"'),'',{'form-method':'get'}],
  [login(' method="DIALOG"'),'',{'form-method':'dialog'}],
  [login(''),'',{'form-method':'get'}],
  [login(' action="/x"').replace('<button','<button formaction="https://other.example/PRIVATE"'),'',{'effective-action':'foreign',reason:'action-foreign'}],
  [login(''),'<base target="_blank">',{'effective-target':'other','target-own':'true',reason:'ready'}],
  [login(' target="_SELF"'),'',{'effective-target':'own','target-own':'false'}],
  [login('').replace('<input type="text" name="userid">','<fieldset disabled><input type="text" name="userid"></fieldset>'),'',{'username-state':'disabled',reason:'field-disabled'}],
  [login('').replace('</form>','<input type="hidden" name="userName" value="SYNTHETIC_MEMBER"></form>'),'',{'hidden-identifier':'present'}],
  [login('').replace('</form>','<input type="hidden" name="memberId" value=""></form>'),'',{'hidden-identifier':'empty'}],
  [login('').replace('</form>','<input type="hidden" name="csrf" value="PRIVATE_TOKEN"></form>'),'',{'hidden-identifier':'unknown'}],
  [login('').replace('<input type="text" name="userid">','<input type="text" name="userid" required>'),'',{'username-validity':'invalid'}],
 ];
 for(const [html,extra,expected] of cases){const f=primitiveFixture({href,html:extra+html});try{const r=reader(f)();for(const [k,v]of Object.entries(expected))assert.equal(r[k],v,html+' '+k);}finally{f.close();}}
});

test('N1a submit label source agrees with the fill resolver',async()=>{
 const inspect=pageFunction('marriottRecoveryPage');
 const cases:[string,(doc:Document)=>void,string,string,string][]=[
  ['text',()=>{},'text-content','one','ready'],
  ['aria-label over text',doc=>{const b=doc.querySelector('button')!;b.textContent='→';b.setAttribute('aria-label','Sign In');},'aria-label','one','ready'],
  ['innerText first',doc=>{const b=doc.querySelector('button')!;b.textContent='Continue';Object.defineProperty(b,'innerText',{get:()=>'Sign In'});},'inner-text','one','ready'],
  ['innerText wins over aria-label',doc=>{const b=doc.querySelector('button')!;b.setAttribute('aria-label','Sign In');Object.defineProperty(b,'innerText',{get:()=>'Continue'});},'none','none','unknown-page'],
  ['input value',doc=>{doc.querySelector('button')!.outerHTML='<input type="submit" value=" Sign  In ">';},'value','one','ready'],
 ];
 for(const [name,change,source_,count,action] of cases){const f=primitiveFixture({href,html:login('')});try{change(f.win.document);const r=reader(f)();assert.equal(r['submit-label-source'],source_,name);assert.equal(r['sign-in-submits'],count,name);
  assert.equal(await (f.win.eval('('+inspect+')') as any)(href,'inspect'),action,name);}finally{f.close();}}
});

test('N1a notices classify generic, locked, stale and changed messages without text leakage',()=>{
 const cases:[string,string][]=[
  ['<div role="alert">SYNTHETIC: We cannot log you in right now.</div>','cannot-sign-in'],
  ['<div role="alert">We can’t sign you in. SYNTHETIC</div>','cannot-sign-in'],
  ['<div role="alert">Your account has been locked. SYNTHETIC</div>','locked'],
  ['<div aria-live="assertive">Too many attempts. Try again later. SYNTHETIC</div>','rate-limited'],
  ['<div role="alert">Invalid password SYNTHETIC</div>','credential-rejected'],
  ['<div class="m-error-message">Password is required SYNTHETIC</div>','validation'],
  ['<div role="alert">SYNTHETIC something happened</div>','other-alert'],
  ['<div role="status">SYNTHETIC saved</div>','none'],
  ['<h1>Sign In</h1>','none'],
  ['<h1>Access Denied</h1>','access-denied'],
  ['<input autocomplete="one-time-code">','challenge'],
  ['<div role="alert" hidden>Invalid password SYNTHETIC</div>','none'],
  ['<div role="alert">Your account has been locked.</div><h1>Access Denied</h1>','access-denied'],
 ];
 for(const [notice,expected] of cases){const f=primitiveFixture({href,html:notice+login('')});try{assert.equal(reader(f)()['notice-class'],expected,notice);}finally{f.close();}}
 // A notice present before the fill is stale when unchanged; a new class is a change.
 const f=primitiveFixture({href,html:'<div role="alert" id="n">Invalid password SYNTHETIC</div>'+login('')});try{
  const read=reader(f);let r=read([...formIds,...eventIds]);assert.equal(r.recorder,'armed');assert.equal(r['notice-change'],'unchanged');assert.equal(r['notice-class'],'credential-rejected');
  r=read([...formIds,...eventIds]);assert.equal(r.recorder,'recording');assert.equal(r['notice-change'],'unchanged');
  f.win.document.getElementById('n')!.textContent='We cannot log you in. SYNTHETIC';r=read([...formIds,...eventIds]);assert.equal(r['notice-class'],'cannot-sign-in');assert.equal(r['notice-change'],'changed');
 }finally{f.close();}
});

test('N1a recorder reports seen, trusted or synthetic events, default cancellation, page errors and control continuity without payloads',()=>{
 const f=primitiveFixture({href,html:'<input type="text" id="outside">'+login('')});try{
  const doc=f.win.document,read=reader(f),password=doc.querySelector('input[type="password"]') as HTMLInputElement;
  let r=read(eventIds);assert.equal(r.recorder,'armed');for(const name of ['focus','beforeinput','input','change','blur','click','submit','invalid','submit-default','page-error'])assert.equal(r[name],'not-seen',name);assert.equal(r['control-continuity'],'same');
  // Events outside the password form do not count.
  doc.getElementById('outside')!.dispatchEvent(new f.win.Event('input',{bubbles:true}));assert.equal(read(eventIds).input,'not-seen');
  // The page's own handler cancels the native submission, as a site handler would.
  doc.querySelector('form')!.addEventListener('submit',event=>event.preventDefault());
  password.value='SYNTHETIC_SECRET';password.dispatchEvent(new f.win.Event('input',{bubbles:true}));password.dispatchEvent(new f.win.Event('change',{bubbles:true}));
  password.dispatchEvent(new f.win.Event('invalid'));
  doc.querySelector('button')!.click();
  r=read(eventIds);assert.equal(r.recorder,'recording');assert.equal(r.input,'synthetic');assert.equal(r.change,'synthetic');assert.equal(r.invalid,'synthetic');assert.notEqual(r.click,'not-seen');assert.notEqual(r.submit,'not-seen');
  assert.equal(r['submit-default'],'cancelled');assert.equal(r.focus,'not-seen');assert.equal(r['page-error'],'not-seen');
  f.win.dispatchEvent(new f.win.ErrorEvent('error',{message:'SYNTHETIC_ERROR'}));assert.equal(read(eventIds)['page-error'],'seen');
  // A re-rendered password control is a continuity break.
  password.replaceWith(password.cloneNode());r=read(eventIds);assert.equal(r['control-continuity'],'replaced');assert.doesNotMatch(JSON.stringify(r),/SYNTHETIC/);
 }finally{f.close();}
 // No resolvable controls: continuity is none and the read stays value-free.
 const g=primitiveFixture({href,html:'<form><input type="password"></form>'});try{assert.equal(reader(g)(eventIds)['control-continuity'],'none');}finally{g.close();}
});

test('N1a MAIN-world control facts cover delayed controlled-value registration and absent internals',()=>{
 const controls=pageFunction('marriottLoginControlsPage');
 const f=primitiveFixture({href,html:login('')});try{
  const run=()=>{const r=JSON.parse(JSON.stringify((f.win.eval('('+controls+')') as any)(href)));assert.ok(validMarriottLoginControls(r));assert.doesNotMatch(JSON.stringify(r),/SYNTHETIC/);return r;};
  // Absent internals are unknown, never "unhydrated".
  assert.deepEqual(run(),{usernameHandler:'unknown',usernameValue:'unknown',passwordHandler:'unknown',passwordValue:'unknown'});
  const user=f.win.document.querySelector('input[type="text"]') as any,password=f.win.document.querySelector('input[type="password"]') as any;
  const props={value:'',onChange(){}};password['__reactProps$n1a']=props;user['__reactEventHandlers$n1a']={defaultValue:''};
  password.value='SYNTHETIC_SECRET';
  // The site has not yet registered the programmatic value.
  assert.deepEqual(run(),{usernameHandler:'absent',usernameValue:'uncontrolled',passwordHandler:'present',passwordValue:'different'});
  // Delayed registration: the next render carries the same value.
  props.value='SYNTHETIC_SECRET';assert.equal(run().passwordValue,'equal');
  // Off-route or ambiguous forms reveal nothing.
  f.win.document.body.insertAdjacentHTML('beforeend',login(''));assert.equal(run().passwordValue,'unknown');
 }finally{f.close();}
 const g=primitiveFixture({href:'https://www.marriott.com/default.mi',html:login('')});try{assert.equal((g.win.eval('('+controls+')') as any)('https://www.marriott.com/default.mi').usernameHandler,'unknown');}finally{g.close();}
});
