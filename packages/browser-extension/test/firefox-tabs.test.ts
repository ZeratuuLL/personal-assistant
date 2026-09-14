import test from 'node:test';
import assert from 'node:assert/strict';
import {firefoxAccountApi,type FirefoxBrowser} from '../src/firefox-tabs.js';

function fixture(){
 const containers=new Map<string,string>(),creates:{cookieStoreId:string}[]=[],windows:unknown[]=[];
 const tabs=new Map<number,{id:number;windowId:number}>();let next=1;
 const browser={
  contextualIdentities:{query:async({name}:{name:string})=>containers.has(name)?[{name,cookieStoreId:containers.get(name)!}]:[],create:async({name}:{name:string})=>{const cookieStoreId='firefox-container-'+(containers.size+1);containers.set(name,cookieStoreId);return {name,cookieStoreId};}},
  permissions:{contains:async()=>true},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async(id:number,options:unknown)=>{windows.push({id,options});}},
  tabs:{create:async(options:{cookieStoreId:string})=>{creates.push(options);const tab={id:next++,windowId:1};tabs.set(tab.id,tab);return tab;},get:async(id:number)=>tabs.get(id)!,update:async(id:number)=>tabs.get(id)!,remove:async(id:number)=>{tabs.delete(id);}},
  scripting:{executeScript:async(options:{target:{documentIds?:string[]}})=>{if(options.target.documentIds?.[0]==='stale')throw Error('stale document');return [{result:'ok',documentId:'current'}];}},
 } as unknown as FirefoxBrowser;
 return {browser,containers,creates,windows,tabs};
}
test('Firefox assigns stable distinct source/profile containers before tab creation',async()=>{
 const f=fixture();
 for(const [source,profile] of [['united','alice'],['united','bob'],['delta','alice'],['united','alice']]){
  const api=await firefoxAccountApi(f.browser,source!,profile!);await api.tabs.create({windowId:1,url:'about:blank',active:false});
 }
 assert.equal(f.containers.size,3);
 assert.deepEqual(f.creates.map(c=>c.cookieStoreId),['firefox-container-1','firefox-container-2','firefox-container-3','firefox-container-1']);
});
test('Firefox rejects ambiguous containers and actions on another request tab',async()=>{
 const f=fixture(),a=await firefoxAccountApi(f.browser,'united','alice'),b=await firefoxAccountApi(f.browser,'united','bob');
 const tab=await a.tabs.create({windowId:1,url:'about:blank',active:false});
 await assert.rejects(b.tabs.update(tab.id!,{active:true}));await assert.rejects(b.tabs.remove(tab.id!));
 f.browser.contextualIdentities.query=async()=>[{name:'pa:united:alice',cookieStoreId:'firefox-container-1'},{name:'pa:united:alice',cookieStoreId:'firefox-container-2'}];
 await assert.rejects(firefoxAccountApi(f.browser,'united','alice'));
});
test('human fallback restores the owned window and closes back into background',async()=>{
 const f=fixture(),api=await firefoxAccountApi(f.browser,'united','alice');const tab=await api.tabs.create({windowId:1,url:'about:blank',active:false});
 let removes=0;const remove=f.browser.tabs.remove;f.browser.tabs.remove=async id=>{removes++;await remove(id);};
 f.browser.tabs.query=async()=>assert.fail('successful removal needs no inventory');
 assert.deepEqual(f.windows,[]);await api.windows.update(1,{focused:true});await api.tabs.remove(tab.id!);
 assert.equal(removes,1);assert.equal(api.cleanupComplete(),true);
 assert.deepEqual(f.windows,[{id:1,options:{focused:true,state:'normal'}},{id:1,options:{state:'minimized'}}]);
});

test('positive absence clears only the missing owned tab and preserves window cleanup',async()=>{
 const f=fixture(),api=await firefoxAccountApi(f.browser,'united','alice');
 const a=await api.tabs.create({windowId:1,url:'about:blank',active:false}),b=await api.tabs.create({windowId:1,url:'about:blank',active:false});
 await api.windows.update(1,{focused:true});
 let removes=0,queries=0;
 f.browser.tabs.remove=async id=>{removes++;f.tabs.delete(id);throw Error('already absent');};
 f.browser.tabs.query=async options=>{queries++;assert.deepEqual(options,{});return [...f.tabs.values()].map(tab=>({id:tab.id,get url(){return assert.fail('must not read tab metadata');}}));};
 await api.tabs.remove(a.id!);assert.equal(api.cleanupComplete(),false);assert.equal(f.windows.length,1);
 await api.tabs.remove(b.id!);assert.equal(api.cleanupComplete(),true);
 assert.equal(removes,2);assert.equal(queries,2);
 assert.deepEqual(f.windows.at(-1),{id:1,options:{state:'minimized'}});
 await assert.rejects(api.tabs.remove(a.id!));assert.equal(removes,2);
});

for(const [name,inventory] of Object.entries({
 present:[{id:1}],moved:[{id:1,windowId:999,cookieStoreId:'firefox-container-999'}],
 notArray:{},nullEntry:[null],arrayEntry:[[]],missingId:[{}],duplicate:[{id:2},{id:2}],
 zeroId:[{id:0}],negativeId:[{id:-1}],fractionalId:[{id:1.5}],unsafeId:[{id:Number.MAX_SAFE_INTEGER+1}],stringId:[{id:'2'}],
}))test(`uncertain Firefox removal retains ownership and original error: ${name}`,async()=>{
 const f=fixture(),api=await firefoxAccountApi(f.browser,'united','alice');const tab=await api.tabs.create({windowId:1,url:'about:blank',active:false});
 const original=Error('native removal failed');let removes=0,queries=0;
 f.browser.tabs.remove=async()=>{removes++;throw original;};
 f.browser.tabs.query=async options=>{queries++;assert.deepEqual(options,{});return inventory;};
 await assert.rejects(api.tabs.remove(tab.id!),error=>error===original);
 assert.equal(api.cleanupComplete(),false);assert.equal(removes,1);assert.equal(queries,1);
});

test('inventory failure preserves the original removal error',async()=>{
 const f=fixture(),api=await firefoxAccountApi(f.browser,'united','alice');const tab=await api.tabs.create({windowId:1,url:'about:blank',active:false});
 const original=Error('removal failed');f.browser.tabs.remove=async()=>{throw original;};f.browser.tabs.query=async()=>{throw Error('inventory unavailable');};
 await assert.rejects(api.tabs.remove(tab.id!),error=>error===original);assert.equal(api.cleanupComplete(),false);
});
test('Firefox preserves stale-document rejection without a retry',async()=>{
 const f=fixture(),api=await firefoxAccountApi(f.browser,'united','alice');const tab=await api.tabs.create({windowId:1,url:'about:blank',active:false});
 await assert.rejects(api.scripting.executeScript({target:{tabId:tab.id!,documentIds:['stale']},injectImmediately:true,world:'ISOLATED',func:()=>true,args:[]}));
});

test('a managed Firefox with no windows creates a background window before the account tab',async()=>{
 const f=fixture();let created=0;f.browser.windows.getAll=async()=>[];
 f.browser.windows.create=async options=>{created++;assert.deepEqual(options,{url:'about:blank',type:'normal',focused:false,state:'minimized'});return {id:9,type:'normal'};};
 const api=await firefoxAccountApi(f.browser,'united','alice');
 assert.deepEqual(await api.windows.getAll({windowTypes:['normal']}),[{id:9,type:'normal'}]);assert.equal(created,1);assert.deepEqual(f.windows,[]);
});
test('an existing normal Firefox window is reused without creating or focusing another',async()=>{
 const f=fixture();f.browser.windows.create=async()=>{assert.fail('unexpected window creation');};
 const api=await firefoxAccountApi(f.browser,'united','alice');assert.deepEqual(await api.windows.getAll({windowTypes:['normal']}),[{id:1,type:'normal'}]);assert.deepEqual(f.windows,[]);
});

test('headless Delta keeps its owned tab active in a normal virtual window and cannot show verification',async()=>{
 const f=fixture(),api=await firefoxAccountApi(f.browser,'delta','alice','headless');
 const tab=await api.tabs.create({windowId:1,url:'https://www.delta.com/',active:false});
 assert.deepEqual(f.creates,[{windowId:1,url:'https://www.delta.com/',active:true,cookieStoreId:'firefox-container-1'}]);
 assert.deepEqual(f.windows,[{id:1,options:{state:'normal'}}]);
 await assert.rejects(api.windows.update(1,{focused:true}));
 await api.tabs.remove(tab.id!);assert.equal(f.windows.length,1);
 await assert.rejects(firefoxAccountApi(f.browser,'united','alice','headless'));
});
