import test from 'node:test';
import assert from 'node:assert/strict';
import {HotelTabs,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {hyattAccountPage,hyattAccountPageReasons,hyattAccountReasonStage,hyattAccountReasonStages,hyattAccountReasonRetry} from '../src/hotel/hyatt-account-page.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import {hyattAccountUrl,hyattAccountSignInUrl,hyattLoyaltyUrl} from '../src/hotel/hyatt-account-protocol.js';
import {hyattAccountInspectionStages,hyattFormProbeStage} from '../src/hotel/hyatt-bootstrap-protocol.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';

// Synthetic owned Hyatt tab: page results are scripted, no provider is reached.
const salt='a'.repeat(64),digest='b'.repeat(64);
// Per inspection: `documents` is the pinned document and `pins` the first pin's
// state ('ready' by default). A 'THROW' read result makes the reader call reject;
// `stay` keeps the tab on that URL after any overview navigation; `afterRead`
// may change the tab or replace the document once the read has returned.
interface SessionOptions {url?:string;documents?:string[];pins?:string[];stay?:string;afterRead?:(tab:HotelTab,replace:(documentId:string)=>void,count:number)=>void}
async function session(results:unknown[],options:SessionOptions={}){
 const owned=new Map<number,HotelTab>(),reads:unknown[][]=[],worlds:string[]=[],navigations:string[]=[],documents=options.documents??['doc'];
 let inspections=0,pinsThisInspection=0,replacement:string|undefined;
 const pinned=()=>documents[Math.min(Math.max(inspections-1,0),documents.length-1)]!;
 const api={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:3,type:'normal'}],update:async()=>{throw Error('must not focus');}},
  tabs:{onCreated:{addListener(){},removeListener(){}},create:async()=>{const tab={id:37,url:'about:blank',status:'complete',windowId:3};owned.set(37,tab);return {...tab};},
   update:async(id:number,change:any)=>{navigations.push(change.url);Object.assign(owned.get(id)!,change,{status:'complete'});if(change.url===hyattAccountUrl&&options.stay)owned.get(id)!.url=options.stay;return {...owned.get(id)!};},
   get:async(id:number)=>{const tab=owned.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return {...tab};},query:async()=>[...owned.values()],remove:async(id:number)=>{owned.delete(id);}},
  scripting:{executeScript:async(injection:any)=>{
   // A pin reports the current document (a replacement after the read); a read targets the pinned one.
   // Pins stay ISOLATED and untargeted (independent of the reader); only the reader runs in MAIN.
   if(injection.func===hyattNativeResultDocument){
    assert.equal(injection.world,'ISOLATED');assert.deepEqual(injection.target,{tabId:37});
    assert.deepEqual(injection.args,[owned.get(37)!.url]);const first=pinsThisInspection++===0;
    const documentId=first?pinned():replacement??pinned();worlds.push(`pin:ISOLATED:${documentId}`);
    return [{documentId,result:first?options.pins?.[inspections-1]??'ready':'ready'}];
   }
   assert.equal(injection.func,hyattAccountPage);assert.equal(injection.world,'MAIN');assert.deepEqual(Object.keys(injection.target).sort(),['documentIds','tabId']);worlds.push(`read:MAIN:${injection.target.documentIds.join(',')}`);reads.push(injection.args);const result=results.shift();if(result==='THROW')throw Error('PRIVATE scripting failure');
   options.afterRead?.(owned.get(37)!,value=>{replacement=value;},reads.length);
   return [{documentId:injection.target.documentIds[0],result}];
  }},
  runtime:{id:'extension',getURL:()=>{throw Error('no extension page');},onMessage:{addListener(){},removeListener(){}}},
 } as unknown as HotelBrowserApi;
 const tabs=new HotelTabs(api,new AbortController().signal,'hyatt');await tabs.initialize();const id=await tabs.openHyattAccount();navigations.length=0;
 if(options.url)owned.get(id)!.url=options.url;
 return {inspect:(human=false)=>{inspections++;pinsThisInspection=0;replacement=undefined;return tabs.inspectHyatt(id,{salt,identityDigest:digest},human?{human}:{});},reads,worlds,navigations,tab:()=>owned.get(id)!,setUrl:(url:string)=>{owned.get(id)!.url=url;},
  traditional:()=>tabs.navigateHyattTraditional(id,hyattTraditionalLoginUrl),close:()=>tabs.close(2000)};
}
async function inspect(result:unknown){const s=await session([result]);try{return await s.inspect();}finally{await s.close();}}

test('Hyatt inspection reads the member profile on the exact overview route and keeps page reasons as fixed pending stages',async()=>{
 // v12: an explicit stop is terminal in automatic modes; anomalies and retries stay pending.
 for(const reason of hyattAccountPageReasons)
  assert.deepEqual(await inspect({state:'context-changed',candidates:[],reason}),{state:hyattAccountReasonRetry(reason)==='stop'?'site-changed':'pending',stage:hyattAccountReasonStage(reason)},reason);
 assert.deepEqual(await inspect({state:'context-changed',candidates:[]}),{state:'pending',stage:'account-document-unrecognized'});
 assert.deepEqual(await inspect({state:'ready',candidates:[]}),{state:'pending',stage:'account-labels-missing'});
 assert.deepEqual(await inspect({state:'ready',candidates:[digest,'c'.repeat(64)]}),{state:'pending',stage:'identity-ambiguous'});
 const s=await session([{state:'ready',candidates:[digest]}]);
 try{assert.deepEqual(await s.inspect(),{state:'authenticated',proof:{salt,identityDigest:digest}});assert.deepEqual(s.reads,[[hyattAccountUrl,salt,'account']]);assert.deepEqual(s.navigations,[]);}finally{await s.close();}
});

test('Hyatt inspection runs only the profile reader in MAIN, bracketed by independent ISOLATED pins of the same document',async()=>{
 const s=await session([{state:'ready',candidates:[digest]}]);
 try{await s.inspect();assert.deepEqual(s.worlds,['pin:ISOLATED:doc','read:MAIN:doc','pin:ISOLATED:doc']);}finally{await s.close();}
 // A replacement seen only by the ISOLATED re-pin discards the MAIN read.
 const moved=await session([{state:'ready',candidates:[digest]}],{afterRead:(_tab,replace)=>replace('replacement')});
 try{assert.deepEqual(await moved.inspect(),{state:'pending',stage:'document-changing'});assert.equal(moved.worlds.at(-1),'pin:ISOLATED:replacement');}finally{await moved.close();}
});

test('Hyatt inspection keeps challenge, denial and invalid outcomes and never echoes a malformed reason',async()=>{
 for(const state of ['challenge','access-denied'] as const)assert.deepEqual(await inspect({state,candidates:[]}),{state});
 for(const result of [{state:'ready',candidates:[],reason:'pin-invalid'},{state:'context-changed',candidates:[],reason:'PRIVATE free text'}]){
  const answer=await inspect(result);assert.deepEqual(answer,{state:'site-changed',stage:'identity-invalid'});assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
 }
});

test('Hyatt signed-out needs a second explicit null read of the same document at least 1 s later',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const signedOut={state:'signed-out',candidates:[]};
 const s=await session([signedOut,signedOut,signedOut,signedOut]);
 try{
  assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'});
  t.mock.timers.tick(200);assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'},'too soon');
  t.mock.timers.tick(1000);assert.deepEqual(await s.inspect(),{state:'signed-out'});
  // Recovery inspects twice per poll: the confirmed document stays signed-out.
  assert.deepEqual(await s.inspect(),{state:'signed-out'});
 }finally{await s.close();}
 // Any other observation in between discards the first null read.
 const reset=await session([signedOut,{state:'context-changed',candidates:[],reason:'profile-body-empty'},signedOut]);
 try{await reset.inspect();t.mock.timers.tick(1500);await reset.inspect();t.mock.timers.tick(3000);assert.deepEqual(await reset.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'});}finally{await reset.close();}
 // A different document is a new first read.
 const replaced=await session([signedOut,signedOut],{documents:['first','second']});
 try{await replaced.inspect();t.mock.timers.tick(1500);assert.deepEqual(await replaced.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'});}finally{await replaced.close();}
});

test('Hyatt inspection reads the exact sign-in route in place: two nulls are signed-out, an account there is a conflict',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const signedOut={state:'signed-out',candidates:[]};
 const s=await session([signedOut,signedOut],{url:hyattAccountSignInUrl});
 try{await s.inspect();t.mock.timers.tick(1000);assert.deepEqual(await s.inspect(),{state:'signed-out'});assert.deepEqual(s.reads,[[hyattAccountSignInUrl,salt,'sign-in'],[hyattAccountSignInUrl,salt,'sign-in']]);assert.deepEqual(s.navigations,[],'the redirect is never re-navigated');}finally{await s.close();}
 const conflict=await session([{state:'context-changed',candidates:[],reason:'profile-route-conflict'}],{url:hyattAccountSignInUrl});
 try{assert.deepEqual(await conflict.inspect(),{state:'site-changed',stage:'account-profile-route-conflict'});}finally{await conflict.close();}
});

test('Hyatt inspection navigates any other Hyatt route once to the overview and never reads it',async()=>{
 for(const url of [hyattLoyaltyUrl,'https://www.hyatt.com/en-US/member/sign-in?returnUrl=PRIVATE','https://www.hyatt.com/en-US/home']){
  const s=await session([],{url});
  try{assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-navigation'});assert.deepEqual(s.navigations,[hyattAccountUrl]);assert.equal(s.reads.length,0);}finally{await s.close();}
 }
});

test('Hyatt signed-out pairs must be uninterrupted: an unready pin or an exception discards the first null',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const signedOut={state:'signed-out',candidates:[]};
 const unready=await session([signedOut,signedOut],{pins:['ready','loading','ready']});
 try{
  assert.deepEqual(await unready.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'});t.mock.timers.tick(1500);
  assert.deepEqual(await unready.inspect(),{state:'pending',stage:'document-changing'});t.mock.timers.tick(1500);
  assert.deepEqual(await unready.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'},'a new first read');
 }finally{await unready.close();}
 const thrown=await session([signedOut,'THROW',signedOut]);
 try{
  await thrown.inspect();t.mock.timers.tick(1500);await assert.rejects(thrown.inspect());t.mock.timers.tick(1500);
  assert.deepEqual(await thrown.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'},'a new first read after an exception');
 }finally{await thrown.close();}
});

test('Hyatt inspection discards a read when navigation starts, the URL changes or the document is replaced during it',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const signedOut={state:'signed-out',candidates:[]},ready={state:'ready',candidates:[digest]},changing={state:'pending',stage:'document-changing'};
 // Navigation pending after the read: neither ready nor null counts, and no navigation is made.
 const pending=await session([ready,signedOut,signedOut,signedOut],{afterRead:(tab,_replace,count)=>{if(count<=2)tab.pendingUrl='https://www.hyatt.com/en-US/elsewhere';}});
 try{
  assert.deepEqual(await pending.inspect(),changing,'ready is not authenticated');delete pending.tab().pendingUrl;
  assert.deepEqual(await pending.inspect(),changing,'null is not counted');delete pending.tab().pendingUrl;t.mock.timers.tick(1500);
  assert.deepEqual(await pending.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'},'the interrupted null was discarded');t.mock.timers.tick(1500);
  assert.deepEqual(await pending.inspect(),{state:'signed-out'});assert.deepEqual(pending.navigations,[]);
 }finally{await pending.close();}
 // The committed URL changing during the read.
 for(const result of [ready,signedOut]){
  const moved=await session([result],{afterRead:tab=>{tab.url=hyattAccountSignInUrl;}});
  try{assert.deepEqual(await moved.inspect(),changing);assert.deepEqual(moved.navigations,[]);}finally{await moved.close();}
 }
 // The document replaced at the same URL during the read.
 for(const result of [ready,signedOut]){
  const replaced=await session([result,signedOut],{afterRead:(_tab,replace,count)=>{if(count===1)replace('replacement');}});
  try{assert.deepEqual(await replaced.inspect(),changing);t.mock.timers.tick(1500);assert.deepEqual(await replaced.inspect(),{state:'pending',stage:'account-signed-out-unconfirmed'});}finally{await replaced.close();}
 }
});

test('Hyatt inspection navigates an unrecognized route at most once per phase; a new traditional-login phase allows one more',async()=>{
 const home='https://www.hyatt.com/en-US/home';
 const s=await session([],{url:home,stay:home});
 try{
  assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-navigation'});
  assert.deepEqual(await s.inspect(),{state:'site-changed',stage:'account-route-unrecognized'});assert.deepEqual(s.navigations,[hyattAccountUrl]);assert.equal(s.reads.length,0);
  // Post-submission: the traditional login navigation starts a new phase.
  await s.traditional();s.setUrl(home);
  assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-navigation'});
  assert.deepEqual(await s.inspect(),{state:'site-changed',stage:'account-route-unrecognized'});
  assert.deepEqual(s.navigations,[hyattAccountUrl,hyattTraditionalLoginUrl,hyattAccountUrl]);
 }finally{await s.close();}
});

// v12 per-document member-profile request budget, counted as reader calls.
const httpStop={state:'context-changed',candidates:[],reason:'profile-http-429'},empty={state:'context-changed',candidates:[],reason:'profile-body-empty'};
test('an explicit HTTP stop is one GET and stays terminal for that document in automatic modes',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const s=await session([httpStop,{state:'ready',candidates:[digest]}]);
 try{
  for(let poll=0;poll<80;poll++){assert.deepEqual(await s.inspect(),{state:'site-changed',stage:'account-profile-http-429'});t.mock.timers.tick(200);}
  assert.equal(s.reads.length,1,'16 s of 200 ms polls make one GET');
 }finally{await s.close();}
});
test('a response anomaly allows one more GET at least 3 s later, then stops',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const s=await session([empty,empty,{state:'ready',candidates:[digest]}]);
 try{
  assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-profile-body-empty'});
  for(let poll=0;poll<14;poll++){t.mock.timers.tick(200);assert.deepEqual(await s.inspect(),{state:'pending',stage:'account-profile-body-empty'});}
  assert.equal(s.reads.length,1,'no GET within 3 s');
  t.mock.timers.tick(300);assert.deepEqual(await s.inspect(),{state:'site-changed',stage:'account-profile-body-empty'});assert.equal(s.reads.length,2);
  for(let poll=0;poll<20;poll++){t.mock.timers.tick(200);await s.inspect();}assert.equal(s.reads.length,2,'no further GET for the document');
 }finally{await s.close();}
 // One anomaly then a ready identity still proves normally.
 const ok=await session([empty,{state:'ready',candidates:[digest]}]);
 try{await ok.inspect();t.mock.timers.tick(3000);assert.deepEqual(await ok.inspect(),{state:'authenticated',proof:{salt,identityDigest:digest}});assert.equal(ok.reads.length,2);}finally{await ok.close();}
});
test('human mode keeps waiting after a stop with zero further GETs for that document; a new verified document resets',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000_000});
 const s=await session([httpStop,{state:'ready',candidates:[digest]}],{documents:[...Array.from({length:20},()=>'a'),'b']});
 try{
  for(let poll=0;poll<20;poll++){assert.deepEqual(await s.inspect(true),{state:'pending',stage:'account-profile-http-429'});t.mock.timers.tick(350);}
  assert.equal(s.reads.length,1,'one GET for document a');
  assert.deepEqual(await s.inspect(true),{state:'authenticated',proof:{salt,identityDigest:digest}});assert.equal(s.reads.length,2,'one GET for the new document b');
  assert.deepEqual(s.worlds.filter(entry=>entry.startsWith('read:')),['read:MAIN:a','read:MAIN:b']);
 }finally{await s.close();}
});

test('every inspection stage is a fixed probe stage and the shared list matches the page reasons',()=>{
 for(const stage of [...hyattAccountReasonStages,'account-document-unrecognized','account-labels-missing','account-signed-out-unconfirmed','account-route-unrecognized'])assert.ok((hyattAccountInspectionStages as readonly string[]).includes(stage),stage);
 assert.equal(new Set(hyattAccountInspectionStages).size,hyattAccountReasonStages.length+4);
 for(const stage of hyattAccountInspectionStages)assert.equal(hyattFormProbeStage(stage),stage);
});
