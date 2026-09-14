import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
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
 type Scenario='captured'|'changed-account'|'navigation'|'native-captured'|'native-entry-mismatch'|'native-changed-account'|'native-refused';
 let socket:WebSocket|undefined,ready=false,scenario:Scenario='captured',posts=0,guestReads=0,nativeMember=member;
 const nativeRequests:('auth'|'search')[]=[];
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
 const appVersion='dx-shop-search-ui:1234567',guestId='2468135790';
 const authEnv={APP_NAME:'dx_auth2_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'SYNTHETIC_AUTH_APP_ID'};
 const searchEnv={APP_NAME:'dx_shop_search_app',APP_VER:appVersion,DX_AUTH_API_CUSTOMER_APP_ID:'SYNTHETIC_SEARCH_APP_ID',DX_GRAPHQL_CLIENT_URI:'https://www.hilton.com/graphql/customer',BROWSER_DX_GQL_URI:'https://www.hilton.com/graphql/customer'};
 const session=`document.cookie='webGuestMetadata='+encodeURIComponent(${JSON.stringify(JSON.stringify({guestId,webGuestTokenType:'user',userRealm:'guest'}))})+'; path=/; Secure';`;
 const availabilityMetadata={appName:'dx_shop_search_app',appVersion,operationName:'shopMultiPropAvail',originalOpName:'shopMultiPropAvail',bl:'en'};
 const availabilityURL='/graphql/customer?'+new URLSearchParams(availabilityMetadata);
 const params=new URLSearchParams({query:request.stay.destination,placeId:'dx-location::locality::us::fl::miami',arrivalDate:request.stay.checkIn,departureDate:request.stay.checkOut,flexibleDates:'false',numRooms:'1',numAdults:'1',numChildren:'0',room1ChildAges:'',room1AdultAges:'',specialRateTokens:'',sortBy:'DISTANCE'});
 try{
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.protocol==='chrome-extension:'){await route.continue();return;}
   if(url.origin==='https://unrelated.example'){await route.fulfill({contentType:'text/html',body:'<title>Unrelated</title>Keep this page'});return;}
   if(url.origin!=='https://www.hilton.com'){unexpected.push(url.origin);await route.abort();return;}
   if(url.pathname==='/fixture/guest'){guestReads++;await route.abort();return;}
   if(url.pathname==='/graphql/customer'&&url.searchParams.get('operationName')==='guest'){
    assert.equal(scenario.startsWith('native-'),true);assert.equal(route.request().method(),'POST');
    const application=url.searchParams.get('appName')==='dx_auth2_app'?'auth':'search';
    assert.equal(url.href,application==='auth'?'https://www.hilton.com/graphql/customer?appName=dx_auth2_app&operationName=guest':'https://www.hilton.com/graphql/customer?appName=dx_shop_search_app&operationName=guest');
    const body=route.request().postDataJSON();assert.deepEqual(Object.keys(body).sort(),['operationName','query','variables']);
    assert.equal(body.operationName,'guest');assert.deepEqual(body.variables,{guestId,language:'en'});
    assert.equal(route.request().postData(),JSON.stringify({query:body.query,variables:{guestId,language:'en'},operationName:'guest'}));
    assert.equal(Buffer.byteLength(body.query),1141);assert.equal(createHash('sha256').update(body.query).digest('hex'),'7af7ee96d8e08daefbd6e4d2e55c83074bb50ebd428b599ceaf1a3134704e288');
    assert.equal(route.request().headers().authorization,undefined);nativeRequests.push(application);
    const selectedMember=application==='search'&&scenario==='native-entry-mismatch'?'987654321':nativeMember;
    const status=application==='search'&&scenario==='native-refused'?403:200;
    await route.fulfill({status,contentType:'application/json',body:JSON.stringify({data:{guest:{guestId,hhonors:{hhonorsNumber:selectedMember},private:'MUST_NOT_EXPORT'}}})});return;
   }
   if(route.request().method()==='POST'){
    assert.equal(url.href,'https://www.hilton.com'+availabilityURL);assert.equal([...url.searchParams].length,5);assert.deepEqual(Object.fromEntries(url.searchParams),availabilityMetadata);
    const controls=await route.request().frame().evaluate(()=>{
     const fixture=(window as any).fixture;
     return {optionSelections:fixture.optionSelections,inputBeforeSelection:fixture.inputBeforeSelection,optionEvents:fixture.optionEvents,dateEvents:fixture.dateEvents,dateSelections:fixture.dateSelections};
    });
    assert.equal(controls.optionSelections,1);assert.equal(controls.inputBeforeSelection,request.stay.destination,'selection must occur even when typed text already matches');
    assert.deepEqual(controls.optionEvents,[{button:0,bubbles:true,cancelable:true}]);
    const enter=[{key:'Enter',code:'Enter',bubbles:true,cancelable:true}];
    assert.deepEqual(controls.dateEvents,{checkIn:enter,checkOut:enter});assert.deepEqual(controls.dateSelections,{checkIn:1,checkOut:1});
    assert.deepEqual(route.request().postDataJSON(),nativeRequest());posts++;
    if(scenario==='native-changed-account')nativeMember='987654321';
    await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{shopMultiPropAvail:observationEvidence().response.nativePayloadSamples,guest:{member:'MUST_NOT_EXPORT'}}})});return;
   }
   if(url.pathname!=='/en/locations/usa/florida/miami/'){
    const account=scenario.startsWith('native-')?'window.__ENV='+JSON.stringify(authEnv)+';'+session:auth;
    await route.fulfill({contentType:'text/html',body:'<!doctype html><title>Account fixture</title><script id="__NEXT_DATA__" type="application/json">{}</script><script>'+account+'</script>'});return;
   }
   await route.fulfill({contentType:'text/html',body:`<!doctype html><title>Search fixture</title>
    <form><input name="query"><div role="listbox" hidden><div role="option"><span data-testid="autocomplete-text">Miami</span><span>Florida, USA</span></div></div>
    <button type="button" id="shop-form-dates">Dates</button><div id="calendar" hidden>
    <button type="button" id="check-in">Choose ${longDate(request.stay.checkIn)} as your Check-in date.</button>
    <button type="button" id="check-out">Choose ${longDate(request.stay.checkOut)} as your Check-out date.</button>
    <input type="checkbox" name="dates.datesFlex"><button type="button" id="done">Done</button></div><button type="button" id="update">Update</button></form>
    <a href="/en/book/reservation/flexibledates/?ctyhocn=MIADTHF&arrivalDate=${request.stay.checkIn}&departureDate=${request.stay.checkOut}&room1NumAdults=1&flexibleDates=true">View rooms</a>
    <script id="__NEXT_DATA__" type="application/json">{}</script><script>window.__ENV=${JSON.stringify(searchEnv)};${scenario.startsWith('native-')?session:auth}
    const input=document.querySelector('input[name="query"]'),list=document.querySelector('[role="listbox"]'),calendar=document.querySelector('#calendar'),dates=document.querySelector('#shop-form-dates');
    window.fixture={submits:0,originalFetch:window.fetch,optionSelections:0,inputBeforeSelection:'',optionEvents:[],dateEvents:{checkIn:[],checkOut:[]},dateSelections:{checkIn:0,checkOut:0}};
    input.addEventListener('keydown',()=>{list.hidden=false;});
    const option=document.querySelector('[role="option"]');option.onmousedown=event=>{
     window.fixture.optionEvents.push({button:event.button,bubbles:event.bubbles,cancelable:event.cancelable});event.preventDefault();
     if(event.button!==0||option.getAttribute('aria-disabled')==='true')return;
     window.fixture.optionSelections++;window.fixture.inputBeforeSelection=input.value;input.value=${JSON.stringify(request.stay.destination)};list.hidden=true;
    };
    for(const [day,id] of [['checkIn','check-in'],['checkOut','check-out']]){
     const target=document.getElementById(id),select=()=>{window.fixture.dateSelections[day]++;};
     target.onclick=event=>{if(event.clientX&&event.clientY)select();};
     target.onkeydown=event=>{
      window.fixture.dateEvents[day].push({key:event.key,code:event.code,bubbles:event.bubbles,cancelable:event.cancelable});
      if(event.key==='Enter'||event.key===' '){select();event.stopPropagation();event.preventDefault();}
     };
    }
    dates.onclick=()=>{calendar.hidden=false;};document.querySelector('#done').onclick=()=>{
     calendar.hidden=true;if(window.fixture.dateSelections.checkIn!==1||window.fixture.dateSelections.checkOut!==1)return;
     dates.setAttribute('aria-label',${JSON.stringify(selectedDate)});
    };
    document.querySelector('#update').onclick=()=>{
     if(window.fixture.optionSelections!==1||window.fixture.dateSelections.checkIn!==1||window.fixture.dateSelections.checkOut!==1)throw Error('Native selections required before submit');
     window.fixture.submits++;const target=${JSON.stringify('/en/search/?'+params)};
     if(${JSON.stringify(scenario)}==='navigation'){location.assign(target);return;}
     history.pushState({},'',target);
     fetch(${JSON.stringify(availabilityURL)},{method:'POST',body:${JSON.stringify(JSON.stringify(nativeRequest()))}}).then(()=>{
      if(${JSON.stringify(scenario)}==='changed-account')window.authClient.guestInfoPromise=Promise.resolve({guest:{hhonors:{hhonorsNumber:'987654321'}}});
     });
    };</script>`});
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');await wait(()=>ready);
  const unrelated=await context.newPage();await unrelated.goto('https://unrelated.example/');const baseline=context.pages();
  const activeTabs=()=>worker.evaluate(async()=>{const tabs=await (globalThis as any).chrome.tabs.query({active:true});return tabs.map((tab:any)=>tab.id);});
  const before=await activeTabs();
  for(const value of ['captured','changed-account','navigation','native-captured','native-entry-mismatch','native-changed-account','native-refused'] as const){
   scenario=value;nativeMember=member;const operation=randomBytes(16).toString('hex'),prior:number=posts,priorNative=nativeRequests.length;
   socket!.send(JSON.stringify({type:'hotel-command',id:operation,request}));await wait(()=>results.has(operation));
   const outcome=results.get(operation)!;assert.equal(outcome.cleanupComplete,true);assert.equal(observationMatchesRequest(outcome.result,request),true);
   if(value==='captured'||value==='native-captured'){
    assert.equal(outcome.result.outcome,'captured');assert.equal(outcome.result.phase,'completed');assert.equal(Object.hasOwn(outcome.result,'stage'),false);assert.equal(outcome.result.evidence!.dom.bookingLinks.length,1);assert.equal(posts-prior,1);
   }else if(value==='native-entry-mismatch'||value==='native-refused'){
    assert.equal(outcome.result.evidence,null);assert.equal(outcome.result.phase,'entry-account');assert.equal(outcome.result.outcome,value==='native-refused'?'access-denied':'identity-mismatch');assert.equal(posts-prior,0);
   }else{
    assert.equal(outcome.result.evidence,null);assert.equal(outcome.result.phase,value==='navigation'?'controls-capture':'final-account');assert.ok(value==='navigation'?['capture-unavailable','site-changed'].includes(outcome.result.outcome):outcome.result.outcome==='identity-mismatch');assert.equal(posts-prior,value==='navigation'?0:1);
   }
   assert.deepEqual(nativeRequests.slice(priorNative),value==='native-entry-mismatch'||value==='native-refused'?['auth','search']:value.startsWith('native-')?['auth','search','search','search']:[]);
   assert.deepEqual(context.pages(),baseline);assert.deepEqual(await activeTabs(),before);
  }
  assert.equal(guestReads,0);assert.deepEqual(unexpected,[]);const serialized=JSON.stringify(messages);
  for(const secret of [member,'987654321',guestId,'guestId','MUST_NOT_EXPORT',appVersion,'SYNTHETIC_AUTH_APP_ID','SYNTHETIC_SEARCH_APP_ID','appName','appVersion','originalOpName','hotel-progress'])assert.equal(serialized.includes(secret),false);
 }finally{await context?.close();for(const peer of server.clients)peer.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));fs.rmSync(root,{recursive:true,force:true});}
 });
