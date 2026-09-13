import type {Page} from 'playwright-core';
import {HotelError} from './errors.js';
import {sessionState} from './ihg-session.js';

export const ihgOrigin='https://www.ihg.com';
export const ihgIdentityOrigin='https://identity.ihg.com';
// Observed IHG account SDK: success + UID is also returned for implicit sign-in.
// Require the site's fully signed-in controls as well. Never log the raw response.
export async function readIhgIdentity(page:Page):Promise<string|null>{
  if(new URL(page.url()).origin!==ihgOrigin)throw new HotelError('SITE_CHANGED');
  if(await sessionState(page)!=='authenticated')return null;
  const value:unknown=await page.evaluate(`new Promise(resolve=>{
    if(typeof window.gigya?.accounts?.getAccountInfo!=='function'){resolve(null);return;}
    const timer=setTimeout(()=>resolve(null),10000);
    window.gigya.accounts.getAccountInfo({callback:r=>{
      clearTimeout(timer);
      resolve(r.errorCode===0 && typeof r.UID==='string' && r.UID.length>0 && r.UID.length<=256 ? r.UID : null);
    }});
  })`).catch(()=>{throw new HotelError('NETWORK_ERROR');});
  if(new URL(page.url()).origin!==ihgOrigin||await sessionState(page)!=='authenticated')return null;
  return typeof value==='string'&&value.length>0&&value.length<=256?value:null;
}
