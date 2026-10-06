import type {IhgNativeOffersScope,IhgRequestContractSnapshot} from './ihg-request-contract-protocol.js';
import type {IhgSearchFormQuery} from './ihg-search-page.js';

/** Serialized alone: returns the pinned observer's closed native offers scope. */
export function ihgRequestContractScope(nonce:string,pinnedHref:string):IhgNativeOffersScope|null {
 try{
  if(window!==window.top||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||typeof pinnedHref!=='string'||location.href!==pinnedHref||location.origin!=='https://www.ihg.com')return null;
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'__personalAssistantIhgRequestContractV1'),slot=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value as {nonce?:unknown;scope?:unknown}|undefined:undefined;
  return slot&&slot.nonce===nonce&&typeof slot.scope==='function'?(slot.scope as ()=>IhgNativeOffersScope)():null;
 }catch{return null;}
}

/**
 * Developer-only MAIN-world request-shape observer. It keeps request values in
 * the page closure and returns only closed classes and counts. The function is
 * serialized by chrome.scripting.executeScript, so every helper is local.
 */
export function ihgRequestContractObserver(action:'begin'|'read'|'stop',nonce:string,pinnedHref:string,query:IhgSearchFormQuery,resolvedDestination:string):IhgRequestContractSnapshot|null {
 try{
  if(window!==window.top||typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||typeof pinnedHref!=='string'||pinnedHref.length>8192||location.href!==pinnedHref||location.origin!=='https://www.ihg.com')return null;
  const pinned=new URL(pinnedHref);if(pinned.username||pinned.password||pinned.origin!=='https://www.ihg.com')return null;
  const q=query as unknown as Record<string,unknown>,date=(value:unknown)=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(Date.parse(value)).toISOString().slice(0,10)===value;
  if(!q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).sort().join(',')!=='adults,checkIn,checkOut,children,currency,destination,rooms'||typeof q.destination!=='string'||q.destination.length<1||q.destination.length>75||q.destination.replace(/\s+/g,' ').trim()!==q.destination||/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(q.destination)||!date(q.checkIn)||!date(q.checkOut)||String(q.checkOut)<=String(q.checkIn)||(Date.parse(String(q.checkOut))-Date.parse(String(q.checkIn)))/86400000>365||!Number.isSafeInteger(q.adults)||Number(q.adults)<1||Number(q.adults)>4||!(q.rooms===1||q.rooms===2&&q.adults===3)||q.children!==0||q.currency!=='USD')return null;
  if(typeof resolvedDestination!=='string'||resolvedDestination.length<1||resolvedDestination.length>160||resolvedDestination.replace(/\s+/g,' ').trim()!==resolvedDestination||/[\x00-\x1f\x7f<>]|https?:|@|\d{7,}|(?:password|credential|token|secret|username)\s*[:=]/i.test(resolvedDestination))return null;
  type Snapshot=IhgRequestContractSnapshot;type Endpoint='hotel-info'|'offers';type Verdict=Snapshot['observations'][number];
  type Slot={nonce:string;read:()=>Snapshot;stop:()=>void;scope:()=>IhgNativeOffersScope};
  const globalScope=globalThis as unknown as Record<string,unknown>,key='__personalAssistantIhgRequestContractV1';
  const descriptor=Object.getOwnPropertyDescriptor(globalScope,key),slot=descriptor&&Object.hasOwn(descriptor,'value')?descriptor.value as Slot|undefined:undefined;
  if(action==='read'||action==='stop'){
   if(!slot||slot.nonce!==nonce||typeof slot.read!=='function'||typeof slot.stop!=='function')return null;
   if(action==='stop')slot.stop();return slot.read();
  }
  if(action!=='begin'||descriptor&&!descriptor.configurable)return null;
  if(slot){const prior=slot.read();if(prior.state==='watching')return slot.nonce===nonce?prior:null;}
  const empty=(endpoint:Endpoint):Verdict=>({endpoint,observed:false,duplicate:false,malformed:false,redirected:false,responseStatusClass:'pending',method:'OTHER',originClass:null,credentialsMode:'unknown',fields:{queryDerived:0,constantEnum:0,catalogCode:0,opaque:0,absent:0},headers:{standard:0,pageConstant:0,sessionToken:0,unknown:0},graphql:{operationName:'absent',document:'absent',persistedHash:'absent'},fieldInventory:{allowlisted:[],safeOther:[],otherCount:0},headerInventory:{allowlisted:[],safeOther:[],otherCount:0},catalogChain:'not-required',unexpectedFieldCount:0,unexpectedHeaderCount:0,queryDerivable:false,authClass:'none',admitted:false});
  const snapshot:Snapshot={state:'watching',observations:[empty('hotel-info'),empty('offers')],unexpectedMatchingRequests:0,closed:false};
  // Native offers scope: tallies of numeric relations only. Raw bodies, amounts and
  // codes stay in this closure; the first offers request/response is the only input.
  const scope:IhgNativeOffersScope={request:{state:'absent',products:'0',quantity:{one:0,two:0,other:0},adults:{matchesInput:0,matchesInputTimesRooms:0,other:0},children:'absent'},
   response:{state:'pending',hotels:'0',offers:0,truncated:false,rewardSkipped:0,quantity:{one:0,two:0,other:0,absent:0},adults:{matchesInput:0,matchesInputTimesRooms:0,other:0,absent:0},frequency:{perNight:0,other:0,absent:0},method:{perProduct:0,other:0,absent:0},
    stay:{averageTimesNights:0,averageTimesNightsTimesRooms:0,other:0,absent:0},taxDifference:{nights:0,nightsTimesRooms:0,other:0,absent:0},totalRateKeys:{allowlisted:[],otherCount:0}}};
  let scopeRequestSeen=false,scopeResponseSeen=false;
  const own=(value:unknown,name:string):unknown=>{if(!value||typeof value!=='object')return undefined;const found=Object.getOwnPropertyDescriptor(value,name);return found&&Object.hasOwn(found,'value')?found.value:undefined;};
  const roomsInput=Number(q.rooms),adultsInput=Number(q.adults),nightCount=(Date.parse(String(q.checkOut))-Date.parse(String(q.checkIn)))/86400000;
  const relation=(count:number|null):'matchesInput'|'matchesInputTimesRooms'|'other'=>count===adultsInput?'matchesInput':count===adultsInput*roomsInput&&roomsInput>1?'matchesInputTimesRooms':'other';
  const scopeRequest=(raw:unknown)=>{
   if(scopeRequestSeen)return;scopeRequestSeen=true;const request=scope.request;
   let body:unknown;try{if(typeof raw!=='string'||new TextEncoder().encode(raw).byteLength>16384)throw Error();body=JSON.parse(raw);}catch{request.state='unparsed';return;}
   const products=own(body,'products');if(!Array.isArray(products)||products.length>16){request.state='unparsed';return;}
   request.state='parsed';request.products=products.length===0?'0':products.length===1?'1':products.length===2?'2':'3+';
   for(const product of products.slice(0,8)){
    const quantity=own(product,'quantity');request.quantity[quantity===1?'one':quantity===2?'two':'other']++;
    const counts=own(product,'guestCounts');let adults:number|null=null;
    if(Array.isArray(counts))for(const row of counts.slice(0,8)){const code=own(row,'otaCode'),count=own(row,'count');if(typeof count!=='number'||!Number.isSafeInteger(count)||count<0)continue;if(code==='AQC10')adults=(adults??0)+count;else if(code==='AQC8')request.children=count>0?'nonzero':request.children==='nonzero'?'nonzero':'zero';}
    request.adults[relation(adults)]++;
   }
  };
  const amount=(value:unknown):number|null=>{const n=typeof value==='number'?value:typeof value==='string'&&/^\d{1,9}(?:\.\d{1,4})?$/.test(value)?Number(value):NaN;return Number.isFinite(n)&&n>=0&&n<=1e9?n:null;};
  const scopeResponse=(value:unknown)=>{
   const response=scope.response,hotels=own(value,'hotels');if(!Array.isArray(hotels)||hotels.length>200){response.state='failed';return;}
   response.hotels=hotels.length===0?'0':hotels.length===1?'1':'2+';
   const offers:unknown[]=[];for(const hotel of hotels.slice(0,20)){const list=own(own(hotel,'rateDetails'),'offers');if(Array.isArray(list))for(const offer of list.slice(0,200)){if(own(offer,'rewardNights')!==undefined){response.rewardSkipped=Math.min(256,response.rewardSkipped+1);continue;}offers.push(offer);}}
   response.truncated=offers.length>20;const tolerance=0.02*nightCount*roomsInput,near=(a:number,b:number)=>Math.abs(a-b)<=tolerance;
   for(const offer of offers.slice(0,20)){
    response.offers++;const uses=own(offer,'productUses'),main=Array.isArray(uses)?uses.slice(0,40).filter(use=>own(use,'isMainProduct')===true):[],use=main.length===1?main[0]:undefined;
    const quantity=own(use,'quantity');response.quantity[use===undefined||quantity===undefined?'absent':quantity===1?'one':quantity===2?'two':'other']++;
    const guests=own(use,'guestCounts');if(!Array.isArray(guests))response.adults.absent++;else{let adults=0;for(const guest of guests.slice(0,20)){const count=own(guest,'count');if(own(guest,'guestType')==='ADULT'&&typeof count==='number'&&Number.isSafeInteger(count))adults+=count;}response.adults[relation(adults)]++;}
    const rates=own(use,'rates'),frequency=own(rates,'pricingFrequency'),method=own(rates,'pricingMethod');
    response.frequency[frequency===undefined?'absent':frequency==='PER_NIGHT'?'perNight':'other']++;response.method[method===undefined?'absent':method==='PER_PRODUCT'?'perProduct':'other']++;
    const total=own(offer,'totalRate'),average=own(total,'average'),stay=amount(own(total,'amountAfterTax')),averageAfter=amount(own(average,'amountAfterTax')),averageBase=amount(own(average,'baseAmount'));
    if(total&&typeof total==='object'&&!Array.isArray(total))for(const name of Object.keys(total).slice(0,64)){if((['amountAfterTax','amountBeforeTax','average','baseAmount','feeTaxSubTotals','totalAmount','totalAmountAfterTax'] as string[]).includes(name)){if(!response.totalRateKeys.allowlisted.includes(name))response.totalRateKeys.allowlisted.push(name);}else response.totalRateKeys.otherCount=Math.min(256,response.totalRateKeys.otherCount+1);}
    response.stay[stay===null||averageAfter===null?'absent':near(stay,averageAfter*nightCount)?'averageTimesNights':near(stay,averageAfter*nightCount*roomsInput)?'averageTimesNightsTimesRooms':'other']++;
    const subtotals=own(total,'feeTaxSubTotals');let taxes:number|null=null;
    if(Array.isArray(subtotals))for(const row of subtotals.slice(0,80)){if(own(row,'otaCodeType')!=='TAX')continue;const value=amount(own(row,'amount'));if(value===null){taxes=null;break;}taxes=(taxes??0)+value;}
    const difference=averageAfter!==null&&averageBase!==null?(averageAfter-averageBase)*nightCount:null;
    response.taxDifference[taxes===null||difference===null?'absent':near(taxes,difference)?'nights':near(taxes,difference*roomsInput)?'nightsTimesRooms':'other']++;
   }
   response.totalRateKeys.allowlisted.sort();response.state='projected';
  };
  const projectOffersText=(text:string)=>{if(scopeResponseSeen)return;scopeResponseSeen=true;if(new TextEncoder().encode(text).byteLength>2097152){scope.response.state='too-large';return;}try{scopeResponse(JSON.parse(text));}catch{scope.response.state='failed';}if(scope.response.state!=='projected')scope.response={...scope.response,hotels:'0',offers:0,truncated:false,rewardSkipped:0,quantity:{one:0,two:0,other:0,absent:0},adults:{matchesInput:0,matchesInputTimesRooms:0,other:0,absent:0},frequency:{perNight:0,other:0,absent:0},method:{perProduct:0,other:0,absent:0},stay:{averageTimesNights:0,averageTimesNightsTimesRooms:0,other:0,absent:0},taxDifference:{nights:0,nightsTimesRooms:0,other:0,absent:0},totalRateKeys:{allowlisted:[],otherCount:0}};};
  const projectFetchOffers=async(response:Response)=>{let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;try{if(Number(response.headers.get('content-length')??'0')>2097152){scopeResponseSeen=true;scope.response.state='too-large';return;}reader=response.clone().body?.getReader();if(!reader)throw Error();const chunks:Uint8Array[]=[];let total=0;for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>2097152){scopeResponseSeen=true;scope.response.state='too-large';await reader.cancel();return;}chunks.push(part.value);}const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}projectOffersText(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{if(!scopeResponseSeen){scopeResponseSeen=true;scope.response.state='failed';}try{await reader?.cancel();}catch{}}};
  let stopped=false,lifetime:ReturnType<typeof setTimeout>|undefined;
  const originalFetch=window.fetch,xhr=XMLHttpRequest.prototype,originalOpen=xhr.open,originalSend=xhr.send,originalSet=xhr.setRequestHeader;
  const xhrRows=new WeakMap<XMLHttpRequest,{url:string;method:string;headers:[string,string][]}>();
  const clone=()=>JSON.parse(JSON.stringify(snapshot)) as Snapshot;
  const cap=(value:number)=>Math.max(0,Math.min(256,Math.floor(value)));
  // The exact host-validated request is the only source of query-derived
  // equality canaries. Existing page/form values are deliberately ignored.
  const checkIn=new Date(String(q.checkIn)+'T00:00:00Z'),checkOut=new Date(String(q.checkOut)+'T00:00:00Z'),nights=String((checkOut.getTime()-checkIn.getTime())/86400000);
  const dateParts=(value:Date)=>[String(value.getUTCFullYear()),String(value.getUTCMonth()+1),String(value.getUTCMonth()+1).padStart(2,'0'),String(value.getUTCDate()),String(value.getUTCDate()).padStart(2,'0'),String(value.getUTCMonth()+1).padStart(2,'0')+String(value.getUTCFullYear())];
  const allowedValues=new Set<string>([String(q.destination),resolvedDestination,String(q.checkIn),String(q.checkOut),String(q.adults),String(q.rooms),String(q.children),String(q.currency),nights,...dateParts(checkIn),...dateParts(checkOut)]),canaryValues=[String(q.destination),resolvedDestination,String(q.checkIn),String(q.checkOut)];
  const userCanary=(value:string):boolean=>{for(const candidate of canaryValues)if(candidate.length>=2&&value.includes(candidate))return true;return false;};
  const fieldNames=new Set(['destination','qDest','checkIn','checkOut','startDate','endDate','arrivalDate','departureDate','adults','children','rooms','currency','locale','language','month','year','day','nights','variables','extensions','hotelCode','hotelCodes','hotelMnemonic','hotelMnemonics','catalogCode','products','guestCounts','otaCode','count']);
  const catalogFieldNames=new Set(['hotelCode','hotelCodes','hotelMnemonic','hotelMnemonics','catalogCode']);
  const headerNames=new Set(['x-ihg-api-key','ihg-api-key','x-client-id','x-ihg-client-id','authorization','proxy-authorization','cookie']);
  const inventory=(target:{allowlisted:string[];safeOther:string[];otherCount:number},name:string,allowlist:Set<string>,safe:RegExp|null=null)=>{if(allowlist.has(name)){if(!target.allowlisted.includes(name))target.allowlisted.push(name);}else if(safe?.test(name)&&!userCanary(name)){if(!target.safeOther.includes(name)){if(target.safeOther.length<32)target.safeOther.push(name);else target.otherCount=cap(target.otherCount+1);}}else target.otherCount=cap(target.otherCount+1);};
  const pageConstant=(name:string,value:string)=>{const meta=document.querySelector(`meta[name="${name}"]`) as HTMLMetaElement|null;return !!meta&&meta.content===value&&value.length>0&&value.length<=512;};
  const selected=(raw:string):{endpoint:Endpoint;originClass:'same-origin'|'same-site-cross-origin';url:URL}|null=>{
   if(raw.length>16384)return null;let url:URL;try{url=new URL(raw,location.href);}catch{return null;}
   if(url.protocol!=='https:'||url.port||url.username||url.password||!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*ihg\.com$/.test(url.hostname))return null;
   const endpoint=url.pathname==='/graphql/v1/hotels'?'hotel-info':url.pathname==='/availability/v3/hotels/offers'?'offers':null;
   return endpoint?{endpoint,originClass:url.origin===location.origin?'same-origin':'same-site-cross-origin',url}:null;
  };
  const method=(value:unknown):'GET'|'POST'|'OTHER'=>typeof value==='string'&&value.toUpperCase()==='GET'?'GET':typeof value==='string'&&value.toUpperCase()==='POST'?'POST':'OTHER';
  const credentials=(value:unknown):Verdict['credentialsMode']=>value==='omit'||value==='same-origin'||value==='include'?value:'unknown';
  const constant=(value:unknown):boolean=>typeof value==='boolean'||typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=32||typeof value==='string'&&(value==='USD'||/^(?:0|[1-9]|[12]\d|3[0-2])$/.test(value)||/^[a-z]{2}(?:-[A-Z]{2})?$/.test(value)||/^(?:true|false)$/i.test(value)||/^[A-Z]{2}$/.test(value)||/^(?:AQC8|AQC10)$/.test(value));
  const derived=(value:unknown):boolean=>typeof value==='string'&&allowedValues.has(value)||typeof value==='number'&&allowedValues.has(String(value));
  const requestCatalog=[new Set<string>(),new Set<string>()],catalogCodes=new Set<string>();let catalogProjection:'pending'|'ready'|'failed'='pending';
  const classifyField=(row:Verdict,name:string,value:unknown)=>{inventory(row.fieldInventory,name,fieldNames,/^[A-Za-z][A-Za-z0-9_]{0,63}$/);if(derived(value))row.fields.queryDerived++;else if(constant(value))row.fields.constantEnum++;else if(row.endpoint==='offers'&&catalogFieldNames.has(name)&&typeof value==='string'&&/^[A-Z0-9]{5}$/.test(value)){row.fields.catalogCode++;requestCatalog[1]!.add(value);}else row.fields.opaque++;};
  const walk=(row:Verdict,value:unknown,depth=0,parent=''):void=>{
   if(depth>6){row.fields.opaque++;return;}
   if(value===null){row.fields.absent++;return;}
   if(Array.isArray(value)){if(value.length>64){row.fields.opaque++;return;}for(const item of value)walk(row,item,depth+1,parent);return;}
   if(typeof value==='object'){
    const entries=Object.entries(value as Record<string,unknown>);if(entries.length>64){row.fields.opaque++;return;}
    for(const [name,item] of entries){
     if(name==='operationName'){const ok=typeof item==='string'&&item.length>0&&item.length<=128&&!userCanary(item);row.graphql.operationName=ok?'constant-enum':'opaque';if(!ok)row.fields.opaque++;continue;}
     if(name==='query'){const ok=typeof item==='string'&&new TextEncoder().encode(item).byteLength<=8192&&!userCanary(item);row.graphql.document=ok?'constant-enum':'opaque';if(!ok)row.fields.opaque++;continue;}
     if(name==='sha256Hash'){const ok=typeof item==='string'&&/^[a-f0-9]{64}$/.test(item)&&!userCanary(item);row.graphql.persistedHash=ok?'constant-enum':'opaque';if(!ok)row.fields.opaque++;continue;}
     inventory(row.fieldInventory,name,fieldNames,/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
     walk(row,item,depth+1,name);
    }return;
   }
   classifyField(row,parent,value);
  };
  const standardHeaders=new Set(['accept','accept-language','content-type','cache-control','pragma']);
  const classifyHeaders=(row:Verdict,headers:[string,string][])=>{
   if(headers.length>64){row.headers.unknown++;row.unexpectedHeaderCount++;return;}
   for(const [rawName,value] of headers){const name=rawName.toLowerCase();if(!standardHeaders.has(name))inventory(row.headerInventory,name,headerNames,/^[a-z][a-z0-9-]{0,63}$/);
    if(name==='authorization'||name==='proxy-authorization'||name.includes('session')||name.includes('token')||name==='cookie'){row.headers.sessionToken++;continue;}
    if(standardHeaders.has(name)){row.headers.standard++;continue;}
    if(pageConstant(name,value)){row.headers.pageConstant++;continue;}
    row.headers.unknown++;row.unexpectedHeaderCount++;
   }
  };
  const headerPairs=(value:HeadersInit|undefined):[string,string][]=>{try{return value===undefined?[]:Array.from(new Headers(value).entries()).slice(0,65);}catch{return [['','']];}};
  const body=(row:Verdict,value:unknown,contentType:string)=>{
   if(value===undefined||value===null){row.fields.absent++;return;}
   if(value instanceof URLSearchParams){if([...value].length>64){row.fields.opaque++;return;}for(const [name,field] of value)classifyField(row,name,field);return;}
   if(typeof value!=='string'||new TextEncoder().encode(value).byteLength>16384){row.fields.opaque++;row.malformed=true;return;}
   try{
    if(contentType.includes('application/json')){walk(row,JSON.parse(value));return;}
    if(contentType.includes('application/x-www-form-urlencoded')){const params=new URLSearchParams(value);if([...params].length>64){row.fields.opaque++;return;}for(const [name,field] of params)classifyField(row,name,field);return;}
    row.fields.opaque++;
   }catch{row.fields.opaque++;row.malformed=true;}
  };
  const recomputeOne=(row:Verdict)=>{
   if(row.endpoint==='offers')row.catalogChain=row.fields.catalogCode===0?'not-required':catalogProjection==='pending'?'pending':catalogProjection==='ready'&&snapshot.observations[0]!.admitted&&[...requestCatalog[1]!].every(code=>catalogCodes.has(code))?'matched':'unmatched';
   row.unexpectedFieldCount=cap(row.fields.opaque+row.fieldInventory.safeOther.length+row.fieldInventory.otherCount);
   row.unexpectedHeaderCount=cap(row.headers.sessionToken+row.headers.unknown);
   const cookie=row.credentialsMode==='include'||row.credentialsMode==='same-origin'&&row.originClass==='same-origin',page=row.headers.pageConstant>0;
   row.authClass=row.headers.sessionToken>0?'session-token':row.headers.unknown>0?'unknown':cookie&&page?'cookie-page-constant':cookie?'cookie':page?'page-constant':'none';
   row.queryDerivable=row.observed&&!row.duplicate&&!row.malformed&&!row.redirected&&row.responseStatusClass==='2xx'&&row.method!=='OTHER'&&row.originClass!==null&&row.credentialsMode!=='unknown'&&row.fields.opaque===0&&!['pending','unmatched'].includes(row.catalogChain)&&row.headers.sessionToken===0&&row.headers.unknown===0&&row.unexpectedFieldCount===0&&row.unexpectedHeaderCount===0;
   row.admitted=row.observed&&row.responseStatusClass==='2xx'&&row.queryDerivable&&['cookie','page-constant','cookie-page-constant'].includes(row.authClass);
   snapshot.closed=snapshot.unexpectedMatchingRequests>0||snapshot.observations.some(found=>found.duplicate||found.malformed||found.redirected||found.fields.opaque>0||found.headers.sessionToken>0||found.headers.unknown>0);
  };
  const recompute=(row:Verdict)=>{recomputeOne(row);if(row.endpoint==='hotel-info'&&snapshot.observations[1]!.fields.catalogCode>0)recomputeOne(snapshot.observations[1]!);};
  const object=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
  const projectCatalog=(value:unknown):boolean=>{const hotels=object(object(object(value)?.data)?.getHotels)?.hotelInfo;if(!Array.isArray(hotels)||hotels.length>5000)return false;const next=new Set<string>();for(const item of hotels){const code=object(item)?.hotelCode;if(typeof code==='string'&&/^[A-Z0-9]{5}$/.test(code))next.add(code);}catalogCodes.clear();for(const code of next)catalogCodes.add(code);return true;};
  const projectFetchCatalog=async(response:Response)=>{let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;try{const length=Number(response.headers.get('content-length')??'0');if(length>2097152)throw Error();const copy=response.clone();reader=copy.body?.getReader();if(!reader)throw Error();const chunks:Uint8Array[]=[];let total=0;for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>2097152)throw Error();chunks.push(part.value);}const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}catalogProjection=projectCatalog(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))?'ready':'failed';}catch{catalogProjection='failed';try{await reader?.cancel();}catch{}}finally{recompute(snapshot.observations[0]!);}};
  const observe=(target:ReturnType<typeof selected>,verb:unknown,mode:unknown,headers:[string,string][],rawBody:unknown)=>{
   if(stopped||!target)return;const row=snapshot.observations[target.endpoint==='hotel-info'?0:1]!;
   if(row.observed){row.duplicate=true;snapshot.unexpectedMatchingRequests=cap(snapshot.unexpectedMatchingRequests+1);recompute(row);return;}
   row.observed=true;row.method=method(verb);row.originClass=target.originClass;row.credentialsMode=credentials(mode);
   for(const [name,value] of target.url.searchParams)classifyField(row,name,value);
   classifyHeaders(row,headers);const contentType=headers.find(([name])=>name.toLowerCase()==='content-type')?.[1].toLowerCase()??'';body(row,rawBody,contentType);recompute(row);
   if(target.endpoint==='offers')scopeRequest(rawBody);
  };
  const offersStatus=(status:number,redirected:boolean)=>{if(scopeResponseSeen)return false;if(status<200||status>=300||redirected){scopeResponseSeen=true;scope.response.state=redirected?'failed':'non-2xx';return false;}return true;};
  const fetchWrapped:typeof fetch=function(this:unknown,input,init){
   let row:Verdict|undefined,target:ReturnType<typeof selected>=null;
   try{const request=input instanceof Request?input:null;target=selected(typeof input==='string'?input:input instanceof URL?input.href:request?request.url:'');
    const headers=headerPairs(init?.headers??request?.headers),mode=init?.credentials??request?.credentials??'same-origin',rawBody=init?.body;
    // A preconstructed Request body cannot be read without disturbing the site.
    observe(target,init?.method??request?.method??'GET',mode,headers,request&&init?.body===undefined?Symbol():rawBody);
    if(target)row=snapshot.observations[target.endpoint==='hotel-info'?0:1];
   }catch{}
   const pending=Reflect.apply(originalFetch,this,[input,init]);
   if(row&&target)void pending.then(response=>{try{row!.responseStatusClass=response.status>=200&&response.status<300?'2xx':response.status>=300&&response.status<400?'3xx':response.status>=400&&response.status<500?'4xx':response.status>=500&&response.status<600?'5xx':'failed';const final=selected(response.url);if(response.redirected||!final||final.endpoint!==target!.endpoint||final.originClass!==target!.originClass)row!.redirected=true;recompute(row!);if(target!.endpoint==='hotel-info'&&row!.responseStatusClass==='2xx'&&!row!.redirected)void projectFetchCatalog(response);else if(target!.endpoint==='hotel-info'){catalogProjection='failed';recompute(row!);}if(target!.endpoint==='offers'&&offersStatus(response.status,row!.redirected))void projectFetchOffers(response);}catch{row!.responseStatusClass='failed';row!.redirected=true;if(target!.endpoint==='hotel-info')catalogProjection='failed';if(target!.endpoint==='offers'&&!scopeResponseSeen){scopeResponseSeen=true;scope.response.state='failed';}recompute(row!);}},()=>{row!.responseStatusClass='failed';if(target!.endpoint==='hotel-info')catalogProjection='failed';if(target!.endpoint==='offers'&&!scopeResponseSeen){scopeResponseSeen=true;scope.response.state='failed';}recompute(row!);}).catch(()=>{});
   return pending;
  };
  const openWrapped=function(this:XMLHttpRequest,verb:string,url:string|URL,...rest:unknown[]){xhrRows.set(this,{url:typeof url==='string'?url:url.href,method:verb,headers:[]});return Reflect.apply(originalOpen,this,[verb,url,...rest]);} as typeof xhr.open;
  const setWrapped=function(this:XMLHttpRequest,name:string,value:string){const found=xhrRows.get(this);if(found&&found.headers.length<65)found.headers.push([name,value]);return Reflect.apply(originalSet,this,[name,value]);} as typeof xhr.setRequestHeader;
  const sendWrapped=function(this:XMLHttpRequest,value?:Document|XMLHttpRequestBodyInit|null){const found=xhrRows.get(this),target=found?selected(found.url):null;if(found)observe(target,found.method,this.withCredentials?'include':'same-origin',found.headers,value);if(target){const row=snapshot.observations[target.endpoint==='hotel-info'?0:1]!;this.addEventListener('loadend',()=>{try{row.responseStatusClass=this.status>=200&&this.status<300?'2xx':this.status>=300&&this.status<400?'3xx':this.status>=400&&this.status<500?'4xx':this.status>=500&&this.status<600?'5xx':'failed';const final=selected(this.responseURL);if(!final||final.endpoint!==target.endpoint||final.originClass!==target.originClass)row.redirected=true;}catch{row.responseStatusClass='failed';row.redirected=true;}if(target.endpoint==='hotel-info'){catalogProjection='failed';if(row.responseStatusClass==='2xx'&&!row.redirected&&(!this.responseType||this.responseType==='text')&&typeof this.responseText==='string'&&new TextEncoder().encode(this.responseText).byteLength<=2097152)try{catalogProjection=projectCatalog(JSON.parse(this.responseText))?'ready':'failed';}catch{catalogProjection='failed';}}
     if(target.endpoint==='offers'&&offersStatus(this.status,row.redirected)){if((!this.responseType||this.responseType==='text')&&typeof this.responseText==='string')projectOffersText(this.responseText);else{scopeResponseSeen=true;scope.response.state='failed';}}recompute(row);},{once:true});}return Reflect.apply(originalSend,this,[value]);} as typeof xhr.send;
  const stop=()=>{if(stopped)return;stopped=true;snapshot.state='stopped';if(lifetime!==undefined)clearTimeout(lifetime);if(window.fetch===fetchWrapped)window.fetch=originalFetch;if(xhr.open===openWrapped)xhr.open=originalOpen;if(xhr.setRequestHeader===setWrapped)xhr.setRequestHeader=originalSet;if(xhr.send===sendWrapped)xhr.send=originalSend;window.removeEventListener('pagehide',stop);for(const row of snapshot.observations)recompute(row);};
  try{window.fetch=fetchWrapped;xhr.open=openWrapped;xhr.setRequestHeader=setWrapped;xhr.send=sendWrapped;if(window.fetch!==fetchWrapped||xhr.open!==openWrapped||xhr.setRequestHeader!==setWrapped||xhr.send!==sendWrapped)throw Error();Object.defineProperty(globalScope,key,{value:{nonce,read:clone,stop,scope:()=>JSON.parse(JSON.stringify(scope))},configurable:true});window.addEventListener('pagehide',stop,{once:true});lifetime=setTimeout(stop,60000);return clone();}catch{stop();return null;}
 }catch{return null;}
}
