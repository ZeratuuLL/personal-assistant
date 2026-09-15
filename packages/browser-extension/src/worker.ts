import {firefoxModeCapability,firefoxModeAllows,validFirefoxMode,type FirefoxRuntimeMode} from './firefox-mode.js';
import {localBridgeAvailable} from './local-bridge-probe.js';
import {backgroundFirefox,firefoxAccountApi,type FirefoxBrowser} from './firefox-tabs.js';
import {performDeltaDomSearch} from './delta-dom-search-flow.js';
import {validDeltaDomSearchRequest} from './delta-dom-search-protocol.js';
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
declare const PA_FIREFOX:boolean;
declare const browser:FirefoxBrowser & Omit<typeof chrome,'action'> & {browserAction:typeof chrome.action};
const platform=PA_FIREFOX?browser:chrome;
const action=PA_FIREFOX?browser.browserAction:chrome.action;
if(!PA_FIREFOX)importScripts('config.js');
let socket: WebSocket | undefined, heartbeat: ReturnType<typeof setInterval> | undefined;
let fastReconnect=0,probing=false;
let active: AbortController | undefined, ready = false;
let runtimeMode:FirefoxRuntimeMode|undefined;
let activeScope:{id:string;source:string;profile:string}|undefined;
let activeRouted=false;
const badge = (text: string) => { void action.setBadgeText({text}).catch(() => {}); };
function connect(): void {
  if (probing || socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  if (!PA_FIREFOX) { openConnection(); return; }
  probing=true;
  void localBridgeAvailable(BRIDGE.url).then(available=>{probing=false;if(available)openConnection();});
}
function openConnection(): void {
  if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) return;
  const current = new WebSocket(BRIDGE.url); socket = current; ready = false; runtimeMode=undefined;
  current.onopen = () => {
    const base=binding();
    current.send(JSON.stringify({type:'hello', token:BRIDGE.token, ...base,capabilities:PA_FIREFOX?[...base.capabilities,firefoxModeCapability]:base.capabilities}));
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
    if (exactKeys(message, PA_FIREFOX?['type','runtimeMode']:['type']) && message.type === 'ready' && (!PA_FIREFOX||validFirefoxMode(message.runtimeMode))) { runtimeMode=PA_FIREFOX?message.runtimeMode as FirefoxRuntimeMode:undefined;ready = true; badge('ON'); return; }
    if((PA_FIREFOX||activeRouted)&&ready&&exactKeys(message,['type','id','source','profile',...(PA_FIREFOX?['runtimeMode']:[])])&&message.type==='account-cancel'){
      if(activeScope&&message.id===activeScope.id&&message.source===activeScope.source&&message.profile===activeScope.profile&&(!PA_FIREFOX||message.runtimeMode===runtimeMode))active?.abort();
      return;
    }
    if (ready && exactKeys(message,['type','id','request',...(PA_FIREFOX?['runtimeMode']:[]),...(message&&typeof message==='object'&&Object.hasOwn(message,'routingVersion')?['routingVersion']:[])]) && (!Object.hasOwn(message,'routingVersion')||message.routingVersion===1) && message.type==='account-command' &&
        typeof message.id==='string' && /^[a-f0-9]{32}$/.test(message.id) && (validAccountRequest(message.request)||validDeltaSearchRequest(message.request)||validUnitedSearchRequest(message.request)||validDeltaDomSearchRequest(message.request))) {
      const request=message.request, scope={source:request.source,profile:request.profile},routed=message.routingVersion===1,requiresCleanup=PA_FIREFOX||routed;
      if(request.action==='recover'&&((request.humanPolicy!==undefined&&!routed)||(routed&&request.humanPolicy===undefined))){request.credential.username='';request.credential.password='';current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,...(requiresCleanup?{cleanupComplete:true}:{})}));return;}
      if(PA_FIREFOX&&(!runtimeMode||message.runtimeMode!==runtimeMode||!firefoxModeAllows(runtimeMode,request))){
        if(request.action==='recover'){request.credential.username='';request.credential.password='';}
        current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,cleanupComplete:true}));return;
      }
      if(active){current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,...(requiresCleanup?{cleanupComplete:false}:{})}));return;}
      const controller=new AbortController();active=controller;activeScope={id:message.id,...scope};activeRouted=routed;badge('RUN');
      let api:(TabsApi & {cleanupComplete?:()=>boolean})|undefined;
      try {
        api=PA_FIREFOX?await firefoxAccountApi(browser,request.source,request.profile,runtimeMode):routed?trackOwnedAccountTabs(chrome):chrome;
        const result=request.action==='delta-dom-search'?await performDeltaDomSearch(request,api,controller.signal,undefined,PA_FIREFOX):request.action==='united-search'?await performUnitedSearch(request,api,controller.signal,undefined,{observeTiming:PA_FIREFOX}):request.action==='delta-search'?await performDeltaSearch(request,api,controller.signal):await performAccount(request,api,controller.signal,(request.action==='recover'||request.action==='manual')?()=>{
          if(socket!==current||current.readyState!==WebSocket.OPEN)throw new Error('disconnected');
          current.send(JSON.stringify({type:'account-progress',id:message.id,...scope,event:'verification-ready'}));badge('USER');
        }:undefined,PA_FIREFOX);
        if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:true,result,...(requiresCleanup?{cleanupComplete:api.cleanupComplete?.()===true}:{})}));
      } catch {
        if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'account-result',id:message.id,...scope,ok:false,...(requiresCleanup?{cleanupComplete:api===undefined||api.cleanupComplete?.()===true}:{})}));
      } finally {
        if(request.action==='recover'){request.credential.username='';request.credential.password='';}
        if(active===controller){active=undefined;activeScope=undefined;activeRouted=false;badge(ready?'ON':'OFF');}
      }
      return;
    }
    // Firefox accepts only the scoped account-command envelope above. Legacy
    // public-resource commands have no runtime mode and remain Chrome-only.
    if(PA_FIREFOX)return;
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
  if (!await platform.alarms.get('local-reconnect')) await platform.alarms.create('local-reconnect', {periodInMinutes:0.5});
  connect();
}
platform.runtime.onInstalled.addListener(() => { void activate().catch(() => badge('ERR')); });
platform.runtime.onStartup.addListener(() => { void activate().catch(() => badge('ERR')); });
platform.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'local-reconnect') connect(); });
if(PA_FIREFOX)setInterval(connect,1000);
void (async()=>{if(PA_FIREFOX)await backgroundFirefox(browser);await activate();})().catch(()=>badge('ERR'));
