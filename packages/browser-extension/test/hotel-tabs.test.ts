import test from 'node:test';
import assert from 'node:assert/strict';
import {hiltonNativeAccount,hiltonNativeConfig,type HiltonNativeResult} from '../src/hotel/native-account.js';
import {hiltonPage,hiltonLoginShape,hiltonDocumentComplete,type HiltonInspection,type HiltonLoginShapeEvidence} from '../src/hotel/page.js';
import {HotelTabs,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';

function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/',windowId:1}]]);
 const created=new Set<(tab:HotelTab)=>void>();let next=2;
 const injections:{tabId:number;documentIds?:string[]}[]=[];
 const api:HotelBrowserApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{const tab={id:next++,...options};tabs.set(tab.id,tab);for(const fn of created)fn(tab);return tab;},
   update:async(id,options)=>{const tab=tabs.get(id);if(!tab)throw Error('No tab');Object.assign(tab,options);return tab;},
   query:async()=>[...tabs.values()],get:async id=>{const tab=tabs.get(id);if(!tab)throw Error('No tab');return {...tab};},remove:async id=>{tabs.delete(id);}},
  scripting:{executeScript:async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{injections.push(options.target);return [{documentId:'document-a',result:(options.world==='MAIN'?{state:'authenticated',identity:'12345678'}:'ready') as T}];}},
  runtime:{id:'extension',getURL:file=>'chrome-extension://extension/'+file,onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,tabs,created,injections,own:()=>new HotelTabs(api,new AbortController().signal)};
}
test('hotel permission checks precede page creation',async()=>{
 const f=fixture(),owned=f.own();f.api.permissions.contains=async()=>false;
 await assert.rejects(owned.initialize(),{reason:'permission-required'});assert.equal(await owned.close(),true);assert.equal(f.tabs.size,1);
});
test('Marriott recovery owns an inactive blank tab before one fixed login navigation',async()=>{
 const f=fixture(),creates:unknown[]=[],updates:unknown[]=[],create=f.api.tabs.create,update=f.api.tabs.update;
 f.api.windows.update=async()=>{throw Error('must not focus');};
 f.api.tabs.create=async options=>{creates.push(options);return create(options);};
 f.api.tabs.update=async(id,options)=>{updates.push({id,...options});return update(id,options);};
 const owned=new HotelTabs(f.api,new AbortController().signal,'marriott');await owned.initialize();const root=await owned.openMarriottLogin();
 assert.deepEqual(creates,[{windowId:1,url:'about:blank',active:false}]);
 assert.deepEqual(updates,[{id:root,url:'https://www.marriott.com/sign-in.mi'}]);
 assert.equal(f.tabs.get(root)?.active,false);assert.equal(f.tabs.get(root)?.url,'https://www.marriott.com/sign-in.mi');
 assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('Hilton can use an owned minimized unfocused window whose active tab is removed at cleanup',async()=>{
 const f=fixture();let options:unknown,removed=0;
 f.api.windows.create=async value=>{options=value;const tab={id:2,windowId:2,url:'about:blank',active:true};f.tabs.set(2,tab);return {id:2,type:'normal',focused:false,state:'minimized',tabs:[tab]};};
 f.api.windows.remove=async id=>{assert.equal(id,2);removed++;for(const [tabId,tab] of f.tabs)if(tab.windowId===id)f.tabs.delete(tabId);};
 const owned=new HotelTabs(f.api,new AbortController().signal,'hilton',false,undefined,'minimized');await owned.initialize();const root=await owned.open('home');assert.equal(root,2);
 assert.deepEqual(options,{url:'about:blank',focused:false,state:'minimized',type:'normal'});assert.equal(f.tabs.get(1)?.url,'https://unrelated.example/');
 assert.equal(await owned.close(),true);assert.equal(removed,1);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('Hilton default mode uses one inactive owned tab without creating or focusing a window',async()=>{
 const f=fixture();let windowCreated=false;
 f.api.windows.create=async()=>{windowCreated=true;throw Error('must not create a search window');};
 f.api.windows.remove=async()=>{throw Error('must not remove an unrelated window');};
 const owned=new HotelTabs(f.api,new AbortController().signal);await owned.initialize();const root=await owned.open('home');
 assert.equal(windowCreated,false);assert.equal(root,2);assert.equal(f.tabs.get(root)?.active,false);assert.equal(f.tabs.get(root)?.windowId,1);
 assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('Hilton search can use one owned normal unfocused window and closes the whole window',async()=>{
 const f=fixture();let options:unknown,removed=0;
 f.api.windows.create=async value=>{options=value;const tab={id:2,windowId:2,url:'about:blank',active:true};f.tabs.set(2,tab);return {id:2,type:'normal',focused:false,state:'normal',tabs:[tab]};};
 f.api.windows.remove=async id=>{assert.equal(id,2);removed++;for(const [tabId,tab] of f.tabs)if(tab.windowId===id)f.tabs.delete(tabId);};
 const owned=new HotelTabs(f.api,new AbortController().signal,'hilton',false,undefined,'normal');await owned.initialize();assert.equal(await owned.open('home'),2);
 assert.deepEqual(options,{url:'about:blank',focused:false,state:'normal',type:'normal'});assert.equal(f.tabs.get(1)?.url,'https://unrelated.example/');
 assert.equal(await owned.close(),true);assert.equal(removed,1);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('Hilton cancellation waits for an in-flight minimized window and removes it exactly once',async()=>{
 const f=fixture(),controller=new AbortController(),owned=new HotelTabs(f.api,controller.signal,'hilton',false,undefined,'minimized');
 let finish:(window:{id:number;type:'normal';focused:false;state:'minimized';tabs:HotelTab[]})=>void=()=>{},removed=0;
 f.api.windows.create=()=>new Promise(resolve=>{finish=resolve;});
 f.api.windows.remove=async id=>{assert.equal(id,2);removed++;for(const [tabId,tab] of f.tabs)if(tab.windowId===id)f.tabs.delete(tabId);};
 await owned.initialize();const opening=owned.open('home');controller.abort();await assert.rejects(opening,{reason:'cancelled'});
 const closing=owned.close();const tab={id:2,windowId:2,url:'about:blank',active:true};f.tabs.set(2,tab);
 finish({id:2,type:'normal',focused:false,state:'minimized',tabs:[tab]});
 assert.equal(await closing,true);assert.equal(removed,1);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('hotel reads pin MAIN injection and final verification to the discovered document',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 assert.deepEqual(await owned.inspect(root),{state:'authenticated',identity:'12345678'});
 assert.deepEqual(f.injections,[{tabId:root},{tabId:root,documentIds:['document-a']},{tabId:root,documentIds:['document-a']}]);
 f.tabs.get(root)!.url='https://unrelated.example/';const count=f.injections.length;
 await assert.rejects(owned.inspect(root),{reason:'site-changed',stage:'origin-mismatch'});assert.equal(f.injections.length,count);
 assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('hotel cleanup discovers opener descendants and preserves unrelated tabs',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 // Simulate an event missed during tab creation; the cleanup query must recover it.
 f.tabs.set(10,{id:10,openerTabId:root});f.tabs.set(11,{id:11,openerTabId:10});f.tabs.set(12,{id:12,openerTabId:1});
 assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1,12]);assert.equal(f.created.size,0);
});
test('hotel cleanup does not acknowledge a tab that Chrome failed to remove',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();await owned.open('home');
 f.api.tabs.remove=async()=>{throw Error('blocked');};assert.equal(await owned.close(),false);assert.equal(f.tabs.size,2);
});
test('IHG cleanup does not acknowledge a resolved removal while the tab still exists',async()=>{
 const f=fixture(),owned=new HotelTabs(f.api,new AbortController().signal,'ihg');await owned.initialize();await owned.open('home');
 f.api.tabs.remove=async()=>{};assert.equal(await owned.close(),false);assert.equal(f.tabs.size,2);
});
test('IHG cleanup waits for Chrome to observe an acknowledged tab removal',async()=>{
 const f=fixture(),controller=new AbortController(),owned=new HotelTabs(f.api,controller.signal,'ihg');await owned.initialize();const root=await owned.open('home');
 let reads=0;const get=f.api.tabs.get;
 f.api.tabs.remove=async id=>{assert.equal(id,root);};
 f.api.tabs.get=async id=>{
  if(id===root&&++reads>=3){f.tabs.delete(id);throw Error(`No tab with id: ${id}.`);}
  return get(id);
 };
 controller.abort();assert.equal(await owned.close(),true);assert.ok(reads>=3);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('IHG cleanup retries an acknowledged removal while Chrome still reports the owned tab',async()=>{
 const f=fixture(),owned=new HotelTabs(f.api,new AbortController().signal,'ihg');await owned.initialize();const root=await owned.open('home'),get=f.api.tabs.get;let removes=0;
 f.api.tabs.remove=async id=>{assert.equal(id,root);if(++removes===2)f.tabs.delete(id);};
 f.api.tabs.get=async id=>{if(!f.tabs.has(id))throw Error(`No tab with id: ${id}.`);return get(id);};
 assert.equal(await owned.close(),true);assert.equal(removes,2);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('hotel navigation races cannot return a stale authenticated document',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 const execute=f.api.scripting.executeScript;f.api.scripting.executeScript=async options=>{
  const result=await execute(options);if(options.world==='MAIN')f.tabs.get(root)!.pendingUrl='https://www.hilton.com/en/hilton-honors/login/';return result;
 };
 assert.deepEqual(await owned.inspect(root),{state:'pending',stage:'document-changing'});assert.equal(await owned.close(),true);
});
test('account checks accept Hilton same-origin login redirects without exporting their query',async()=>{
 for(const scenario of ['server','client'] as const){
  const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
  const login='https://www.hilton.com/en/hilton-honors/login/?forwardPageURI=%2Fen%2Fhilton-honors%2Fguest%2Fmy-account%2F&opaque=PRIVATE';
  const tab=f.tabs.get(root)!;
  if(scenario==='server'){
   tab.pendingUrl=login;
   assert.deepEqual(await owned.inspect(root),{state:'pending',stage:'document-changing'});
   delete tab.pendingUrl;
  }
  tab.url=login;
  assert.deepEqual(await owned.inspect(root),{state:'authenticated',identity:'12345678'});
  assert.equal(JSON.stringify(f.injections).includes('PRIVATE'),false);
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
test('hotel cancellation waits for an in-flight tab creation before cleanup acknowledgment',async()=>{
 const f=fixture(),controller=new AbortController(),owned=new HotelTabs(f.api,controller.signal);await owned.initialize();
 let finish:(tab:HotelTab)=>void=()=>{};f.api.tabs.create=()=>new Promise(resolve=>{finish=resolve;});
 const opening=owned.open('home');controller.abort();await assert.rejects(opening,{reason:'cancelled'});
 const closing=owned.close();f.tabs.set(2,{id:2,url:'about:blank',windowId:1});finish(f.tabs.get(2)!);
 assert.equal(await closing,true);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('hotel waits for URL metadata while an owned navigation is loading',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 delete f.tabs.get(root)!.url;f.tabs.get(root)!.status='loading';
 assert.deepEqual(await owned.inspect(root),{state:'pending',stage:'document-changing'});assert.deepEqual(f.injections,[]);assert.equal(await owned.close(),true);
});

test('Marriott tab events are passive owned-tab wakeups and listeners are removed on cleanup',async()=>{
 const f=fixture(),updates=new Set<(id:number,change:Record<string,unknown>,tab:HotelTab)=>void>(),removals=new Set<(id:number)=>void>();
 f.api.tabs.onUpdated={addListener:listener=>{updates.add(listener);},removeListener:listener=>{updates.delete(listener);}};
 f.api.tabs.onRemoved={addListener:listener=>{removals.add(listener);},removeListener:listener=>{removals.delete(listener);}};
 const controller=new AbortController(),owned=new HotelTabs(f.api,controller.signal,'marriott');await owned.initialize();const root=await owned.open('home');
 assert.equal(updates.size,1);assert.equal(removals.size,1);assert.equal(owned.marriottUpdateRevision(root),0);
 for(const listener of updates)listener(1,{status:'complete'},f.tabs.get(1)!);assert.equal(owned.marriottUpdateRevision(root),0);
 for(const listener of updates)listener(root,{title:'ignored'},f.tabs.get(root)!);assert.equal(await owned.waitForMarriottUpdate(root,0,1000),1);
 const waiting=owned.waitForMarriottUpdate(root,1,1000);for(const listener of removals)listener(root);assert.equal(await waiting,2);
 const cancelled=owned.waitForMarriottUpdate(root,2,1000);controller.abort();await assert.rejects(cancelled,{reason:'cancelled'});
 assert.equal(await owned.close(),true);assert.equal(updates.size,0);assert.equal(removals.size,0);
});

test('IHG settlement events wake only the owned account tab and listeners are removed on cleanup',async()=>{
 const f=fixture(),updates=new Set<(id:number,change:Record<string,unknown>,tab:HotelTab)=>void>(),removals=new Set<(id:number)=>void>();
 f.api.tabs.onUpdated={addListener:listener=>{updates.add(listener);},removeListener:listener=>{updates.delete(listener);}};
 f.api.tabs.onRemoved={addListener:listener=>{removals.add(listener);},removeListener:listener=>{removals.delete(listener);}};
 const owned=new HotelTabs(f.api,new AbortController().signal,'ihg');await owned.initialize();const root=await owned.open('home');
 assert.equal(updates.size,1);assert.equal(removals.size,1);assert.equal(owned.ihgUpdateRevision(root),0);
 for(const listener of updates)listener(1,{status:'complete'},f.tabs.get(1)!);assert.equal(owned.ihgUpdateRevision(root),0);
 const waiting=owned.waitForIhgUpdate(root,0,1000);for(const listener of updates)listener(root,{status:'loading'},f.tabs.get(root)!);assert.equal(await waiting,1);
 const get=f.api.tabs.get;f.api.tabs.get=async id=>{if(!f.tabs.has(id))throw Error(`No tab with id: ${id}.`);return get(id);};
 assert.equal(await owned.close(),true);assert.equal(updates.size,0);assert.equal(removals.size,0);
});

test('missing and mismatched MAIN results use the same document-discovery failure as initial discovery',async()=>{
 for(const world of ['MAIN','ISOLATED'] as const)for(const result of [[],[{}],[{documentId:'document-b'}],[{documentId:'document-b',result:'untrusted'}]]){
  const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
  const execute=f.api.scripting.executeScript;
  f.api.scripting.executeScript=async options=>options.world===world?result as any:execute(options);
  await assert.rejects(owned.inspect(root),{reason:'site-changed',stage:'document-discovery'});
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('loading and replaced documents remain retryable and scripting exceptions contain no page details',async()=>{
 for(const scenario of ['loading','replaced','throwing'] as const){
  const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
  const execute=f.api.scripting.executeScript;let injections=0;
  f.api.scripting.executeScript=async options=>{
   injections++;
   if(scenario==='loading'&&injections===1)return [{documentId:'document-a',result:'loading' as any}];
   if(scenario==='replaced'&&injections===3)return [{documentId:'document-b',result:'ready' as any}];
   if(scenario==='throwing')throw Error('PRIVATE document contents');
   return execute(options);
  };
  assert.deepEqual(await owned.inspect(root),{state:'pending',stage:scenario==='throwing'?'scripting-failure':'document-changing'});
  f.api.scripting.executeScript=execute;
  assert.deepEqual(await owned.inspect(root),{state:'authenticated',identity:'12345678'});
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});


test('showing login preserves its forward destination but cannot skip a different origin or pending navigation',async()=>{
 for(const scenario of ['current','other-origin','pending'] as const){
  const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
  const tab=f.tabs.get(root)!;tab.url=(scenario==='other-origin'?'https://unrelated.example':'https://www.hilton.com')+'/en/hilton-honors/login/?forwardPageURI=%2Fen%2Fhilton-honors%2Fguest%2Fmy-account%2F';
  if(scenario==='pending')tab.pendingUrl='https://www.hilton.com/en/';
  const prior=tab.url,update=f.api.tabs.update;let navigations=0;
  f.api.tabs.update=async(id,options)=>{navigations++;return update(id,options);};
  await owned.navigate(root,'login');
  assert.equal(navigations,scenario==='current'?0:1);
  assert.equal(tab.url,scenario==='current'?prior:'https://www.hilton.com/en/hilton-honors/login/');
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('recovery fresh document always navigates and accepts a changed same-origin redirect',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/?forwardPageURI=%2Fen%2Fhilton-honors%2Fguest%2Fmy-account%2F';
 let document='before',navigations=0;const update=f.api.tabs.update;
 f.api.scripting.executeScript=async()=>[{documentId:document,result:'ready' as any}];
 f.api.tabs.update=async(id,options)=>{navigations++;document='after';return update(id,options);};
 assert.equal(await owned.recoveryDocument(root),'before');
 await owned.navigate(root,'login');assert.equal(navigations,0);
 f.api.tabs.update=async(id,options)=>{navigations++;document='after';const updated=await update(id,options);f.tabs.get(id)!.url='https://www.hilton.com/en/hilton-honors/guest/my-account/';return updated;};
 assert.deepEqual(await owned.freshRecoveryDocument(root,'before',Date.now(),Date.now()+5000),{documentId:'after',natural:false});assert.equal(navigations,1);
 await assert.rejects(owned.recoveryDocument(root,'before'),{reason:'site-changed'});
 assert.equal(await owned.close(8000),true);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('a native rejection against a stale Hilton document pin is normalized for rediscovery',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/';
 f.api.scripting.executeScript=async options=>{if(options.target.documentIds)throw Error('No frame with id for PRIVATE document');return [{documentId:'after',result:'ready' as any}];};
 await assert.rejects(owned.recoveryDocument(root,'before',false),{reason:'site-changed',stage:'document-discovery'});
 assert.equal(await owned.recoveryDocument(root,undefined,false),'after');assert.equal(await owned.close(8000),true);
});
test('Hilton settlement listener is armed before the owned tab opens and adopts a same-URL natural replacement',async()=>{
 const f=fixture(),updates=new Set<(id:number,change:Record<string,unknown>,tab:HotelTab)=>void>(),removals=new Set<(id:number)=>void>();
 f.api.tabs.onUpdated={addListener:listener=>{updates.add(listener);},removeListener:listener=>{updates.delete(listener);}};
 f.api.tabs.onRemoved={addListener:listener=>{removals.add(listener);},removeListener:listener=>{removals.delete(listener);}};
 const owned=f.own();assert.equal(updates.size,1);assert.equal(removals.size,1);await owned.initialize();const root=await owned.open('home');
 f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/';let document='before',navigations=0;const update=f.api.tabs.update;
 f.api.scripting.executeScript=async()=>[{documentId:document,result:'ready' as any}];f.api.tabs.update=async(id,options)=>{navigations++;return update(id,options);};
 setTimeout(()=>{document='after';for(const listener of updates)listener(root,{status:'complete'},f.tabs.get(root)!);},10);
 assert.deepEqual(await owned.freshRecoveryDocument(root,'before',Date.now()+100,Date.now()+500),{documentId:'after',natural:true});assert.equal(navigations,0);
 assert.equal(await owned.close(8000),true);assert.equal(updates.size,0);assert.equal(removals.size,0);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('Hilton settlement tolerates a pending commit and transient document discovery failure',async()=>{
 const f=fixture(),updates=new Set<(id:number,change:Record<string,unknown>,tab:HotelTab)=>void>();
 f.api.tabs.onUpdated={addListener:listener=>{updates.add(listener);},removeListener:listener=>{updates.delete(listener);}};
 const owned=f.own();await owned.initialize();const root=await owned.open('home'),tab=f.tabs.get(root)!;tab.url='https://www.hilton.com/en/hilton-honors/login/';tab.pendingUrl=tab.url;
 let document='before',transient=true,navigations=0;f.api.scripting.executeScript=async()=>{if(transient){transient=false;throw Error('commit in progress');}return [{documentId:document,result:'ready' as any}];};
 const update=f.api.tabs.update;f.api.tabs.update=async(id,options)=>{navigations++;return update(id,options);};
 setTimeout(()=>{delete tab.pendingUrl;for(const listener of updates)listener(root,{status:'complete'},tab);},5);
 setTimeout(()=>{document='after';for(const listener of updates)listener(root,{status:'complete'},tab);},12);
 assert.deepEqual(await owned.freshRecoveryDocument(root,'before',Date.now()+100,Date.now()+500),{documentId:'after',natural:true});assert.equal(navigations,0);
 assert.equal(await owned.close(8000),true);
});
test('a cross-origin settlement document is ignored before the fixed Hilton fallback',async()=>{
 const f=fixture(),updates=new Set<(id:number,change:Record<string,unknown>,tab:HotelTab)=>void>();
 f.api.tabs.onUpdated={addListener:listener=>{updates.add(listener);},removeListener:listener=>{updates.delete(listener);}};
 const owned=f.own();await owned.initialize();const root=await owned.open('home');f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/';
 let document='before',navigations=0;const update=f.api.tabs.update;f.api.scripting.executeScript=async()=>[{documentId:document,result:'ready' as any}];
 setTimeout(()=>{f.tabs.get(root)!.url='https://outside.example/continue';document='foreign';for(const listener of updates)listener(root,{status:'complete'},f.tabs.get(root)!);},5);
 f.api.tabs.update=async(id,options)=>{navigations++;document='forced';return update(id,options);};
 assert.deepEqual(await owned.freshRecoveryDocument(root,'before',Date.now()+30,Date.now()+500),{documentId:'forced',natural:false});assert.equal(navigations,1);
 assert.equal(await owned.close(8000),true);assert.equal(updates.size,0);assert.deepEqual([...f.tabs.keys()],[1]);
});
test('forced Hilton fallback tolerates the prior cross-origin document until its commit',async()=>{
 const f=fixture(),updates=new Set<(id:number,change:Record<string,unknown>,tab:HotelTab)=>void>();
 f.api.tabs.onUpdated={addListener:listener=>{updates.add(listener);},removeListener:listener=>{updates.delete(listener);}};
 const owned=f.own();await owned.initialize();const root=await owned.open('home'),tab=f.tabs.get(root)!;tab.url='https://outside.example/continue';let document='foreign',navigations=0;
 f.api.scripting.executeScript=async()=>[{documentId:document,result:'ready' as any}];
 f.api.tabs.update=async()=>{navigations++;setTimeout(()=>{tab.url='https://www.hilton.com/en/hilton-honors/login/';document='forced';for(const listener of updates)listener(root,{status:'complete'},tab);},10);return {...tab};};
 assert.deepEqual(await owned.freshRecoveryDocument(root,'before',Date.now(),Date.now()+500),{documentId:'forced',natural:false});assert.equal(navigations,1);
 assert.equal(await owned.close(8000),true);
});
test('Hilton settlement cancellation and an exhausted navigation deadline start no forced navigation',async()=>{
 for(const scenario of ['cancelled','expired'] as const){
  const f=fixture(),controller=new AbortController(),owned=new HotelTabs(f.api,controller.signal);await owned.initialize();const root=await owned.open('home');
  f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/';let navigations=0;f.api.scripting.executeScript=async()=>[{documentId:'before',result:'ready' as any}];
  const update=f.api.tabs.update;f.api.tabs.update=async(id,options)=>{navigations++;return update(id,options);};
  if(scenario==='cancelled'){
   const pending=owned.freshRecoveryDocument(root,'before',Date.now()+500,Date.now()+1000);setTimeout(()=>controller.abort(),5);await assert.rejects(pending,{reason:'cancelled'});
  }else await assert.rejects(owned.freshRecoveryDocument(root,'before',Date.now(),Date.now()-1),{reason:'timeout'});
  assert.equal(navigations,0);assert.equal(await owned.close(8000),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
test('recovery pin refuses unowned tabs, other origins and non-login credential documents',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 await assert.rejects(owned.recoveryDocument(1),{reason:'site-changed'});
 for(const url of ['https://other.example/en/hilton-honors/login/','https://www.hilton.com/en/guest/']){
  f.tabs.get(root)!.url=url;const before=f.injections.length;await assert.rejects(owned.recoveryDocument(root),{reason:'site-changed'});assert.equal(f.injections.length,before);
 }
 f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/';f.tabs.get(root)!.pendingUrl='https://www.hilton.com/en/';
 assert.equal(await owned.recoveryDocument(root),null);assert.equal(await owned.close(),true);
});

function nativeFixture(){
 const f=fixture();
 // `sdkQueue` (when non-empty) supplies successive hiltonPage results before
 // `sdk`; `complete` is the readyState answer; `afterPage` runs after each page read.
 const hooks={document:'document-a',sdk:{state:'pending',stage:'sdk-missing-login-app'} as HiltonInspection,sdkQueue:[] as HiltonInspection[],complete:'complete' as string,afterPage:()=>{},evidence:{shape:'combined',submit:'sign-in',settled:true} as HiltonLoginShapeEvidence,config:'auth' as unknown,result:{inspection:{state:'authenticated',identity:'12345678'},attempted:true} as HiltonNativeResult,afterRead:()=>{},afterEvidence:()=>{},throwRead:false};
 let nativeReads=0,configReads=0,focus=0;
 const nativeArguments:unknown[][]=[];
 f.api.windows.update=async()=>{focus++;return {};};
 f.api.scripting.executeScript=async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
  f.injections.push(options.target);
  const doc=hooks.document;
  let result:unknown='ready';
  if(options.func===hiltonPage){result=hooks.sdkQueue.shift()??hooks.sdk;hooks.afterPage();}
  if(options.func===hiltonDocumentComplete)result=hooks.complete;
  if(options.func===hiltonLoginShape){result=hooks.evidence;hooks.afterEvidence();}
  if(options.func===hiltonNativeConfig){configReads++;result=hooks.config;}
  if(options.func===hiltonNativeAccount){nativeReads++;nativeArguments.push(options.args);assert.equal(options.world,'ISOLATED');if(hooks.throwRead)throw Error('PRIVATE unknown request outcome');result=hooks.result;hooks.afterRead();}
  return [{documentId:doc,result:result as T}];
 };
 return {...f,hooks,nativeArguments,counts:()=>({nativeReads,configReads,focus})};
}

test('two stable login-app samples produce signed-out while challenge stays terminal',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const mode of ['signed-out','challenge'] as const){
  const f=nativeFixture(),owned=f.own();f.hooks.result={inspection:{state:'pending',stage:'native-session-missing'},attempted:false};
  if(mode==='challenge')f.hooks.evidence={shape:'challenge',submit:'none',settled:true};
  await owned.initialize();const root=await owned.open('home');const pending=owned.inspect(root);
  for(let i=0;i<50;i++)await Promise.resolve();t.mock.timers.tick(3000);for(let i=0;i<50;i++)await Promise.resolve();
  if(mode==='signed-out'){t.mock.timers.tick(1500);for(let i=0;i<50;i++)await Promise.resolve();}
  assert.deepEqual(await pending,mode==='signed-out'?{state:'signed-out',stage:'sdk-missing-stable-login-form'}:{state:'challenge',stage:'sdk-missing-login-challenge'});
  assert.equal(await owned.close(),true);
 }
});

// SDK-false negative stabilization: the initial read, then samples after 1.5 s
// and a further 3 s of the same complete document and URL.
async function sdkFalse(t:any,setup:(f:ReturnType<typeof nativeFixture>,root:number)=>void){
 const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');setup(f,root);
 const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
 const pending=owned.inspect(root);await flush();t.mock.timers.tick(1500);await flush();t.mock.timers.tick(3000);await flush();
 const answer=await pending;assert.equal(await owned.close(),true);return {answer,f};
}
const falseControl={state:'signed-out',stage:'sdk-false-signin-control'} as HiltonInspection,falsePassword={state:'signed-out',stage:'sdk-false-password-field'} as HiltonInspection;
test('an SDK-false negative is signed-out only after two further identical samples of the same complete document',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const control=await sdkFalse(t,f=>{f.hooks.sdkQueue=[falseControl,falseControl,falseControl];});
 assert.deepEqual(control.answer,{state:'signed-out',stage:'sdk-false-stable-signin-control'});assert.equal(control.f.counts().nativeReads,0);
 const password=await sdkFalse(t,f=>{f.hooks.sdkQueue=[falsePassword,falsePassword,falsePassword];});
 assert.deepEqual(password.answer,{state:'signed-out',stage:'sdk-false-stable-password-field'});
});
test('an SDK-false negative is unconfirmed when a sample is pending, differs, is incomplete or the URL moves',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const expected:Record<string,string>={'pending sample':'sdk-pending','second sample differs':'sdk-false-branch-changed','incomplete document':'sdk-false-document-incomplete','invalid completeness':'document-discovery','invalid page stage':'document-discovery'};
 for(const [name,setup] of [
  ['pending sample',(f:ReturnType<typeof nativeFixture>)=>{f.hooks.sdkQueue=[falseControl,{state:'pending',stage:'sdk-pending'}];}],
  ['second sample differs',(f:ReturnType<typeof nativeFixture>)=>{f.hooks.sdkQueue=[falseControl,falseControl,falsePassword];}],
  ['incomplete document',(f:ReturnType<typeof nativeFixture>)=>{f.hooks.sdkQueue=[falseControl,falseControl,falseControl];f.hooks.complete='incomplete';}],
  ['invalid completeness',(f:ReturnType<typeof nativeFixture>)=>{f.hooks.sdkQueue=[falseControl];f.hooks.complete='PRIVATE invalid';}],
  ['invalid page stage',(f:ReturnType<typeof nativeFixture>)=>{f.hooks.sdkQueue=[falseControl,{state:'pending',stage:'PRIVATE invalid'} as unknown as HiltonInspection];}],
  ['URL moves',(f:ReturnType<typeof nativeFixture>,root:number)=>{f.hooks.sdkQueue=[falseControl,falseControl,falseControl];let reads=0;f.hooks.afterPage=()=>{if(++reads===1)f.tabs.get(root)!.url='https://www.hilton.com/en/hilton-honors/login/';};}],
 ] as const){
  const {answer}=await sdkFalse(t,setup);
  // A moved URL also fails the final URL check (document-changing); never signed-out.
  if(name==='URL moves')assert.notEqual(answer.state,'signed-out',name);else assert.deepEqual(answer,{state:'pending',stage:expected[name]},name);
 }
});
test('an authenticated sample is accepted only through the unchanged final URL and document check',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const authenticated={state:'authenticated',identity:'12345678'} as HiltonInspection;
 const accepted=await sdkFalse(t,f=>{f.hooks.sdkQueue=[falseControl,authenticated];});
 assert.deepEqual(accepted.answer,authenticated);
 // The document is replaced right after the authenticated sample: the final check refuses it.
 const replaced=await sdkFalse(t,f=>{f.hooks.sdkQueue=[falseControl,authenticated];let reads=0;f.hooks.afterPage=()=>{if(++reads===2)f.hooks.document='document-b';};});
 assert.deepEqual(replaced.answer,{state:'pending',stage:'document-changing'});
});

test('stable Hilton samples use distinct one-shot alarms and ignore unrelated wakes',async()=>{
 const f=nativeFixture(),listeners=new Set<(alarm:{name:string})=>void>(),created:string[]=[],cleared:string[]=[];
 f.hooks.result={inspection:{state:'pending',stage:'native-session-missing'},attempted:false};
 f.api.alarms={create:async name=>{created.push(name);},clear:async name=>{cleared.push(name);return true;},onAlarm:{addListener:listener=>listeners.add(listener),removeListener:listener=>listeners.delete(listener)}};
 const owned=f.own();await owned.initialize();const root=await owned.open('home'),pending=owned.inspect(root);
 while(created.length<1)await Promise.resolve();for(const listener of listeners)listener({name:'hotel-reconnect'});await Promise.resolve();assert.equal(created.length,1);
 for(const listener of [...listeners])listener({name:created[0]!});while(created.length<2)await Promise.resolve();
 assert.notEqual(created[0],created[1]);for(const listener of [...listeners])listener({name:created[1]!});
 assert.deepEqual(await pending,{state:'signed-out',stage:'sdk-missing-stable-login-form'});
 assert.deepEqual(cleared,created);assert.equal(listeners.size,0);assert.equal(await owned.close(),true);
});

test('cancelled stable Hilton alarm wait removes its listener and clears its alarm',async()=>{
 const f=nativeFixture(),listeners=new Set<(alarm:{name:string})=>void>(),created:string[]=[],cleared:string[]=[];
 f.hooks.result={inspection:{state:'pending',stage:'native-session-missing'},attempted:false};
 f.api.alarms={create:async name=>{created.push(name);},clear:async name=>{cleared.push(name);return true;},onAlarm:{addListener:listener=>listeners.add(listener),removeListener:listener=>listeners.delete(listener)}};
 const controller=new AbortController(),owned=new HotelTabs(f.api,controller.signal);await owned.initialize();const root=await owned.open('home'),pending=owned.inspect(root);
 while(created.length<1)await Promise.resolve();controller.abort();await assert.rejects(pending,{reason:'cancelled'});
 assert.deepEqual(cleared,created);assert.equal(listeners.size,0);assert.equal(await owned.close(),true);
});

test('Hilton login trace collapses duplicates, buckets gaps, replaces epochs and truncates at twelve rows',async t=>{
 const f=fixture(),owned=f.own(),observe=(documentId:string,evidence:HiltonLoginShapeEvidence)=>(owned as any).observeHiltonLogin(documentId,evidence);
 let now=1000;t.mock.method(Date,'now',()=>now);
 observe('PRIVATE-DOCUMENT-A',{shape:'identifier-only',submit:'continue',settled:true});
 now+=500;observe('PRIVATE-DOCUMENT-A',{shape:'identifier-only',submit:'continue',settled:true});
 now+=1500;observe('PRIVATE-DOCUMENT-A',{shape:'identifier-only',submit:'disabled',settled:true});
 now+=6000;observe('PRIVATE-DOCUMENT-B',{shape:'password-only',submit:'sign-in',settled:true});
 for(let index=0;index<20;index++){now+=100;observe('PRIVATE-DOCUMENT-'+(index+3),{shape:'none',submit:'none',settled:false});}
 const trace=owned.loginObservation;
 assert.equal(trace.rows.length,12);assert.equal(trace.truncated,true);
 assert.deepEqual(trace.rows.slice(0,3),[
  {epoch:1,transition:'initial',shape:'identifier-only',submit:'continue',settled:true,gap:'initial'},
  {epoch:1,transition:'same-document',shape:'identifier-only',submit:'disabled',settled:true,gap:'lt5s'},
  {epoch:2,transition:'replacement',shape:'password-only',submit:'sign-in',settled:true,gap:'gte5s'},
 ]);
 assert.equal(JSON.stringify(trace).includes('PRIVATE-DOCUMENT'),false);
});

test('classification or tab URL changes between stable samples restart without signed-out evidence',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const mode of ['classification','url'] as const){
  const f=nativeFixture(),owned=f.own();f.hooks.result={inspection:{state:'pending',stage:'native-session-missing'},attempted:false};
  await owned.initialize();const root=await owned.open('home');let evidence=0;
  f.hooks.afterEvidence=()=>{if(++evidence!==1)return;if(mode==='classification')f.hooks.sdk={state:'authenticated',identity:'12345678'};else f.tabs.get(root)!.url='https://www.hilton.com/en/';};
  const pending=owned.inspect(root);for(let i=0;i<50;i++)await Promise.resolve();t.mock.timers.tick(3000);for(let i=0;i<50;i++)await Promise.resolve();t.mock.timers.tick(1500);for(let i=0;i<50;i++)await Promise.resolve();
  assert.deepEqual(await pending,mode==='classification'?{state:'authenticated',identity:'12345678'}:{state:'pending',stage:'document-changing'});
  assert.equal(await owned.close(),true);
 }
});

test('missing SDK uses one pinned native request without focus; a separate check is fresh',async()=>{
 const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 assert.deepEqual(await owned.inspect(root),{state:'authenticated',identity:'12345678'});
 assert.deepEqual(f.counts(),{nativeReads:1,configReads:1,focus:0});
 assert.deepEqual(f.nativeArguments,[['auth']]);
 assert.deepEqual(f.injections.slice(1),Array.from({length:4},()=>({tabId:root,documentIds:['document-a']})));
 assert.deepEqual(await owned.inspect(root),{state:'authenticated',identity:'12345678'});
 assert.equal(f.counts().nativeReads,2);assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('search without its SDK passes only its finite application selector to the pinned native reader',async()=>{
 for(const stage of ['sdk-missing','sdk-missing-app-shell'] as const){
  const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');await owned.navigate(root,'search-entry');
  f.hooks.sdk={state:'pending',stage};f.hooks.config='search';
  assert.deepEqual(await owned.inspect(root),{state:'authenticated',identity:'12345678'});
  assert.deepEqual(f.counts(),{nativeReads:1,configReads:1,focus:0});assert.deepEqual(f.nativeArguments,[['search']]);
  assert.deepEqual(f.injections.slice(1),Array.from({length:4},()=>({tabId:root,documentIds:['document-a']})));
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('search with a valid SDK retains its existing account reader without native classification or focus',async()=>{
 const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');await owned.navigate(root,'search-entry');
 f.hooks.config='search';f.hooks.sdk={state:'authenticated',identity:'12345678'};
 assert.deepEqual(await owned.inspect(root),f.hooks.sdk);assert.deepEqual(f.counts(),{nativeReads:0,configReads:0,focus:0});
 assert.deepEqual(f.nativeArguments,[]);assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('unknown classifier values cannot invoke the isolated reader or add an arbitrary native argument',async()=>{
 for(const configuration of [undefined,null,'ready','dx_auth2_app','dx_shop_search_app','https://www.hilton.com/graphql/customer',{},['auth'],{application:'search'}]){
  const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');f.hooks.config=configuration;
  await assert.rejects(owned.inspect(root),{reason:'site-changed',stage:'document-discovery'});
  assert.deepEqual(f.nativeArguments,[]);assert.deepEqual(f.counts(),{nativeReads:0,configReads:1,focus:0});
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});

test('reference, refusal, malformed SDK and identity failures never trigger native requests',async()=>{
 for(const sdk of [{state:'pending',stage:'sdk-missing-reference-page'},{state:'access-denied'},{state:'site-changed',stage:'login-state-unavailable'},{state:'site-changed',stage:'member-identity-invalid'}] as HiltonInspection[]){
  const f=nativeFixture(),owned=f.own();f.hooks.sdk=sdk;await owned.initialize();const root=await owned.open('home');
  assert.deepEqual(await owned.inspect(root),sdk);assert.deepEqual(f.counts(),{nativeReads:0,configReads:0,focus:0});assert.equal(await owned.close(),true);
 }
});

test('human polling does not replay a queried document and allows at most two replacement documents',async()=>{
 const f=nativeFixture(),owned=f.own();f.hooks.result={inspection:{state:'signed-out'},attempted:true};await owned.initialize();const root=await owned.open('home');
 assert.deepEqual(await owned.inspect(root),{state:'signed-out'});
 for(let n=0;n<4;n++)assert.deepEqual(await owned.inspect(root,{human:true}),{state:'pending',stage:'native-awaiting-login'});
 for(const document of ['document-b','document-c']){
  f.hooks.document=document;assert.deepEqual(await owned.inspect(root,{human:true}),{state:'signed-out'});
  assert.deepEqual(await owned.inspect(root,{human:true}),{state:'pending',stage:'native-awaiting-login'});
 }
 f.hooks.document='document-d';assert.deepEqual(await owned.inspect(root,{human:true}),{state:'pending',stage:'native-human-check-limit'});
 assert.equal(f.counts().nativeReads,3);
 // Exhausting the native budget does not suppress the rendered SDK detector.
 f.hooks.sdk={state:'authenticated',identity:'12345678'};assert.deepEqual(await owned.inspect(root,{human:true}),f.hooks.sdk);
 assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('unsupported native configuration is explicit in background and stable rendered login remains usable during human navigation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');f.hooks.config='unsupported';
 assert.deepEqual(await owned.inspect(root),{state:'site-changed',stage:'native-config-unsupported'});
 const human=owned.inspect(root,{human:true});for(let i=0;i<50;i++)await Promise.resolve();t.mock.timers.tick(3000);for(let i=0;i<50;i++)await Promise.resolve();t.mock.timers.tick(1500);for(let i=0;i<50;i++)await Promise.resolve();
 assert.deepEqual(await human,{state:'signed-out',stage:'sdk-missing-stable-login-form'});assert.equal(f.counts().nativeReads,0);
 f.hooks.config='pending';assert.deepEqual(await owned.inspect(root),{state:'pending',stage:'native-config-pending'});assert.equal(await owned.close(),true);
});

test('unknown native execution failure is terminal so flow cannot replay the request',async()=>{
 const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');f.hooks.throwRead=true;
 await assert.rejects(owned.inspect(root),{reason:'network-error',stage:'native-request-failed'});
 assert.equal(f.counts().nativeReads,1);assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
});

test('navigation after a native read never accepts stale identity or replays a background read',async()=>{
 for(const configuration of ['auth','search'])for(const human of [false,true]){
  const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
  f.hooks.config=configuration;
  f.hooks.afterRead=()=>{f.hooks.document='document-b';};
  assert.deepEqual(await owned.inspect(root,{human}),human?{state:'pending',stage:'document-changing'}:{state:'site-changed',stage:'native-session-changed'});
  assert.equal(f.counts().nativeReads,1);assert.equal(await owned.close(),true);
 }
});

test('server refusal remains terminal even when the page navigates during its response',async()=>{
 for(const configuration of ['auth','search']){
  const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');f.hooks.config=configuration;
  f.hooks.result={attempted:true,inspection:{state:'access-denied'}};f.hooks.afterRead=()=>{f.hooks.document='document-b';};
  assert.deepEqual(await owned.inspect(root,{human:true}),{state:'access-denied'});assert.equal(f.counts().nativeReads,1);assert.equal(await owned.close(),true);
 }
});


test('current and legacy discovery use the exact public provider entry pages',async()=>{
 for(const [source,legacy,url] of [
  ['hyatt',false,'https://www.hyatt.com/'],
  ['hyatt',true,'https://www.hyatt.com/'],
  ['marriott',false,'https://www.marriott.com/'],
  ['marriott',true,'https://www.marriott.com/'],
  ['hilton',false,'https://www.hilton.com/en/hilton-honors/guest/my-account/'],
 ] as const){
  const f=fixture(),owned=new HotelTabs(f.api,new AbortController().signal,source,legacy);
  f.api.permissions.contains=async options=>{assert.deepEqual(options.origins,[new URL(url).origin+'/*']);return true;};
  f.api.windows.update=async()=>{throw Error('Must not focus');};
  await owned.initialize();const id=await owned.open('home');
  assert.equal(f.tabs.get(id)?.url,url);assert.equal((f.tabs.get(id) as any).active,false);
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});


test('Hilton SDK-false stabilization preserves terminal provider outcomes after continuity checks',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const state of ['challenge','access-denied','site-changed','network-error'] as const){
  const outcome={state} as HiltonInspection;
  const current=await sdkFalse(t,f=>{f.hooks.sdkQueue=[falseControl,outcome];});
  assert.deepEqual(current.answer,outcome);
 }
});
