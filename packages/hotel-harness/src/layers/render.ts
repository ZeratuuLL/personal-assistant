import { longerPageHint,longerPageTimeout,pageSeams,timedOutReason } from '../connector/page-budget.js';
import { stepLines } from '../failure-steps.js';
import { hotelCapabilities,hotelSourceCatalog,type HotelSource } from '../sources.js';
import { unread,type Part,type Section } from './dispatch.js';
import { hotelLabels,rateLabels,roomLabels,type Label } from './names.js';
import type { HotelPage,PointsBalance,RoomPage,SearchPage,ShownAmount } from './reader.js';
import { commandLine,type HotelEntry,type LayerCommand,type LayerQuery,type LayerTarget,type RoomEntry } from './request.js';

// Text for an agent reader: every name is printed exactly as the next command takes it.
const amount=(shown:ShownAmount)=>`${shown.amount} ${shown.unit}${shown.taxes?', '+shown.taxes:''} (${shown.label})`;
const name=(printed:Label)=>printed.label+(printed.ambiguous?' (cannot be told apart; not selectable)':'');
/** A source asked through its own service is not saved here, and how fresh its answer is is that
 * source's own statement in its coverage line: only when it was asked is said. */
const when=(part:Part,source:HotelSource)=>hotelCapabilities[source].access==='api'?`Requested from ${hotelSourceCatalog[source].label} at ${part.observedAt}.`
 :part.cached?`Saved at ${part.observedAt}: an identical request within 60 minutes; no page was loaded.`:`Read live at ${part.observedAt}.`;
const price=(hotel:SearchPage['hotels'][number])=>typeof hotel.price==='string'?hotel.price:amount(hotel.price);
function searchLines(page:SearchPage,source:HotelSource):string[] {
 // Expedia's cards: the price of the whole stay and the booking link it gave; no later command takes their names.
 if(source==='expedia')return [`Coverage: ${page.coverage}`,page.hotels.length?'Hotels (name | location | distance | full-stay price | booking link):':'No hotels listed.',
  ...page.hotels.map(hotel=>`- ${hotel.name} | ${hotel.location??'location not shown'} | ${hotel.distance??'distance not shown'} | ${price(hotel)} | ${hotel.link??'no booking link given'}`)];
 const printed=hotelLabels(page.hotels);
 // A points column only where the source read points for the overview.
 const points=page.hotels.some(hotel=>hotel.points!==undefined),pointsOf=(hotel:SearchPage['hotels'][number])=>hotel.points===undefined?'points not read':typeof hotel.points==='string'?hotel.points:amount(hotel.points);
 return [`Coverage: ${page.coverage}`,page.hotels.length?`Hotels (name for --hotels | location | distance | starting price${points?' | starting points':''}):`:'No hotels listed.',
  ...page.hotels.map((hotel,i)=>`- ${name(printed[i]!)} | ${hotel.location??'location not shown'} | ${hotel.distance??'distance not shown'} | ${price(hotel)}${points?` | ${pointsOf(hotel)}`:''}`)];
}
function openLines(pages:HotelPage[]):string[] {
 return pages.flatMap(page=>{
  if(page.status==='not read')return [`${page.hotel}: not read (${page.reason})`];
  const printed=roomLabels(page.rooms);
  const rooms=[page.rooms.length?'  Room types (name for --rooms | description):':'  No room types listed.',...page.coverage?[`  Coverage: ${page.coverage}`]:[],...page.rooms.map((room,i)=>`  - ${name(printed[i]!)} | ${room.description??'no description shown'}`)];
  // A hotel page the provider did not open: one line for what it would have given, never "none listed".
  if('notRead' in page.information)return [page.hotel,`  Hotel page not read: ${page.information.notRead}`,...rooms];
  return [page.hotel,`  Address: ${page.address??'not shown on the hotel page'}`,`  Amenities and policies: ${page.amenities.join('; ')||'none listed'}`,
   'text' in page.information?`  Parking and amenities: ${page.information.text}`:`  Parking and amenities not extracted: ${page.information.failure}`,...rooms];
 });
}
function roomsLines(pages:RoomPage[]):string[] {
 return pages.flatMap(page=>{
  const title=`${page.hotel} | ${page.room}`;
  if(page.status==='not read')return [`${title}: not read (${page.reason})`];
  if(page.status==='no longer listed')return [`${title}: no longer listed; room types listed now: ${page.listed.join('; ')||'none'}`];
  const printed=rateLabels(page.rates);
  return [title,`  ${page.summary}`,...page.description?[`  Room: ${page.description}`]:[],...page.features.length?[`  Features: ${page.features.join('; ')}`]:[],
   page.rates.length?'  Rates (label for verify | amount | cancellation | payment options):':'  No rates listed.',
   ...page.rates.map((rate,i)=>`  - ${name(printed[i]!)} | ${amount(rate.amount)} | ${rate.cancellation??'cancellation not shown'} | ${rate.payment??'payment options not shown'}`),
   ...page.points_note?[`  ${page.points_note}`]:[],
   ...page.listedAt?[`  Rates as listed at ${page.listedAt}; the verify details below were read after that.`]:[],
   ...page.verify.map((label,i)=>`  Verify ${label}: ${page.verified[i]}`)];
 });
}

/** The exact next commands, filled in with the first selectable names of each provider that has the
 * next command. */
export function nextLines(command:LayerCommand,sections:Section[]):string[] {
 const following=command==='search'?'open':'rooms';
 const queries=[...new Map(sections.flatMap(section=>section.parts.map(part=>[JSON.stringify(part.query),part.query!] as const))).values()];
 return command==='points'?[]:queries.flatMap(query=>{
  const picks=sections.flatMap(section=>{
   if(!hotelCapabilities[section.source].views.includes(following))return [];
   const part=section.parts.find(part=>JSON.stringify(part.query)===JSON.stringify(query));
   const target={source:section.source,profile:section.profile},source=section.source;
   if(command==='search'){const hotel=hotelLabels((part?.result as SearchPage|undefined)?.hotels??[]).find(label=>!label.ambiguous);return hotel?[{target,entry:{source,hotel:hotel.label} as HotelEntry}]:[];}
   for(const page of (part?.result??[]) as (HotelPage|RoomPage)[]){
    if(page.status!=='read')continue;
    if(command==='open'){const room=roomLabels((page as HotelPage&{status:'read'}).rooms).find(label=>!label.ambiguous);if(room)return [{target,entry:{source,hotel:page.hotel,room:room.label} as RoomEntry}];}
    else{const rooms=page as RoomPage&{status:'read'},rate=rateLabels(rooms.rates).find(label=>!label.ambiguous);if(rate)return [{target,entry:{source,hotel:rooms.hotel,room:rooms.room,verify:[rate.label]} as RoomEntry}];}
   }
   return [];
  });
  if(!picks.length)return [];
  const entries=picks.map(pick=>pick.entry);
  return [commandLine(following,picks.map(pick=>pick.target),command==='search'?{query,hotels:entries}:{query,rooms:entries as RoomEntry[]})];
 });
}
/** Per query, the command that repeats only the hotels (or pairs) this run did not read; the read
 * ones are saved, so the next level can use them without repeating them. */
export function retryLines(command:LayerCommand,sections:Section[]):string[] {
 // A timed-out item is retried with a longer page step.
 const longer=longerPageTimeout();
 if(command==='search')return sections.flatMap(section=>(section.timedOut??[]).map(query=>commandLine('search',[section],{query,pageTimeout:longer})));
 if(command!=='open'&&command!=='rooms')return [];
 const byQuery=new Map<string,{query:LayerQuery;targets:LayerTarget[];entries:(HotelEntry|RoomEntry)[];late:boolean}>();
 for(const section of sections)for(const part of section.parts){
  const missed=(part.result as (HotelPage|RoomPage)[]).filter(unread);
  if(!missed.length)continue;
  const key=JSON.stringify(part.query),entry=byQuery.get(key)??{query:part.query!,targets:[],entries:[],late:false};
  entry.late||=missed.some(page=>'timedOut' in page&&page.timedOut===true);
  entry.targets.push({source:section.source,...section.profile===undefined?{}:{profile:section.profile}});
  entry.entries.push(...missed.map(page=>'room' in page?{source:section.source,hotel:page.hotel,room:page.room,...page.verify.length?{verify:page.verify}:{}}:{source:section.source,hotel:page.hotel}));
  byQuery.set(key,entry);
 }
 return [...byQuery.values()].map(({query,targets,entries,late})=>commandLine(command,targets,{query,...command==='open'?{hotels:entries as HotelEntry[]}:{rooms:entries as RoomEntry[]},...late?{pageTimeout:longer}:{}}));
}
export function renderLayer(command:LayerCommand,sections:Section[]):string {
 const lines:string[]=[];
 for(const section of sections){
  lines.push(`## ${hotelSourceCatalog[section.source].label} (${section.profile===undefined?'no profile':`profile ${section.profile}`})`);
  for(const part of section.parts){
   const query=part.query as LayerQuery;
   // The signed-out fallback's sentence, before the prices it is about.
   const asked=when(part,section.source)+(part.pricing_note?` ${part.pricing_note}`:'');
   // The query is printed for the commands that take it back; a source without them has none to pass it to.
   if(command==='search')lines.push(`Stay ${query.checkIn} → ${query.checkOut}. ${asked}`,`Query${hotelCapabilities[section.source].views.includes('open')?' (pass as --query)':''}: ${JSON.stringify(query)}`,...searchLines(part.result as SearchPage,section.source));
   else if(command==='points'){const points=part.result as PointsBalance;lines.push(asked,`${points.program} balance: ${points.balance}`);}
   else lines.push(asked,...command==='open'?openLines(part.result as HotelPage[]):roomsLines(part.result as RoomPage[]));
  }
  for(const query of section.timedOut??[])lines.push(`Stay ${query.checkIn} → ${query.checkOut}: ${timedOutReason()}.`);
  if(section.failure)lines.push(`${section.failure.code}: ${section.failure.message}`,...stepLines(section.source,section.failure.step));
  if(section.failure?.code==='HOTEL_PAGE_TIMEOUT')lines.push(`Timed out: a page took over ${pageSeams.stepMs/1000} s. ${longerPageHint()}`);
  if(section.notRun.length)lines.push(`Not run after that failure: ${section.notRun.map(query=>`${query.checkIn} → ${query.checkOut}`).join('; ')}`);
  lines.push('');
 }
 const retry=retryLines(command,sections);
 if(retry.length)lines.push('Not read above; the others are saved. To try again, repeat only these:',...retry.map(line=>`Retry: ${line}`));
 // The Retry lines of timed-out items carry the page timeout; say whether it is longer.
 if(retry.some(line=>line.includes(' --page-timeout ')))lines.push(longerPageHint());
 const next=nextLines(command,sections);
 if(next.length)lines.push('Next (examples with the first selectable names; list the names you choose, exactly as printed above):',...next.map(line=>`Next: ${line}`));
 return lines.join('\n').trimEnd();
}
/** Ordinary JSON: the same sections without any provider's private records. A section whose only failure is
 * a timed-out stay reports it as its `failure`, so a reader finds HOTEL_PAGE_TIMEOUT where it finds every
 * other code; the stays themselves stay in `timedOut`. */
export const layerJSON=(command:LayerCommand,sections:Section[])=>JSON.parse(JSON.stringify({command,sections:sections.map(({late,...section})=>late&&!section.failure?{...section,failure:late}:section),retry:retryLines(command,sections),next:nextLines(command,sections)},(key,value)=>key==='ref'?undefined:value));
