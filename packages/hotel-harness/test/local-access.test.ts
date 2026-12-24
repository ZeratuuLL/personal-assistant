import assert from 'node:assert/strict';
import test from 'node:test';
import { hotelBrowserError } from '../src/browser-connection.js';
import { HotelError } from '../src/errors.js';

test('known provider and Keychain failures retain their distinct classifications',()=>{
 for(const code of ['ACCESS_DENIED','CREDENTIAL_ACCESS_DENIED','HOTEL_BROWSER_CONNECTION_REQUIRED'] as const){
  const original=new HotelError(code);assert.equal(hotelBrowserError(original),original);
 }
 assert.equal(hotelBrowserError(Object.assign(new Error('private'),{code:'EIO'})).code,'BROWSER_ERROR');
});
