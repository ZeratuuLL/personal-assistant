import { chromium } from 'playwright-core';
const browser = await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true,ignoreDefaultArgs:['--password-store=basic','--use-mock-keychain']});
try {
 const page=await browser.newPage();
 await page.goto('https://www.alaskaair.com/search/',{waitUntil:'domcontentloaded',timeout:45000});
 await page.getByRole('radio',{name:'One way',exact:true}).check();
 await page.getByRole('combobox',{name:'From',exact:true}).fill('SEA');
 await page.getByRole('option').first().waitFor(); console.log('Origin choices:', await page.getByRole('option').allTextContents());
 await page.getByRole('option').filter({hasText:/\(SEA-/}).first().click();
 console.log('Origin selected'); await page.getByRole('combobox',{name:'To',exact:true}).fill('LAX');
 await page.getByRole('option').filter({hasText:/\(LAX-/}).first().click();
 await page.getByPlaceholder('MM/DD/YYYY').fill('10/15/2026',{force:true});
 await page.getByPlaceholder('MM/DD/YYYY').press('Tab');
 console.log('Dates filled');
 const capture=page.waitForResponse(r=>new URL(r.url()).pathname==='/search/results/__data.json',{timeout:45000});
 await page.getByRole('button',{name:'Search flights',exact:true}).click();
 const response=await capture; const body=await response.text(); const fs=await import('node:fs'); fs.writeFileSync('.data/flight-captures/search-stream.txt',body,{mode:0o600}); console.log('Stream captured',response.status(),body.length,'bytes'); await page.getByRole('button',{name:/Passengers/}).first().click(); console.log('Passenger controls',await page.getByRole('dialog').ariaSnapshot().catch(()=> 'No dialog'));
 console.log((await page.locator('main').last().innerText()).slice(0,2500));
} catch(e) {console.log('Probe failed:',e.name, String(e.message).split('\n')[0]);} finally {await browser.close();}
