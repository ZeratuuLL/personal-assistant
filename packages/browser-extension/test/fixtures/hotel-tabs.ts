import { HiltonTabAdapter } from '../../src/hotel/providers/hilton/tab-adapter.js';
import { IhgTabAdapter } from '../../src/hotel/providers/ihg/tab-adapter.js';
import { MarriottTabAdapter } from '../../src/hotel/providers/marriott/tab-adapter.js';
import type { HotelBrowserApi, HotelTab } from '../../src/hotel/runtime.js';

// Closed construction helper for callers that select a source at runtime.
export function createHotelTabs(api: HotelBrowserApi, signal: AbortSignal, source?: 'hilton'): HiltonTabAdapter;
export function createHotelTabs(api: HotelBrowserApi, signal: AbortSignal, source: 'ihg'): IhgTabAdapter;
export function createHotelTabs(api: HotelBrowserApi, signal: AbortSignal, source: 'marriott'): MarriottTabAdapter;
export function createHotelTabs(api: HotelBrowserApi, signal: AbortSignal, source: 'hilton' | 'ihg' | 'marriott'): HiltonTabAdapter | IhgTabAdapter | MarriottTabAdapter;
export function createHotelTabs(api: HotelBrowserApi, signal: AbortSignal, source: 'hilton' | 'ihg' | 'marriott' = 'hilton') {
    switch (source) {
        case 'ihg': return new IhgTabAdapter(api, signal);
        case 'marriott': return new MarriottTabAdapter(api, signal);
        case 'hilton': return new HiltonTabAdapter(api, signal);
    }
}

export function hotelTabFixture(){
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
 return {api,tabs,created,injections,own:()=>createHotelTabs(api,new AbortController().signal)};
}