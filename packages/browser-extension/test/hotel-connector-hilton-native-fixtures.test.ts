import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {type FixtureDriver,originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,salt} from './fixtures/hotel-primitives.js';
const base=new URL('./',import.meta.url);
const inventory=JSON.parse(readFileSync(new URL('fixtures/hotel-provider-inventory.json',base),'utf8')).browser;
const native:any={},records:any[]=[];let manualOptions:any;let directOnly=false;
const answer=(state:string,stage?:string)=>({inspection:{state,...(stage?{stage}:{})},attempted:false});
function bridge(options:any,context:any){
 const dom=new JSDOM('<!doctype html><html><head></head><body></body></html>',{url:context.location.origin+context.location.pathname,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,d=w.document;
 w.HTMLElement.prototype.getClientRects=function(){return this.hasAttribute('data-unlaid')?[]:[{width:1,height:1}] as any};
 d.title=options.title??'Synthetic Hilton Login';
 const add=(tag:string,type?:string,text?:string,shown=true,hidden=false)=>{const el=d.createElement(tag);if(type)el.setAttribute('type',type);if(text!==undefined)el.textContent=text;if(!shown)el.setAttribute('data-unlaid','');if(hidden)el.style.visibility='hidden';return el};
 if(options.heading)d.body.append(add('h1',undefined,options.heading,options.headingShown!==false,options.headingHidden));
 if(options.form){const x=options.form,root=x.form===false?d.body:add('form');if(root!==d.body)d.body.append(root);if(x.password!==false)root.append(add('input','password',undefined,x.passwordShown!==false,x.passwordHidden));if(x.identifier!==false)root.append(add('input','text',undefined,x.identifierShown!==false,x.identifierHidden));if(x.button!==false)root.append(add(x.submit?'input':'button',x.submit?'submit':undefined,x.buttonText??'Sign in',x.buttonShown!==false,x.buttonHidden));}
 Object.defineProperty(d,'cookie',Object.getOwnPropertyDescriptor(context.document,'cookie')!);
 Object.defineProperty(w,'authClient',Object.getOwnPropertyDescriptor(context.window,'authClient')!);
 for(const key of ['localStorage','sessionStorage'])Object.defineProperty(w,key,Object.getOwnPropertyDescriptor(context,key)!);
 let nativeValues=0;const property=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value')!;Object.defineProperty(w.HTMLInputElement.prototype,'value',{...property,get(){nativeValues++;throw Error('PRIVATE forbidden value')}});
 const f=attachPrimitiveFixture(dom,{provider:'hilton'});f.win.fetch=context.fetch;
 return {...f,values:()=>nativeValues};
}
const driver:FixtureDriver={names:['hiltonNativeAccount'],async dispatch(_name,args,context,_dom,_original,input){
 const options=input?.binding==='native-inspect'?input.args[0]??{}:manualOptions??{},record:any={options,application:args[0],result:undefined,error:undefined};records.push(record);
 if(!['auth','guests','search'].includes(args[0]))return answer('site-changed','native-config-unsupported');
 const f=bridge(options,context);
 try{const doc=await f.pin();record.result=await f.execute('sdk.read',{document:doc,operation:'hilton.native-metadata',salt});const r=record.result;assert.equal(r.complete,true);assert.deepEqual(r.public,[]);assert.deepEqual(r.identities,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|123456789|webGuestMetadata|wso2AuthToken/);assert.equal(f.values(),0);
 const fact=(id:string)=>r.facts.find((v:any)=>v.id===id)?.value;if(directOnly)return {observation:r};
 if(fact('reference-page.present')==='true'||fact('page.refusal')==='true'||fact('page.challenge')==='true')return answer('access-denied');
 const envelope=fact('metadata.envelope'),legacy=fact('metadata.authentication-present')==='true'||fact('metadata.wso2-present')==='true';
 if(['invalid','over-limit','error'].includes(envelope))return answer('site-changed','native-metadata-invalid');if(envelope==='absent')return legacy?answer('site-changed','native-legacy-unsupported'):answer('pending','native-session-missing');
 if(!legacy&&fact('metadata.corporate')==='false'&&['app','tempLogin'].includes(fact('metadata.token-kind'))&&fact('metadata.negative-form')==='true')return answer('signed-out');
 if(fact('metadata.token-kind')!=='user'||fact('metadata.corporate')==='true'||fact('metadata.guest-valid')!=='true')return answer('site-changed','native-session-unsupported');
 assert.fail('Selected no-request source callback unexpectedly reached valid request preflight');
 }catch(e:any){if(e.code==='unauthorized-origin'){record.error=e.code;return answer('site-changed',context.location.origin==='https://www.hilton.com'?'native-session-unsupported':'origin-mismatch')}throw e}finally{assert.equal(f.values(),0);f.close()}
}};
const file=new URL('hotel-native-account.test.ts',base);const cases=await originalProviderCases(file,{names:['environment','user','cookie','memberId','guestId'],into:native},driver);
const wanted=[6,7,9,10,11];
test('every original Hilton native no-request preflight callback uses fresh actual SDK metadata facts',async t=>{
 const witness=inventory['hotel-native-account.test.ts'];assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),witness.sha256);assert.deepEqual(cases.map(c=>c.name),witness.cases.map((c:any)=>c.name));
 for(const index of wanted){const before=records.length;await t.test(index+' '+cases[index]!.name,async ctx=>{await cases[index]!.run(ctx)});assert.equal(records.length-before,({6:14,7:7,9:12,10:47,11:17}as Record<number,number>)[index]);}
});
test('original positive metadata and hidden-refusal inputs produce exact value-free preflight without a request',async()=>{
 directOnly=true;
 try{for(const options of [{},{heading:'Access Denied',headingShown:false},{heading:'Verify your identity',headingHidden:true},{heading:'Learn about Access Denied errors'},...[native.guestId,123456789,'9'.repeat(32),Number.MAX_SAFE_INTEGER].map(id=>({meta:{...native.user,guestId:id}}))]){
  manualOptions=options;const env=native.environment(options),result=await env.invoke();env.assertPassive();assert.equal(env.requests.length,0);assert.equal(env.counts().cookieReads,1);const r=result.observation;assert.ok(r);const fact=(id:string)=>r.facts.find((v:any)=>v.id===id)?.value;assert.equal(fact('metadata.envelope'),'valid');assert.equal(fact('metadata.token-kind'),'user');assert.equal(fact('metadata.guest-valid'),'true');assert.equal(fact('metadata.negative-form'),undefined);assert.equal(fact('page.refusal'),'false');assert.equal(fact('page.challenge'),'false');
 }}finally{directOnly=false;manualOptions=undefined}
});
test('original search-route no-request metadata variants are captured afresh',async()=>{
 for(const options of [{application:'search',pathname:'/en/search/',rawCookie:''},{application:'search',pathname:'/en/search/',meta:{...native.user,webGuestTokenType:'app'},form:{}},{application:'search',pathname:'/en/search/',heading:'Access Denied',cookieErrorAt:1}]){manualOptions=options;const env=native.environment(options),result=await env.invoke();env.assertPassive();assert.equal(env.requests.length,0);assert.equal(env.counts().cookieReads,options.cookieErrorAt?0:1);assert.equal(result.attempted,false);assert.equal(result.inspection.state,options.rawCookie===''?'pending':options.heading?'access-denied':'site-changed')}
 manualOptions=undefined;
});

test('fresh original native catalog cookie mutation preserves actual before and after identity evidence',async()=>{
 const filename='hotel-native-catalog.test.ts',file=new URL(filename,base),bound:any={},cases=await originalProviderCases(file,{names:['fixture'],into:bound});
 assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),inventory[filename].sha256);assert.deepEqual(cases.map(c=>c.name),inventory[filename].cases.map((c:any)=>c.name));assert.equal(cases[7]!.name,'session continuity change discards catalog');
 for(const afterIdentity of [false,true]){
  const original=bound.fixture({afterIdentity}),context=original.sandbox,dom=new JSDOM('<main></main>',{url:context.location.href,runScripts:'outside-only'}),f=attachPrimitiveFixture(dom,{provider:'hilton'});
  // The source's fetch closes over this exact original own-data document object.
  // Delegate each primitive cookie read to it; no copied metadata snapshot.
  let cookieReads=0;Object.defineProperty(f.win.document,'cookie',{get(){cookieReads++;const d=Object.getOwnPropertyDescriptor(context.document,'cookie');assert.ok(d&&Object.hasOwn(d,'value'));return d.value},set(){assert.fail('No cookie writes')}});
  // Original catalog config is ordinary own data; put those exact fields into
  // the browser realm without changing getter or prototype test scenarios.
  const env=Object.getOwnPropertyDescriptor(context,'__ENV');assert.ok(env&&Object.hasOwn(env,'value'));assert.ok(Object.values(Object.getOwnPropertyDescriptors(env.value)).every((d:any)=>Object.hasOwn(d,'value')));assert.equal(Object.getPrototypeOf(env.value),Object.prototype);const sameRealm=f.win.Object.create(f.win.Object.prototype);Object.defineProperties(sameRealm,Object.getOwnPropertyDescriptors(env.value));Object.defineProperty(f.win,'__ENV',{value:sameRealm});
  f.win.fetch=context.fetch;
  try{const r=await f.execute('fetch.read',{document:await f.pin(),endpoint:'hilton.catalog',input:{address:'Miami, FL, United States',language:'en',placeId:null,queryLimit:150},salt});assert.equal(r.complete,true);assert.equal(original.calls.length,1);assert.equal(cookieReads,2);assert.doesNotMatch(JSON.stringify(r),/"12345"|"67890"|private-guest-data|secretUndatedAmount|private-payment-data/);
   const fact=(id:string)=>r.facts.find((v:any)=>v.id===id)?.value;assert.equal(fact('metadata.before-after-equal'),afterIdentity?'different':'equal');assert.equal(fact('metadata.user-token'),'true');assert.equal(fact('metadata.non-corporate'),'true');
   const identity=r.identities.find((v:any)=>v.id==='hilton.metadata');assert.ok(identity);assert.equal(identity.shape,afterIdentity?'conflict':'valid');assert.equal(identity.digest,afterIdentity?null:createHash('sha256').update(salt+'\0'+'12345').digest('hex'));assert.equal(r.public.find((v:any)=>v.path.at(-1)==='ctyhocn')?.value,'MIABVHX');
  }finally{f.close()}
 }
});

test('fresh native preflight adapter accounts for all source invocations without claiming local rejects as SDK reads',()=>{
 assert.equal(records.length,108);assert.equal(records.filter(r=>r.result).length,87);assert.equal(records.filter(r=>r.error==='unauthorized-origin').length,7);assert.equal(records.filter(r=>!r.result&&!r.error).length,14);
});
