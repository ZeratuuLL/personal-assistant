import type {Page} from 'playwright-core';
import {HotelError} from './errors.js';
import type {SessionState} from './types.js';

export const hiltonOrigin='https://www.hilton.com';
export const hiltonLoginURL=hiltonOrigin+'/en/hilton-honors/login/';
export const hiltonHomeURL=hiltonOrigin+'/en/hilton-honors/';
export function onHilton(page:Page):boolean {try{return new URL(page.url()).origin===hiltonOrigin;}catch{return false;}}
export async function checkHiltonAccess(page:Page):Promise<void>{
 if(!onHilton(page))throw new HotelError('SITE_CHANGED');
 const visible=page.getByText(/^Access Denied$|^SOMETHING WENT WRONG$/i).filter({visible:true});
 if(await visible.count())throw new HotelError('ACCESS_DENIED');
}
// The site's own AuthClient is read-only here. getGuestInfo returns its existing
// protected guest lookup; never call fetchGuestInfo/refreshGuestInfo repeatedly
// because the site's retry limit can invalidate a healthy session.
export async function readHiltonIdentity(page:Page):Promise<string|null>{
 await checkHiltonAccess(page);
 const identity:unknown=await page.evaluate(`Promise.race([
  (async()=>{const client=window.authClient;
   if(typeof client?.getIsLoggedIn!=='function'||typeof client?.getGuestInfo!=='function'||!client.getIsLoggedIn())return null;
   const result=await client.getGuestInfo();
   const number=result?.guest?.hhonors?.hhonorsNumber;
   if(!client.getIsLoggedIn()||!(typeof number==='string'||typeof number==='number'))return null;
   const value=String(number);return /^[0-9]{4,32}$/.test(value)?value:null;
  })().catch(()=>null),new Promise(resolve=>setTimeout(()=>resolve(null),3000))])`).catch(()=>null);
 await checkHiltonAccess(page);
 return typeof identity==='string'?identity:null;
}
export async function hiltonSessionState(page:Page):Promise<SessionState>{
 if(!onHilton(page))return 'unknown';
 await checkHiltonAccess(page);
 if(await readHiltonIdentity(page))return 'authenticated';
 const loggedIn=await page.evaluate(`typeof window.authClient?.getIsLoggedIn==='function'?window.authClient.getIsLoggedIn():null`).catch(()=>null);
 if(loggedIn===true)return 'unknown';
 if(await page.locator('input[type=password]').filter({visible:true}).count()||await page.getByRole('button',{name:/^sign in$/i}).or(page.getByRole('link',{name:/^sign in$/i})).filter({visible:true}).count())return 'signed-out';
 return 'unknown';
}
