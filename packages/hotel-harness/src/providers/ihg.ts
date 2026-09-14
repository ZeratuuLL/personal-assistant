import {assertProviderQuerySupported} from '../request.js';
import type {Page, Response} from 'playwright-core';
import type {HotelQuery, HotelOption, HotelResult, RoomResult} from '../types.js';
import type {HotelAdapter} from './provider.js';
import {HotelError} from '../errors.js';
import {homeURL, sessionState} from '../ihg-session.js';
import {readIhgIdentity} from '../identity.js';
import {selectStay} from '../ihg-form.js';
import {parseRooms} from '../rooms.js';
import {verifyPointsAvailability} from '../points.js';

const amount = (value: unknown): number | undefined => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (!/^\d+(?:\.\d+)?$/.test(String(value))) return undefined;
  const number = Number(value); return Number.isFinite(number) ? number : undefined;
};
export function parseHotels(offers: any, details: any, query: HotelQuery): HotelResult {
  assertProviderQuerySupported(query);
  if (offers?.startDate !== query.checkIn || offers?.endDate !== query.checkOut || !Array.isArray(offers?.hotels) ||
      !Array.isArray(details?.data?.getHotels?.hotelInfo)) throw new HotelError('SITE_CHANGED');
  const info = new Map<string, any>(details.data.getHotels.hotelInfo.map((h:any) => [h.hotelCode, h]));
  const seen = new Set<string>();
  const hotels: HotelOption[] = offers.hotels.map((hotel:any) => {
    const h = info.get(hotel.hotelMnemonic);
    if (!h || typeof h.profile?.name !== 'string' || typeof hotel.hotelMnemonic !== 'string' || seen.has(hotel.hotelMnemonic)) throw new HotelError('SITE_CHANGED');
    seen.add(hotel.hotelMnemonic);
    return {code: hotel.hotelMnemonic, name: h.profile.name, address: [h.address?.street1,h.address?.street2,h.address?.street3,h.address?.city,h.address?.state?.name,h.address?.zip,h.address?.country?.name].filter((v:unknown)=>typeof v==='string'&&v.trim()).join(', '), brand: h.brandInfo?.brandName ?? '',
      currency: /^[A-Z]{3}$/.test(hotel.propertyCurrency ?? '') ? hotel.propertyCurrency : 'unknown',
      availability: String(hotel.availabilityStatus ?? 'UNKNOWN'),
      baseAmount: amount(hotel.lowestCashOnlyCost?.baseAmount), amountAfterTax: amount(hotel.lowestCashOnlyCost?.amountAfterTax),
      roomLink:roomURL(query,hotel.hotelMnemonic),distanceKm: amount(h.distanceFrom?.kilometers), rating: amount(h.profile?.averageReview), priceBasis:'unverified'};
  });
  return {version:5,query,capturedAt:new Date().toISOString(),hotels,cached:false,
    coverage:'Initial IHG hotel-list amounts have unverified price periods and final totals. Attached room quotes carry their own stay scope, payment, cancellation and fee coverage.'};
}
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
export function searchParametersMatch(url:URL,destination:string,query:HotelQuery):boolean{
  if(query.occupancy.length!==1||query.occupancy[0]!.childAges.length)return false;
  const p=url.searchParams;
  const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
  const day=(value:string|null):number|undefined=>{
    if(value===null||value.trim()!==value||!/^(?:0?[1-9]|[12]\d|3[01])$/.test(value))return undefined;
    return Number(value);
  };
  return url.origin==='https://www.ihg.com' && url.pathname==='/hotels/us/en/find-hotels/hotel-search' &&
    p.get('qDest')===destination && p.get('qAdlt')===String(query.occupancy[0]!.adults) && p.get('qRms')==='1' &&
    p.get('qChld')==='0' && p.get('qRtP')==='6CBARC' && day(p.get('qCiD'))===Number(query.checkIn.slice(8)) &&
    day(p.get('qCoD'))===Number(query.checkOut.slice(8)) && p.get('qCiMy')===month(query.checkIn) && p.get('qCoMy')===month(query.checkOut);
}
export async function waitForSearchNavigation(page:Page,destination:string,query:HotelQuery,timeout=15000):Promise<void>{
  await page.waitForURL(url=>searchParametersMatch(url,destination,query),{timeout,waitUntil:'domcontentloaded'})
    .catch(()=>{throw new HotelError('SITE_CHANGED','search-parameters');});
}
export function resolveDestination(input: string, labels: string[]): string {
  labels=labels.map(label=>label.replace(/\s+/g,' ').trim());
  const normalized=input.replace(/\s+/g,' ').trim().toLowerCase();
  const exact=labels.filter(label=>label.trim().toLowerCase()===normalized);
  if(exact.length===1)return exact[0]!;
  const cities=labels.filter(label=>label.trim().toLowerCase().startsWith(normalized+',') && !/airport/i.test(label));
  if(cities.length===1)return cities[0]!;
  const error=new HotelError('DESTINATION_AMBIGUOUS');
  const suggestions=labels.slice(0,10).map(label=>label.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,160));
  if(suggestions.length)error.message+=` Suggestions: ${suggestions.join(' | ')}`;
  throw error;
}

export function roomURL(query: HotelQuery, code: string, destination=query.destination): string {
  assertProviderQuerySupported(query);
  if(!/^[A-Z0-9]{5}$/.test(code))throw new HotelError('SITE_CHANGED');
  const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate');
  const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
  for(const [key,value] of Object.entries({qDest:destination,qCiD:String(Number(query.checkIn.slice(8))),qCoD:String(Number(query.checkOut.slice(8))),qCiMy:month(query.checkIn),qCoMy:month(query.checkOut),qAdlt:String(query.occupancy[0]!.adults),qChld:'0',qRms:'1',qAAR:'6CBARC',qSlH:code,srb_u:'1'}))url.searchParams.set(key,value);
  return url.href;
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
