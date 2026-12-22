import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';

const shell=(button:string)=>`<div class="app-components-Ciam-styles__innerContainer"><form id="login"><input type="hidden" id="username" value="REMEMBERED_OTHER"><input type="password" required><button type="submit">Sign in</button>${button}</form></div>`;
const switchButton='<button id="switch-account-button" type="button">Switch accounts</button>';

test('United account selector clicks only the exact usable same-form control without reading remembered identity',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<p>Fixture</p>'}));
  await page.goto('https://www.united.com/en/us/myunited');
  const script=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  const cases:[string,string][]=[
   [shell(switchButton),'submitted'],[shell(''),'password'],[shell(switchButton+switchButton),'password'],
   [shell(switchButton.replace('type="button"','type="submit"')),'password'],
   [shell(switchButton.replace('type="button"','disabled type="button"')),'password'],
   [shell(switchButton.replace('type="button"','aria-disabled="true" type="button"')),'password'],
   [shell(switchButton.replace('Switch accounts','Switch account')),'password'],
   [shell(switchButton.replace('type="button"','style="display:none" type="button"')),'password'],
   [shell('')+switchButton,'password'],[shell(switchButton.replace('type="button"','form="other" type="button"'))+'<form id="other"></form>','password'],
   [shell(switchButton)+'<div class="app-components-Ciam-styles__innerContainer">Other</div>','unknown'],
   [shell(switchButton)+'<input autocomplete="one-time-code">','verification-required'],
   [shell(switchButton)+'<p role="alert">Something went wrong</p>','site-error'],
   [shell(switchButton).replace('id="login"','id="login" action="https://elsewhere.invalid/"'),'unknown'],
  ];
  for(const [html,status] of cases){
   await page.setContent(html);await page.addScriptTag({content:script});
   await page.evaluate(()=>{
    (window as any).clicks=0;(window as any).submits=0;
    document.addEventListener('click',()=>{(window as any).clicks++;},{once:true});
    document.querySelector('form')!.onsubmit=e=>{e.preventDefault();(window as any).submits++;};
    Object.defineProperty(document.querySelector('#username'),'value',{get(){throw Error('Remembered identity must not be read');}});
   });
   assert.equal(await page.evaluate(()=>(window as any).fixtureAccount.accountPage('united','select-account')),status);
   assert.deepEqual(await page.evaluate(()=>({clicks:(window as any).clicks,submits:(window as any).submits})),{clicks:status==='submitted'?1:0,submits:0});
  }
 }finally{await browser.close();}
});
