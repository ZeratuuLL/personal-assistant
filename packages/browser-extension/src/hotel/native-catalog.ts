export interface HiltonCatalogHotel {code:string;name:string;brand:string;address:string;open:boolean|null;reservationEnabled:boolean|null}
export type HiltonCatalogProgress='fetch-sent'|'response-received';
// Diagnostics only: why the price flow's catalog loop did not confirm the search
// document (its re-pin, or a non-flow rejection of an injection). The older
// combined `document-continuity` stays valid for earlier results.
export const hiltonCatalogContinuityReasons=['continuity-navigation-pending','continuity-blank','continuity-route-changed','continuity-injection-rejected','continuity-document-changed','continuity-document-loading','continuity-late-pending','continuity-late-route'] as const;
export type HiltonCatalogContinuityReason=typeof hiltonCatalogContinuityReasons[number];
export const hiltonCatalogFailureReasons=['input-contract','operation-contract','environment-unavailable','environment-contract','identity-invalid','identity-missing','request-failed','http-response','response-contract','continuity-changed','destination-mismatch','catalog-contract','state-contract','driver-contract','document-continuity',...hiltonCatalogContinuityReasons] as const;
export type HiltonCatalogFailureReason=typeof hiltonCatalogFailureReasons[number];
// Fixed class of where the search tab was after a continuity failure, from one
// bounded read-only look. Never a URL; evidence only, never a cause or a status.
export const hiltonCatalogLandings=['same-route-same-document','same-route-new-document','same-route-document-unknown','search-other-query','hilton-sign-in','hilton-other','other-origin','pending','unavailable'] as const;
export type HiltonCatalogLanding=typeof hiltonCatalogLandings[number];
export interface HiltonCatalog {
 status:'ok'|'pending'|'signed-out'|'access-denied'|'rate-limited'|'site-changed'|'network-error'|'destination-unverified';
 resolvedDestination:string|null;hotels:HiltonCatalogHotel[];bounded:true;progress?:HiltonCatalogProgress;failure?:HiltonCatalogFailureReason;
}
export interface HiltonCatalogOperation {action:'run'|'stop';key:string}
// Native useGeocodeHSO address branch. Literal query/caller observed 2026-09-14.
// Serialized in MAIN; account metadata and the full response stay in this page.
export async function hiltonCatalogPage(destination:string,operation?:HiltonCatalogOperation):Promise<HiltonCatalog>{
 let progress:HiltonCatalogProgress|undefined;
 const empty=(status:HiltonCatalog['status'],failure?:HiltonCatalogFailureReason,resolvedDestination:string|null=null):HiltonCatalog=>({status,resolvedDestination,hotels:[],bounded:true,...progress?{progress}:{},...failure?{failure}:{}});
 const own=(o:any,k:string)=>{if(!o||typeof o!=='object')return;const d=Object.getOwnPropertyDescriptor(o,k);return d&&Object.hasOwn(d,'value')?d.value:undefined;};
 if(typeof destination!=='string'||!destination.trim()||destination.length>75||/[\x00-\x1f\x7f]/.test(destination)||location.origin!=='https://www.hilton.com')return empty('site-changed','input-contract');
 const scope=globalThis as unknown as {__personalAssistantHiltonCatalogV1?:{key:string;href:string;read:()=>HiltonCatalog;stop:()=>HiltonCatalog}};
 const property='__personalAssistantHiltonCatalogV1';
 if(operation&&(typeof operation!=='object'||!['run','stop'].includes(operation.action)||!/^[a-f0-9]{32}$/.test(operation.key)))return empty('site-changed','operation-contract');
 const descriptor=Object.getOwnPropertyDescriptor(scope,property),current=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value:undefined;
 if(operation&&current){
  if(current.key!==operation.key||current.href!==location.href||typeof current.read!=='function'||typeof current.stop!=='function')return empty('site-changed','state-contract');
  return operation.action==='stop'?current.stop():current.read();
 }
 if(operation?.action==='stop')return empty('site-changed','state-contract');
 const execute=async(controller=new AbortController()):Promise<HiltonCatalog>=>{
 const href=location.href,env=own(globalThis,'__ENV');
 if(!env)return empty('pending');
 const endpoint=(v:unknown)=>{try{return typeof v==='string'&&v.length<=512&&new URL(v,location.origin).href==='https://www.hilton.com/graphql/customer';}catch{return false;}};
 if(own(env,'APP_NAME')!=='dx_shop_search_app'||!endpoint(own(env,'BROWSER_DX_GQL_URI'))||!endpoint(own(env,'DX_GRAPHQL_CLIENT_URI')))return empty('site-changed','environment-contract');
 const version=own(env,'APP_VER')??'dx_shop_search_app:0.0.1';
 if(typeof version!=='string'||version.length>128)return empty('site-changed','environment-contract');
 const clean=(s:unknown,n:number):s is string=>typeof s==='string'&&s.length>0&&s.length<=n&&!/[\x00-\x1f\x7f]/.test(s);
 const metadata=()=>{
  const cookies=document.cookie;if(cookies.length>65536)throw Error();
  const found=cookies.split(';').map(p=>p.trim()).filter(p=>p.startsWith('webGuestMetadata='));
  if(found.length!==1)return null;
  if(found[0]!.length>8192)throw Error();
  const m=JSON.parse(decodeURIComponent(found[0]!.slice('webGuestMetadata='.length)));
  return m?.webGuestTokenType==='user'&&m.userRealm!=='corp'&&(/^[1-9]\d{0,31}$/.test(String(m.guestId)))?String(m.guestId)+'|'+String(m.userRealm):null;
 };
 let before:string|null;try{before=metadata();}catch{return empty('site-changed','identity-invalid');}
 if(!before)return empty('signed-out','identity-missing');
 const timer=setTimeout(()=>controller.abort(),15000);
 const onHide=()=>controller.abort();addEventListener('pagehide',onHide,{once:true});
 try{
  const url=new URL('https://www.hilton.com/graphql/customer');
  const operationName='geocode_hotelSummaryOptions';
  for(const [k,v]of Object.entries({appName:'dx_shop_search_app',appVersion:version,operationName,originalOpName:operationName,bl:'en'}))url.searchParams.set(k,v);
  progress='fetch-sent';const response=await fetch(url.href,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{'Content-Type':'application/json; charset=utf-8','Accept':'application/json; charset=utf-8','dx-platform':'web'},body:JSON.stringify({query:"query geocode_hotelSummaryOptions($address: String, $distanceUnit: HotelDistanceUnit, $language: String!, $location: GeocodeCoordinateInput, $placeId: String, $queryLimit: Int!, $sessionToken: String) {\n  geocode(\n    language: $language\n    address: $address\n    location: $location\n    placeId: $placeId\n    sessionToken: $sessionToken\n  ) {\n    match {\n      id\n      address {\n        city\n        country\n        state\n        postalCode\n      }\n      name\n      type\n      geometry {\n        location {\n          latitude\n          longitude\n        }\n        bounds {\n          northeast {\n            latitude\n            longitude\n          }\n          southwest {\n            latitude\n            longitude\n          }\n        }\n      }\n    }\n    hotelSummaryOptions(distanceUnit: $distanceUnit, sortBy: distance) {\n      bounds {\n        northeast {\n          latitude\n          longitude\n        }\n        southwest {\n          latitude\n          longitude\n        }\n      }\n      amenities {\n        id\n        name\n        hint\n      }\n      amenityCategories {\n        name\n        id\n        amenityIds\n      }\n      brands {\n        code\n        name\n      }\n      hotels(first: $queryLimit) {\n        _id: ctyhocn\n        amenityIds\n        brandCode\n        ctyhocn\n        distance\n        distanceFmt\n        facilityOverview {\n          allowAdultsOnly\n          homeUrlTemplate\n        }\n        name\n        display {\n          open\n          openDate\n          preOpenMsg\n          resEnabled\n          resEnabledDate\n          seasonallyClosed\n          seasonalReopenDate\n          treatments\n        }\n        contactInfo {\n          phoneNumber\n        }\n        address {\n          addressLine1\n          city\n          country\n          state\n        }\n        localization {\n          coordinate {\n            latitude\n            longitude\n          }\n        }\n        images {\n          master(ratios: [threeByTwo]) {\n            altText\n            ratios {\n              size\n              url\n            }\n          }\n        }\n        tripAdvisorLocationSummary {\n          numReviews\n          ratingFmt(decimal: 1)\n          ratingImageUrl\n        }\n        leadRate {\n          hhonors {\n            lead {\n              dailyRmPointsRate\n              dailyRmPointsRateNumFmt: dailyRmPointsRateFmt(hint: number)\n              ratePlan {\n                ratePlanName @toTitleCase\n                ratePlanDesc\n              }\n            }\n            max {\n              rateAmount\n              rateAmountFmt\n              dailyRmPointsRate\n              dailyRmPointsRateRoundFmt: dailyRmPointsRateFmt(hint: round)\n              dailyRmPointsRateNumFmt: dailyRmPointsRateFmt(hint: number)\n              ratePlan {\n                ratePlanCode\n              }\n            }\n            min {\n              rateAmount(decimal: 1)\n              rateAmountFmt\n              dailyRmPointsRate\n              dailyRmPointsRateRoundFmt: dailyRmPointsRateFmt(hint: round)\n              dailyRmPointsRateNumFmt: dailyRmPointsRateFmt(hint: number)\n              ratePlan {\n                ratePlanCode\n              }\n            }\n          }\n        }\n      }\n    }\n    ctyhocnList: hotelSummaryOptions(distanceUnit: $distanceUnit, sortBy: distance) {\n      hotelList: hotels(first: 150) {\n        ctyhocn\n      }\n    }\n  }\n  geocodeEn: geocode(\n    language: \"en\"\n    location: $location\n    address: $address\n    placeId: $placeId\n    sessionToken: $sessionToken\n  ) {\n    match {\n      name\n    }\n  }\n}",operationName,variables:{address:destination,language:'en',placeId:null,queryLimit:20}})});
  progress='response-received';if(response.status!==200)return empty(response.status===401?'signed-out':response.status===403?'access-denied':response.status===429?'rate-limited':'network-error','http-response');
  if(!/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type')??'')||response.headers.get('dx-completeness')==='0'||!response.body)return empty('site-changed','response-contract');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  while(true){const p=await reader.read();if(p.done)break;size+=p.value.byteLength;if(size>2097152){controller.abort();void reader.cancel().catch(()=>{});return empty('site-changed','response-contract');}chunks.push(p.value);}
  const bytes=new Uint8Array(size);let at=0;for(const c of chunks){bytes.set(c,at);at+=c.length;}
  const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(location.href!==href||metadata()!==before)return empty('site-changed','continuity-changed');
  if(result.errors!==undefined&&(!Array.isArray(result.errors)||result.errors.length))return empty('site-changed','response-contract');
  const data=result.data?.geocode,match=data?.match,options=data?.hotelSummaryOptions;
  if(!match||!clean(match.name,256)||!clean(match.type,64)||!Array.isArray(options?.hotels)||options.hotels.length>20)return empty('site-changed','catalog-contract');
  // Require each stated place component to appear in native place/address data.
  // Country/state abbreviations are normalized; ambiguous unmatched text is surfaced.
  const words=(s:string)=>s.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/united states(?: of america)?|u\.?s\.?a\.?/g,'us').replace(/florida/g,'fl').replace(/california/g,'ca').replace(/new york/g,'ny').replace(/[^a-z0-9]+/g,' ').trim().split(/\s+/);
  const native=words([match.name,match.address?.city,match.address?.country,match.address?.state,match.address?.postalCode].filter(v=>typeof v==='string').join(' '));
  if(words(destination).some(w=>!native.includes(w)))return empty('destination-unverified','destination-mismatch',match.name);
  const brands=new Map<string,string>();
  if(Array.isArray(options.brands))for(const b of options.brands)if(clean(b?.code,16)&&clean(b?.name,128))brands.set(b.code,b.name);
  const hotels:HiltonCatalogHotel[]=[],seen=new Set<string>();
  for(const h of options.hotels){
   if(typeof h?.ctyhocn!=='string'||!/^[A-Z0-9]{5,8}$/.test(h.ctyhocn)||seen.has(h.ctyhocn)||!clean(h.name,256)||!clean(h.brandCode,16))return empty('site-changed','catalog-contract');
   seen.add(h.ctyhocn);const parts=[h.address?.addressLine1,h.address?.city,h.address?.state,h.address?.country].filter(v=>clean(v,256));
   hotels.push({code:h.ctyhocn,name:h.name,brand:brands.get(h.brandCode)??h.brandCode,address:parts.join(', '),open:typeof h.display?.open==='boolean'?h.display.open:null,reservationEnabled:typeof h.display?.resEnabled==='boolean'?h.display.resEnabled:null});
  }
  return {status:'ok',resolvedDestination:match.name,hotels,bounded:true};
 }catch{return empty('network-error','request-failed');}
 finally{clearTimeout(timer);removeEventListener('pagehide',onHide);controller.abort();}
 };
 if(!operation)return execute();
 const controller=new AbortController();let done=false,result=empty('pending');
 let state:{key:string;href:string;read:()=>HiltonCatalog;stop:()=>HiltonCatalog};
 const remove=()=>{const value=Object.getOwnPropertyDescriptor(scope,property);if(value&&Object.hasOwn(value,'value')&&value.value===state)delete scope.__personalAssistantHiltonCatalogV1;};
 state={key:operation.key,href:location.href,
  read:()=>{const value=!done&&result.status==='pending'&&progress?{...result,progress}:result;if(done&&value.status==='pending')remove();return value;},
  stop:()=>{controller.abort();remove();return !done&&result.status==='pending'&&progress?{...result,progress}:result;},
 };
 try{Object.defineProperty(scope,property,{value:state,configurable:true});}
 catch{return empty('site-changed','state-contract');}
 void execute(controller).then(value=>{result=value;done=true;},()=>{result=empty('network-error','request-failed');done=true;});
 return state.read();
}
