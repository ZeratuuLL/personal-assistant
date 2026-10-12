import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture} from './fixtures/hotel-primitives.js';

const endpoint='https://www.hilton.com/en/auth2/api/guest/login/fixture/';
test('R2 Hilton login observer preserves exact embedded denial codes without exporting response or request data',async()=>{
 for(const code of [403,429,'403','429',401,'429 ',null,[429],{private:'429'}]){
  const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});try{
   f.win.fetch=async()=>new Response(JSON.stringify({errors:[{message:'PRIVATE_MESSAGE',extensions:{code}}],status:'CONTINUE',data:{userInfo:{hhonorsNumber:'123456789'}}}),{headers:{'content-type':'application/json'}});
   const observer=await f.execute('network.observe',{document:await f.pin(),endpoint:'hilton.login-observer',durationMs:2000});
   await f.win.fetch(endpoint,{method:'POST',body:'PRIVATE_CREDENTIAL'});
   let r:any;for(let i=0;i<30;i++){await new Promise(resolve=>setTimeout(resolve,2));r=await f.execute('network.read',{observer:observer.observer});if(r.facts.some((v:any)=>v.id==='login.observation'&&['denied','accepted'].includes(v.value)))break;}
   assert.equal(r.facts.find((v:any)=>v.id==='login.observation').value,[403,429,'403','429'].includes(code as any)?'denied':'accepted');
   assert.doesNotMatch(JSON.stringify(r),/PRIVATE|123456789/);await f.execute('network.stop',{observer:observer.observer});
  }finally{f.close();}
 }
});

test('R2 embedded denial cannot add a new network observation origin path method or redirect authority',async()=>{
 for(const [url,method,redirected]of [[endpoint+'?private=1','POST',false],[endpoint.replace('www.hilton.com','evil.example'),'POST',false],[endpoint,'GET',false],[endpoint,'POST',true]] as const){
  const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});try{
   f.win.fetch=async()=>{const r=new Response(JSON.stringify({errors:[{extensions:{code:429}}]}),{headers:{'content-type':'application/json'}});if(redirected)Object.defineProperty(r,'redirected',{value:true});return r;};
   const observer=await f.execute('network.observe',{document:await f.pin(),endpoint:'hilton.login-observer',durationMs:2000});await f.win.fetch(url,{method});await new Promise(resolve=>setTimeout(resolve,10));const r=await f.execute('network.read',{observer:observer.observer});assert.ok(!r.facts.some((v:any)=>v.value==='denied'));assert.equal(r.facts.find((v:any)=>v.id==='login.request-count').value,redirected?1:0);await f.execute('network.stop',{observer:observer.observer});
  }finally{f.close();}
 }
});
