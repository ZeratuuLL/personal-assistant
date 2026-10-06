import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {connect,Sessions} from '../src/session.js';
import {launchBrowser,prepareQuietBrowser} from '../src/browser.js';
import {launchBackgroundBrowser} from '../src/background-browser.js';
import {recoverHotel,setupHotel} from '../src/recovery.js';
import {recoverIhgAccount} from '../../credential-worker/src/ihg-recovery.js';
import {recoverMarriottAccount} from '../../credential-worker/src/marriott-recovery.js';
import {recoverHiltonAccount} from '../../credential-worker/src/hilton-recovery.js';

test('all deprecated browser entry points refuse before profile writes, launches or credential use',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-ordinary-only-'));
 let launches=0,events=0,contexts=0;
 t.mock.method(chromium,'launchPersistentContext',async()=>{launches++;throw Error('Unexpected browser launch');});
 try{
  const missing=path.join(root,'must-not-exist'),sessions=new Sessions(missing);
  for(const source of ['ihg','hilton','marriott','hyatt'])for(const login of [false,true])
   await assert.rejects(connect(source,'fixture',login,sessions),{code:'HOTEL_ORDINARY_BROWSER_REQUIRED'});
  for(const run of [()=>launchBrowser(missing,true),()=>launchBrowser(missing,false,true),()=>launchBackgroundBrowser(missing),()=>prepareQuietBrowser(missing)])
   await assert.rejects(run(),{code:'HOTEL_ORDINARY_BROWSER_REQUIRED'});
  const credential={username:'synthetic-user',password:'synthetic-passphrase-that-must-never-escape'};
  const runtime={cancelled:()=>false,onContext:()=>{contexts++;},onEvent:()=>{events++;}};
  for(const recover of [recoverIhgAccount,recoverMarriottAccount,recoverHiltonAccount])
   await assert.rejects(recover(missing,'fixture',credential,runtime),(error:any)=>error.code==='HOTEL_ORDINARY_BROWSER_REQUIRED'&&!String(error).includes(credential.password));
  assert.equal(launches,0);assert.equal(events,0);assert.equal(contexts,0);
  assert.equal(fs.existsSync(missing),false);assert.deepEqual(fs.readdirSync(root),[]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('Marriott recovery requires valid device route state before credential access',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-marriott-invalid-route-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 t.mock.method(Sessions.prototype,'ensure',function(source:string,profile:string){
  const directory=path.join(root,source,profile);fs.mkdirSync(directory,{recursive:true});return directory;
 });
 for(const source of ['marriott'] as const){
  for(const run of [()=>recoverHotel(source,'fixture'),()=>setupHotel(source,'fixture')])
   await assert.rejects(run(),error=>['HOTEL_BROWSER_STATE_INVALID','MARRIOTT_PUBLIC_ROUTE_REQUIRED','CREDENTIAL_RECOVERY_UNAVAILABLE'].includes((error as {code?:string}).code??''));
 }
});
