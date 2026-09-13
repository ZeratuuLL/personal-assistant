import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
import {offlineProxy} from '../src/offline-proxy.js';
import {prepareQuietBrowser,browserOptions} from '../src/browser.js';
import {hasCleanSession,recordCleanSession} from '../src/quiet-session.js';
import {profileProcesses} from '../src/background-browser.js';

async function connect(port:number){const socket=net.connect(port,'127.0.0.1');await once(socket,'connect');socket.on('error',()=>{});return socket;}
async function assertPortClosed(port:number){
 const socket=net.connect(port,'127.0.0.1');
 try{const [error]=await once(socket,'error');assert.equal(error.code,'ECONNREFUSED');}
 finally{socket.destroy();}
}

test('offline proxy rejects HTTP and CONNECT and closes idle sockets and listener',async()=>{
 const proxy=await offlineProxy();const port=Number(new URL(proxy.server).port);
 const clients:net.Socket[]=[];
 try{
  for(const request of ['GET http://example.invalid/ HTTP/1.1\r\nHost: example.invalid\r\n\r\n','CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid:443\r\n\r\n']){
   const socket=await connect(port);clients.push(socket);const received=once(socket,'data');socket.write(request);
   assert.match(String((await received)[0]),/^HTTP\/1\.1 503 /);
  }
  const idle=await connect(port);clients.push(idle);const closed=new Promise<void>(resolve=>idle.once('close',()=>resolve()));
  await proxy.close();await closed;
  assert.equal(idle.destroyed,true);await assertPortClosed(port);
  await proxy.close();
 }finally{clients.forEach(socket=>socket.destroy());await proxy.close();}
});

test('preparation rejects redirected profiles and closes its proxy after launch failure',async(t)=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-preparation-failure-'));
 try{
  const linked=path.join(directory,'linked');fs.symlinkSync(os.tmpdir(),linked);
  await assert.rejects(prepareQuietBrowser(linked),{code:'PROFILE_MISMATCH'});
  fs.mkdirSync(path.join(directory,'Default'));recordCleanSession(directory);
  let port:number|undefined;
  t.mock.method(chromium,'launchPersistentContext',async(_directory:string,options:NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>)=>{
   port=Number(new URL(options.proxy!.server).port);throw Error('synthetic launch failure');
  });
  await assert.rejects(prepareQuietBrowser(directory),/synthetic launch failure/);
  assert.equal(hasCleanSession(directory),false);assert.ok(port);await assertPortClosed(port);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('preparation clears hanging restored pages without contacting the site and retains session cookies',
 {skip:process.env.HOTEL_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-preparation-browser-'));
 const pending=new Set<http.ServerResponse>();let requests=0;
 const server=http.createServer((request,response)=>{
  requests++;
  if(request.url==='/hanging.js'){pending.add(response);response.once('close',()=>pending.delete(response));return;}
  response.writeHead(200,{'content-type':'text/html'});
  response.end('<body>Local fixture<script async src="/hanging.js"></script>');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');
 const url=`http://127.0.0.1:${address.port}/`;
 let context:Awaited<ReturnType<typeof chromium.launchPersistentContext>>|undefined;
 try{
  context=await chromium.launchPersistentContext(directory,{...browserOptions(true),timeout:10000});
  const page=context.pages()[0]??await context.newPage();
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:5000});
  await page.evaluate(()=>{document.cookie='preparation_session=retained; SameSite=Lax';});
  await context.close();context=undefined;
  const before=requests;const started=Date.now();
  await prepareQuietBrowser(directory);
  assert.ok(Date.now()-started<25000,'preparation should not wait for the restored resource to load');
  assert.equal(requests,before,'no restored request reaches the site before offline emulation');
  assert.equal(hasCleanSession(directory),true);
  const processes=execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8'});
  assert.deepEqual(profileProcesses(processes,directory),[]);
  context=await chromium.launchPersistentContext(directory,{...browserOptions(true),timeout:10000});
  const read=context.pages()[0]??await context.newPage();
  await read.goto(url,{waitUntil:'domcontentloaded',timeout:5000});
  assert.equal(await read.evaluate(()=>document.cookie.includes('preparation_session=retained')),true);
  for(const page of context.pages())await page.close();
 }finally{
  await context?.close();for(const response of pending)response.end();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  fs.rmSync(directory,{recursive:true,force:true});
 }
});
