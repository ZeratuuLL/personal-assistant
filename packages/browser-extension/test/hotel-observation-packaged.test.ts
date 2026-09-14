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
import {hotelAccountProof} from '../src/hotel/proof.js';
import {observationMatchesRequest,type HiltonObservationResult} from '../src/hotel/observation-protocol.js';
import {observationRequest,observationEvidence,nativeRequest} from './hotel-observation-fixtures.js';

// Opt-in temporary browser fixture. Every Hilton request is fulfilled locally;
// synthetic identity/evidence are not a live retrieval or login acceptance pass.
test('packaged observer serializes one fixed page operation, preserves focus and clears owned tabs',
 {skip:process.env.HOTEL_OBSERVATION_BROWSER_TEST!=='1',timeout:120000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-observer-packaged-')),extension=path.join(root,'extension');fs.mkdirSync(extension);
 const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),id=extensionId(key),token=randomBytes(32).toString('hex');
 const member='123456789',request=structuredClone(observationRequest);request.expected=await hotelAccountProof(request.expected.salt,member);
 const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/browser'});await new Promise<void>(resolve=>server.once('listening',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');
 let socket:WebSocket|undefined,ready=false,scenario:'captured'|'changed-account'|'navigation'='captured',posts=0,guestReads=0;
 const messages:unknown[]=[],results=new Map<string,{result:HiltonObservationResult;cleanupComplete:boolean}>(),unexpected:string[]=[];
 server.on('connection',(peer,incoming)=>{
  assert.equal(incoming.headers.origin,'chrome-extension://'+id);socket=peer;
  peer.on('message',raw=>{const value=JSON.parse(raw.toString());messages.push(value);
   if(value.type==='hello'){assert.deepEqual(value,{type:'hello',token,version:hotelProtocolVersion,capabilities:[...hotelCapabilities]});ready=true;peer.send(JSON.stringify({type:'ready'}));}
   else if(value.type==='ping')peer.send(JSON.stringify({type:'pong'}));else if(value.type==='hotel-result')results.set(value.id,value);
  });
 });
 const bundle=new URL('../../../dist/hotel-browser-extension/',import.meta.url);
 for(const file of ['worker.js','reload.html','reload.js','connect.html','connect.js'])fs.copyFileSync(new URL(file,bundle),path.join(extension,file));
 fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({...JSON.parse(fs.readFileSync(new URL('manifest.json',bundle),'utf8')),key}));
 fs.writeFileSync(path.join(extension,'config.js'),'const BRIDGE = '+JSON.stringify({url:'ws://127.0.0.1:'+address.port+'/browser',token})+';');
 let context:BrowserContext|undefined;
 const wait=async(read:()=>unknown)=>{const end=Date.now()+20000;while(Date.now()<end){if(read())return;await new Promise(resolve=>setTimeout(resolve,30));}assert.fail('Packaged observer fixture timed out');};
 const selectedDate=observationEvidence().dom.dateText;
 const longDate=(value:string)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'long',year:'numeric',month:'long',day:'numeric'}).format(new Date(value+'T00:00:00Z'));
 const auth=`window.authClient={guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:${JSON.stringify(member)}}}}),getIsLoggedIn:()=>true,getGuestInfo:()=>{fetch('/fixture/guest');throw Error('forbidden');}};`;
 const params=new URLSearchParams({query:request.stay.destination,placeId:'dx-location::locality::us::fl::miami',arrivalDate:request.stay.checkIn,departureDate:request.stay.checkOut,flexibleDates:'false',numRooms:'1',numAdults:'1',numChildren:'0',room1ChildAges:'',room1AdultAges:'',specialRateTokens:'',sortBy:'DISTANCE'});
 try{
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.protocol==='chrome-extension:'){await route.continue();return;}
   if(url.origin==='https://unrelated.example'){await route.fulfill({contentType:'text/html',body:'<title>Unrelated</title>Keep this page'});return;}
   if(url.origin!=='https://www.hilton.com'){unexpected.push(url.origin);await route.abort();return;}
   if(url.pathname==='/fixture/guest'){guestReads++;await route.abort();return;}
   if(route.request().method()==='POST'){
    assert.equal(url.pathname,'/graphql/customer');assert.deepEqual(route.request().postDataJSON(),nativeRequest());posts++;
    await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{shopMultiPropAvail:observationEvidence().response.nativePayloadSamples,guest:{member:'MUST_NOT_EXPORT'}}})});return;
   }
   if(url.pathname!=='/en/locations/usa/florida/miami/'){
    await route.fulfill({contentType:'text/html',body:'<!doctype html><title>Account fixture</title><script>'+auth+'</script>'});return;
   }
   await route.fulfill({contentType:'text/html',body:`<!doctype html><title>Search fixture</title>
    <form><input name="query"><div role="listbox" hidden><div role="option"><span data-testid="autocomplete-text">Miami</span><span>Florida, USA</span></div></div>
    <button type="button" id="shop-form-dates">Dates</button><div id="calendar" hidden>
    <button type="button">Choose ${longDate(request.stay.checkIn)} as your Check-in date.</button>
    <button type="button">Choose ${longDate(request.stay.checkOut)} as your Check-out date.</button>
    <input type="checkbox" name="dates.datesFlex"><button type="button" id="done">Done</button></div><button type="button" id="update">Update</button></form>
    <a href="/en/book/reservation/flexibledates/?ctyhocn=MIADTHF&arrivalDate=${request.stay.checkIn}&departureDate=${request.stay.checkOut}&room1NumAdults=1&flexibleDates=true">View rooms</a>
    <script>${auth}
    const input=document.querySelector('input[name="query"]'),list=document.querySelector('[role="listbox"]'),calendar=document.querySelector('#calendar'),dates=document.querySelector('#shop-form-dates');
    input.addEventListener('keydown',()=>{list.hidden=false;});document.querySelector('[role="option"]').onclick=()=>{input.value=${JSON.stringify(request.stay.destination)};list.hidden=true;};
    dates.onclick=()=>{calendar.hidden=false;};document.querySelector('#done').onclick=()=>{calendar.hidden=true;dates.setAttribute('aria-label',${JSON.stringify(selectedDate)});};
    window.fixture={submits:0,originalFetch:window.fetch};
    document.querySelector('#update').onclick=()=>{
     window.fixture.submits++;const target=${JSON.stringify('/en/search/?'+params)};
     if(${JSON.stringify(scenario)}==='navigation'){location.assign(target);return;}
     history.pushState({},'',target);
     fetch('/graphql/customer',{method:'POST',body:${JSON.stringify(JSON.stringify(nativeRequest()))}}).then(()=>{
      if(${JSON.stringify(scenario)}==='changed-account')window.authClient.guestInfoPromise=Promise.resolve({guest:{hhonors:{hhonorsNumber:'987654321'}}});
     });
    };</script>`});
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');await wait(()=>ready);
  const unrelated=await context.newPage();await unrelated.goto('https://unrelated.example/');const baseline=context.pages();
  const activeTabs=()=>worker.evaluate(async()=>{const tabs=await (globalThis as any).chrome.tabs.query({active:true});return tabs.map((tab:any)=>tab.id);});
  const before=await activeTabs();
  for(const value of ['captured','changed-account','navigation'] as const){
   scenario=value;const operation=randomBytes(16).toString('hex'),prior=posts;
   socket!.send(JSON.stringify({type:'hotel-command',id:operation,request}));await wait(()=>results.has(operation));
   const outcome=results.get(operation)!;assert.equal(outcome.cleanupComplete,true);assert.equal(observationMatchesRequest(outcome.result,request),true);
   if(value==='captured'){assert.equal(outcome.result.outcome,'captured');assert.equal(outcome.result.phase,'completed');assert.equal(Object.hasOwn(outcome.result,'stage'),false);assert.equal(outcome.result.evidence!.dom.bookingLinks.length,1);assert.equal(posts-prior,1);}
   else{assert.equal(outcome.result.evidence,null);assert.equal(outcome.result.phase,value==='changed-account'?'final-account':'controls-capture');assert.ok(value==='changed-account'?outcome.result.outcome==='identity-mismatch':['capture-unavailable','site-changed'].includes(outcome.result.outcome));assert.equal(posts-prior,value==='changed-account'?1:0);}
   assert.deepEqual(context.pages(),baseline);assert.deepEqual(await activeTabs(),before);
  }
  assert.equal(guestReads,0);assert.deepEqual(unexpected,[]);const serialized=JSON.stringify(messages);for(const secret of [member,'987654321','guestId','MUST_NOT_EXPORT'])assert.equal(serialized.includes(secret),false);
 }finally{await context?.close();for(const peer of server.clients)peer.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));fs.rmSync(root,{recursive:true,force:true});}
 });
