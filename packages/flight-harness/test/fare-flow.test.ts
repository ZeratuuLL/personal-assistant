import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ProfileStore} from '../src/profile.js';
import {withBrowser} from '../src/browser.js';
import {continueOutboundFare} from '../src/providers/alaska.js';

test('fare continuation handles slotted Saver, preserves Main, and accepts direct results', {skip:process.env.FLIGHT_BROWSER_TEST!=='1'}, async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-fare-flow-'));
  const store=new ProfileStore(root);store.create('alaska','fixture');
  try {
    await withBrowser('alaska','fixture',true,async page=>{
      for(const [product,label] of [['Saver','Continue with Saver'],['Main','Continue with flights']]) {
        await page.setContent(`<button onclick="document.body.dataset.choice='upgrade'">Upgrade to Main</button><fare-choice>${label}</fare-choice><button onclick="document.body.dataset.choice='booking'">Book</button>`);
        await page.locator('fare-choice').evaluate(el=>{
          el.attachShadow({mode:'open'}).innerHTML='<button><slot></slot></button>';
          el.addEventListener('click',()=>document.body.dataset.choice='requested');
        });
        // Simulate the response being unavailable until the selected fare is confirmed.
        const response=page.waitForFunction(()=>document.body.dataset.choice!==undefined).then(()=> 'returns');
        assert.equal(await continueOutboundFare(page,product!,response),'returns');
        assert.equal(await page.locator('body').getAttribute('data-choice'),'requested');
      }
      await page.setContent('<button onclick="document.body.dataset.choice=\'unexpected\'">Continue with flights</button>');
      assert.equal(await continueOutboundFare(page,'First',Promise.resolve('direct returns')),'direct returns');
      assert.equal(await page.locator('body').getAttribute('data-choice'),null);
    },store);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
