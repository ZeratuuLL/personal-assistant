import test from 'node:test';
import assert from 'node:assert/strict';
import {AccountTab,type BrowserTab,type TabsApi} from '../src/account-tabs.js';
import {trackOwnedAccountTabs} from '../src/owned-account-tabs.js';

function deferred<T>() {
 let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;
 const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
function fixture() {
 const calls:string[]=[];
 let url='about:blank',nextId=2;
 const api:TabsApi={
  permissions:{contains:async()=>{calls.push('permission');return true;}},
  windows:{getAll:async()=>{calls.push('windows');return [{id:1,type:'normal'}];},update:async id=>{calls.push('focus:'+id);return {}; }},
  tabs:{
   onUpdated:{addListener:()=>{},removeListener:()=>{}},
   create:async()=>{calls.push('create');return {id:nextId++,windowId:1};},
   update:async(id,options)=>{calls.push('update:'+id);if(options.url)url=options.url;return {id,windowId:1,url};},
   get:async id=>{calls.push('get:'+id);return {id,windowId:1,url};},
   remove:async id=>{calls.push('remove:'+id);},
  },
  scripting:{executeScript:async<T>()=>{calls.push('script');return [{result:'ready' as T,documentId:'synthetic-document'}];}},
 };
 return {api,calls};
}
const options={windowId:1,url:'about:blank',active:false} as const;

test('tracking delegates permissions, windows, scripting, listeners and tab reads unchanged',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api);
 assert.equal(tracked.permissions,f.api.permissions);assert.equal(tracked.windows,f.api.windows);
 assert.equal(tracked.scripting,f.api.scripting);assert.equal(tracked.tabs.onUpdated,f.api.tabs.onUpdated);
 const updateOptions={url:'https://www.delta.com/'};
 const tab={id:7,url:updateOptions.url};let updates=0,gets=0;
 f.api.tabs.update=async function(id,received){assert.equal(this,f.api.tabs);assert.equal(id,7);assert.equal(received,updateOptions);updates++;return tab;};
 f.api.tabs.get=async function(id){assert.equal(this,f.api.tabs);assert.equal(id,7);gets++;return tab;};
 assert.equal(await tracked.tabs.update(7,updateOptions),tab);assert.equal(await tracked.tabs.get(7),tab);
 assert.equal(updates,1);assert.equal(gets,1);assert.equal(tracked.cleanupComplete(),true);assert.deepEqual(f.calls,[]);
});

test('actual AccountTab cleanup is positive only after its one removal acknowledgment',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api),removal=deferred<void>();
 f.api.tabs.remove=async id=>{f.calls.push('remove:'+id);await removal.promise;};
 assert.equal(tracked.cleanupComplete(),true);
 const tab=await AccountTab.open(tracked,'delta',new AbortController().signal);
 assert.equal(tracked.cleanupComplete(),false);
 const closing=tab.close();assert.equal(tracked.cleanupComplete(),false);
 removal.resolve();await closing;assert.equal(tracked.cleanupComplete(),true);
 await tab.close();await tab.close();assert.equal(tracked.cleanupComplete(),true);
 assert.deepEqual(f.calls,['permission','windows','create','update:2','get:2','script','remove:2']);
});

test('actual AccountTab swallowed remove and lookup failures never prove cleanup',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api);
 const tab=await AccountTab.open(tracked,'delta',new AbortController().signal);
 f.api.tabs.remove=async id=>{f.calls.push('remove:'+id);throw Error('synthetic lost removal reply');};
 f.api.tabs.get=async id=>{f.calls.push('get:'+id);throw Error('synthetic lookup failure');};
 await tab.close(); // Legacy AccountTab deliberately tolerates both failures.
 assert.equal(tracked.cleanupComplete(),false);
 await tab.close();assert.equal(tracked.cleanupComplete(),false);
 assert.deepEqual(f.calls,['permission','windows','create','update:2','get:2','script','remove:2','get:2']);
});

test('failed create before AccountTab assignment leaves sticky uncertainty without extra actions',async()=>{
 for(const synchronous of [false,true]) {
  const f=fixture(),tracked=trackOwnedAccountTabs(f.api),failure=Error('synthetic lost create reply');
  f.api.tabs.create=()=>{f.calls.push('create');if(synchronous)throw failure;return Promise.reject(failure);};
  await assert.rejects(AccountTab.open(tracked,'delta',new AbortController().signal),error=>error===failure);
  assert.equal(tracked.cleanupComplete(),false);assert.deepEqual(f.calls,['permission','windows','create']);
  // Removing some known ID cannot identify the possibly created unknown tab.
  await tracked.tabs.remove(2);assert.equal(tracked.cleanupComplete(),false);
 }
});

test('missing or malformed created IDs never become cleanup success',async()=>{
 for(const reply of [{},{id:undefined},{id:-1},{id:1.5},{id:Number.MAX_SAFE_INTEGER+1},{id:'2'},null,undefined]) {
  const f=fixture(),tracked=trackOwnedAccountTabs(f.api);
  f.api.tabs.create=async()=>{f.calls.push('create');return reply as BrowserTab;};
  assert.equal(await tracked.tabs.create(options),reply);assert.equal(tracked.cleanupComplete(),false);
  await tracked.tabs.remove(2);assert.equal(tracked.cleanupComplete(),false);
  assert.deepEqual(f.calls,['create','remove:2']);
 }
});

test('a pending create cannot report cleanup complete and its returned tab still needs removal',async()=>{
 const f=fixture(),created=deferred<BrowserTab>(),tracked=trackOwnedAccountTabs(f.api);
 f.api.tabs.create=()=>{f.calls.push('create');return created.promise;};
 const opening=tracked.tabs.create(options);assert.equal(tracked.cleanupComplete(),false);
 created.resolve({id:2});await opening;assert.equal(tracked.cleanupComplete(),false);
 await tracked.tabs.remove(2);assert.equal(tracked.cleanupComplete(),true);assert.deepEqual(f.calls,['create','remove:2']);
});

test('actual cancellation during pending creation cleans the returned tab once',async()=>{
 const f=fixture(),created=deferred<BrowserTab>(),dispatched=deferred<void>(),controller=new AbortController(),tracked=trackOwnedAccountTabs(f.api);
 f.api.tabs.create=()=>{f.calls.push('create');dispatched.resolve();return created.promise;};
 const opening=AccountTab.open(tracked,'delta',controller.signal);
 await dispatched.promise;controller.abort();assert.equal(tracked.cleanupComplete(),false);
 created.resolve({id:2,windowId:1});await assert.rejects(opening,{reason:'cancelled'});
 assert.equal(tracked.cleanupComplete(),true);assert.deepEqual(f.calls,['permission','windows','create','remove:2']);
});

test('actual cancellation of an open AccountTab retains failed removal evidence',async()=>{
 for(const acknowledged of [false,true]) {
  const f=fixture(),controller=new AbortController(),tracked=trackOwnedAccountTabs(f.api);
  const tab=await AccountTab.open(tracked,'delta',controller.signal);
  f.api.tabs.remove=async id=>{f.calls.push('remove:'+id);if(!acknowledged)throw Error('synthetic removal failure');};
  f.api.tabs.get=async id=>{f.calls.push('get:'+id);throw Error('synthetic unavailable lookup');};
  controller.abort();await tab.close();await tab.close();assert.equal(tracked.cleanupComplete(),acknowledged);
  assert.deepEqual(f.calls,['permission','windows','create','update:2','get:2','script','remove:2',...(!acknowledged?['get:2']:[])]);
 }
});

test('every owned ID requires positive removal and reads never release ownership',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api);
 await tracked.tabs.create(options);await tracked.tabs.create(options);assert.equal(tracked.cleanupComplete(),false);
 await tracked.tabs.remove(2);assert.equal(tracked.cleanupComplete(),false);
 f.api.tabs.get=async id=>{f.calls.push('get:'+id);throw Error('synthetic missing tab lookup');};
 await assert.rejects(tracked.tabs.get(3));assert.equal(tracked.cleanupComplete(),false);
 await tracked.tabs.remove(3);assert.equal(tracked.cleanupComplete(),true);
 assert.deepEqual(f.calls,['create','create','remove:2','get:3','remove:3']);
});

test('a rejected repeated remove cannot revoke an earlier acknowledgment',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api);
 await tracked.tabs.create(options);await tracked.tabs.remove(2);assert.equal(tracked.cleanupComplete(),true);
 f.api.tabs.remove=async id=>{f.calls.push('remove:'+id);throw Error('synthetic already removed');};
 await assert.rejects(tracked.tabs.remove(2));assert.equal(tracked.cleanupComplete(),true);
 assert.deepEqual(f.calls,['create','remove:2','remove:2']);
});

test('duplicate live create IDs remain ambiguous even after acknowledged removal',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api);
 f.api.tabs.create=async()=>{f.calls.push('create');return {id:2};};
 await tracked.tabs.create(options);await tracked.tabs.create(options);await tracked.tabs.remove(2);
 assert.equal(tracked.cleanupComplete(),false);assert.deepEqual(f.calls,['create','create','remove:2']);
});

test('an old removal cannot clear an ID returned by a later create',async()=>{
 const f=fixture(),tracked=trackOwnedAccountTabs(f.api),created=deferred<BrowserTab>(),removed=deferred<void>();
 f.api.tabs.create=()=>{f.calls.push('create');return created.promise;};
 f.api.tabs.remove=()=>{f.calls.push('remove:2');return removed.promise;};
 const opening=tracked.tabs.create(options),closing=tracked.tabs.remove(2);
 created.resolve({id:2});await opening;removed.resolve();await closing;
 assert.equal(tracked.cleanupComplete(),false);assert.deepEqual(f.calls,['create','remove:2']);
});
