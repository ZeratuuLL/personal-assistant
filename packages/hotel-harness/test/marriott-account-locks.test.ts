import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { HotelError } from '../src/errors.js';
import { marriottPublicRouteName } from '../src/providers/marriott/state.js';
import { withMarriottAccountLocks } from '../src/providers/marriott/account.js';
import { marriottFixture } from './fixtures/marriott-public.js';

const denied=(value:Promise<unknown>,code:HotelError['code'])=>assert.rejects(value,error=>error instanceof HotelError&&error.code===code);

test('Marriott account work holds target then transport and returns only the validated explicit connection',async t=>{
 const f=marriottFixture(t);await f.route();let entered=false;
 const result=await withMarriottAccountLocks('personal',async context=>{
  entered=true;assert.equal(context.targetDirectory,f.sessions.directory('marriott','personal'));
  assert.equal(context.transportDirectory,f.sessions.directory('hilton','transport'));
  assert.equal(context.route.transport.profile,'transport');assert.equal(context.connection.extensionId.length,32);
  await denied(f.sessions.locked('marriott','personal',async()=>{}),'PROFILE_BUSY');
  await denied(f.sessions.locked('hilton','transport',async()=>{}),'PROFILE_BUSY');
  return 'done';
 },f.sessions);
 assert.equal(result,'done');assert.equal(entered,true);
});

test('Marriott account locks refuse target or transport contention before work',async t=>{
 const f=marriottFixture(t);await f.route();let entered=false,run=()=>withMarriottAccountLocks('personal',async()=>{entered=true;},f.sessions);
 await f.sessions.locked('marriott','personal',async()=>denied(run(),'PROFILE_BUSY'));assert.equal(entered,false);
 await f.sessions.locked('hilton','transport',async()=>denied(run(),'PROFILE_BUSY'));assert.equal(entered,false);
});

test('Marriott account locks revalidate route and transport state while both locks are held',async t=>{
 const f=marriottFixture(t);await f.route();const routeFile=path.join(f.sessions.directory('marriott','personal'),marriottPublicRouteName);
 fs.writeFileSync(routeFile,JSON.stringify({version:1,source:'marriott',profile:'personal',transport:{source:'hilton',profile:'missing'}}),{mode:0o600});
 await denied(withMarriottAccountLocks('personal',async()=>assert.fail('work must not run'),f.sessions),'HOTEL_BROWSER_STATE_INVALID');
});
