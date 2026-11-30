// Browser side of chain A (A1 node LC). A double that connects to the real
// account host over the host's own loopback socket and runs the real extension
// account operation (`performAccount`) against a fake tab interface.
//
// The extension's service worker (`browser-extension/src/worker.ts`) cannot be
// imported here: it runs on load and needs the browser's globals. `attachBrowser`
// mirrors its account message handling (hello, ready, ping, account-command,
// account-progress, account-result, account-cancel); everything below that line
// is the extension's own code. No browser, provider, account or real password.
import {WebSocket} from 'ws';
import {binding,exactKeys} from '../../../../browser-extension/src/protocol.js';
import {firefoxModeCapability} from '../../../../browser-extension/src/firefox-mode.js';
import {performAccount} from '../../../../browser-extension/src/account-flow.js';
import {trackOwnedAccountTabs} from '../../../../browser-extension/src/owned-account-tabs.js';
import {validAccountRequest,type AccountRequest,type PageState} from '../../../../browser-extension/src/account-protocol.js';
import type {TabsApi} from '../../../../browser-extension/src/account-tabs.js';

// Socket frames in flight between the host and the double, and connections being
// opened. The controlled clock stands still while either is non-zero, so loopback
// latency never counts as simulated time. Both ends live in this process: every
// frame sent on an open socket is one `message` event on its peer.
export const wire={frames:0,connecting:0};
const send=WebSocket.prototype.send,emit=WebSocket.prototype.emit;
WebSocket.prototype.send=function(this:WebSocket,...args:unknown[]):void {
 if(this.readyState===WebSocket.OPEN)wire.frames++;
 return (send as (...values:unknown[])=>void).apply(this,args);
} as typeof WebSocket.prototype.send;
WebSocket.prototype.emit=function(this:WebSocket,event:string|symbol,...args:unknown[]):boolean {
 if(event==='message')wire.frames=Math.max(0,wire.frames-1);
 else if(event==='close')wire.frames=0;
 return (emit as (...values:unknown[])=>boolean).call(this,event,...args);
} as typeof WebSocket.prototype.emit;

export const syntheticIdentity='SYNTHETIC_ACCOUNT';
export const placeholderCredential={username:'synthetic@example.invalid',password:'SYNTHETIC_PLACEHOLDER'} as const;
type Action=AccountRequest['action'];
// What the person has made of the owned tab `since` milliseconds after the prompt.
export interface HumanPage {state:PageState;signedIn?:boolean;document?:number}
export interface PageOptions {
 human(since:number):HumanPage;
 // Simulated work before the owned tab exists (the tab interface answering late).
 beforeOpen?(action:Action):Promise<void>;
}
export interface PageDouble {
 api:TabsApi;
 begin(action:Action):void;
 prompted():void;
 promptAt:number|undefined;
 prompts:number;
 created:{id:number;at:number;action:Action}[];
 removed:{id:number;at:number}[];
 open:Set<number>;
 scripts:number;
 // Calls that reached a tab after it was closed.
 late:number;
 focus:number;
 listeners:number;
 typed:{action:string;at:number;afterPrompt:boolean;placeholder:boolean}[];
 unexpected:string[];
 polls:{since:number;state:PageState}[];
 signedIn:boolean;
}
// One browser's fake tab interface for one source. Before the prompt it shows the
// provider's sign-in form; a recovery types the placeholder identifier and password
// into it and then meets a verification challenge. After the prompt the page is
// whatever `human` says the person has done.
export function pageDouble(source:'delta'|'united',options:PageOptions):PageDouble {
 const home=source==='delta'?'https://www.delta.com/':'https://www.united.com/en/us/myunited';
 let next=1,action:Action='check',form:'identifier'|'password'|'challenge'='identifier',listener:unknown,waiting=false;
 // The person acts only in the tab of the command that prompted them.
 const human=():HumanPage|undefined=>waiting?options.human(Date.now()-f.promptAt!):undefined;
 const observe=():{state:PageState;document:string}=>{
  const person=human();
  if(person?.signedIn)f.signedIn=true;
  if(f.signedIn)return {state:'signed-in',document:'signed-in'};
  if(person)return {state:person.state,document:'human-'+(person.document??0)};
  return {state:form==='challenge'?'verification-required':form,document:'form-'+form};
 };
 const identity=()=>observe().state==='signed-in'?{state:'authenticated',identity:syntheticIdentity}:{state:'signed-out'};
 const f:PageDouble={
  promptAt:undefined,prompts:0,created:[],removed:[],open:new Set(),scripts:0,late:0,focus:0,listeners:0,typed:[],unexpected:[],polls:[],signedIn:false,
  begin:value=>{action=value;form='identifier';waiting=false;},
  prompted:()=>{f.prompts++;f.promptAt??=Date.now();waiting=true;},
  api:{
   permissions:{contains:async()=>true},
   windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{f.focus++;return {};}},
   tabs:{
    onUpdated:{addListener:value=>{listener=value;f.listeners++;},removeListener:value=>{if(listener===value){listener=undefined;f.listeners--;}}},
    create:async()=>{
     const opening=action;await options.beforeOpen?.(opening);
     const id=next++;f.open.add(id);f.created.push({id,at:Date.now(),action:opening});return {id,windowId:1};
    },
    update:async id=>{if(!f.open.has(id)){f.late++;throw Error('synthetic tab gone');}return {id,windowId:1};},
    get:async id=>{if(!f.open.has(id))throw Error('synthetic tab gone');return {id,windowId:1,status:'complete',url:home};},
    remove:async id=>{if(!f.open.delete(id))throw Error('synthetic tab gone');f.removed.push({id,at:Date.now()});},
   },
   scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
    if(!f.open.has(o.target.tabId)){f.late++;throw Error('synthetic tab gone');}
    f.scripts++;
    // The reply names the document the script ran in, before any change it causes.
    const seen=observe(),documentId=`synthetic-${o.target.tabId}-${seen.document}`,name=o.func.name;
    let result:unknown;
    if(name==='documentReadiness')result='ready';
    else if(name==='airlineIdentity')result=o.args[1]==='install'?'installed':identity();
    else if(name==='unitedAccountSummaryIdentity')result=identity();
    else if(name==='deltaLoginEntryUnavailable')result=false;
    else if(name==='accountPage'){
     const step=String(o.args[1]),credential=o.args[2] as {username?:string;password?:string}|undefined;
     if(step==='inspect-shape')result={state:seen.state,formShape:null};
     else if(step==='inspect'){result=seen.state;if(human())f.polls.push({since:Date.now()-f.promptAt!,state:seen.state});}
     else if((step==='identifier'&&form==='identifier')||(step==='password'&&form==='password')){
      f.typed.push({action:step,at:Date.now(),afterPrompt:f.promptAt!==undefined,
       placeholder:step==='identifier'?credential?.username===placeholderCredential.username:credential?.password===placeholderCredential.password});
      form=step==='identifier'?'password':'challenge';result='submitted';
     }else{f.unexpected.push('accountPage:'+step);throw Error('synthetic page action not expected');}
    }else{f.unexpected.push(name);throw Error('synthetic script not expected');}
    return [{documentId,result:result as T}];
   }},
  },
 };
 return f;
}

export interface BrowserLog {
 connections:number;pings:number;
 commands:{at:number;route:string;action:Action;id:string}[];
 progress:{at:number;route:string}[];
 results:{at:number;route:string;action:Action;ok:boolean;status?:string;cleanupComplete?:boolean}[];
 cancels:{at:number;route:string}[];
}
export const browserLog=():BrowserLog=>({connections:0,pings:0,commands:[],progress:[],results:[],cancels:[]});
// Connects `connectAfterMs` simulated milliseconds from now, as a browser whose
// extension finds the host a little later. `gone` resolves once its socket has
// closed (or at once if it never connected) and stops any later connection.
export function attachBrowser(o:{route:'chrome'|'firefox';port:number;token:string;extensionId:string;origin?:string;page:PageDouble;log:BrowserLog;connectAfterMs:number}):{gone():Promise<void>} {
 const firefox=o.route==='firefox';
 let socket:WebSocket|undefined,ready=false,runtimeMode:unknown,stopped=false,heartbeat:ReturnType<typeof setTimeout>|undefined;
 let active:AbortController|undefined,scope:{id:string;source:string;profile:string}|undefined,activeRouted=false;
 let closed!:()=>void;const gone=new Promise<void>(resolve=>{closed=resolve;});
 const receive=async(current:WebSocket,message:unknown):Promise<void>=>{
  if(exactKeys(message,firefox?['type','runtimeMode']:['type'])&&message.type==='ready'){runtimeMode=firefox?message.runtimeMode:undefined;ready=true;return;}
  if(exactKeys(message,['type'])&&message.type==='pong')return;
  if((firefox||activeRouted)&&ready&&exactKeys(message,['type','id','source','profile',...(firefox?['runtimeMode']:[])])&&message.type==='account-cancel'){
   o.log.cancels.push({at:Date.now(),route:o.route});
   if(scope&&message.id===scope.id&&message.source===scope.source&&message.profile===scope.profile&&(!firefox||message.runtimeMode===runtimeMode))active?.abort();
   return;
  }
  const routedEnvelope=!!message&&typeof message==='object'&&Object.hasOwn(message,'routingVersion');
  if(!ready||!exactKeys(message,['type','id','request',...(firefox?['runtimeMode']:[]),...(routedEnvelope?['routingVersion']:[])])||(routedEnvelope&&message.routingVersion!==1)||
     message.type!=='account-command'||typeof message.id!=='string'||!/^[a-f0-9]{32}$/.test(message.id)||!validAccountRequest(message.request))return;
  const request=message.request,id=message.id,routed=message.routingVersion===1,requiresCleanup=firefox||routed;
  const target={source:request.source,profile:request.profile};
  const reply=(body:Record<string,unknown>)=>{if(socket===current&&current.readyState===WebSocket.OPEN)current.send(JSON.stringify({type:'account-result',id,...target,...body}));};
  o.log.commands.push({at:Date.now(),route:o.route,action:request.action,id});
  if((firefox&&message.runtimeMode!==runtimeMode)||active){reply({ok:false,...(requiresCleanup?{cleanupComplete:!active}:{})});return;}
  const controller=new AbortController();active=controller;scope={id,...target};activeRouted=routed;
  const api=trackOwnedAccountTabs(o.page.api);o.page.begin(request.action);
  try{
   const result=await performAccount(request,api,controller.signal,request.action==='recover'||request.action==='manual'?()=>{
    if(socket!==current||current.readyState!==WebSocket.OPEN)throw new Error('disconnected');
    current.send(JSON.stringify({type:'account-progress',id,...target,event:'verification-ready'}));
    o.log.progress.push({at:Date.now(),route:o.route});o.page.prompted();
   }:undefined,firefox);
   const cleanupComplete=api.cleanupComplete();
   o.log.results.push({at:Date.now(),route:o.route,action:request.action,ok:true,status:String((result as {status?:unknown}).status),cleanupComplete});
   reply({ok:true,result,...(requiresCleanup?{cleanupComplete}:{})});
  }catch{
   o.log.results.push({at:Date.now(),route:o.route,action:request.action,ok:false,cleanupComplete:api.cleanupComplete()});
   reply({ok:false,...(requiresCleanup?{cleanupComplete:api.cleanupComplete()}:{})});
  }finally{
   if(request.action==='recover'){request.credential.username='';request.credential.password='';}
   if(active===controller){active=undefined;scope=undefined;activeRouted=false;}
  }
 };
 const timer=setTimeout(()=>{
  if(stopped)return;
  wire.connecting++;let settled=false;const settle=()=>{if(!settled){settled=true;wire.connecting--;}};
  const current=new WebSocket(`ws://127.0.0.1:${o.port}/browser`,{origin:o.origin??`chrome-extension://${o.extensionId}`});socket=current;o.log.connections++;
  // The worker's 20-second keep-alive, on the controlled clock.
  const beat=()=>{heartbeat=setTimeout(()=>{if(current.readyState!==WebSocket.OPEN)return;current.send(JSON.stringify({type:'ping'}));o.log.pings++;beat();},20000);};
  current.on('open',()=>{
   settle();const base=binding();
   current.send(JSON.stringify({type:'hello',token:o.token,...base,capabilities:firefox?[...base.capabilities,firefoxModeCapability]:base.capabilities}));beat();
  });
  current.on('error',()=>{});
  current.on('close',()=>{settle();clearTimeout(heartbeat);ready=false;active?.abort();closed();});
  current.on('message',raw=>{let message:unknown;try{message=JSON.parse(raw.toString());}catch{return;}void receive(current,message);});
 },o.connectAfterMs);
 return {gone:()=>{stopped=true;clearTimeout(timer);if(!socket)closed();return gone;}};
}
