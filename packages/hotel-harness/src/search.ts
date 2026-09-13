import {verifyPointsAvailability,type PointsStatus} from './points.js';
import {resolveBackground} from './browser.js';
import {hotelBinding,hotelBrowser,verifyHotelAccount,bindingProvenance} from './account.js';
import {withHotelRecovery} from './recovery.js';
import {parseRooms, type RoomOption} from './rooms.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import type {Page, Response} from 'playwright-core';
import {HotelError, Sessions, dataRoot, homeURL, launchBrowser, closeBrowser, requireCleanSession, withWorkingPage, waitForSession, validate} from './session.js';
import {displayDate, selectStay} from './ihg-form.js';

export interface HotelQuery {
  source: 'ihg'; profile: string; destination: string; checkIn: string; checkOut: string; adults: number;
}
export interface HotelOption {
  code: string; name: string; address: string; brand: string; currency: string; availability: string;
  baseAmount?: number; amountAfterTax?: number; distanceKm?: number; rating?: number;
  priceBasis: 'unverified'; rooms?: RoomOption[]; roomsCapturedAt?: string; roomsCached?: boolean; roomsError?: string; roomLink?: string; pointsChecked?:boolean; pointsError?:string;
}
export interface HotelResult {
  version: 3; query: HotelQuery; resolvedDestination?: string; capturedAt: string; hotels: HotelOption[];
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
    return {code: hotel.hotelMnemonic, name: h.profile.name, address: [h.address?.street1,h.address?.street2,h.address?.street3,h.address?.city,h.address?.state?.name,h.address?.zip,h.address?.country?.name].filter((v:unknown)=>typeof v==='string'&&v.trim()).join(', '), brand: h.brandInfo?.brandName ?? '',
      currency: /^[A-Z]{3}$/.test(hotel.propertyCurrency ?? '') ? hotel.propertyCurrency : 'unknown',
      availability: String(hotel.availabilityStatus ?? 'UNKNOWN'),
      baseAmount: amount(hotel.lowestCashOnlyCost?.baseAmount), amountAfterTax: amount(hotel.lowestCashOnlyCost?.amountAfterTax),
      distanceKm: amount(h.distanceFrom?.kilometers), rating: amount(h.profile?.averageReview), priceBasis:'unverified'};
  });
  return {version:3,query,capturedAt:new Date().toISOString(),hotels,cached:false,
    coverage:'Initial hotel availability returned by IHG; one room, no children, cash Best Available search. No room selected. Price period and final checkout totals are unverified.'};
}
export function cacheKey(query: HotelQuery,provenance=""): string {
  return createHash('sha256').update(JSON.stringify([5,provenance,query.source,query.profile,query.destination,query.checkIn,query.checkOut,query.adults])).digest('hex');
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
  await page.getByRole('option').first().waitFor();
  const labels=await page.getByRole('option').allTextContents();
  const resolved=resolveDestination(query.destination,labels);
  await page.getByRole('option',{name:resolved,exact:true}).click();
  await selectStay(page,query.checkIn,query.checkOut);
  const guestToggle = page.locator('[data-testid="roomAndGuestModal"]');
  await guestToggle.click();
  for (const [name,value] of [['rooms',1],['adults',query.adults],['children',0]] as const) {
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
  return {...parseHotels(a.value,b.value,query),resolvedDestination:resolved};
}
export function searchParametersMatch(url:URL,destination:string,query:HotelQuery):boolean{
  const p=url.searchParams;
  const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
  return url.origin==='https://www.ihg.com' && url.pathname==='/hotels/us/en/find-hotels/hotel-search' &&
    p.get('qDest')===destination && p.get('qAdlt')===String(query.adults) && p.get('qRms')==='1' &&
    p.get('qChld')==='0' && p.get('qRtP')==='6CBARC' && p.get('qCiD')===String(Number(query.checkIn.slice(8))) &&
    p.get('qCoD')===String(Number(query.checkOut.slice(8))) && p.get('qCiMy')===month(query.checkIn) && p.get('qCoMy')===month(query.checkOut);
}
export async function waitForSearchNavigation(page:Page,destination:string,query:HotelQuery,timeout=15000):Promise<void>{
  await page.waitForURL(url=>searchParametersMatch(url,destination,query),{timeout,waitUntil:'domcontentloaded'})
    .catch(()=>{throw new HotelError('SITE_CHANGED','search-parameters');});
}
async function searchSummary(query: HotelQuery, options: {headed?: boolean; background?: boolean; refresh?: boolean;provenance:string}): Promise<HotelResult> {
  validateQuery(query);
  const file = path.join(new Sessions().ensure(query.source,query.profile),'.hotel-cache','cache',cacheKey(query,options.provenance)+'.json');
  if (!options.refresh && fs.existsSync(file)) {
    const result = JSON.parse(fs.readFileSync(file,'utf8')) as HotelResult;
    const age = Date.now()-Date.parse(result.capturedAt);
    if (result.version === 3 && cacheKey(result.query,options.provenance) === cacheKey(query,options.provenance) && age >= 0 && age < 15*60000 && Array.isArray(result.hotels)) return {...result,cached:true};
  }
  const result = await new Sessions().locked(query.source,query.profile,async directory => {
    const browser=hotelBrowser(directory,query.profile,options.provenance);
    if(options.background)requireCleanSession(browser);
    const context = await launchBrowser(browser, !options.headed,!!options.background);
    context.setDefaultTimeout(15000);
    try {
      return await withWorkingPage(context,async page => {
        const response = await page.goto(homeURL,{waitUntil:'domcontentloaded',timeout:45000});
        if ([403,429].includes(response?.status() ?? 0)) throw new HotelError('ACCESS_DENIED');
        if (response?.status() !== 200) throw new HotelError('NETWORK_ERROR');
        await waitForSession(context,false,15000,500,page);
        await verifyHotelAccount(page,directory,query.profile,options.provenance);
        const result=await searchPage(page,query);
        await verifyHotelAccount(page,directory,query.profile,options.provenance);
        return result;
      });
    } finally {await closeBrowser(context);}
  });
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temporary=file+'.'+randomUUID();
  try {fs.writeFileSync(temporary,JSON.stringify(result),{mode:0o600,flag:'wx'});fs.renameSync(temporary,file);}
  finally {if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  return result;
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
  if(!/^[A-Z0-9]{5}$/.test(code))throw new HotelError('SITE_CHANGED');
  const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate');
  const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
  for(const [key,value] of Object.entries({qDest:destination,qCiD:String(Number(query.checkIn.slice(8))),qCoD:String(Number(query.checkOut.slice(8))),qCiMy:month(query.checkIn),qCoMy:month(query.checkOut),qAdlt:String(query.adults),qChld:'0',qRms:'1',qAAR:'6CBARC',qSlH:code,srb_u:'1'}))url.searchParams.set(key,value);
  return url.href;
}
async function loadRooms(page: Page, query: HotelQuery, code:string, destination:string): Promise<{rooms:RoomOption[]}&PointsStatus> {
  const pending=page.waitForResponse(async response=>{
    if(new URL(response.url()).pathname!=='/availability/v3/hotels/offers')return false;
    if(response.status()!==200)return true;
    try {const value=await response.json();return value.hotels?.some((h:any)=>h.hotelMnemonic===code && Array.isArray(h.productDefinitions)) ?? false;} catch{return true;}
  },{timeout:60000}).then(readJSON).then(value=>({value}),error=>({error}));
  const response=await page.goto(roomURL(query,code,destination),{waitUntil:'domcontentloaded',timeout:45000});
  if([403,429].includes(response?.status() ?? 0))throw new HotelError('ACCESS_DENIED');
  const result=await pending;
  if('error' in result)throw result.error;
  const rooms=parseRooms(result.value,code,query);
  return {rooms,...await verifyPointsAvailability(page,rooms)};
}
async function searchHotelsOnce(query:HotelQuery,options:{headed?:boolean;background?:boolean;refresh?:boolean;name?:string;brand?:string;limit?:number}={}):Promise<HotelResult>{
  validateQuery(query);
  const directory=new Sessions().ensure(query.source,query.profile);
  const provenance=bindingProvenance(hotelBinding(directory,query.profile));
  const scope={...options,provenance};
  const result=await searchSummary(query,scope);
  const selected=filterHotels(result,{...options,limit:options.limit??3});
  const pending:HotelOption[]=[];
  const roomFile=(code:string)=>path.join(directory,'.hotel-cache','room-cache',cacheKey(query,provenance)+'-'+code+'.json');
  for(const hotel of selected){
    hotel.roomLink=roomURL(query,hotel.code,result.resolvedDestination);
    const file=roomFile(hotel.code);
    if(!options.refresh && fs.existsSync(file)){
      const saved=JSON.parse(fs.readFileSync(file,'utf8'));
      const age=Date.now()-Date.parse(saved.capturedAt);
      if(saved.version===4 && typeof saved.pointsChecked==='boolean' && saved.code===hotel.code && saved.key===cacheKey(query,provenance) && age>=0 && age<15*60000 && Array.isArray(saved.rooms)){
        hotel.rooms=saved.rooms;hotel.pointsChecked=saved.pointsChecked;hotel.pointsError=saved.pointsError;hotel.roomsCapturedAt=saved.capturedAt;hotel.roomsCached=true;continue;
      }
    }
    if(hotel.availability==='OPEN')pending.push(hotel);
  }
  if(pending.length)await new Sessions().locked(query.source,query.profile,async directory=>{
    const browser=hotelBrowser(directory,query.profile,provenance);
    if(options.background)requireCleanSession(browser,!result.cached);
    const context=await launchBrowser(browser,!options.headed,!!options.background);context.setDefaultTimeout(15000);
    try{await withWorkingPage(context,async page=>{
      const response=await page.goto(homeURL,{waitUntil:'domcontentloaded',timeout:45000});
      if([403,429].includes(response?.status()??0))throw new HotelError('ACCESS_DENIED');
      await waitForSession(context,false,15000,500,page);
      await verifyHotelAccount(page,directory,query.profile,provenance);
      for(const hotel of pending){
        try{
          await verifyHotelAccount(page,directory,query.profile,provenance);
          Object.assign(hotel,await loadRooms(page,query,hotel.code,result.resolvedDestination??query.destination));
          await verifyHotelAccount(page,directory,query.profile,provenance);
          hotel.roomsCapturedAt=new Date().toISOString();hotel.roomsCached=false;
          const file=roomFile(hotel.code);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
          const temporary=file+'.'+randomUUID();
          try{fs.writeFileSync(temporary,JSON.stringify({version:4,key:cacheKey(query,provenance),code:hotel.code,capturedAt:hotel.roomsCapturedAt,rooms:hotel.rooms,pointsChecked:hotel.pointsChecked,pointsError:hotel.pointsError}),{mode:0o600,flag:'wx'});fs.renameSync(temporary,file);}
          finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
        }catch(error){if(error instanceof HotelError && ['ACCESS_DENIED','SIGNED_OUT','SESSION_UNKNOWN','IDENTITY_MISMATCH','PROFILE_MISMATCH'].includes(error.code))throw error;hotel.roomsError=error instanceof HotelError?error.code:'ROOMS_UNVERIFIED';}
      }
    });}finally{await closeBrowser(context);}
  });
  if(bindingProvenance(hotelBinding(directory,query.profile))!==provenance)throw new HotelError('PROFILE_MISMATCH');
  result.coverage=`Initial IHG hotel results; room-only cash/points offers checked for ${selected.filter(h=>h.rooms).length} of ${selected.length} displayed hotels. Points availability verified for ${selected.filter(h=>h.pointsChecked).length} displayed hotels. One room, no children. Lowest refundable and non-refundable room-only cash offers, plus reward nights; prices can change before booking.`;
  return result;
}

function hotelName(hotel:HotelOption):string{
  return hotel.name.toLowerCase().startsWith(hotel.brand.toLowerCase())?hotel.name:`${hotel.brand} ${hotel.name}`;
}
export function filterHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number}): HotelOption[] {
  return result.hotels.filter(h => (!filters.name || hotelName(h).toLowerCase().includes(filters.name.toLowerCase())) &&
    (!filters.brand || h.brand.toLowerCase().includes(filters.brand.toLowerCase())))
    .sort((a,b)=>(a.distanceKm??Infinity)-(b.distanceKm??Infinity)||hotelName(a).localeCompare(hotelName(b))).slice(0,filters.limit ?? 10);
}
export function renderHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number;roomLimit?:number}): string {
  const rows=filterHotels(result,{...filters,limit:filters.limit??3});
  const lines=[
    `IHG | ${result.resolvedDestination??result.query.destination} | ${result.query.checkIn} → ${result.query.checkOut} | 1 room, ${result.query.adults} adult(s), 0 children`,
    `${result.cached?'Cached':'Live'} hotel list ${result.capturedAt} | ${rows.length} shown of ${result.hotels.length} returned`,result.coverage];
  for(const hotel of rows){
    const name=hotelName(hotel);
    lines.push(`\n${name} (${hotel.code})`,hotel.address||'Address unavailable');
    if(hotel.distanceKm!==undefined)lines.push(`Distance from searched destination: ${hotel.distanceKm.toFixed(1)} km (IHG).`);
    if(hotel.rooms){
      lines.push(`${hotel.roomsCached?'Cached':'Live'} room quotes ${hotel.roomsCapturedAt}`);
      for(const room of hotel.rooms.slice(0,filters.roomLimit??3)){
        lines.push(`  ${room.name}`);
        for(const [label,quote] of [['Refundable',room.cashRefundable],['Non-refundable',room.cashNonRefundable]] as const){
          if(quote){lines.push(`    ${label}: ${room.currency} ${quote.averageNightlyWithFees.toFixed(2)}/night including fees before taxes; ${quote.stayTotalWithTaxes.toFixed(2)} total with taxes/fees.${quote.memberRate?' Member rate.':''}${quote.refundable&&quote.cancellationDeadline?` Cancel by ${quote.cancellationDeadline} hotel local time.`:''}`);
            for(const charge of quote.charges.filter(c=>c.kind==='FEE'||c.rules.some(r=>/on fee/i.test(r.description??''))))lines.push(`      ${charge.name}: ${room.currency} ${charge.stayAmount.toFixed(2)} per stay, already included in total.${charge.rules.map(r=>r.description?` ${r.description}.`:'').join('')}`);
          }
          else lines.push(`    ${label}: no room-only cash offer returned.`);
        }
        if(room.points){lines.push(`    Points: ${room.points.totalPoints.toLocaleString('en-US')} per stay (${room.points.averageNightlyPoints.toLocaleString('en-US')}/night average). ${room.points.refundable===true?'Refundable subject to deadline.':room.points.refundable===false?'Non-refundable.':'Cancellation unverified.'} Additional cash charges unverified.`);
          for(const fee of room.points.feeInformation)lines.push(`      Hotel fee information (reward applicability unverified): ${fee.description??fee.name}.`);
        }
        else lines.push(hotel.pointsChecked?'    Points: no reward-night offer returned for this room.':`    Points: availability unverified (${hotel.pointsError??'POINTS_DATA_UNVERIFIED'}).`);
      }
      if(!hotel.rooms.length)lines.push('No eligible room-only cash or reward-night offers returned.');
    }else lines.push(hotel.roomsError?`Room quotes unavailable: ${hotel.roomsError}`:`Availability: ${hotel.availability}; room quotes not checked.`);
    if(hotel.roomLink)lines.push(hotel.roomLink);
  }
  return lines.join('\n');
}

export async function searchHotels(query:HotelQuery,options:Parameters<typeof searchHotelsOnce>[1]={}):Promise<HotelResult>{
 validateQuery(query);
 return withHotelRecovery(query.profile,()=>searchHotelsOnce(query,{...options,background:resolveBackground(options.headed,options.background)}));
}
