import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {Sessions} from '../src/session.js';
import {recoverHotel,setupHotel} from '../src/recovery.js';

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
