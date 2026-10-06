import {validIhgPriceQuery,type IhgPriceQuery} from './ihg-price-protocol.js';

export const ihgPublicRouteStatuses=['ready','destination-ambiguous','access-denied','rate-limited','network-error','site-changed','query-unverified'] as const;
export type IhgPublicRouteStatus=typeof ihgPublicRouteStatuses[number];
export const ihgPublicRoutePhases=['input-query','input-document','input-config','destination-request','destination-response-document','destination-response-4xx','destination-response-5xx','destination-response-status','destination-response-length','destination-response-body','destination-response-json','destination-shape','destination-selection','redirect-config','redirect-request','redirect-response-document','redirect-response-4xx','redirect-response-5xx','redirect-response-status','redirect-response-length','redirect-response-body','redirect-response-json','redirect-shape','redirect-proof','ready'] as const;
export type IhgPublicRoutePhase=typeof ihgPublicRoutePhases[number];
export interface IhgPublicRouteResult {status:IhgPublicRouteStatus;phase:IhgPublicRoutePhase;resolvedDestination:string|null;redirectUrl:string|null}

// Kept as a compact, auditable closed table because the same literal must live
// inside the function serialized into Chrome's MAIN world. The contract test
// verifies that the two copies stay byte-for-byte identical.
export const ihgUsStateAliasSpec='AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,DC:District of Columbia';

const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export function validIhgPublicRouteResult(value:unknown,query:IhgPriceQuery):value is IhgPublicRouteResult {
 if(!validIhgPriceQuery(query)||!object(value)||Object.keys(value).sort().join(',')!=='phase,redirectUrl,resolvedDestination,status'||!ihgPublicRouteStatuses.includes(value.status as IhgPublicRouteStatus)||!ihgPublicRoutePhases.includes(value.phase as IhgPublicRoutePhase))return false;
 const destination=value.resolvedDestination,url=value.redirectUrl;
 if(value.status!=='ready')return value.phase!=='ready'&&destination===null&&url===null;
 if(value.phase!=='ready')return false;
 if(typeof destination!=='string'||destination.length<1||destination.length>160||destination.replace(/\s+/g,' ').trim()!==destination||typeof url!=='string'||url.length>4096)return false;
 try{return searchMatches(new URL(url),destination,query);}catch{return false;}
}

function searchMatches(url:URL,destination:string,query:IhgPriceQuery):boolean {
 const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
 const one=(key:string,value:string)=>url.searchParams.getAll(key).length===1&&url.searchParams.get(key)===value;
 const day=(key:string,date:string)=>{const values=url.searchParams.getAll(key);return values.length===1&&/^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!)&&Number(values[0])===Number(date.slice(8));};
 return url.origin==='https://www.ihg.com'&&!url.username&&!url.password&&!url.hash&&url.pathname==='/hotels/us/en/find-hotels/hotel-search'&&url.search.length<=4096&&
  one('qDest',destination)&&day('qCiD',query.checkIn)&&day('qCoD',query.checkOut)&&one('qCiMy',month(query.checkIn))&&one('qCoMy',month(query.checkOut))&&one('qAdlt',String(query.adults))&&one('qRms','1')&&one('qChld','0')&&one('qRtP','6CBARC');
}

// Serialized alone into MAIN. It reads the public client constant and consumes it
// inside this invocation; neither the key, raw bodies nor exception text crosses
// the script boundary. Both provider requests have a budget of exactly one.
export async function ihgDestinationRedirectPage(pinnedHref:string,query:IhgPriceQuery):Promise<IhgPublicRouteResult> {
 type Result=IhgPublicRouteResult;
 let progress:IhgPublicRoutePhase='input-query';
 const fail=(status:IhgPublicRouteStatus):Result=>({status,phase:progress,resolvedDestination:null,redirectUrl:null});
 const safe=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length>0&&value.length<=max&&value.replace(/\s+/g,' ').trim()===value&&!/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:api[_-]?key|token|secret|authorization|password|credential|username)\s*[:=]/i.test(value);
 const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
 const validQuery=()=>query&&typeof query==='object'&&!Array.isArray(query)&&Object.keys(query).sort().join(',')==='adults,checkIn,checkOut,currency,destination,payments'&&safe(query.destination,160)&&date(query.checkIn)&&date(query.checkOut)&&query.checkOut>query.checkIn&&Number.isInteger(query.adults)&&query.adults>=1&&query.adults<=4&&query.currency==='USD'&&Array.isArray(query.payments)&&query.payments.length>=1&&query.payments.length<=3&&query.payments.every(payment=>payment==='cash'||payment==='points'||payment==='cash_points')&&new Set(query.payments).size===query.payments.length;
 const data=(owner:unknown,key:string):unknown=>{if(!owner||typeof owner!=='object'&&typeof owner!=='function')return undefined;const descriptor=Object.getOwnPropertyDescriptor(owner,key);return descriptor&&'value' in descriptor?descriptor.value:undefined;};
 const stateSpec='AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,DC:District of Columbia';
 const stateNames=new Map(stateSpec.split(',').map(entry=>{const separator=entry.indexOf(':');return [entry.slice(0,separator).toLowerCase(),entry.slice(separator+1).toLowerCase()];}));
 const normalizedDestination=(value:string):string|null=>{
  const parts=value.split(',').map(part=>part.replace(/\s+/g,' ').trim().toLowerCase());if(parts.some(part=>!part))return null;
  const countryKey=parts.at(-1)!.replace(/[.\s]/g,''),usCountry=['us','usa','unitedstates','unitedstatesofamerica'].includes(countryKey);
  if(usCountry){parts[parts.length-1]='united states';if(parts.length>=2){const state=stateNames.get(parts[parts.length-2]!);if(state)parts[parts.length-2]=state;}}
  else if(parts.length===2){const state=stateNames.get(parts[1]!);if(state)parts[1]=state;}
  return parts.join(', ');
 };
 // Page configuration is read inside the guarded body (as `input-config`), so a
 // throwing getter or proxy is a finite site-changed result, never a rejection.
 let endpoint:unknown,key:unknown,brand:unknown,language:unknown,country:unknown,locale:unknown;
 const root=document.documentElement;
 const intact=()=>location.href===pinnedHref&&location.origin==='https://www.ihg.com'&&document.documentElement===root;
 const fixedUrl=(path:string)=>{if(endpoint!=='https://apis.ihg.com/'||typeof key!=='string'||key.length<8||key.length>512)return null;const url=new URL(path,endpoint);return url.origin==='https://apis.ihg.com'&&url.pathname===path&&url.search===''?url:null;};
 const read=async(response:Response,prefix:'destination'|'redirect'):Promise<unknown>=>{progress=`${prefix}-response-length` as IhgPublicRoutePhase;const declared=response.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>131072))throw Error('closed');progress=`${prefix}-response-body` as IhgPublicRoutePhase;let body:string;try{body=await response.text();}catch{throw Error('network');}if(body.length>131072)throw Error('closed');progress=`${prefix}-response-json` as IhgPublicRoutePhase;return JSON.parse(body);};
 const refused=(code:number,prefix:'destination'|'redirect'):IhgPublicRouteStatus=>{progress=`${prefix}-response-${code>=400&&code<500?'4xx':code>=500&&code<600?'5xx':'status'}` as IhgPublicRoutePhase;return code===403?'access-denied':code===429?'rate-limited':'site-changed';};
 try{
  if(!validQuery())return fail('site-changed');progress='input-document';if(!intact())return fail('site-changed');progress='input-config';
  const page=data(globalThis,'IHG_Page'),pageData=data(page,'Data');
  endpoint=data(globalThis,'APIGEE_ENDPOINT');key=data(globalThis,'APIGEE_APIKEY_VALUE');
  brand=data(pageData,'brand');language=data(pageData,'language');country=data(pageData,'country');locale=data(pageData,'locale');
  if(!safe(brand,32)||!safe(language,16)||!safe(country,16)||!safe(locale,32))return fail('site-changed');
  const destinationUrl=fixedUrl('/locations/v1/destinations');if(!destinationUrl)return fail('site-changed');
  destinationUrl.searchParams.set('destination',query.destination);destinationUrl.searchParams.set('chainCode',brand);
  progress='destination-request';let response:Response;try{response=await fetch(destinationUrl.href,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',headers:{'x-ihg-api-key':key as string}});}catch{return fail('network-error');}
  progress='destination-response-document';if(!intact())return fail('site-changed');if(!response.ok)return fail(refused(response.status,'destination'));
  let raw:unknown;try{raw=await read(response,'destination');}catch(error){return fail(error instanceof Error&&error.message==='network'?'network-error':'site-changed');}
  progress='destination-shape';if(!Array.isArray(raw)||raw.length<1||raw.length>50)return fail('destination-ambiguous');
  const labels:string[]=[];for(const row of raw){if(!row||typeof row!=='object'||Array.isArray(row))return fail('site-changed');const label=data(row,'clarifiedLocation');if(!safe(label,160))return fail('site-changed');labels.push(label);}
  progress='destination-selection';const normalized=normalizedDestination(query.destination),normalizedLabels=labels.map(label=>normalizedDestination(label));if(normalized===null||normalizedLabels.some(label=>label===null)||new Set(normalizedLabels).size!==normalizedLabels.length)return fail('destination-ambiguous');
  const exact=labels.filter((_,index)=>normalizedLabels[index]===normalized),cities=labels.filter((label,index)=>normalizedLabels[index]!.startsWith(normalized+',')&&!/airport/i.test(label));
  const matches=exact.length===1?exact:cities;if(matches.length!==1)return fail('destination-ambiguous');const resolved=matches[0]!;
  progress='redirect-config';const redirectEndpoint=fixedUrl('/channels/direct/redirect/v1/getRedirect');if(!redirectEndpoint)return fail('site-changed');
  const month=(value:string)=>String(Number(value.slice(5,7))-1).padStart(2,'0')+value.slice(0,4);
  const payload:Record<string,string>={path:'hotelsearchresults',destination:resolved,localeCode:language,regionCode:country,brandCode:brand,checkInDate:String(Number(query.checkIn.slice(8))),checkInMonthYear:month(query.checkIn),checkOutDate:String(Number(query.checkOut.slice(8))),checkOutMonthYear:month(query.checkOut),numberOfAdults:String(query.adults),numberOfChildren:'0',numberOfRooms:'1',rateCode:'6CBARC',qRtP:'6CBARC',corporateNumber:'',_pmid:'',radius:'30',brands:brand.toLowerCase()==='6c'?'ic.ki.vn.in.cp.hi.ex.rs.cv.sb.cw.ul.6c.rc.tc.ma.va.vx.re.sp.ct.nd.ii':'',sortOrder:brand.toLowerCase()==='6c'?'':'BRAND'};
  for(const [name,value] of Object.entries(payload))redirectEndpoint.searchParams.set(name,value);
  progress='redirect-request';try{response=await fetch(redirectEndpoint.href,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',headers:{'x-ihg-api-key':key as string}});}catch{return fail('network-error');}
  progress='redirect-response-document';if(!intact())return fail('site-changed');if(!response.ok)return fail(refused(response.status,'redirect'));
  try{raw=await read(response,'redirect');}catch(error){return fail(error instanceof Error&&error.message==='network'?'network-error':'site-changed');}
  progress='redirect-shape';const redirect=raw&&typeof raw==='object'&&!Array.isArray(raw)?data(raw,'redirectURL'):undefined;if(typeof redirect!=='string'||redirect.length>4096)return fail('site-changed');
  let url:URL;try{url=new URL(redirect);}catch{return fail('site-changed');}
  const one=(name:string,value:string)=>url.searchParams.getAll(name).length===1&&url.searchParams.get(name)===value;
  const day=(name:string,value:string)=>{const values=url.searchParams.getAll(name);return values.length===1&&/^(?:0?[1-9]|[12]\d|3[01])$/.test(values[0]!)&&Number(values[0])===Number(value.slice(8));};
  progress='redirect-proof';if(url.origin!=='https://www.ihg.com'||url.username||url.password||url.hash||url.pathname!=='/hotels/us/en/find-hotels/hotel-search'||url.search.length>4096||!one('qDest',resolved)||!day('qCiD',query.checkIn)||!day('qCoD',query.checkOut)||!one('qCiMy',month(query.checkIn))||!one('qCoMy',month(query.checkOut))||!one('qAdlt',String(query.adults))||!one('qRms','1')||!one('qChld','0')||!one('qRtP','6CBARC'))return fail('query-unverified');
  return {status:'ready',phase:'ready',resolvedDestination:resolved,redirectUrl:url.href};
 }catch{return fail('site-changed');}
}
