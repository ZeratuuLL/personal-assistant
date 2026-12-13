import { withConnectorStep } from '../connector/diagnostics.js';
import { pageSeams } from '../connector/page-budget.js';
import { InvocationAuth } from '../connector/recovery.js';
import { HotelError } from '../errors.js';
import { validatedStep } from '../failure-steps.js';
import { hotelProvider } from '../providers/index.js';
import { Sessions } from '../session.js';
import { hotelCapabilities,hotelSourceCatalog,isChainSource,type HotelSource } from '../sources.js';
import { LayerCache,layerCacheFile } from './cache.js';
import { extractHotelInfo } from './hotel-info.js';
import { hotelLabels,LayerError,normalName,rateLabels,resolve,roomLabels } from './names.js';
import type { HotelPage,HotelPageRead,LayerContext,LayerReader,ListedRoom,PointsBalance,RoomPage,SearchPage } from './reader.js';
import { commandLine,providerPayments,type LayerArgs,type LayerQuery,type LayerRequest,type LayerTarget } from './request.js';

export interface Part {query?:LayerQuery;observedAt:string;cached:boolean;result:SearchPage|HotelPage[]|RoomPage[]|PointsBalance}
/** `timedOut`: the stays of a search whose page went over the page step; the other stays continue.
 * `late` is the first such timeout as a failure (code and page step), which the JSON result reports. */
/** A provider's failure. `code` and `step` are fixed labels and `message` is the utility's own sentence
 * for a person at the command line. `choices` (alternatives the provider offered) and `subject` (the
 * requested item the failure is about) are the failure's task data, so a reader that replaces the
 * sentence loses none of it. */
export interface SectionFailure {code:string;message:string;step?:string;choices?:string[];subject?:{name?:string;hotel?:string;room?:string}}
export interface Section extends LayerTarget {parts:Part[];failure?:SectionFailure;notRun:LayerQuery[];timedOut?:LayerQuery[];late?:SectionFailure}
/** One live read of one provider; `request` (absent for `points`) is its cache key; `since`, the oldest
 * saved observation a verify read builds on. */
interface Call {query?:LayerQuery;request?:LayerRequest;since?:string;read:(context:LayerContext)=>Promise<Part['result']>}
export interface LayerOptions {sessions?:Sessions;readers?:(source:HotelSource)=>LayerReader;context?:Omit<LayerContext,'invocation'>;now?:()=>number;extract?:typeof extractHotelInfo}

/** A level 2 or 3 item this run did not read completely: never saved, and named in `Retry:`. */
export const unread=(page:HotelPage|RoomPage)=>page.status==='not read'||'complete' in page&&page.complete===false||'information' in page&&!('text' in page.information);
/** Only complete results are saved: every selection read (and, at level 2, its information extracted).
 * A level 2 or 3 list saves its complete items under a request for just those, so a repeat names only
 * the others and the next level finds the saved ones. */
function savable(request:LayerRequest,result:Part['result']):{request:LayerRequest;result:Part['result']}|undefined {
 if(request.command==='search')return (result as SearchPage).hotels.every(hotel=>hotel.price!=='not read')?{request,result}:undefined;
 const pages=result as (HotelPage|RoomPage)[];
 const keep=pages.flatMap((page,i)=>unread(page)?[]:[i]);
 if(!keep.length)return undefined;
 return {request:request.command==='open'?{...request,hotels:keep.map(i=>request.hotels![i]!)}:{...request,rooms:keep.map(i=>request.rooms![i]!)},result:keep.map(i=>pages[i]!) as Part['result']};
}

/** Step 1.6 on a read hotel page's text, outside any connector operation (it touches no site). */
async function extracted(page:HotelPageRead,hotel:string,extract:typeof extractHotelInfo):Promise<HotelPage> {
 if(page.status!=='read')return {...page,hotel};
 const info=await extract(page.information);
 return {...page,information:info.status==='ok'?{text:info.text}:{failure:info.status==='failed'?info.reason:'the hotel page has no text to read'},hotel};
}
/** Every name of the command resolves against saved results before any provider loads a page. A provider
 * that cannot serve the command as asked refuses it first, as that provider's own failure. */
function plan(args:LayerArgs,target:LayerTarget,publicTarget:LayerTarget,reader:LayerReader,cache:LayerCache,extract:typeof extractHotelInfo):Call[] {
 const {source,profile}=target,label=hotelSourceCatalog[source].label;
 const refused=hotelProvider(source).refuses?.(args.command,args.queries);
 if(refused)throw refused;
 if(args.command==='points')return [{read:context=>reader.points({profile},context)}];
 const base=(query:LayerQuery)=>{
  const payments=providerPayments(source,query);
  if(!payments.length)throw new HotelError('PAYMENT_UNSUPPORTED');
  // Every provider's pages are read in USD: none applies a requested currency.
  if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED');
  return {source,profile,query,payments};
 };
 if(args.command==='search')return args.queries.map(query=>{const input=base(query);return {query,request:{command:'search',...input},read:context=>reader.search(input,context)};});
 const query=args.queries[0]!,input=base(query),key=JSON.stringify([query,input.payments]);
 const sameQuery=(request:LayerRequest)=>JSON.stringify([request.query,request.payments])===key;
 if(args.command==='open'){
  const parent=cache.get({command:'search',...input});
  if(!parent)throw new LayerError('SEARCH_FIRST',`Run: ${commandLine('search',[publicTarget],{query})}`);
  const hotels=(parent.result as SearchPage).hotels,printed=hotelLabels(hotels);
  const chosen=args.hotels!.filter(entry=>entry.source===source).map(entry=>resolve(hotels,printed,entry.hotel,'UNKNOWN_HOTEL',`the saved ${label} search for this query`));
  return [{query,request:{command:'open',...input,hotels:chosen.map(hotel=>hotel.label)},
  // The provider's read has resolved (final proof and cleanup) before any extraction starts; all hotels in parallel.
  read:async context=>Promise.all((await reader.open({...input,hotels:chosen.map(hotel=>hotel.item)},context)).map((page,i)=>extracted(page,chosen[i]!.label,extract)))}];
 }
 const pairs=args.rooms!.filter(entry=>entry.source===source).map(entry=>{
  const opened=cache.find(request=>request.command==='open'&&sameQuery(request)&&request.hotels!.some(hotel=>normalName(hotel)===normalName(entry.hotel)));
  if(!opened)throw new LayerError('OPEN_FIRST',`Run: ${commandLine('open',[publicTarget],{query,hotels:[{source,hotel:entry.hotel}]})}`,{hotel:entry.hotel});
  // Saved open results are complete: every hotel page in them was read.
  const hotel=(opened.result as HotelPage[]).find(page=>normalName(page.hotel)===normalName(entry.hotel)) as HotelPage&{status:'read'};
  const room=resolve(hotel.rooms,roomLabels(hotel.rooms),entry.room,'UNKNOWN_ROOM',`the saved ${label} room types of ${hotel.hotel}`,{hotel:hotel.hotel});
  if(!entry.verify)return {hotel,room,verify:[]};
  const sameRoom=(page:{hotel:string;room:string})=>page.hotel===hotel.hotel&&page.room===room.label;
  const seen=cache.find(request=>request.command==='rooms'&&sameQuery(request)&&request.rooms!.some(sameRoom));
  if(!seen)throw new LayerError('ROOMS_FIRST',`Run: ${commandLine('rooms',[publicTarget],{query,rooms:[{source,hotel:hotel.hotel,room:room.label}]})}`,{hotel:hotel.hotel,room:room.label});
  // The saved rates stand; the provider performs only the deeper read for the named ones.
  const page=(seen.result as RoomPage[]).find(sameRoom)!,rates=page.status==='read'?page.rates:[];
  return {hotel,room,verify:entry.verify.map(wanted=>resolve(rates,rateLabels(rates),wanted,'UNKNOWN_RATE',`the saved ${label} rates of ${hotel.hotel} | ${room.label}`,{hotel:hotel.hotel,room:room.label})),listed:page as RoomPage&ListedRoom,since:seen.observedAt};
 });
 const since=pairs.flatMap(pair=>pair.since??[]).sort()[0];
 return [{query,since,request:{command:'rooms',...input,rooms:pairs.map(pair=>({hotel:pair.hotel.hotel,room:pair.room.label,verify:pair.verify.map(rate=>rate.label)}))},
  read:async context=>(await reader.rooms({...input,rooms:pairs.map(pair=>({hotel:pair.hotel,room:pair.room.item,verify:pair.verify.map(rate=>rate.item),...pair.listed?{listed:pair.listed}:{}}))},context)).map((page,i)=>{
   const pair=pairs[i]!;
   return {...page,hotel:pair.hotel.hotel,room:pair.room.label,verify:pair.verify.map(rate=>rate.label),...pair.since&&page.status==='read'?{listedAt:pair.since}:{}};
  })}];
}
/** Anything that is not one of the utility's own errors becomes BROWSER_ERROR with its fixed sentence: no
 * exception text, stack or path reaches a section. */
const failure=(error:unknown):SectionFailure=>{
 const known=error instanceof HotelError?error:new HotelError('BROWSER_ERROR'),safe=withConnectorStep(known);
 return {code:safe.code,message:safe.message,step:validatedStep(safe.step),...known.choices?.length?{choices:[...known.choices]}:{},...known.subject?{subject:{...known.subject}}:{}};
};

/** Plan §1.5: one request per named provider, all providers in parallel, each provider's calls in
 * order. A cache hit loads nothing; a live result is saved only once its read (final proof and
 * cleanup included) resolved complete. A provider's failure stays in its own section. A source without
 * the cache (`hotelCapabilities`) is neither answered from it nor saved to it. */
export async function runLayer(args:LayerArgs,options:LayerOptions={}):Promise<Section[]> {
 const sessions=options.sessions??options.context?.connector?.sessions??new Sessions(),now=options.now??Date.now,readers=options.readers??(source=>hotelProvider(source).layers);
 if(args.pageTimeout)pageSeams.stepMs=args.pageTimeout*1000;
 const planned=args.targets.map(requested=>{
  let publicTarget=requested;
  try{
   const selection=sessions.select(requested.source,requested.profile);
   const target={source:requested.source,profile:selection.profile};
   publicTarget={source:requested.source,profile:selection.canonicalAlias};
   const pinned=sessions.pinned(selection),cache=new LayerCache(layerCacheFile(pinned,target.source,target.profile),now);
   return {target:publicTarget,selection,pinned,cache,calls:plan(args,target,publicTarget,readers(target.source),cache,options.extract??extractHotelInfo)};
  }catch(error){return {target:publicTarget,calls:[] as Call[],failed:failure(error)};}
 });
 return Promise.all(planned.map(async ({target,selection,pinned,cache,calls,failed}):Promise<Section>=>{
  const section:Section={...target,parts:[],failure:failed,notRun:[]};
  const context={...options.context,...isChainSource(target.source)&&pinned?{connector:{...options.context?.connector,sessions:pinned}}:{},invocation:new InvocationAuth()},saves=hotelCapabilities[target.source].cache;
  for(const [index,call] of calls.entries()){
   const observedAt=new Date(now()).toISOString();
   try{
    if(selection)sessions.assertSelection(selection);
    const hit=saves&&call.request&&!args.refresh?cache!.get(call.request):undefined;
    if(hit){section.parts.push({query:call.query,observedAt:hit.observedAt,cached:true,result:hit.result as Part['result']});continue;}
    const result=await call.read(context);
    if(selection)sessions.assertSelection(selection);
    const saved=saves&&call.request&&savable(call.request,result);
    if(saved)cache!.put({...saved,observedAt:call.since&&call.since<observedAt?call.since:observedAt});
    section.parts.push({query:call.query,observedAt,cached:false,result});
   }catch(error){
    const failed=failure(error);
    if(args.command==='search'&&failed.code==='HOTEL_PAGE_TIMEOUT'){(section.timedOut??=[]).push(call.query!);section.late??=failed;continue;}
    section.failure=failed;section.notRun=calls.slice(index+1).flatMap(next=>next.query?[next.query]:[]);break;}
  }
  return section;
 }));
}
