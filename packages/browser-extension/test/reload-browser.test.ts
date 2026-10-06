import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {chromium,type BrowserContext} from 'playwright-core';

test('packaged update page never reloads or closes the extension',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'extension-reload-test-'));
 const extension=path.join(root,'extension');fs.mkdirSync(extension);
 const bundle=new URL('../../../dist/browser-extension/',import.meta.url);
 const manifest={...JSON.parse(fs.readFileSync(new URL('manifest.json',bundle),'utf8')),
  key:generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64'),version:'0.1.0'};
 fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify(manifest));
 fs.writeFileSync(path.join(extension,'worker.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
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
  fs.writeFileSync(path.join(extension,'manifest.json'),JSON.stringify({...manifest,version:'0.2.0'}));
  assert.equal(await worker.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.1.0');
  // A mismatched target must neither reload nor close the tab.
  const invalid=await context.newPage();await invalid.goto('chrome-extension://'+id+'/reload.html?version=0.3.0');
  await invalid.waitForTimeout(500);
  assert.equal(invalid.isClosed(),false);
  assert.equal(await worker.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.1.0');
  await invalid.close();
  const update=await context.newPage();await update.goto('chrome-extension://'+id+'/reload.html?version=0.2.0');
  await assert.doesNotReject(()=>update.locator('#status').waitFor({state:'visible'}));
  assert.match(await update.locator('#status').innerText(),/Open chrome:\/\/extensions and click Reload/);
  await update.waitForTimeout(500);
  assert.equal(update.isClosed(),false);assert.ok(context.serviceWorkers().includes(worker));
  assert.equal(await worker.evaluate(()=>(globalThis as any).chrome.runtime.getManifest().version),'0.1.0');
  await update.close();
  assert.deepEqual(context.pages(),originalPages);assert.deepEqual(context.pages().map(p=>p.url()),originalUrls);
 }finally{await context?.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('update page source owns no extension lifecycle API',()=>{
 const source=fs.readFileSync(new URL('../assets/reload.js',import.meta.url),'utf8');
 assert.doesNotMatch(source,/runtime\.reload|tabs\.(?:remove|update|create)|windows\./);
});
