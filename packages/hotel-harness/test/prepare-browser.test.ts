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

test('retired preparation does not launch or modify an existing profile',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-preparation-refusal-'));
 try{
  fs.mkdirSync(path.join(directory,'Default'));recordCleanSession(directory);
  const before=fs.readdirSync(directory);let launches=0;
  t.mock.method(chromium,'launchPersistentContext',async()=>{launches++;throw Error('Unexpected Chrome');});
  await assert.rejects(prepareQuietBrowser(directory),{code:'HOTEL_ORDINARY_BROWSER_REQUIRED'});
  assert.equal(launches,0);assert.equal(hasCleanSession(directory),true);assert.deepEqual(fs.readdirSync(directory),before);
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
