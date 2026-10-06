import {validIhgPriceQuery,type IhgPriceQuery} from './ihg-price-protocol.js';
import {validIhgPropertyPageResult,type IhgPropertyProjection} from './ihg-public-property-page.js';

export type IhgCatalogPageStatus='ready'|'destination-ambiguous'|'unavailable'|'access-denied'|'rate-limited'|'network-error'|'site-changed'|'query-unverified';
// Fixed catalog phases. The `catalog-` phases name the destination lookup this
// helper repeats on the results document, distinct from the route helper's phases.
// v18: `catalog-config-*` name the bounded configuration wait's terminal state;
// `catalog-input-config` stays valid for older results.
export const ihgCatalogPagePhases=['catalog-input-query','catalog-input-document','catalog-input-config',
 'catalog-config-timeout-absent','catalog-config-timeout-page','catalog-config-timeout-endpoint','catalog-config-timeout-key','catalog-config-lexical','catalog-config-invalid-page','catalog-config-invalid-endpoint','catalog-config-invalid-key','catalog-config-threw','catalog-config-accessor','catalog-config-document',
 'catalog-destination-request','catalog-destination-response-document','catalog-destination-response-4xx','catalog-destination-response-5xx','catalog-destination-response-status','catalog-destination-response-body','catalog-destination-shape','catalog-destination-match',
 'destination-proof','results-config','results-request','results-response-document','results-response-href','results-response-4xx','results-response-5xx','results-response-status','results-response-body','results-shape','property-projection'] as const;
export type IhgCatalogPagePhase=typeof ihgCatalogPagePhases[number];
export interface IhgCatalogPageResult {status:IhgCatalogPageStatus;phase:IhgCatalogPagePhase;resolvedDestination:string|null;resultsHref:string|null;candidateCount:number;property:IhgPropertyProjection|null}

// The flow's fixed bound for the configuration wait; the helper accepts 0..this.
export const ihgCatalogConfigWaitMs=10000;
// Possible script-scope (let/const) page globals, which are not window properties.
// Only their `typeof` is ever read, as a diagnostic; their values are never used.
declare const APIGEE_ENDPOINT:unknown,APIGEE_APIKEY_VALUE:unknown;

const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const safe=(value:unknown,max:number,empty=false):value is string=>typeof value==='string'&&(empty||value.length>0)&&value.length<=max&&value.replace(/\s+/g,' ').trim()===value&&!/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:api[_-]?key|token|secret|authorization|password|credential|username)\s*[:=]/i.test(value);
export function validIhgCatalogPageResult(value:unknown,query:IhgPriceQuery,resolvedDestination:string,name:string|null,brand:string|null):value is IhgCatalogPageResult {
 if(!validIhgPriceQuery(query)||!safe(resolvedDestination,160)||(name!==null&&!safe(name,128))||(brand!==null&&!safe(brand,128))||!object(value)||Object.keys(value).sort().join(',')!=='candidateCount,phase,property,resolvedDestination,resultsHref,status'||!['ready','destination-ambiguous','unavailable','access-denied','rate-limited','network-error','site-changed','query-unverified'].includes(String(value.status))||!ihgCatalogPagePhases.includes(value.phase as IhgCatalogPagePhase)||!Number.isSafeInteger(value.candidateCount)||Number(value.candidateCount)<0||Number(value.candidateCount)>120)return false;
 if(value.status!=='ready')return value.resolvedDestination===null&&value.resultsHref===null&&value.candidateCount===0&&value.property===null;
 if(value.resolvedDestination!==resolvedDestination||typeof value.resultsHref!=='string'||value.resultsHref.length>4096||!validIhgPropertyPageResult({status:'ready',reason:'ready',candidateCount:value.candidateCount,property:value.property},query,resolvedDestination,name,brand))return false;
 const property=value.property as unknown as IhgPropertyProjection;try{const results=new URL(value.resultsHref),room=new URL(property.roomLink);return results.origin==='https://www.ihg.com'&&results.pathname==='/hotels/us/en/find-hotels/hotel-search'&&results.searchParams.get('qDest')===value.resolvedDestination&&room.searchParams.get('qSlH')===property.code;}catch{return false;}
}

// Serialized alone into MAIN. It consumes the public page key and destination
// search context inside this invocation. Browser-managed IHG cookies may be
// included only on the same-site catalog request; credentials, raw provider
// bodies, request headers and the key never cross the script boundary.
// Before any request it waits, at most `configWaitMs` (0..10000, by elapsed time)
// polling every 250 ms, for a complete public page configuration in the same
// document at a correlated href, and then uses one snapshot for every request.
// Missing values (absent, undefined, null, blank) may wait; malformed values, own
// accessors (never invoked) and throwing reads fail at once. Values never leave.
export async function ihgCatalogPage(pinnedHref:string,query:IhgPriceQuery,resolvedDestination:string,name:string|null,brandFilter:string|null,configWaitMs:number):Promise<IhgCatalogPageResult> {
 type Result=IhgCatalogPageResult;type Projection=IhgPropertyProjection;
 let progress:IhgCatalogPagePhase='catalog-input-query';const fail=(status:IhgCatalogPageStatus):Result=>({status,phase:progress,resolvedDestination:null,resultsHref:null,candidateCount:0,property:null});
 const privateText=/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
 const clean=(value:unknown,max:number,empty=false):string|null=>{if(typeof value!=='string')return null;const text=value.normalize('NFKC').replace(/\s+/g,' ').trim();return (empty||text.length>0)&&text.length<=max&&!privateText.test(text)?text:null;};
 const data=(owner:unknown,key:string):unknown=>{if(!owner||typeof owner!=='object'&&typeof owner!=='function')return undefined;const descriptor=Object.getOwnPropertyDescriptor(owner,key);return descriptor&&'value' in descriptor?descriptor.value:undefined;};
 const list=(value:unknown,max:number):unknown[]|null=>Array.isArray(value)&&value.length<=max?value:null;
 const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
 const validQuery=()=>query&&typeof query==='object'&&!Array.isArray(query)&&Object.keys(query).sort().join(',')==='adults,checkIn,checkOut,currency,destination,payments'&&clean(query.destination,160)!==null&&clean(resolvedDestination,160)!==null&&date(query.checkIn)&&date(query.checkOut)&&query.checkOut>query.checkIn&&Number.isInteger(query.adults)&&query.adults>=1&&query.adults<=4&&query.currency==='USD'&&Array.isArray(query.payments)&&query.payments.length>=1&&query.payments.length<=3&&query.payments.every(payment=>payment==='cash'||payment==='points'||payment==='cash_points')&&new Set(query.payments).size===query.payments.length&&(name===null||clean(name,128)!==null)&&(brandFilter===null||clean(brandFilter,128)!==null);
 // The configuration snapshot, assigned once inside the guarded body.
 let endpoint:unknown,key:unknown,pageBrand:unknown,language:unknown,country:unknown,locale:unknown;
 type Slot={kind:'absent'}|{kind:'accessor'}|{kind:'value';value:unknown};
 type ConfigRead={state:'ready';endpoint:string;key:string;brand:string;language:string;country:string;locale:string}|{state:'missing';seen:boolean;page:boolean;endpoint:Slot['kind']|null;key:Slot['kind']|null}|{state:'failed';phase:IhgCatalogPagePhase};
 const slot=(owner:object,property:string):Slot=>{const descriptor=Object.getOwnPropertyDescriptor(owner,property);return !descriptor?{kind:'absent'}:'value' in descriptor?{kind:'value',value:descriptor.value}:{kind:'accessor'};};
 const blank=(value:unknown)=>value===undefined||value===null||typeof value==='string'&&value.trim()==='';
 const valueOf=(entry:Slot)=>entry.kind==='value'?entry.value:undefined;
 // One synchronous read. Never invokes an accessor; a throwing descriptor or trap is `threw`.
 const readConfig=():ConfigRead=>{
  try{
   const pageSlot=slot(globalThis,'IHG_Page'),endpointSlot=slot(globalThis,'APIGEE_ENDPOINT'),keySlot=slot(globalThis,'APIGEE_APIKEY_VALUE');
   if(pageSlot.kind==='accessor'||endpointSlot.kind==='accessor'||keySlot.kind==='accessor')return {state:'failed',phase:'catalog-config-accessor'};
   const pageValue=valueOf(pageSlot),endpointValue=valueOf(endpointSlot),keyValue=valueOf(keySlot),fields:Record<string,string>={};let pageMissing=false;
   if(blank(pageValue))pageMissing=true;
   else if(typeof pageValue!=='object'&&typeof pageValue!=='function')return {state:'failed',phase:'catalog-config-invalid-page'};
   else{
    const dataSlot=slot(pageValue as object,'Data');if(dataSlot.kind==='accessor')return {state:'failed',phase:'catalog-config-accessor'};const dataValue=valueOf(dataSlot);
    if(blank(dataValue))pageMissing=true;
    else if(typeof dataValue!=='object'&&typeof dataValue!=='function')return {state:'failed',phase:'catalog-config-invalid-page'};
    else for(const [field,max] of [['brand',32],['language',16],['country',16],['locale',32]] as const){
     const fieldSlot=slot(dataValue as object,field);if(fieldSlot.kind==='accessor')return {state:'failed',phase:'catalog-config-accessor'};const fieldValue=valueOf(fieldSlot);
     if(blank(fieldValue)){pageMissing=true;continue;}
     const text=clean(fieldValue,max);if(text===null)return {state:'failed',phase:'catalog-config-invalid-page'};fields[field]=text;
    }
   }
   const endpointMissing=blank(endpointValue),keyMissing=blank(keyValue);
   if(!endpointMissing&&endpointValue!=='https://apis.ihg.com/')return {state:'failed',phase:'catalog-config-invalid-endpoint'};
   if(!keyMissing&&(typeof keyValue!=='string'||keyValue.length<8||keyValue.length>512))return {state:'failed',phase:'catalog-config-invalid-key'};
   if(!pageMissing&&!endpointMissing&&!keyMissing)return {state:'ready',endpoint:endpointValue as string,key:keyValue as string,brand:fields.brand!,language:fields.language!,country:fields.country!,locale:fields.locale!};
   return {state:'missing',seen:!blank(pageValue)||!endpointMissing||!keyMissing,page:pageMissing,endpoint:endpointMissing?endpointSlot.kind:null,key:keyMissing?keySlot.kind:null};
  }catch{return {state:'failed',phase:'catalog-config-threw'};}
 };
 // Diagnostic only: whether a script-scope binding of that name exists. Reads the
 // type, never the value; a binding still in its temporal dead zone counts.
 const lexical=(which:'endpoint'|'key')=>{try{return which==='endpoint'?typeof APIGEE_ENDPOINT!=='undefined':typeof APIGEE_APIKEY_VALUE!=='undefined';}catch{return true;}};
 const timeoutPhase=(missing:Extract<ConfigRead,{state:'missing'}>,seen:boolean):IhgCatalogPagePhase=>{
  const bound=(missing.endpoint==='absent'&&lexical('endpoint'))||(missing.key==='absent'&&lexical('key'));
  if(!seen)return bound?'catalog-config-lexical':'catalog-config-timeout-absent';
  if(missing.page)return 'catalog-config-timeout-page';
  if(missing.endpoint)return missing.endpoint==='absent'&&lexical('endpoint')?'catalog-config-lexical':'catalog-config-timeout-endpoint';
  return missing.key==='absent'&&lexical('key')?'catalog-config-lexical':'catalog-config-timeout-key';
 };
 const fixedUrl=(path:string)=>{if(endpoint!=='https://apis.ihg.com/'||typeof key!=='string'||key.length<8||key.length>512)return null;const url=new URL(path,endpoint);return url.origin==='https://apis.ihg.com'&&url.pathname===path&&url.search===''?url:null;};
 const read=async(response:Response,max:number):Promise<unknown>=>{const declared=response.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))throw Error('closed');const body=await response.text();if(body.length>max)throw Error('closed');return JSON.parse(body);};
 const status=(code:number):IhgCatalogPageStatus=>code===403?'access-denied':code===429?'rate-limited':'site-changed';
 const month=(value:string)=>String(Number(value.slice(5,7))-1).padStart(2,'0')+value.slice(0,4);
 const correlated=(url:URL,path:string,destination:string,code:string|null)=>{const one=(key:string,value:string)=>url.searchParams.getAll(key).length===1&&url.searchParams.get(key)===value;const day=(key:string,value:string)=>{const values=url.searchParams.getAll(key);return values.length===1&&/^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!)&&Number(values[0])===Number(value.slice(8));};return url.origin==='https://www.ihg.com'&&!url.username&&!url.password&&!url.hash&&url.pathname===path&&url.search.length<=4096&&one('qDest',destination)&&day('qCiD',query.checkIn)&&day('qCoD',query.checkOut)&&one('qCiMy',month(query.checkIn))&&one('qCoMy',month(query.checkOut))&&one('qAdlt',String(query.adults))&&one('qRms','1')&&one('qChld','0')&&one('qRtP','6CBARC')&&(code===null||one('qSlH',code));};
 const closedUrl=(path:string,destination:string,code:string|null)=>{const url=new URL(path,'https://www.ihg.com');for(const [k,v] of Object.entries({qDest:destination,qCiD:String(Number(query.checkIn.slice(8))),qCoD:String(Number(query.checkOut.slice(8))),qCiMy:month(query.checkIn),qCoMy:month(query.checkOut),qAdlt:String(query.adults),qRms:'1',qChld:'0',qRtP:'6CBARC'}))url.searchParams.set(k,v);if(code)url.searchParams.set('qSlH',code);return correlated(url,path,destination,code)?url:null;};
 const capturedDocument=document;
 const continuity=():'ready'|'document'|'href'=>{
  if(document!==capturedDocument||location.origin!=='https://www.ihg.com')return 'document';
  if(location.href===pinnedHref)return 'ready';
  try{return correlated(new URL(location.href),'/hotels/us/en/find-hotels/hotel-search',resolvedDestination,null)?'ready':'href';}catch{return 'href';}
 };
 try{
  if(!validQuery()||!Number.isInteger(configWaitMs)||configWaitMs<0||configWaitMs>10000)return fail('site-changed');
  progress='catalog-input-document';if(continuity()!=='ready')return fail('site-changed');
  progress='catalog-input-config';
  // Bounded readiness wait: no request until one complete, valid snapshot.
  const configEnd=Date.now()+configWaitMs;let config=readConfig(),seen=config.state==='missing'&&config.seen;
  while(config.state==='missing'){
   if(Date.now()>=configEnd){progress=timeoutPhase(config,seen);return fail('site-changed');}
   await new Promise<void>(resolve=>setTimeout(resolve,Math.max(1,Math.min(250,configEnd-Date.now()))));
   if(continuity()!=='ready'){progress='catalog-config-document';return fail('site-changed');}
   config=readConfig();if(config.state==='missing'&&config.seen)seen=true;
  }
  if(config.state==='failed'){progress=config.phase;return fail('site-changed');}
  endpoint=config.endpoint;key=config.key;pageBrand=config.brand;language=config.language;country=config.country;locale=config.locale;
  const pageBrandText=clean(pageBrand,32),languageText=clean(language,16),countryText=clean(country,16),localeText=clean(locale,32);if(pageBrandText===null||languageText===null||countryText===null||localeText===null)return fail('site-changed');
  const destinationUrl=fixedUrl('/locations/v1/destinations');if(!destinationUrl)return fail('site-changed');destinationUrl.searchParams.set('ihg-language',localeText);destinationUrl.searchParams.set('destination',query.destination);destinationUrl.searchParams.set('chainCode',pageBrandText);
  const headers:Record<string,string>={'x-ihg-api-key':key as string,'content-type':'application/json; charset=UTF-8','ihg-language':`${languageText}-${countryText.toUpperCase()}`};
  progress='catalog-destination-request';let response:Response;try{response=await fetch(destinationUrl.href,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',headers});}catch{return fail('network-error');}
  progress='catalog-destination-response-document';if(continuity()!=='ready')return fail('site-changed');
  if(!response.ok){progress=response.status>=400&&response.status<500?'catalog-destination-response-4xx':response.status>=500&&response.status<600?'catalog-destination-response-5xx':'catalog-destination-response-status';return fail(status(response.status));}
  progress='catalog-destination-response-body';let raw:unknown;try{raw=await read(response,131072);}catch{return fail('site-changed');}
  // Statuses are unchanged: a non-list (shape) or an empty or non-unique match is
  // destination-ambiguous; an unclean label is site-changed.
  progress='catalog-destination-shape';const destinations=list(raw,50);if(!destinations)return fail('destination-ambiguous');
  if(destinations.length<1){progress='catalog-destination-match';return fail('destination-ambiguous');}
  const candidates:{row:unknown;label:string}[]=[];for(const row of destinations){const label=clean(data(row,'clarifiedLocation'),160);if(label===null)return fail('site-changed');candidates.push({row,label});}
  progress='catalog-destination-match';const normalized=resolvedDestination.toLowerCase(),matches=candidates.filter(item=>item.label.toLowerCase()===normalized);if(matches.length!==1||new Set(candidates.map(item=>item.label)).size!==candidates.length)return fail('destination-ambiguous');const selected=matches[0]!,resolved=selected.label,searchContext=data(selected.row,'searchContext');progress='destination-proof';
  let closedContext:unknown=null,geoLocation:{lat:number;lon:number;radius:number}|null=null;if(searchContext===undefined){const lat=data(selected.row,'latitude'),lon=data(selected.row,'longitude'),rawRadius=data(data(selected.row,'searchRadius'),'distance'),radius=rawRadius===undefined?30:rawRadius;if(typeof lat!=='number'||!Number.isFinite(lat)||lat< -90||lat>90||typeof lon!=='number'||!Number.isFinite(lon)||lon< -180||lon>180||typeof radius!=='number'||!Number.isFinite(radius)||radius<=0||radius>1000)return fail('site-changed');geoLocation={lat,lon,radius};}else{if(!searchContext||typeof searchContext!=='object'||Array.isArray(searchContext))return fail('site-changed');let contextText:string;try{contextText=JSON.stringify(searchContext);}catch{return fail('site-changed');}if(contextText.length<2||contextText.length>16384||privateText.test(contextText))return fail('site-changed');try{closedContext=JSON.parse(contextText);}catch{return fail('site-changed');}if(!closedContext||typeof closedContext!=='object'||Array.isArray(closedContext))return fail('site-changed');}
  progress='results-config';const graphql=fixedUrl('/graphql/v1/hotels');if(!graphql)return fail('site-changed');const operation='GetHotelDetails',graphqlQuery='query GetHotelDetails($detailsInput: HotelArgs) { getHotels(input: $detailsInput) { hotelInfo { hotelCode address { street1 street2 street3 city zip state { code name } country { name code } } distanceFrom { kilometers miles } brandInfo { SPBrandName brandCode brandName chainCode futureBrandInfo { rebrandingDate hotelName chainCode brandName brandCode } spTransitionalBrandIdentifier } profile { name hotelStatus preSellDate } } } }';
  const variables={detailsInput:{rebrandStartDate:query.checkIn,...(closedContext===null?{geoLocation}:{destinationsSearchContext:closedContext}),geoLocationDistance:{distanceType:'STRAIGHT_LINE',distanceUnit:'MI'},size:120,fallbackSearch:{minHotels:1,maxRadius:100,incrementRadiusBy:70},sortBy:'DISTANCE'}};
  progress='results-request';try{response=await fetch(graphql.href,{method:'POST',credentials:'include',redirect:'error',cache:'no-store',headers,body:JSON.stringify({operationName:operation,query:graphqlQuery,variables})});}catch{return fail('network-error');}progress='results-response-document';let responseContinuity=continuity();if(responseContinuity!=='ready'){if(responseContinuity==='href')progress='results-response-href';return fail('site-changed');}if(!response.ok){progress=response.status>=400&&response.status<500?'results-response-4xx':response.status>=500&&response.status<600?'results-response-5xx':'results-response-status';return fail(status(response.status));}progress='results-response-body';try{raw=await read(response,1048576);}catch{return fail('site-changed');}
  progress='results-shape';const envelope=data(raw,'data'),getHotels=data(envelope,'getHotels'),hotelInfo=list(data(getHotels,'hotelInfo'),120);if(!hotelInfo)return fail('site-changed');progress='property-projection';const properties:Projection[]=[];const codes=new Set<string>();
  for(const hotel of hotelInfo){const code=data(hotel,'hotelCode');if(typeof code!=='string'||!/^[A-Z0-9]{5}$/.test(code)||codes.has(code))return fail('site-changed');codes.add(code);const profile=data(hotel,'profile'),brandInfo=data(hotel,'brandInfo'),addressBlock=data(hotel,'address');const hotelName=clean(data(profile,'name'),256),brandName=clean(data(brandInfo,'SPBrandName')??data(brandInfo,'brandName')??'',128,true);if(hotelName===null||brandName===null)return fail('site-changed');const parts=[data(addressBlock,'street1'),data(addressBlock,'street2'),data(addressBlock,'street3'),data(addressBlock,'city'),data(data(addressBlock,'state'),'code'),data(addressBlock,'zip'),data(data(addressBlock,'country'),'name')].filter(value=>typeof value==='string'&&value.trim()).map(value=>clean(value,160));if(parts.some(value=>value===null))return fail('site-changed');const address=parts.join(', ');if(clean(address,1024,true)===null)return fail('site-changed');const results=closedUrl('/hotels/us/en/find-hotels/hotel-search',resolved,null),room=closedUrl('/hotels/us/en/find-hotels/select-roomrate',resolved,code);if(!results||!room)return fail('query-unverified');properties.push({code,name:hotelName,address,brand:brandName,availability:'AVAILABLE',distanceKm:null,rating:null,roomLink:room.href});}
  if(!properties.length)return fail('unavailable');const property=properties.find(item=>{const display=item.name.toLowerCase().startsWith(item.brand.toLowerCase())?item.name:`${item.brand} ${item.name}`;return (name===null||display.toLowerCase().includes(name.toLowerCase()))&&(brandFilter===null||item.brand.toLowerCase().includes(brandFilter.toLowerCase()));});if(!property)return fail('unavailable');const results=closedUrl('/hotels/us/en/find-hotels/hotel-search',resolved,null);if(!results)return fail('site-changed');responseContinuity=continuity();if(responseContinuity!=='ready'){progress=responseContinuity==='href'?'results-response-href':'results-response-document';return fail('site-changed');}return {status:'ready',phase:progress,resolvedDestination:resolved,resultsHref:results.href,candidateCount:properties.length,property};
 }catch{return fail('site-changed');}
}
