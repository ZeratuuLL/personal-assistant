import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync,randomBytes} from 'node:crypto';
import {WebSocketServer,type WebSocket} from 'ws';
import {chromium,type BrowserContext,type Page} from 'playwright-core';
import {extensionId} from '../src/install.js';
import {hotelCapabilities,hotelProtocolVersion,type HotelAccountRequest,type HotelAccountResult} from '../src/hotel/protocol.js';
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const member='123456789',salt='a'.repeat(64);
const expected={salt,identityDigest:createHash('sha256').update(salt+'\0'+member).digest('hex')};
const attach=():HotelAccountRequest=>({source:'hilton',profile:'synthetic',action:'attach',salt,nonce:randomBytes(32).toString('hex')});
const check:HotelAccountRequest={source:'hilton',profile:'synthetic',action:'check',expected};
const manual:HotelAccountRequest={...check,action:'manual'};
type Result={type:'hotel-result';id:string;source:string;profile:string;result:HotelAccountResult;cleanupComplete:boolean};
type Progress={type:'hotel-progress';id:string;event:string};

test('packaged hotel extension binds with explicit consent, detects human completion, and acknowledges owned-tab cleanup',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:180000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-extension-fixture-'));
 const extension=path.join(root,'extension');fs.mkdirSync(extension);
 const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
 const id=extensionId(key),token=randomBytes(32).toString('hex');
 const server=new WebSocketServer({host:'127.0.0.1',port:0,path:'/browser'});
 await new Promise<void>(resolve=>server.once('listening',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');
 let socket:WebSocket|undefined,hello=false;
 const messages:unknown[]=[],progress:Progress[]=[],results=new Map<string,Result>();
 server.on('connection',(peer,request)=>{
  assert.equal(request.headers.origin,'chrome-extension://'+id);socket=peer;
  peer.on('message',data=>{const message=JSON.parse(data.toString());messages.push(message);
   if(message.type==='hello'){assert.deepEqual(message,{type:'hello',token,version:hotelProtocolVersion,capabilities:[...hotelCapabilities]});hello=true;peer.send(JSON.stringify({type:'ready'}));}
   else if(message.type==='ping')peer.send(JSON.stringify({type:'pong'}));
   else if(message.type==='hotel-progress')progress.push(message);
   else if(message.type==='hotel-result')results.set(message.id,message);
  });
 });
 const bundle=new URL('../../../dist/hotel-browser-extension/',import.meta.url);
 const inventory=JSON.parse(fs.readFileSync(new URL('../hotel-bundle.json',import.meta.url),'utf8'));
 const files=[...Object.keys(inventory.scripts),...Object.keys(inventory.assets)];
 assert.deepEqual(files.sort(),['worker.js','bridge-wakeup.js','bridge-wakeup-worker.js','manifest.json','connect.html','connect.js','sites.html','sites.js','bridge-wakeup.html'].sort());
 for(const file of files)if(file!=='manifest.json')fs.copyFileSync(new URL(file,bundle),path.join(extension,file));
 fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({...JSON.parse(fs.readFileSync(new URL('manifest.json',bundle),'utf8')),key}));
 fs.writeFileSync(path.join(extension,'config.js'),'const BRIDGE = '+JSON.stringify({url:'ws://127.0.0.1:'+address.port+'/browser',token})+';');
 let context:BrowserContext|undefined;
 const wait=async(predicate:()=>unknown,message:string,timeout=15000)=>{const deadline=Date.now()+timeout;while(Date.now()<deadline){if(predicate())return;await sleep(30);}assert.fail(message+' '+JSON.stringify({results:[...results.values()],pages:context?.pages().map(page=>page.url())}));};
 let signedIn:string|null=member,guestReads=0,passwordRequests=0,applicationLoads=0,marketingLoads=0,initializing=false,missingIdentity=false,promiseAccessor=false,missingSDK=false,nativeMode=false,nativeMissing=false,nativeStatus=200,nativeReads=0;const unexpected:string[]=[],nativeReadPages:string[]=[];
 let nativeApplication:'auth'|'search'='auth',nativeSDK=false;
 try{
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.protocol==='chrome-extension:'){await route.continue();return;}
   if(url.origin==='https://unrelated.example'){await route.fulfill({contentType:'text/html',body:'<title>Unrelated</title><p>Keep this page</p>'});return;}
   if(url.origin!=='https://www.hilton.com'){unexpected.push(url.origin);await route.abort();return;}
   if(url.pathname==='/fixture/guest-read'){guestReads++;await route.fulfill({body:'{}'});return;}
   if(url.pathname==='/graphql/customer'){
    nativeReads++;nativeReadPages.push(route.request().frame().url());assert.equal(nativeMode,true);assert.equal(route.request().method(),'POST');
    assert.equal(url.href,nativeApplication==='auth'?'https://www.hilton.com/graphql/customer?appName=dx_auth2_app&operationName=guest':'https://www.hilton.com/graphql/customer?appName=dx_shop_search_app&operationName=guest');
    const body=route.request().postDataJSON();assert.equal(body.operationName,'guest');assert.deepEqual(body.variables,{guestId:'9876543210',language:'en'});
    assert.deepEqual(Object.keys(body).sort(),['operationName','query','variables']);assert.equal(Buffer.byteLength(body.query),1141);
    assert.equal(createHash('sha256').update(body.query).digest('hex'),'7af7ee96d8e08daefbd6e4d2e55c83074bb50ebd428b599ceaf1a3134704e288');
    assert.equal(route.request().headers().authorization,undefined);
    await route.fulfill({status:nativeStatus,contentType:'application/json',body:JSON.stringify({data:{guest:{guestId:'9876543210',hhonors:{hhonorsNumber:signedIn}}}})});return;
   }
   if(route.request().method()!=='GET'){passwordRequests++;await route.abort();return;}
   if(url.pathname==='/fixture/popup'){await route.fulfill({contentType:'text/html',body:'<title>Owned popup</title>'});return;}
   if(url.pathname==='/en/hilton-honors/'){
    marketingLoads++;await route.fulfill({contentType:'text/html',body:'<title>Hilton Honors</title><h1>Honors benefits</h1>'});return;
   }
   if(!['/en/hilton-honors/login/','/en/hilton-honors/guest/my-account/'].includes(url.pathname)){unexpected.push(url.pathname);await route.abort();return;}
   applicationLoads++;
   if(nativeMode){
    const env=nativeApplication==='auth'?{DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'SYNTHETIC_APP',APP_NAME:'dx_auth2_app'}:{APP_NAME:'dx_shop_search_app',DX_AUTH_API_CUSTOMER_APP_ID:'SYNTHETIC_SEARCH_APP',DX_GRAPHQL_CLIENT_URI:'https://www.hilton.com/graphql/customer',BROWSER_DX_GQL_URI:'https://www.hilton.com/graphql/customer'};
    await route.fulfill({contentType:'text/html',body:`<!doctype html><title>Hilton Honors Login</title><form><input type="text"><input type="password"><button>Sign in</button></form><script id="__NEXT_DATA__" type="application/json">{}</script><script>
      window.__ENV=${JSON.stringify(env)};
      if(${nativeSDK})window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:${JSON.stringify(signedIn)}}}})};
      if(${nativeMissing})document.cookie='webGuestMetadata=; path=/; max-age=0; Secure';
      else document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'9876543210',webGuestTokenType:'user'}))+'; path=/; Secure';
    </script>`});return;
   }
   if(missingSDK){
    await route.fulfill({contentType:'text/html',body:'<!doctype html><title>Hilton Honors Login</title><form><input type="password"><button>Sign in</button></form><script id="__NEXT_DATA__" type="application/json">{"privateFixtureData":"PRIVATE_DOCUMENT_CONTENT"}</script>'});return;
   }
   const body=`<!doctype html><title>Hilton synthetic account</title><form onsubmit="event.preventDefault()"><label>Username<input autocomplete="username"></label><label>Password<input type="password" autocomplete="current-password"></label><button>Sign in</button></form><script>
    let loggedIn=${JSON.stringify(signedIn!==null&&!initializing)};
    let guest={guest:{hhonors:{hhonorsNumber:${JSON.stringify(missingIdentity?'':signedIn??member)}}}};
    window.authClient={guestInfoPromise:loggedIn?Promise.resolve(guest):null,getIsLoggedIn:()=>loggedIn,getGuestInfo:()=>{fetch('/fixture/guest-read');throw Error('must read cached promise');},fetchGuestInfo:()=>{fetch('/fixture/guest-read');throw Error('forbidden');},refreshGuestInfo:()=>{fetch('/fixture/guest-read');throw Error('forbidden');}};
    const replace=(identity)=>{guest={guest:{hhonors:{hhonorsNumber:identity}}};window.authClient.guestInfoPromise=Promise.resolve(guest);};
    window.fixture={complete:(identity)=>{replace(identity);loggedIn=true;document.querySelector('form').hidden=true;},changeIdentity:replace,mutateIdentity:(identity)=>{guest.guest.hhonors.hhonorsNumber=identity;},signedOut:()=>{loggedIn=false;window.authClient.guestInfoPromise=null;document.querySelector('form').hidden=false;},replaceDuringRead:()=>{window.authClient.guestInfoPromise=new Promise(resolve=>setTimeout(()=>{const old=guest;replace('987654321');resolve(old);},200));}};
    if(loggedIn)document.querySelector('form').hidden=true;
    if(${initializing}){document.querySelector('form').hidden=true;setTimeout(()=>{window.authClient.guestInfoPromise=Promise.resolve(guest);loggedIn=true;},700);}
    if(${promiseAccessor})Object.defineProperty(window.authClient,'guestInfoPromise',{get:()=>{fetch('/fixture/guest-read');return Promise.resolve(guest);}});
   </script>`;
   await route.fulfill({contentType:'text/html',body});
  });
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  await wait(()=>hello,'hotel handshake');
  const unrelated=await context.newPage();await unrelated.goto('https://unrelated.example/');
  const baseline=context.pages();
  const activeTabs=()=>worker.evaluate(async()=>{const tabs=await (globalThis as any).chrome.tabs.query({active:true});return tabs.map((tab:any)=>tab.id);});
  const originalActive=await activeTabs();
  const start=(request:HotelAccountRequest)=>{const operation=randomBytes(16).toString('hex');socket!.send(JSON.stringify({type:'hotel-command',id:operation,request}));return operation;};
  const finished=async(operation:string,status:string,timeout=15000)=>{await wait(()=>results.has(operation),'hotel operation result',timeout);const result=results.get(operation)!;assert.equal(result.result.status,status,JSON.stringify(result));assert.equal(result.cleanupComplete,true);assert.equal(result.source,'hilton');assert.equal(result.profile,'synthetic');assert.deepEqual(context!.pages(),baseline);return result;};
  const progressed=async(operation:string,event:string)=>wait(()=>progress.some(item=>item.id===operation&&item.event===event),'hotel progress '+event);
  const confirmation=async(operation:string)=>{await progressed(operation,'account-confirmation');let page:Page|undefined;await wait(()=>{page=context!.pages().find(page=>page.url().startsWith('chrome-extension://'+id+'/connect.html'));return page;},'confirmation navigation');assert.ok(page);await page.locator('#connect:enabled').waitFor({timeout:5000});return page;};
  const human=async(operation:string)=>{await progressed(operation,'login-required');let page:Page|undefined;await wait(()=>{page=context!.pages().find(page=>page.url().startsWith('https://www.hilton.com/'));return page;},'login navigation');assert.ok(page);if(signedIn===null)await page.waitForURL('**/hilton-honors/login/',{waitUntil:'domcontentloaded'});return page;};
  const complete=async(page:Page,identity=member)=>page.evaluate(identity=>(window as any).fixture.complete(identity),identity);

  const firstRequest=attach(),first=start(firstRequest),consent=await confirmation(first);
  assert.equal(guestReads,0);assert.equal(passwordRequests,0);assert.equal(await consent.locator('#profile').textContent(),'synthetic');assert.equal(await consent.locator('#member').textContent(),'•••• 6789');
  // Same extension but wrong tab, and right tab but wrong nonce, cannot consent.
  const other=await context.newPage();await other.goto(consent.url());
  assert.equal(await other.locator('#connect').isDisabled(),true);
  await other.evaluate(async nonce=>{try{await (globalThis as any).chrome.runtime.sendMessage({type:'hotel-confirmation-choice',nonce,choice:'connect'});}catch{}},'nonce' in firstRequest?firstRequest.nonce:'');
  await consent.evaluate(async()=>{try{await (globalThis as any).chrome.runtime.sendMessage({type:'hotel-confirmation-choice',nonce:'b'.repeat(64),choice:'connect'});}catch{}});
  await sleep(150);assert.equal(results.has(first),false);await other.close();
  await consent.locator('#connect').click();const bound=await finished(first,'authenticated');
  assert.deepEqual(bound.result,{status:'authenticated',proof:expected,confirmation:'nonce' in firstRequest?firstRequest.nonce:null});assert.equal(guestReads,0);
  const beforeCheck=await activeTabs(),checked=start(check);await finished(checked,'authenticated');assert.deepEqual(await activeTabs(),beforeCheck);assert.equal(progress.some(item=>item.id===checked),false);assert.equal(guestReads,0);
  assert.deepEqual(originalActive,beforeCheck);
  const reused=start(manual);await finished(reused,'authenticated');assert.equal(progress.some(item=>item.id===reused),false);assert.deepEqual(await activeTabs(),beforeCheck);
  initializing=true;const startup=start(check);await finished(startup,'authenticated');initializing=false;assert.equal(progress.some(item=>item.id===startup),false);
  missingIdentity=true;const unprotected=start(check);assert.deepEqual((await finished(unprotected,'site-changed')).result,{status:'site-changed',stage:'member-identity-invalid',loginObservation:{version:1,rows:[],truncated:false}});missingIdentity=false;
  promiseAccessor=true;const accessor=start(check);assert.deepEqual((await finished(accessor,'site-changed')).result,{status:'site-changed',stage:'guest-promise-accessor',loginObservation:{version:1,rows:[],truncated:false}});promiseAccessor=false;assert.equal(guestReads,0,'do not invoke an unknown SDK accessor');

  missingSDK=true;const missing=start(check);
  assert.deepEqual((await finished(missing,'site-changed',30000)).result,{status:'site-changed',stage:'native-config-pending',loginObservation:{version:1,rows:[],truncated:false}});
  missingSDK=false;assert.equal(progress.some(item=>item.id===missing),false);assert.deepEqual(await activeTabs(),beforeCheck);
  assert.equal(JSON.stringify(messages).includes('Hilton Honors Login'),false);
  assert.equal(JSON.stringify(messages).includes('PRIVATE_DOCUMENT_CONTENT'),false);

  nativeMode=true;
  const backgroundNative=start(check);await finished(backgroundNative,'authenticated');
  assert.equal(nativeReads,1);assert.equal(progress.some(item=>item.id===backgroundNative),false);assert.deepEqual(await activeTabs(),beforeCheck);
  const nativeAttach=start(attach()),nativeConsent=await confirmation(nativeAttach);
  assert.equal(nativeReads,2);await nativeConsent.locator('#connect').click();await finished(nativeAttach,'authenticated');assert.equal(nativeReads,3,'confirmation requires a fresh server query');
  const nativeChanged=start(attach()),nativeChangedConsent=await confirmation(nativeChanged);signedIn='987654321';
  await nativeChangedConsent.locator('#connect').click();await finished(nativeChanged,'identity-mismatch');assert.equal(nativeReads,5);signedIn=member;
  nativeStatus=403;const nativeRefused=start(check);await finished(nativeRefused,'access-denied');assert.equal(nativeReads,6);assert.equal(progress.some(item=>item.id===nativeRefused),false);
  nativeStatus=401;const nativeLogin=start(manual),nativeLoginPage=await human(nativeLogin);
  await wait(()=>nativeReads===8,'one read in the new human login document');
  assert.deepEqual(nativeReadPages.slice(6),['https://www.hilton.com/en/hilton-honors/guest/my-account/','https://www.hilton.com/en/hilton-honors/login/']);
  await sleep(1000);assert.equal(nativeReads,8,'same human document must not repeat a native request');
  nativeStatus=200;await nativeLoginPage.reload();await finished(nativeLogin,'authenticated');assert.equal(nativeReads,9,'same-URL human replacement re-arms once');
  nativeMissing=true;const absent=start(attach());
  await wait(()=>context!.pages().some(page=>page.url().startsWith('https://www.hilton.com/')),'missing-session document');
  await worker.evaluate(()=>{const original=Date.now;(globalThis as any).restoreClock=()=>{Date.now=original;};Date.now=()=>original()+21000;});
  const absentPage=await human(absent);await worker.evaluate(()=>(globalThis as any).restoreClock());
  assert.equal(nativeReads,9,'no native query without a session candidate');assert.equal(passwordRequests,0);
  nativeMissing=false;await absentPage.reload();const absentConsent=await confirmation(absent);
  assert.equal(nativeReads,10);await absentConsent.locator('#connect').click();await finished(absent,'authenticated');assert.equal(nativeReads,11);

  nativeApplication='search';
  for(const sdk of [false,true]){
   nativeSDK=sdk;const readsBefore:number=nativeReads,activeBefore=await activeTabs(),search=start(check);await finished(search,'authenticated');
   assert.equal(nativeReads,readsBefore+(sdk?0:1));assert.equal(progress.some(item=>item.id===search),false);assert.deepEqual(await activeTabs(),activeBefore);
  }
  nativeSDK=false;const searchReads=nativeReads;
  signedIn='987654321';const searchChanged=start(check);await finished(searchChanged,'identity-mismatch');assert.equal(nativeReads,searchReads+1);signedIn=member;
  nativeStatus=403;const searchRefused=start(check);await finished(searchRefused,'access-denied');assert.equal(nativeReads,searchReads+2);assert.equal(progress.some(item=>item.id===searchRefused),false);
  nativeStatus=200;nativeApplication='auth';nativeMode=false;

  signedIn='987654321';const wrong=start(check);await finished(wrong,'identity-mismatch');
  signedIn=member;const changed=start(attach()),changedConsent=await confirmation(changed);
  const changedPage=context.pages().find(page=>page.url().startsWith('https://www.hilton.com/'))!;
  await changedPage.evaluate(()=>(window as any).fixture.changeIdentity('987654321'));
  await changedConsent.locator('#connect').click();await finished(changed,'identity-mismatch');
  const mutating=start(attach()),mutatingConsent=await confirmation(mutating);
  await context.pages().find(page=>page.url().startsWith('https://www.hilton.com/'))!.evaluate(()=>(window as any).fixture.mutateIdentity('987654321'));
  await mutatingConsent.locator('#connect').click();await finished(mutating,'identity-mismatch');
  const racing=start(attach()),racingConsent=await confirmation(racing);
  await context.pages().find(page=>page.url().startsWith('https://www.hilton.com/'))!.evaluate(()=>(window as any).fixture.replaceDuringRead());
  await racingConsent.locator('#connect').click();await finished(racing,'site-changed');
  const lostSession=start(attach()),lostConsent=await confirmation(lostSession);
  await context.pages().find(page=>page.url().startsWith('https://www.hilton.com/'))!.evaluate(()=>(window as any).fixture.signedOut());
  await lostConsent.locator('#connect').click();await finished(lostSession,'signed-out');

  signedIn=null;const readsBefore=guestReads,loadsBefore=applicationLoads,spa=start(manual),login=await human(spa);
  assert.equal(login.url(),'https://www.hilton.com/en/hilton-honors/login/');
  assert.equal(applicationLoads,loadsBefore+2,'check the account page before opening the login form');
  await login.locator('input[type="password"]').fill('SYNTHETIC_TYPING_ONLY');await sleep(900);
  assert.equal(applicationLoads,loadsBefore+2,'keep the loaded login form while the human types');
  assert.equal(guestReads,readsBefore);assert.equal(passwordRequests,0);
  await complete(login);await finished(spa,'authenticated');assert.equal(guestReads,readsBefore);
  const navigating=start(manual),navigationPage=await human(navigating);signedIn=member;
  await navigationPage.goto('https://www.hilton.com/en/hilton-honors/guest/my-account/');await finished(navigating,'authenticated');

  signedIn='987654321';const correction=start(manual),correctionPage=await human(correction);
  await sleep(400);assert.equal(correctionPage.isClosed(),false);assert.equal(results.has(correction),false);
  signedIn=member;await correctionPage.goto('https://www.hilton.com/en/hilton-honors/guest/my-account/');await finished(correction,'authenticated');
  signedIn='987654321';const spaCorrection=start(manual),spaCorrectionPage=await human(spaCorrection);
  await spaCorrectionPage.evaluate(()=>{(window as any).fixture.signedOut();(window as any).fixture.complete('123456789');});await finished(spaCorrection,'authenticated');

  signedIn=null;const cancelled=start(manual),cancelPage=await human(cancelled);
  const popupPromise=context.waitForEvent('page');await cancelPage.evaluate(()=>window.open('/fixture/popup'));const popup=await popupPromise;await popup.waitForLoadState('domcontentloaded');
  const grandchildPromise=context.waitForEvent('page');await popup.evaluate(()=>window.open('/fixture/popup'));await grandchildPromise;
  socket!.send(JSON.stringify({type:'hotel-cancel',id:'f'.repeat(32)}));await sleep(150);assert.equal(results.has(cancelled),false);
  socket!.send(JSON.stringify({type:'hotel-cancel',id:cancelled}));await finished(cancelled,'cancelled');

  const expired=start(manual);await human(expired);
  await worker.evaluate(()=>{const original=Date.now;(globalThis as any).restoreClock=()=>{Date.now=original;};Date.now=()=>original()+16*60*1000;});
  await finished(expired,'timeout');await worker.evaluate(()=>(globalThis as any).restoreClock());

  const offsite=start(manual),offsitePage=await human(offsite);await offsitePage.goto('https://unrelated.example/');await finished(offsite,'site-changed');
  signedIn=member;const refused=start(attach()),refusedConsent=await confirmation(refused);await refusedConsent.locator('#cancel').click();await finished(refused,'cancelled');
  const closedConfirmation=start(attach()),closedConsent=await confirmation(closedConfirmation);await closedConsent.close();await finished(closedConfirmation,'cancelled');
  assert.equal(passwordRequests,0);assert.equal(guestReads,0);assert.equal(marketingLoads,0,'account operations must enter the observed application');assert.deepEqual(unexpected,[]);
  assert.equal(JSON.stringify(messages).includes(member),false,'raw member identity must stay in browser');
  assert.equal(JSON.stringify(messages).includes('SYNTHETIC_TYPING_ONLY'),false);
 }finally{await context?.close();for(const peer of server.clients)peer.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));fs.rmSync(root,{recursive:true,force:true});}
});
