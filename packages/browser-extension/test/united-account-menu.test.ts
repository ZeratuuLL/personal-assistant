import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import fs from 'node:fs';
import {transform} from 'esbuild';

test('United diagnostic menu clicks only one scoped collapsed greeting, without returning its text',
 {skip:process.env.FLIGHT_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.FLIGHT_TEST_CHROME??chromium.executablePath(),headless:true});
 try{
  const page=await browser.newPage();
  const source=fs.readFileSync(new URL('../src/account-page.ts',import.meta.url),'utf8').replaceAll('export function','function').replaceAll('export async function','async function');
  const {code}=await transform(source,{loader:'ts',minify:true,target:'chrome120'});
  const inspect=()=>page.evaluate(fn=>(0,eval)(fn+';unitedAccountMenu')(),code);
  let content='<header><button aria-expanded="false">Hi PRIVATE_SENTINEL</button></header>';
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:content}));
  const load=()=>page.goto('https://www.united.com/en/us/');
  await load();await page.evaluate(()=>{document.body.dataset.clicks='0';document.querySelector('button')!.onclick=e=>{document.body.dataset.clicks=String(Number(document.body.dataset.clicks)+1);(e.currentTarget as Element).setAttribute('aria-expanded','true');};});
  assert.equal(await inspect(),'menu-opened');assert.equal(await inspect(),'already-open');assert.equal(await page.locator('body').getAttribute('data-clicks'),'1');
  for(const [html,result]of [
   ['<header><button>Sign in</button></header>','no-greeting'],
   ['<button>Welcome PRIVATE_SENTINEL</button>','no-greeting'],
   ['<header><button>Hi PRIVATE_SENTINEL</button><button>Hi OTHER</button></header>','ambiguous'],
   ['<nav><button disabled>Hi PRIVATE_SENTINEL</button></nav>','scope-refused'],
   ['<nav><button>Hi PRIVATE_SENTINEL</button></nav><input id="MPIDEmailField">','form-present'],
   ['<header><button>Hi PRIVATE_SENTINEL</button></header><button>Sign out</button>','already-open'],
  ]as const){content=html;await load();assert.equal(await inspect(),result);}
  await page.goto('https://example.com/en/us/');assert.equal(await inspect(),'scope-refused');
 }finally{await browser.close();}
});
