import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hotelConnectionRoot,openHotelBrowser } from '../src/browser-connection.js';
import { HotelError } from '../src/errors.js';
import { Sessions } from '../src/session.js';

// Temporary, private Sessions root only; no Chrome, credentials or saved profiles are accessed.
const source = 'hilton';
const profile = 'personal';

test('browser open uses fixed provider account routes without reading sessions', {timeout: 20000}, async t => {
 const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hotel-browser-workflow-')));
 t.after(() => fs.rmSync(root, {recursive: true, force: true}));
 const sessions = new Sessions(path.join(root, 'sessions'));
 const directory = sessions.ensure(source, profile), bridge = hotelConnectionRoot(directory);
 const forbidden = new Proxy(sessions, {get(){assert.fail('browser open must not inspect or prepare a profile');}});
 const routes={
  ihg:'https://www.ihg.com/rewardsclub/us/en/sign-in',
  hilton:'https://www.hilton.com/en/hilton-honors/login/',
  marriott:'https://www.marriott.com/sign-in.mi',
 } as const;
 for(const [provider,url] of Object.entries(routes)){
  const opened:string[]=[];
  assert.equal(await openHotelBrowser(provider as keyof typeof routes,profile,forbidden,async value=>{opened.push(value);}),url);
  assert.deepEqual(opened,[url]);
 }
 const denied=(promise: Promise<unknown>, code: HotelError['code']) => assert.rejects(promise, error => error instanceof HotelError && error.code === code);
 await denied(openHotelBrowser(source, '../invalid', forbidden), 'INVALID_INPUT');
 await denied(openHotelBrowser(source,profile,forbidden,async()=>{throw new Error('synthetic launch failure');}),'BROWSER_ERROR');
 assert.equal(fs.existsSync(bridge), false);
});
