import type {HotelAdapter} from './provider.js';
import {homeURL,loginURL,sessionState,readIdentity,checkMarriottAccess} from '../marriott-session.js';
import {HotelError} from '../errors.js';
// This is the ordinary search entry linked by Marriott's public sitemap.
// Its successful search/rate contract remains unobserved: never invent results
// when access is denied, or promote marketing prices into dated hotel quotes.
export const marriottAdapter:HotelAdapter={id:'marriott',homeURL,loginURL,sessionState,readIdentity,
 async search(page){
  const response=await page.goto('https://www.marriott.com/search/default.mi',{waitUntil:'domcontentloaded',timeout:30000});
  if([403,429].includes(response?.status()??0))throw new HotelError('ACCESS_DENIED','marriott-search-entry');
  if(response?.status()!==200)throw new HotelError('NETWORK_ERROR','marriott-search-entry');
  await checkMarriottAccess(page);
  throw new HotelError('PRICING_UNAVAILABLE','marriott-search-contract-unverified');
 },
 async loadRooms(){throw new HotelError('PRICING_UNAVAILABLE','marriott-room-contract-unverified');},
};
