import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattAccountCheck} from '../src/hotel/hyatt-account-flow.js';
import {hyattAccountUrl,hyattAccountHumanTimeoutMs,validHyattAccountRequest,hyattAccountCheckMatches,type HyattAccountManualRequest} from '../src/hotel/hyatt-account-protocol.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import {hyattAccountPage} from '../src/hotel/hyatt-account-page.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';
const proof={salt:'a'.repeat(64),identityDigest:'c'.repeat(64)};
function fixture(action:'manual-check'|'manual-attach',scenario='success'){
 const request:HyattAccountManualRequest=action==='manual-check'?{source:'hyatt',profile:'personal',action,expected:proof}:{source:'hyatt',profile:'personal',action,salt:proof.salt};
 const controller=new AbortController(),owned=new Map<number,HotelTab>(),events:string[]=[],reads:number[]=[],navigations:string[]=[],user={id:91,windowId:3,url:'https://example.invalid/private'};let next=37,shown=false,progress=0,initialReads=0;const started=Date.now(),hooks={afterProof:()=>{}};
 const api:HotelBrowserApi={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:3,type:'normal'}],update:async()=>{events.push('focus');shown=true;}},
 tabs:{onCreated:{addListener:()=>{},removeListener:()=>{}},create:async options=>{assert.equal(options.active,false);const tab={id:next++,windowId:3,url:'about:blank'};owned.set(tab.id,tab);events.push('create');return tab;},update:async(id,options)=>{const tab=owned.get(id)!;if(options.url){navigations.push(options.url);Object.assign(tab,{url:options.url});}if(options.active)events.push('show');return {...tab};},get:async id=>{
  const tab=owned.get(id);if(!tab)return undefined as unknown as HotelTab;
  if(id===37&&shown){
   if(initialReads>=2){hooks.afterProof();if(scenario==='unreadable-after-proof')return {...tab,url:undefined};if(scenario==='cancel-between')controller.abort();}
   if(scenario==='cancel')controller.abort();
   else if(scenario==='closed-throw'){owned.delete(id);throw Error('No tab');}
   else if(scenario==='closed'){owned.delete(id);return undefined as unknown as HotelTab;}
   else if(scenario==='foreign')tab.url='https://example.invalid/';
   else if(scenario==='unreadable')return {...tab,url:undefined};
   else if(scenario==='pending-grace'&&Date.now()-started<15000)return {...tab,url:undefined,pendingUrl:'https://www.hyatt.com/en-US/home'};
   else if(scenario==='home-path')tab.url='https://www.hyatt.com/en-US/home';
   else if(scenario==='home-query')tab.url='https://www.hyatt.com/?from=login';
   else if(scenario==='premature-home')tab.url='https://www.hyatt.com/';
  }return {...tab};
 },query:async()=>[user,...owned.values()],remove:async id=>{assert.notEqual(id,91);events.push('remove');if(scenario==='cleanup'&&id===37)throw Error('cleanup');owned.delete(id);}},
 scripting:{executeScript:async(options:any)=>{
  const id=options.target.tabId,documentId=`doc-${id}`;if(options.func===hyattNativeResultDocument){assert.equal(options.world,'ISOLATED');return [{documentId,result:'ready'}] as any;}
  assert.equal(options.func,hyattAccountPage);assert.equal(options.world,'MAIN');assert.deepEqual(options.args,[hyattAccountUrl,proof.salt,'account']);assert.deepEqual(options.target.documentIds,[documentId]);assert.notEqual(id,37,'Never inspect active login/challenge document');reads.push(id);if(id===38)initialReads++;
  if(scenario==='timeout'||scenario==='cancel-between'||scenario==='premature-home'&&id===38)return [{documentId,result:{state:'signed-out',candidates:[]}}] as any;
  if(['challenge','access-denied','unknown'].includes(scenario))return [{documentId,result:{state:scenario==='unknown'?'context-changed':scenario,candidates:[]}}] as any;
  const candidates=scenario==='ambiguous'?[proof.identityDigest,'d'.repeat(64)]:[scenario==='mismatch'||scenario==='fresh-mismatch'&&id===39||scenario==='unstable'&&initialReads>1?'d'.repeat(64):proof.identityDigest];
  return [{documentId,result:{state:'ready',candidates}}] as any;
 }},runtime:{id:'extension',getURL:()=>{throw Error('no extension UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}}};
 return {hooks,events,owned,reads,navigations,run:()=>performHyattAccountCheck(request,api,controller.signal,event=>{assert.equal(event,'login-required');progress++;}),progress:()=>progress};
}
async function drive(t:any,f:ReturnType<typeof fixture>){let done=false;const pending=f.run().finally(()=>{done=true;});for(let i=0;i<4000&&!done;i++){for(let j=0;j<200;j++)await Promise.resolve();if(!done)t.mock.timers.tick(250);}assert.ok(done,'manual operation has a fixed deadline');return pending;}
for(const action of ['manual-check','manual-attach'] as const)test(`Hyatt ${action} is credential-free and needs independent stable proof`,async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-10-01T00:00:00Z')});const f=fixture(action),result=await drive(t,f);
 assert.deepEqual(result,{result:{status:'authenticated',proof},cleanupComplete:true});assert.equal(f.progress(),1);assert.equal(f.events.filter(v=>v==='show').length,1);assert.equal(f.events.filter(v=>v==='focus').length,1);assert.equal(f.events.filter(v=>v==='create').length,3);assert.equal(f.reads.filter(v=>v===37).length,0);assert.equal(f.reads.filter(v=>v===38).length,2);assert.equal(f.reads.filter(v=>v===39).length,2);assert.deepEqual(f.navigations,[hyattTraditionalLoginUrl,hyattAccountUrl,hyattAccountUrl]);assert.equal(f.owned.size,0);
});
for(const [scenario,status] of [['timeout','timeout'],['challenge','challenge'],['access-denied','access-denied'],['unknown','site-changed'],['cancel','cancelled'],['cancel-between','cancelled'],['closed','cancelled'],['closed-throw','cancelled'],['foreign','site-changed'],['ambiguous','site-changed'],['mismatch','identity-mismatch'],['fresh-mismatch','identity-mismatch'],['cleanup','cleanup-failed']] as const)test(`Hyatt manual ${scenario} cannot publish successful proof`,async t=>{
 const started=Date.parse('2026-10-01T00:00:00Z');t.mock.timers.enable({apis:['Date','setTimeout'],now:started});const f=fixture('manual-check',scenario),result=await drive(t,f);assert.equal(result.result.status,status);assert.equal(result.cleanupComplete,scenario!=='cleanup');assert.ok(Date.now()-started<=hyattAccountHumanTimeoutMs+10000);assert.equal(f.progress(),1);assert.equal(f.events.filter(v=>v==='show').length,1);assert.equal(f.navigations.filter(v=>v===hyattTraditionalLoginUrl).length,1);if(['challenge','access-denied','unknown'].includes(scenario))assert.equal(f.events.filter(v=>v==='create').length,2);if(scenario==='timeout')assert.equal(f.events.filter(v=>v==='create').length,13);
});
test('Hyatt manual first identity cannot drift between observations',async t=>{t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const f=fixture('manual-attach','unstable');assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'identity-unstable'},cleanupComplete:true});});
test('Hyatt manual protocol rejects extra fields and mismatched proof',()=>{
 for(const action of ['manual-check','manual-attach']){const request=action==='manual-check'?{source:'hyatt',profile:'personal',action,expected:proof}:{source:'hyatt',profile:'personal',action,salt:proof.salt};assert.equal(validHyattAccountRequest(request),true);for(const extra of [{credential:{username:'x',password:'y'}},{url:'https://example.invalid'},{timeout:1}])assert.equal(validHyattAccountRequest({...request,...extra}),false);assert.equal(hyattAccountCheckMatches({status:'authenticated',proof:{...proof,salt:'d'.repeat(64)}},request as HyattAccountManualRequest),false);}
});

for(const scenario of ['home-path','home-query','premature-home','pending-grace'])test(`Hyatt manual ${scenario} uses independent proof without active-tab navigation`,async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const f=fixture('manual-check',scenario),answer=await drive(t,f);assert.deepEqual(answer,{result:{status:'authenticated',proof},cleanupComplete:true});assert.equal(f.navigations.filter(v=>v!==hyattAccountUrl).length,1);assert.equal(f.events.filter(v=>v==='create').length,scenario==='premature-home'?4:3);
});
test('Hyatt unreadable human URL fails with actionable stage after finite navigation grace',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const f=fixture('manual-check','unreadable');assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'manual-url-unavailable'},cleanupComplete:true});assert.ok(Date.now()>=30000&&Date.now()<45000);assert.equal(f.events.filter(v=>v==='create').length,1);
});
test('Hyatt reserves a full fresh proof and cleanup budget immediately before dispatch',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const f=fixture('manual-check');let advanced=false;f.hooks.afterProof=()=>{if(!advanced){advanced=true;t.mock.timers.tick(hyattAccountHumanTimeoutMs-79000-Date.now());}};
 assert.deepEqual(await drive(t,f),{result:{status:'timeout'},cleanupComplete:true});assert.equal(f.events.filter(v=>v==='create').length,2);
});

test('Hyatt unreadable human tab after initial proof cannot dispatch fresh verification',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:0});const f=fixture('manual-check','unreadable-after-proof');assert.deepEqual(await drive(t,f),{result:{status:'site-changed',stage:'manual-url-unavailable'},cleanupComplete:true});assert.equal(f.events.filter(v=>v==='create').length,2);
});
