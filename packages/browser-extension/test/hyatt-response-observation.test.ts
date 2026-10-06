import test from 'node:test';
import assert from 'node:assert/strict';
import {HotelTabs,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';

const home='https://www.hyatt.com/en-US/home';
// The production passive observer over a scripted Chrome API: no navigation,
// no MAIN-world read, and only the owned tab is ever inspected.
async function fixture(read:(tab:HotelTab)=>{documentId:string;result:unknown}[]|Promise<never>=()=>[{documentId:'doc-a',result:'ready'}]){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/',windowId:1}]]),created=new Set<(tab:HotelTab)=>void>(),injections:any[]=[];let next=2;
 const api:HotelBrowserApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener:fn=>{created.add(fn);},removeListener:fn=>{created.delete(fn);}},
   create:async options=>{const tab={id:next++,...options};tabs.set(tab.id,tab);for(const fn of created)fn(tab);return tab;},
   update:async(id,options)=>{const tab=tabs.get(id);if(!tab)throw Error('No tab');Object.assign(tab,options);return tab;},
   query:async()=>[...tabs.values()],get:async id=>{const tab=tabs.get(id);if(!tab)throw Error('No tab');return {...tab};},remove:async id=>{tabs.delete(id);}},
  scripting:{executeScript:async<T>(options:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{injections.push(options);return read(tabs.get(options.target.tabId)!) as {documentId:string;result:T}[];}},
  runtime:{id:'extension',getURL:file=>'chrome-extension://extension/'+file,onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 const owned=new HotelTabs(api,new AbortController().signal,'hyatt');await owned.initialize();const id=await owned.openHyattAccount();
 const set=(values:Partial<HotelTab>)=>{const tab=tabs.get(id)!;delete tab.pendingUrl;Object.assign(tab,values);};
 return {owned,id,set,tabs,injections};
}

test('in-flight, blank and loading documents are pending',async()=>{
 for(const values of [{url:hyattTraditionalLoginUrl,pendingUrl:home},{url:'about:blank'},{url:''}]){
  const f=await fixture();f.set(values);assert.deepEqual(await f.owned.hyattResponseObservation(f.id),{state:'pending'});
 }
 for(const read of [()=>[{documentId:'doc-a',result:'loading'}],()=>[{documentId:'doc-a',result:'untrusted'}],()=>[],()=>Promise.reject(Error('Frame was removed'))]){
  const f=await fixture(read as never);f.set({url:home,status:'loading'});assert.deepEqual(await f.owned.hyattResponseObservation(f.id),{state:'pending'});
 }
});

test('a document that changes between reads is pending',async()=>{
 const f=await fixture(tab=>{const url=tab.url;tab.url=home+'?next';return [{documentId:'doc-a',result:url===home?'ready':'loading'}];});
 f.set({url:home});assert.deepEqual(await f.owned.hyattResponseObservation(f.id),{state:'pending'});
 const g=await fixture(tab=>{tab.pendingUrl=home+'?next';return [{documentId:'doc-a',result:'ready'}];});
 g.set({url:home});assert.deepEqual(await g.owned.hyattResponseObservation(g.id),{state:'pending'});
});

test('a ready traditional document returns its pin and a ready Hyatt document is a departure',async()=>{
 const f=await fixture();f.set({url:hyattTraditionalLoginUrl,status:'complete'});
 assert.deepEqual(await f.owned.hyattResponseObservation(f.id),{state:'traditional',pin:{documentId:'doc-a',href:hyattTraditionalLoginUrl}});
 f.set({url:home,status:'complete'});assert.deepEqual(await f.owned.hyattResponseObservation(f.id),{state:'departed',documentId:'doc-a',href:home});
 // Passive and isolated: the exact committed URL is the only expected href.
 for(const injection of f.injections){assert.equal(injection.world,'ISOLATED');assert.equal(injection.func,hyattNativeResultDocument);assert.deepEqual(injection.target,{tabId:f.id});}
 assert.deepEqual(f.injections.map(injection=>injection.args[0]),[hyattTraditionalLoginUrl,home]);
});

test('off-origin or credentialed commits fail closed and unowned tabs are refused',async()=>{
 for(const url of ['https://login.example/callback','http://www.hyatt.com/en-US/home','https://user:pass@www.hyatt.com/en-US/home','https://hyatt.com/']){
  const f=await fixture();f.set({url});await assert.rejects(f.owned.hyattResponseObservation(f.id),{reason:'site-changed'});assert.equal(f.injections.length,0);
 }
 const f=await fixture();await assert.rejects(f.owned.hyattResponseObservation(1),{reason:'site-changed'});assert.equal(f.injections.length,0);
});
