import {assertProviderQuerySupported} from '../provider-query.js';
import type {Page, Response} from 'playwright-core';
import type {HotelQuery, HotelOption, HotelResult, RoomResult} from '../types.js';
import type {HotelAdapter} from './provider.js';
import {HotelError} from '../errors.js';
import {homeURL, sessionState} from '../ihg-session.js';
import {readIhgIdentity} from '../identity.js';
import {selectStay} from '../ihg-form.js';
import {parseHotels,resolveDestination,roomURL,searchParametersMatch} from '../ihg-native-data.js';
import {parseRooms} from '../rooms.js';
import {verifyPointsAvailability} from '../points.js';

export {parseHotels,resolveDestination,roomURL,searchParametersMatch} from '../ihg-native-data.js';
async function readJSON(response: Response): Promise<any> {
  if ([403,429].includes(response.status())) throw new HotelError('ACCESS_DENIED');
  if (response.status() !== 200 || !response.headers()['content-type']?.includes('json')) throw new HotelError('SITE_CHANGED');
  return response.json();
}
export async function searchPage(page: Page, query: HotelQuery): Promise<HotelResult> {
  assertProviderQuerySupported(query);
  const destination = page.locator('#dest-input');
  await destination.fill('');
  await destination.pressSequentially(query.destination, {delay:50});
  await page.getByRole('option').first().waitFor();
  const labels=await page.getByRole('option').allTextContents();
  const resolved=resolveDestination(query.destination,labels);
  await page.getByRole('option',{name:resolved,exact:true}).click();
  await selectStay(page,query.checkIn,query.checkOut);
  const guestToggle = page.locator('[data-testid="roomAndGuestModal"]');
  await guestToggle.click();
  for (const [name,value] of [['rooms',1],['adults',query.occupancy[0]!.adults],['children',0]] as const) {
    const control = page.getByRole('textbox',{name,exact:true});
    await control.fill(String(value)); await control.press('Tab');
    if (await control.inputValue() !== String(value)) throw new HotelError('SITE_CHANGED','guest-'+name);
  }
  await guestToggle.click();
  if ((await page.locator('#rates-preferences').innerText()).trim() !== 'Best Available') throw new HotelError('SITE_CHANGED','rate-preference');
  const capture = (pathname: string) => page.waitForResponse(r => new URL(r.url()).pathname === pathname,{timeout:60000})
    .then(readJSON).then(value=>({value}),error=>({error}));
  const info = capture('/graphql/v1/hotels');
  const offers = capture('/availability/v3/hotels/offers');
  await page.locator('#submit-button').click();
  const [a,b] = await Promise.all([offers,info]);
  if ('error' in a) throw a.error;
  if ('error' in b) throw b.error;
  await waitForSearchNavigation(page,resolved,query);
  const result=parseHotels(a.value,b.value,query);
  for(const hotel of result.hotels)hotel.roomLink=roomURL(query,hotel.code,resolved);
  return {...result,resolvedDestination:resolved};
}
export async function waitForSearchNavigation(page:Page,destination:string,query:HotelQuery,timeout=15000):Promise<void>{
  await page.waitForURL(url=>searchParametersMatch(url,destination,query),{timeout,waitUntil:'domcontentloaded'})
    .catch(()=>{throw new HotelError('SITE_CHANGED','search-parameters');});
}
async function loadRooms(page: Page, query: HotelQuery, hotel:HotelOption, destination:string): Promise<RoomResult> {
  const code=hotel.code;
  const target=roomURL(query,code,destination);
  if(hotel.roomLink!==target)throw new HotelError('SITE_CHANGED','room-link');
  const pending=page.waitForResponse(async response=>{
    if(new URL(response.url()).pathname!=='/availability/v3/hotels/offers')return false;
    if(response.status()!==200)return true;
    try {const value=await response.json();return value.hotels?.some((h:any)=>h.hotelMnemonic===code && Array.isArray(h.productDefinitions)) ?? false;} catch{return true;}
  },{timeout:60000}).then(readJSON).then(value=>({value}),error=>({error}));
  const response=await page.goto(target,{waitUntil:'domcontentloaded',timeout:45000});
  if([403,429].includes(response?.status() ?? 0))throw new HotelError('ACCESS_DENIED');
  const result=await pending;
  if('error' in result)throw result.error;
  const rooms=parseRooms(result.value,code,query);
  return {rooms,...(query.payments.includes('points')?await verifyPointsAvailability(page,rooms):{pointsChecked:false}),coverage:'Cash offers with unverified cancellation terms are excluded.'};
}

export const ihgAdapter: HotelAdapter = {
  id: 'ihg', homeURL, loginURL: homeURL,
  sessionState, readIdentity: readIhgIdentity, search: searchPage, loadRooms,
};
