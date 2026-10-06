import test from 'node:test';
import assert from 'node:assert/strict';
import {ihgHumanOwnershipKey,ihgOwnershipSessionKey,trackIhgHumanTabCreated} from '../src/hotel/providers/ihg/ownership.js';
import {performHotelAccount} from '../src/hotel/flow.js';
import {performIhgRecoveryPreflight} from '../src/hotel/providers/ihg/recovery.js';
import {ihgAccountPage,ihgAccountDocument,ihgHomeURL,type IhgAccountInspection} from '../src/hotel/providers/ihg/account-page.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import { createHotelTabs } from './fixtures/hotel-tabs.js';
import { type HotelBrowserApi, type HotelMessageListener, type HotelTab } from '../src/hotel/runtime.js';
import {hotelCapabilities,hotelProtocolVersion,ihgAccountVersion,resultMatchesRequest,validHotelRequest,type HotelAccountRequest,type HotelProgress} from '../src/hotel/protocol.js';

async function fixture(){
 const identity='synthetic-ihg-uid',expected=await hotelAccountProof('a'.repeat(64),identity);
 const check:HotelAccountRequest={source:'ihg',profile:'synthetic',action:'check',expected};
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/'}]]),created=new Set<(tab:HotelTab)=>void>(),messages=new Set<HotelMessageListener>();
 const updates:unknown[]=[],injections:Parameters<HotelBrowserApi['scripting']['executeScript']>[0][]=[],progress:HotelProgress[]=[];
 const controller=new AbortController();let next=2,reads=0,loginClicks=0;
 const hooks={document:'document-a',permission:true,permissionChoice:undefined as 'grant'|'deny'|'close'|'close-grant'|'abort'|undefined,failAnchorPrune:false,read:(_count:number):IhgAccountInspection=>({state:'authenticated',identity}),afterRead:()=>{},notify:(_event:HotelProgress)=>{}};
 const local:Record<string,unknown>={},session:Record<string,unknown>={};
 let anchorWrites=0;const area=(data:Record<string,unknown>)=>({get:async(key:string)=>structuredClone({[key]:data[key]}),set:async(value:Record<string,unknown>)=>{if(data===local&&hooks.failAnchorPrune&&(value[ihgHumanOwnershipKey] as any)?.synthetic?.version===2&&++anchorWrites>1)throw Error('PRIVATE storage failure');Object.assign(data,structuredClone(value));}});
 const api:HotelBrowserApi={
  storage:{local:area(local),session:area(session)},
  permissions:{contains:async options=>{assert.deepEqual(options,{permissions:['scripting'],origins:['https://www.ihg.com/*']});return hooks.permission;}},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{const tab={id:next++,...options};tabs.set(tab.id,tab);return {...tab};},
   update:async(id,options)=>{updates.push({id,...options});Object.assign(tabs.get(id)!,options);
    if(options.url==='chrome-extension://extension/sites.html?source=ihg'&&hooks.permissionChoice)setTimeout(()=>{
     if(hooks.permissionChoice==='close'){tabs.delete(id);return;}
     if(hooks.permissionChoice==='abort'){controller.abort();return;}
     if(hooks.permissionChoice==='close-grant')tabs.delete(id);
     hooks.permission=hooks.permissionChoice==='grant';
     if(hooks.permissionChoice==='close-grant')hooks.permission=true;
     const sender={id:'extension',tab:{...tabs.get(id)!},url:options.url,origin:'chrome-extension://extension',frameId:0,documentId:'permission-document'};
     for(const listener of messages)listener({type:'hotel-site-permission-result',source:'ihg',granted:hooks.permission},sender,()=>{});
    },0);
    return {...tabs.get(id)!};},
   get:async id=>{const tab=tabs.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return {...tab};},query:async()=>{throw Error('IHG must not enumerate user tabs');},remove:async id=>{tabs.delete(id);}},
  scripting:{executeScript:async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   injections.push(options);const documentId=hooks.document;let result:unknown;
   if(options.func===ihgAccountDocument){assert.equal(options.world,'ISOLATED');assert.equal(options.args[0],tabs.get(options.target.tabId)!.url);result='ready';}
   else{
    assert.equal(options.func,ihgAccountPage);assert.deepEqual(options.target.documentIds,[documentId]);
    assert.equal(options.args[0],tabs.get(options.target.tabId)!.url);
    if(options.args[1]==='login'){assert.equal(options.world,'ISOLATED');loginClicks++;result={state:'login-opened'};}
    // A v10 page names every signed-out reason; a bare scripted negative is the SDK-unauthorized branch.
    else{assert.equal(options.world,'MAIN');const value=hooks.read(++reads);result=value.state==='signed-out'&&!value.stage?{...value,stage:'ihg-sdk-unauthorized'}:value;hooks.afterRead();}
   }
   return [{documentId,result:result as T}];
  }},
  runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onMessage:{addListener:fn=>{messages.add(fn);},removeListener:fn=>{messages.delete(fn);}}},
 };
 return {api,local,session,check,expected,identity,tabs,created,messages,updates,injections,progress,controller,hooks,counts:()=>({reads,loginClicks}),run:(request:HotelAccountRequest=check,signal=controller.signal)=>performHotelAccount(request,api,signal,event=>{progress.push(event);hooks.notify(event);})};
}

test('IHG account support is additive and exact alongside global v17 hotel capabilities',()=>{
 assert.equal(ihgAccountVersion,15);assert.equal(hotelProtocolVersion,18);
 assert.deepEqual(hotelCapabilities,['hotel-account-v9','hotel-prices-v3','hotel-hilton-recovery-v11']);
 const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)};
 for(const source of ['ihg','hilton'])assert.equal(validHotelRequest({source,profile:'synthetic',action:'check',expected}),true);
 for(const source of [['ihg'],'IHG','marriott',null])assert.equal(validHotelRequest({source,profile:'synthetic',action:'check',expected}),false);
 assert.equal(validHotelRequest({source:'ihg',profile:'synthetic',action:'check',expected,url:'https://other.example'}),false);
});

test('interactive IHG permission setup grants once, closes its owned page and resumes the same request',async()=>{
 const f=await fixture();f.hooks.permission=false;f.hooks.permissionChoice='grant';
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});
 assert.deepEqual(f.updates.slice(0,3),[
  {id:2,url:'chrome-extension://extension/sites.html?source=ihg'},
  {id:2,active:true},
  {id:3,url:ihgHomeURL},
 ]);
 assert.deepEqual([...f.tabs.keys()],[1,3]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[3]);assert.equal(f.injections.length>0,true);
});

test('interactive IHG permission denial or setup-page close stops before provider access',async()=>{
 for(const choice of ['deny','close','close-grant'] as const){
  const f=await fixture();f.hooks.permission=false;f.hooks.permissionChoice=choice;
  const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
  assert.deepEqual(result,{result:choice==='deny'?{status:'permission-required',stage:'site-permission-denied'}:{status:'cancelled',stage:'site-permission-page-closed'},cleanupComplete:true});
  assert.equal(f.updates.some((value:any)=>value.url===ihgHomeURL),false);assert.equal(f.injections.length,0);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('cancelling an interactive IHG permission wait closes its page and never reaches the provider',async()=>{
 const f=await fixture();f.hooks.permission=false;f.hooks.permissionChoice='abort';
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'cancelled'},cleanupComplete:true});
 assert.equal(f.updates.some((value:any)=>value.url===ihgHomeURL),false);assert.equal(f.injections.length,0);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('failed IHG permission-page cleanup blocks provider access and authentication',async()=>{
 const f=await fixture();f.hooks.permission=false;f.hooks.permissionChoice='grant';
 f.api.tabs.remove=async id=>{if(id===2)throw Error('blocked');f.tabs.delete(id);};
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'cleanup-failed'},cleanupComplete:false});
 assert.equal(f.updates.some((value:any)=>value.url===ihgHomeURL),false);assert.equal(f.injections.length,0);assert.deepEqual([...f.tabs.keys()],[1,2]);
});

test('IHG check uses fixed homepage, pinned document reads, current proof and only owned cleanup',async()=>{
 const f=await fixture();assert.equal(f.injections.length,0);assert.equal(f.tabs.size,1);
 const result=await f.run();
 assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.equal(resultMatchesRequest(result.result,f.check),true);
 assert.deepEqual(f.updates,[{id:2,url:ihgHomeURL}]);assert.deepEqual(f.progress,[]);assert.deepEqual([...f.tabs.keys()],[1,2]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);assert.equal(f.created.size,0);
 assert.equal(f.injections[0]!.func,ihgAccountDocument);assert.deepEqual(f.injections[0]!.target,{tabId:2});
 for(const read of f.injections.slice(1)){assert.equal(read.target.tabId,2);if(read.func===ihgAccountPage)assert.deepEqual(read.target.documentIds,['document-a']);}
});

test('repeated IHG checks retain exactly one inactive anchor and remove each fresh probe',async()=>{
 const f=await fixture();const first=await f.run(),root=(f.local[ihgHumanOwnershipKey] as any).synthetic.root;
 assert.equal(first.result.status,'authenticated');assert.equal(root,2);assert.deepEqual([...f.tabs.keys()],[1,2]);
 const second=await f.run(f.check,new AbortController().signal);
 assert.deepEqual(second,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});
 assert.deepEqual([...f.tabs.keys()],[1,2]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);
 assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.root,root);assert.equal(f.updates.filter((value:any)=>value.url===ihgHomeURL).length,2);
});

test('an idle session anchor closes only its exact opener descendants',async()=>{
 const f=await fixture();await f.run();const child={id:20,windowId:1,openerTabId:2,url:ihgHomeURL};f.tabs.set(20,child);
 await trackIhgHumanTabCreated(f.api,child);assert.deepEqual([...f.tabs.keys()],[1,2]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);
 const unrelated={id:21,windowId:1,openerTabId:1,url:ihgHomeURL};f.tabs.set(21,unrelated);await trackIhgHumanTabCreated(f.api,unrelated);assert.equal(f.tabs.has(21),true);
});

test('an idle session anchor retries removal until Chrome reports its descendant absent',async()=>{
 const f=await fixture();await f.run();const child={id:20,windowId:1,openerTabId:2,url:ihgHomeURL};f.tabs.set(20,child);
 let removals=0;f.api.tabs.remove=async id=>{removals++;if(removals>1)f.tabs.delete(id);};
 await trackIhgHumanTabCreated(f.api,child);
 assert.equal(removals,2);assert.equal(f.tabs.has(20),false);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.overflow,false);
});

test('an idle session anchor fails closed when its descendant never disappears',async()=>{
 const f=await fixture();await f.run();const child={id:20,windowId:1,openerTabId:2,url:ihgHomeURL};f.tabs.set(20,child);
 f.api.tabs.remove=async()=>{};
 await trackIhgHumanTabCreated(f.api,child);
 assert.equal(f.tabs.has(20),true);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2,20]);assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.overflow,true);
});

test('a later IHG check repairs a same-session anchor overflow using only its recorded descendants',async()=>{
 const f=await fixture();await f.run();const child={id:20,windowId:1,openerTabId:2,url:ihgHomeURL};f.tabs.set(20,child);
 f.api.tabs.remove=async()=>{};await trackIhgHumanTabCreated(f.api,child);assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.overflow,true);
 f.api.tabs.remove=async id=>{f.tabs.delete(id);};
 const result=await f.run(f.check,new AbortController().signal);
 assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.deepEqual([...f.tabs.keys()],[1,2]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.overflow,false);
});

// v10: each signed-out inspection is two same-document reads (first + confirmation).
test('IHG check silently restores once through the observed login control',async()=>{const f=await fixture();f.hooks.read=count=>count<=2?{state:'signed-out'}:{state:'authenticated',identity:f.identity};const result=await f.run();assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.deepEqual(f.progress,[]);assert.equal(f.counts().loginClicks,1);assert.equal(f.counts().reads,4);assert.deepEqual(f.updates,[{id:2,url:ihgHomeURL},{id:2,url:ihgHomeURL}]);});

test('IHG check stops signed-out after one silent restoration attempt',async()=>{const f=await fixture();f.hooks.read=()=>({state:'signed-out'});const result=await f.run();assert.deepEqual(result,{result:{status:'signed-out',stage:'ihg-sdk-unauthorized'},cleanupComplete:true});assert.deepEqual(f.progress,[]);assert.equal(f.counts().loginClicks,1);assert.equal(f.counts().reads,4);assert.deepEqual(f.updates,[{id:2,url:ihgHomeURL}]);});

test('IHG check rejects identity drift after silent restoration returns home',async()=>{const f=await fixture();f.hooks.read=count=>count<=2?{state:'signed-out'}:count===3?{state:'authenticated',identity:f.identity}:{state:'authenticated',identity:'different-PRIVATE_UID'};const result=await f.run();assert.deepEqual(result,{result:{status:'identity-mismatch'},cleanupComplete:true});assert.equal(f.counts().loginClicks,1);assert.equal(f.counts().reads,4);assert.deepEqual(f.updates,[{id:2,url:ihgHomeURL},{id:2,url:ihgHomeURL}]);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);});

test('permission refusal, challenge and mismatch never open login or return a new proof',async()=>{
 for(const scenario of ['permission','challenge','mismatch'] as const){
  const f=await fixture(),original=structuredClone(f.expected);
  if(scenario==='permission')f.api.permissions.contains=async()=>false;
  if(scenario==='challenge')f.hooks.read=()=>({state:'access-denied'});
  if(scenario==='mismatch')f.hooks.read=()=>({state:'authenticated',identity:'different-PRIVATE_UID'});
  const result=await f.run();assert.deepEqual(result,{result:{status:scenario==='permission'?'permission-required':scenario==='challenge'?'access-denied':'identity-mismatch'},cleanupComplete:true});
  assert.deepEqual(f.expected,original);assert.deepEqual(f.progress,[]);assert.equal(f.counts().loginClicks,0);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
  if(scenario==='permission')assert.deepEqual(f.updates,[]);
 }
});

test('manual sign-in activates only the observed homepage control and detects the expected identity automatically',async()=>{
 const f=await fixture();f.hooks.read=count=>count<=2?{state:'signed-out'}:{state:'authenticated',identity:f.identity};
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.equal(f.counts().loginClicks,1);assert.deepEqual(f.progress,['login-required']);
 assert.deepEqual(f.updates,[{id:2,url:ihgHomeURL},{id:2,active:true}]);assert.deepEqual([...f.tabs.keys()],[1,2]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);
});

test('a wrong account remains bound to the original expectation while the human corrects it',async()=>{
 const f=await fixture(),original=structuredClone(f.expected);f.hooks.read=count=>({state:'authenticated',identity:count===1?'other-PRIVATE_UID':f.identity});
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'authenticated',proof:original,confirmation:null},cleanupComplete:true});assert.deepEqual(f.expected,original);assert.equal(f.counts().loginClicks,0);assert.deepEqual(f.progress,['login-required']);
});

test('attach confirmation masks opaque UID and rechecks identity before accepting the nonce',async()=>{
 for(const changed of [false,true]){
  const f=await fixture(),nonce='c'.repeat(64);
  f.hooks.read=count=>({state:'authenticated',identity:changed&&count>1?'other-PRIVATE_UID':f.identity});
  f.hooks.notify=event=>{
   assert.equal(event,'account-confirmation');const tab=[...f.tabs.values()].find(tab=>tab.url?.includes('connect.html'))!;
   const sender={id:'extension',tab,url:tab.url,origin:'chrome-extension://extension',frameId:0,documentId:'confirmation-document'};
   for(const listener of f.messages){listener({type:'hotel-confirmation-ready',nonce},sender,reply=>assert.deepEqual(reply,{source:'ihg',profile:'synthetic',member:'•••• -uid'}));listener({type:'hotel-confirmation-choice',nonce,choice:'connect'},sender,()=>{});}
  };
  const result=await f.run({source:'ihg',profile:'synthetic',action:'attach',salt:f.expected.salt,nonce});
  assert.deepEqual(result,{result:changed?{status:'identity-mismatch'}:{status:'authenticated',proof:f.expected,confirmation:nonce},cleanupComplete:true});assert.deepEqual([...f.tabs.keys()],changed?[1]:[1,2]);if(!changed)assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);assert.equal(f.messages.size,0);
 }
});

test('same-URL document replacement and pending navigation discard an otherwise valid UID',async()=>{
 for(const scenario of ['reload','navigation'] as const){
  const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
  f.hooks.afterRead=()=>{if(scenario==='reload')f.hooks.document='document-b';else f.tabs.get(id)!.pendingUrl=ihgHomeURL;};
  assert.deepEqual(await owned.inspect(id),{state:'pending',stage:scenario==='reload'?'ihg-document-replacement-repeated':'ihg-pending-navigation'});assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('IHG pinning rejects an uncommitted blank tab but safely inspects a committed parsing document',async()=>{
 {
  const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
  Object.assign(f.tabs.get(id)!,{url:'about:blank',status:'loading'});
  assert.deepEqual(await owned.inspect(id),{state:'pending',stage:'ihg-document-blank'});assert.equal(await owned.close(),true);
 }
 {
  const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg'),execute=f.api.scripting.executeScript.bind(f.api.scripting);await owned.initialize();const id=await owned.open('home');
  f.api.scripting.executeScript=async options=>options.func===ihgAccountDocument?[{documentId:'document-a',result:'loading' as any}]:execute(options as any) as any;
  assert.deepEqual(await owned.inspect(id),{state:'authenticated',identity:f.identity});assert.equal(await owned.close(),true);
 }
});

test('same-document IHG href rewrite is re-pinned and re-inspected before accepting identity',async()=>{
 const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
 f.hooks.read=count=>count===1?{state:'signed-out'}:{state:'authenticated',identity:f.identity};
 f.hooks.afterRead=()=>{if(f.counts().reads===1)f.tabs.get(id)!.url=ihgHomeURL+'?anonymous=1';};
 assert.deepEqual(await owned.inspect(id),{state:'authenticated',identity:f.identity});
 assert.equal(f.counts().reads,2);assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});

// v10 same-document confirmation of every signed-out answer (1.5s apart).
// v12: SDK identity beside the site's own visible Sign In is not a site session.
test('an SDK-only bound identity takes the one native Sign In and a persistent form is signed-out for Keychain recovery',async()=>{
 const f=await fixture();
 f.hooks.read=count=>count<=2?{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:f.identity}:{state:'signed-out',stage:'ihg-password-visible'};
 const result=await f.run();
 assert.deepEqual(result,{result:{status:'signed-out',stage:'ihg-password-visible'},cleanupComplete:true});
 assert.equal(f.counts().loginClicks,1);assert.equal(f.counts().reads,4);assert.deepEqual(f.updates,[{id:2,url:ihgHomeURL}]);assert.deepEqual(f.progress,[]);
 assert.equal(Object.hasOwn(f.local,ihgHumanOwnershipKey)&&JSON.stringify(f.local).includes('session-anchor'),false,'no anchor without a site session');
});
test('an SDK-only identity for a different account is a mismatch with no Sign In click and no identity in the result',async()=>{
 const f=await fixture();f.hooks.read=()=>({state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'other-PRIVATE_UID'});
 const result=await f.run();
 assert.deepEqual(result,{result:{status:'identity-mismatch'},cleanupComplete:true});assert.equal(f.counts().loginClicks,0);assert.equal(f.counts().reads,2);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});
test('an SDK-only negative is confirmed only by the same stage and the same registered identity',async()=>{
 for(const [second,state] of [[{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-ihg-uid'},'signed-out'],[{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'other-ihg-uid'},'pending'],[{state:'signed-out',stage:'ihg-sdk-unauthorized'},'pending']] as const){
  const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
  f.hooks.read=count=>count===1?{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-ihg-uid'}:second as IhgAccountInspection;
  const answer=await owned.inspect(id);assert.equal(answer.state,state,JSON.stringify(second));if(state==='pending')assert.deepEqual(answer,{state:'pending',stage:'ihg-signed-out-unconfirmed'});
  assert.equal(f.counts().loginClicks,0);assert.equal(await owned.close(),true);
 }
});

test('IHG signed-out needs a second same-document read with the same reason; terminal refusals keep their meaning',async()=>{
 const unconfirmed={state:'pending',stage:'ihg-signed-out-unconfirmed'};
 const cases:[string,IhgAccountInspection,unknown][]=[
  ['same reason',{state:'signed-out',stage:'ihg-sdk-unauthorized'},{state:'signed-out',stage:'ihg-sdk-unauthorized'}],
  ['different reason',{state:'signed-out',stage:'ihg-password-visible'},unconfirmed],
  ['pending',{state:'pending',stage:'ihg-sdk-missing-loading'},unconfirmed],
  ['authenticated',{state:'authenticated',identity:'synthetic-ihg-uid'},{state:'authenticated',identity:'synthetic-ihg-uid'}],
  ['access-denied',{state:'access-denied'},{state:'access-denied'}],
  ['network-error',{state:'network-error',stage:'ihg-identity-timeout'},{state:'network-error',stage:'ihg-identity-timeout'}],
  ['site-changed',{state:'site-changed',stage:'member-identity-invalid'},{state:'site-changed',stage:'member-identity-invalid'}],
 ];
 for(const [name,second,expected] of cases){
  const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
  f.hooks.read=count=>count===1?{state:'signed-out',stage:'ihg-sdk-unauthorized'}:second;
  assert.deepEqual(await owned.inspect(id),expected,name);assert.equal(f.counts().reads,2,name);assert.equal(f.counts().loginClicks,0,name);assert.equal(await owned.close(),true);
 }
 // A document replacement or URL change between the reads is never confirmation.
 for(const change of ['document','url'] as const){
  const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
  f.hooks.read=()=>({state:'signed-out',stage:'ihg-sdk-unauthorized'});
  f.hooks.afterRead=()=>{if(f.counts().reads!==1)return;if(change==='document')f.hooks.document='document-b';else setTimeout(()=>{f.tabs.get(id)!.url=ihgHomeURL+'?moved=1';},10);};
  const answer=await owned.inspect(id);assert.notEqual(answer.state,'signed-out',change);assert.equal(answer.state,'pending',change);assert.equal(await owned.close(),true);
 }
});

test('an IHG check whose SDK never loads ends with its fixed SDK stage, never signed-out and never a login click',async t=>{
 const f=await fixture();let now=1000;t.mock.method(Date,'now',()=>now);
 f.hooks.read=()=>{now+=5000;return {state:'pending',stage:'ihg-sdk-missing-complete'};};
 const result=await f.run();t.mock.restoreAll();
 assert.deepEqual(result,{result:{status:'site-changed',stage:'ihg-sdk-missing-complete'},cleanupComplete:true});assert.equal(f.counts().loginClicks,0);assert.deepEqual(f.progress,[]);
});

test('untrusted documents and unowned tabs are rejected before any IHG SDK injection',async()=>{
 const f=await fixture(),owned=createHotelTabs(f.api,f.controller.signal,'ihg');await owned.initialize();const id=await owned.open('home');
 await assert.rejects(owned.inspect(1),{reason:'site-changed'});
 f.tabs.get(id)!.url='https://other.example/';await assert.rejects(owned.inspect(id),{reason:'site-changed',stage:'origin-mismatch'});
 assert.equal(f.injections.length,0);assert.equal(await owned.close(),true);
});

test('cancelled human login is persisted before foreground handoff and retained for same-session resume',async()=>{
 const f=await fixture();f.hooks.read=()=>({state:'signed-out'});
 f.hooks.notify=()=>{const record=(f.local[ihgHumanOwnershipKey] as any).synthetic;assert.equal(record.root,2);assert.deepEqual(record.expected,f.expected);assert.equal(record.generation,f.session[ihgOwnershipSessionKey]);f.controller.abort();};
 const stopped=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(stopped,{result:{status:'cancelled'},cleanupComplete:false,humanTabRetained:true});assert.deepEqual([...f.tabs.keys()],[1,2]);assert.equal(f.created.size,0);
 // A worker's event-only tracker can retain owned descendants while no account
 // flow is active. An unrelated opener is never adopted.
 f.tabs.set(20,{id:20,windowId:1,openerTabId:2,url:ihgHomeURL});f.tabs.set(21,{id:21,windowId:1,openerTabId:1,url:ihgHomeURL});
 await trackIhgHumanTabCreated(f.api,f.tabs.get(20)!);await trackIhgHumanTabCreated(f.api,f.tabs.get(21)!);
 f.hooks.document='document-after-login';f.hooks.read=()=>({state:'authenticated',identity:f.identity});f.hooks.notify=()=>{};
 const resumed=await f.run(f.check,new AbortController().signal);
 assert.deepEqual(resumed,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.deepEqual([...f.tabs.keys()],[1,2,21]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);
 assert.equal(f.updates.filter((value:any)=>value.url===ihgHomeURL).length,2);
});

test('a challenge hands the persisted owned tab to the human and completion is detected without challenge clicks',async()=>{
 const f=await fixture();f.hooks.read=count=>count===1?{state:'access-denied',stage:'ihg-human-verification'}:{state:'authenticated',identity:f.identity};
 f.hooks.notify=()=>assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.root,2);
 const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.deepEqual(f.progress,['login-required']);assert.equal(f.counts().loginClicks,0);assert.deepEqual([...f.tabs.keys()],[1,2]);assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[2]);
});

test('browser or extension reset, missing roots and changed account expectation retain records without opening or closing tabs',async()=>{
 for(const scenario of ['reset','missing','expected'] as const){
  const f=await fixture();f.hooks.read=()=>({state:'signed-out'});f.hooks.notify=()=>f.controller.abort();
  await f.run({...f.check,action:'manual'} as HotelAccountRequest);const saved=structuredClone(f.local),updates=f.updates.length,injections=f.injections.length;
  if(scenario==='reset'){delete f.session[ihgOwnershipSessionKey];f.tabs.set(2,{id:2,windowId:1,url:'https://unrelated.example/recycled'});}
  if(scenario==='missing'){f.tabs.set(20,{id:20,windowId:1,openerTabId:2,url:ihgHomeURL});await trackIhgHumanTabCreated(f.api,f.tabs.get(20)!);f.tabs.delete(2);Object.assign(saved,structuredClone(f.local));}
  const request=scenario==='expected'?{...f.check,expected:{...f.expected,identityDigest:'f'.repeat(64)}} as HotelAccountRequest:f.check;
  const result=await f.run(request,new AbortController().signal);
  // A stale human-handoff (v1) record with a surviving ID keeps failing closed.
  assert.deepEqual(result,{result:{status:'site-changed',stage:scenario==='expected'?'ihg-ownership-context-mismatch':scenario==='reset'?'ihg-handoff-stale-live':'ihg-owned-tab-unavailable'},cleanupComplete:false,humanTabRetained:true});
  assert.deepEqual(f.local,saved);assert.equal(f.updates.length,updates);assert.equal(f.injections.length,injections);if(scenario!=='missing')assert.equal(f.tabs.has(2),true);
 }
});

test('disconnect and timeout retain the original failure; failed completed cleanup cannot acknowledge authentication',async t=>{
 for(const scenario of ['disconnect','timeout','cleanup'] as const){
  const f=await fixture();let now=1000;t.mock.method(Date,'now',()=>now);
  f.hooks.read=count=>{if(count<=2)return {state:'signed-out'};if(scenario==='timeout'){now+=16*60*1000;return {state:'pending',stage:'sdk-missing'};}return {state:'authenticated',identity:f.identity};};
  f.hooks.notify=()=>{if(scenario==='disconnect')throw Error('PRIVATE');};
  if(scenario==='cleanup')f.hooks.failAnchorPrune=true;
  const result=await f.run({...f.check,action:'manual'} as HotelAccountRequest);
  assert.deepEqual(result,{result:scenario==='timeout'?{status:'timeout',stage:'sdk-missing'}:{status:scenario==='disconnect'?'network-error':'cleanup-failed'},cleanupComplete:false,...(scenario==='cleanup'?{}:{humanTabRetained:true})});
  assert.ok((f.local[ihgHumanOwnershipKey] as any).synthetic);assert.equal(f.tabs.has(2),true);t.mock.restoreAll();
 }
});


test('confirmed absence of every same-session owned tab clears metadata; a following manual request can start normally',async()=>{
 const f=await fixture();f.hooks.read=()=>({state:'signed-out'});f.hooks.notify=()=>f.controller.abort();
 await f.run({...f.check,action:'manual'} as HotelAccountRequest);f.tabs.delete(2);
 const absent=await f.run(f.check,new AbortController().signal);
 assert.deepEqual(absent,{result:{status:'signed-out',stage:'ihg-owned-tab-unavailable'},cleanupComplete:true});assert.deepEqual(f.local[ihgHumanOwnershipKey],{});assert.deepEqual([...f.tabs.keys()],[1]);
 f.hooks.read=()=>({state:'authenticated',identity:f.identity});f.hooks.notify=()=>{};
 const next=await f.run({...f.check,action:'manual'} as HotelAccountRequest,new AbortController().signal);
 assert.deepEqual(next,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});assert.equal(f.updates.filter((v:any)=>v.url===ihgHomeURL).length,2);
});

test('confirmed absence of every stale-generation owned tab clears metadata and starts one fresh owned account tab',async()=>{
 const f=await fixture();f.hooks.read=()=>({state:'signed-out'});f.hooks.notify=()=>f.controller.abort();
 await f.run({...f.check,action:'manual'} as HotelAccountRequest);f.tabs.delete(2);delete f.session[ihgOwnershipSessionKey];
 f.hooks.read=()=>({state:'authenticated',identity:f.identity});f.hooks.notify=()=>{};
 const result=await f.run(f.check,new AbortController().signal);
 assert.deepEqual(result,{result:{status:'authenticated',proof:f.expected,confirmation:null},cleanupComplete:true});
 assert.deepEqual((f.local[ihgHumanOwnershipKey] as any).synthetic.owned,[3]);assert.deepEqual([...f.tabs.keys()],[1,3]);
 assert.equal(f.updates.filter((value:any)=>value.url===ihgHomeURL).length,2);
});

test('stale-generation cleanup refuses surviving IDs, ambiguous lookup failures and storage races',async()=>{
 for(const scenario of ['surviving','lookup','generation-race','record-race'] as const){
  const f=await fixture();f.hooks.read=()=>({state:'signed-out'});f.hooks.notify=()=>f.controller.abort();
  await f.run({...f.check,action:'manual'} as HotelAccountRequest);const saved=structuredClone(f.local),originalGet=f.api.tabs.get;delete f.session[ihgOwnershipSessionKey];
  if(scenario!=='surviving')f.tabs.delete(2);
  if(scenario==='lookup')f.api.tabs.get=async()=>{throw Error('synthetic transport failure');};
  if(scenario==='generation-race')f.api.tabs.get=async id=>{f.session[ihgOwnershipSessionKey]='f'.repeat(64);return originalGet(id);};
  if(scenario==='record-race')f.api.tabs.get=async id=>{((f.local[ihgHumanOwnershipKey] as any).synthetic).nonce='e'.repeat(64);return originalGet(id);};
  const result=await f.run(f.check,new AbortController().signal);
  const stage={surviving:'ihg-handoff-stale-live',lookup:'ihg-ownership-stale-probe-error','generation-race':'ihg-ownership-stale-changed','record-race':'ihg-ownership-stale-changed'}[scenario];
  assert.deepEqual(result,{result:{status:'site-changed',stage},cleanupComplete:false,humanTabRetained:true});
  if(scenario==='record-race')assert.equal(((f.local[ihgHumanOwnershipKey] as any).synthetic).nonce,'e'.repeat(64));
  else assert.deepEqual(f.local,saved);
 }
});

test('unknown tab API errors never establish absence or clear durable ownership',async()=>{
 const f=await fixture();f.hooks.read=()=>({state:'signed-out'});f.hooks.notify=()=>f.controller.abort();await f.run({...f.check,action:'manual'} as HotelAccountRequest);
 const saved=structuredClone(f.local);f.api.tabs.get=async()=>{throw Error('PRIVATE unavailable transport');};
 const result=await f.run(f.check,new AbortController().signal);
 assert.deepEqual(result,{result:{status:'site-changed',stage:'ihg-owned-tab-unavailable'},cleanupComplete:false,humanTabRetained:true});assert.deepEqual(f.local,saved);assert.equal(f.tabs.has(2),true);
});

// A completed check leaves a v2 session anchor on tab 2. Clearing the session
// generation models a Hotels extension reload with the anchor tab still open.
async function staleAnchor(){
 const f=await fixture();assert.equal((await f.run()).result.status,'authenticated');
 assert.equal((f.local[ihgHumanOwnershipKey] as any).synthetic.version,2);delete f.session[ihgOwnershipSessionKey];
 return {f,saved:structuredClone(f.local),tab:structuredClone(f.tabs.get(2)),updates:f.updates.length,injections:f.injections.length};
}
// The stale record is byte-unchanged, no generation is created, and the old tab
// is neither navigated, injected, closed nor modified.
function untouched(s:Awaited<ReturnType<typeof staleAnchor>>,{local=true,generation=true}={}){
 if(local)assert.deepEqual(s.f.local,s.saved);if(generation)assert.equal(s.f.session[ihgOwnershipSessionKey],undefined);
 assert.deepEqual(s.f.tabs.get(2),s.tab);
 assert.equal(s.f.updates.slice(s.updates).some((value:any)=>value.id===2),false);
 assert.equal(s.f.injections.slice(s.injections).some(value=>value.target.tabId===2),false);
}

test('a check beside a stale-generation session anchor proves the account in a fresh tab without touching the anchor',async()=>{
 const s=await staleAnchor(),result=await s.f.run(s.f.check,new AbortController().signal);
 assert.deepEqual(result,{result:{status:'authenticated',proof:s.f.expected,confirmation:null},cleanupComplete:true});
 untouched(s);assert.deepEqual([...s.f.tabs.keys()],[1,2]);
 assert.deepEqual(s.f.updates.slice(s.updates),[{id:3,url:ihgHomeURL}]);assert.ok(s.f.injections.slice(s.injections).every(value=>value.target.tabId===3));
});

test('mismatch, signed-out, cancellation and cleanup failure beside a stale anchor close only the fresh tab',async()=>{
 for(const scenario of ['mismatch','signed-out','cancel','cleanup'] as const){
  const s=await staleAnchor(),controller=new AbortController();
  if(scenario==='mismatch')s.f.hooks.read=()=>({state:'authenticated',identity:'other-PRIVATE_UID'});
  if(scenario==='signed-out')s.f.hooks.read=()=>({state:'signed-out'});
  if(scenario==='cancel')s.f.hooks.afterRead=()=>controller.abort();
  if(scenario==='cleanup')s.f.api.tabs.remove=async id=>{if(id===3)throw Error('PRIVATE blocked');s.f.tabs.delete(id);};
  const result=await s.f.run(s.f.check,controller.signal);
  const expected={mismatch:{result:{status:'identity-mismatch'},cleanupComplete:true},'signed-out':{result:{status:'signed-out',stage:'ihg-sdk-unauthorized'},cleanupComplete:true},cancel:{result:{status:'cancelled'},cleanupComplete:true},cleanup:{result:{status:'cleanup-failed'},cleanupComplete:false}}[scenario];
  assert.deepEqual(result,expected,scenario);untouched(s);assert.deepEqual([...s.f.tabs.keys()],scenario==='cleanup'?[1,2,3]:[1,2],scenario);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }
});

test('a stale anchor or generation change before proof return fails closed and closes only the fresh tab',async()=>{
 for(const scenario of ['record','generation'] as const){
  const s=await staleAnchor();
  s.f.hooks.afterRead=()=>{if(scenario==='record')(s.f.local[ihgHumanOwnershipKey] as any).synthetic.documentId='changed-document';else s.f.session[ihgOwnershipSessionKey]='e'.repeat(64);};
  const result=await s.f.run(s.f.check,new AbortController().signal);
  assert.deepEqual(result,{result:{status:'site-changed',stage:'ihg-anchor-stale-changed'},cleanupComplete:true},scenario);
  untouched(s,{local:false,generation:false});assert.deepEqual([...s.f.tabs.keys()],[1,2]);
  // The concurrent change is preserved, never reverted or replaced.
  if(scenario==='record')assert.equal((s.f.local[ihgHumanOwnershipKey] as any).synthetic.documentId,'changed-document');
  else{assert.equal(s.f.session[ihgOwnershipSessionKey],'e'.repeat(64));assert.deepEqual(s.f.local,s.saved);}
 }
});

test('stale anchors stay fail-closed outside the credential-free check with finite stages',async()=>{
 // Manual sign-in and a check that did not opt in never run beside the anchor.
 {
  const s=await staleAnchor(),result=await s.f.run({...s.f.check,action:'manual'} as HotelAccountRequest,new AbortController().signal);
  assert.deepEqual(result,{result:{status:'site-changed',stage:'ihg-anchor-stale-live'},cleanupComplete:false,humanTabRetained:true});untouched(s);assert.deepEqual([...s.f.tabs.keys()],[1,2]);
 }
 {
  const s=await staleAnchor(),owned=createHotelTabs(s.f.api,new AbortController().signal,'ihg');await owned.initialize();
  await assert.rejects(owned.openIhgAccount(s.f.check),{reason:'site-changed',stage:'ihg-anchor-stale-live'});untouched(s);assert.deepEqual([...s.f.tabs.keys()],[1,2]);
 }
 // Ambiguous lookup, a stale overflow record and a probe-time race keep the record.
 for(const scenario of ['lookup','overflow','race'] as const){
  const s=await staleAnchor(),originalGet=s.f.api.tabs.get;
  if(scenario==='lookup')s.f.api.tabs.get=async()=>{throw Error('PRIVATE transport failure');};
  if(scenario==='overflow'){(s.f.local[ihgHumanOwnershipKey] as any).synthetic.overflow=true;s.saved=structuredClone(s.f.local);}
  if(scenario==='race')s.f.api.tabs.get=async id=>{s.f.session[ihgOwnershipSessionKey]='f'.repeat(64);return originalGet(id);};
  const result=await s.f.run(s.f.check,new AbortController().signal);
  const stage={lookup:'ihg-ownership-stale-probe-error',overflow:'ihg-anchor-overflow-stale',race:'ihg-ownership-stale-changed'}[scenario];
  assert.deepEqual(result,{result:{status:'site-changed',stage},cleanupComplete:false,humanTabRetained:true},scenario);
  assert.deepEqual(s.f.local,s.saved);assert.equal(s.f.tabs.has(2),true);assert.equal(s.f.updates.length,s.updates);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }
});

// Exact continuity: a field outside nonce/generation/owned changing while the
// recorded IDs are probed must neither be snapshotted nor deleted.
test('a stale anchor changed during the existence probe fails closed on both the live and the all-absent path',async()=>{
 for(const scenario of ['live','absent'] as const){
  const s=await staleAnchor(),originalGet=s.f.api.tabs.get;if(scenario==='absent')s.f.tabs.delete(2);
  s.f.api.tabs.get=async id=>{(s.f.local[ihgHumanOwnershipKey] as any).synthetic.documentId='changed-document';return originalGet(id);};
  const result=await s.f.run(s.f.check,new AbortController().signal);
  assert.deepEqual(result,{result:{status:'site-changed',stage:'ihg-ownership-stale-changed'},cleanupComplete:false,humanTabRetained:true},scenario);
  const record=(s.f.local[ihgHumanOwnershipKey] as any).synthetic;assert.equal(record.documentId,'changed-document',scenario);assert.equal(record.nonce,(s.saved[ihgHumanOwnershipKey] as any).synthetic.nonce);
  assert.equal(s.f.session[ihgOwnershipSessionKey],undefined);assert.equal(s.f.updates.length,s.updates,scenario);assert.equal(s.f.injections.length,s.injections,scenario);
 }
});

// Credential-free recovery preflight: recovery's own opening helper beside the
// stale anchor, the selected identity verified, no login and no proof returned.
const preflight=(f:Awaited<ReturnType<typeof fixture>>)=>performIhgRecoveryPreflight({source:'ihg',profile:'synthetic',action:'inspect-ownership',expected:f.expected,target:'recovery-preflight'},f.api,new AbortController().signal);
test('IHG recovery preflight verifies the selected account in a fresh tab and leaves the stale anchor untouched',async()=>{
 const s=await staleAnchor(),answer=await preflight(s.f);
 assert.deepEqual(answer,{result:{status:'preflight',outcome:'authenticated'},cleanupComplete:true});
 untouched(s);assert.deepEqual([...s.f.tabs.keys()],[1,2]);assert.equal(s.f.counts().loginClicks,0);
 assert.doesNotMatch(JSON.stringify(answer),/aaaa|synthetic-ihg-uid/);
});
test('IHG recovery preflight reports mismatch and signed-out without login, proof or writes',async()=>{
 for(const [read,outcome] of [[()=>({state:'authenticated',identity:'other-PRIVATE_UID'}),'identity-mismatch'],[()=>({state:'signed-out'}),'signed-out']] as const){
  const s=await staleAnchor();s.f.hooks.read=read as never;const answer=await preflight(s.f);
  assert.deepEqual(answer,{result:{status:'preflight',outcome,...(outcome==='signed-out'?{stage:'ihg-sdk-unauthorized'}:{})},cleanupComplete:true},outcome);untouched(s);assert.deepEqual([...s.f.tabs.keys()],[1,2]);assert.equal(s.f.counts().loginClicks,0);
  assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
 }
});
test('IHG recovery preflight reports an SDK-only bound identity as signed-out and a different one as mismatch',async()=>{
 for(const [identity,expected] of [['synthetic-ihg-uid',{status:'preflight',outcome:'signed-out',stage:'ihg-sdk-site-inactive'}],['other-PRIVATE_UID',{status:'preflight',outcome:'identity-mismatch',stage:'ihg-sdk-site-inactive'}]] as const){
  const s=await staleAnchor();s.f.hooks.read=()=>({state:'signed-out',stage:'ihg-sdk-site-inactive',identity});const answer=await preflight(s.f);
  assert.deepEqual(answer,{result:expected,cleanupComplete:true},identity);untouched(s);assert.equal(s.f.counts().loginClicks,0);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|synthetic-ihg-uid/);
 }
});
test('IHG recovery preflight never reports authenticated when the stale anchor changes before acceptance or during cleanup',async()=>{
 {const s=await staleAnchor();s.f.hooks.afterRead=()=>{(s.f.local[ihgHumanOwnershipKey] as any).synthetic.documentId='changed-document';};
  assert.deepEqual(await preflight(s.f),{result:{status:'preflight',outcome:'site-changed',stage:'ihg-anchor-stale-changed'},cleanupComplete:true});
  untouched(s,{local:false});assert.deepEqual([...s.f.tabs.keys()],[1,2]);}
 {const s=await staleAnchor(),remove=s.f.api.tabs.remove;s.f.api.tabs.remove=async id=>{s.f.session[ihgOwnershipSessionKey]='e'.repeat(64);return remove(id);};
  assert.deepEqual(await preflight(s.f),{result:{status:'preflight',outcome:'site-changed',stage:'ihg-anchor-stale-changed'},cleanupComplete:true});
  untouched(s,{generation:false});assert.deepEqual([...s.f.tabs.keys()],[1,2]);}
});
test('IHG recovery preflight still refuses a stale handoff record without opening a tab',async()=>{
 const f=await fixture();f.hooks.read=()=>({state:'signed-out'});f.hooks.notify=()=>f.controller.abort();
 await f.run({...f.check,action:'manual'} as HotelAccountRequest);const saved=structuredClone(f.local);delete f.session[ihgOwnershipSessionKey];const created=f.tabs.size;
 const answer=await preflight(f);
 // The ownership refusal keeps its stage unless cleanup of the retained context fails first.
 assert.equal(answer.result.status,'preflight');assert.ok(['site-changed','cleanup-failed'].includes((answer.result as {outcome:string}).outcome));
 assert.deepEqual(f.local,saved);assert.equal(f.tabs.size,created);assert.equal(f.tabs.has(2),true);
});

test('a stale anchor whose every recorded tab is gone is cleared and a fresh anchor starts normally',async()=>{
 const s=await staleAnchor();s.f.tabs.delete(2);
 const result=await s.f.run(s.f.check,new AbortController().signal);
 assert.deepEqual(result,{result:{status:'authenticated',proof:s.f.expected,confirmation:null},cleanupComplete:true});
 const record=(s.f.local[ihgHumanOwnershipKey] as any).synthetic;assert.equal(record.root,3);assert.equal(record.generation,s.f.session[ihgOwnershipSessionKey]);assert.deepEqual([...s.f.tabs.keys()],[1,3]);
});
