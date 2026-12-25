import { withConnectorStep } from '../connector/diagnostics.js';
import { pageSeams } from '../connector/page-budget.js';
import { InvocationAuth,signInEndCause } from '../connector/recovery.js';
import { defaultProfile } from '../../../flight-harness/src/default-profile.js';
import { savedLoginHold } from '../../../flight-harness/src/account/saved-login.js';
import { noProfile as noProfileSession,pricingFields,savedLoginRefused,serviceAccess,signedIn,signInFailed,visitorRequested,type PricingSession } from '../pricing-session.js';
import { codeFailure,elapsedSince,hotelTrace,traceFailure,withTraceScope } from '../connector/trace.js';
import { HotelError } from '../errors.js';
import { renderedHotelMessage } from '../rendered-message.js';
import { failureKind,soleProfile } from '../../../expedia/src/index.js';
import { validatedStep } from '../failure-steps.js';
import { hotelProvider } from '../providers/index.js';
import { Sessions } from '../session.js';
import {assertInstallationTarget} from '../../../browser-extension/src/installation-target.js';
import type {JointHotelTarget} from '../connector/installation.js';
import {recordedJointTarget} from '../connector/recorded-target.js';
import { hotelCapabilities,hotelSourceCatalog,isChainSource,type HotelSource } from '../sources.js';
import { LayerCache,LayerCaches,layerCacheFile } from './cache.js';
import { extractHotelInfo } from './hotel-info.js';
import { hotelLabels,LayerError,normalName,rateLabels,resolve,roomLabels } from './names.js';
import type { HotelPage,HotelPageRead,LayerContext,LayerReader,ListedRoom,PointsBalance,Rate,RoomPage,RoomType,SearchPage } from './reader.js';
import { commandLine,providerPayments,type LayerArgs,type LayerQuery,type LayerRequest,type LayerTarget } from './request.js';

/** `pricing_session`/`pricing_note` (the signed-out fallback's contract names): on every list, hotel and
 * rates part, whether its prices were read with the requested profile proven signed in. */
export interface Part {query?:LayerQuery;observedAt:string;cached:boolean;result:SearchPage|HotelPage[]|RoomPage[]|PointsBalance;pricing_session?:PricingSession;pricing_note?:string}
/** Main's rule for the signed-out fallback: a signed-out read that asked for points prices tries for them
 * and says so when it read none (never that the site showed none: only the reader knows what a page it read showed). Per read room, after its rates, every hotel source: a rate is a
 * points price when its shown amount, unit, qualifier or payment names points. */
export const noPointsShown='Points prices were requested, but the tool read none for this room.';
const namesPoints=(rate:Rate)=>[rate.amount.amount,rate.amount.unit,rate.qualifier,rate.payment].some(text=>typeof text==='string'&&/\bpoints?\b/i.test(text));
function pointsNoted(call:Call,result:Part['result'],session:PricingSession):Part['result'] {
 if(call.request?.command!=='rooms'||session.state==='signed_in'||!call.request.payments.some(kind=>kind==='points'||kind==='cash_points'))return result;
 return (result as RoomPage[]).map(page=>page.status==='read'&&!page.rates.some(namesPoints)?{...page,points_note:page.points_note??noPointsShown}:page);
}
const labelled=(command:LayerArgs['command'],session:PricingSession)=>command==='points'&&!session.renew_saved_login?{}:pricingFields(session);
/** Expedia with no profile: the shared rule for hotels and flights (`soleProfile`, packages/expedia):
 * the one set-up Expedia profile; none or several is EXPEDIA_EMAIL_CHECK_REQUIRED. */
function expediaProfile():string {
 try{return soleProfile();}
 catch(error){if(failureKind(error)==='email-check-required')throw new HotelError('EXPEDIA_EMAIL_CHECK_REQUIRED','expedia-email-check-required');throw error;}
}
/** The target as read: a source named without a profile gets its one saved profile; a chain with none
 * saved stays without (a visitor's read), and several refuse that source alone, listing them. */
export function settled(target:LayerTarget,sessions:Sessions):LayerTarget {
 const {source}=target;
 if(!isChainSource(source)){
  if(target.visitor)throw new LayerError('EXPEDIA_UNSUPPORTED','Expedia has no visitor search; leave its profile out. Its prices are never member prices.');
  return target.profile===undefined?{source,profile:expediaProfile()}:target;
 }
 if(target.profile!==undefined||target.visitor)return target;
 const profile=defaultProfile(sessions.connectedProfiles(source),names=>{
  const error=new HotelError('PROFILE_CHOICE_REQUIRED');error.choices=[...names];return error;
 });
 return profile===undefined?target:{source,profile};
}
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
/** `target`: the explicit continuity pin, or 'recorded' (the CLI's default: the recorded joint installation). */
export interface LayerOptions {target?:JointHotelTarget|'recorded';sessions?:Sessions;readers?:(source:HotelSource)=>LayerReader;context?:Omit<LayerContext,'invocation'>;now?:()=>number;extract?:typeof extractHotelInfo}

/** A level 2 or 3 item this run did not read completely: never saved, and named in `Retry:`. A hotel page
 * not opened by design (`notRead`) is read when it lists a selectable room type; with none it has nothing
 * for the next level and is retried like any unread page. */
export const unread=(page:HotelPage|RoomPage)=>page.status==='not read'||'complete' in page&&page.complete===false
 ||'information' in page&&('failure' in page.information||'notRead' in page.information&&!roomLabels(page.rooms).some(room=>!room.ambiguous));
/** Only complete results are saved: every selection read (and, at level 2, its information extracted).
 * A level 2 or 3 list saves its complete items under a request for just those, so a repeat names only
 * the others and the next level finds the saved ones. A room whose verify was not done (`listedSignedIn`)
 * answers no later request. */
export function savable(request:LayerRequest,result:Part['result']):{request:LayerRequest;result:Part['result']}|undefined {
 if(request.command==='search')return (result as SearchPage).hotels.every(hotel=>hotel.price!=='not read')?{request,result}:undefined;
 const pages=result as (HotelPage|RoomPage)[];
 const keep=pages.flatMap((page,i)=>unread(page)||'verified' in page&&page.verified.includes(listedSignedIn)?[]:[i]);
 if(!keep.length)return undefined;
 return {request:request.command==='open'?{...request,hotels:keep.map(i=>request.hotels![i]!)}:{...request,rooms:keep.map(i=>request.rooms![i]!)},result:keep.map(i=>pages[i]!) as Part['result']};
}

/** Step 1.6 on a read hotel page's text, outside any connector operation (it touches no site). A hotel page
 * the provider did not open has no text: nothing is extracted. */
async function extracted(page:HotelPageRead,hotel:string,extract:typeof extractHotelInfo):Promise<HotelPage> {
 if(page.status!=='read')return {...page,hotel};
 if('notRead' in page.information)return {...page,information:page.information,hotel};
 const info=await extract(page.information);
 return {...page,information:info.status==='ok'?{text:info.text}:{failure:info.status==='failed'?info.reason:'the hotel page has no text to read'},hotel};
}
interface RoomPair {hotel:HotelPage&{status:'read'};room:{label:string;item:RoomType};verify:{label:string;item:Rate}[];listed?:ListedRoom;since?:string}
/** The verify line of a rate listed signed in, when this read ended signed out. */
export const listedSignedIn='Not verified. This rate was listed signed in, and this read ended signed out. The rates above are a visitor\'s.';
/** One rooms read. The listing a verify builds on stands only in the session it was read in. A profile's
 * run whose sign-in ends without a session reads again signed out inside the same provider call: `rooms`
 * is chosen when that work reads it, and then asks for the visitor's own rates. */
export async function readRooms(reader:LayerReader,input:Omit<Parameters<LayerReader['rooms']>[0],'rooms'>,pairs:RoomPair[],context:LayerContext):Promise<RoomPage[]> {
 const asked=pairs.map(pair=>({hotel:pair.hotel,room:pair.room.item,verify:pair.verify.map(rate=>rate.item),...pair.listed?{listed:pair.listed}:{}}));
 const visitors=pairs.map(pair=>({hotel:pair.hotel,room:pair.room.item,verify:[] as Rate[]}));
 const sessionLost=()=>input.profile!==undefined&&!!context.invocation?.signedOut;
 const pages=await reader.rooms({...input,get rooms(){return sessionLost()?visitors:asked;}},context),lost=sessionLost();
 return pages.map((page,i)=>{
  const pair=pairs[i]!,named={hotel:pair.hotel.hotel,room:pair.room.label,verify:pair.verify.map(rate=>rate.label)};
  if(page.status!=='read')return {...page,...named};
  return {...page,...named,...lost?{verified:pair.verify.map(()=>listedSignedIn)}:pair.since?{listedAt:pair.since}:{}};
 });
}
/** Every name of the command resolves against saved results before any provider loads a page. A provider
 * that cannot serve the command as asked refuses it first, as that provider's own failure. */
function plan(args:LayerArgs,target:LayerTarget,publicTarget:LayerTarget,reader:LayerReader,cache:LayerCaches,extract:typeof extractHotelInfo):Call[] {
 const {source,profile}=target,label=hotelSourceCatalog[source].label;
 const refused=hotelProvider(source).refuses?.(args.command,args.queries);
 if(refused)throw refused;
 // The points balance is an account's: a visitor has none.
 if(args.command==='points'){if(profile===undefined)throw new HotelError('ACCOUNT_REQUIRED');return [{read:context=>reader.points({profile},context)}];}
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
  const parent=cache.parent({command:'search',...input});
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
  const seen=cache.findSame(request=>request.command==='rooms'&&sameQuery(request)&&request.rooms!.some(sameRoom));
  if(!seen)throw new LayerError('ROOMS_FIRST',`Run: ${commandLine('rooms',[publicTarget],{query,rooms:[{source,hotel:hotel.hotel,room:room.label}]})}`,{hotel:hotel.hotel,room:room.label});
  // The saved rates stand; the provider performs only the deeper read for the named ones.
  const page=(seen.result as RoomPage[]).find(sameRoom)!,rates=page.status==='read'?page.rates:[];
  return {hotel,room,verify:entry.verify.map(wanted=>resolve(rates,rateLabels(rates),wanted,'UNKNOWN_RATE',`the saved ${label} rates of ${hotel.hotel} | ${room.label}`,{hotel:hotel.hotel,room:room.label})),listed:page as RoomPage&ListedRoom,since:seen.observedAt};
 });
 const since=pairs.flatMap(pair=>pair.since??[]).sort()[0];
 return [{query,since,request:{command:'rooms',...input,rooms:pairs.map(pair=>({hotel:pair.hotel.hotel,room:pair.room.label,verify:pair.verify.map(rate=>rate.label)}))},
  read:context=>readRooms(reader,input,pairs,context)}];
}
/** Anything that is not one of the utility's own errors becomes BROWSER_ERROR with its fixed sentence: no
 * exception text, stack or path reaches a section. */
const failure=(error:unknown):SectionFailure=>{
 const known=error instanceof HotelError?error:new HotelError('BROWSER_ERROR'),safe=withConnectorStep(known);
 return {code:safe.code,message:renderedHotelMessage(safe.message),step:validatedStep(safe.step),...known.choices?.length?{choices:[...known.choices]}:{},...known.subject?{subject:{...known.subject}}:{}};
};

/** Plan §1.5: one request per named provider, all providers in parallel, each provider's calls in
 * order. A cache hit loads nothing; a live result is saved only once its read (final proof and
 * cleanup included) resolved complete. A provider's failure stays in its own section. A source without
 * the cache (`hotelCapabilities`) is neither answered from it nor saved to it. */
export async function runLayer(args:LayerArgs,options:LayerOptions={}):Promise<Section[]> {
 const sessions=options.sessions??options.context?.connector?.sessions??new Sessions(),now=options.now??Date.now,readers=options.readers??(source=>hotelProvider(source).layers);
 const target=options.target==='recorded'?'recorded' as const:options.target?Object.freeze({...options.target}):undefined;
 if(target&&target!=='recorded'){assertInstallationTarget(target);if(target.kind!=='joint')throw new HotelError('INVALID_INPUT');}
 let joint:Sessions|undefined,jointFailure:HotelError|undefined;
 // A chain source's sections (the no-profile cache included) run only on the joint installation: the
 // pinned one, or the recorded one read here, once, when the first chain section needs it. Expedia
 // sections never read it. No recorded installation refuses each chain section with setup required.
 const selectedSessions=(source:HotelSource)=>{
  if(!target||!isChainSource(source))return sessions;
  if(jointFailure)throw jointFailure;
  try{return joint??=new Sessions(sessions.root,undefined,target==='recorded'?recordedJointTarget():target);}
  catch(error){throw jointFailure=error instanceof HotelError&&error.code==='HOTEL_BROWSER_SETUP_REQUIRED'?error:new HotelError('HOTEL_BROWSER_STATE_INVALID');}
 };
 if(args.pageTimeout)pageSeams.stepMs=args.pageTimeout*1000;
 const operation=traceOperations[args.command];
 const planned=await Promise.all(args.targets.map(requested=>withTraceScope(requested.source,operation,async()=>{
  let publicTarget=requested;
  const started=performance.now();
  try{
   const selected=selectedSessions(requested.source);
   // One rule for every command: an `open` or `rooms` that names no profile reads with the same account as its search did.
   const named=publicTarget=settled(requested,selected);
   if(named.profile===undefined){
    // A visitor's read: signed out from the start. No selection, credential, binding or Keychain read; only
    // the signed-out cache answers it.
    const cache=new LayerCaches(new LayerCache(layerCacheFile(selected,requested.source,undefined),now,'signed_out'));
    const calls=plan(args,named,named,readers(requested.source),cache,options.extract??extractHotelInfo);
    hotelTrace({stage:'admission',step:'plan',phase:'end',outcome:'completed',cause:named.visitor?'visitor-requested':'no-profile',dur:elapsedSince(started),counts:{calls:calls.length}});
    return {target:named,sessions:selected,cache,calls};
   }
   const selection=selected.select(requested.source,named.profile);
   if(isChainSource(requested.source)&&selected.target.kind==='joint')await selected.preflightInstallation(selection.profile);
   const target={source:requested.source,profile:selection.profile};
   publicTarget={source:requested.source,profile:selection.canonicalAlias};
   const pinned=selected.pinned(selection),cache=new LayerCaches(new LayerCache(layerCacheFile(pinned,target.source,target.profile),now),
    isChainSource(target.source)?new LayerCache(layerCacheFile(pinned,target.source,undefined),now,'signed_out'):undefined);
   const calls=plan(args,target,publicTarget,readers(target.source),cache,options.extract??extractHotelInfo);
   hotelTrace({stage:'admission',step:'plan',phase:'end',outcome:'completed',...requested.profile===undefined?{cause:'default-profile'}:{},dur:elapsedSince(started),counts:{calls:calls.length}});
   return {target:publicTarget,selection,pinned,sessions:pinned,cache,calls};
  }catch(error){
   const failed=failure(error),traced=codeFailure(failed.code,failed.step);
   // A refused request is the section's terminal failure: nothing of it runs.
   traceFailure({stage:'admission',step:'plan',phase:'end',dur:elapsedSince(started)},{...traced,outcome:'refused'});
   traceFailure({stage:'result',step:'call',phase:'end'},traced);
   return {target:publicTarget,calls:[] as Call[],failed};
  }
 })));
 return Promise.all(planned.map(({target,selection,pinned,sessions:carrier,cache,calls,failed})=>withTraceScope(target.source,operation,async():Promise<Section>=>{
  const section:Section={...target,parts:[],failure:failed,notRun:[]};
  const noProfile=target.profile===undefined&&isChainSource(target.source),visitorSession=target.visitor?visitorRequested:noProfileSession;
  // The user's rule: a sign-in that does not complete, or a session lost mid-read, searches on signed
  // out and says so; only the points balance is the account's and fails instead.
  const context={...options.context,...isChainSource(target.source)&&carrier?{connector:{...options.context?.connector,sessions:carrier}}:{},invocation:new InvocationAuth({noProfile,fallback:args.command!=='points'})},saves=hotelCapabilities[target.source].cache;
  // A saved answer is the state its file keeps; a live read, the state its own run proved.
  const cachedLabel=target.source==='expedia'?serviceAccess:noProfile?visitorSession:signedIn;
  // The site refused the profile's saved login: every live result says so, also when the person signed in.
  const refusedLogin=()=>!!selection&&isChainSource(target.source)&&!!savedLoginHold(pinned!.directory(target.source,selection.profile));
  const liveLabel=():PricingSession=>{
   if(target.source==='expedia')return serviceAccess;
   if(noProfile)return {...context.invocation.session,...visitorSession};
   const session=context.invocation.session??signInFailed('unknown');
   return refusedLogin()?savedLoginRefused(session,target.source,target.profile!):session;
  };
  for(const [index,call] of calls.entries()){
   const observedAt=new Date(now()).toISOString(),started=performance.now();
   let reading=false;
   try{
    if(selection)pinned!.assertSelection(selection);
    const hit=saves&&call.request&&!args.refresh?cache!.get(call.request):undefined;
    if(hit){
     section.parts.push({query:call.query,observedAt:hit.observedAt,cached:true,result:pointsNoted(call,hit.result as Part['result'],cachedLabel),...labelled(args.command,cachedLabel)});
     hotelTrace({stage:'result',step:'call',phase:'end',outcome:'completed',cause:'cache-hit',dur:elapsedSince(started)});
     continue;
    }
    // The provider's live run: its sign-in, page and cleanup records nest inside.
    hotelTrace({stage:'search',step:'provider-read',phase:'start'});
    reading=true;
    const result=await call.read(context);
    reading=false;
    hotelTrace({stage:'search',step:'provider-read',phase:'end',outcome:'completed',dur:elapsedSince(started)});
    traceRead(args.command,call,result);
    // The result boundary: the installation (and the profile, when one was selected) is still the one the run used.
    if(selection)pinned!.assertSelection(selection);else carrier?.assertInstallation();
    const label=liveLabel();
    const saved=saves&&call.request&&savable(call.request,result);
    if(saved)cache!.put({...saved,observedAt:call.since&&call.since<observedAt?call.since:observedAt},label.state==='signed_in'?'signed_in':'signed_out');
    section.parts.push({query:call.query,observedAt,cached:false,result:pointsNoted(call,result,label),...labelled(args.command,label)});
    hotelTrace({stage:'result',step:'call',phase:'end',outcome:readOutcome(result),dur:elapsedSince(started)});
   }catch(error){
    const failed=failure(signInEndCause(error)&&refusedLogin()?new HotelError('CREDENTIAL_REJECTED'):error),traced=codeFailure(failed.code,failed.step);
    if(reading)traceFailure({stage:'search',step:'provider-read',phase:'end',dur:elapsedSince(started)},traced);
    // The terminal code and its closed step, as the section reports them.
    traceFailure({stage:'result',step:'call',phase:'end',dur:elapsedSince(started)},traced);
    if(args.command==='search'&&failed.code==='HOTEL_PAGE_TIMEOUT'){(section.timedOut??=[]).push(call.query!);section.late??=failed;continue;}
    section.failure=failed;section.notRun=calls.slice(index+1).flatMap(next=>next.query?[next.query]:[]);
    if(section.notRun.length)hotelTrace({stage:'result',step:'not-run',phase:'point',outcome:'skipped',counts:{calls:section.notRun.length}});
    break;}
  }
  return section;
 })));
}

export const traceOperations={search:'hotels',open:'details',rooms:'rates',points:'account'} as const;
/** Every page of an open or rooms result was read in full; a search's cards all reached. */
const readOutcome=(result:Part['result']):'completed'|'partial'=>Array.isArray(result)?result.every(page=>!unread(page))?'completed':'partial'
 :'hotels' in result&&result.hotels.some(hotel=>hotel.price==='not read')?'partial':'completed';
/** The result reading record: value-free counts of what the provider's read returned, and the
 * requested selections (or cards) it covered. */
function traceRead(command:LayerArgs['command'],call:Call,result:Part['result']):void{
 try{
  const count=<T>(list:readonly T[],test:(item:T)=>boolean)=>list.filter(test).length;
  let counts:Record<string,number>,coverage:{returned:number;total?:number}|undefined;
  if(command==='search'){
   const hotels=(result as SearchPage).hotels;
   counts={cards:hotels.length,priced:count(hotels,hotel=>typeof hotel.price==='object'),'no-price':count(hotels,hotel=>hotel.price==='no price shown'),
    'not-read':count(hotels,hotel=>hotel.price==='not read'),linked:count(hotels,hotel=>!!hotel.link)};
   // The cards read are not the provider's total; a source that reports its total traces it where it parses.
   coverage={returned:hotels.length-counts['not-read']!};
  }else if(command==='open'){
   const pages=result as HotelPage[];
   counts={hotels:pages.length,read:count(pages,page=>!unread(page)),'timed-out':count(pages,page=>page.status==='not read'&&!!page.timedOut),
    rooms:pages.reduce((sum,page)=>sum+(page.status==='read'?page.rooms.length:0),0),'information-failed':count(pages,page=>page.status==='read'&&'failure' in page.information)};
   // Only where a provider declined a hotel page, so every other provider's record is unchanged.
   const notRead=count(pages,page=>page.status==='read'&&'notRead' in page.information);
   if(notRead)counts['information-not-read']=notRead;
   coverage={returned:counts.read!,total:call.request?.hotels?.length??pages.length};
  }else if(command==='rooms'){
   const pages=result as RoomPage[];
   counts={rooms:pages.length,read:count(pages,page=>!unread(page)),'no-longer-listed':count(pages,page=>page.status==='no longer listed'),
    'timed-out':count(pages,page=>'timedOut' in page&&!!page.timedOut),rates:pages.reduce((sum,page)=>sum+(page.status==='read'?page.rates.length:0),0),
    verified:pages.reduce((sum,page)=>sum+(page.status==='read'?page.verified.length:0),0)};
   coverage={returned:counts.read!,total:call.request?.rooms?.length??pages.length};
  }else counts={balances:result&&typeof result==='object'&&'balance' in result?1:0};
  hotelTrace({stage:'read',step:'results',phase:'point',outcome:readOutcome(result),counts,...coverage?{coverage}:{}});
 }catch{/* tracing only */}
}
