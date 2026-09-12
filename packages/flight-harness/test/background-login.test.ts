import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {withBrowser} from '../src/browser.js';
import {airlineSession} from '../src/providers/airline-session.js';
import {ProfileStore} from '../src/profile.js';
import {FlightError} from '../src/errors.js';

test('background login never opens manual fallback and explicit manual mode never calls recovery',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1'},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-background-'));
  const store=new ProfileStore(root);store.create('delta','fixture');
  const modes:boolean[]=[];let signedIn=false;let manual=0;let recoveries=0;
  const browser:typeof withBrowser=async(source,profile,headless,work)=>{
    modes.push(headless);
    // Keep the fixture itself invisible while observing requested launch mode.
    return withBrowser(source,profile,true,async page=>{
      await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:signedIn?'<button>Sign out</button>':'<button>Log In</button>'}));
      return work(page);
    },store);
  };
  const base={source:'delta' as const,origin:'https://www.delta.com',loginUrl:'https://www.delta.com/login',checkUrl:'https://www.delta.com/check',
    inspect:async()=>signedIn?'authenticated' as const:'signed-out' as const};
  const options={onManualLoginReady:()=>manual++};
  try {
    await assert.rejects(airlineSession(base,store,browser).login('fixture',options),{code:'BACKGROUND_LOGIN_UNAVAILABLE'});
    const challenge=airlineSession({...base,recover:async()=>{recoveries++;return 'verification-required' as const;}},store,browser);
    await assert.rejects(challenge.login('fixture',options),{code:'VERIFICATION_REQUIRED'});
    assert.equal(recoveries,1);assert.equal(manual,0);assert.ok(modes.every(Boolean));
    modes.length=0;
    const manualSession=airlineSession({...base,recover:async()=>{recoveries++;throw new FlightError('CREDENTIAL_REJECTED');},
      prepareLogin:async page=>{signedIn=true;await page.setContent('<button>Sign out</button>');}},store,browser);
    await manualSession.login('fixture',{interactive:true,...options});
    assert.equal(recoveries,1,'Explicit manual mode skips all Keychain submission');
    assert.deepEqual(modes,[false,true],'Manual browser is followed by a fresh headless check');
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
