import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {WebSocketServer,type WebSocket} from 'ws';
import {chromium,type BrowserContext} from 'playwright-core';
import {extensionId} from '../src/install.js';
import {hotelCapabilities,hotelProtocolVersion} from '../src/hotel/protocol.js';
import type {HotelEntryEvidence} from '../src/hotel/discovery-page.js';

// Revision3.5-four-source-pricing-r2. Run after building the final hotel bundle.
// Temporary profiles and intercepted synthetic pages verify packaged behavior;
// this opt-in test is neither a live provider request nor price acceptance.
const entries={marriott:'https://www.marriott.com/search/default.mi',hyatt:'https://www.hyatt.com/'} as const;
type Source=keyof typeof entries;
type Scenario='ready'|'access-denied'|'challenge'|'rate-limited';
interface DiscoveryReply {
 type:'hotel-result';id:string;source:Source;profile:'synthetic';cleanupComplete:boolean;
 result:{kind:'hotel-entry-evidence-v1';source:Source;profile:'synthetic';context:'unverified-browser';observedAt:number;outcome:string;phase:string;evidence:HotelEntryEvidence|null};
}
interface TabJournal {
 created:{id:number;active:boolean;url:string}[];
 updated:{id:number;url:string}[];removed:number[];activated:number[];focused:number[];
}
const emptyJournal=():TabJournal=>({created:[],updated:[],removed:[],activated:[],focused:[]});

test('packaged entry discovery is passive, inactive, provider-scoped, and gated by optional host grants',
 {skip:process.env.HOTEL_DISCOVERY_BROWSER_TEST!=='1',timeout:150000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-discovery-packaged-'));
 const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const id=extensionId(key),token=randomBytes(32).toString('hex');
 const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/browser'});
 await new Promise<void>(resolve=>server.once('listening',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');
 const bridge='ws://127.0.0.1:'+address.port+'/browser';
 const bundle=new URL('../../../dist/hotel-browser-extension/',import.meta.url);
 const privateValue='PRIVATE_SYNTHETIC_ENTRY_VALUE',member='765432109',email='person@example.com';
 const messages:unknown[]=[],results=new Map<string,DiscoveryReply>(),unexpected:string[]=[],forbidden:string[]=[];
 const requests:{url:string;method:string;navigation:boolean}[]=[];
 let socket:WebSocket|undefined,ready=false,scenario:Scenario='ready',context:BrowserContext|undefined;
 server.on('connection',(peer,incoming)=>{
  assert.equal(incoming.headers.origin,'chrome-extension://'+id);socket=peer;
  peer.on('message',raw=>{
   const message=JSON.parse(raw.toString());messages.push(message);
   if(message.type==='hello'){
    assert.deepEqual(message,{type:'hello',token,version:hotelProtocolVersion,capabilities:[...hotelCapabilities]});
    ready=true;peer.send(JSON.stringify({type:'ready'}));
   }else if(message.type==='ping')peer.send(JSON.stringify({type:'pong'}));
   else if(message.type==='hotel-result')results.set(message.id,message);
  });
 });
 const wait=async(read:()=>unknown,label:string)=>{
  const end=Date.now()+20000;
  while(Date.now()<end){if(read())return;await new Promise(resolve=>setTimeout(resolve,30));}
  assert.fail(label+' '+JSON.stringify({results:[...results.values()],unexpected,forbidden}));
 };
 function pageBody(value:Scenario):string {
  const marker=value==='access-denied'?'Access Denied':value==='challenge'?'Verify you are human':value==='rate-limited'?'Too many requests':null;
  return `<!doctype html><html><head><title>Synthetic entry</title><link rel="icon" href="data:,">
   ${marker?'':'<script src="/static/chunks/fixture-entry.js"></script>'}
   <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({member,token:privateValue})}</script>
   <script>
    const forbidden=(name)=>console.log('FIXTURE_FORBIDDEN:'+name);
    document.addEventListener('click',()=>forbidden('click'),true);
    document.addEventListener('submit',event=>{event.preventDefault();forbidden('submit');},true);
    Object.defineProperty(window,'authClient',{get(){forbidden('account-read');throw Error('No account reads');}});
    Object.defineProperty(window,'__ENV',{get(){forbidden('config-getter');throw Error('No configuration accessors');}});
   </script></head><body><div id="__next">
   ${marker?'<h1>'+marker+'</h1>':'<h1>Find your next stay</h1>'}
   <form id="hotel-search" action="/fixture/submitted-search">
    <input id="destination" name="destination" type="text" aria-label="Destination" data-testid="destination-input" value="${email}">
    <button type="button" id="dates" aria-label="Dates">Choose dates</button>
    <select name="rooms" aria-label="Rooms"><option value="1">1 room</option></select>
    <button type="submit">Find hotels</button>
    <input type="hidden" name="hidden-private" value="${privateValue}">
   </form>
   <form id="account" action="/fixture/password"><input type="email" value="${email}"><input type="password" value="${privateValue}"><button>Sign in</button></form>
   <a href="/hotels/miami/?member=${member}&token=${privateValue}#${privateValue}">Miami hotels</a>
   <a href="/account/profile?member=${member}">My account</a><button>Update preferences</button>
   </div></body></html>`;
 }
 try{
  const manifest=JSON.parse(fs.readFileSync(new URL('manifest.json',bundle),'utf8'));
  const origins=Object.values(entries).map(entry=>new URL(entry).origin+'/*');
  assert.deepEqual([...manifest.optional_host_permissions].sort(),[...origins].sort(),'the production provider grants remain optional');
  assert.ok(origins.every(origin=>!manifest.host_permissions.includes(origin)),'the installed bundle must not silently require provider grants');
  for(const granted of [true,false]){
   ready=false;socket=undefined;
   const extension=path.join(root,granted?'granted-extension':'optional-extension');fs.mkdirSync(extension);
   for(const file of ['worker.js','reload.html','reload.js','connect.html','connect.js','sites.html','sites.js'])fs.copyFileSync(new URL(file,bundle),path.join(extension,file));
   // Only the temporary granted fixture promotes optional origins to required
   // ones. The second context uses the production manifest without those grants.
   const fixtureManifest=granted?{...manifest,key,host_permissions:[...manifest.host_permissions,...origins],optional_host_permissions:[]}:{...manifest,key};
   fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify(fixtureManifest));
   fs.writeFileSync(path.join(extension,'config.js'),'const BRIDGE = '+JSON.stringify({url:bridge,token})+';');
   context=await chromium.launchPersistentContext(path.join(root,granted?'granted-profile':'optional-profile'),{
    executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,
    ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension],
   });
   context.on('page',page=>page.on('console',message=>{const text=message.text();if(text.startsWith('FIXTURE_FORBIDDEN:'))forbidden.push(text);}));
   await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.protocol==='chrome-extension:'){await route.continue();return;}
    if(url.origin==='https://unrelated.example'){
     if(url.pathname!=='/'||request.method()!=='GET'){unexpected.push(request.method()+' '+url.href);await route.abort();return;}
     await route.fulfill({contentType:'text/html',body:'<!doctype html><title>Unrelated</title><link rel="icon" href="data:,"><input id="draft"><p id="preserved">Keep this page</p>'});return;
    }
    const source=(Object.keys(entries) as Source[]).find(source=>new URL(entries[source]).origin===url.origin);
    if(!source){unexpected.push(request.method()+' '+url.href);await route.abort();return;}
    requests.push({url:url.href,method:request.method(),navigation:request.isNavigationRequest()});
    if(request.method()==='GET'&&url.href===entries[source]&&request.isNavigationRequest()){
     await route.fulfill({status:200,contentType:'text/html',body:pageBody(scenario)});return;
    }
    if(request.method()==='GET'&&url.pathname==='/static/chunks/fixture-entry.js'&&!url.search&&!request.isNavigationRequest()){
     await route.fulfill({contentType:'application/javascript',body:'window.fixturePublicAssetLoaded=true;'});return;
    }
    // Every account/password/search submission, foreign path and origin is
    // recorded and aborted. Nothing falls back to the external network.
    unexpected.push(request.method()+' '+url.href);await route.abort();
   });
   await context.routeWebSocket('**/*',route=>{
    if(route.url()===bridge){route.connectToServer();return;}
    unexpected.push('WebSocket '+route.url());route.close();
   });
   const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');await wait(()=>ready,'hotel discovery handshake');
   const unrelated=await context.newPage();await unrelated.goto('https://unrelated.example/');
   await unrelated.locator('#draft').fill('synthetic user draft');
   const baseline=context.pages();
   const snapshot=()=>worker.evaluate(async()=>{
    const api=(globalThis as any).chrome;
    const tabs=await api.tabs.query({}),windows=await api.windows.getAll({windowTypes:['normal']});
    return {ids:tabs.map((tab:any)=>tab.id).sort((a:number,b:number)=>a-b),active:tabs.filter((tab:any)=>tab.active).map((tab:any)=>tab.id),windows:windows.map((window:any)=>({id:window.id,focused:window.focused,state:window.state}))};
   });
   const before=await snapshot();
   await worker.evaluate(journal=>{
    const scope=globalThis as any,api=scope.chrome;scope.fixtureJournal=journal;
    api.tabs.onCreated.addListener((tab:any)=>scope.fixtureJournal.created.push({id:tab.id,active:tab.active,url:tab.url??''}));
    api.tabs.onUpdated.addListener((id:number,change:any)=>{if(change.url)scope.fixtureJournal.updated.push({id,url:change.url});});
    api.tabs.onRemoved.addListener((id:number)=>scope.fixtureJournal.removed.push(id));
    api.tabs.onActivated.addListener((event:any)=>scope.fixtureJournal.activated.push(event.tabId));
    api.windows.onFocusChanged.addListener((id:number)=>scope.fixtureJournal.focused.push(id));
   },emptyJournal());
   const cases:{source:Source;scenario:Scenario}[]=granted?[
    {source:'marriott',scenario:'ready'},{source:'hyatt',scenario:'ready'},
    {source:'marriott',scenario:'access-denied'},{source:'hyatt',scenario:'challenge'},{source:'marriott',scenario:'rate-limited'},
   ]:[{source:'marriott',scenario:'ready'},{source:'hyatt',scenario:'ready'}];
   for(const selected of cases){
    scenario=selected.scenario;
    await worker.evaluate(journal=>{(globalThis as any).fixtureJournal=journal;},emptyJournal());
    const offset=requests.length,operation=randomBytes(16).toString('hex');
    const request={source:selected.source,profile:'synthetic',action:'dev-discover-hotel-entry-v1',step:'entry'};
    socket!.send(JSON.stringify({type:'hotel-command',id:operation,request}));
    await wait(()=>results.has(operation),'hotel discovery result');
    const reply=results.get(operation)!;
    assert.equal(reply.source,selected.source);assert.equal(reply.profile,'synthetic');assert.equal(reply.cleanupComplete,true);
    assert.deepEqual(Object.keys(reply.result).sort(),['kind','source','profile','context','observedAt','outcome','phase','evidence'].sort());
    assert.equal(reply.result.kind,'hotel-entry-evidence-v1');assert.equal(reply.result.source,selected.source);assert.equal(reply.result.profile,'synthetic');
    assert.equal(reply.result.context,'unverified-browser');assert.ok(Number.isSafeInteger(reply.result.observedAt)&&reply.result.observedAt>0);
    assert.ok(Buffer.byteLength(JSON.stringify(reply.result))<=24*1024);
    await wait(()=>context!.pages().length===baseline.length,'owned tab cleanup');
    const journal=await worker.evaluate(()=>(globalThis as any).fixtureJournal) as TabJournal;
    if(granted){
     assert.equal(reply.result.outcome,scenario,JSON.stringify(reply.result));
     assert.equal(journal.created.length,1,'one owned entry tab');assert.equal(journal.created[0]!.active,false,'the entry tab is never activated');
     assert.ok(['','about:blank'].includes(journal.created[0]!.url),'the owned tab is registered before provider navigation');
     assert.deepEqual(journal.removed,[journal.created[0]!.id]);
     assert.deepEqual(journal.updated.filter(update=>update.url!=='about:blank'),[{id:journal.created[0]!.id,url:entries[selected.source]}],'one fixed entry navigation after blank-tab registration');
     const navigation=requests.slice(offset).filter(request=>request.navigation);
     assert.deepEqual(navigation,[{url:entries[selected.source],method:'GET',navigation:true}]);
     if(scenario==='ready'){
      assert.equal(reply.result.phase,'completed');const evidence=reply.result.evidence;assert.ok(evidence);
      assert.ok(['interactive','complete'].includes(evidence.readyState));assert.equal(evidence.controls.length,4);
      assert.deepEqual(evidence.controls[0],{tag:'input',type:'text',name:'destination',id:'destination',role:null,testId:'destination-input',label:'Destination'});
      assert.deepEqual(evidence.links,[{label:'Miami hotels',path:'/hotels/miami/'}]);
      assert.deepEqual(evidence.scripts,[new URL('/static/chunks/fixture-entry.js',entries[selected.source]).href]);
      assert.deepEqual(evidence.config,{nextData:true,nextRoot:true,envKeys:[]},'page MAIN getters are not consulted from ISOLATED');
      assert.equal(requests.length-offset,2,'only the entry and its ordinary static script load');
     }else{
      assert.equal(reply.result.phase,'inspection');assert.equal(reply.result.evidence,null);
      assert.equal(requests.length-offset,1,'a visible refusal triggers no follow-up request');
     }
    }else{
     assert.equal(reply.result.outcome,'permission-required');assert.equal(reply.result.phase,'initialization');assert.equal(reply.result.evidence,null);
     assert.deepEqual(journal.created,[]);assert.deepEqual(journal.updated,[]);assert.deepEqual(journal.removed,[]);
     assert.equal(requests.length,offset,'missing permission prevents provider navigation');
    }
    assert.deepEqual(journal.activated,[]);assert.deepEqual(journal.focused,[]);
    assert.deepEqual(await snapshot(),before);assert.deepEqual(context.pages(),baseline);
    assert.equal(unrelated.url(),'https://unrelated.example/');assert.equal(await unrelated.title(),'Unrelated');
    assert.equal(await unrelated.locator('#draft').inputValue(),'synthetic user draft');
    assert.equal(await unrelated.locator('#preserved').textContent(),'Keep this page');
    assert.equal(await unrelated.evaluate(()=>document.activeElement?.id),'draft');
    assert.deepEqual(forbidden,[]);assert.deepEqual(unexpected,[]);
   }
   await context.close();context=undefined;
  }
  assert.equal(messages.some(message=>(message as {type?:string}).type==='hotel-progress'),false,'discovery makes no login or confirmation request');
  const serialized=JSON.stringify(messages);for(const value of [privateValue,member,email])assert.equal(serialized.includes(value),false,'private fixture data never enters the wire result');
 }finally{
  await context?.close();for(const peer of server.clients)peer.terminate();
  await new Promise<void>(resolve=>server.close(()=>resolve()));fs.rmSync(root,{recursive:true,force:true});
 }
});
