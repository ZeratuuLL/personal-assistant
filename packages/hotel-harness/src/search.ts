import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import type {Page, Response} from 'playwright-core';
import {HotelError, Sessions, dataRoot, homeURL, launchBrowser, withWorkingPage, waitForSession, validate} from './session.js';
import {displayDate, selectStay} from './ihg-form.js';

export interface HotelQuery {
  source: 'ihg'; profile: string; destination: string; checkIn: string; checkOut: string; adults: number;
}
export interface HotelOption {
  code: string; name: string; brand: string; currency: string; availability: string;
  baseAmount?: number; amountAfterTax?: number; distanceKm?: number; rating?: number;
  priceBasis: 'unverified';
}
export interface HotelResult {
  version: 1; query: HotelQuery; capturedAt: string; hotels: HotelOption[];
  coverage: string; cached: boolean;
}
export function validateQuery(q: HotelQuery): void {
  validate(q.source, q.profile);
  displayDate(q.checkIn); displayDate(q.checkOut);
  if (q.checkOut <= q.checkIn || q.checkIn < new Date().toISOString().slice(0,10) ||
      !q.destination.trim() || q.destination.length > 75 || /[\r\n]/.test(q.destination) ||
      !Number.isInteger(q.adults) || q.adults < 1 || q.adults > 4) throw new HotelError('INVALID_SEARCH');
}
const amount = (value: unknown): number | undefined => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (!/^\d+(?:\.\d+)?$/.test(String(value))) return undefined;
  const number = Number(value); return Number.isFinite(number) ? number : undefined;
};
export function parseHotels(offers: any, details: any, query: HotelQuery): HotelResult {
  if (offers?.startDate !== query.checkIn || offers?.endDate !== query.checkOut || !Array.isArray(offers?.hotels) ||
      !Array.isArray(details?.data?.getHotels?.hotelInfo)) throw new HotelError('SITE_CHANGED');
  const info = new Map<string, any>(details.data.getHotels.hotelInfo.map((h:any) => [h.hotelCode, h]));
  const seen = new Set<string>();
  const hotels: HotelOption[] = offers.hotels.map((hotel:any) => {
    const h = info.get(hotel.hotelMnemonic);
    if (!h || typeof h.profile?.name !== 'string' || typeof hotel.hotelMnemonic !== 'string' || seen.has(hotel.hotelMnemonic)) throw new HotelError('SITE_CHANGED');
    seen.add(hotel.hotelMnemonic);
    return {code: hotel.hotelMnemonic, name: h.profile.name, brand: h.brandInfo?.brandName ?? '',
      currency: /^[A-Z]{3}$/.test(hotel.propertyCurrency ?? '') ? hotel.propertyCurrency : 'unknown',
      availability: String(hotel.availabilityStatus ?? 'UNKNOWN'),
      baseAmount: amount(hotel.lowestCashOnlyCost?.baseAmount), amountAfterTax: amount(hotel.lowestCashOnlyCost?.amountAfterTax),
      distanceKm: amount(h.distanceFrom?.kilometers), rating: amount(h.profile?.averageReview), priceBasis:'unverified'};
  });
  return {version:1,query,capturedAt:new Date().toISOString(),hotels,cached:false,
    coverage:'Initial hotel availability returned by IHG; one room, no children, cash Best Available search. No room selected. Price period and final checkout totals are unverified.'};
}
export function cacheKey(query: HotelQuery): string {
  return createHash('sha256').update(JSON.stringify([1,query.source,query.profile,query.destination,query.checkIn,query.checkOut,query.adults])).digest('hex');
}
async function readJSON(response: Response): Promise<any> {
  if ([403,429].includes(response.status())) throw new HotelError('ACCESS_DENIED');
  if (response.status() !== 200 || !response.headers()['content-type']?.includes('json')) throw new HotelError('SITE_CHANGED');
  return response.json();
}
export async function searchPage(page: Page, query: HotelQuery): Promise<HotelResult> {
  const destination = page.locator('#dest-input');
  await destination.fill('');
  await destination.pressSequentially(query.destination, {delay:50});
  const exact = page.getByRole('option', {name:query.destination,exact:true});
  await page.getByRole('option').first().waitFor();
  if (await exact.count() !== 1) {
    // Never silently select an airport or similarly named city.
    throw new HotelError('DESTINATION_AMBIGUOUS');
  }
  await exact.click();
  await selectStay(page,query.checkIn,query.checkOut);
  const guestToggle = page.locator('[data-testid="roomAndGuestModal"]');
  await guestToggle.click();
  for (const [name,value] of [['rooms',1],['adults',query.adults],['children',0]] as const) {
    const control = page.getByRole('textbox',{name,exact:true});
    await control.fill(String(value)); await control.press('Tab');
    if (await control.inputValue() !== String(value)) throw new HotelError('SITE_CHANGED');
  }
  await guestToggle.click();
  if ((await page.locator('#rates-preferences').innerText()).trim() !== 'Best Available') throw new HotelError('SITE_CHANGED');
  const capture = (pathname: string) => page.waitForResponse(r => new URL(r.url()).pathname === pathname,{timeout:60000})
    .then(readJSON).then(value=>({value}),error=>({error}));
  const info = capture('/graphql/v1/hotels');
  const offers = capture('/availability/v3/hotels/offers');
  await page.locator('#submit-button').click();
  const [a,b] = await Promise.all([offers,info]);
  if ('error' in a) throw a.error;
  if ('error' in b) throw b.error;
  const parameters = new URL(page.url()).searchParams;
  if (parameters.get('qDest') !== query.destination || parameters.get('qAdlt') !== String(query.adults) ||
      parameters.get('qRms') !== '1' || parameters.get('qChld') !== '0' || parameters.get('qRtP') !== '6CBARC') throw new HotelError('SITE_CHANGED');
  return parseHotels(a.value,b.value,query);
}
export async function searchHotels(query: HotelQuery, options: {headed?: boolean; refresh?: boolean} = {}): Promise<HotelResult> {
  validateQuery(query);
  const file = path.join(dataRoot,'cache',cacheKey(query)+'.json');
  if (!options.refresh && fs.existsSync(file)) {
    const result = JSON.parse(fs.readFileSync(file,'utf8')) as HotelResult;
    const age = Date.now()-Date.parse(result.capturedAt);
    if (result.version === 1 && cacheKey(result.query) === cacheKey(query) && age >= 0 && age < 15*60000 && Array.isArray(result.hotels)) return {...result,cached:true};
  }
  const result = await new Sessions().locked(query.source,query.profile,async directory => {
    const context = await launchBrowser(path.join(directory,'browser'), !options.headed);
    context.setDefaultTimeout(15000);
    try {
      return await withWorkingPage(context,async page => {
        const response = await page.goto(homeURL,{waitUntil:'domcontentloaded',timeout:45000});
        if ([403,429].includes(response?.status() ?? 0)) throw new HotelError('ACCESS_DENIED');
        if (response?.status() !== 200) throw new HotelError('NETWORK_ERROR');
        await waitForSession(context,false,15000,500,page);
        return searchPage(page,query);
      });
    } finally {await context.close();}
  });
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temporary=file+'.'+randomUUID();
  try {fs.writeFileSync(temporary,JSON.stringify(result),{mode:0o600,flag:'wx'});fs.renameSync(temporary,file);}
  finally {if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  return result;
}
export function filterHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number}): HotelOption[] {
  return result.hotels.filter(h => (!filters.name || h.name.toLowerCase().includes(filters.name.toLowerCase())) &&
    (!filters.brand || h.brand.toLowerCase().includes(filters.brand.toLowerCase()))).slice(0,filters.limit ?? 10);
}
export function renderHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number}): string {
  const rows=filterHotels(result,filters);
  return [
    `IHG | ${result.query.destination} | ${result.query.checkIn} → ${result.query.checkOut} | 1 room, ${result.query.adults} adult(s), 0 children`,
    `${result.cached?'Cached':'Live'} ${result.capturedAt} | ${rows.length} shown of ${result.hotels.length} returned`,
    result.coverage,
    ...rows.map(h=>`${h.code} | ${h.brand} ${h.name} | ${h.availability} | base amount ${h.baseAmount ?? 'unknown'} ${h.currency}; after tax ${h.amountAfterTax ?? 'unknown'} ${h.currency} (period unverified) | ${h.distanceKm ?? '?'} km`),
  ].join('\n');
}
