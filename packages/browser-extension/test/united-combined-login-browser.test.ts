import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';

const outer='app-components-Ciam-styles__innerContainer--fixture';
const section='app-components-Ciam-Password-styles__container--fixture';
const display='app-components-Ciam-MPDisplay-styles__mpSwitch--fixture';
const username='<input id="MPNumber" autocomplete="username" maxlength="11" required>';
const password='<input type="password" autocomplete="current-password" required>';
const submit='<button type="submit">Sign in</button>';
const switchButton='<button id="switch-account-button" type="button">Switch accounts</button>';
const form=(user=true)=>`<form id="login">${user?username:''}${password}${submit}</form>`;
const shell=(user=true,remembered=false)=>`<div class="${outer}"><section class="${section}">${remembered?`<div class="${display}"><input id="username" type="hidden" value="OTHER002">${switchButton}</div>`:''}${form(user)}</section></div>`;
const options={skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:45000};

test('United combined form and outside switch obey the published component boundaries',options,async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'Fixture'}));await page.goto('https://www.united.com/en/us/myunited');
  const script=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  const prepare=async(html:string)=>{
   await page.setContent(html);await page.addScriptTag({content:script});
   await page.evaluate(()=>{
    (window as any).fills=0;(window as any).clicks=0;(window as any).submits=0;
    document.oninput=()=>{(window as any).fills++;};document.onclick=()=>{(window as any).clicks++;};
    document.onsubmit=e=>{e.preventDefault();(window as any).submits++;};
    const hidden=document.querySelector('#username');if(hidden)Object.defineProperty(hidden,'value',{get(){throw Error('Remembered username read');}});
   });
  };
  const action=(name:string,credential?:{username:string;password:string})=>page.evaluate(({name,credential})=>(window as any).fixtureAccount.accountPage('united',name,credential),{name,credential});
  const counts=()=>page.evaluate(()=>({fills:(window as any).fills,clicks:(window as any).clicks,submits:(window as any).submits}));
  for(const [html,state] of [
   [shell(),'credentials'],[shell().replace('maxlength="11"','maxlength="12"'),'unknown'],
   [shell().replace('autocomplete="username"','autocomplete="off"'),'unknown'],
   [shell().replace(' required',' readonly required'),'unknown'],[shell().replace(' required',' disabled required'),'unknown'],
   [shell().replace(username,username+username),'unknown'],[shell().replace(username,username+'<input id="MPIDEmailField">'),'unknown'],
   [shell().replace(password,''),'unknown'],[shell().replace(password,password+'<input type="email">'),'unknown'],
   [shell().replace('id="login"','id="login" action="https://elsewhere.invalid/"'),'unknown'],
   [shell().replace('id="MPNumber"','id="MPNumber" form="other"')+'<form id="other"></form>','unknown'],
   [shell().replace(section,'unknown-section'),'unknown'],[shell()+`<div class="${outer}"></div>`,'unknown'],
   [shell().replace(password,password+'<input autocomplete="new-password" type="password">'),'unknown'],
   [shell()+'<input autocomplete="one-time-code">','verification-required'],[shell()+'<p role="alert">Something went wrong</p>','site-error'],
  ]){await prepare(html!);assert.equal(await action('inspect'),state);await action('password',{username:'REQ00001',password:'SYNTHETIC_PASSWORD'});assert.equal((await counts()).submits,state==='credentials'?1:0);}
  for(const id of ['','short77','TOOLONG000000','NINE00000','BAD*0001','synthetic@example.invalid']){
   await prepare(shell());assert.equal(await action('password',{username:id,password:'SYNTHETIC_PASSWORD'}),'credential-field-unusable');
   assert.deepEqual(await counts(),{fills:0,clicks:0,submits:0});
  }
  for(const id of ['REQ00001','REQ00000001']){
   await prepare(shell());assert.equal(await action('password',{username:id,password:'SYNTHETIC_PASSWORD'}),'submitted');
   assert.deepEqual(await counts(),{fills:2,clicks:1,submits:1});
  }
  for(const [html,expected] of [
   [shell(false,true),'submitted'],[shell(false,true).replace(display,'wrong-display'),'password'],
   [shell(false,true).replace(password,password+'<input type="text">'),'password'],
   [shell(false,true).replace(section,'wrong-section'),'password'],
   [shell(false,true).replace(switchButton,switchButton+switchButton),'password'],
   [shell(false,true).replace('type="button"','disabled type="button"'),'password'],
   [shell(false,true).replace('type="button"','aria-disabled="true" type="button"'),'password'],
   [shell(false,true).replace('type="button"','form="login" type="button"'),'password'],
   [shell(false,true).replace(switchButton,'')+switchButton,'password'],
   [shell(false,true).replace('type="button"','type="submit"'),'password'],
   [shell(false,true).replace(form(false),form(false)+form(false)),'unknown'],
  ]){await prepare(html!);assert.equal(await action('select-account'),expected);assert.deepEqual(await counts(),{fills:0,clicks:expected==='submitted'?1:0,submits:0});}
  // A React input handler replacing the inspected form must prevent password fill.
  await prepare(shell());await page.evaluate(()=>document.querySelector('#MPNumber')!.addEventListener('input',()=>{document.querySelector('form')!.remove();}));
  assert.equal(await action('password',{username:'REQ00001',password:'SYNTHETIC_PASSWORD'}),'unknown');assert.deepEqual(await counts(),{fills:1,clicks:0,submits:0});
 }finally{await browser.close();}
});
