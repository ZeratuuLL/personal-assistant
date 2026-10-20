import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,actionId} from './fixtures/hotel-primitives.js';
const href='https://www.ihg.com/hotels/us/en/reservation';

// Observed live 2026-10-13: IHG's header Sign In anchor is `href="javascript:void(0);"`
// with aria-label "Account Home" and rendered "Sign In"; the site's own handler opens
// its sign-in dialog on the same page.
test('IHG live Sign In anchor with javascript:void(0) is a selectable, clickable entry',async()=>{
 for(const value of ['javascript:void(0);','javascript:void(0)']){
  const f=primitiveFixture({provider:'ihg',href,html:`<header><a class="login-signin" href="${value}" aria-label="Account Home"><span>Sign In</span></a></header>`});try{
   const document=await f.pin();let clicks=0;f.win.document.addEventListener('click',e=>{clicks++;e.preventDefault();});
   const r=await f.execute('document.extract',{document,authority:'ihg.sign-in-entry',selectors:['a'],fields:['node']});assert.equal(r.rows.length,1,value);
   await f.execute('public.click',{document,authority:'ihg.sign-in-entry',node:r.rows[0].node,actionId:actionId(),guards:[]});assert.equal(clicks,1);
  }finally{f.close();}
 }
});

test('other javascript: and foreign hrefs on the IHG Sign In anchor stay refused',async()=>{
 for(const value of ['javascript:alert(1)','javascript:void(0);alert(1)','javascript:void(1)','https://evil.example/login','/hotels/us/en/find-hotels']){
  const f=primitiveFixture({provider:'ihg',href,html:`<header><a class="login-signin" href="${value}">Sign In</a></header>`});try{
   const r=await f.execute('document.extract',{document:await f.pin(),authority:'ihg.sign-in-entry',selectors:['a'],fields:['node']});assert.equal(r.rows.length,0,value);
  }finally{f.close();}
 }
});
