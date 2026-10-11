import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {chromium,type BrowserContext,type Worker} from 'playwright-core';

async function exercisePackagedReload(bundleName:'browser-extension'|'hotel-browser-extension') {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),bundleName+'-reload-test-'));
 const extension=path.join(root,'extension');fs.mkdirSync(extension);
 const bundle=new URL(`../../../dist/${bundleName}/`,import.meta.url);
 const manifest={...JSON.parse(fs.readFileSync(new URL('manifest.json',bundle),'utf8')),
  key:generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),version:'0.1.0'};
 fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify(manifest));
 fs.writeFileSync(path.join(extension,'worker.js'),"globalThis.fixtureBuild='initial';chrome.runtime.onInstalled.addListener(()=>{});");
 let context:BrowserContext|undefined;
 try {
  context=await chromium.launchPersistentContext(path.join(root,'chrome'),{
   executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true,
   ignoreDefaultArgs:['--disable-extensions'],args:['--load-extension='+extension]});
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const id=new URL(worker.url()).hostname;
  // Configure only this disposable fixture through Chrome's normal UI.
  const manager=await context.newPage();await manager.goto('chrome://extensions/');
  const toggle=manager.locator('#devMode');await toggle.waitFor();
  if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();await manager.close();
  const originalPages=context.pages();const originalUrls=originalPages.map(p=>p.url());
  const before=await worker.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version);
  assert.equal(before,'0.1.0');
  // Crucial bootstrap: these files did not exist when the old extension loaded.
  for(const file of ['reload.html','reload.js'])fs.copyFileSync(new URL(file,bundle),path.join(extension,file));
  fs.writeFileSync(path.join(extension,'status.html'),'<!doctype html><title>Synthetic status</title>');
  fs.writeFileSync(path.join(extension,'worker.js'),"globalThis.fixtureBuild='same-version-update';chrome.runtime.onInstalled.addListener(()=>{});");
  assert.equal(await worker.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.1.0');
  // A mismatched target must neither reload nor close the tab.
  const invalid=await context.newPage();await invalid.goto('chrome-extension://'+id+'/reload.html?version=0.3.0');
  await invalid.waitForTimeout(500);
  assert.equal(invalid.isClosed(),false);
  assert.equal(await worker.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.1.0');
  await invalid.close();
  const reload=await context.newPage();const closed=reload.waitForEvent('close',{timeout:10000});
  await reload.goto('chrome-extension://'+id+'/reload.html?version=0.1.0').catch(()=>{});await closed;
  // A fresh service worker with the same manifest version proves that activation
  // replaced running code, rather than mistaking semantic-version equality for
  // byte equality.
  let current:Worker|undefined;
  for(let i=0;i<50;i++){
   current=context.serviceWorkers().find(w=>w!==worker&&new URL(w.url()).hostname===id);
   if(current)break;await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(current,'reloaded service worker started');
  assert.equal(await current.evaluate(()=>(globalThis as any).fixtureBuild),'same-version-update');
  assert.equal(await current.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.1.0');
  fs.writeFileSync(path.join(extension,'worker.js'),"globalThis.fixtureBuild='version-update';chrome.runtime.onInstalled.addListener(()=>{});");
  fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({...manifest,version:'0.2.0'}));
  const versionReload=await context.newPage();const versionClosed=versionReload.waitForEvent('close',{timeout:10000});
  await versionReload.goto('chrome-extension://'+id+'/reload.html?version=0.2.0').catch(()=>{});await versionClosed;
  let versionCurrent:Worker|undefined;
  for(let i=0;i<50;i++){
   versionCurrent=context.serviceWorkers().find(w=>w!==current&&new URL(w.url()).hostname===id);
   if(versionCurrent)break;await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(versionCurrent,'version-updated service worker started');
  assert.equal(await versionCurrent.evaluate(()=>(globalThis as any).fixtureBuild),'version-update');
  current=versionCurrent;
  assert.equal(await current.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.2.0');
  assert.deepEqual(context.pages(),originalPages);assert.deepEqual(context.pages().map(p=>p.url()),originalUrls);
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
}

for(const bundleName of ['browser-extension','hotel-browser-extension'] as const)test(`packaged ${bundleName} activation reloads changed disk code even at the same version and closes only its own tab`,
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},()=>exercisePackagedReload(bundleName));
