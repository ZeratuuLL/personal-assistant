import type {Page, Response} from 'playwright-core';
import {HotelError} from './errors.js';
import type {HotelOption, HotelQuery, HotelResult, RoomResult} from './types.js';

// This is an observed public entry surface, not a restriction on destination.
// Always select the requested destination before submitting the dated search.
export const hiltonSearchEntryURL='https://www.hilton.com/en/locations/usa/florida/miami/';
export interface HiltonDestinationOption {name:string; detail:string}
export interface HiltonCatalog {destination:string; placeId:string; hotels:HotelOption[]}
const normalized=(value:string)=>value.replace(/\s+/g,' ').trim().toLowerCase();
const label=(option:HiltonDestinationOption)=>[option.name,option.detail].filter(Boolean).join(', ');
const changed=(step:string,message?:string):HotelError=>{
 const error=new HotelError('SITE_CHANGED',step);
 if(message)error.message=message;
 return error;
};

const unavailable=(step:string,message:string):HotelError=>{
 const error=new HotelError('PRICING_UNAVAILABLE',step);error.message=message;return error;
};

export function resolveHiltonDestination(input:string,options:HiltonDestinationOption[]):{index:number; label:string}{
 const exact=options.flatMap((option,index)=>normalized(label(option))===normalized(input)?[index]:[]);
 const primary=options.flatMap((option,index)=>normalized(option.name)===normalized(input)?[index]:[]);
 const candidates=exact.length?exact:primary;
 if(candidates.length===1)return {index:candidates[0]!,label:label(options[candidates[0]!]!)};
 const error=new HotelError('DESTINATION_AMBIGUOUS','hilton-destination');
 const suggestions=options.slice(0,10).map(option=>label(option).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,160));
 if(suggestions.length)error.message+=` Suggestions: ${suggestions.join(' | ')}`;
 throw error;
}

export async function selectHiltonDestination(page:Page,input:string):Promise<string>{
 const control=page.locator('input[name="query"]');
 await control.fill(input);
 // Hilton may announce results before mounting the listbox. This ordinary key
 // opens that observed list; no generated IDs or default select options are used.
 await control.press('ArrowDown');
 const options=page.getByRole('listbox').getByRole('option');
 await options.first().waitFor({state:'visible',timeout:15000});
 const values=await options.evaluateAll(elements=>elements.map(element=>{
  const primary=element.querySelector('[data-testid="autocomplete-text"]');
  return {name:primary?.textContent?.trim()??'',detail:primary?.nextElementSibling?.textContent?.trim()??''};
 }));
 if(!values.length||values.some(value=>!value.name))throw changed('hilton-destination-options');
 const resolved=resolveHiltonDestination(input,values);
 await options.nth(resolved.index).click();
 if(await control.inputValue()!==resolved.label)throw changed('hilton-destination-selection');
 return resolved.label;
}

function dateValue(value:string):Date{
 const date=new Date(value+'T00:00:00Z');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)throw new HotelError('INVALID_SEARCH');
 return date;
}
const longDate=(value:string)=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',year:'numeric',month:'long',day:'numeric'}).format(dateValue(value));
const calendarName=(value:string,kind:'Check-in'|'Check-out')=>'Choose '+new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:'long',year:'numeric',month:'long',day:'numeric'}).format(dateValue(value))+` as your ${kind} date.`;
export async function selectHiltonStay(page:Page,query:HotelQuery):Promise<void>{
 dateValue(query.checkIn);dateValue(query.checkOut);
 if(query.checkOut<=query.checkIn)throw new HotelError('INVALID_SEARCH');
 await page.locator('#shop-form-dates').click();
 for(const [value,kind] of [[query.checkIn,'Check-in'],[query.checkOut,'Check-out']] as const){
  const target=page.getByRole('button',{name:calendarName(value,kind),exact:true});
  for(let moves=0;!await target.count();moves++){
   if(moves>=24)throw new HotelError('INVALID_SEARCH','hilton-calendar-range');
   const first=page.getByRole('button',{name:new RegExp(`^Choose .+ as your ${kind} date\\.$`)}).first();
   const text=await first.textContent();
   const match=text?.match(/Choose [A-Za-z]+, ([A-Za-z]+ \d{1,2}, \d{4}) as your Check-(?:in|out) date\./);
   const current=match?Date.parse(match[1]+' UTC'):NaN;
   if(!Number.isFinite(current))throw changed('hilton-calendar');
   const forward=dateValue(value).getTime()>current;
   const next=page.getByRole('button',{name:forward?/^(?:Next Month|nextMonth)$/:/^(?:Previous Month|previousMonth)$/});
   if(await next.count()!==1||!await next.isEnabled())throw new HotelError('INVALID_SEARCH','hilton-calendar-range');
   await next.click();
   await page.waitForFunction(before=>{
    const button=[...document.querySelectorAll('button')].find(element=>/^Choose .+ as your Check-(?:in|out) date\./.test(element.textContent??''));
    return button?.textContent!==before;
   },text,{timeout:5000});
  }
  if(!await target.isEnabled())throw new HotelError('INVALID_SEARCH','hilton-calendar-date');
  await target.click();
 }
 const flexible=page.locator('input[name="dates.datesFlex"]');
 if(await flexible.count()!==1)throw changed('hilton-flexible-dates');
 await flexible.setChecked(false);
 await page.getByRole('button',{name:'Done',exact:true}).click();
 const expected=`Check-in ${longDate(query.checkIn)},  Check-out ${longDate(query.checkOut)}`;
 if(await page.locator('#shop-form-dates').getAttribute('aria-label')!==expected)throw changed('hilton-selected-dates');
}

export function hiltonSearchParametersMatch(url:URL,destination:string,query:HotelQuery,placeId?:string):boolean{
 const params=url.searchParams;
 const expected:Record<string,string>={query:destination,arrivalDate:query.checkIn,departureDate:query.checkOut,
  flexibleDates:'false',numRooms:'1',numAdults:String(query.adults),numChildren:'0',room1ChildAges:'',room1AdultAges:'',specialRateTokens:'',sortBy:'DISTANCE'};
 return url.origin==='https://www.hilton.com'&&url.pathname==='/en/search/'&&
  !!params.get('placeId')&&(!placeId||params.get('placeId')===placeId)&&
  Object.entries(expected).every(([key,value])=>params.getAll(key).length===1&&params.get(key)===value)&&params.getAll('placeId').length===1;
}

export function validateHiltonAvailabilityRequest(request:any,query:HotelQuery):void{
 const variables=request?.variables,input=variables?.input;
 const empty=(value:unknown)=>Array.isArray(value)&&value.length===0;
 if(request?.operationName!=='shopMultiPropAvail'||variables?.language!=='en'||
   input?.arrivalDate!==query.checkIn||input?.departureDate!==query.checkOut||input?.numAdults!==query.adults||
   input?.numRooms!==1||input?.numChildren!==0||!empty(input?.childAges)||!empty(input?.ratePlanCodes)||!empty(input?.rateCategoryTokens)||
   !Array.isArray(variables?.ctyhocns)||!variables.ctyhocns.length||variables.ctyhocns.some((code:unknown)=>typeof code!=='string'||!code)||
   new Set(variables.ctyhocns).size!==variables.ctyhocns.length)throw changed('hilton-availability-query');
 const special=input.specialRates;
 if(!special||['aaa','aarp','governmentMilitary','hhonors','lta','senior','smb','travelAgent','teamMember','familyAndFriends','owner','ownerHGV'].some(key=>special[key]!==false)||
  ['corporateId','groupCode','pnd','promoCode'].some(key=>special[key]!=='')||special.offerId!==null)throw changed('hilton-special-rates');
}

// Hilton can return its Forbidden JSON with HTTP200. Only finite documented
// error fields are inspected; provider messages/account payloads are not logged.
export function assertHiltonResponseAccessible(status:number,body:unknown):void{
 const errors=(body as {errors?:unknown})?.errors;
 if(status===403||status===429||(Array.isArray(errors)&&errors.some(error=>[403,429,'403','429'].includes(error?.code))))throw new HotelError('ACCESS_DENIED','hilton-pricing');
 if(status!==200)throw new HotelError('NETWORK_ERROR','hilton-pricing');
 if(Array.isArray(errors)&&errors.length)throw changed('hilton-pricing-response');
}
export function hiltonErrorDocument(text:string,title:string):boolean{
 return /access denied|you don.t have permission to access/i.test(text)||
  (/Hilton Page Reference Code/i.test(title)&&/SOMETHING WENT WRONG/i.test(text));
}

// Public catalog metadata is deliberately a separate type from dated results.
// leadRate uses the next30 days: neither cash nor points values are copied.
export function parseHiltonCatalog(next:any,expectedDestination:string):HiltonCatalog{
 const data=next?.props?.pageProps?.pageData,summary=data?.hotelSummaryOptions,match=data?.match;
 if(match?.name!==expectedDestination||typeof match.id!=='string'||!match.id||!Array.isArray(summary?.hotels)||
  !Number.isInteger(summary?._hotels?.totalSize)||summary._hotels.totalSize!==summary.hotels.length||
  !Array.isArray(summary?.brands)||!Array.isArray(data?.ctyhocnList?.hotelList))throw changed('hilton-catalog');
 const brands=new Map<string,string>();
 for(const brand of summary.brands){if(typeof brand?.code!=='string'||typeof brand.name!=='string'||brands.has(brand.code))throw changed('hilton-catalog-brands');brands.set(brand.code,brand.name);}
 const listed=data.ctyhocnList.hotelList.map((hotel:any)=>hotel?.ctyhocn);
 if(listed.length!==summary.hotels.length||new Set(listed).size!==listed.length)throw changed('hilton-catalog-coverage');
 const seen=new Set<string>();
 const hotels:HotelOption[]=summary.hotels.map((hotel:any)=>{
  if(typeof hotel?.ctyhocn!=='string'||!hotel.ctyhocn||seen.has(hotel.ctyhocn)||!listed.includes(hotel.ctyhocn)||
   typeof hotel.name!=='string'||!hotel.name||!brands.has(hotel.brandCode)||typeof hotel.address?.addressFmt!=='string'||
   !/^[A-Z]{3}$/.test(hotel.localization?.currencyCode??'')||typeof hotel.distance!=='number'||!Number.isFinite(hotel.distance)||hotel.distance<0)throw changed('hilton-catalog-hotel');
  seen.add(hotel.ctyhocn);
  return {code:hotel.ctyhocn,name:hotel.name,address:hotel.address.addressFmt,brand:brands.get(hotel.brandCode)!,currency:hotel.localization.currencyCode,
   distanceKm:hotel.distance*1.609344,availability:'UNVERIFIED',priceBasis:'unverified'};
 });
 return {destination:match.name,placeId:match.id,hotels};
}

async function pricingResponse(response:Response,query:HotelQuery):Promise<never>{
 let request:unknown;
 try{request=response.request().postDataJSON();}catch{throw changed('hilton-availability-query');}
 validateHiltonAvailabilityRequest(request,query);
 const status=response.status();
 if(status===403||status===429)throw new HotelError('ACCESS_DENIED','hilton-pricing');
 let body:unknown;
 try{body=await response.json();}catch{throw changed('hilton-pricing-response');}
 assertHiltonResponseAccessible(status,body);
 throw unavailable('hilton-availability-contract-unverified','Hilton dated availability parsing is unfinished in this checkout. No hotel availability, price or points quote is claimed.');
}

export async function searchHiltonPage(page:Page,query:HotelQuery):Promise<HotelResult>{
 if(query.source!=='hilton')throw new HotelError('INVALID_INPUT');
 if(query.adults!==1)throw unavailable('hilton-guest-controls-unverified','Hilton guest controls for 2–4 adults have not yet been verified. This incomplete adapter currently supports search navigation for one adult only.');
 const response=await page.goto(hiltonSearchEntryURL,{waitUntil:'domcontentloaded',timeout:45000});
 if([403,429].includes(response?.status()??0)||hiltonErrorDocument(await page.locator('body').innerText(),await page.title()))throw new HotelError('ACCESS_DENIED');
 if(response?.status()!==200)throw new HotelError('NETWORK_ERROR');
 const destination=await selectHiltonDestination(page,query.destination);
 await selectHiltonStay(page,query);
 let finish!:(value:{error:unknown})=>void;
 const captured=new Promise<{error:unknown}>(resolve=>{finish=resolve;});
 let claimed=false;
 const observe=(incoming:Response)=>{
  try{
   const url=new URL(incoming.url());
   if(url.origin!=='https://www.hilton.com'||url.pathname!=='/graphql/customer'||incoming.request().postDataJSON()?.operationName!=='shopMultiPropAvail'||claimed)return;
   claimed=true;
   void pricingResponse(incoming,query).catch(error=>finish({error}));
  }catch{/* Unrelated/non-JSON browser requests are not availability evidence. */}
 };
 page.on('response',observe);
 const timer=setTimeout(()=>finish({error:changed('hilton-availability-not-observed')}),45000);
 try{
  await page.getByRole('button',{name:'Update',exact:true}).click();
  await page.waitForURL(url=>hiltonSearchParametersMatch(url,destination,query),{waitUntil:'domcontentloaded',timeout:15000})
   .catch(async()=>{
    if(hiltonErrorDocument(await page.locator('body').innerText(),await page.title()))throw new HotelError('ACCESS_DENIED','hilton-search-document');
    throw changed('hilton-search-parameters');
   });
  const result=await captured;
  throw result.error;
 }finally{clearTimeout(timer);page.off('response',observe);}
}

export async function loadHiltonRooms(_page:Page,_query:HotelQuery,_hotel:HotelOption,_destination:string):Promise<RoomResult>{
 throw unavailable('hilton-room-contract-unverified','Hilton room-rate parsing is unfinished in this checkout. Room prices, cancellation rules, taxes, fees and points cannot yet be returned.');
}
