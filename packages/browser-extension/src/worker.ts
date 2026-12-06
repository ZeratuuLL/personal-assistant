import {performDeltaDomSearch} from './delta-dom-search-flow.js';
import {validDeltaDomSearchRequest} from './delta-dom-search-protocol.js';
import {performAlaskaSearch} from './alaska-search-flow.js';
import {validAlaskaSearchRequest} from './alaska-search-protocol.js';
import {performUnitedSearch} from './united-search-flow.js';
import {validUnitedSearchRequest} from './united-search-protocol.js';
import {performDeltaSearch} from './delta-search-flow.js';
import {validDeltaSearchRequest} from './delta-search-protocol.js';
import {performAccount} from './account-flow.js';
import {trackOwnedAccountTabs} from './owned-account-tabs.js';
import {validAccountRequest} from './account-protocol.js';
import type {TabsApi} from './account-tabs.js';
import {checkResources} from './operations.js';
import {probeSession} from './session-probe.js';
import {binding, requestContext, exactKeys, capabilities} from './protocol.js';
declare function importScripts(...urls: string[]): void;
declare const BRIDGE: {url: string; token: string};
type Event<T> = {addListener(callback: T): void};
declare const chrome: TabsApi & {
  runtime: {onInstalled: Event<() => void>; onStartup: Event<() => void>};
  action: {setBadgeText(value: {text: string}): Promise<void>};
  alarms: {get(name: string): Promise<unknown>; create(name: string, options: {periodInMinutes: number}): Promise<void>; onAlarm: Event<(alarm: {name: string}) => void>};
};
importScripts('config.js');
let socket: WebSocket | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
let fastReconnect=0;
let active: AbortController | undefined, ready = false;
let activeScope:{id:string;source:string;profile:string}|undefined;
let activeRouted=false;
const badge = (text: string) => { void chrome.action.setBadgeText({text}).catch(() => {}); };
function connect(): void {
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  const current = new WebSocket(BRIDGE.url); socket = current; ready = false;
  current.onopen = () => {
    const base=binding();
    current.send(JSON.stringify({type:'hello', token:BRIDGE.token, ...base,capabilities:base.capabilities}));
    heartbeat = setInterval(() => { if (current.readyState === WebSocket.OPEN) current.send(JSON.stringify({type:'ping'})); }, 20000);
  };
  current.onclose = () => {
    if (socket !== current) return;
    if(ready)fastReconnect=10;
    clearInterval(heartbeat); heartbeat = undefined; socket = undefined; ready = false;
    active?.abort(); badge('OFF');
    if(fastReconnect>0){fastReconnect--;setTimeout(connect,500);}
  };
  current.onerror = () => { badge('OFF'); };
  current.onmessage = async event => {
    let message: unknown; try { message = JSON.parse(String(event.data)); } catch { return; }
    if (exactKeys(message, ['type']) && message.type === 'ready') { ready = true; badge('ON'); return; }
    if(activeRouted&&ready&&exactKeys(message,['type','id','source','profile'])&&message.type==='account-cancel'){
      if(activeScope&&message.id===activeScope.id&&message.source===activeScope.source&&message.profile===activeScope.profile)active?.abort();
      return;
    }
    if (ready && exactKeys(message,['type','id','request',...(message&&typeof message==='object'&&Object.hasOwn(message,'routingVersion')?['routingVersion']:[])]) && (!Object.hasOwn(message,'routingVersion')||message.routingVersion===1) && message.type==='account-command' &&
        typeof message.id==='string' && /^[a-f0-9]{32}$/.test(message.id) && (validAccountRequest(message.request)||validDeltaSearchRequest(message.request)||validUnitedSearchRequest(message.request)||validDeltaDomSearchRequest(message.request)||validAlaskaSearchRequest(message.request))) {
      const request=message.request, scope={source:request.source,profile:request.profile},routed=message.routingVersion===1,requiresCleanup=routed;
      if(request.action==='recover'&&((request.humanPolicy!==undefined&&!routed)||(routed&&request.humanPolicy===undefined))){request.credential.username='';request.credential.password='';current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,...(requiresCleanup?{cleanupComplete:true}:{})}));return;}
      if(active){current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,...(requiresCleanup?{cleanupComplete:false}:{})}));return;}
      const controller=new AbortController();active=controller;activeScope={id:message.id,...scope};activeRouted=routed;badge('RUN');
      let api:(TabsApi & {cleanupComplete?:()=>boolean})|undefined;
      try {
        api=routed?trackOwnedAccountTabs(chrome):chrome;
        const result=request.action==='alaska-search'?await performAlaskaSearch(request,api,controller.signal):request.action==='delta-dom-search'?await performDeltaDomSearch(request,api,controller.signal):request.action==='united-search'?await performUnitedSearch(request,api,controller.signal):request.action==='delta-search'?await performDeltaSearch(request,api,controller.signal):await performAccount(request,api,controller.signal,(request.action==='recover'||request.action==='manual')?()=>{
          if(socket!==current||current.readyState!==WebSocket.OPEN)throw new Error('disconnected');
          current.send(JSON.stringify({type:'account-progress',id:message.id,...scope,event:'verification-ready'}));badge('USER');
        }:undefined);
        if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:true,result,...(requiresCleanup?{cleanupComplete:api.cleanupComplete?.()===true}:{})}));
      } catch {
        if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,...(requiresCleanup?{cleanupComplete:api===undefined||api.cleanupComplete?.()===true}:{})}));
      } finally {
        if(request.action==='recover'){request.credential.username='';request.credential.password='';}
        if(active===controller){active=undefined;activeScope=undefined;activeRouted=false;badge(ready?'ON':'OFF');}
      }
      return;
    }
    if (!ready || !exactKeys(message, ['type','id','operation','source','profile']) || message.type !== 'command' ||
        typeof message.id !== 'string' || !/^[a-f0-9]{32}$/.test(message.id) || !capabilities.some(op => op === message.operation)) return;
    try { requestContext(message.source,message.profile); } catch { return; }
    const scope = {source:message.source,profile:message.profile};
    if (active) { current.send(JSON.stringify({type:'result', id:message.id, ...scope, ok:false})); return; }
    const controller = new AbortController(); active = controller; badge('RUN');
    try {
      const result = await (message.operation === 'delta-resources' ? checkResources : probeSession)(fetch, controller.signal);
      if (socket === current && current.readyState === WebSocket.OPEN) current.send(JSON.stringify({type:'result', id:message.id, ...scope, ok:true, result}));
    } catch {
      if (socket === current && current.readyState === WebSocket.OPEN) current.send(JSON.stringify({type:'result', id:message.id, ...scope, ok:false}));
    } finally { if (active === controller) { active = undefined; badge(ready ? 'ON' : 'OFF'); } }
  };
}
async function activate(): Promise<void> {
  if (!await chrome.alarms.get('local-reconnect')) await chrome.alarms.create('local-reconnect', {periodInMinutes:0.5});
  connect();
}
chrome.runtime.onInstalled.addListener(() => { void activate().catch(() => badge('ERR')); });
chrome.runtime.onStartup.addListener(() => { void activate().catch(() => badge('ERR')); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'local-reconnect') connect(); });
void activate().catch(()=>badge('ERR'));
