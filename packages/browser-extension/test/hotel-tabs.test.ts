import test from 'node:test';
import assert from 'node:assert/strict';
import {hiltonNativeAccount,hiltonNativeConfig,type HiltonNativeResult} from '../src/hotel/native-account.js';
import {hiltonPage,type HiltonInspection} from '../src/hotel/page.js';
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
test('hotel navigation races cannot return a stale authenticated document',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 const execute=f.api.scripting.executeScript;f.api.scripting.executeScript=async options=>{
  const result=await execute(options);if(options.world==='MAIN')f.tabs.get(root)!.pendingUrl='https://www.hilton.com/en/hilton-honors/login/';return result;
 };
 assert.deepEqual(await owned.inspect(root),{state:'pending',stage:'document-changing'});assert.equal(await owned.close(),true);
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

test('recovery fresh login always navigates and requires a changed document ID',async()=>{
 const f=fixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');
 let document='before',navigations=0;const update=f.api.tabs.update;
 f.api.scripting.executeScript=async()=>[{documentId:document,result:'ready' as any}];
 f.api.tabs.update=async(id,options)=>{navigations++;document='after';return update(id,options);};
 assert.equal(await owned.recoveryDocument(root),'before');
 await owned.navigate(root,'login');assert.equal(navigations,0);
 assert.equal(await owned.freshLoginDocument(root,'before',Date.now()+5000),'after');assert.equal(navigations,1);
 await assert.rejects(owned.recoveryDocument(root,'before'),{reason:'site-changed'});
 assert.equal(await owned.close(8000),true);assert.deepEqual([...f.tabs.keys()],[1]);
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
 const hooks={document:'document-a',sdk:{state:'pending',stage:'sdk-missing-login-app'} as HiltonInspection,config:'auth' as unknown,result:{inspection:{state:'authenticated',identity:'12345678'},attempted:true} as HiltonNativeResult,afterRead:()=>{},throwRead:false};
 let nativeReads=0,configReads=0,focus=0;
 const nativeArguments:unknown[][]=[];
 f.api.windows.update=async()=>{focus++;return {};};
 f.api.scripting.executeScript=async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
  f.injections.push(options.target);
  const doc=hooks.document;
  let result:unknown='ready';
  if(options.func===hiltonPage)result=hooks.sdk;
  if(options.func===hiltonNativeConfig){configReads++;result=hooks.config;}
  if(options.func===hiltonNativeAccount){nativeReads++;nativeArguments.push(options.args);assert.equal(options.world,'ISOLATED');if(hooks.throwRead)throw Error('PRIVATE unknown request outcome');result=hooks.result;hooks.afterRead();}
  return [{documentId:doc,result:result as T}];
 };
 return {...f,hooks,nativeArguments,counts:()=>({nativeReads,configReads,focus})};
}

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

test('unsupported configuration is explicit in background and defers to SDK during human navigation',async()=>{
 const f=nativeFixture(),owned=f.own();await owned.initialize();const root=await owned.open('home');f.hooks.config='unsupported';
 assert.deepEqual(await owned.inspect(root),{state:'site-changed',stage:'native-config-unsupported'});
 assert.deepEqual(await owned.inspect(root,{human:true}),f.hooks.sdk);assert.equal(f.counts().nativeReads,0);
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


test('Hyatt reservations entry changes only current discovery; legacy and other sources preserve their fixed routes',async()=>{
 for(const [source,legacy,url] of [
  ['hyatt',false,'https://www.hyatt.com/en-US/home?searchLang=en'],
  ['hyatt',true,'https://www.hyatt.com/'],
  ['marriott',false,'https://www.marriott.com/'],
  ['marriott',true,'https://www.marriott.com/'],
  ['hilton',false,'https://www.hilton.com/en/hilton-honors/login/'],
 ] as const){
  const f=fixture(),owned=new HotelTabs(f.api,new AbortController().signal,source,legacy);
  f.api.permissions.contains=async options=>{assert.deepEqual(options.origins,[new URL(url).origin+'/*']);return true;};
  f.api.windows.update=async()=>{throw Error('Must not focus');};
  await owned.initialize();const id=await owned.open('home');
  assert.equal(f.tabs.get(id)?.url,url);assert.equal((f.tabs.get(id) as any).active,false);
  assert.equal(await owned.close(),true);assert.deepEqual([...f.tabs.keys()],[1]);
 }
});
