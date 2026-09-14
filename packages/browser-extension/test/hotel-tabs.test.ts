import test from 'node:test';
import assert from 'node:assert/strict';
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
