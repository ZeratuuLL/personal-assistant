import type {FirefoxRuntimeMode} from './firefox-mode.js';
import type {TabsApi} from './account-tabs.js';
import {AccountTabError} from './account-tabs.js';
import {validScope} from './account-protocol.js';

interface Container {cookieStoreId:string;name:string}
export interface FirefoxBrowser extends Omit<TabsApi,'tabs'|'windows'> {
 contextualIdentities:{query(options:{name:string}):Promise<Container[]>;create(options:{name:string;color:string;icon:string}):Promise<Container>};
 windows:{create(options:{url:'about:blank';type:'normal';focused:false;state:'minimized'|'normal'}):Promise<{id?:number;type?:string}>;getAll(options:{windowTypes:['normal']}):Promise<{id?:number;type?:string}[]>;update(id:number,options:{focused?:boolean;state?:'normal'|'minimized'}):Promise<unknown>};
 tabs:Omit<TabsApi['tabs'],'create'> & {create(options:{windowId:number;url:string;active:boolean;cookieStoreId:string}):ReturnType<TabsApi['tabs']['create']>};
}
// This API is scoped to one fixed source/profile before any page is created.
// Firefox enforces cookie/local-storage isolation; identity checks still run.
export async function firefoxAccountApi(browser:FirefoxBrowser,source:string,profile:string,mode:FirefoxRuntimeMode='headed'):Promise<TabsApi & {cleanupComplete():boolean}> {
 if(!validScope({source,profile})||!['headed','headless'].includes(mode)||(mode==='headless'&&source!=='delta'))throw new AccountTabError('contract-unobserved');
 const name=`pa:${source}:${profile}`;
 const existing=await browser.contextualIdentities.query({name});
 if(existing.length>1)throw new AccountTabError('browser-required');
 const container=existing[0]??await browser.contextualIdentities.create({name,color:source==='united'?'blue':'red',icon:'briefcase'});
 if(container.name!==name||!/^firefox-container-\d+$/.test(container.cookieStoreId))throw new AccountTabError('browser-required');
 const owned=new Map<number,number>();
 const shown=new Set<number>();
 return {
  cleanupComplete:()=>owned.size===0,
  permissions:browser.permissions,
  windows:{
   getAll:async options=>{
    const windows=await browser.windows.getAll(options);
    if(windows.some(window=>window.type==='normal'&&Number.isInteger(window.id)))return windows;
    // The managed process can outlive its last window on macOS. Recreate only
    // its blank background window; account tabs still use the selected container.
    const window=await browser.windows.create({url:'about:blank',type:'normal',focused:false,state:mode==='headless'?'normal':'minimized'});
    if(window.type!=='normal'||!Number.isInteger(window.id))throw new AccountTabError('browser-required');
    return [window];
   },
   update:async(id,options)=>{
    if(mode==='headless'||![...owned.values()].includes(id))throw new AccountTabError('browser-required');
    shown.add(id);return browser.windows.update(id,{...options,state:'normal'});
   },
  },
  tabs:{
   onUpdated:browser.tabs.onUpdated,
   create:async options=>{
    if(mode==='headless')await browser.windows.update(options.windowId,{state:'normal'});
    const tab=await browser.tabs.create({...options,active:mode==='headless',cookieStoreId:container.cookieStoreId});
    if(tab.id!==undefined)owned.set(tab.id,options.windowId);
    return tab;
   },
   update:async(id,options)=>{
    if(!owned.has(id))throw new AccountTabError('browser-required');
    return browser.tabs.update(id,options);
   },
   get:id=>browser.tabs.get(id),
   remove:async id=>{
    if(!owned.has(id))throw new AccountTabError('browser-required');
    const windowId=owned.get(id)!;
    await browser.tabs.remove(id);owned.delete(id);
    if(shown.has(windowId)&&![...owned.values()].includes(windowId)){
     shown.delete(windowId);
     await browser.windows.update(windowId,{state:'minimized'}).catch(()=>{});
    }
   },
  },
  // Preserve native MAIN/ISOLATED execution and documentId rejection. In
  // particular, never substitute a tabId-only retry after a navigation.
  scripting:{executeScript:async options=>{
   if(!owned.has(options.target.tabId))throw new AccountTabError('browser-required');
   const values=await browser.scripting.executeScript(options);
   if(values.some(value=>'error' in value))throw new AccountTabError('injection-failed');
   return values;
  }},
 };
}
export async function backgroundFirefox(browser:FirefoxBrowser):Promise<void> {
 for(const window of await browser.windows.getAll({windowTypes:['normal']})){
  if(window.id!==undefined)await browser.windows.update(window.id,{state:'minimized'});
 }
}
