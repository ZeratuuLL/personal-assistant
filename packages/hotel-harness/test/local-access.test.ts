import assert from 'node:assert/strict';
import test from 'node:test';
import { hotelBrowserError } from '../src/browser-connection.js';
import { HotelError } from '../src/errors.js';
import { hiltonAccount } from '../src/providers/hilton/account.js';
import { Sessions } from '../src/session.js';

for(const code of ['EPERM','EACCES'])test(`local ${code} stops before a browser connection with actionable guidance`,async()=>{
 class DeniedSessions extends Sessions {
  override ensure():string {throw Object.assign(new Error('private path must not escape'),{code});}
 }
 let opened=false;
 await assert.rejects(hiltonAccount.connect('example','check',{sessions:new DeniedSessions('/unused'),connector:{assertWorker:()=>undefined,connect:async()=>{opened=true;throw Error('must not open');}}}),error=>{
  assert.ok(error instanceof HotelError);assert.equal(error.code,'HOTEL_LOCAL_ACCESS_DENIED');
  assert.match(error.message,/local permission/);assert.doesNotMatch(error.message,/private path|Chrome is installed/);return true;
 });
 assert.equal(opened,false);
});
test('known provider and Keychain failures retain their distinct classifications',()=>{
 for(const code of ['ACCESS_DENIED','CREDENTIAL_ACCESS_DENIED','HOTEL_BROWSER_CONNECTION_REQUIRED'] as const){
  const original=new HotelError(code);assert.equal(hotelBrowserError(original),original);
 }
 assert.equal(hotelBrowserError(Object.assign(new Error('private'),{code:'EIO'})).code,'BROWSER_ERROR');
});
