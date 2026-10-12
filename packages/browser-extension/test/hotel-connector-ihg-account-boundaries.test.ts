import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,salt,actionId} from './fixtures/hotel-primitives.js';
const href='https://www.ihg.com/hotels/us/en/reservation';
const fixture=(html='')=>primitiveFixture({provider:'ihg',href,html});

test('R2 IHG account observation preserves finite method categories without invoking unregistered getters',async()=>{
 for(const method of [undefined,null,42,'PRIVATE_METHOD',{}]){
  const f=fixture();try{(f.win as any).gigya={accounts:{getAccountInfo:method}};const r=await f.execute('sdk.read',{document:await f.pin(),operation:'ihg.account',salt});assert.equal(r.facts.find((v:any)=>v.id==='sdk.method-before-kind').value,method===undefined?'absent':method===null?'null':'other');assert.deepEqual(r.public,[]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE_METHOD/);}finally{f.close();}
 }
 for(const site of ['sdk','accounts','method','uid']){
  const f=fixture('<header><a class="login-signout">Sign Out</a></header>');try{
   const trap=()=>assert.fail('unregistered getter '+site),response={errorCode:0,isRegistered:true};let calls=0;
   const accounts={getAccountInfo({callback}:any){calls++;callback(response)}};const sdk={accounts};
   if(site==='sdk')Object.defineProperty(f.win,'gigya',{get:trap});else{(f.win as any).gigya=sdk;if(site==='accounts')Object.defineProperty(sdk,'accounts',{get:trap});if(site==='method')Object.defineProperty(accounts,'getAccountInfo',{get:trap});if(site==='uid')Object.defineProperty(response,'UID',{get:trap});}
   const r=await f.execute('sdk.read',{document:await f.pin(),operation:'ihg.account',salt});assert.equal(calls,site==='uid'?1:0);assert.ok(r.identities.every((i:any)=>i.digest===null));assert.deepEqual(r.public,[]);
  }finally{f.close();}
 }
});

test('R2 IHG fixed header classification cannot export names or grant other routes SDK or click authority',async()=>{
 const f=fixture('<header><a class="login-signin" aria-label="Account Home"><span>Sign in</span><span hidden>PRIVATE Jane</span></a></header>');try{
  Object.defineProperty(f.win,'gigya',{get(){assert.fail('header probe cannot read SDK')}});
  const hidden=f.win.document.querySelector('[hidden]')!.firstChild!;Object.defineProperty(hidden,'nodeValue',{get(){assert.fail('hidden private name cannot be read')}});
  const r=await f.execute('document.probe',{document:await f.pin(),facts:['ihg.header']});assert.deepEqual(r.facts,[{id:'ihg.header',value:'fallback'}]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|Jane|Account Home/);
 }finally{f.close();}
 for(const [provider,url]of [['ihg','https://www.ihg.com/'],['hilton','https://www.hilton.com/en/hilton-honors/login/'],['marriott','https://www.marriott.com/']] as const){const f=primitiveFixture({provider,href:url,html:'<header><a class="login-signout">Sign Out</a></header>'});try{await assert.rejects(f.execute('document.probe',{document:await f.pin(),facts:['ihg.header']}),(e:any)=>e.code==='unauthorized-origin');}finally{f.close();}}
});

test('R2 IHG native sign-in handles preserve disabled state node identity and frozen ancestry bounds',async()=>{
 for(const changed of ['disabled','aria','replace','form','target']){
  const f=fixture('<header><a class="login-signin">Sign In</a></header>');try{
   const document=await f.pin();let clicks=0;f.win.document.addEventListener('click',()=>clicks++);
   const r=await f.execute('document.extract',{document,authority:'ihg.sign-in-entry',selectors:['a'],fields:['node']});assert.equal(r.rows.length,1);
   const a=f.win.document.querySelector('a')!;if(changed==='disabled')a.setAttribute('disabled','');if(changed==='aria')a.setAttribute('aria-disabled','true');if(changed==='replace')a.outerHTML=a.outerHTML;if(changed==='form')a.setAttribute('form','private');if(changed==='target')a.setAttribute('target','_blank');
   await assert.rejects(f.execute('public.click',{document,authority:'ihg.sign-in-entry',node:r.rows[0].node,actionId:actionId(),guards:[]}),(e:any)=>e.code===(changed==='replace'?'node-replaced':'unauthorized-action'));assert.equal(clicks,0);
  }finally{f.close();}
 }
 const f=fixture('<header><a class="login-signin" aria-label="Account Home">'+'<span>'.repeat(66)+'Sign in'+'</span>'.repeat(66)+'</a></header>');try{const r=await f.execute('document.probe',{document:await f.pin(),facts:['ihg.header']});assert.equal(r.complete,false);assert.equal(r.limit,'nodes');assert.deepEqual(r.facts,[]);}finally{f.close();}
});

test('R2 IHG missing accounts and negative surfaces never read conditional document readiness',async()=>{
 for(const kind of ['accounts','password','refusal']){
  const f=fixture(kind==='password'?'<input type="password">':kind==='refusal'?'<h1>Access Denied</h1>':'');try{
   const document=await f.pin();(f.win as any).gigya={accounts:{}};let reads=0;Object.defineProperty(f.win.document,'readyState',{get(){reads++;throw Error('PRIVATE_READY')}});
   const r=await f.execute('sdk.read',{document,operation:'ihg.account',salt});assert.equal(reads,0);assert.ok(!r.facts.some((v:any)=>v.id==='document.ready'));assert.equal(r.complete,true);
  }finally{f.close();}
 }
});
