import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {buildSync} from 'esbuild';
import {identityDigest} from '../../flight-harness/src/account-binding.js';
import {matchesAccount} from '../src/account-protocol.js';

const outer='app-components-Ciam-styles__innerContainer--fixture';
const section='app-components-Ciam-Password-styles__container--fixture';
const display='app-components-Ciam-MPDisplay-styles__mpSwitch--fixture';
const wrapper='app-components-Ciam-MPDisplay-styles__mpNumberWrapper--fixture';
const identity=(value='REQ00001')=>`<div class="${display}"><div class="${wrapper}"><p><b>MileagePlus number</b></p><p id="target">${value}</p></div><input id="username" type="hidden" value="DO_NOT_READ"></div>`;
const password='<input type="password" autocomplete="current-password" required>';
const submit='<button type="submit">Sign in</button>';
const shell=(value='REQ00001',outside=false)=>`<div class="${outer}"><section class="${section}">${outside?identity(value):''}<form id="login">${outside?'':identity(value)}${password}${submit}</form></section></div>`;
const options={skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:45000};
const salt='8'.repeat(64),proof={salt,identityDigest:identityDigest(salt,'REQ00001')};

test('remembered target uses visible exact bound identity, both placements, and never reads hidden identity',options,async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'Fixture'}));await page.goto('https://www.united.com/en/us/myunited');
  const script=buildSync({stdin:{contents:fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8'),loader:'ts'},bundle:true,write:false,format:'iife',globalName:'fixtureAccount',platform:'browser'}).outputFiles[0]!.text;
  const prepare=async(html:string)=>{
   await page.setContent(html);await page.addScriptTag({content:script});
   await page.evaluate(()=>{
    (window as any).fills=0;(window as any).submits=0;
    document.oninput=()=>{(window as any).fills++;};document.onsubmit=e=>{e.preventDefault();(window as any).submits++;};
    for(const hidden of document.querySelectorAll('input[type="hidden"]'))Object.defineProperty(hidden,'value',{get(){throw Error('Hidden identity read');}});
   });
  };
  const action=(operation:string,remembered:unknown)=>page.evaluate(({operation,remembered})=>(window as any).fixtureAccount.accountPage('united',operation,null,remembered),{operation,remembered});
  const counts=()=>page.evaluate(()=>({fills:(window as any).fills,submits:(window as any).submits}));
  for(const outside of [false,true])for(const value of ['REQ00001','REQ00000001']){
   await prepare(shell(value,outside));const expected={salt,identityDigest:identityDigest(salt,value)};
   assert.equal(await action('remembered-proof',{salt}),expected.identityDigest);
   assert.equal(await matchesAccount(expected,value),true);
   assert.deepEqual(await counts(),{fills:0,submits:0});
   assert.equal(await action('remembered-password',{...expected,password:'SYNTHETIC_PASSWORD'}),'submitted');
   assert.deepEqual(await counts(),{fills:1,submits:1});
  }
  const invalid=[...['****0001','synthetic@example.invalid','Lifeng Wei','short',' REQ00001','REQ00001 '].map(v=>shell(v)),
   shell().replace(wrapper,'wrong-wrapper'),shell().replace(section,'wrong-section'),shell().replace(display,'wrong-display'),
   shell().replace(identity(),identity()+identity()),shell()+`<div class="${outer}">Other</div>`,
   shell().replace(password,password+'<input type="text">'),shell().replace(password,password+'<textarea></textarea>'),
   shell().replace('<form id="login">','<form id="login" action="https://elsewhere.invalid/">'),
   shell().replace(password,password.replace('required','readonly required')),shell().replace(submit,submit+submit),
   shell().replace(submit,submit.replace('type="submit"','type="button"')),
   shell().replace('id="target"','id="target" hidden'),shell().replace('<p id="target">','<p id="target"><span hidden>'),
   shell().replace(identity(),'')+identity(),shell().replace('</section>','<form><button>Other form</button></form></section>'),
  ];
  for(const html of invalid){await prepare(html);assert.equal(await action('remembered-proof',{salt}),null,html);assert.equal(await action('remembered-password',{...proof,password:'SYNTHETIC_PASSWORD'}),'unknown');assert.deepEqual(await counts(),{fills:0,submits:0});}
  await prepare(shell('OTHER002'));assert.equal(await action('remembered-proof',{salt}),identityDigest(salt,'OTHER002'));
  assert.equal(await action('remembered-password',{...proof,password:'SYNTHETIC_PASSWORD'}),'unknown');assert.deepEqual(await counts(),{fills:0,submits:0});
  // The isolated async hash can yield to page changes. Recheck the exact elements
  // as well as text, including a replacement which displays the same identity.
  for(const operation of ['remembered-proof','remembered-password'])for(const mutation of ['target','form','password','reject']){
   await prepare(shell());
   const result=await page.evaluate(async({operation,mutation,proof})=>{
    const original=crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest=async(...args:any[])=>{
     const bytes=await original(args[0],args[1]);
     if(mutation==='reject')throw Error('Synthetic digest failure');
     if(mutation==='target')document.querySelector('#target')!.textContent='OTHER002';
     else {const e=document.querySelector(mutation==='form'?'form':'input[type="password"]')!;e.replaceWith(e.cloneNode(true));}
     return bytes;
    };
    try{return await (window as any).fixtureAccount.accountPage('united',operation,null,{...proof,password:'SYNTHETIC_PASSWORD'});}
    finally{crypto.subtle.digest=original;}
   },{operation,mutation,proof});
   assert.equal(result,operation==='remembered-proof'?null:'unknown');assert.deepEqual(await counts(),{fills:0,submits:0});
  }
  for(const mutation of ['target','form','submit']){
   await prepare(shell());await page.evaluate(mutation=>document.querySelector('input[type="password"]')!.addEventListener('input',()=>{
    if(mutation==='target')document.querySelector('#target')!.textContent='OTHER002';
    else {const e=document.querySelector(mutation==='form'?'form':'button')!;e.replaceWith(e.cloneNode(true));}
   }),mutation);
   assert.equal(await action('remembered-password',{...proof,password:'SYNTHETIC_PASSWORD'}),'unknown');assert.deepEqual(await counts(),{fills:1,submits:0});
  }
 }finally{await browser.close();}
});
