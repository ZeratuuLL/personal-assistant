// United flight-response projection, run locally over response bodies that the
// generic network recorder captured (g0-contract.md section 3). It replaces the
// MAIN-world fetch wrapper the extension used to install: the same bounded,
// value-free projection of the same two endpoints, applied to the recorded body.
// Nothing here touches a browser; the result needs independent validation
// (selection.ts) before any use.
export const unitedAuxiliaryEvents=['columns','filters','cartInfo','airports','carriers','equipments','cabinCodes','flags','teasers','specialPricingInfo'] as const;
export type UnitedAuxiliaryEvent=typeof unitedAuxiliaryEvents[number];
export const unitedSchemaFields=["farefamilies","farefamilies.item","farefamilies.name","farefamilies.duplicate","farefamilies.repeated","flight.products","flight.product","flight.productCount","flight.productDepth","flight.fareFamily","flight.isNestedHidden","flight.cabinGroupId","flight.prices","flight.price","flight.pricingType","flight.currency","flight.amount","flight.nestedProducts"] as const;
export const unitedSchemaKinds=['undefined','null','array','object','string','number','boolean','other'] as const;
export interface UnitedSchemaIssue {field:typeof unitedSchemaFields[number];kind:typeof unitedSchemaKinds[number]}
export const unitedUnhandledEvents=["postNestedFlightUpdateFilter","latestNestedQueryParams","searchDatesUpdated","updateNestedSelectedFlight","fetchSelectedFlightsSuccess","setFilterSelectedConnections","setFilterFareType","setSelectedDuration","setSelectedPrice","setFilterSelectedAircrafts","setFilterSelectedDepartureAirports","setFilterSelectedArrivalAirports","setFilterUpgradeOption","clearNestedFsrSelectedFilters","getFareColumns","resetNestedQueryParams","nestedFSRSearchUpdated","postNestedFilterUpdate","showFlights","maxFlights","setFlightLoadingState","resetMeta","setSearchTripsParams","setLocationSearch","setQuickFilterInteracted","outside-registry","invalid-type"] as const;
export type UnitedUnhandledEvent=typeof unitedUnhandledEvents[number];
export const unitedCandidateReasons=['build','stop-info','connections','money-and-miles','product-context','price-component','unavailable','unknown-product','product-group','segments','currency','amount','fare-coverage'] as const;
export type UnitedCandidateReason=typeof unitedCandidateReasons[number];
export type ObservationState='pending'|'complete'|'incomplete'|'oversize'|'http-error'|'unsupported-wire'|'malformed'|'meta-invalid'|'flight-invalid'|'fares-invalid'|'progress-invalid'|'unknown-event'|'provider-error';
export interface ObservedLeg {origin:string;destination:string;departDate:string}
export interface ObservedMeta extends ObservedLeg {tripNumber:number;tripSummary:ObservedLeg[]}
export interface ObservedSegment {origin:string;destination:string;departure:string;arrival:string;originOffset:number;destinationOffset:number;minutes:number;flightNumber:string;operator:string|null}
export interface ObservedProduct {family:string;hidden:boolean;group:boolean;prices:{type:string;currency:string|null;amount:number}[];nested:ObservedProduct[]}
export interface ObservedFlight {ineligible:UnitedCandidateReason[];segments:ObservedSegment[];minutes:number;products:ObservedProduct[]}
export interface ObservedResponse {buildMatched:boolean;ignoredEvents:UnitedUnhandledEvent[];ignoredCount:number;state:ObservationState;wire:'sse'|'ndjson'|'unknown';events:number;auxiliary:UnitedAuxiliaryEvent[];schemaIssues:UnitedSchemaIssue[];unhandledEvent:UnitedUnhandledEvent|null;meta:ObservedMeta|null;families:string[];completed:string[];flights:ObservedFlight[]}
export interface UnitedObservation {requests:number;responses:ObservedResponse[]}

/** The two flight-stream endpoints, outbound and return, and their policy observe rules. */
export const unitedFlightPaths=['/api/flight/FetchSSENestedFlights','/api/flight/SelectAndFetchSSENestedFlights'] as const;
export const unitedFlightRules=['flights.fetch','flights.select-fetch'] as const;
/** The deployed bundle the projection was written against, as script sources. */
export const unitedBuildScripts=['https://www.united.com/main.13abc244ae654c5d84e3.js','https://www.united.com/runtime.a70473fcd79962e34b8d.js'] as const;
export const unitedBuildMatches=(sources:readonly string[]):boolean=>unitedBuildScripts.every(name=>sources.includes(name));
/** The old in-page bound on one stream; the recorder's own body bound is smaller. */
export const unitedStreamBytes=8*1024*1024;

const auxiliaryEvents:readonly string[]=unitedAuxiliaryEvents;
const unhandledKnownEvents:readonly string[]=unitedUnhandledEvents.slice(0,-2);
class Failure extends Error {constructor(readonly state:ObservationState){super(state);}}
const fail=(reason:ObservationState):never=>{throw new Failure(reason);};
const object=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:fail('malformed');
const list=(v:unknown,max:number,min=0):unknown[]=>Array.isArray(v)&&v.length>=min&&v.length<=max?v:fail('malformed');
const text=(v:unknown,pattern=/^[^\x00-\x1f\x7f-\x9f]{1,160}$/):string=>typeof v==='string'&&pattern.test(v)?v:fail('malformed');
const number=(v:unknown,min=0,max=10000000):number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:fail('malformed');
const integer=(v:unknown,min:number,max:number)=>{const n=number(v,min,max);return Number.isInteger(n)?n:fail('malformed');};
const airport=(v:unknown)=>text(v,/^[A-Z]{3}$/);
const date=(v:unknown)=>{const s=text(v,/^\d{4}-\d{2}-\d{2}$/);return Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s?s:fail('malformed');};
const timestamp=(v:unknown)=>{const s=text(v,/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d$/);date(s.slice(0,10));return s;};
const offset=(v:unknown)=>{const n=number(v,-12,14);return Number.isInteger(n*60)?n:fail('malformed');};
const leg=(v:unknown):ObservedLeg=>{const o=object(v);return {origin:airport(o.origin),destination:airport(o.destination),departDate:date(o.departDate)};};
const segment=(v:unknown):ObservedSegment=>{const o=object(v);return {
 origin:airport(o.origin),destination:airport(o.destination),departure:timestamp(o.departDateTime),arrival:timestamp(o.destinationDateTime),
 originOffset:offset(o.orgTimezoneOffset),destinationOffset:offset(o.destTimezoneOffset),minutes:integer(o.travelMinutes,1,10080),
 flightNumber:text(o.marketingCarrier,/^[A-Z0-9]{2}$/)+text(o.flightNumber,/^\d{1,4}$/),
 operator:o.operatingCarrierShort===undefined||o.operatingCarrierShort===null||o.operatingCarrierShort===''?null:text(o.operatingCarrierShort),
};};
const kind=(v:unknown):UnitedSchemaIssue['kind']=>v===null?'null':Array.isArray(v)?'array':['undefined','object','string','number','boolean'].includes(typeof v)?typeof v as UnitedSchemaIssue['kind']:'other';
const issue=(data:ObservedResponse,field:UnitedSchemaIssue['field'],value:unknown)=>{
 const received=kind(value);if(data.schemaIssues.length<64&&!data.schemaIssues.some(v=>v.field===field&&v.kind===received))data.schemaIssues.push({field,kind:received});
};
const check=(data:ObservedResponse,field:UnitedSchemaIssue['field'],v:unknown,validate:()=>unknown)=>{try{validate();}catch{issue(data,field,v);}};
// Scan only known fields within the projection's existing bounds. Keep all
// detectable violations on this event, without copying any offending values.
const productIssues=(data:ObservedResponse,root:unknown)=>{
 let count=0;
 const visit=(items:unknown,depth=0)=>{
  if(depth>8){issue(data,'flight.productDepth',items);return;}
  const field=depth?'flight.nestedProducts':'flight.products';
  if(!Array.isArray(items)){issue(data,field,items);return;}
  if(items.length>64)issue(data,field,items);
  for(const item of items.slice(0,64)){
   if(++count>64){issue(data,'flight.productCount',items);return;}
   if(!item||typeof item!=='object'||Array.isArray(item)){issue(data,'flight.product',item);continue;}
   const p=item as Record<string,unknown>;
   check(data,'flight.fareFamily',p.fareFamily,()=>text(p.fareFamily,/^[A-Z0-9-]{1,80}$/));
   if(p.isNestedHidden!==undefined&&typeof p.isNestedHidden!=='boolean')issue(data,'flight.isNestedHidden',p.isNestedHidden);
   if(p.cabinGroupId!==undefined&&p.cabinGroupId!==null&&!(typeof p.cabinGroupId==='string'&&p.cabinGroupId.length<=80)&&!(typeof p.cabinGroupId==='number'&&Number.isSafeInteger(p.cabinGroupId)&&p.cabinGroupId>=0&&p.cabinGroupId<=10000000))issue(data,'flight.cabinGroupId',p.cabinGroupId);
   if(!Array.isArray(p.prices))issue(data,'flight.prices',p.prices);
   else{
    if(p.prices.length>8)issue(data,'flight.prices',p.prices);
    for(const value of p.prices.slice(0,8)){
     if(!value||typeof value!=='object'||Array.isArray(value)){issue(data,'flight.price',value);continue;}
     const price=value as Record<string,unknown>;
     check(data,'flight.pricingType',price.pricingType,()=>text(price.pricingType,/^[A-Za-z0-9_-]{1,40}$/));
     if(price.currency!==undefined&&price.currency!==null)check(data,'flight.currency',price.currency,()=>text(price.currency,/^[A-Z]{3}$/));
     check(data,'flight.amount',price.amount,()=>number(price.amount));
    }
   }
   visit(p.nestedProducts??[],depth+1);
  }
 };visit(root);
};
const projectFlight=(v:unknown,data:ObservedResponse):ObservedFlight=>{
 const o=object(v),connections=list(o.connections,3);connections.forEach(c=>list(object(c).connections,0));
 const ineligible:UnitedCandidateReason[]=[];
 const flag=(reason:UnitedCandidateReason)=>{if(!ineligible.includes(reason))ineligible.push(reason);};
 for(const part of [o,...connections.map(object)]){
  if(part.stopInfos!==undefined&&part.stopInfos!==null&&!(Array.isArray(part.stopInfos)&&part.stopInfos.length===0))flag('stop-info');
  if(part.moneyAndMilesOptionId!==undefined&&part.moneyAndMilesOptionId!==null&&part.moneyAndMilesOptionId!=='')flag('money-and-miles');
 }
 let segments:ObservedSegment[],minutes:number;
 try{segments=[o,...connections].map(segment);minutes=integer(o.travelMinutesTotal,1,10080);}catch{return fail('flight-invalid');}
 productIssues(data,o.products);if(data.schemaIssues.length)return fail('fares-invalid');
 let productCount=0;
 const products=(items:unknown,depth=0):ObservedProduct[]=>{
  if(depth>8)return fail('fares-invalid');
  return list(items,64).map(v=>{
   if(++productCount>64)return fail('fares-invalid');const p=object(v);
   if(p.isNestedHidden!==undefined&&typeof p.isNestedHidden!=='boolean')return fail('fares-invalid');
   if(p.cabinGroupId!==undefined&&p.cabinGroupId!==null&&!(typeof p.cabinGroupId==='string'&&p.cabinGroupId.length<=80)&&!(typeof p.cabinGroupId==='number'&&Number.isSafeInteger(p.cabinGroupId)&&p.cabinGroupId>=0&&p.cabinGroupId<=10000000))return fail('fares-invalid');
   if(p.moneyAndMilesOptionId!==undefined&&p.moneyAndMilesOptionId!==null&&p.moneyAndMilesOptionId!=='')flag('money-and-miles');
   if(p.context!==undefined&&p.context!==null&&(!p.context||typeof p.context!=='object'||Array.isArray(p.context)||Object.keys(p.context).some(k=>!['percentageSavings','strikeThroughPricing'].includes(k))))flag('product-context');
   return {family:text(p.fareFamily,/^[A-Z0-9-]{1,80}$/),hidden:p.isNestedHidden===true,group:!!p.cabinGroupId,
    prices:list(p.prices,8).map(v=>{const p=object(v);return {type:text(p.pricingType,/^[A-Za-z0-9_-]{1,40}$/),currency:p.currency===undefined||p.currency===null?null:text(p.currency,/^[A-Z]{3}$/),amount:number(p.amount)};}),nested:products(p.nestedProducts??[],depth+1)};
  });
 };
 try{const projected=products(o.products);return {ineligible,segments,minutes,products:projected};}catch{return fail('fares-invalid');}
};
const boundedTree=(root:unknown)=>{
 const stack:[unknown,number][]=[[root,0]];let count=0;
 while(stack.length){const [v,depth]=stack.pop()!;if(++count>200000||depth>32)return fail('oversize');
  if(v!==null&&typeof v==='object'){const children=Object.values(v);if(count+stack.length+children.length>200000)return fail('oversize');for(const c of children)stack.push([c,depth+1]);}
 }
};
const event=(data:ObservedResponse,v:unknown)=>{
 if(data.events>=2048)return fail('oversize');data.events++;const e=object(v);
 if(e.type==='meta'){
  try{if(data.meta||data.events!==1||e.status!=='success')return fail('meta-invalid');data.meta={...leg(e),tripNumber:integer(e.tripNumber,1,2),tripSummary:list(e.tripSummary,2,2).map(leg)};}catch{return fail('meta-invalid');}
 }else if(e.type==='farefamilies'){
  if(data.families.length)issue(data,'farefamilies.repeated',e.farefamilies);
  if(!Array.isArray(e.farefamilies))issue(data,'farefamilies',e.farefamilies);
  else{
   if(e.farefamilies.length<1||e.farefamilies.length>64)issue(data,'farefamilies',e.farefamilies);
   const names=new Set<string>();
   for(const value of e.farefamilies.slice(0,64)){
    if(!value||typeof value!=='object'||Array.isArray(value)){issue(data,'farefamilies.item',value);continue;}
    const name=(value as Record<string,unknown>).name;
    check(data,'farefamilies.name',name,()=>text(name,/^[A-Z0-9-]{1,80}$/));
    if(typeof name==='string'){if(names.has(name))issue(data,'farefamilies.duplicate',name);names.add(name);}
   }
  }
  if(data.schemaIssues.length)return fail('fares-invalid');
  data.families=list(e.farefamilies,64,1).map(v=>text(object(v).name,/^[A-Z0-9-]{1,80}$/));
 }else if(e.type==='flightOption'){
  if(data.flights.length>=50)return fail('oversize');data.flights.push(projectFlight(e.flight,data));
 }else if(e.type==='progress'){
  if(!['nonstop','stops'].includes(String(e.category))||e.status!=='Completed'||data.completed.includes(String(e.category)))return fail('progress-invalid');
  data.completed.push(String(e.category));
 }else if(e.type==='error')return fail('provider-error');
 else if(auxiliaryEvents.includes(String(e.type))){const name=e.type as UnitedAuxiliaryEvent;if(!data.auxiliary.includes(name))data.auxiliary.push(name);}
 else{
  const classified:UnitedUnhandledEvent=typeof e.type!=='string'?'invalid-type':unhandledKnownEvents.includes(e.type)?e.type as UnitedUnhandledEvent:'outside-registry';
  data.unhandledEvent??=classified;
  if(!data.buildMatched)return fail('unknown-event');
  data.ignoredCount++;if(!data.ignoredEvents.includes(classified))data.ignoredEvents.push(classified);
 }
};
const decode=(data:ObservedResponse,line:string)=>{
 let payload=line.trim();if(!payload)return;
 if(data.wire==='sse'){
  if(/^(?:\:|event:|id:|retry:)/.test(payload))return;
  if(!payload.startsWith('data:'))return fail('malformed');payload=payload.slice(5).trim();if(!payload)return;
 }
 let value:unknown;try{value=JSON.parse(payload);}catch{return fail('malformed');}boundedTree(value);
 const values=Array.isArray(value)?value:value&&typeof value==='object'&&Array.isArray((value as Record<string,unknown>).items)?(value as {items:unknown[]}).items:[value];
 if(!values.length||values.length>2048)return fail('malformed');for(const v of values)event(data,v);
};
export const emptyObservedResponse=(buildMatched:boolean):ObservedResponse=>({buildMatched,ignoredEvents:[],ignoredCount:0,state:'pending',wire:'unknown',events:0,auxiliary:[],schemaIssues:[],unhandledEvent:null,meta:null,families:[],completed:[],flights:[]});

/** One recorded response, as far as the recorder has it. */
export interface RecordedResponse {status:number;mime:string;method:string;path:string;body:string;complete:boolean;truncated:boolean}
/** Projects one recorded stream response. `final`: no more of this response will be
 * read, so a response the recorder had not completed is `incomplete`. A response
 * still streaming keeps only its complete lines and stays `pending`. */
export function projectUnitedResponse(recorded:RecordedResponse,index:0|1,buildMatched:boolean,final:boolean):ObservedResponse {
 const data=emptyObservedResponse(buildMatched);
 try{
  if(recorded.method!=='POST'||recorded.path!==unitedFlightPaths[index]||recorded.status<200||recorded.status>299)return fail('http-error');
  const type=recorded.mime.split(';')[0]?.trim().toLowerCase();
  if(type==='text/event-stream')data.wire='sse';else if(type==='application/x-ndjson')data.wire='ndjson';else return fail('unsupported-wire');
  if(recorded.truncated||new TextEncoder().encode(recorded.body).byteLength>unitedStreamBytes)return fail('oversize');
  let buffer=recorded.body,end:number;
  while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);decode(data,line);}
  if(recorded.complete){if(buffer.trim())decode(data,buffer);data.state='complete';}
  else if(final)data.state='incomplete';
 }catch(error){data.state=error instanceof Failure?error.state:'malformed';}
 return data;
}
/** The phase observation from that phase's recorded responses, in recording order:
 * at most two projected, at most three counted, as the page instrument did. */
export function unitedObservation(recorded:readonly RecordedResponse[],phase:'outbound'|'return',buildMatched:boolean,final:boolean):UnitedObservation {
 const index=phase==='return'?1:0;
 return {requests:Math.min(3,recorded.length),responses:recorded.slice(0,2).map(r=>projectUnitedResponse(r,index,buildMatched,final))};
}
