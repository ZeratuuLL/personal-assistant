import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {transform} from 'esbuild';import {chromium} from 'playwright-core';
import {unitedFixturePage} from './united-search-fixture.js';
const enabled=process.env.FLIGHT_BROWSER_TEST==='1';

test('United summary bounds accept51/250 and refuse251 before expanding',{skip:!enabled,timeout:45000},async()=>{
 const code=(await transform(fs.readFileSync(new URL('../src/united-search-page.ts',import.meta.url),'utf8').replace('export function unitedSearchPage','function unitedSearchPage'),{loader:'ts',minify:true,target:'chrome120'})).code;
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();let count=51;await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:unitedFixturePage('show-all',false,false,false,false,false,count)}));
  const query={origin:'SEA',destination:'SFO',depart:'2026-11-09',returnDate:'2026-11-11',outboundFlight:null,outboundFare:null};
  const call=(action:string)=>page.evaluate(({code,action,input})=>new Function(code+';return unitedSearchPage')()(action,input),{code,action,input:{query,phase:'outbound'}});
  for(count of [51,250,251]){await page.goto('https://www.united.com/en/us/fsr/choose-flights?f=SEA&t=SFO&d=2026-11-09&r=2026-11-11&sc=7,7&st=bestmatches&cbm=-1&cbm2=-1&ft=0&cp=0&ct=0&px=1,0,0,0,0,0,0,0&taxng=1&clm=7&tqp=R');const result=await call('show-all-results');if(count===251)assert.equal(result.reason,'results-limit');else{assert.equal(result.state,'acted');assert.equal((await call('state')).rows.length,count);}}
 }finally{await browser.close();}
});
