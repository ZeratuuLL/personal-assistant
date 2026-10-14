import {isolatedHome} from './fixtures/legacy-install/isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium,type BrowserContext,type Worker} from 'playwright-core';
import {connectorRelease} from '../src/hotel/connector/runtime/hello.js';
import {transportConfigurationFile} from '../src/hotel/connector/runtime/configuration.js';
import {installationStorageKey} from '../src/hotel/installation.js';
import {randomHex} from '../src/hotel/connector/transport/wire.js';
import {HotelConnectorClient} from '../../hotel-harness/src/connector/client.js';
import {allCapabilitiesHello,connectionRoot} from './fixtures/hotel-connector-runtime.js';
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const packageDirectory=path.resolve(import.meta.dirname,'..');
const loginHref='https://www.hilton.com/en/hilton-honors/login/';
const loginPage='<!doctype html><title>Hilton fixture</title><main><h1>Hilton Honors</h1><form><label>Username<input autocomplete="username"></label></form></main>';

test('Hotels package ships the 1.0 build-keyed self-reload page, not the 0.3 one',()=>{
 const inventory=JSON.parse(fs.readFileSync(new URL('../hotel-bundle.json',import.meta.url),'utf8'));
 assert.equal(inventory.assets['reload.html'],'assets/hotel/reload.html');
 assert.equal(inventory.assets['reload.js'],'assets/hotel/reload.js');
 const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.hotel.json',import.meta.url),'utf8'));
 assert.equal(manifest.name,'Personal Assistant — Hotels');
 assert.equal(manifest.version,connectorRelease);
});

// N9b-min. Rule 11 exception: Playwright's bundled Chromium only, headless, a fresh temp profile under the
// isolated HOME, Playwright's default mock keychain and basic password store (never ignored), and every
// network request routed to a fixture or aborted. No Google Chrome, no real profile, no Keychain.
test('packaged 1.0 hotel extension: worker starts inert, receives configuration, connects, runs a primitive round trip and survives a deliberate reload',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:240000},async()=>{
 assert.ok(isolatedHome&&os.homedir()===isolatedHome);
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hotel-packaged-')));
 // 1. Build the release and install it as the installer leaves it: 0500 directory, 0400 files.
 const release=path.join(temp,'release'),extension=path.join(temp,'extension');
 const output=execFileSync(process.execPath,[path.join(packageDirectory,'build-hotel.mjs'),'--out',release],{encoding:'utf8'});
 const build=/\(build ([0-9a-f]{64})\)/.exec(output)?.[1];assert.ok(build,output);
 const root=await connectionRoot(build);
 fs.mkdirSync(extension);
 for(const name of fs.readdirSync(release))fs.copyFileSync(path.join(release,name),path.join(extension,name));
 fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({...JSON.parse(fs.readFileSync(path.join(release,'manifest.json'),'utf8')),key:root.connection.publicKey}));
 const protect=(directory:string,files:boolean)=>{for(const name of fs.readdirSync(directory))fs.chmodSync(path.join(directory,name),files?0o400:0o600);fs.chmodSync(directory,files?0o500:0o700);};
 protect(extension,true);
 const modeOf=(file:string)=>fs.statSync(file).mode&0o777;
 let context:BrowserContext|undefined;const clients:HotelConnectorClient[]=[],unexpected:string[]=[];let loginLoads=0;
 try{
  // 2. Launch: bundled Chromium, headless, temporary profile; Playwright's default --use-mock-keychain and --password-store=basic stay.
  // HOME is isolated, so point Playwright at the read-only browser download cache of the account (binaries only).
  const executablePath=execFileSync(process.execPath,['-e','console.log(require("playwright-core").chromium.executablePath())'],{encoding:'utf8',cwd:packageDirectory,env:{...process.env,HOME:os.userInfo().homedir}}).trim();
  const launch=async()=>{
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{executablePath,headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
  await context.route(/^https?:/,async route=>{
   const url=new URL(route.request().url());
   if(url.origin==='https://www.hilton.com'&&url.pathname==='/en/hilton-honors/login/'){loginLoads++;await route.fulfill({contentType:'text/html',body:loginPage});return;}
   unexpected.push(url.origin+url.pathname);await route.abort();
  });
  };
  await launch();
  // 3. The worker starts and importScripts('hotel-injections.js') succeeded under the extension CSP: the worker
  // reached connector initialization, so its alarm listener and wake alarm exist.
  const worker:Worker=context!.serviceWorkers()[0]??await context!.waitForEvent('serviceworker');
  assert.equal(new URL(worker.url()).host,root.connection.extensionId);
  await sleep(500);
  assert.ok(await worker.evaluate(async()=>Boolean(await (globalThis as any).chrome.alarms.get('hotels-connector-wake'))),'worker reached connector startup');
  assert.ok(await worker.evaluate(()=>Object.keys(globalThis).length>0));
  // Stored installation ID, but no delivered configuration yet: the runtime stays inert and opens no socket.
  await worker.evaluate(([key,id])=>(globalThis as any).chrome.storage.local.set({[key!]:id}),[installationStorageKey,root.installationId]);
  const wake=()=>worker.evaluate(()=>(globalThis as any).chrome.alarms.create('hotels-connector-wake',{when:Date.now()+100,periodInMinutes:0.5}));
  await wake();
  await assert.rejects(HotelConnectorClient.connect({enabled:true,root:root.root,hello:allCapabilitiesHello(),admissionMs:2500}),{code:'admission-timeout'});
  // 4. The deliberate installer delivers connector-transport.json (as an upgrade rewrite of the protected directory).
  fs.chmodSync(extension,0o700);
  fs.writeFileSync(path.join(extension,transportConfigurationFile),root.configuration,{mode:0o400});
  protect(extension,true);
  assert.equal(modeOf(extension),0o500);for(const name of fs.readdirSync(extension))assert.equal(modeOf(path.join(extension,name)),0o400,name);
  // 5. The composed transport connects and negotiates every capability.
  const connecting=HotelConnectorClient.connect({enabled:true,root:root.root,hello:allCapabilitiesHello(),admissionMs:30000});
  await wake();
  const client=await connecting;clients.push(client);
  const first=await client.host.ready(Date.now()+10000);
  // 6. One real primitive round trip in a routed fixture page.
  const reference=await client.open({provider:'hilton',purpose:'authentication',admissionMs:10000});
  const created=await client.call(reference,'tab.create',{route:'hilton.login',href:loginHref,intentId:randomHex()});
  assert.equal(created.owned,true);
  const waited=await client.call(reference,'tab.wait',{tab:created.tab,ready:'complete'});
  assert.equal(waited.route,'hilton.login');assert.equal(waited.ready,'complete');assert.ok(waited.document);
  const probe=await client.call(reference,'document.probe',{document:waited.document!,facts:['document.ready','login.shape']});
  assert.equal(probe.document.id,waited.document!.id);
  assert.deepEqual(probe.facts.find(fact=>fact.id==='document.ready'),{id:'document.ready',value:'complete'},JSON.stringify(probe));
  assert.ok(probe.visitedNodes>0,'the injected probe walked the page');
  assert.ok(loginLoads>=1);
  assert.deepEqual(await client.call(reference,'tab.close',{tab:created.tab}),{confirmed:true});
  assert.deepEqual(await client.finish(reference),{closed:true,cleanup:'complete'});
  // 7. Deliberate reload, as a browser relaunch on the same temp profile with the same unpacked extension (onStartup, persisted storage):
  // the worker restarts, reconnects to the same listener under a new epoch, and a second negotiate succeeds.
  await context!.close();await launch();
  let second=first;for(const end=Date.now()+30000;second.epoch===first.epoch&&Date.now()<end;){await sleep(250);second=await client.host.ready(Date.now()+30000);}
  assert.notEqual(second.epoch,first.epoch,'a restarted worker starts a new session epoch');
  await client.close();clients.length=0;
  const again=await HotelConnectorClient.connect({enabled:true,root:root.root,hello:allCapabilitiesHello(),admissionMs:30000});clients.push(again);
  const confirm=await again.open({provider:'hilton',purpose:'authentication',admissionMs:10000});
  assert.deepEqual(await again.finish(confirm),{closed:true,cleanup:'complete'});
  assert.deepEqual(unexpected,[]);
 }finally{
  for(const client of clients)await client.close().catch(()=>undefined);
  await context?.close();
  fs.chmodSync(extension,0o700);for(const name of fs.readdirSync(extension))fs.chmodSync(path.join(extension,name),0o600);
  root.cleanup();fs.rmSync(temp,{recursive:true,force:true});
 }
});
